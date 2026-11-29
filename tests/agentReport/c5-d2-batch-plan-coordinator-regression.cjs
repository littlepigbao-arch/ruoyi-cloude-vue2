'use strict'
// C5-D2 前端批次协调器回归（失败先行）。
// 红线史实：C5-D1 后端已交付 /ai/agent/batch-plans 五端点（登记白名单 {transportVersion,requestId,workbookId,
// branchId,expectedDraftVersion,expectedBranchVersion,loadedRevision,overwrite,sheets[{sheetId,startRow,
// startColumn,values}]}，明确拒绝 writeScopes/activeSheetId），但前端无任何批次计划客户端与协调器：
// agent.js 只有批次进度查询与 reconcile，AgentTaskPanel 只能逐次受控写入，无多 Sheet 一次确认/逐 Sheet 状态/
// 批次进度（persistedCount/total 真实值）。
// 复用 c4-readonly 的 .vue 装载 + 可控桩模式（真实 Vue/组件实例，'@/api/ai/agent'、'@/api/ai/dataset'、
// controlled-write-executor 可控桩，axios 与 '@/utils/auth' 桩装载 agent.js）。无浏览器/无后端/无网络。
// 覆盖（D2 任务书测试清单）：
//   T1  登记请求形状：白名单逐字段（顶层与 Sheet 级 exact key 集，无 writeScopes/activeSheetId/entryPoint）
//   T2  requestId 重试保留：传输未知失败 → 同一冻结请求重试（同 requestId 同载荷），不走核实
//   T3  登记超时走核实：resolve-create 载荷 {transportVersion:2,requestId,workbookId,branchId,requestDigest}，
//       requestDigest 与后端 Jackson 规范化（Java 探针向量）逐字节一致
//   T4  creationVerified=false 不是"未创建"证明 → RESULT_UNKNOWN 保持保护，不换 requestId 另建
//   T5  跨用户 409 消息透传（definitive，无重试无核实）；413/400 服务端消息逐字透传
//   T6  epoch 隔离：切换工作簿后旧协调器停止——claim 前后两个断点都不执行/不回执/不回填
//   T7  逐 Sheet 串行顺序：register→sheet0 全部批次→continuePlan(1)→sheet1 批次→getPlan，严格串行
//   T8  续派版本三元组来源：expectedDraftVersion/loadedRevision 取上一 Sheet 终态 checkpoint，
//       expectedBranchVersion 保留计划基线；外部版本变化拒绝后不得自动换新基线重试
//   T9  取消竞态：取消先提交 → cancelBatchPlan({transportVersion:2}) 恰一次，后续续派/领取拒绝；
//       登记中取消 → 登记完成后先取消再停；服务端 BATCH_PLAN_STOPPED 409 透传不重试
//   T10 claim 契约完整性：replayAllowed=false / 缺 claimToken / 缺 manifest / batchIndex 不符 → 不执行不回执
//   T11 receipt 幂等重传：传输失败重传同一回执恰一次，SDK 执行恰一次；两次失败 → RESULT_UNKNOWN 不重做
//   T12 lease-heartbeat：heartbeatTick 按当前子任务 runId+fence 心跳；definitive 心跳失败 → 停止后续派发
//   T13 执行身份绑定：applyControlled 收到的清单 = 服务器 manifest 原文 + workbook/branch/loadedRevision
//       + (runId,effectId,batchId,batchIndex,paramsHash,fencingToken) 批次身份，callId 以批次身份派生
//   T14 receipt 白名单载荷：ok=true 恰 9 字段无 error；ok=false 携 error 无 cells 且此后不接纳不续派
//   T15 计划成功判定：所有 Sheet 收敛 + getPlan COMPLETED + persistedCount==totalBatches 才成功；
//       getPlan 未收敛 → 拒绝假成功；每批保存后逐次接纳（reload+版本探针核对 checkpoint）
//   T16 fence 来源：claim 的 fencingToken 来自 GET run 服务器最新栅栏
//   T17 面板 proposeBatchPlan：冻结提案（确认后改源数据不影响请求）、服务端同口径切批估算、非法形状拒绝
//   T18 面板一次确认界面：工作簿/分支、各 Sheet 范围与行列数、统一覆盖政策、总批数预算、部分保存不回滚提示
//   T19 面板批次进度：persistedCount/total 与逐 Sheet 状态来自服务端事实；无定时器假增长（不安排 setInterval）
//   T20 面板 epoch 隔离：切换工作簿后旧事件不回填 batchRunState
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const Vue = require(path.join(root, 'node_modules/vue'))
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const dir = path.join(root, 'src/views/application/agentReport')

let failures = 0, passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.stack) }
}

// ---------- 装载器（c4-readonly 同款：可控桩 + 相对路径真实装载） ----------
let agentApi = {}, datasetApi = {}
const cache = new Map()
function load(file) {
  if (cache.has(file)) return cache.get(file)
  let src = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.vue')) src = src.match(/<script>([\s\S]*?)<\/script>/)[1]
  const module = { exports: {} }
  cache.set(file, module)
  const code = babel.transformSync(src, { configFile: false, babelrc: false, plugins: [plugin] }).code
  vm.runInNewContext(code, {
    module, exports: module.exports, console, performance, Blob, process,
    sessionStorage: { setItem() {}, getItem() { return null }, removeItem() {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    require: name => {
      if (name === '@/api/ai/agent') return new Proxy({}, { get: (_, k) => agentApi[k] })
      if (name === '@/api/ai/dataset') return new Proxy({}, { get: (_, k) => datasetApi[k] })
      if (name.includes('controlled-write-executor')) return { createOrResolveControlledRun: async () => ({}) }
      if (name === 'axios' || name === '@/utils/auth') return agentJsRequire(name)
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
// agent.js 装载（axios 桩可编程响应/异常）
let httpCalls = [], httpHandlers = []
function agentJsRequire(name) {
  if (name === '@/utils/auth') return { getToken: () => 'token-x' }
  return { create: () => ({ request: async config => {
    httpCalls.push(config)
    if (!httpHandlers.length) throw Object.assign(new Error('no http handler'), { isAxiosError: true })
    const handler = httpHandlers.shift()
    return handler(config)
  } }) }
}

const executorFile = path.join(dir, 'batch-write-executor.js')
const agentJsFile = path.join(root, 'src/api/ai/agent.js')
const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const panelSource = fs.readFileSync(panelFile, 'utf8')
const template = panelSource.slice(panelSource.indexOf('<template>') + '<template>'.length, panelSource.lastIndexOf('</template>'))

// ---------- 夹具：后端 D1 契约形状 ----------
const REQ_BASE = { transportVersion: 2, requestId: 'req-plan-1', workbookId: 10, branchId: 100,
  expectedDraftVersion: 3, expectedBranchVersion: 12, loadedRevision: 'hash-base', overwrite: 'confirmed' }
function sheetEntry(i, rows, cols) {
  const values = []
  for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < cols; c++) row.push('v' + i + '-' + r + '-' + c); values.push(row) }
  return { sheetId: 'sheet-' + i, startRow: i, startColumn: 0, values }
}
// 服务端切批口径：rowsPerBatch = floor(1000/width)，batchCount = ceil(h/rowsPerBatch)
function batchEstimate(rows, cols) { const per = Math.floor(1000 / cols); return Math.ceil(rows / per) }
function planRequest(sheets) { return Object.assign({}, REQ_BASE, { sheets }) }
function progressView(runId, effectId, opts) {
  const over = opts || {}
  const total = over.totalBatches == null ? 2 : over.totalBatches
  const persisted = over.persistedCount == null ? 0 : over.persistedCount
  return { runId, effectId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, status: over.status || 'EXECUTING',
    batchContractVersion: 1, totalBatches: total, effectStatus: over.effectStatus || 'CLAIMED',
    batches: [], persistedCount: persisted, actualProgress: total ? Math.floor(persisted * 100 / total) : 0,
    nextBatchIndex: over.nextBatchIndex == null ? persisted : over.nextBatchIndex,
    journalRule: '未物化批次仅显示检查点已保存，不渲染完成或可回滚状态',
    checkpoint: { state: 'SAVED', batchIndex: over.checkpointBatchIndex == null ? persisted - 1 : over.checkpointBatchIndex,
      savedDraftVersion: over.savedDraftVersion == null ? 3 + persisted : over.savedDraftVersion,
      contentHash: over.contentHash == null ? 'hash-' + persisted : over.contentHash } }
}
function creationOf(runId, effectId, requestId) {
  return { runId, effectId, requestId, kind: 'BATCH_WRITE', workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId }
}
function planProjection(planId, sheets) {
  return { planId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, overwrite: REQ_BASE.overwrite,
    totalBatches: sheets.reduce((n, s) => n + s.totalBatches, 0), persistedCount: sheets.reduce((n, s) => n + s.persistedCount, 0),
    status: sheets.every(s => s.status === 'COMPLETED') ? 'COMPLETED' : (sheets[0].status === 'COMPLETED' ? 'ACTIVE' : 'ACTIVE'),
    sheets }
}
function sheetRow(i, over) {
  const rows = 2, cols = 2, total = batchEstimate(rows, cols)
  return Object.assign({ sheetIndex: i, sheetId: 'sheet-' + i, range: 'A' + (i + 1) + ':B' + (i + rows), rowCount: rows, columnCount: cols,
    totalBatches: total, status: 'NOT_STARTED', persistedCount: 0 }, over || {})
}
function registerResponse(planId, sheets) {
  return { progress: progressView(planId, 'effect-0', { totalBatches: sheets[0].totalBatches, persistedCount: 0, effectStatus: 'PREPARED', checkpointBatchIndex: -1, savedDraftVersion: 3, contentHash: 'hash-base' }),
    creation: creationOf(planId, 'effect-0', REQ_BASE.requestId), plan: planProjection(planId, sheets) }
}
function claimContract(effectId, runId, index, over) {
  return Object.assign({ batchContractVersion: 1, batchId: 'batch-' + index, batchIndex: index, effectId, runId,
    chunkRef: 'chunk-' + index, chunkRows: 2, rowStart: index * 2, verificationSpecId: 'vs-' + index, paramsHash: 'ph-' + index,
    status: 'DISPATCHED', fencingToken: 7, argsHash: 'ph-' + index,
    manifest: { transportVersion: 2, overwrite: REQ_BASE.overwrite, writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }],
      actions: [{ schemaVersion: '2.0', type: 'setValues', target: { sheetId: 'sheet-0', range: 'A1:B2' }, values: [['a', 'b'], ['c', 'd']] }],
      cells: [{ sheetId: 'sheet-0', row: 0, column: 0, value: 'a', before: {} }, { sheetId: 'sheet-0', row: 0, column: 1, value: 'b', before: {} },
        { sheetId: 'sheet-0', row: 1, column: 0, value: 'c', before: {} }, { sheetId: 'sheet-0', row: 1, column: 1, value: 'd', before: {} }] },
    claimToken: 'token-' + index }, over || {})
}
function runView(runId, fence) {
  return { runId, kind: 'BATCH_WRITE', requestId: 'child', workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId,
    status: 'EXECUTING', version: 1, fencingToken: fence == null ? 7 : fence }
}
function workspaceStub() {
  const calls = { applyControlled: [], reload: [], lock: [], probe: [], prepare: [] }
  const reloadAccepted = [] // 每次 reload 后探针应看到的 (draftVersion, loadedRevision)
  let accepted = { draftVersion: 3, branchVersion: 12, loadedRevision: 'hash-base' }
  const ws = {
    calls,
    lock: v => calls.lock.push(v),
    captureAuthorization: () => { calls.probe.push(1); return { identity: { workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId },
      loadedRevision: accepted.loadedRevision, draftVersion: accepted.draftVersion, branchVersion: accepted.branchVersion,
      fingerprint: 'fp', activeSheetId: 'sheet-0', writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }] } },
    prepare: async authorization => { calls.prepare.push(authorization); return { branchId: REQ_BASE.branchId, draftVersion: 3,
      branchVersion: 12, loadedRevision: 'hash-base', revision: 'rev', snapshot: {}, activeSheetId: 'sheet-0', writeScopes: authorization.writeScopes } },
    applyControlled: async manifest => { calls.applyControlled.push(manifest); return { ok: true,
      cells: (manifest.cells || []).map(c => ({ sheetId: c.sheetId, row: c.row, column: c.column, value: c.value, formula: '' })) } },
    reload: async (isCurrent, options) => { calls.reload.push({ options, isCurrentResult: typeof isCurrent === 'function' ? isCurrent() : null })
      if (reloadAccepted.length) accepted = reloadAccepted.shift()
      return { draftVersion: accepted.draftVersion, loadedRevision: accepted.loadedRevision } },
    expectAccepted(draftVersion, loadedRevision) { reloadAccepted.push({ draftVersion, loadedRevision }) },
    setAccepted(v) { accepted = Object.assign({}, accepted, v) }
  }
  return ws
}
function apiStub() {
  const calls = [], queues = {}
  for (const name of ['registerBatchPlan', 'resolveBatchPlanCreation', 'getBatchPlan', 'continueBatchPlanSheet',
    'cancelBatchPlan', 'claimBatch', 'submitBatchReceipt', 'getAgent', 'agentRequest']) queues[name] = []
  const make = name => (...args) => {
    calls.push({ method: name, args })
    const q = queues[name]
    if (!q.length) return Promise.reject(new Error('unexpected api call: ' + name))
    const next = q.shift()
    return typeof next === 'function' ? next(args) : Promise.resolve(next)
  }
  const api = { registerBatchPlan: make('registerBatchPlan'), resolveBatchPlanCreation: make('resolveBatchPlanCreation'),
    getBatchPlan: make('getBatchPlan'), continueBatchPlanSheet: make('continueBatchPlanSheet'),
    cancelBatchPlan: make('cancelBatchPlan'), claimBatch: make('claimBatch'), submitBatchReceipt: make('submitBatchReceipt'),
    getAgent: make('getAgent'), agentRequest: make('agentRequest') }
  return { api, calls, queues }
}
const unknownTransport = message => Object.assign(new Error(message || 'network unreachable'), { hasServerResponse: false, transportUnknown: true })
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }

// 单 Sheet 双批完整通过夹具（1 张 Sheet、2 批）：登记 → claim0 → receipt0 → claim1 → receipt1 → getPlan
function happySingleSheetQueues(stub, planId, ws) {
  const s0 = sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })
  stub.queues.registerBatchPlan.push(registerResponse(planId, [s0]))
  stub.queues.getAgent.push(runView(planId, 7))
  stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
  ws.expectAccepted(4, 'hash-1')
  stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 1, nextBatchIndex: 1, effectStatus: 'CLAIMED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
  stub.queues.getAgent.push(runView(planId, 7))
  stub.queues.claimBatch.push(claimContract('effect-0', planId, 1, { batchId: 'batch-1' }))
  ws.expectAccepted(5, 'hash-2')
  stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 2, nextBatchIndex: 2, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 5, contentHash: 'hash-2', checkpointBatchIndex: 1 }))
  const done0 = sheetRow(0, { status: 'COMPLETED', runId: planId, effectId: 'effect-0', persistedCount: 2, totalBatches: 2 })
  stub.queues.getBatchPlan.push(planProjection(planId, [done0]))
  return stub
}

;(async () => {
  // ================= PART B：requestDigest 与后端 Jackson 规范化逐字节一致（Java 探针向量） =================
  await test('T3a batchRequestDigest 与后端 WriteManifest.digest（Jackson 2.13.5/Java8 探针）向量一致：整数科学计数、小数去尾零', async () => {
    const executor = load(executorFile)
    const vector1 = { transportVersion: 2, requestId: 'req-1', workbookId: 10, branchId: 100, expectedDraftVersion: -1,
      expectedBranchVersion: 0, loadedRevision: 'abc', overwrite: 'confirmed',
      sheets: [{ sheetId: 'sheet-1', startRow: 0, startColumn: 10, values: [['a', 100, 1.5, true, null], ['b', 200, 2.5, false, null]] }] }
    assert.strictEqual(executor.batchRequestDigest(vector1),
      'b3b8dcad9338c20352922a8c1628d168984279a05564ce5269fd9fe4331279f6',
      '向量1（workbookId 10→1E+1、100→1E+2、startColumn 10→1E+1）必须与 Java 探针一致')
    const vector2 = { transportVersion: 2, requestId: 'req-2', workbookId: 3, branchId: 7, expectedDraftVersion: 100,
      expectedBranchVersion: 12, loadedRevision: 'hash-2', overwrite: 'empty-only',
      sheets: [{ sheetId: 's-A', startRow: 5, startColumn: 0, values: [[1000, 0.1, '中文'], [2, 3.0, false]] },
        { sheetId: 's-B', startRow: 0, startColumn: 0, values: [['x'], ['y']] }] }
    assert.strictEqual(executor.batchRequestDigest(vector2),
      'b97944138c352d820ff11ee890141ee3b93b838ed443c4a3101c850b302e1bea',
      '向量2（1000→1E+3、3.0→3、中文原样）必须与 Java 探针一致')
  })

  await test('T3b 键序无关性：同内容不同键序/数字文本形式的请求必须得到相同 requestDigest', async () => {
    const executor = load(executorFile)
    const a = { transportVersion: 2, requestId: 'r', workbookId: 2, branchId: 4, expectedDraftVersion: 100, expectedBranchVersion: 0,
      loadedRevision: 'h', overwrite: 'confirmed', sheets: [{ sheetId: 's', startRow: 0, startColumn: 0, values: [[10, 1.5]] }] }
    const b = { sheets: [{ startColumn: 0, startRow: 0, sheetId: 's', values: [[10.0, 1.5]] }], overwrite: 'confirmed',
      loadedRevision: 'h', expectedBranchVersion: 0, expectedDraftVersion: 100.0, branchId: 4, workbookId: 2, requestId: 'r', transportVersion: 2 }
    assert.strictEqual(executor.batchRequestDigest(a), executor.batchRequestDigest(b),
      '键序与 10/10.0/100/100.0 的文本形式差异必须归一化到同一摘要')
  })

  // ================= PART A：agent.js 批次计划客户端（错误语义） =================
  await test('A1 registerBatchPlan 走 POST /ai/agent/batch-plans，HTTP 200 外壳 code=200 返回 body.data；错误外壳 code!=200 抛 Error 携带业务 code', async () => {
    httpCalls = []; httpHandlers = []
    const agentJs = load(agentJsFile)
    httpHandlers.push(() => ({ data: { code: 200, data: { plan: { planId: 'p1' } } } }))
    const payload = planRequest([sheetEntry(0, 1, 1)])
    const out = await agentJs.registerBatchPlan(payload)
    assert.deepStrictEqual(out, { plan: { planId: 'p1' } })
    assert.strictEqual(httpCalls.length, 1)
    assert.strictEqual(httpCalls[0].url, '/ai/agent/batch-plans', '必须 POST /ai/agent/batch-plans，实际 ' + httpCalls[0].url)
    assert.strictEqual(httpCalls[0].method, 'post')
    assert.deepStrictEqual(httpCalls[0].data, payload)
    httpHandlers.push(() => ({ data: { code: 409, msg: '任务不存在或无权访问' } }))
    await assert.rejects(() => agentJs.getBatchPlan('nope'), e => e.code === 409 && e.message === '任务不存在或无权访问' && e.definitive === true)
    // 取消载荷恰 {transportVersion:2}；续派载荷为版本三元组 + transportVersion:2（跨 realm 比较 JSON 归一）
    httpHandlers.push(config => { assert.deepStrictEqual(JSON.parse(JSON.stringify(config.data)), { transportVersion: 2 }); return { data: { code: 200, data: { planId: 'p1' } } } })
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await agentJs.cancelBatchPlan('p1'))), { planId: 'p1' })
    httpHandlers.push(config => { assert.deepStrictEqual(JSON.parse(JSON.stringify(config.data)), { transportVersion: 2, expectedDraftVersion: 5, expectedBranchVersion: 12, loadedRevision: 'hash-5' }); return { data: { code: 200, data: {} } } })
    await agentJs.continueBatchPlanSheet('p1', 1, { transportVersion: 2, expectedDraftVersion: 5, expectedBranchVersion: 12, loadedRevision: 'hash-5' })
    assert.ok(httpCalls.some(c => c.url === '/ai/agent/batch-plans/p1/cancel'))
    assert.ok(httpCalls.some(c => c.url === '/ai/agent/batch-plans/p1/sheets/1'))
  })

  await test('A2 网关 413：axios 级错误按响应体逐字透传 msg/code=413/definitive，不客户端改写', async () => {
    httpCalls = []; httpHandlers = []
    const agentJs = load(agentJsFile)
    httpHandlers.push(() => { throw Object.assign(new Error('Request failed with status code 413'),
      { isAxiosError: true, response: { status: 413, data: { code: 413, msg: '请求体超过 4 MiB 上限（4194304 字节），已拒绝' } } }) })
    await assert.rejects(() => agentJs.registerBatchPlan(planRequest([sheetEntry(0, 1, 1)])),
      e => e.message === '请求体超过 4 MiB 上限（4194304 字节），已拒绝' && e.code === 413 && e.definitive === true && e.hasServerResponse === true,
      '413 必须如实透传服务端消息且判为 definitive')
  })

  await test('A3 网关 400 改写预检/UTF-8：服务端消息逐字透传（definitive）；无响应传输失败标记 transportUnknown 不判 definitive', async () => {
    httpCalls = []; httpHandlers = []
    const agentJs = load(agentJsFile)
    httpHandlers.push(() => { throw Object.assign(new Error('Request failed with status code 400'),
      { isAxiosError: true, response: { status: 400, data: { code: 400, msg: '请求体包含将被安全过滤改写的字符' } } }) })
    await assert.rejects(() => agentJs.registerBatchPlan(planRequest([sheetEntry(0, 1, 1)])),
      e => e.message === '请求体包含将被安全过滤改写的字符' && e.code === 400 && e.definitive === true)
    httpHandlers.push(() => { const e = new Error('timeout of 60000ms exceeded'); e.isAxiosError = true; e.code = 'ECONNABORTED'; throw e })
    await assert.rejects(() => agentJs.registerBatchPlan(planRequest([sheetEntry(0, 1, 1)])),
      e => e.hasServerResponse === false && e.transportUnknown === true && e.definitive === undefined,
      '超时/无响应必须标记传输未知（不是 definitive 拒绝）')
  })

  // ================= PART C：批次协调器协议 =================
  await test('T1 登记请求形状：顶层与 Sheet 级白名单逐字段 exact，无 writeScopes/activeSheetId/entryPoint', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = happySingleSheetQueues(apiStub(), 'plan-1', ws)
    const request = planRequest([sheetEntry(0, 2, 2)])
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    await coordinator.run()
    const register = stub.calls.find(c => c.method === 'registerBatchPlan')
    assert.ok(register, '必须调用 registerBatchPlan')
    const sent = register.args[0]
    assert.deepStrictEqual(Object.keys(sent).sort(),
      ['branchId', 'expectedBranchVersion', 'expectedDraftVersion', 'loadedRevision', 'overwrite', 'requestId', 'sheets', 'transportVersion', 'workbookId'],
      '顶层必须恰为白名单九字段，实际: ' + JSON.stringify(Object.keys(sent).sort()))
    assert.strictEqual(sent.transportVersion, 2)
    assert.strictEqual(sent.requestId, 'req-plan-1')
    assert.deepStrictEqual(Object.keys(sent.sheets[0]).sort(), ['sheetId', 'startColumn', 'startRow', 'values'],
      'Sheet 级必须恰为 sheetId/startRow/startColumn/values，实际: ' + JSON.stringify(Object.keys(sent.sheets[0]).sort()))
    const scan = JSON.stringify(sent)
    assert.ok(!scan.includes('writeScopes'), '登记请求不得携带 writeScopes（后端 only() 明确拒绝）')
    assert.ok(!scan.includes('activeSheetId'), '登记请求不得携带 activeSheetId')
    assert.ok(!scan.includes('entryPoint'), '登记请求不得携带 entryPoint')
  })

  await test('T2 requestId 重试保留：传输未知失败 → 同一冻结请求重试（深相等），不走 resolve-create，流程继续', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport('网络中断')))
    const s0 = sheetRow(0, { status: 'EXECUTING', runId: 'plan-2', effectId: 'effect-0', persistedCount: 0 })
    stub.queues.registerBatchPlan.push(registerResponse('plan-2', [s0]))
    // 重试成功后的余下流程
    stub.queues.getAgent.push(runView('plan-2', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-2', 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView('plan-2', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-2', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-2', effectId: 'effect-0', persistedCount: 1 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    const result = await coordinator.run()
    assert.strictEqual(result.planId, 'plan-2')
    const registers = stub.calls.filter(c => c.method === 'registerBatchPlan')
    assert.strictEqual(registers.length, 2, '登记必须恰好重试一次，实际 ' + registers.length)
    assert.deepStrictEqual(registers[0].args[0], registers[1].args[0], '重试必须保留原始冻结请求（同 requestId 同载荷）')
    assert.strictEqual(registers[1].args[0].requestId, 'req-plan-1', '重试不得换 requestId')
    assert.ok(!stub.calls.some(c => c.method === 'resolveBatchPlanCreation'), '重试成功不得再走创建核实')
  })

  await test('T3 登记两次传输未知 → resolve-create 载荷 exact（含与 Java 探针一致的 requestDigest），核实成功后流程继续', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    stub.queues.resolveBatchPlanCreation.push(Object.assign(registerResponse('plan-3', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-3', effectId: 'effect-0', persistedCount: 0 })]), { creationVerified: true }))
    stub.queues.getAgent.push(runView('plan-3', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-3', 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView('plan-3', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-3', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-3', effectId: 'effect-0', persistedCount: 1 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    const result = await coordinator.run()
    assert.strictEqual(result.planId, 'plan-3')
    const resolve = stub.calls.find(c => c.method === 'resolveBatchPlanCreation')
    assert.ok(resolve, '登记持续传输未知必须走创建核实')
    const sent = resolve.args[0]
    assert.deepStrictEqual(Object.keys(sent).sort(), ['branchId', 'requestDigest', 'requestId', 'transportVersion', 'workbookId'],
      'resolve-create 必须恰为五字段（requestDigest 形式），实际: ' + JSON.stringify(Object.keys(sent).sort()))
    assert.strictEqual(sent.transportVersion, 2)
    assert.strictEqual(sent.requestId, 'req-plan-1', '核实必须保留原 requestId')
    assert.strictEqual(String(sent.workbookId), '10')
    assert.strictEqual(String(sent.branchId), '100')
    assert.strictEqual(sent.requestDigest, executor.batchRequestDigest(request), 'requestDigest 必须是对原始冻结请求的规范化摘要')
    const registers = stub.calls.filter(c => c.method === 'registerBatchPlan')
    assert.strictEqual(registers.length, 2, '核实路径不得第三次登记')
  })

  await test('T4 creationVerified=false 不是"未创建"证明：RESULT_UNKNOWN 保持保护，不换 requestId 重新登记、不派发', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    stub.queues.resolveBatchPlanCreation.push({ creationVerified: false })
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    await assert.rejects(() => coordinator.run(), e => e.creationUncertain === true && /RESULT_UNKNOWN/.test(e.message) && /核实|未创建|保护/.test(e.message),
      'creationVerified=false 必须以 creationUncertain 拒绝（空查询不是未创建证明）')
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 2, '不得换 requestId 第三次登记')
    assert.ok(!stub.calls.some(c => c.method === 'claimBatch'), '未核实前不得派发')
    assert.ok(!ws.calls.lock.includes(false), '协调器不得释放工作区保护')
  })

  await test('T5 跨用户 409 / 413 / 400 definitive 错误逐字透传：不重试、不核实、消息原样', async () => {
    const executor = load(executorFile)
    for (const [code, message] of [[409, '任务不存在或无权访问'], [413, '请求体超过 4 MiB 上限（4194304 字节），已拒绝'], [400, '请求体包含将被安全过滤改写的字符']]) {
      const ws = workspaceStub()
      const stub = apiStub()
      stub.queues.registerBatchPlan.push(() => Promise.reject(Object.assign(new Error(message), { code, definitive: true, hasServerResponse: code !== 409 })))
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 1, 1)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => e.message === message && e.code === code && e.definitive === true,
        'code ' + code + ' 必须逐字透传服务端消息')
      assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 1, 'definitive 错误不得重试')
      assert.ok(!stub.calls.some(c => c.method === 'resolveBatchPlanCreation'), 'definitive 错误不得走核实')
      assert.ok(!ws.calls.lock.includes(false), '失败路径不得释放保护')
    }
  })

  await test('T6 epoch 隔离：切换工作簿后（isCurrent=false）登记响应/claim 响应均不接纳——不执行、不回执、不派发', async () => {
    const executor = load(executorFile)
    let current = false // 一开始就切换：登记响应不得接纳
    const ws = workspaceStub()
    const stub = apiStub()
    stub.queues.registerBatchPlan.push(registerResponse('plan-6', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-6', effectId: 'effect-0', persistedCount: 0 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => current, onEvent: () => {}, api: stub.api })
    await assert.rejects(() => coordinator.run(), e => /页面或工作簿已切换|RESULT_UNKNOWN/.test(e.message), '登记响应到达前页面已切换必须停止')
    assert.ok(!stub.calls.some(c => c.method === 'getAgent' || c.method === 'claimBatch'), '切换后不得派发')
    // 第二断点：claim 响应到达后切换 → 不执行不回执
    current = true
    const ws2 = workspaceStub()
    const stub2 = apiStub()
    stub2.queues.registerBatchPlan.push(registerResponse('plan-6b', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-6b', effectId: 'effect-0', persistedCount: 0 })]))
    stub2.queues.getAgent.push(runView('plan-6b', 7))
    let releaseClaim6b
    stub2.queues.claimBatch.push(() => new Promise(resolve => { releaseClaim6b = () => resolve(claimContract('effect-0', 'plan-6b', 0)) }))
    const coordinator2 = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws2, isCurrent: () => current, onEvent: () => {}, api: stub2.api })
    const runPromise = coordinator2.run().catch(e => e)
    await flush()
    current = false // claim 挂起期间切换工作簿
    releaseClaim6b()
    const error = await runPromise
    assert.ok(/页面或工作簿已切换|RESULT_UNKNOWN/.test(String(error && error.message)), 'claim 响应后必须停止，实际: ' + (error && error.message))
    assert.strictEqual(ws2.calls.applyControlled.length, 0, '切换后不得执行旧批次')
    assert.ok(!stub2.calls.some(c => c.method === 'submitBatchReceipt'), '切换后不得提交旧回执')
    assert.ok(!ws2.calls.lock.includes(false), '旧协调器不得误释放保护')
  })

  await test('T7 逐 Sheet 串行：register→sheet0 全部批次→continuePlan(1)→sheet1→getPlan 严格顺序，无并发领取', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2), sheetEntry(1, 2, 2)])
    const s0 = sheetRow(0, { status: 'EXECUTING', runId: 'plan-7', effectId: 'effect-0', persistedCount: 0 })
    const s1 = sheetRow(1, { status: 'NOT_STARTED' })
    stub.queues.registerBatchPlan.push(registerResponse('plan-7', [s0, s1]))
    // sheet0：2 批
    stub.queues.getAgent.push(runView('plan-7', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-7', 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView('plan-7', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    // 续派 sheet1
    stub.queues.continueBatchPlanSheet.push({ progress: progressView('run-sheet1', 'effect-1', { totalBatches: 1, persistedCount: 0, effectStatus: 'PREPARED', checkpointBatchIndex: -1, savedDraftVersion: 4, contentHash: 'hash-1' }), creation: creationOf('run-sheet1', 'effect-1', 'plan-7:1') })
    stub.queues.getAgent.push(runView('run-sheet1', 8))
    stub.queues.claimBatch.push(claimContract('effect-1', 'run-sheet1', 0))
    ws.expectAccepted(5, 'hash-2')
    stub.queues.submitBatchReceipt.push(progressView('run-sheet1', 'effect-1', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 5, contentHash: 'hash-2', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-7', [
      sheetRow(0, { status: 'COMPLETED', runId: 'plan-7', effectId: 'effect-0', persistedCount: 1 }),
      sheetRow(1, { status: 'COMPLETED', runId: 'run-sheet1', effectId: 'effect-1', persistedCount: 1 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    const result = await coordinator.run()
    assert.strictEqual(result.planId, 'plan-7')
    const order = stub.calls.map(c => c.method).join('→')
    assert.strictEqual(order,
      'registerBatchPlan→getAgent→claimBatch→submitBatchReceipt→continueBatchPlanSheet→getAgent→claimBatch→submitBatchReceipt→getBatchPlan',
      '调用顺序必须严格串行，实际: ' + order)
    const continueCall = stub.calls.find(c => c.method === 'continueBatchPlanSheet')
    assert.ok(continueCall, '必须续派第二张 Sheet')
    assert.strictEqual(continueCall.args[0], 'plan-7')
    assert.strictEqual(continueCall.args[1], 1, '续派序号必须是 1')
  })

  await test('T8 续派版本三元组来源：expectedDraftVersion/loadedRevision 取上一 Sheet 终态 checkpoint，expectedBranchVersion 保留计划基线；外部版本变化拒绝后不自动换基线重试', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2), sheetEntry(1, 2, 2)])
    stub.queues.registerBatchPlan.push(registerResponse('plan-8', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-8', effectId: 'effect-0', persistedCount: 0 }), sheetRow(1, {})]))
    stub.queues.getAgent.push(runView('plan-8', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-8', 0))
    ws.expectAccepted(9, 'hash-final')
    // 上一 Sheet 终态 checkpoint：savedDraftVersion=9、contentHash=hash-final（与接纳探针一致）
    stub.queues.submitBatchReceipt.push(progressView('plan-8', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 9, contentHash: 'hash-final', checkpointBatchIndex: 0 }))
    stub.queues.continueBatchPlanSheet.push(() => Promise.reject(Object.assign(new Error('WRITE_VERSION_CONFLICT: 旧版本拒绝写入'), { code: 409, definitive: true })))
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    await assert.rejects(() => coordinator.run(), e => e.definitive === true && /WRITE_VERSION_CONFLICT/.test(e.message), '外部版本变化必须停住')
    const continueCall = stub.calls.find(c => c.method === 'continueBatchPlanSheet')
    const sent = JSON.parse(JSON.stringify(continueCall.args[2]))
    assert.deepStrictEqual(sent, { transportVersion: 2, expectedDraftVersion: 9, expectedBranchVersion: 12, loadedRevision: 'hash-final' },
      '版本三元组必须恰为 {transportVersion:2, 上一 Sheet checkpoint.savedDraftVersion, 计划基线 expectedBranchVersion, checkpoint.contentHash}，实际: ' + JSON.stringify(sent))
    assert.strictEqual(stub.calls.filter(c => c.method === 'continueBatchPlanSheet').length, 1, '版本拒绝后不得换新基线自动重试')
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 1, '版本拒绝后不得重新登记')
  })

  await test('T9 取消竞态：取消先提交 → cancelBatchPlan(planId) 恰一次，续派/领取被拒；登记中取消 → 登记后先取消再停', async () => {
    const executor = load(executorFile)
    // (a) sheet0 完成后、续派 sheet1 前请求取消：不得续派
    {
      const ws = workspaceStub()
      const stub = apiStub()
      const request = planRequest([sheetEntry(0, 1, 1), sheetEntry(1, 1, 1)])
      stub.queues.registerBatchPlan.push(registerResponse('plan-9', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-9', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 }), sheetRow(1, { totalBatches: 1 })]))
      stub.queues.getAgent.push(runView('plan-9', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-9', 0, { batchId: 'batch-0' }))
      ws.expectAccepted(4, 'hash-1')
      let releaseReceipt9
      stub.queues.submitBatchReceipt.push(() => new Promise(resolve => { releaseReceipt9 = () => resolve(progressView('plan-9', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 })) }))
      stub.queues.cancelBatchPlan.push(planProjection('plan-9', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-9', effectId: 'effect-0', persistedCount: 1, totalBatches: 1 }), sheetRow(1, { status: 'NOT_STARTED', totalBatches: 1 })]))
      const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      const runPromise = coordinator.run().catch(e => e)
      await flush() // 流程停在 sheet0 回执响应等待
      await coordinator.requestCancel() // 取消先提交（cancelRequested 同步生效）
      releaseReceipt9() // 回执到达并接纳后，下一 Sheet 续派必须被取消门拒绝
      const error = await runPromise
      const cancelCalls = stub.calls.filter(c => c.method === 'cancelBatchPlan')
      assert.strictEqual(cancelCalls.length, 1, 'cancelBatchPlan 必须恰调用一次')
      assert.deepStrictEqual(cancelCalls[0].args, ['plan-9'], '取消必须按计划身份调用，载荷 {transportVersion:2} 由批次客户端构造（A4 断言）')
      assert.ok(!stub.calls.some(c => c.method === 'continueBatchPlanSheet'), '取消后不得续派')
      assert.strictEqual(stub.calls.filter(c => c.method === 'claimBatch').length, 1, '取消前已完成的 sheet0 领取恰一次，取消后不得再领取')
      assert.ok(error && error.cancelled === true && /取消|停止/.test(String(error && error.message)), '取消必须以停止错误收尾，实际: ' + (error && error.message))
      assert.ok(!ws.calls.lock.includes(false), '取消路径不得释放保护')
    }
    // (b) 登记中请求取消：登记完成后先取消（登记不得丢弃——计划已创建），再停止
    {
      const ws = workspaceStub()
      const stub = apiStub()
      let release
      stub.queues.registerBatchPlan.push(() => new Promise(resolve => { release = resolve }))
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 1, 1)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      const runPromise = coordinator.run().catch(e => e)
      await flush()
      const cancelPromise = coordinator.requestCancel() // 登记尚未返回，planId 未知 → 不得瞎调
      await flush()
      assert.strictEqual(stub.calls.filter(c => c.method === 'cancelBatchPlan').length, 0, 'planId 未知时不得调用取消端点')
      const s0 = sheetRow(0, { status: 'EXECUTING', runId: 'plan-9b', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })
      release(registerResponse('plan-9b', [s0]))
      await cancelPromise
      const error = await runPromise
      const cancelCalls = stub.calls.filter(c => c.method === 'cancelBatchPlan')
      assert.strictEqual(cancelCalls.length, 1, '登记返回后必须立即取消已创建计划')
      assert.strictEqual(cancelCalls[0].args[0], 'plan-9b')
      assert.ok(!stub.calls.some(c => c.method === 'claimBatch'), '取消后不得领取')
      assert.ok(error && /取消|停止/.test(String(error && error.message)))
    }
    // (c) 服务端拒绝续派（取消先提交）：BATCH_PLAN_STOPPED 409 透传，不重试
    {
      const ws = workspaceStub()
      const stub = apiStub()
      const request = planRequest([sheetEntry(0, 1, 1), sheetEntry(1, 1, 1)])
      stub.queues.registerBatchPlan.push(registerResponse('plan-9c', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-9c', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 }), sheetRow(1, { totalBatches: 1 })]))
      stub.queues.getAgent.push(runView('plan-9c', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-9c', 0, { batchId: 'batch-0' }))
      ws.expectAccepted(4, 'hash-1')
      stub.queues.submitBatchReceipt.push(progressView('plan-9c', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
      stub.queues.continueBatchPlanSheet.push(() => Promise.reject(Object.assign(new Error('BATCH_PLAN_STOPPED: 计划已停止，仅允许核实或取消'), { code: 409, definitive: true })))
      const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => e.definitive === true && /BATCH_PLAN_STOPPED/.test(e.message), '服务端停止必须透传')
      assert.strictEqual(stub.calls.filter(c => c.method === 'continueBatchPlanSheet').length, 1, '停止后不得重试续派')
    }
  })

  await test('T10 claim 契约完整性：replayAllowed=false / 缺 claimToken / 缺 manifest / batchIndex 不符 → 不执行不回执，保持保护', async () => {
    const executor = load(executorFile)
    const cases = [
      ['replayAllowed=false（重复派发不下发 token）', { replayAllowed: false, claimToken: null, manifest: null }],
      ['缺 claimToken', { claimToken: null }],
      ['缺 manifest', { manifest: null }],
      ['缺 paramsHash', { paramsHash: null }],
      ['batchIndex 不符', { batchIndex: 5 }]
    ]
    for (const [label, over] of cases) {
      const ws = workspaceStub()
      const stub = apiStub()
      stub.queues.registerBatchPlan.push(registerResponse('plan-10', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-10', effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
      stub.queues.getAgent.push(runView('plan-10', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-10', 0, over))
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => /RESULT_UNKNOWN|核实/.test(e.message), label + ' 必须拒绝执行并进入核实')
      assert.strictEqual(ws.calls.applyControlled.length, 0, label + '：不得执行')
      assert.ok(!stub.calls.some(c => c.method === 'submitBatchReceipt'), label + '：不得回执')
      assert.ok(!ws.calls.lock.includes(false), label + '：不得释放保护')
    }
  })

  await test('T11 receipt 幂等重传：传输失败重传同一回执恰一次，SDK 执行恰一次；两次失败 → RESULT_UNKNOWN 不重做执行', async () => {
    const executor = load(executorFile)
    // (a) 第一次失败 → 同一回执重传成功
    {
      const ws = workspaceStub()
      const stub = apiStub()
      const planId = 'plan-11'
      happySingleSheetQueues(stub, planId, ws)
      stub.queues.submitBatchReceipt.unshift(() => Promise.reject(unknownTransport('回执传输中断')))
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await coordinator.run()
      assert.strictEqual(ws.calls.applyControlled.length, 2, '两批各执行一次，SDK 执行不得重做')
      const receipts = stub.calls.filter(c => c.method === 'submitBatchReceipt')
      assert.strictEqual(receipts.length, 3, '重传仅一次（失败+重传+第二批各 1），实际 ' + receipts.length)
      assert.deepStrictEqual(receipts[0].args[2], receipts[1].args[2], '重传必须是同一回执（逐字节一致）')
    }
    // (b) 两次都失败 → RESULT_UNKNOWN，仍只执行一次
    {
      const ws = workspaceStub()
      const stub = apiStub()
      stub.queues.registerBatchPlan.push(registerResponse('plan-11b', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-11b', effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
      stub.queues.getAgent.push(runView('plan-11b', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-11b', 0))
      stub.queues.submitBatchReceipt.push(() => Promise.reject(unknownTransport()))
      stub.queues.submitBatchReceipt.push(() => Promise.reject(unknownTransport()))
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => /RESULT_UNKNOWN/.test(e.message) && /回执|核实|保护/.test(e.message))
      assert.strictEqual(ws.calls.applyControlled.length, 1, '失败路径 SDK 执行恰一次，绝不重做')
      assert.strictEqual(ws.calls.reload.length, 0, '回执未证实不得接纳（不得 reload 采纳草稿版本）')
      assert.ok(!stub.calls.some(c => c.method === 'claimBatch') || stub.calls.filter(c => c.method === 'claimBatch').length === 1, '不得继续领取下一批')
    }
  })

  await test('T12 lease-heartbeat：heartbeatTick 按当前子任务 runId+fence 心跳；definitive 心跳失败 → 停止后续派发与执行', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-12'
    happySingleSheetQueues(stub, planId, ws)
    // 两批 claim 都改为可控门：确定性观察心跳在派发与执行之间的拦截点
    let releaseClaim0, releaseClaim1
    stub.queues.claimBatch[0] = () => new Promise(resolve => { releaseClaim0 = () => resolve(claimContract('effect-0', planId, 0)) })
    stub.queues.claimBatch[1] = () => new Promise(resolve => { releaseClaim1 = () => resolve(claimContract('effect-0', planId, 1, { batchId: 'batch-1' })) })
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    const runPromise = coordinator.run().catch(e => e)
    await flush()
    stub.queues.agentRequest.push({ runId: planId, status: 'EXECUTING', fencingToken: 7 })
    await coordinator.heartbeatTick() // 成功心跳（批次 0 已 claim 待执行，fence 来自 GET run）
    const heartbeats = stub.calls.filter(c => c.method === 'agentRequest')
    assert.ok(heartbeats.some(c => c.args[0] === '/runs/' + planId + '/lease-heartbeat' && c.args[1] && c.args[1].fencingToken === 7),
      '心跳必须 POST /runs/{runId}/lease-heartbeat 且携带当前 fence，实际: ' + JSON.stringify(heartbeats.map(c => c.args)))
    releaseClaim0()
    await flush() // 批次 0 执行 → 回执 → 接纳 → 批次 1 claim 挂起
    assert.strictEqual(ws.calls.applyControlled.length, 1, '批次 0 已执行')
    stub.queues.agentRequest.push(() => Promise.reject(Object.assign(new Error('陈旧租约'), { code: 409, definitive: true })))
    await coordinator.heartbeatTick() // definitive 失败 → heartbeatStopped
    await flush()
    releaseClaim1() // 已领取的批次 1 契约到达，但执行前心跳检查必须拦截
    const error = await runPromise
    assert.ok(error && /租约|心跳|RESULT_UNKNOWN/.test(String(error && error.message)), '心跳失效必须停止并保持保护，实际: ' + (error && error.message))
    assert.strictEqual(ws.calls.applyControlled.length, 1, '心跳失效后批次 1 不得执行')
    assert.ok(!stub.calls.slice(-3).some(c => c.method === 'submitBatchReceipt' && String(c.args[2] && c.args[2].batchIndex) === '1'), '批次 1 不得回执')
  })

  await test('T13 执行身份绑定：applyControlled 收到服务器 manifest 原文 + workbook/branch/loadedRevision + 批次六元组身份，callId 由批次身份派生', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-13'
    happySingleSheetQueues(stub, planId, ws)
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    await coordinator.run()
    assert.strictEqual(ws.calls.applyControlled.length, 2)
    const manifestSent = ws.calls.applyControlled[0]
    const claim = claimContract('effect-0', planId, 0)
    assert.deepStrictEqual(manifestSent.actions, claim.manifest.actions, 'actions 必须是服务器清单原文')
    assert.deepStrictEqual(manifestSent.cells, claim.manifest.cells, 'cells 必须是服务器清单原文')
    assert.strictEqual(manifestSent.transportVersion, 2)
    assert.strictEqual(String(manifestSent.workbookId), '10', '必须携带工作簿身份')
    assert.strictEqual(String(manifestSent.branchId), '100', '必须携带分支身份')
    assert.strictEqual(manifestSent.loadedRevision, 'hash-base', '首批执行必须携带当前接纳的 loadedRevision')
    assert.deepStrictEqual(JSON.parse(JSON.stringify(manifestSent.batchIdentity)), { runId: planId, effectId: 'effect-0', batchId: 'batch-0', batchIndex: 0, paramsHash: 'ph-0', fencingToken: 7 },
      '必须以 (runId,effectId,batchId,batchIndex,paramsHash,fence) 六元组绑定批次身份')
    assert.strictEqual(manifestSent.callId, 'batch:batch-0', 'callId 必须由批次身份派生（防同批重复执行）')
    // 第二批的 loadedRevision 必须来自上一批接纳后的新基线
    assert.strictEqual(ws.calls.applyControlled[1].loadedRevision, 'hash-1', '第二批必须携带上一批接纳后的 loadedRevision')
  })

  await test('T14 receipt 白名单载荷：ok=true 恰 9 字段且无 error；ok=false 携 error 无 cells 且此后不接纳不续派', async () => {
    const executor = load(executorFile)
    // (a) ok=true 白名单
    {
      const ws = workspaceStub()
      const stub = apiStub()
      happySingleSheetQueues(stub, 'plan-14', ws)
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await coordinator.run()
      const receipts = stub.calls.filter(c => c.method === 'submitBatchReceipt')
      assert.strictEqual(receipts.length, 2)
      for (const call of receipts) {
        const receipt = call.args[2]
        assert.deepStrictEqual(Object.keys(receipt).sort(),
          ['batchId', 'batchIndex', 'cells', 'claimToken', 'effectId', 'fencingToken', 'ok', 'paramsHash', 'transportVersion'],
          'ok=true 回执必须恰为白名单九字段，实际: ' + JSON.stringify(Object.keys(receipt).sort()))
        assert.strictEqual(receipt.ok, true)
        assert.ok(!('error' in receipt), 'ok=true 回执不得携带 error')
        assert.strictEqual(receipt.transportVersion, 2)
        assert.strictEqual(receipt.effectId, 'effect-0')
        assert.ok(Array.isArray(receipt.cells) && receipt.cells.length === 4, 'cells 必须来自实际 SDK 回读')
      }
    }
    // (b) 执行失败 → ok=false 携 error 无 cells，服务端 PAUSED → 停止，不接纳脏本地态
    {
      const ws = workspaceStub()
      const stub = apiStub()
      stub.queues.registerBatchPlan.push(registerResponse('plan-14b', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-14b', effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
      stub.queues.getAgent.push(runView('plan-14b', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-14b', 0))
      stub.queues.submitBatchReceipt.push(progressView('plan-14b', 'effect-0', { totalBatches: 2, persistedCount: 0, effectStatus: 'CLAIMED', status: 'PAUSED', nextBatchIndex: 0, checkpointBatchIndex: -1, savedDraftVersion: 3, contentHash: 'hash-base' }))
      const ws2 = workspaceStub()
      ws2.applyControlled = async () => { ws2.calls.applyControlled.push({}); throw new Error('实际回读结构不完整，保持保护并核实') }
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws2, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => /RESULT_UNKNOWN|核实/.test(e.message), 'ok=false 必须停止并保持保护')
      const receipt = stub.calls.find(c => c.method === 'submitBatchReceipt').args[2]
      assert.deepStrictEqual(Object.keys(receipt).sort(), ['batchId', 'batchIndex', 'claimToken', 'effectId', 'error', 'fencingToken', 'ok', 'paramsHash', 'transportVersion'],
        'ok=false 回执必须携 error 且不携 cells，实际: ' + JSON.stringify(Object.keys(receipt).sort()))
      assert.strictEqual(receipt.ok, false)
      assert.ok(receipt.error && /回读/.test(receipt.error))
      assert.strictEqual(ws2.calls.reload.length, 0, '本地半执行态不得自动接纳（不 reload）')
      assert.strictEqual(stub.calls.filter(c => c.method === 'claimBatch').length, 1, '失败后不得继续领取')
    }
  })

  await test('T15 计划成功判定：全部批次接纳 + getPlan COMPLETED + persistedCount==totalBatches 才成功；getPlan 未收敛 → 拒绝假成功', async () => {
    const executor = load(executorFile)
    // (a) getPlan 未收敛（status ACTIVE、persistedCount<total）→ 拒绝
    {
      const ws = workspaceStub()
      const stub = apiStub()
      stub.queues.registerBatchPlan.push(registerResponse('plan-15', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-15', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
      stub.queues.getAgent.push(runView('plan-15', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-15', 0))
      ws.expectAccepted(4, 'hash-1')
      stub.queues.submitBatchReceipt.push(progressView('plan-15', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
      stub.queues.getBatchPlan.push(planProjection('plan-15', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-15', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => /RESULT_UNKNOWN|收敛|核实/.test(e.message), 'getPlan 未收敛不得报告成功')
      assert.ok(!ws.calls.lock.includes(false))
    }
    // (b) 每批保存后逐次接纳（reload+探针核对 checkpoint）
    {
      const ws = workspaceStub()
      const stub = apiStub()
      happySingleSheetQueues(stub, 'plan-15b', ws)
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      const result = await coordinator.run()
      assert.strictEqual(result.planId, 'plan-15b')
      assert.strictEqual(result.plan.status, 'COMPLETED')
      assert.strictEqual(ws.calls.reload.length, 2, '每批保存后必须逐次接纳（reload），实际 ' + ws.calls.reload.length)
      for (const reloadCall of ws.calls.reload) assert.strictEqual(reloadCall.isCurrentResult, true, '接纳必须经过 epoch 校验')
      assert.deepStrictEqual(JSON.parse(JSON.stringify(ws.calls.reload[0].options)), { skipPreserve: true }, '接纳路径必须跳过本地脏草稿保留（唯一本地差异是已服务端保存的批次）')
      const probes = ws.calls.probe.length
      assert.ok(probes >= 2, '接纳后必须核对 draftVersion/loadedRevision 与 checkpoint 一致')
    }
    // (c) 探针版本与 checkpoint 不一致 → RESULT_UNKNOWN
    {
      const ws = workspaceStub()
      const stub = apiStub()
      stub.queues.registerBatchPlan.push(registerResponse('plan-15c', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-15c', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
      stub.queues.getAgent.push(runView('plan-15c', 7))
      stub.queues.claimBatch.push(claimContract('effect-0', 'plan-15c', 0))
      stub.queues.submitBatchReceipt.push(progressView('plan-15c', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
      ws.expectAccepted(999, 'other-hash') // 探针返回与 checkpoint 不一致的版本
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
      await assert.rejects(() => coordinator.run(), e => /RESULT_UNKNOWN/.test(e.message), '接纳版本与 checkpoint 不一致必须停住')
    }
  })

  await test('T16 fence 来源：claim 必须使用 GET run 返回的服务器最新栅栏', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-16'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    stub.queues.getAgent.push(runView(planId, 9)) // 服务器最新 fence=9
    stub.queues.claimBatch.push(claimContract('effect-0', planId, 0, { fencingToken: 9 }))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection(planId, [sheetRow(0, { status: 'COMPLETED', runId: planId, effectId: 'effect-0', persistedCount: 1, totalBatches: 1 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 1, 1)]), workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    await coordinator.run()
    const claim = stub.calls.find(c => c.method === 'claimBatch')
    assert.deepStrictEqual(claim.args, ['effect-0', 0, 9], 'claim 必须 (effectId, 检查点下一批号, GET run 最新栅栏)，实际: ' + JSON.stringify(claim.args))
  })

  // ================= PART D：面板接线 =================
  function panel(overrides) {
    const component = load(panelFile).default
    const p = new Vue({
      data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
      methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
    })
    Object.assign(p, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, resultWritesEnabled: false, useAgent: false, run: null, syncRequired: false }, overrides || {})
    const ws = workspaceStub()
    p.workspace = ws
    return { p, ws }
  }

  await test('T17 proposeBatchPlan：冻结提案（确认后改源数据不影响登记载荷）、服务端同口径切批估算、非法形状拒绝', async () => {
    const { p } = panel()
    const sheets = [sheetEntry(0, 2, 2), sheetEntry(1, 1000, 1)]
    p.proposeBatchPlan(sheets, 'confirmed')
    assert.ok(p.batchProposal, '提案必须建立')
    assert.strictEqual(p.batchProposal.sheets.length, 2)
    assert.strictEqual(p.batchProposal.sheets[0].rowCount, 2)
    assert.strictEqual(p.batchProposal.sheets[0].columnCount, 2)
    assert.strictEqual(p.batchProposal.sheets[1].batchCount, 1, '1000×1 → rowsPerBatch=1000 → 1 批')
    assert.strictEqual(p.batchProposal.overwrite, 'confirmed')
    const requestId = p.batchProposal.requestId
    assert.ok(requestId, '提案时必须冻结 requestId')
    // 冻结：确认前修改源数据不得影响提案
    sheets[0].values[0][0] = 'TAMPERED'
    sheets.pop()
    assert.strictEqual(p.batchProposal.sheets.length, 2)
    assert.strictEqual(p.batchProposal.sheets[0].values[0][0], 'v0-0-0', '提案必须深冻结值数据')
    // 非法形状拒绝
    await assert.rejects(async () => p.proposeBatchPlan([], 'confirmed'), /1-30|Sheet/)
    await assert.rejects(async () => p.proposeBatchPlan(new Array(31).fill(sheetEntry(0, 1, 1)), 'confirmed'), /1-30|Sheet/)
    await assert.rejects(async () => p.proposeBatchPlan([{ sheetId: 's', startRow: 0, startColumn: 0, values: [['a', 'b'], ['c']] }], 'confirmed'), /行宽|矩形|一致/)
    await assert.rejects(async () => p.proposeBatchPlan([{ sheetId: 's', startRow: 0, startColumn: 0, values: [[{}]] }], 'confirmed'), /标量|值/)
    await assert.rejects(async () => p.proposeBatchPlan([{ sheetId: 's', startRow: 0, startColumn: 0, values: [new Array(1001).fill('x')] }], 'confirmed'), /1000|宽度|预算/)
    await assert.rejects(async () => p.proposeBatchPlan([{ sheetId: 's', startRow: -1, startColumn: 0, values: [['x']] }], 'confirmed'), /起始|坐标|整数/)
    await assert.rejects(async () => p.proposeBatchPlan([sheetEntry(0, 1, 1), sheetEntry(0, 1, 1)], 'confirmed'), /重复/)
    await assert.rejects(async () => p.proposeBatchPlan([sheetEntry(0, 1, 1)], 'sometimes'), /覆盖政策|empty-only|confirmed/)
    assert.strictEqual(p.batchProposal.requestId, requestId, '非法提案不得覆盖既有冻结提案')
  })

  await test('T18 一次确认界面：工作簿/分支、各 Sheet 范围与行列数、统一覆盖政策、总批数预算、部分保存不回滚提示、确认/取消入口', async () => {
    assert.ok(template.includes('batchProposal'), '模板必须渲染批次计划确认区')
    assert.ok(template.includes('confirmBatchPlan'), '必须提供确认入口')
    assert.ok(template.includes('closeBatchProposal'), '必须提供取消确认入口')
    assert.ok(template.includes('不会自动回滚'), '必须提示部分保存不回滚')
    assert.ok(template.includes('失败可能已有部分批次保存'), '必须明确"失败可能已有部分批次保存"提示')
    assert.ok(template.includes('batchProposal.workbookId'), '确认界面必须显示工作簿')
    assert.ok(template.includes('identityBranchId') || template.includes('branchId'), '确认界面必须显示分支')
    assert.ok(template.includes('overwrite'), '确认界面必须显示统一覆盖政策')
    assert.ok(template.includes('totalBatches'), '确认界面必须显示总批数预算')
    assert.ok(template.includes('batchProposal.sheets'), '确认界面必须列出各 Sheet')
    assert.ok(template.includes('rowCount') && template.includes('columnCount'), '确认界面必须显示行列数')
    assert.ok(template.includes('batchRunState'), '模板必须渲染逐 Sheet 状态与批次进度区')
    assert.ok(template.includes('cancelBatchRun'), '执行中必须提供取消入口')
    assert.ok(template.includes('persistedCount'), '进度必须绑定真实 persistedCount')
  })

  await test('T19 面板 confirmBatchPlan：登记载荷来自冻结提案+prepare 基线；逐 Sheet 状态与 persistedCount/total 为服务端真实值；无定时器假增长', async () => {
    // interval 记录桩（面板批次路径不得安排 setInterval 假增长）
    const component = load(panelFile).default
    const intervals = []
    const p = new Vue({
      data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
      methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
    })
    Object.assign(p, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, resultWritesEnabled: false, useAgent: false, run: null, syncRequired: false })
    const ws = workspaceStub()
    p.workspace = ws
    // agentApi 桩：面板 confirmBatchPlan 的协调器经 '@/api/ai/agent' 桩（Proxy）取缺省 transport
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    const planId = 'plan-19'
    happySingleSheetQueues(stub, planId, ws)
    p.proposeBatchPlan([sheetEntry(0, 2, 2)], 'empty-only')
    p.batchProposal.overwrite = 'confirmed'
    stub.queues.registerBatchPlan[0].creation.requestId = p.batchProposal.requestId // 登记响应身份必须与面板冻结 requestId 一致
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '', '成功路径不得报错: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'completed', '完成态必须如实展示')
    assert.strictEqual(p.batchRunState.persistedCount, 2, '进度必须是服务端 persistedCount 真实值')
    assert.strictEqual(p.batchRunState.totalBatches, 2)
    assert.strictEqual(p.batchRunState.sheets[0].status, 'COMPLETED', '逐 Sheet 状态必须来自服务端事实')
    assert.strictEqual(p.batchRunState.sheets[0].persistedCount, 2)
    assert.strictEqual(p.batchRunState.sheets[0].totalBatches, 2)
    // 登记载荷形状（面板路径）：来自冻结提案 + prepare 基线
    const register = stub.calls.find(c => c.method === 'registerBatchPlan')
    assert.ok(register, '确认后必须登记')
    assert.deepStrictEqual(Object.keys(register.args[0]).sort(),
      ['branchId', 'expectedBranchVersion', 'expectedDraftVersion', 'loadedRevision', 'overwrite', 'requestId', 'sheets', 'transportVersion', 'workbookId'])
    assert.strictEqual(register.args[0].expectedDraftVersion, 3, '基线版本必须来自 prepare()')
    assert.strictEqual(register.args[0].expectedBranchVersion, 12)
    assert.strictEqual(register.args[0].loadedRevision, 'hash-base')
    assert.strictEqual(register.args[0].overwrite, 'confirmed')
    assert.deepStrictEqual(JSON.parse(JSON.stringify(register.args[0].sheets)), [{ sheetId: 'sheet-0', startRow: 0, startColumn: 0, values: [['v0-0-0', 'v0-0-1'], ['v0-1-0', 'v0-1-1']] }],
      '登记值必须来自冻结提案（未被 T17 的篡改影响）')
    // 保护释放与 busy 事件
    assert.strictEqual(p.batchRunning, false)
    assert.strictEqual(ws.calls.lock.includes(false), true, '成功收敛后必须释放工作区锁')
    // 无定时器假增长：批次进度路径不得安排 setInterval
    const script = panelSource.slice(panelSource.indexOf('<script>'))
    const batchMethods = script.slice(script.indexOf('proposeBatchPlan'))
    assert.ok(!/setInterval\(/.test(script.slice(script.indexOf('confirmBatchPlan'), script.indexOf('async loadReadDisplayResults'))),
      '批次进度不得安排定时器假增长（真实 persistedCount 驱动）')
  })

  await test('T19b 面板登记失败（跨用户 409）保护保持：错误逐字透传、不释放锁、不显示成功', async () => {
    const { p, ws } = panel()
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    stub.queues.registerBatchPlan.push(() => Promise.reject(Object.assign(new Error('任务不存在或无权访问'), { code: 409, definitive: true })))
    p.proposeBatchPlan([sheetEntry(0, 1, 1)], 'confirmed')
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '任务不存在或无权访问', '服务端消息必须逐字透传到界面，实际: ' + p.batchError)
    assert.ok(!ws.calls.lock.includes(false), '失败路径不得释放保护')
    assert.ok(!(p.batchRunState && p.batchRunState.phase === 'completed'), '不得显示成功')
    assert.strictEqual(p.syncRequired, true, '失败必须保持核实保护')
  })

  await test('T20 面板 epoch 隔离：切换工作簿后旧事件不回填 batchRunState，旧协调器不误释放新上下文', async () => {
    const component = load(panelFile).default
    const p = new Vue({
      data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
      methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
    })
    Object.assign(p, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, resultWritesEnabled: false, useAgent: false, run: null, syncRequired: false })
    const ws = workspaceStub()
    p.workspace = ws
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    let releaseRegister
    stub.queues.registerBatchPlan.push(() => new Promise(resolve => { releaseRegister = resolve }))
    p.proposeBatchPlan([sheetEntry(0, 1, 1)], 'confirmed')
    const confirmPromise = p.confirmBatchPlan()
    await flush()
    // 切换工作簿：generation+epoch 前移（attach 的 beginStateChange 等价效果）
    p.generation++; p.responseEpoch++
    releaseRegister(registerResponse('plan-20', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-20', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    await confirmPromise.catch(() => {})
    await flush()
    assert.ok(!stub.calls.some(c => c.method === 'getAgent' || c.method === 'claimBatch'), '切换后不得派发')
    assert.ok(!ws.calls.lock.includes(false), '旧确认流程不得误释放保护')
    const stale = p.batchRunState
    assert.ok(stale === null || stale.planId !== 'plan-20' || stub.calls.length === 0,
      '切换后旧计划不得回填批次状态')
    assert.ok(p.batchError === '' || /切换|保护|RESULT_UNKNOWN/.test(p.batchError), '错误信息必须是切换语义，实际: ' + JSON.stringify(p.batchError))
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D2_BATCH_PLAN_COORDINATOR_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
