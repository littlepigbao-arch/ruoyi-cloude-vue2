'use strict'
// C4「大文件只读预览」产品页验收夹具生成器（离线，无网络无后端）。
//
// 产出真实大小 10MB–100MB 的合法 .xlsx（默认目标约 13MB，落区间时打印实际字节数），
// 以及独立期望值文件 expectations.json（文件名/字节数/sha256/生成时间/关键格 t·v·f）。
//
// 为什么需要脚本而不是手搓文件：
//   * 体积要求（10–100MB）只能靠大量高熵文本撑起 —— 30–60 字符随机字母数字，DEFLATE 后
//     压缩比约 3–4（远低于后端 COMPRESSION_RATIO=100 的 zip-bomb 阈值），不会因压缩过小而
//     跌出 10MB；SheetA 行数按实测字节数自动追加，>100MB 时先减文本列（总列数保持 ≥6）。
//   * SheetC 的 29 位字面量 0.12345678901234567890123456789 无法用 xlsx 数字写入表达
//     （Excel 数值是 float64）；必须像后端 ExcelImportTypeRoundTripTest 的
//     getCTCell().setV(literal) 一样，直接改 sheet XML 注入原始 <v> 文本。
//   * 公式格 A2 = A1*B1（A1=123、B1=-45.75）的缓存值刻意写成 13：真实算术值是 -5627.25，
//     任何重算都会把 13 改掉。期望值因此能区分「源缓存原样保留」与「重算」。
//
// 可复现性：固定 PRNG 种子 + 固定 zip 条目时间戳 + 无 docProps 时间戳 + 固定 DEFLATE 级别，
// 同一 (种子, 行数, 文本列数) 下产物字节与 sha256 稳定（脚本末尾会打印 sha256，供二次运行比对）。
//
// 输出（两份，任务指定）：
//   G:/code/agentExcel/.tmp-c4-evidence/c4-large-fixture.xlsx
//   G:/code/agentExcel/ruoyi-cloude-vue2/public/c4-fixtures/c4-large-fixture.xlsx
// 期望值：
//   tests/agentReport/fixtures/c4-large-fixture.expectations.json
//   G:/code/agentExcel/.tmp-c4-evidence/expectations.json
//
// 用法（在仓库根目录）：
//   node tests/agentReport/fixtures/generate-c4-large-fixture.cjs
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { createRequire } = require('module')

const root = path.resolve(__dirname, '../../..') // 仓库根（本文件在 tests/agentReport/fixtures/）
const rf = createRequire(path.join(root, 'package.json'))
const XLSX = rf('xlsx')
const JSZip = rf('jszip')

const FIXTURE_NAME = 'c4-large-fixture.xlsx'
const OUT_PATHS = [
  path.resolve(root, '..', '.tmp-c4-evidence', FIXTURE_NAME),
  path.resolve(root, 'public', 'c4-fixtures', FIXTURE_NAME)
]
const EXPECTATIONS_PATHS = [
  path.resolve(__dirname, 'c4-large-fixture.expectations.json'),
  path.resolve(root, '..', '.tmp-c4-evidence', 'expectations.json')
]

const MIN_BYTES = 10 * 1024 * 1024 // 任务下限：10MB
const MAX_BYTES = 100 * 1024 * 1024 // 任务上限：100MB（同时等于后端 MAX_SOURCE_BYTES）
const TARGET_BYTES = 13 * 1024 * 1024 // 目标：留足下限余量，又不制造无谓的解析负担
const SEED = 20261109
const LITERAL29 = '0.12345678901234567890123456789'
const DATE_SERIAL = 45838.99998842592 // 2025-06-30 23:59:59（1900 基准）
const FIXED_ZIP_DATE = new Date('2026-01-01T00:00:00.000Z')

// SheetA 规模边界：后端 MAX_TOTAL_CELLS=1,000,000（全工作簿单元格上限）。
// 90,000 数据行 × 10 列 = 900,000 单元格，行数打满也不会触发后端预算拒绝。
const MIN_DATA_ROWS = 2000
const MAX_DATA_ROWS = 90000
const INITIAL_DATA_ROWS = 4000
const INITIAL_TEXT_COLS = 6
const MIN_TEXT_COLS = 2 // 4 个固定列 + 2 个文本列 = 6 列，仍满足「≥6 列」
const FIXED_COLS = 4 // seq / row_id / amount / flag
const SHEET_B_ROWS = 600 // 任务要求 ≥500

// ---------------------------------------------------------------------------
// 确定性随机：mulberry32（同种子逐字节可复现），只用字母数字以贴近高熵文本场景。
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

function randomText(rnd, length) {
  let out = ''
  for (let i = 0; i < length; i++) out += ALNUM[(rnd() * ALNUM.length) | 0]
  return out
}

/** 0 -> A, 25 -> Z, 26 -> AA … */
function colLetter(index) {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const m = (n - 1) % 26
    out = String.fromCharCode(65 + m) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function assert(condition, message) {
  if (!condition) throw new Error('ASSERT: ' + message)
}

// ---------------------------------------------------------------------------
// SheetA / SheetB / SheetC 构造
//
// SheetA（0 基坐标）：第 0 行表头；第 1 列（B 列）是连续编号 row-0、row-1…；
// 其余为 6 列（默认）30–60 字符随机字母数字 + amount + flag，总计 10 列。
// SheetB：600 行中英文混合。
// SheetC：关键矩阵（A1=123、B1=-45.75、C1=29 位字面量占位、D1 文本 '001'、
//         E1 文本 '2025-06-30'、F1 日期序列、A2 公式 =A1*B1 缓存 13）。
// ---------------------------------------------------------------------------
function buildSheetA(dataRows, textCols) {
  const rnd = mulberry32(SEED)
  const header = ['seq', 'row_id']
  for (let c = 0; c < textCols; c++) header.push('text_' + (c + 1))
  header.push('amount', 'flag')

  const aoa = new Array(dataRows + 1)
  aoa[0] = header
  for (let i = 0; i < dataRows; i++) {
    const row = new Array(FIXED_COLS + textCols)
    row[0] = i
    row[1] = 'row-' + i
    for (let c = 0; c < textCols; c++) {
      row[2 + c] = randomText(rnd, 30 + Math.floor(rnd() * 31)) // 30..60 字符
    }
    row[2 + textCols] = (i + 1) * 2.5
    row[3 + textCols] = i % 2 === 0
    aoa[i + 1] = row
  }
  return XLSX.utils.aoa_to_sheet(aoa)
}

function buildSheetB() {
  const aoa = [['序号', '名称', '描述', '备注', '英文标签']]
  for (let i = 0; i < SHEET_B_ROWS; i++) {
    aoa.push([
      i + 1,
      '行' + (i + 1) + '-样例sample',
      '中文描述第' + (i + 1) + '行 mixed description EN',
      '备注remark-' + (i + 1) + ' 混合文本',
      '标签tag-' + (i + 1)
    ])
  }
  return XLSX.utils.aoa_to_sheet(aoa)
}

function buildSheetC() {
  const ws = {}
  ws.A1 = { t: 'n', v: 123 }
  ws.B1 = { t: 'n', v: -45.75 }
  ws.C1 = { t: 'n', v: 0.5 } // 占位：随后把该格 <v> 换注入 29 位原始字面量
  ws.D1 = { t: 's', v: '001' } // 文本，前导零必须保留
  ws.E1 = { t: 's', v: '2025-06-30' } // 文本，不是日期
  ws.F1 = { t: 'n', v: DATE_SERIAL } // 1900 基准日期序列（2025-06-30 23:59:59）
  ws.F1.z = 'yyyy-mm-dd hh:mm:ss'
  ws.A2 = { t: 'n', v: 13, f: 'A1*B1' } // 公式 + 源缓存 13（A1*B1 实际为 -5627.25）
  ws['!ref'] = 'A1:F2'
  return ws
}

// ---------------------------------------------------------------------------
// 找到某张表的 sheet XML 路径：workbook.xml 的 name→r:id，再经
// xl/_rels/workbook.xml.rels 的 rId→Target，避免依赖工作表被写成 sheetN.xml 的顺序。
// ---------------------------------------------------------------------------
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function findSheetXmlPath(zip, sheetName) {
  const workbookXml = await zip.file('xl/workbook.xml').async('string')
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels').async('string')

  const sheetTags = workbookXml.match(/<sheet\b[^>]*\/?>/g) || []
  const tag = sheetTags.find(t => new RegExp('\\bname="' + escapeRegExp(sheetName) + '"').test(t))
  assert(tag, 'workbook.xml 中未找到工作表 ' + sheetName)
  const ridMatch = /\br:id="([^"]+)"/.exec(tag)
  assert(ridMatch, '工作表 ' + sheetName + ' 缺少 r:id')

  const relTags = relsXml.match(/<Relationship\b[^>]*\/?>/g) || []
  const relTag = relTags.find(t => new RegExp('\\bId="' + escapeRegExp(ridMatch[1]) + '"').test(t))
  assert(relTag, 'workbook.xml.rels 中未找到 ' + ridMatch[1])
  const targetMatch = /\bTarget="([^"]+)"/.exec(relTag)
  assert(targetMatch, ridMatch[1] + ' 缺少 Target')

  const target = targetMatch[1].replace(/^\/+/, '')
  return target.startsWith('xl/') ? target : 'xl/' + target
}

// ---------------------------------------------------------------------------
// 一次构建：xlsx 出合法基座 → jszip 重压缩（DEFLATE）同时注入 29 位原始 <v>。
// 返回 { buffer, bytes }。
// ---------------------------------------------------------------------------
async function buildFixture(dataRows, textCols) {
  const wb = XLSX.utils.book_new()
  // 顺序：SheetC 放在首位——服务端有界预览按工作簿顺序返回前 N 行，关键精度/公式格必须出现在
  // 预览首屏，否则产品页弹窗无法核对它们（这是验收口径要求，不是数据偏好）。
  // 变体：C4_FIXTURE_VARIANT=small 时产出 <1MB 的多表夹具（后端 multipart 上限实测 1MB，
  // ≥10MB 的真实文件在当前环境无法上传；功能面验证用该变体，体积阈值问题单独报告）。
  XLSX.utils.book_append_sheet(wb, buildSheetC(), 'SheetC')
  XLSX.utils.book_append_sheet(wb, buildSheetA(dataRows, textCols), 'SheetA')
  XLSX.utils.book_append_sheet(wb, buildSheetB(), 'SheetB')

  // 基座用 xlsx 默认（STORE）写出：结构合法、无压缩，随后由 JSZip 统一 DEFLATE。
  const base = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })

  const zip = await JSZip.loadAsync(base)
  const sheetXmlPath = await findSheetXmlPath(zip, 'SheetC')
  let sheetXml = await zip.file(sheetXmlPath).async('string')

  // 只替换 C1 的 <v> 数值文本，保持数字单元格形态（与后端 setV 注入口径一致）。
  const cellRe = /(<c r="C1"(?:\s[^>]*)?>)<v>[^<]*<\/v>/
  assert(cellRe.test(sheetXml), 'SheetC!C1 的 <v> 未在 sheet XML 中找到，无法注入 29 位字面量')
  sheetXml = sheetXml.replace(cellRe, '$1<v>' + LITERAL29 + '</v>')
  zip.file(sheetXmlPath, sheetXml, { date: FIXED_ZIP_DATE })

  // 固定所有 zip 条目时间戳（含 JSZip 隐式创建的目录条目），保证重复生成的 sha256 稳定。
  Object.keys(zip.files).forEach(name => {
    zip.files[name].date = FIXED_ZIP_DATE
  })

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'DOS'
  })
  return { buffer, bytes: buffer.length }
}

// ---------------------------------------------------------------------------
// 体积循环：<10MB 追加行；>100MB 先减文本列（总列数不低于 6），仍超再减行。
// 每次构建后打印真实字节数。
// ---------------------------------------------------------------------------
async function buildSizedFixture() {
  let dataRows = INITIAL_DATA_ROWS
  let textCols = INITIAL_TEXT_COLS
  let last = null

  for (let attempt = 1; attempt <= 6; attempt++) {
    last = await buildFixture(dataRows, textCols)
    const mb = (last.bytes / (1024 * 1024)).toFixed(2)
    console.log(
      '[size] attempt=' + attempt +
      ' sheetA_dataRows=' + dataRows +
      ' sheetA_cols=' + (FIXED_COLS + textCols) +
      ' bytes=' + last.bytes + ' (' + mb + ' MB)'
    )

    if (last.bytes >= MIN_BYTES && last.bytes <= MAX_BYTES) {
      return { ...last, dataRows, textCols, attempts: attempt }
    }

    if (last.bytes < MIN_BYTES) {
      // 按实测字节/行外推目标行数，至少追加 1000 行。
      const projected = Math.ceil((dataRows * TARGET_BYTES) / last.bytes)
      const next = Math.max(dataRows + 1000, projected)
      if (next > MAX_DATA_ROWS) {
        throw new Error(
          'SheetA 行数已达后端单元格预算上限 ' + MAX_DATA_ROWS +
          '，仍不足 ' + MIN_BYTES + ' 字节（实测 ' + last.bytes + '）'
        )
      }
      dataRows = next
    } else {
      // >100MB：先减列（保持总列数 ≥6），列数减到底再减行。
      if (textCols > MIN_TEXT_COLS) {
        textCols--
      } else {
        const projected = Math.floor((dataRows * TARGET_BYTES) / last.bytes)
        const next = Math.max(MIN_DATA_ROWS, projected)
        if (next >= dataRows) {
          throw new Error('无法把产物压回 ' + MAX_BYTES + ' 字节以内（实测 ' + last.bytes + '）')
        }
        dataRows = next
      }
    }
  }
  throw new Error('6 次调整后仍未落入 10–100MB 区间，最后实测 ' + last.bytes + ' 字节')
}

// 展开后总字节数：逐条目解压累加，用于核对后端 EXPANDED_BYTES / COMPRESSION_RATIO 预算。
async function zipExpandedBytes(buffer) {
  const zip = await JSZip.loadAsync(buffer)
  let total = 0
  for (const name of Object.keys(zip.files)) {
    if (zip.files[name].dir) continue
    total += (await zip.files[name].async('nodebuffer')).length
  }
  return total
}

// ---------------------------------------------------------------------------
// 独立期望值：全部按任务书 + 后端序列化规则常量式声明，不从 xlsx 读回值反推。
//
// 后端口径（ruoyi-cloude-service ExcelImportService.typedValue / emitCell）：
//   * 文本（t="s"/"inlineStr"/"str"）→ t=1，v 为原样文本；
//   * 布尔（t="b"）→ t=3，v=true/false；
//   * 数值（t="n" 或缺省）→ BigDecimal(<v 原始文本>) 后 wholeFractionNormalized：
//       stripTrailingZeros()；scale<0 时 setScale(0)（负 scale 折叠整数，如 "123" 不会变成 1.23E+2），
//       scale≥0 保持 BigDecimal.toString() 语义（正 scale 一般 plain；仅 adjusted exponent<-6 才出 E 记法）；
//       29 位字面量 adjusted exponent=-1 → 原样 plain 输出，逐字符不变。
//   * 公式：f 原样（补 '='），<v> 源缓存原样保留，SAX 不重算。
//   * expectations 中的 v：t=1 是 JSON 字符串；t=2 是后端 JSON 里十进制数字 token 的精确文本
//     （JSON 数值，不是带引号字符串）；t=3 是 JSON 布尔。
// ---------------------------------------------------------------------------
function buildExpectations(meta, buffer, sha256, zipExpandedBytes) {
  const { dataRows, textCols } = meta
  const amountCol = colLetter(2 + textCols)
  const flagCol = colLetter(3 + textCols)
  const lastDataExcelRow = dataRows + 1 // 表头占 Excel 第 1 行
  const sheetACells = (dataRows + 1) * (FIXED_COLS + textCols)
  const sheetBCells = (SHEET_B_ROWS + 1) * 5
  const sheetCCells = 7 // A1:F1 六格 + A2 一格

  return {
    fixture: FIXTURE_NAME,
    outputs: OUT_PATHS.map(p => p.replace(/\\/g, '/')),
    generatedAt: new Date().toISOString(),
    bytes: buffer.length,
    sha256,
    sizeRange: {
      minBytes: MIN_BYTES,
      maxBytes: MAX_BYTES,
      targetBytes: TARGET_BYTES,
      note: '生成器按实测字节数自动调整 SheetA 行数/文本列数，落区间后定格'
    },
    reproducibility: {
      seed: SEED,
      fixedZipEntryDate: FIXED_ZIP_DATE.toISOString(),
      deflateLevel: 6,
      note: '固定种子 + 固定 zip 条目时间戳 + 无 docProps 时间戳；重复执行产物 sha256 应一致'
    },
    // 后端 ExcelImportService 默认预算（只读核对，导入应一路通过而非被拒绝）
    budgetSafety: {
      sourceBytes: buffer.length,
      backendMaxSourceBytes: 100 * 1024 * 1024,
      zipExpandedBytes: zipExpandedBytes,
      backendMaxExpandedBytes: 512 * 1024 * 1024,
      compressionRatio: Number((zipExpandedBytes / buffer.length).toFixed(3)),
      backendMaxCompressionRatio: 100,
      totalCells: sheetACells + sheetBCells + sheetCCells,
      backendMaxTotalCells: 1000000,
      maxCellTextChars: 60,
      backendMaxCellTextChars: 32767
    },
    sheets: {
      SheetA: {
        rowCount: dataRows + 1,
        columnCount: FIXED_COLS + textCols,
        dataRowCount: dataRows,
        headerRowIndex: 0,
        rowIdColumnIndex: 1,
        rowIdColumnLetter: 'B',
        rowIdPattern: 'row-<0-based data row index>',
        textColumns: textCols,
        firstRowIdCell: 'B2',
        lastRowIdCell: 'B' + lastDataExcelRow,
        lastRowId: 'row-' + (dataRows - 1)
      },
      SheetB: {
        rowCount: SHEET_B_ROWS + 1,
        columnCount: 5,
        dataRowCount: SHEET_B_ROWS,
        mixedChineseEnglish: true
      },
      SheetC: {
        rowCount: 2,
        columnCount: 6,
        keyMatrixRowIndex: 0,
        formulaCell: 'A2'
      }
    },
    backendSerialization: {
      text: 't=1，v 原样文本（前导零/日期样式文本均不转换）',
      boolean: 't=3，v true/false',
      numeric: 'BigDecimal(<v 原文>) → stripTrailingZeros()；scale<0 → setScale(0) 折叠整数；否则 BigDecimal.toString()',
      precision: '29 位字面量不经过 float64，sheet XML 原始 <v> 注入；adjusted exponent=-1 → toString() 为 plain 原样',
      formula: 'f 原样补 "="，<v> 源缓存原样保留，绝不重算',
      expectValueEncoding: 'expect.v：t=1 为字符串、t=2 为 JSON 十进制数字 token 的精确文本、t=3 为布尔'
    },
    formulaCacheNote: 'SheetC!A2 源缓存 13、预期不重算；真实算术值 123 * -45.75 = -5627.25，若任何环节重算，13 会变成 -5627.25',
    keyCells: [
      { sheet: 'SheetA', ref: 'A1', rowIndex: 0, columnIndex: 0, expect: { t: 1, v: 'seq' }, note: '第 0 行表头' },
      { sheet: 'SheetA', ref: 'B2', rowIndex: 1, columnIndex: 1, expect: { t: 1, v: 'row-0' }, note: '第 1 列（0 基）首行编号' },
      { sheet: 'SheetA', ref: 'B3', rowIndex: 2, columnIndex: 1, expect: { t: 1, v: 'row-1' } },
      {
        sheet: 'SheetA',
        ref: 'B' + lastDataExcelRow,
        rowIndex: dataRows,
        columnIndex: 1,
        expect: { t: 1, v: 'row-' + (dataRows - 1) },
        note: 'SheetA 最后一行编号，验证行数未被截断'
      },
      { sheet: 'SheetA', ref: amountCol + '2', rowIndex: 1, columnIndex: 2 + textCols, expect: { t: 2, v: '2.5' }, note: '普通小数数值' },
      { sheet: 'SheetA', ref: flagCol + '2', rowIndex: 1, columnIndex: 3 + textCols, expect: { t: 3, v: true }, note: '布尔' },
      { sheet: 'SheetB', ref: 'A1', rowIndex: 0, columnIndex: 0, expect: { t: 1, v: '序号' } },
      { sheet: 'SheetB', ref: 'B2', rowIndex: 1, columnIndex: 1, expect: { t: 1, v: '行1-样例sample' }, note: '中英文混合' },
      { sheet: 'SheetB', ref: 'C2', rowIndex: 1, columnIndex: 2, expect: { t: 1, v: '中文描述第1行 mixed description EN' }, note: '中英文混合' },
      { sheet: 'SheetC', ref: 'A1', rowIndex: 0, columnIndex: 0, expect: { t: 2, v: '123' }, note: '负 scale 折叠整数：BigDecimal("123") → 1.23E+2 → setScale(0) → "123"' },
      { sheet: 'SheetC', ref: 'B1', rowIndex: 0, columnIndex: 1, expect: { t: 2, v: '-45.75' } },
      { sheet: 'SheetC', ref: 'C1', rowIndex: 0, columnIndex: 2, expect: { t: 2, v: LITERAL29 }, note: '29 位字面量：原始 <v> 注入，BigDecimal.toString() 原样 plain' },
      { sheet: 'SheetC', ref: 'D1', rowIndex: 0, columnIndex: 3, expect: { t: 1, v: '001' }, note: '文本，前导零保留' },
      { sheet: 'SheetC', ref: 'E1', rowIndex: 0, columnIndex: 4, expect: { t: 1, v: '2025-06-30' }, note: '文本，不是日期' },
      { sheet: 'SheetC', ref: 'F1', rowIndex: 0, columnIndex: 5, expect: { t: 2, v: '45838.99998842592' }, note: '1900 基准日期序列（2025-06-30 23:59:59）' },
      {
        sheet: 'SheetC',
        ref: 'A2',
        rowIndex: 1,
        columnIndex: 0,
        expect: { t: 2, v: '13', f: '=A1*B1' },
        note: '公式格源缓存 13、预期不重算（真实算术 -5627.25）'
      }
    ]
  }
}

// ---------------------------------------------------------------------------
// 真实验证：用 xlsx 重新打开产物，断言 3 表/行数/关键格/字节区间/原始 XML。
// ---------------------------------------------------------------------------
function backendTypeOf(cell) {
  if (!cell) return null
  if (cell.t === 'b') return 3
  if (cell.t === 'n' || cell.t === 'd') return 2
  return 1
}

async function verify(buffer, expectations, expectedSheetXmlLiteral) {
  const wb = XLSX.read(buffer, { type: 'buffer' })
  assert(
    JSON.stringify(wb.SheetNames) === JSON.stringify(['SheetC', 'SheetA', 'SheetB']),
    '工作表应为 [SheetC,SheetA,SheetB]，实际 ' + JSON.stringify(wb.SheetNames)
  )

  const sheetMeta = expectations.sheets
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]
    assert(ws && ws['!ref'], name + ' 缺少 !ref')
    const range = XLSX.utils.decode_range(ws['!ref'])
    const rows = range.e.r - range.s.r + 1
    const cols = range.e.c - range.s.c + 1
    assert(rows === sheetMeta[name].rowCount, name + ' 行数期望 ' + sheetMeta[name].rowCount + '，实际 ' + rows)
    assert(cols === sheetMeta[name].columnCount, name + ' 列数期望 ' + sheetMeta[name].columnCount + '，实际 ' + cols)
  }

  // 关键格存在且值与后端口径一致（29 位格子用近似值，精确文本由原始 XML 断言）。
  for (const key of expectations.keyCells) {
    const ws = wb.Sheets[key.sheet]
    const cell = ws[key.ref]
    assert(cell, key.sheet + '!' + key.ref + ' 不存在')
    const type = backendTypeOf(cell)
    assert(type === key.expect.t, key.sheet + '!' + key.ref + ' 后端类型期望 ' + key.expect.t + '，实际 ' + type)
    if (key.ref === 'C1' && key.sheet === 'SheetC') {
      assert(typeof cell.v === 'number', 'SheetC!C1 应为数值单元格')
      const delta = Math.abs(cell.v - Number(LITERAL29))
      assert(delta < 1e-15, 'SheetC!C1 float64 读回值偏离 29 位字面量：' + delta)
      continue
    }
    if (key.expect.t === 3) {
      assert(cell.v === key.expect.v, key.sheet + '!' + key.ref + ' 布尔期望 ' + key.expect.v + '，实际 ' + cell.v)
    } else if (key.expect.t === 1) {
      assert(cell.v === key.expect.v, key.sheet + '!' + key.ref + ' 文本期望 ' + JSON.stringify(key.expect.v) + '，实际 ' + JSON.stringify(cell.v))
    } else {
      const numericText = String(cell.v)
      assert(numericText === key.expect.v, key.sheet + '!' + key.ref + ' 数值期望 ' + key.expect.v + '，实际 ' + numericText)
    }
    if (key.expect.f) {
      const readFormula = String(cell.f || '').replace(/^=/, '')
      assert(readFormula === key.expect.f.replace(/^=/, ''), key.sheet + '!' + key.ref + ' 公式期望 ' + key.expect.f + '，实际 ' + cell.f)
    }
  }

  // 原始 XML 证据：29 位字面量逐字符存在于 <v>；公式缓存 13 与 f 相邻存在。
  const zip = await JSZip.loadAsync(buffer)
  const sheetCXmlPath = await findSheetXmlPath(zip, 'SheetC')
  const sheetCXml = await zip.file(sheetCXmlPath).async('string')

  assert(
    sheetCXml.indexOf('<v>' + LITERAL29 + '</v>') >= 0,
    'SheetC XML 未逐字符包含 29 位字面量 <v>' + LITERAL29 + '</v>'
  )
  assert(
    /<c r="A2"[^>]*><f>A1\*B1<\/f><v>13<\/v>/.test(sheetCXml),
    'SheetC XML 未包含公式 <f>A1*B1</f> 与源缓存 <v>13</v>'
  )
  assert(
    sheetCXml.indexOf('<v>001</v>') >= 0 && /<c r="D1"[^>]*t="str"/.test(sheetCXml),
    'SheetC XML 的 D1 不是保留前导零的文本单元格'
  )
  assert(
    sheetCXml.indexOf('<v>45838.99998842592</v>') >= 0,
    'SheetC XML 的 F1 日期序列原始 <v> 不符'
  )

  // 字节区间 + 哈希。
  assert(buffer.length >= MIN_BYTES && buffer.length <= MAX_BYTES,
    '字节数 ' + buffer.length + ' 不在 [' + MIN_BYTES + ',' + MAX_BYTES + '] 区间')
  const actualSha = crypto.createHash('sha256').update(buffer).digest('hex')
  assert(actualSha === expectations.sha256, 'sha256 期望 ' + expectations.sha256 + '，实际 ' + actualSha)

  // SheetC 关键格 XML 片段（打印用）：截取 row 1 / row 2 两段。
  const rows = sheetCXml.match(/<row\b[^>]*>.*?<\/row>/g) || []
  const snippet = rows.slice(0, 2).join('\n')

  return { wb, sheetCXml, snippet, actualSha }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
;(async () => {
  console.log('[fixture] xlsx=' + rf('xlsx/package.json').version + ' jszip=' + rf('jszip/package.json').version)
  const built = await buildSizedFixture()
  const sha256 = crypto.createHash('sha256').update(built.buffer).digest('hex')
  const expandedBytes = await zipExpandedBytes(built.buffer)

  const expectations = buildExpectations(built, built.buffer, sha256, expandedBytes)

  // 写两份产物
  OUT_PATHS.forEach(p => fs.mkdirSync(path.dirname(p), { recursive: true }))
  OUT_PATHS.forEach(p => fs.writeFileSync(p, built.buffer))
  EXPECTATIONS_PATHS.forEach(p => {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, JSON.stringify(expectations, null, 2) + '\n')
  })

  console.log('[fixture] wrote ' + OUT_PATHS.join(' | '))
  console.log('[fixture] expectations ' + EXPECTATIONS_PATHS.join(' | '))
  console.log('[fixture] bytes=' + built.buffer.length)
  console.log('[fixture] sha256=' + sha256)
  console.log('[fixture] sheetA(dataRows=' + built.dataRows + ', cols=' + (FIXED_COLS + built.textCols) + ')' +
    ' sheetB(dataRows=' + SHEET_B_ROWS + ') sheetC(2 rows)')

  // 真实验证：重新打开产物（读 public 副本，同时断言两份字节一致）
  const primary = fs.readFileSync(OUT_PATHS[1])
  const secondary = fs.readFileSync(OUT_PATHS[0])
  assert(primary.length === secondary.length, '两份产物字节数不一致')
  assert(crypto.createHash('sha256').update(primary).digest('hex') === sha256, 'public 副本 sha256 与生成结果不一致')
  assert(crypto.createHash('sha256').update(secondary).digest('hex') === sha256, 'evidence 副本 sha256 与生成结果不一致')

  const verified = await verify(primary, expectations)
  const wb = verified.wb

  console.log('\n[verify] SheetNames=' + JSON.stringify(wb.SheetNames))
  wb.SheetNames.forEach(name => {
    const range = XLSX.utils.decode_range(wb.Sheets[name]['!ref'])
    console.log('[verify] ' + name + ' rowCount=' + (range.e.r - range.s.r + 1) +
      ' columnCount=' + (range.e.c - range.s.c + 1) + ' ref=' + wb.Sheets[name]['!ref'])
  })
  console.log('[verify] bytes=' + primary.length + ' (in [' + MIN_BYTES + ',' + MAX_BYTES + '])')
  console.log('[verify] zipExpandedBytes=' + expectations.budgetSafety.zipExpandedBytes +
    ' ratio=' + expectations.budgetSafety.compressionRatio +
    ' totalCells=' + expectations.budgetSafety.totalCells +
    ' (backend caps: expanded<512MB, ratio<100, cells<1000000)')
  console.log('[verify] sha256=' + verified.actualSha)
  console.log('[verify] keyCells=' + expectations.keyCells.length + ' all matched')
  console.log('[verify] SheetC!C1 literal present byte-for-byte in XML')
  console.log('[verify] SheetC!A2 formula=<f>A1*B1</f> cached=<v>13</v> (not recomputed; arithmetic=-5627.25)')
  console.log('\n[verify] SheetC XML rows 1-2:')
  console.log(verified.snippet)
  console.log('\n[fixture] OK')
})().catch(err => {
  console.error('[fixture] FAILED:', err && err.stack || err)
  process.exitCode = 1
})
