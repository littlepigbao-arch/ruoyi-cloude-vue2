'use strict'
// C5-D2 复审整改回归（失败先行）：D2 复审三项阻塞（2×P1 + 1×P2）的反例即测试用例。
// 复用 c5-d2-batch-plan-coordinator-regression.cjs 的 .vue 装载 + 可控桩模式（真实 Vue/组件实例，
// '@/api/ai/agent'、'@/api/ai/dataset' 可控桩，axios 与 '@/utils/auth' 桩装载 agent.js）。
// 无浏览器/无后端/无网络；既有 26 项回归零改动，本文件只新增复审反例。
// 覆盖（复审阻塞项 → 反例编号）：
//   P2-A4  agent.js 错误分类收窄：网关 502/504 非 definitive（结果未知）；业务 422 在本链路收窄为非
//          definitive；登记端点业务 409 非 definitive（P2 复审修正：时变开关/占用冲突不构成未创建证明），
//          其他端点 409 保持 definitive；消息逐字透传
//   P2-01  首次登记无响应 + 重试 409 AI_CAPABILITY_BLOCKED（definitive:true=agent.js 生产分类形状）
//          → 协调器登记重试阶段仍走 resolve-create 恰好一次（原 requestId + requestDigest，不得因
//          definitive 标记跳过核实）→ 核实 true 接纳既有计划（=复审④，覆盖生产缺口）
//   P2-02  重试 502 → 同样走核实 → 接纳既有计划
//   P2-03  核实 creationVerified=false → 停止并保护、无第三次登记、不派发
//   P2-04  真实 agent.js transport 集成：网关 502 → 协调器保留原 requestId 走 resolve-create → 接纳
//   P1-2-01 登记响应丢失且工作区失效 → 第二次登记不发出、不自动核实续跑，停止并保护（§5.2 语义）
//   P1-2-02 claim 等待期间工作区失效 → 心跳发送前校验票据：不再发出 + 清除定时器；迟到旧心跳响应不得更新状态
//   P1-2-03 旧任务迟到失败 → 面板 catch/finally 按票据条件清理：当前任务协调器引用/运行态/operating 不被清除
//   P1-1-E1 「提案批量写入」入口可见性：写开关开启且工作簿已加载（批次区块）
//   P1-1-E2 提案构建：从桩 chunks 读取全部行组装（每对 sheetId/startRow/startColumn/values），不做客户端
//           截断；默认同名 Sheet（可回退首个 Sheet）+ A1 起始；值含 </> 的行标注"将被网关拒绝"
//   P1-1-E3 确认后调用既有 proposeBatchPlan 且 batchProposal 形状正确；对话框列明每对目标/覆盖政策/总批数
//           预估与 ≤4 MiB/≤64 批/≤20 万格前置提示（服务端为准）
// ============ 第二轮复审（本文件追加，反例即测试用例，失败先行） ============
//   P1-3-01 首次回执等待期间工作区失效+响应丢失 → 重传前校验工作区票据（与登记重试同一 requireCurrent
//           判定）：第二次回执不发出（发送计数=1）、停止该失效协调器（stopped+定时器清除+停止后心跳
//           不再触发）、保护保持（不释放锁）、不显示成功（phase=failed）
//   P1-3-02 回执已送达（HTTP 响应收到）后的失效：不重传（发送计数=1）、epoch 停止并保持保护、不接纳不虚构
//   P2-05   同一工作区连续两份计划：计划1 COMPLETED 后终态旧 batchRunState 保留展示但不再阻塞确认区——
//           计划2 提案生成 → 确认区可见（按模板真实 v-if 表达式求值）→ 确认执行 → COMPLETED；两次登记
//           requestId 不同、计划2 版本三元组接续计划1 保存后 checkpoint（D1 接续规则）、无残留定时器；
//           CANCELLING（取消未收敛）仍视为运行活跃，确认区不放行（不破坏保护）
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

// ---------- 装载器（与既有 D2 回归同款；setInterval/clearInterval 可观测以便心跳定时器断言） ----------
let agentApi = {}, datasetApi = {}
const cache = new Map()
const timerLog = [] // ['set', fn, id] / ['clear', id]：观测协调器心跳定时器的启动与清除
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
    setTimeout: () => 0, clearTimeout: () => {},
    setInterval: fn => { timerLog.push(['set', fn, timerLog.length + 1]); return timerLog.length },
    clearInterval: id => { timerLog.push(['clear', id]) },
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

// ---------- 夹具（与既有 D2 回归同形状） ----------
const REQ_BASE = { transportVersion: 2, requestId: 'req-plan-1', workbookId: 10, branchId: 100,
  expectedDraftVersion: 3, expectedBranchVersion: 12, loadedRevision: 'hash-base', overwrite: 'confirmed' }
function sheetEntry(i, rows, cols) {
  const values = []
  for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < cols; c++) row.push('v' + i + '-' + r + '-' + c); values.push(row) }
  return { sheetId: 'sheet-' + i, startRow: i, startColumn: 0, values }
}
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
    status: sheets.every(s => s.status === 'COMPLETED') ? 'COMPLETED' : 'ACTIVE',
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
  const reloadAccepted = []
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

// 单 Sheet 单批完整通过队列（登记 → getAgent → claim → receipt → getPlan）
function happyQueues(stub, planId, ws, sheets) {
  const rows = sheets || 1
  const sheetRows = []
  for (let i = 0; i < rows; i++) sheetRows.push(sheetRow(i, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 1 }))
  stub.queues.registerBatchPlan.push(registerResponse(planId, sheetRows))
  stub.queues.getAgent.push(runView(planId, 7))
  stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
  ws.expectAccepted(4, 'hash-1')
  stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
  stub.queues.getBatchPlan.push(planProjection(planId, sheetRows.map((s, i) => sheetRow(i, { status: 'COMPLETED', runId: planId, effectId: 'effect-0', persistedCount: 1, totalBatches: 1 }))))
  return stub
}

;(async () => {
  // ================= P2：错误分类收窄 + 重试被拒后的核实路径 =================
  await test('P2-A4 agent.js 错误分类收窄：网关 502/504 非 definitive（结果未知）；业务 422 本链路收窄为非 definitive；登记端点业务 409 非 definitive（P2 复审修正）且其他端点 409 保持 definitive；消息逐字透传', async () => {
    httpCalls = []; httpHandlers = []
    const agentJs = load(agentJsFile)
    for (const status of [502, 504]) {
      httpHandlers.push(() => { throw Object.assign(new Error('Request failed with status code ' + status), { isAxiosError: true, response: { status, data: 'Bad Gateway' } }) })
      await assert.rejects(() => agentJs.registerBatchPlan(planRequest([sheetEntry(0, 1, 1)])),
        e => e.hasServerResponse === true && e.transportUnknown === false && e.code === status && e.definitive !== true,
        '网关 ' + status + ' 必须判非 definitive（结果未知 → 核实），实际 definitive=' + JSON.stringify(status && undefined))
    }
    httpHandlers.push(() => ({ data: { code: 422, msg: '不可处理的登记载荷' } }))
    await assert.rejects(() => agentJs.registerBatchPlan(planRequest([sheetEntry(0, 1, 1)])),
      e => e.code === 422 && e.definitive !== true && e.message === '不可处理的登记载荷',
      '422 不在本链路 definitive 业务码 {400,409,413} 内，必须收窄为非 definitive')
    httpHandlers.push(() => ({ data: { code: 409, msg: 'BATCH_PLAN_INVALID: 未授权字段 writeScopes' } }))
    await assert.rejects(() => agentJs.registerBatchPlan(planRequest([sheetEntry(0, 1, 1)])),
      e => e.code === 409 && e.definitive !== true && e.message === 'BATCH_PLAN_INVALID: 未授权字段 writeScopes',
      '登记端点业务 409 必须非 definitive（AI_CAPABILITY_BLOCKED 时变开关/首次可能已登记 → 保留原 requestId 走核实），具体消息逐字透传')
    // 每端点覆盖不得外溢：非登记端点的 409 保持 definitive（归属拒绝是 (user,planId) 的确定性函数，重试必然同拒）
    httpHandlers.push(() => ({ data: { code: 409, msg: '任务不存在或无权访问' } }))
    await assert.rejects(() => agentJs.getBatchPlan('nope'), e => e.code === 409 && e.definitive === true,
      '非登记端点的 409 必须保持 definitive')
  })

  await test('P2-01 首次登记无响应 + 重试 409 AI_CAPABILITY_BLOCKED（definitive:true=agent.js 生产分类，覆盖生产缺口）→ 协调器仍走 resolve-create 恰好一次（原 requestId+requestDigest）→ 核实 true 接纳既有计划', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    // 复审反例形状（生产缺口）：definitive:true 模拟 agent.js 通用口径对 409 外壳的真实分类——
    // 协调器登记重试阶段不得因 definitive 标记跳过 resolve-create 核实
    stub.queues.registerBatchPlan.push(() => Promise.reject(Object.assign(new Error('AI_CAPABILITY_BLOCKED: C5 批次写入未开放'), { code: 409, definitive: true, hasServerResponse: true })))
    stub.queues.resolveBatchPlanCreation.push(Object.assign(registerResponse('plan-p2a', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-p2a', effectId: 'effect-0', persistedCount: 0 })]), { creationVerified: true }))
    stub.queues.getAgent.push(runView('plan-p2a', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-p2a', 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView('plan-p2a', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-p2a', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-p2a', effectId: 'effect-0', persistedCount: 1 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    const result = await coordinator.run()
    assert.strictEqual(result.planId, 'plan-p2a', '核实 creationVerified=true 后必须接纳既有计划（复审④）')
    const resolves = stub.calls.filter(c => c.method === 'resolveBatchPlanCreation')
    assert.strictEqual(resolves.length, 1, 'resolve-create 必须恰好调用一次，实际 ' + resolves.length)
    const sent = resolves[0].args[0]
    assert.deepStrictEqual(Object.keys(sent).sort(), ['branchId', 'requestDigest', 'requestId', 'transportVersion', 'workbookId'],
      'resolve-create 载荷必须恰为五字段，实际: ' + JSON.stringify(Object.keys(sent).sort()))
    assert.strictEqual(sent.requestId, 'req-plan-1', '核实必须保留原 requestId（不换键另建任务）')
    assert.strictEqual(sent.requestDigest, executor.batchRequestDigest(request), 'requestDigest 必须是对原冻结请求的规范化摘要')
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 2, '不得第三次登记')
  })

  await test('P2-02 重试 502 → 同样走 resolve-create 核实并接纳既有计划；无第三次登记', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    stub.queues.registerBatchPlan.push(() => Promise.reject(Object.assign(new Error('502 Bad Gateway'), { code: 502, hasServerResponse: true })))
    stub.queues.resolveBatchPlanCreation.push(Object.assign(registerResponse('plan-p2b', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-p2b', effectId: 'effect-0', persistedCount: 0 })]), { creationVerified: true }))
    stub.queues.getAgent.push(runView('plan-p2b', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-p2b', 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView('plan-p2b', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-p2b', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-p2b', effectId: 'effect-0', persistedCount: 1 })]))
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    const result = await coordinator.run()
    assert.strictEqual(result.planId, 'plan-p2b', '网关 502 属结果未知，核实成功后必须接纳既有计划')
    assert.strictEqual(stub.calls.filter(c => c.method === 'resolveBatchPlanCreation').length, 1)
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 2)
    const sent = stub.calls.find(c => c.method === 'resolveBatchPlanCreation').args[0]
    assert.strictEqual(sent.requestId, 'req-plan-1', '必须保留原 requestId')
    assert.strictEqual(sent.requestDigest, executor.batchRequestDigest(request))
  })

  await test('P2-03 核实 creationVerified=false → 停止并保护（如实报告无法核实是否已创建）、无第三次登记、不派发', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    stub.queues.registerBatchPlan.push(() => Promise.reject(Object.assign(new Error('AI_CAPABILITY_BLOCKED: C5 批次写入未开放'), { code: 409, hasServerResponse: true })))
    stub.queues.resolveBatchPlanCreation.push({ creationVerified: false })
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: stub.api })
    await assert.rejects(() => coordinator.run(), e => e.creationUncertain === true && /RESULT_UNKNOWN/.test(e.message) && /核实|未创建|保护/.test(e.message),
      'creationVerified=false 必须以 creationUncertain 停止并保护（不宣称未创建）')
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 2, '无第三次登记')
    assert.strictEqual(stub.calls.filter(c => c.method === 'resolveBatchPlanCreation').length, 1, '核实恰一次')
    assert.ok(!stub.calls.some(c => c.method === 'claimBatch'), '未核实前不得派发')
    assert.ok(!ws.calls.lock.includes(false), '失败路径不得释放工作区保护')
  })

  await test('P2-04 真实 agent.js transport 集成：登记无响应 → 重试网关 502（非 definitive）→ 保留原 requestId 走 resolve-create → 接纳既有计划', async () => {
    httpCalls = []; httpHandlers = []
    const executor = load(executorFile)
    const agentJs = load(agentJsFile)
    // 协调器默认 transport 经 '@/api/ai/agent' 代理 → 接通真实 agent.js 客户端（axios 桩）
    agentApi = {}
    for (const key of ['registerBatchPlan', 'resolveBatchPlanCreation', 'getBatchPlan', 'continueBatchPlanSheet',
      'cancelBatchPlan', 'claimBatch', 'submitBatchReceipt', 'getAgent', 'agentRequest']) agentApi[key] = (...args) => agentJs[key](...args)
    const ws = workspaceStub()
    const request = planRequest([sheetEntry(0, 2, 2)])
    const verified = Object.assign(registerResponse('plan-p2c', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-p2c', effectId: 'effect-0', persistedCount: 0 })]), { creationVerified: true })
    httpHandlers.push(() => { const e = new Error('Network Error'); e.isAxiosError = true; throw e }) // 首次登记无响应
    httpHandlers.push(() => { throw Object.assign(new Error('Request failed with status code 502'), { isAxiosError: true, response: { status: 502, data: { code: 502, msg: 'Bad Gateway' } } }) })
    httpHandlers.push(config => { // resolve-create：载荷五字段（原 requestId + requestDigest）
      assert.deepStrictEqual(JSON.parse(JSON.stringify(config.data)), { transportVersion: 2, requestId: 'req-plan-1', workbookId: 10, branchId: 100, requestDigest: executor.batchRequestDigest(request) },
        'resolve-create 必须携带原 requestId 与原请求摘要，实际: ' + JSON.stringify(config.data))
      return { data: { code: 200, data: verified } }
    })
    httpHandlers.push(() => ({ data: { code: 200, data: runView('plan-p2c', 7) } }))
    httpHandlers.push(() => ({ data: { code: 200, data: claimContract('effect-0', 'plan-p2c', 0) } }))
    ws.expectAccepted(4, 'hash-1')
    httpHandlers.push(() => ({ data: { code: 200, data: progressView('plan-p2c', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }) } }))
    httpHandlers.push(() => ({ data: { code: 200, data: planProjection('plan-p2c', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-p2c', effectId: 'effect-0', persistedCount: 1 })]) } }))
    // api: {} → 使用真实 agent.js transport（axios 桩），验证 agent.js 分类与协调器核实的端到端接线
    const coordinator = executor.createBatchPlanCoordinator({ request, workspace: ws, isCurrent: () => true, onEvent: () => {}, api: {} })
    const result = await coordinator.run()
    assert.strictEqual(result.planId, 'plan-p2c', '网关 502 后必须经核实接纳既有计划')
    const resolves = httpCalls.filter(c => c.url === '/ai/agent/batch-plans/resolve-create')
    assert.strictEqual(resolves.length, 1, 'resolve-create 必须恰好发出一次，实际 ' + resolves.length)
    const registers = httpCalls.filter(c => c.url === '/ai/agent/batch-plans' && c.method === 'post')
    assert.strictEqual(registers.length, 2, '登记恰好两次（首次 + 原样重试），实际 ' + registers.length)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(registers[0].data)), JSON.parse(JSON.stringify(registers[1].data)), '重试必须保留原冻结请求')
  })

  // ================= P1-2：失效工作区防护 =================
  await test('P1-2-01 登记响应丢失且工作区失效：第二次登记不发出、不自动核实续跑，停止并保护（§5.2：工作区失效=停止并保护）', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    // 首次登记挂起（响应丢失）：工作区失效发生在首次登记在途期间
    let releaseFirst
    stub.queues.registerBatchPlan.push(() => new Promise((resolve, reject) => { releaseFirst = () => reject(unknownTransport()) }))
    // 第二次登记故意不排队：任何重发都会记入 calls 并失败
    let current = true
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 1, 1)]), workspace: ws, isCurrent: () => current, onEvent: () => {}, api: stub.api })
    const runPromise = coordinator.run().catch(e => e)
    await flush()
    current = false // 工作区失效（epoch/generation/workbookId 变化），首次登记仍在途
    releaseFirst() // 响应丢失
    await flush()
    const error = await runPromise
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 1,
      '第二次登记不得发出，实际 ' + stub.calls.filter(c => c.method === 'registerBatchPlan').length)
    assert.ok(!stub.calls.some(c => c.method === 'resolveBatchPlanCreation'), '工作区失效不得自动核实续跑')
    assert.ok(error && /RESULT_UNKNOWN|已切换/.test(String(error && error.message)), '必须以停止错误如实收尾，实际: ' + (error && error.message))
    assert.strictEqual(coordinator.state.stopped, true, '协调器必须进入停止保护态')
    assert.ok(!ws.calls.lock.includes(false), '失效路径不得释放工作区保护')
  })

  await test('P1-2-02 claim 等待期间工作区失效：心跳发送前校验票据——不再发出并清除定时器；迟到的旧心跳响应不得更新状态', async () => {
    timerLog.length = 0
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-hb'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
    stub.queues.getAgent.push(runView(planId, 7))
    let releaseClaim
    stub.queues.claimBatch.push(() => new Promise(resolve => { releaseClaim = () => resolve(claimContract('effect-0', planId, 0)) }))
    let current = true
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => current, onEvent: () => {}, api: stub.api })
    const runPromise = coordinator.run().catch(e => e)
    await flush()
    stub.queues.agentRequest.push({ status: 'EXECUTING' })
    await coordinator.heartbeatTick() // 失效前心跳正常发出
    const sentBefore = stub.calls.filter(c => c.method === 'agentRequest').length
    assert.ok(sentBefore >= 1, '前置：失效前心跳已发出')
    // 挂起一次心跳（响应稍后迟到）
    let releaseHeartbeat
    stub.queues.agentRequest.push(() => new Promise(resolve => { releaseHeartbeat = () => resolve({ status: 'EXECUTING' }) }))
    const pendingTick = coordinator.heartbeatTick()
    await flush()
    current = false // 工作区失效
    await coordinator.heartbeatTick() // 发送前校验票据：不得再发
    const sentAfter = stub.calls.filter(c => c.method === 'agentRequest').length
    assert.strictEqual(sentAfter, sentBefore + 1, '失效后不得再发出心跳，实际发出 ' + (sentAfter - sentBefore) + ' 次额外心跳')
    assert.strictEqual(coordinator.state.heartbeatStopped, true, '心跳必须因票据失效而停止')
    const clearCount = timerLog.filter(entry => entry[0] === 'clear').length
    assert.ok(clearCount >= 1, '失效后必须清除心跳定时器，实际 clear 次数 ' + clearCount)
    // 迟到的旧心跳响应：不得更新状态（failures 不被清零）
    coordinator.state.heartbeatFailures = 1
    releaseHeartbeat()
    await pendingTick
    assert.strictEqual(coordinator.state.heartbeatFailures, 1, '迟到的旧心跳响应不得更新心跳状态（failures 被清零即为缺陷）')
    releaseClaim()
    const error = await runPromise
    assert.ok(error && /RESULT_UNKNOWN|已切换/.test(String(error && error.message)), '失效后主流程必须停止保护，实际: ' + (error && error.message))
    assert.ok(!ws.calls.lock.includes(false), '失效路径不得释放工作区保护')
  })

  await test('P1-2-03 旧任务迟到失败：面板 catch/finally 按票据条件清理——当前任务协调器引用/运行态/operating 不被清除', async () => {
    const { p } = panel()
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    let releaseStale
    stub.queues.registerBatchPlan.push(() => new Promise(resolve => { releaseStale = resolve }))
    p.proposeBatchPlan([sheetEntry(0, 1, 1)], 'confirmed')
    const stalePromise = p.confirmBatchPlan().catch(e => e)
    await flush()
    assert.ok(p.batchCoordinator, '前置：旧任务协调器已挂载')
    const staleCoordinator = p.batchCoordinator
    // 工作区切换 + 当前任务接管（模拟新上下文已写入引用与运行态）
    p.generation++; p.responseEpoch++
    const currentCoordinator = { sentinel: 'current-task' }
    p.batchCoordinator = currentCoordinator
    p.batchRunning = true
    p.operating = true
    // 旧任务迟到：登记响应到达但票据已失效 → 停止
    releaseStale(registerResponse('plan-stale', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-stale', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    await stalePromise
    await flush()
    assert.strictEqual(staleCoordinator.state.stopped, true, '旧任务必须进入停止保护态（不回填新上下文）')
    assert.strictEqual(p.batchCoordinator, currentCoordinator, '迟到失败不得清除当前任务的协调器引用')
    assert.strictEqual(p.batchRunning, true, '迟到失败不得清除当前任务的运行态')
    assert.strictEqual(p.operating, true, '迟到 finally 不得清除当前任务的 operating')
    assert.strictEqual(p.batchError, '', '迟到任务的错误不得写入当前上下文')
  })

  // ================= P1-1：提案入口接线（任务书 §11 冻结设计） =================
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

  await test('P1-1-E1 「提案批量写入」入口可见性：写开关开启且工作簿已加载（批次区块）', async () => {
    assert.ok(template.includes('提案批量写入'), '批次区块必须提供「提案批量写入」入口按钮')
    // 入口区块必须以写开关（enabled+controlledWritesEnabled）与工作簿已加载（workbookId）为可见条件
    const entryMatch = template.match(/<div[^>]*v-if="([^"]*controlledWritesEnabled[^"]*)"[^>]*class="batch-plan-entry"/)
    assert.ok(entryMatch, '提案入口区块必须绑定写开关可见条件，实际模板缺少 class="batch-plan-entry" 且 v-if 含 controlledWritesEnabled 的区块')
    assert.ok(/enabled/.test(entryMatch[1]) && /workbookId/.test(entryMatch[1]),
      '可见条件必须同时包含 enabled（主开关）、controlledWritesEnabled（写开关）与 workbookId（工作簿已加载），实际: ' + entryMatch[1])
    // 数据来源为只读分析结果列表的当前选中项
    assert.ok(template.includes('previewSelectedArtifact'), '入口必须以只读分析结果列表的当前选中项为数据来源')
    assert.ok(template.includes('添加目标'), '必须提供「添加目标」以支持 1-N 对')
    assert.ok(template.includes('batchEntryOverwrite'), '必须提供统一覆盖政策单选（empty-only/confirmed）')
    assert.ok(/empty-only/.test(template) && /confirmed/.test(template), '覆盖政策必须展示 empty-only 与 confirmed 两个选项')
  })

  await test('P1-1-E2 提案构建：桩 chunks 全量行组装（每对 sheetId/startRow/startColumn/values），不做客户端截断；默认同名 Sheet+回退首个 Sheet、A1 起始；含 </> 的行标注将被网关拒绝', async () => {
    const { p } = panel()
    // 只读分析结果列表：当前选中项（含 < 字符的行用于网关拒绝标注）
    p.previewResultArtifacts = [{ goal: '统计结果', rowCount: 3, columnCount: 2,
      selection: { resultRef: 'ref-d2', sheetName: '目标二' }, columns: ['name', 'qty'] }]
    p.previewSelectedRef = 'ref-d2'
    agentApi = {}
    agentApi.agentWorkspace = async () => ({ snapshot: { sheets: { 'sheet-t1': { name: '目标一' }, 'sheet-t2': { name: '目标二' } }, sheetOrder: ['sheet-t1', 'sheet-t2'] } })
    datasetApi = {}
    const chunkCalls = []
    datasetApi.getArtifactChunks = async (ref, cursor) => {
      chunkCalls.push({ ref, cursor })
      if (cursor === null || cursor === undefined) return { rows: [{ name: 'a', qty: 1 }, { name: 'b', qty: 2 }], nextCursor: 'c2' }
      return { rows: [{ name: 'c<', qty: 3 }], nextCursor: null }
    }
    await p.openBatchProposalEntry()
    assert.ok(p.batchEntryOpen, '入口必须打开提案构建状态')
    assert.strictEqual(p.batchEntrySheetOptions.length, 2, '目标 Sheet 下拉必须来自工作簿快照的 Sheet 清单')
    assert.strictEqual(p.batchEntryPairs.length, 1, '默认一对目标')
    assert.strictEqual(p.batchEntryPairs[0].startRow, 0, '默认起始行 A1（0 基）')
    assert.strictEqual(p.batchEntryPairs[0].startColumn, 0, '默认起始列 A1（0 基）')
    assert.strictEqual(p.batchEntryPairs[0].sheetId, 'sheet-t2', '默认目标必须优先同名 Sheet（结果 selection.sheetName=目标二）')
    // 添加目标 → 1-N 对；新增对回退首个 Sheet、A1 起始
    p.addBatchProposalTarget()
    assert.strictEqual(p.batchEntryPairs.length, 2, '「添加目标」必须新增一对')
    assert.strictEqual(p.batchEntryPairs[1].sheetId, 'sheet-t1', '新增对默认回退首个 Sheet')
    assert.strictEqual(p.batchEntryPairs[1].startRow, 0, '新增对默认起始行 A1（0 基）')
    assert.strictEqual(p.batchEntryPairs[1].startColumn, 0, '新增对默认起始列 A1（0 基）')
    await p.buildBatchProposal()
    assert.strictEqual(chunkCalls.length, 2, '必须按分块取完全部行（nextCursor=null 才停止），实际 ' + chunkCalls.length)
    assert.strictEqual(chunkCalls[1].cursor, 'c2', '游标必须回传续取（连续分页不漏行）')
    assert.ok(chunkCalls.every(call => call.ref === 'ref-d2'), '分块读取必须针对所选结果的 resultRef')
    assert.ok(p.batchEntryPreview, '构建后必须产出预览')
    assert.strictEqual(p.batchEntryPreview.sheets.length, 2, '每对目标产出一份矩形')
    const first = p.batchEntryPreview.sheets[0]
    assert.deepStrictEqual(JSON.parse(JSON.stringify(first.values)), [['a', 1], ['b', 2], ['c<', 3]], '全部行组装，不做客户端截断')
    assert.strictEqual(first.sheetId, 'sheet-t2')
    assert.strictEqual(first.startRow, 0)
    assert.strictEqual(first.startColumn, 0)
    assert.strictEqual(first.rowCount, 3)
    assert.strictEqual(first.columnCount, 2)
    assert.strictEqual(first.range, 'A1:B3', '预览必须列明每对的范围')
    assert.deepStrictEqual(first.rejectRows, [3], '值含 < 的第 3 行必须标注将被网关拒绝，实际: ' + JSON.stringify(first.rejectRows))
    assert.strictEqual(first.totalCells, 6)
    assert.ok(p.batchEntryPreview.totalBatches > 0 && p.batchEntryPreview.totalCells === 12, '预览必须汇总总格数与总批数预估')
    assert.strictEqual(p.batchEntryOverwrite, 'empty-only', '统一覆盖政策默认 empty-only（保守）')
    // 非提案入口直接确认：无预览不得调用 proposeBatchPlan
    const p2 = panel().p
    p2.batchEntryOpen = true
    p2.confirmBatchProposalEntry()
    assert.ok(!p2.batchProposal, '未构建预览不得生成提案')
    assert.ok(p2.batchEntryError, '未构建预览必须给出提示')
  })

  await test('P1-1-E3 确认后调用既有 proposeBatchPlan 且 batchProposal 形状正确；对话框列明预算前置提示与网关拒绝标注', async () => {
    const { p } = panel()
    p.previewResultArtifacts = [{ goal: '统计结果', rowCount: 2, columnCount: 2,
      selection: { resultRef: 'ref-e3' }, columns: ['a', 'b'] }]
    p.previewSelectedRef = 'ref-e3'
    agentApi = {}
    agentApi.agentWorkspace = async () => ({ snapshot: { sheets: { 'sheet-t9': { name: '目标九' } }, sheetOrder: ['sheet-t9'] } })
    datasetApi = {}
    datasetApi.getArtifactChunks = async () => ({ rows: [{ a: 'x', b: 1 }, { a: 'y>', b: null }], nextCursor: null })
    await p.openBatchProposalEntry()
    p.batchEntryOverwrite = 'confirmed'
    await p.buildBatchProposal()
    const proposal = p.confirmBatchProposalEntry()
    assert.ok(proposal && p.batchProposal, '确认后必须经既有 proposeBatchPlan 建立冻结提案')
    assert.strictEqual(p.batchProposal.overwrite, 'confirmed', '统一覆盖政策必须进入提案')
    assert.strictEqual(p.batchProposal.sheets.length, 1)
    const sheet = p.batchProposal.sheets[0]
    assert.strictEqual(sheet.sheetId, 'sheet-t9')
    assert.strictEqual(sheet.startRow, 0)
    assert.strictEqual(sheet.startColumn, 0)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sheet.values)), [['x', 1], ['y>', null]], '提案值必须来自制品全部行（含 null 归一）')
    assert.ok(!p.batchEntryOpen && !p.batchEntryPreview, '确认后入口对话框必须关闭')
    // 冻结提案的登记载荷形状（经 confirmBatchPlan 已有路径，形状契约由既有 T19 保证；此处校验提案可被登记形状接受）
    assert.deepStrictEqual(Object.keys(sheet).sort(), ['batchCount', 'columnCount', 'range', 'rowCount', 'sheetId', 'startColumn', 'startRow', 'values'],
      '提案 Sheet 必须携带展示字段与登记四字段，实际: ' + JSON.stringify(Object.keys(sheet).sort()))
    // 对话框冻结文案：预算前置提示（服务端为准）与网关拒绝标注
    assert.ok(template.includes('4 MiB') && template.includes('64 批') && template.includes('20 万格'), '对话框必须前置提示 ≤4 MiB 请求体、≤64 批、≤20 万格（服务端为准）')
    assert.ok(template.includes('以服务端为准'), '预算提示必须注明以服务端为准')
    assert.ok(template.includes('将被网关拒绝'), '含 </> 值的行必须在对话框标注将被网关拒绝')
    assert.ok(template.includes('buildBatchProposal') && template.includes('confirmBatchProposalEntry'), '构建与确认入口必须接线')
    assert.ok(template.includes('openBatchProposalEntry'), '「提案批量写入」按钮必须接线到提案构建')
  })

  // ================= 第二轮复审 P1-3：回执发送/重传前的工作区票据校验 =================
  await test('P1-3-01 首次回执等待期间工作区失效+响应丢失：重传前校验票据——第二次回执不发出（计数=1），停止该失效协调器（stopped/定时器清除/停止后心跳不再触发），保护保持、不显示成功', async () => {
    timerLog.length = 0
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-p13'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    stub.queues.getAgent.push(runView(planId, 7))
    let releaseClaim
    stub.queues.claimBatch.push(() => new Promise(resolve => { releaseClaim = () => resolve(claimContract('effect-0', planId, 0)) }))
    // 首次回执挂起（响应随后丢失）：复审反例的在途断点
    let releaseFirstReceipt
    stub.queues.submitBatchReceipt.push(() => new Promise((resolve, reject) => { releaseFirstReceipt = () => reject(unknownTransport('回执响应丢失')) }))
    let current = true
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => current, onEvent: () => {}, api: stub.api })
    const runPromise = coordinator.run().catch(e => e)
    await flush()
    releaseClaim() // 契约到达 → 执行 → 回执发送（挂起）
    await flush()
    assert.strictEqual(stub.calls.filter(c => c.method === 'submitBatchReceipt').length, 1, '前置：首次回执已发出且仍在途')
    current = false // 首次回执等待期间工作区失效（epoch/generation/workbookId 变化）
    releaseFirstReceipt() // 响应丢失（传输未知，非 definitive）
    await flush()
    const error = await runPromise
    await flush()
    assert.strictEqual(stub.calls.filter(c => c.method === 'submitBatchReceipt').length, 1,
      '失效后第二次回执不得发出（重传前必须校验票据），实际发送 ' + stub.calls.filter(c => c.method === 'submitBatchReceipt').length + ' 次')
    // C5-D3 复审收口（已在交付报告申报，非静默改）：回执措辞冻结更新——"首次回执未送达且工作区已失效"
    // 改为"首次回执响应未收到（服务端可能已保存），且工作区已失效"（保留服务端可能已保存的语义）。
    // 本用例其余断言（第二次回执不发出/stopped/phase failed/心跳停摆）语义不变、全部保留。
    assert.ok(error && /RESULT_UNKNOWN/.test(String(error && error.message)) && /首次回执响应未收到（服务端可能已保存），且工作区已失效/.test(String(error && error.message)) && /已切换/.test(String(error && error.message)),
      '必须如实上报"首次回执响应未收到（服务端可能已保存），且工作区已失效"并停止，实际: ' + (error && error.message))
    assert.strictEqual(coordinator.state.stopped, true, '失效协调器必须停止')
    assert.strictEqual(coordinator.state.phase, 'failed', '不得显示成功（phase 必须为 failed），实际: ' + coordinator.state.phase)
    const heartbeatsBefore = stub.calls.filter(c => c.method === 'agentRequest').length
    await coordinator.heartbeatTick()
    assert.strictEqual(stub.calls.filter(c => c.method === 'agentRequest').length, heartbeatsBefore, '停止后心跳不得再触发')
    const sets = timerLog.filter(entry => entry[0] === 'set')
    const clears = timerLog.filter(entry => entry[0] === 'clear' && entry[1])
    assert.ok(sets.length >= 1, '前置：协调器曾启动心跳定时器')
    assert.ok(sets.every(s => clears.some(c => c[1] === s[2])), '失效协调器的所有定时器必须清除，实际 set=' + sets.length + ' clear=' + clears.length)
    assert.ok(!ws.calls.lock.includes(false), '失效路径不得释放工作区保护')
  })

  await test('P1-3-02 回执已送达（HTTP 响应收到）后工作区失效：不重传（发送计数=1）、epoch 停止并保持保护、不接纳不虚构结果', async () => {
    timerLog.length = 0
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-p13b'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    stub.queues.getAgent.push(runView(planId, 7))
    stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
    let releaseReceipt
    stub.queues.submitBatchReceipt.push(() => new Promise(resolve => { releaseReceipt = () => resolve(progressView(planId, 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 })) }))
    let current = true
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => current, onEvent: () => {}, api: stub.api })
    const runPromise = coordinator.run().catch(e => e)
    await flush()
    current = false // 回执在途期间工作区失效
    releaseReceipt() // HTTP 响应送达（服务端已保存本批）
    const error = await runPromise
    assert.strictEqual(stub.calls.filter(c => c.method === 'submitBatchReceipt').length, 1, '回执已送达后不得重传')
    assert.ok(error && /RESULT_UNKNOWN|已切换/.test(String(error && error.message)), '必须如实停止（不虚构成功），实际: ' + (error && error.message))
    assert.strictEqual(coordinator.state.stopped, true, '失效协调器必须停止')
    assert.strictEqual(coordinator.state.phase, 'failed', '不得显示成功，实际: ' + coordinator.state.phase)
    assert.strictEqual(ws.calls.reload.length, 0, '响应送达后的失效不得接纳草稿版本（不虚构结果）')
    assert.ok(!ws.calls.lock.includes(false), '失效路径不得释放工作区保护')
  })

  // ================= 第二轮复审 P2-05：同一工作区连续两份计划 =================
  await test('P2-05 同一工作区连续两份计划：计划1 COMPLETED 后终态旧 batchRunState 保留但不阻塞确认区——计划2 提案生成→确认区可见→确认执行→COMPLETED；requestId 不同、版本三元组接续计划1 checkpoint、无残留定时器；CANCELLING 不放行', async () => {
    timerLog.length = 0
    const component = load(panelFile).default
    const p = new Vue({
      data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
      methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
    })
    Object.assign(p, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, resultWritesEnabled: false, useAgent: false, run: null, syncRequired: false })
    // 工作区桩（prepare 返回当前接纳基线——D1 接续规则：计划1 保存接纳后 prepare 即为其 checkpoint 版本）
    const ws = workspaceStub()
    const reloadAccepted = []
    let accepted = { draftVersion: 3, branchVersion: 12, loadedRevision: 'hash-base' }
    ws.captureAuthorization = () => { ws.calls.probe.push(1); return { identity: { workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId },
      loadedRevision: accepted.loadedRevision, draftVersion: accepted.draftVersion, branchVersion: accepted.branchVersion,
      fingerprint: 'fp', activeSheetId: 'sheet-0', writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }] } }
    ws.prepare = async authorization => { ws.calls.prepare.push(authorization); return { branchId: REQ_BASE.branchId,
      draftVersion: accepted.draftVersion, branchVersion: accepted.branchVersion, loadedRevision: accepted.loadedRevision,
      revision: 'rev-' + accepted.draftVersion, snapshot: {}, activeSheetId: 'sheet-0', writeScopes: authorization.writeScopes } }
    ws.reload = async (isCurrent, options) => { ws.calls.reload.push({ options, isCurrentResult: typeof isCurrent === 'function' ? isCurrent() : null })
      if (reloadAccepted.length) accepted = Object.assign({}, accepted, reloadAccepted.shift())
      return { draftVersion: accepted.draftVersion, loadedRevision: accepted.loadedRevision } }
    ws.expectAccepted = (draftVersion, loadedRevision) => reloadAccepted.push({ draftVersion, loadedRevision })
    p.workspace = ws
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)

    // ---- 计划 1：登记 → 执行 → COMPLETED ----
    p.proposeBatchPlan([sheetEntry(0, 2, 2)], 'confirmed')
    const r1 = p.batchProposal.requestId
    const respA = registerResponse('plan-two-a', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-two-a', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })])
    respA.creation.requestId = r1
    stub.queues.registerBatchPlan.push(respA)
    stub.queues.getAgent.push(runView('plan-two-a', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-two-a', 0))
    ws.expectAccepted(4, 'hash-1') // 计划1 保存后 checkpoint：savedDraftVersion=4 / contentHash=hash-1
    stub.queues.submitBatchReceipt.push(progressView('plan-two-a', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-two-a', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-two-a', effectId: 'effect-0', persistedCount: 1, totalBatches: 1 })]))
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '', '计划1 不得报错: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'completed', '计划1 必须到达完成终态')
    assert.strictEqual(p.batchRunning, false, '计划1 成功后不得再处于运行态')
    assert.strictEqual(p.syncRequired, false, '计划1 成功后保护解除（下一份计划可提案）')

    // ---- 计划 2 提案：终态旧状态保留展示，但不得阻塞确认区 ----
    p.proposeBatchPlan([sheetEntry(1, 2, 2)], 'confirmed')
    const r2 = p.batchProposal.requestId
    assert.ok(r2 && r2 !== r1, '第二份提案必须生成且 requestId 必须不同')
    // 确认区可见性：按模板确认区块的真实 v-if 表达式求值（终态旧 batchRunState 不得阻塞）
    const confirmMatch = template.match(/<div v-if="([^"]+)" class="batch-plan-confirmation">/)
    assert.ok(confirmMatch, '确认区块必须存在于模板')
    assert.ok(/\bbatchProposal\b/.test(confirmMatch[1]), '确认区可见性必须以提案存在为前提，表达式: ' + confirmMatch[1])
    const visibleExpr = new Function('scope', 'with(scope){return !!(' + confirmMatch[1] + ')}')
    assert.strictEqual(visibleExpr(p), true, '第二份提案的确认区必须可见（终态 batchRunState 不得阻塞），表达式: ' + confirmMatch[1])
    assert.ok(/batchRunActive/.test(confirmMatch[1]), '确认区可见性必须绑定批次运行活跃态（终态感知门），表达式: ' + confirmMatch[1])
    // 活跃态语义：非终态（含 CANCELLING 取消未收敛）不放行——不破坏保护；终态放行
    assert.strictEqual(p.batchRunActive, false, '终态 completed 后批次运行不再是活跃态')
    p.batchRunState.phase = 'cancelling'
    assert.strictEqual(p.batchRunActive, true, 'CANCELLING（取消未收敛）必须视为运行活跃')
    assert.strictEqual(visibleExpr(p), false, '取消未收敛时确认区不得放行（保护不破坏）')
    p.batchRunState.phase = 'completed'

    // ---- 计划 2 确认执行 → COMPLETED ----
    const respB = registerResponse('plan-two-b', [sheetRow(1, { status: 'EXECUTING', runId: 'plan-two-b', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })])
    respB.creation.requestId = r2
    stub.queues.registerBatchPlan.push(respB)
    stub.queues.getAgent.push(runView('plan-two-b', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-two-b', 0))
    ws.expectAccepted(5, 'hash-2')
    stub.queues.submitBatchReceipt.push(progressView('plan-two-b', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 5, contentHash: 'hash-2', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-two-b', [sheetRow(1, { status: 'COMPLETED', runId: 'plan-two-b', effectId: 'effect-0', persistedCount: 1, totalBatches: 1 })]))
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '', '计划2 不得报错: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'completed', '计划2 必须到达完成终态')
    assert.strictEqual(p.batchRunState.sheets[0].sheetId, 'sheet-1', '计划2 展示状态必须来自其自身计划')
    assert.strictEqual(p.batchRunning, false)
    // 登记事实：两份计划各登记一次、requestId 不同、计划2 版本三元组接续计划1 保存后 checkpoint
    const registers = stub.calls.filter(c => c.method === 'registerBatchPlan')
    assert.strictEqual(registers.length, 2, '两份计划各登记一次，实际 ' + registers.length)
    assert.strictEqual(registers[0].args[0].requestId, r1, '计划1 登记必须使用其冻结 requestId')
    assert.strictEqual(registers[1].args[0].requestId, r2, '计划2 登记必须使用其冻结 requestId')
    assert.notStrictEqual(r1, r2, '两次登记的 requestId 必须不同')
    const second = registers[1].args[0]
    assert.strictEqual(second.expectedDraftVersion, 4, '计划2 expectedDraftVersion 必须接续计划1 保存后 checkpoint.savedDraftVersion=4，实际: ' + second.expectedDraftVersion)
    assert.strictEqual(second.loadedRevision, 'hash-1', '计划2 loadedRevision 必须接续计划1 checkpoint.contentHash，实际: ' + second.loadedRevision)
    assert.strictEqual(second.expectedBranchVersion, 12, '计划2 expectedBranchVersion 必须来自当前分支基线')
    // 无残留定时器：每个启动的心跳定时器都被清除
    const sets = timerLog.filter(entry => entry[0] === 'set')
    const clears = timerLog.filter(entry => entry[0] === 'clear' && entry[1])
    assert.ok(sets.length >= 2, '两份计划各启动一次心跳定时器，实际 ' + sets.length)
    assert.ok(sets.every(s => clears.some(c => c[1] === s[2])), '无残留定时器：每个心跳定时器必须被清除，实际 set=' + sets.length + ' clear=' + clears.length)
    assert.strictEqual(ws.calls.applyControlled.length, 2, '两份计划各执行一批')
    assert.strictEqual(ws.calls.lock.includes(false), true, '两份计划成功后都必须释放工作区锁')
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D2_REVIEW_FIX_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
