'use strict'
// C4 前端收口·切片 2 回归：上传分流 —— ≥10MB 的 .xlsx 路由到 C3 服务端导入链（失败先行）。
// 复用 b10-import-ui-regression.cjs 的 .vue 装载模式（babel 抽 <script> + vm + data()/methods 绑定 +
// require 代理 mock），'@/api/ai/import' 为可控桩（importApi）。无真实浏览器/无后端/无网络。
// 边界（实施方案 C4 切片 2）：只验收分流与服务端导入产档；分段进度（C2 batches 对齐）与有限
// 预取属切片 3，不在本 spec 断言范围。ImportAcceptance.vue（C3 验收 harness）不得被本 spec 触碰。
// 覆盖：
//   反例1（红）≥10MB .xlsx 现状被拒 → 期望 beforeUpload true + context.serverLane 标记 + 分流到服务端链
//   反例2（红）服务端链 SUCCEEDED + 预览 rows（布尔/29 位字面量/公式缓存）→ 期望新档建立且
//              布尔 1/0、字面量为 t=1 文本、工作簿行数=预览行数（非整本源）、rows 固定 50
//   反例3（红）FAILED + 预算拒绝 message → 期望结构化 kind/limit/observed 展示而非吞错、无档建立
//   正例4 <10MB 本地解析行为不变（b10 既有 spec 守卫，此处再留页内守卫）
//   正例5 轮询超时 / 工作区中途失效 → 链路取消、无档建立
//   正例6 >100MB（后端 SOURCE_BYTES 上限）分流前拒绝
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const sourceRoot = process.env.A1_SOURCE_ROOT || root
const dir = path.join(sourceRoot, 'src/views/application/agentReport')

let failures = 0, passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.stack) }
}

// ---------- .vue 装载（b10-import-ui-regression 模式 + '@/api/ai/import' 可控桩） ----------
let readers = [], luckyCalls = []
const realXlsx = require(path.join(root, 'node_modules/xlsx'))
const luckyMock = { transformExcelToLucky: (file, success, error) => luckyCalls.push({ file, success, error }) }
class Reader {
  constructor() { this.readyState = 0; readers.push(this) }
  readAsArrayBuffer() { this.readyState = 1 }
  abort() { this.aborted = true; this.readyState = 2; if (this.onabort) this.onabort() }
  fire(result) { this.readyState = 2; this.onload({ target: { result } }) }
}
const importApi = {}, agentApi = {}, wbApi = {}
const cache = new Map()
function load(file) {
  if (cache.has(file)) return cache.get(file)
  let src = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.vue')) src = src.match(/<script>([\s\S]*?)<\/script>/)[1]
  const module = { exports: {} }
  cache.set(file, module)
  const code = babel.transformSync(src, { configFile: false, babelrc: false, plugins: [plugin] }).code
  vm.runInNewContext(code, {
    module, exports: module.exports, console, performance, Blob, FileReader: Reader,
    sessionStorage: { setItem() {}, getItem() { return null }, removeItem() {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    require: name => {
      if (name === 'xlsx') return realXlsx
      if (name === 'luckyexcel') return luckyMock
      if (name === '@/api/ai/import') return new Proxy({}, { get: (_, k) => importApi[k] })
      if (name === '@/api/ai/agent') return new Proxy({}, { get: (_, k) => agentApi[k] })
      if (name === '@/api/ai/workbook') return new Proxy({}, { get: (_, k) => wbApi[k] })
      if (name.startsWith('.')) {
        const target = path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.js'))
        if (target.endsWith('.vue')) return {}
        return load(target)
      }
      return {}
    }
  }, { filename: file })
  cache.set(file, module.exports)
  return module.exports
}

const sample = () => ({ id: 'sample', name: 'book', sheetOrder: ['s'], sheets: { s: { id: 's', name: 'Sheet1', cellData: { 0: { 0: { v: 'old' } } } } } })
function page() {
  const c = load(path.join(dir, 'index.vue')).default
  const p = c.data()
  for (const [k, v] of Object.entries(c.methods)) p[k] = v.bind(p)
  p.snapshot = sample()
  p.univer = {}; p.univerAPI = {} // completeExcelImport 引擎就绪检查（b10 同款桩）
  p.errors = []; p.warnings = []; p.successes = []
  p.loaded = 0; p.saved = 0; p.backups = []
  p.getSnapshot = () => p.snapshot
  p.loadUniverWorkbook = s => { p.snapshot = s; p.loaded++ }
  p.preserveLocalDraft = force => { p.backups.push({ force, snapshot: p.snapshot }) }
  p.saveCurrentWorkbook = () => { p.saved++; return Promise.resolve() }
  p.uniqueName = n => n
  p.$modal = {
    msgError: e => p.errors.push(String(e)),
    msgWarning: e => p.warnings.push(String(e)),
    msgSuccess: e => p.successes.push(String(e))
  }
  // 服务端导入轮询等待桩：立即放行（生产实现内部用 setTimeout(…, 2000)，vm 沙箱不注入真定时器）
  p.waitServerImportPoll = () => Promise.resolve()
  return p
}

// ---------- 公共夹具 ----------
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const BIG_XLSX = { name: 'big.xlsx', size: 10 * 1024 * 1024, type: XLSX_MIME } // 恰好 ≥10MB（现状 isLt10M 即拒）
const SMALL_FILE = { name: 'small.xlsx', size: 200, type: XLSX_MIME }
const CREATE_VIEW = { jobId: 'j-1', requestId: 'c3-stub', sourceContentHash: 'a'.repeat(64), status: 'PARSING' }
// 29 位保精度字面量：后端 PRECISE_JSON 通道以字符串 v + t=2 下发（import.js parsePreservingNumbers 停放）
const L29 = '0.12345678901234567890123456789'
// 有界预览（服务端契约）：rows 为行视图数组，totalRowCount=123456 用于证明工作簿不按整本源建
function serverPreview() {
  return {
    jobId: 'j-1', sourceHash: 'a'.repeat(64), sheetCount: 1,
    totalRowCount: 123456, requestedRows: 50, returnedRows: 3, limited: true,
    note: '预览有界：仅返回前 50 行',
    rows: [
      { sheetId: 'sheet-0', sheetIndex: 0, rowIndex: 0, cells: {
        '0': { t: 2, v: 123 },
        '1': { t: 2, v: L29 },          // 保精度字面量：重放必须走文本通道 t=1
        '2': { t: 2, v: 13, f: 'A1*B1' } // 公式缓存：f 必须原样保留
      } },
      { sheetId: 'sheet-0', sheetIndex: 0, rowIndex: 1, cells: { '0': { t: 3, v: true }, '1': { t: 3, v: false } } },
      { sheetId: 'sheet-0', sheetIndex: 0, rowIndex: 2, cells: { '0': { t: 1, v: '001' } } }
    ]
  }
}
// 本地 <10MB 夹具（b10 同源）：真实 XLSX 字节走本地解析通道
const sourceBook = realXlsx.utils.book_new()
realXlsx.utils.book_append_sheet(sourceBook, realXlsx.utils.aoa_to_sheet([['Name', 'Value'], ['zero', 0], ['false', false]]), 'Imported')
const localBytes = realXlsx.write(sourceBook, { type: 'array', bookType: 'xlsx' })

function resetMocks() { readers = []; luckyCalls = []; for (const k of Object.keys(importApi)) delete importApi[k] }
function recordCreate(view) {
  const calls = []
  importApi.createImportJob = async (file, requestId) => { calls.push({ file, requestId }); return view }
  return calls
}

;(async () => {
  // ================= 反例1（红）：≥10MB .xlsx 不再拒绝，分流到服务端链 =================
  await test('反例1(红) >=10MB .xlsx: beforeUpload true + context.serverLane + importExcelWithXLSX routes to server chain', async () => {
    resetMocks()
    const p = page()
    const createCalls = recordCreate(CREATE_VIEW)
    const previewCalls = []
    importApi.getImportJob = async () => { throw Object.assign(new Error('poll-stop'), { code: 500 }) } // 反例1 只看分流，不让链走完
    importApi.previewImport = async (id, hash, rows) => { previewCalls.push({ id, hash, rows }); return serverPreview() }
    // 现状（红）：beforeUpload 对 ≥10MB 一刀拒绝返回 false；期望 true
    assert.strictEqual(p.beforeUpload(BIG_XLSX), true, '>=10MB .xlsx 必须放行（现状被 isLt10M 拒绝）')
    assert.strictEqual(p.isServerLaneFile(BIG_XLSX), true, 'isServerLaneFile 必须识别 >=10MB .xlsx 为服务端分道')
    const ctx = p.beginExcelImport(BIG_XLSX)
    assert.ok(ctx, 'beginExcelImport 必须创建导入 context')
    assert.strictEqual(ctx.serverLane, true, 'context 必须带 serverLane: true 标记')
    // 分流：importExcelWithXLSX 必须路由到服务端链（createImportJob 被调用、本地 FileReader 未启动、预览未触达）
    p.pendingExcelImport = null
    await p.importExcelWithXLSX(BIG_XLSX)
    assert.strictEqual(createCalls.length, 1, '必须调用 createImportJob（服务端链入口）')
    assert.ok(/^c3-/.test(createCalls[0].requestId), 'requestId 必须是 c3- 前缀，实际: ' + createCalls[0].requestId)
    assert.strictEqual(readers.length, 0, '服务端分道不得启动本地 FileReader')
    assert.strictEqual(previewCalls.length, 0, '分流失败路径不得触达预览')
    assert.strictEqual(p.loaded, 0, '分流失败路径不得建新档')
    // ≥10MB .xls 维持拒绝，提示改为"另存为 .xlsx"
    p.pendingExcelImport = null
    const bigXls = { name: 'big.xls', size: 10 * 1024 * 1024 + 7, type: 'application/vnd.ms-excel' }
    assert.strictEqual(p.beforeUpload(bigXls), false, '>=10MB .xls 必须维持拒绝')
    assert.ok(p.errors.some(e => e.includes('另存为 .xlsx')), '.xls 拒绝提示必须为"大文件请另存为 .xlsx 后导入（服务端仅支持 .xlsx）"，实际: ' + JSON.stringify(p.errors))
    // requestId 生成：c3- 前缀 + 唯一
    const idA = p.genRequestId(), idB = p.genRequestId()
    assert.notStrictEqual(idA, idB, 'genRequestId 必须每次生成新值')
  })

  // ================= 反例2（红）：服务端链 SUCCEEDED → 有界预览重放建新档 =================
  await test('反例2(红) server chain SUCCEEDED: bounded preview opens a READ-ONLY table (no workbook, no document, no save)', async () => {
    resetMocks()
    const p = page()
    const beforeDocId = p.currentDocumentId
    const beforeSnapshot = JSON.stringify(p.snapshot)
    const createCalls = recordCreate(CREATE_VIEW)
    const pollCalls = [], previewCalls = []
    importApi.getImportJob = async id => { pollCalls.push(id); return { jobId: 'j-1', sourceContentHash: 'a'.repeat(64), status: 'SUCCEEDED' } }
    importApi.previewImport = async (id, hash, rows) => { previewCalls.push({ id, hash, rows }); return serverPreview() }
    await p.importExcelViaServer(BIG_XLSX)
    assert.strictEqual(createCalls.length, 1, 'createImportJob 必须调用一次')
    assert.deepStrictEqual(pollCalls, ['j-1'], '轮询必须用创建返回的 jobId')
    assert.strictEqual(previewCalls.length, 1, 'previewImport 必须调用一次')
    assert.strictEqual(previewCalls[0].hash, 'a'.repeat(64), '预览必须用 sourceContentHash 作为 sourceHash 参数')
    assert.strictEqual(previewCalls[0].rows, 50, '预览 rows 必须固定 50')
    // 只读预览（D-C4-01 范围收缩）：绝不建工作簿/文档，也不触发保存与重放
    assert.strictEqual(p.loaded, 0, '只读预览不得调用 loadUniverWorkbook 建档')
    assert.strictEqual(p.saved, 0, '只读预览不得触发保存')
    assert.strictEqual(p.backups.length, 0, '只读预览不需要本地备份（不改动当前工作区）')
    assert.strictEqual(p.currentDocumentId, beforeDocId, '当前文档不得被替换')
    assert.strictEqual(JSON.stringify(p.snapshot), beforeSnapshot, '当前工作区快照不得被改动')
    // 只读表格数据：有界、按预览行/列，不按整本源（totalRowCount=123456）
    assert.ok(p.serverPreview, '必须建立只读预览数据')
    assert.strictEqual(p.serverPreviewVisible, true, '只读预览必须打开')
    assert.strictEqual(p.serverPreview.rowCount, 3, '预览行数=服务端返回行数')
    assert.notStrictEqual(p.serverPreview.rowCount, 123456, '预览绝不按整本源行数展开')
    assert.strictEqual(p.serverPreview.totalRowCount, 123456, '源总行数仅作提示展示')
    // vm 跨 realm：数组原型不同，deepStrictEqual 会误判，统一 JSON 归一后比较
    assert.strictEqual(JSON.stringify(p.serverPreview.cols), JSON.stringify([0, 1, 2]), '列集合来自预览实际返回的列')
    assert.strictEqual(p.serverPreview.cellCount, 6, '单元格计数=预览实际返回的格数')
    // 公式以"原文 + 源缓存"展示，不注册、不重算
    const formulaCell = p.serverPreview.rows[0].cells['2']
    assert.strictEqual(formulaCell.f, 'A1*B1', '公式原文必须保留在预览数据中')
    assert.strictEqual(p.previewCellText(formulaCell), 'A1*B1  [源缓存 13]', '公式格展示必须同时给出原文与源缓存')
    assert.strictEqual(p.previewCellText({ t: 2, v: L29 }), "'" + L29 + "'", '保精度字面量必须原样逐字符展示')
    // 边界文案
    assert.ok(String(p.statusMessage).includes('只读预览') && String(p.statusMessage).includes('不提供编辑'), '状态消息必须声明只读与不可编辑，实际: ' + p.statusMessage)
  })

  // ================= 反例3（红）：FAILED + 预算拒绝 → 结构化展示不吞错 =================
  await test('反例3(红) FAILED + budget refusal: structured kind/limit/observed shown, no workbook built', async () => {
    resetMocks()
    const p = page()
    recordCreate(CREATE_VIEW)
    const previewCalls = []
    importApi.getImportJob = async () => ({ jobId: 'j-1', status: 'FAILED', failReason: 'IMPORT_BUDGET_EXCEEDED: ROWS 上限 100000，观察值 250000' })
    importApi.previewImport = async (id, hash, rows) => { previewCalls.push({ id, hash, rows }); return serverPreview() }
    await p.importExcelViaServer(BIG_XLSX)
    // 不吞错：结构化 kind/limit/observed + msg 原文必须出现在 $modal 与状态消息
    const shown = p.errors.join(' | ')
    assert.ok(shown.includes('IMPORT_BUDGET_EXCEEDED'), '必须展示 IMPORT_BUDGET_EXCEEDED，实际错误: ' + JSON.stringify(p.errors))
    assert.ok(shown.includes('ROWS'), '必须结构化列出 kind=ROWS，实际: ' + shown)
    assert.ok(shown.includes('100000'), '必须结构化列出 limit=100000，实际: ' + shown)
    assert.ok(shown.includes('250000'), '必须结构化列出 observed=250000，实际: ' + shown)
    assert.ok(shown.includes('IMPORT_BUDGET_EXCEEDED: ROWS 上限 100000，观察值 250000'), '必须展示 msg 原文，实际: ' + shown)
    assert.ok(String(p.statusMessage).includes('IMPORT_BUDGET_EXCEEDED'), '状态消息必须携带结构化错误')
    // 无档建立、不进预览
    assert.strictEqual(previewCalls.length, 0, 'FAILED 后不得请求预览')
    assert.strictEqual(p.loaded, 0, 'FAILED 后不得建新档')
    assert.strictEqual(p.saved, 0)
    assert.strictEqual(p.snapshot.sheets.s.cellData[0][0].v, 'old', '原页面内容必须保留')
    assert.strictEqual(p.pendingExcelImport, null, '失败后必须清理挂起导入状态')
  })

  // ================= 正例4：<10MB 本地解析行为不变 =================
  await test('正例4 <10MB: local parse lane unchanged (b10 guards still own this; page-level guard here)', async () => {
    resetMocks()
    const p = page()
    const createCalls = recordCreate(CREATE_VIEW)
    assert.strictEqual(p.beforeUpload(SMALL_FILE), true, '<10MB .xlsx 照旧放行')
    p.importExcelWithXLSX(SMALL_FILE)
    assert.strictEqual(readers.length, 1, '<10MB 仍走本地 FileReader 解析')
    assert.strictEqual(createCalls.length, 0, '<10MB 不得触发服务端链')
    readers[0].fire(localBytes)
    assert.strictEqual(p.loaded, 1, '本地解析建新档照旧')
    assert.strictEqual(p.saved, 1)
    assert.strictEqual(p.currentDocumentType, 'imported')
    assert.strictEqual(p.snapshot.sheets['sheet-0'].cellData[2][1].v, false, '本地布尔口径照旧（cellData 保留 JSON 布尔，由 SDK 边界归一）')
    assert.strictEqual(luckyCalls.length, 0, '主解析成功不得进备用方案')
  })

  // ================= 正例5：轮询超时 / 工作区中途失效 → 链路取消、无档建立 =================
  await test('正例5a poll timeout: structured IMPORT_POLL_TIMEOUT, chain cancelled, no workbook', async () => {
    resetMocks()
    const p = page()
    recordCreate(CREATE_VIEW)
    const previewCalls = []
    importApi.getImportJob = async () => ({ jobId: 'j-1', status: 'PARSING' })
    importApi.previewImport = async (id, hash, rows) => { previewCalls.push({ id, hash, rows }); return serverPreview() }
    await p.importExcelViaServer(BIG_XLSX)
    const shown = p.errors.join(' | ')
    assert.ok(shown.includes('IMPORT_POLL_TIMEOUT'), '轮询超时必须结构化报错 IMPORT_POLL_TIMEOUT，实际: ' + JSON.stringify(p.errors))
    assert.strictEqual(previewCalls.length, 0, '超时后不得请求预览')
    assert.strictEqual(p.loaded, 0, '超时后不得建新档')
    assert.strictEqual(p.saved, 0)
    assert.strictEqual(p.pendingExcelImport, null, '超时后必须清理挂起导入状态')
  })
  await test('正例5b workspace invalidated mid-chain (at create response / at poll response): chain cancelled, no workbook', async () => {
    for (const mode of ['create', 'poll']) {
      resetMocks()
      const p = page()
      const createCalls = recordCreate(JSON.parse(JSON.stringify(CREATE_VIEW)))
      const previewCalls = []
      importApi.getImportJob = async () => {
        if (mode === 'poll') p.snapshot.sheets.s.cellData[0][0].v = 'edited-during-poll' // 响应前工作区已变化
        return { jobId: 'j-1', sourceContentHash: 'a'.repeat(64), status: 'SUCCEEDED' }
      }
      importApi.previewImport = async (id, hash, rows) => { previewCalls.push({ id, hash, rows }); return serverPreview() }
      if (mode === 'create') {
        importApi.createImportJob = async (file, requestId) => {
          createCalls.push({ file, requestId })
          p.snapshot.sheets.s.cellData[0][0].v = 'edited-during-create' // 创建响应前工作区已变化
          return JSON.parse(JSON.stringify(CREATE_VIEW))
        }
      }
      await p.importExcelViaServer(BIG_XLSX)
      assert.strictEqual(previewCalls.length, 0, '[' + mode + '] 失效后不得请求预览')
      assert.strictEqual(p.loaded, 0, '[' + mode + '] 失效后不得建新档')
      assert.strictEqual(p.saved, 0, '[' + mode + '] 失效后不得自动保存')
      assert.strictEqual(p.snapshot.sheets.s.cellData[0][0].v, mode === 'create' ? 'edited-during-create' : 'edited-during-poll', '[' + mode + '] 用户编辑必须保留')
      assert.strictEqual(pendingNull(p), true, '[' + mode + '] 链路必须清理挂起状态')
    }
    function pendingNull(p) { return p.pendingExcelImport === null }
  })

  // ================= 正例6：>100MB 分流前拒绝 =================
  await test('正例6 >100MB: rejected before routing with backend SOURCE_BYTES cap message', async () => {
    resetMocks()
    const p = page()
    const createCalls = recordCreate(CREATE_VIEW)
    const huge = { name: 'huge.xlsx', size: 100 * 1024 * 1024 + 1, type: XLSX_MIME }
    assert.strictEqual(p.beforeUpload(huge), false, '>100MB 必须在分流前拒绝')
    assert.ok(p.errors.some(e => e.includes('100MB')), '拒绝提示必须说明 100MB 上限，实际: ' + JSON.stringify(p.errors))
    p.importExcelWithXLSX(huge)
    assert.strictEqual(createCalls.length, 0, '>100MB 不得进入服务端链')
    assert.strictEqual(readers.length, 0, '>100MB 不得启动本地解析')
    assert.strictEqual(p.loaded, 0)
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C4_IMPORT_ROUTING_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
