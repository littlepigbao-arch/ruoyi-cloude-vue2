'use strict'
// C4 功能面验收夹具（<1MB 多表）：后端 multipart 上限实测为 1MB（1000KB 可传、1100KB 被拒），
// 因此 ≥10MB 的真实文件在当前环境无法上传。本夹具用于在"同一生产链路"上验证功能面：
// 多工作表归属、>50 行、公式原文+源缓存、29 位高精度、文本/日期类型、只读预览不重算。
// 不含体积阈值验证（该问题单独报告，需后端调大 multipart 上限）。
const fs = require('fs'), path = require('path'), { createRequire } = require('module')
const root = path.resolve(__dirname, '../../..')
const rf = createRequire(path.join(root, 'package.json'))
const XLSX = rf('xlsx'), JSZip = rf('jszip')
const crypto = require('crypto')

const L29 = '0.12345678901234567890123456789'
const OUT = path.join(root, 'public/c4-fixtures/c4-small-multisheet.xlsx')
const OUT2 = 'G:/code/agentExcel/.tmp-c4-evidence/c4-small-multisheet.xlsx'

function sheetC() {
  // 无表头：A1=123、B1=-45.75 作为公式真实前驱；精度/文本/日期在 C1..F1；A2 为公式格（缓存 13）
  return XLSX.utils.aoa_to_sheet([
    [123, -45.75, 0.5, '001', '2025-06-30', 45838.99998842592],
    [0] // 占位：稍后由 XML 注入替换为公式 =A1*B1（缓存 13）
  ])
}
function sheetA(rows) {
  const data = [['seq', 'code', 'name', 'amount', 'flag', 'note']]
  for (let i = 0; i < rows; i++) data.push([i, 'row-' + i, '名称-' + i, (i * 1.5), i % 2 === 0, 'note-' + i])
  return XLSX.utils.aoa_to_sheet(data)
}
function sheetB(rows) {
  const data = [['k', 'v']]
  for (let i = 0; i < rows; i++) data.push(['b-' + i, '行' + i + '-sample'])
  return XLSX.utils.aoa_to_sheet(data)
}

;(async () => {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheetC(), 'SheetC')
  XLSX.utils.book_append_sheet(wb, sheetA(120), 'SheetA')
  XLSX.utils.book_append_sheet(wb, sheetB(60), 'SheetB')
  const base = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })

  // 注入 29 位原始字面量 + 公式（A2 = =A1*B1，缓存 13）
  const zip = await JSZip.loadAsync(base)
  const name = Object.keys(zip.files).find(n => /^xl\/worksheets\/sheet1\.xml$/.test(n))
  let xml = await zip.file(name).async('string')
  const patch = (addr, inner) => {
    const re = new RegExp('(<c r="' + addr + '"[^>]*>)([\\s\\S]*?)(</c>)')
    if (!re.test(xml)) throw new Error('cell ' + addr + ' not found')
    xml = xml.replace(re, (m, open, body, close) => {
      // 去掉 t 属性，保持数值/公式形态
      const cleanOpen = open.replace(/\s+t="[^"]*"/, '')
      return cleanOpen + inner + close
    })
  }
  patch('C1', '<v>' + L29 + '</v>')
  patch('A2', '<f>A1*B1</f><v>13</v>')
  zip.file(name, xml)
  const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, out)
  fs.mkdirSync(path.dirname(OUT2), { recursive: true })
  fs.writeFileSync(OUT2, out)

  const sha = crypto.createHash('sha256').update(out).digest('hex')
  const verify = XLSX.read(out, { type: 'buffer' })
  console.log('[small] bytes=' + out.length + ' sha256=' + sha)
  console.log('[small] sheets=' + JSON.stringify(verify.SheetNames))
  console.log('[small] sheetA rows=' + XLSX.utils.sheet_to_json(verify.Sheets.SheetA, { header: 1 }).length)
  console.log('[small] sheetB rows=' + XLSX.utils.sheet_to_json(verify.Sheets.SheetB, { header: 1 }).length)
  const xml2 = await (await JSZip.loadAsync(out)).file(name).async('string')
  console.log('[small] literalInXml=' + (xml2.indexOf('<v>' + L29 + '</v>') >= 0))
  console.log('[small] formulaInXml=' + (/<c r="A2"[^>]*><f>A1\*B1<\/f><v>13<\/v>/.test(xml2)))
  if (out.length >= 1024 * 1024) { console.error('[small] FAIL: 超过 1MB'); process.exitCode = 1 }
})().catch(e => { console.error(e); process.exitCode = 1 })
