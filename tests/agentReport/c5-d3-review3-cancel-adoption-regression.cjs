'use strict'
// C5-D3 复审三轮 P1（取消终态本地接纳）回归（失败先行；复审反例即测试用例）。
// 红线史实（复审 P1 原文）：沿真实前端方法执行「确认计划 → 登记等待 → 取消 → 收到服务端 CANCELLED」后，
// 本地桩复测得到：syncRequired=true，工作区只执行过加锁没有释放；草稿重新加载次数为 0；关闭护栏已解除
// （batchCloseGuard=false），人工核实入口已隐藏（batchRecoveryAvailable=false）。此时用户可关闭面板，
// 计划状态被清空，但本地仍处于待同步保护中。现有 CANCELLED 放行用例（review2 P1-D / E1）预先设定锁已
// 释放，未验证正常取消流程如何达到该状态。
// 整改（复审要求）：补齐取消后的服务器草稿同步、版本核对和保护释放流程——取消采纳编排
// adoptCancelledBatchPlan（产品页 workspace 方法，复用 reconcileBatchPlanFacts 全 PERSISTED 分支的既有
// 接纳机制：reload(skipPreserve) + 最后完成 Sheet 检查点版本核对 → 齐备才释放保护）；完成本地接纳前
// 保留核实入口和关闭护栏（batchCloseGuard=true / batchRecoveryAvailable=true），接纳成功后再放行；
// 面板检测到 cancelConverged（planStatus=CANCELLED 经 applyBatchEvent/核实到达）且本地尚未接纳时自动
// 触发一次（幂等：已接纳不重复）；失败 → 护栏恢复阻塞 + 核实入口保留（可人工重试）。不得清空 sheets。
// 覆盖（全链：真实 confirmBatchPlan → 桩 transport 登记 → 真实协调器 → 取消 → 服务端 CANCELLED 投影 →
//       真实产品页采纳编排；workspace 的 prepare/saveWorkingState 基线与本测无关，按既有桩约定提供）：
//   C-01 正例：confirm → register 成功（桩）→ 取消请求提交（cancelBatchPlan 桩返回 CANCELLED 投影）→
//       协调器以 cancelled 收尾（保护保持）→ 采纳编排自动执行（reconcileEffect 核实无 UNKNOWN/在途 →
//       getBatchPlan 复核 CANCELLED 终态 → reload ≥1 + 检查点版本核对）→ 保护释放（lock false /
//       syncRequired false / agentLocked false）→ batchCloseGuard=false → sheets 保留（CANCELLED +
//       NOT_STARTED 展示）→ 文案「已取消（本地已同步）」。接纳完成前护栏=true、入口=true。
//       （RED 史实：现状 reload=0、锁不释放、guard=false、入口=false。）
//   C-02 失败分支：采纳时 checkpoint 版本不一致（reload 返回与检查点不符的版本）→ RESULT_UNKNOWN、
//       保护重置（lock true / syncRequired true / agentSyncRequired true）、batchCloseGuard=true、
//       核实入口保留；人工重试（verifyBatchRecovery 路由取消采纳编排）在版本一致后接纳释放。
//   C-03 取消竞态：采纳编排进行中工作区失效（epoch/generation 切换）→ 编排停止（不 reload、不释放），
//       新上下文锁与核实态不被触碰。
//   C-04 幂等：CANCELLED 投影重复到达 / 重复触发采纳 → 编排不重复执行（reconcileEffect 与 reload
//       计数不增），已接纳态不被破坏。
// 模板文案契约：取消接纳成功后展示「已取消（本地已同步）」（来源级断言，同 c5-d2 T18 模式）。
// 无 jsdom/无浏览器/无后端/无网络。既有 14+26+21+43 项 spec 零改动零失败。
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

// ---------- 装载器（与 c5-d3-batch-progress-recovery 同源） ----------
let agentApi = {}, workbookApi = {}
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
    setTimeout: () => 0, clearTimeout: () => {},
    setInterval: () => 1, clearInterval: () => {},
    require: name => {
      if (name === '@/api/ai/agent') return new Proxy({}, { get: (_, k) => agentApi[k] })
      if (name === '@/api/ai/workbook') return new Proxy({}, { get: (_, k) => workbookApi[k] })
      if (name === '@/api/ai/dataset') return new Proxy({}, { get: () => undefined })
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
function agentJsRequire(name) {
  if (name === '@/utils/auth') return { getToken: () => 'token-x' }
  return { create: () => ({ request: async () => { throw Object.assign(new Error('no http handler'), { isAxiosError: true }) } }) }
}

const indexFile = path.join(dir, 'index.vue')
const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const panelSource = fs.readFileSync(panelFile, 'utf8')
const panelTemplate = panelSource.slice(panelSource.indexOf('<template>') + '<template>'.length, panelSource.lastIndexOf('</template>'))
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }

// ---------- 夹具：后端 D1 契约真实形状（与 c5-d3-batch-progress-recovery 同源） ----------
const REQ_BASE = { transportVersion: 2, requestId: 'req-plan-ca', workbookId: 10, branchId: 100,
  expectedDraftVersion: 3, expectedBranchVersion: 12, loadedRevision: 'hash-base', overwrite: 'confirmed' }
function sheetEntry(i, rows, cols) {
  const values = []
  for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < cols; c++) row.push('v' + i + '-' + r + '-' + c); values.push(row) }
  return { sheetId: 'sheet-' + i, startRow: i, startColumn: 0, values }
}
function planRequest(sheets) { return Object.assign({}, REQ_BASE, { sheets }) }
function progressView(runId, effectId, opts) {
  const over = opts || {}
  const total = over.totalBatches == null ? 2 : over.totalBatches
  const persisted = over.persistedCount == null ? 0 : over.persistedCount
  return { runId, effectId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, status: over.status || 'EXECUTING',
    batchContractVersion: 1, totalBatches: total, effectStatus: over.effectStatus || 'CLAIMED',
    batches: over.batches || [], persistedCount: persisted, actualProgress: total ? Math.floor(persisted * 100 / total) : 0,
    nextBatchIndex: over.nextBatchIndex == null ? persisted : over.nextBatchIndex,
    journalRule: '未物化批次仅显示检查点已保存，不渲染完成或可回滚状态',
    checkpoint: { state: 'SAVED', batchIndex: over.checkpointBatchIndex == null ? persisted - 1 : over.checkpointBatchIndex,
      savedDraftVersion: over.savedDraftVersion == null ? 3 + persisted : over.savedDraftVersion,
      contentHash: over.contentHash == null ? 'hash-' + persisted : over.contentHash } }
}
function creationOf(runId, effectId, requestId) {
  return { runId, effectId, requestId, kind: 'BATCH_WRITE', workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId }
}
function planProjection(planId, sheets, status) {
  return { planId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, overwrite: REQ_BASE.overwrite,
    totalBatches: sheets.reduce((n, s) => n + s.totalBatches, 0), persistedCount: sheets.reduce((n, s) => n + s.persistedCount, 0),
    status: status || (sheets.every(s => s.status === 'COMPLETED') ? 'COMPLETED' : 'ACTIVE'),
    sheets }
}
function sheetRow(i, over) {
  const rows = 2, cols = 2, per = Math.floor(1000 / cols), total = Math.ceil(rows / per)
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
function batchRow(index, status) {
  const row = { batchId: 'batch-' + index, batchIndex: index, chunkRef: 'chunk-' + index, chunkRows: 2, verificationSpecId: 'vs-' + index, status }
  if (status === 'PERSISTED') { row.journal = 'BATCH_PERSISTED'; row.journalText = '批次已物化并核实' }
  else { row.journal = 'CHECKPOINT_SAVED'; row.journalText = '检查点已保存' }
  return row
}
// reconcile 响应 = progressView + reconciledBy（服务端核实声明）
function reconcileView(runId, effectId, opts) {
  return Object.assign(progressView(runId, effectId, opts), { reconciledBy: { basis: 'server-verified-draft-hash', clientDeclarationsAccepted: false } })
}

// ---------- 取消场景夹具：两 Sheet 计划，取消时 Sheet 0 已登记未保存、Sheet 1 未开始（D1 CANCELLED 投影形状） ----------
const cancelProjection = planId => planProjection(planId, [
  sheetRow(0, { status: 'CANCELLED', persistedCount: 0, totalBatches: 2, runId: planId, effectId: 'effect-0' }),
  sheetRow(1, { status: 'NOT_STARTED', persistedCount: 0, totalBatches: 2 })], 'CANCELLED')
const cancelledReconcileView = () => reconcileView('plan-ca', 'effect-0', { status: 'CANCELLED', effectStatus: 'CANCELLED',
  totalBatches: 2, persistedCount: 0, checkpointBatchIndex: -1, savedDraftVersion: 3, contentHash: 'hash-base',
  batches: [batchRow(0, 'PLANNED'), batchRow(1, 'PLANNED')] })
const cancelledFinalPlan = planId => ({ planId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId,
  status: 'CANCELLED', totalBatches: 4, persistedCount: 0, sheets: cancelProjection(planId).sheets })
const workspaceState = (draftVersion, loadedRevision) => ({ workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId,
  branchName: 'main', version: 5, headCommitId: 'h', workbookVersion: 1, workingState: null,
  loadedRevision, draftVersion, snapshot: { stub: true } })

// ---------- API 桩（协调器 transport 与产品页共用 '@/api/ai/agent'） ----------
function apiStubEx() {
  const calls = [], queues = {}
  for (const name of ['registerBatchPlan', 'resolveBatchPlanCreation', 'getBatchPlan', 'continueBatchPlanSheet',
    'cancelBatchPlan', 'claimBatch', 'submitBatchReceipt', 'getAgent', 'agentRequest', 'agentWorkspace', 'reconcileEffect']) queues[name] = []
  const make = name => (...args) => {
    calls.push({ method: name, args })
    const q = queues[name]
    if (!q.length) return Promise.reject(new Error('unexpected api call: ' + name))
    const next = q.shift()
    return typeof next === 'function' ? next(args) : Promise.resolve(next)
  }
  const api = {}
  for (const name of Object.keys(queues)) api[name] = make(name)
  return { api, calls, queues }
}
const countCalls = (stub, method) => stub.calls.filter(c => c.method === method).length

// ---------- 产品页对象（真实 index.vue 方法；快照/表格引擎按既有桩约定替换） ----------
function cancelChainPage(applied) {
  const c = load(indexFile).default
  const p = c.data()
  for (const [k, v] of Object.entries(c.methods)) p[k] = v.bind(p)
  p.errors = []
  p.$modal = { msgError() {}, msgWarning() {}, msgSuccess() {} }
  p.nextUiFrame = async () => {}
  p.currentDocumentId = 10; p.currentBranchId = 100; p.workspaceGeneration = 1
  p.getSnapshot = () => ({ stub: true })
  p.applyAgentSnapshot = async snapshot => { applied.push(snapshot); return snapshot }
  p.univerAPI = { getActiveWorkbook: () => ({ getActiveSheet: () => ({ getSheetId: () => 'sheet-0',
    getActiveRange: () => ({ getA1Notation: () => 'A1:B2' }) }) }) }
  return p
}

// ---------- 混合 workspace：prepare 基线桩（与本测无关）+ 真实 reload/采纳/核实编排/批次任务 ----------
function chainWorkspace(page, lockCalls) {
  return {
    lock: v => { lockCalls.push(v); page.lockAgentWorkspace(v) },
    captureAuthorization: () => page.captureAgentAuthorization(),
    prepare: async authorization => ({ branchId: REQ_BASE.branchId, draftVersion: 3, branchVersion: 12,
      loadedRevision: 'hash-base', revision: 'rev', snapshot: {}, activeSheetId: 'sheet-0', writeScopes: authorization.writeScopes }),
    reload: (isCurrent, options) => page.reloadAgentDraft(isCurrent, options),
    applyControlled: async manifest => { appliedControlled.push(manifest); return { ok: true,
      cells: (manifest.cells || []).map(c => ({ sheetId: c.sheetId, row: c.row, column: c.column, value: c.value, formula: '' })) } },
    runBatchPersistTask: (description, runCoordinator) => page.runBatchPersistTask(description, runCoordinator),
    adoptCancelledBatchPlan: plan => page.adoptCancelledBatchPlan(plan),
    reconcileBatchPlanFacts: plan => page.reconcileBatchPlanFacts(plan)
  }
}
let appliedControlled = []

// ---------- 面板（真实组件选项，含 watch —— 自动触发链路必须真实） ----------
function fullPanel(ws) {
  const component = load(panelFile).default
  const p = new Vue({
    data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
    methods: component.methods, computed: component.computed, watch: component.watch, beforeDestroy: component.beforeDestroy
  })
  Object.assign(p, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, resultWritesEnabled: false,
    useAgent: false, run: null, syncRequired: false })
  p.workspace = ws
  return p
}

// ---------- 全链装配：提案 → 确认（登记成功、首批查询挂起）→ 取消 → CANCELLED 投影 → 协调器收尾 ----------
// 采纳编排首个 effect 核实恒挂起（releaseReconcile 释放）——保证「接纳完成前」状态可被观察。
async function cancelChain({ planId = 'plan-ca', adoptWorkspaceState = null } = {}) {
  appliedControlled = []
  const applied = []
  const lockCalls = []
  const page = cancelChainPage(applied)
  const ws = chainWorkspace(page, lockCalls)
  const p = fullPanel(ws)
  const stub = apiStubEx()
  agentApi = stub.api
  // 登记（冻结 requestId）→ 首批任务查询挂起（协调器停在 runSheet 的 getAgent）
  stub.queues.registerBatchPlan.push(registerResponse(planId, [
    sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 }),
    sheetRow(1, { status: 'NOT_STARTED', persistedCount: 0, totalBatches: 2 })]))
  let releaseGetAgent = null
  stub.queues.getAgent.push(() => new Promise(resolve => { releaseGetAgent = resolve }))
  // 首批领取契约完整（取消在领取响应后、执行前命中 assertDispatchable —— 未执行任何浏览器写入）
  stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
  // 取消响应：服务端 CANCELLED 投影（D1 形状）
  stub.queues.cancelBatchPlan.push(cancelProjection(planId))
  // 取消后的采纳编排：首个 effect 核实挂起（释放后按注入队列续行：计划复核 → 草稿同步）
  let releaseReconcile = null
  stub.queues.reconcileEffect.push(() => new Promise(resolve => { releaseReconcile = resolve }))
  stub.queues.getBatchPlan.push(cancelledFinalPlan(planId))
  stub.queues.agentWorkspace.push(adoptWorkspaceState || workspaceState(3, 'hash-base'))

  p.proposeBatchPlan([sheetEntry(0, 2, 2), sheetEntry(1, 2, 2)], 'confirmed')
  stub.queues.registerBatchPlan[0].creation.requestId = p.batchProposal.requestId
  const confirmPromise = p.confirmBatchPlan()
  await flush()
  assert.ok(p.batchCoordinator, '确认后协调器必须已创建')
  assert.strictEqual(p.batchRunState.phase, 'sheet-start', '登记完成、Sheet 0 已开始派发（首批任务查询挂起前）')
  assert.strictEqual(p.batchRunState.planStatus, 'ACTIVE', '登记投影 planStatus')
  // 取消请求提交（真实 cancelBatchRun → requestCancel → performCancel）→ 服务端 CANCELLED 投影到达
  await p.cancelBatchRun()
  assert.strictEqual(countCalls(stub, 'cancelBatchPlan'), 1, '取消请求恰提交一次')
  assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED', '服务端 CANCELLED 投影必须写入 planStatus（applyBatchEvent）')
  assert.strictEqual(p.cancelConverged, true, 'planStatus=CANCELLED → cancelConverged')
  assert.strictEqual(p.batchRunning, true, '协调器仍在收尾（batchRunning 保持）——护栏不得提前放行')
  assert.strictEqual(p.batchCloseGuard, true, '收尾期关闭护栏保持')
  // 释放首批查询 → 协调器断言不可派发（cancelRequested）→ 以 cancelled 收尾 → confirmBatchPlan catch 保护保持
  releaseGetAgent(runView(planId, 7))
  const confirmError = await confirmPromise.catch(e => e)
  await flush()
  return { p, page, ws, stub, applied, lockCalls, confirmError, releaseReconcile }
}

;(async () => {
  // ================= C-01：全链取消正例（RED 基线 = 复审 P1 反例） =================
  await test('C-01 [全链] confirm → register → cancel → 服务端 CANCELLED 投影 → 采纳编排自动执行（reload+检查点核对）→ 保护释放 → 护栏放行 → sheets 保留；接纳完成前护栏与核实入口保持', async () => {
    const { p, page, ws, stub, applied, lockCalls, releaseReconcile } = await cancelChain()
    // ---- 收尾后基线（复审 RED 事实）：保护保持、零接纳动作 ----
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '协调器以 cancelled 收尾')
    assert.strictEqual(p.syncRequired, true, '收尾后面板核实保护保持（RED 史实：取消路径不释放）')
    assert.strictEqual(page.agentLocked, true, '工作区锁保持（RED 史实：只加锁不释放）')
    assert.deepStrictEqual(lockCalls.filter(v => v === false), [], 'RED 史实：工作区从未释放')
    assert.strictEqual(countCalls(stub, 'agentWorkspace'), 0, 'RED 史实：取消后零草稿同步')
    assert.strictEqual(appliedControlled.length, 0, '取消后绝不执行任何批次写入')
    assert.strictEqual(countCalls(stub, 'claimBatch'), 1, '取消前首批领取已发生（契约完整）')
    // ---- 接纳完成前（采纳编排挂起窗口）：护栏保持阻塞、核实入口保留 ----
    // （RED 史实：复审者实测 batchCloseGuard=false、batchRecoveryAvailable=false——收敛即放行，接纳未发生。
    //   故护栏/入口断言先于编排计数断言，RED 首个失败点即复审反例事实。）
    await flush() // watch(cancelAdoptionPending) 自动触发采纳编排 → 首个 effect 核实挂起
    assert.strictEqual(p.batchCloseGuard, true, '本地接纳完成前关闭护栏必须保持阻塞（复审 P1：不得先放行）')
    assert.strictEqual(p.batchRecoveryAvailable, true, '本地接纳完成前核实入口必须保留（复审 P1）')
    assert.strictEqual(p.cancelAdoptionPending, true, '取消采纳待办成立（服务端收敛 + 本地未接纳）')
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), 1, '采纳编排必须自动触发恰一次（逐 effect 服务端核实）')
    // ---- 采纳编排：逐 effect 核实 → 计划级 CANCELLED 复核 → reload 草稿同步 + 检查点版本核对 → 释放 ----
    releaseReconcile(cancelledReconcileView())
    await flush(); await flush()
    assert.strictEqual(countCalls(stub, 'agentWorkspace'), 1, '采纳必须执行服务器草稿同步（reload ≥1），RED 史实=0')
    assert.strictEqual(applied.length, 1, 'reload 必须真实应用服务器草稿快照')
    const effects = stub.calls.filter(c => c.method === 'reconcileEffect').map(c => c.args[0])
    assert.deepStrictEqual(effects, ['effect-0'], '仅核实持有 effect 身份的 Sheet（NOT_STARTED 无 effect 不核实）')
    assert.strictEqual(countCalls(stub, 'getBatchPlan'), 1, '采纳必须独立复核服务端计划 CANCELLED 终态')
    // ---- 接纳结果：保护释放、护栏放行、入口关闭、事实保留 ----
    assert.strictEqual(p.syncRequired, false, '接纳成功后核实保护释放')
    assert.strictEqual(page.agentSyncRequired, false, '产品页核实态释放')
    assert.strictEqual(page.agentLocked, false, '工作区锁释放')
    assert.ok(lockCalls.includes(false), '必须真实释放工作区锁（lock false）')
    assert.strictEqual(p.cancelLocallyAdopted, true, '本地已接纳（取消 + 同步完成）')
    assert.strictEqual(p.batchCloseGuard, false, '接纳成功后关闭护栏放行（复审 P1：接纳后才放行）')
    assert.strictEqual(p.batchRecoveryAvailable, false, '接纳成功后核实入口关闭')
    assert.strictEqual(p.batchError, '', '接纳成功不得报错，实际: ' + p.batchError)
    assert.strictEqual(p.batchRunning, false)
    // sheets 保留（已保存事实 + 未执行 Sheet 展示，不得清空）
    assert.strictEqual(p.batchRunState.sheets.length, 2, 'sheets 两条保留（不清空）')
    assert.strictEqual(p.batchRunState.sheets[0].status, 'CANCELLED', 'Sheet 0 取消事实保留展示')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'effect-0', 'effect 身份保留')
    assert.strictEqual(p.batchRunState.sheets[1].status, 'NOT_STARTED', '未执行 Sheet 展示保留')
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED', '服务端终态保留')
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '终态相位保留')
    assert.strictEqual(p.cancelConverged, true)
    // 幂等：重复投影不重复编排（详见 C-04，此处防串扰）
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), 1, '采纳编排恰执行一次')
  })

  await test('C-01b [模板] 取消接纳成功文案契约：模板必须区分「已取消（本地已同步）」（接纳后）与本地同步中/取消中（保护保持）', async () => {
    assert.ok(panelTemplate.indexOf('已取消（本地已同步）') >= 0, '模板必须提供「已取消（本地已同步）」文案')
    assert.ok(panelTemplate.indexOf('cancelLocallyAdopted') >= 0, '文案必须绑定本地接纳状态（cancelLocallyAdopted）')
    assert.ok(panelTemplate.indexOf('取消中（保护保持）') >= 0, '未收敛文案「取消中（保护保持）」必须保留')
  })

  // ================= C-02：采纳失败分支（checkpoint 版本不一致）→ 保护重置 + 入口保留 + 人工重试 =================
  await test('C-02 [全链] 采纳时 reload 版本与检查点不一致 → RESULT_UNKNOWN、保护重置（lock true/syncRequired true）、batchCloseGuard=true、核实入口保留；人工重试（verifyBatchRecovery 路由取消采纳编排）在版本一致后接纳释放', async () => {
    const { p, page, ws, stub, lockCalls, releaseReconcile } = await cancelChain({ adoptWorkspaceState: workspaceState(999, 'other-hash') })
    await flush()
    releaseReconcile(cancelledReconcileView())
    await flush(); await flush()
    // 自动采纳失败（版本不一致）→ 保护重置、不放行
    assert.strictEqual(p.syncRequired, true, '版本不一致 → 核实保护重置')
    assert.strictEqual(page.agentSyncRequired, true, '产品页核实保护重置')
    assert.strictEqual(page.agentLocked, true, '工作区锁不得释放')
    assert.deepStrictEqual(lockCalls.filter(v => v === false), [], '失败分支绝不释放工作区锁')
    assert.ok(/RESULT_UNKNOWN/.test(p.batchError) && /保护保持|核实/.test(p.batchError), '必须如实透传版本不一致错误并说明保护保持，实际: ' + p.batchError)
    assert.strictEqual(p.batchCloseGuard, true, '未接纳 → 关闭护栏保持阻塞')
    assert.strictEqual(p.batchRecoveryAvailable, true, '未接纳 → 核实入口保留（可人工重试）')
    assert.strictEqual(p.cancelLocallyAdopted, false)
    // 人工重试：版本一致后经 verifyBatchRecovery 路由到取消采纳编排 → 接纳释放
    stub.queues.reconcileEffect.push(cancelledReconcileView())
    stub.queues.getBatchPlan.push(cancelledFinalPlan('plan-ca'))
    stub.queues.agentWorkspace.push(workspaceState(3, 'hash-base'))
    await p.verifyBatchRecovery()
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), 2, '人工重试恰再执行一次采纳编排')
    assert.strictEqual(p.syncRequired, false, '重试接纳后核实保护释放')
    assert.strictEqual(page.agentLocked, false, '重试接纳后释放工作区锁')
    assert.ok(lockCalls.includes(false), '重试接纳后必须真实释放工作区锁')
    assert.strictEqual(p.batchCloseGuard, false, '重试接纳后护栏放行')
    assert.strictEqual(p.batchRecoveryAvailable, false, '重试接纳后入口关闭')
    assert.strictEqual(p.cancelLocallyAdopted, true)
    assert.strictEqual(p.batchRunState.sheets.length, 2, '重试接纳后 sheets 仍保留')
  })

  // ================= C-03：取消竞态——采纳编排进行中工作区失效 → 停止并保护，不误释放 =================
  await test('C-03 [全链] 采纳编排进行中工作区失效（epoch/generation 切换）→ 编排停止（不 reload、不释放），新上下文锁与核实态不被触碰', async () => {
    const { p, page, ws, stub, applied, lockCalls, releaseReconcile } = await cancelChain()
    await flush()
    // 编排已在进行中（首个 effect 核实挂起）
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), 1, '取消采纳编排必须已在进行中（前置事实；RED 史实：编排不存在）')
    // 工作区失效：面板票据 + 产品页身份一并前移（新上下文干净）
    p.generation++; p.responseEpoch++
    page.currentDocumentId = 999; page.workspaceGeneration++
    page.agentLocked = false; page.agentSyncRequired = false
    releaseReconcile(cancelledReconcileView())
    await flush(); await flush()
    assert.strictEqual(countCalls(stub, 'getBatchPlan'), 0, '失效后编排必须停止（不得继续计划复核）')
    assert.strictEqual(countCalls(stub, 'agentWorkspace'), 0, '失效后不得对已切换工作区执行草稿同步，RED 无此路径')
    assert.strictEqual(applied.length, 0, '失效后不得应用任何快照')
    assert.deepStrictEqual(lockCalls.filter(v => v === false), [], '失效编排绝不误释放（旧上下文锁/新上下文锁均不得释放）')
    assert.strictEqual(page.agentLocked, false, '新上下文锁不被旧编排触碰（保持干净）')
    assert.strictEqual(page.agentSyncRequired === false, true, '新上下文核实态不被旧编排污染')
  })

  // ================= C-04：幂等——CANCELLED 投影重复到达 → 采纳不重复执行 =================
  await test('C-04 [全链] CANCELLED 投影重复到达（applyBatchEvent）与重复触发采纳 → 编排不重复执行（reconcileEffect/reload 计数不增），已接纳态保持', async () => {
    const { p, page, ws, stub, releaseReconcile } = await cancelChain()
    await flush()
    releaseReconcile(cancelledReconcileView())
    await flush(); await flush()
    assert.strictEqual(p.cancelLocallyAdopted, true, '前置事实：接纳已完成')
    const effectsBefore = countCalls(stub, 'reconcileEffect')
    const reloadsBefore = countCalls(stub, 'agentWorkspace')
    assert.ok(effectsBefore >= 1 && reloadsBefore >= 1, '前置事实：编排已执行')
    // 重复 CANCELLED 投影到达（applyBatchEvent 真实路径）
    p.applyBatchEvent(p.stateTicket(), { phase: 'cancelled', message: '重复投影',
      plan: cancelledFinalPlan('plan-ca') })
    await flush(); await flush()
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED')
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), effectsBefore, '重复投影不得重复编排（reconcileEffect 计数不增）')
    assert.strictEqual(countCalls(stub, 'agentWorkspace'), reloadsBefore, '重复投影不得重复草稿同步（reload 计数不增）')
    // 重复触发采纳（直接调用入口）→ 幂等短路
    await p.adoptCancelledBatchPlan()
    await flush()
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), effectsBefore, '已接纳后重复触发必须幂等短路')
    assert.strictEqual(p.syncRequired === false, true, '已接纳态不被破坏')
    assert.strictEqual(page.agentLocked === false, true, '保护保持释放态')
    // 即便外部把 syncRequired 置回 true（他源保护），已接纳计划不得再次自动编排
    p.syncRequired = true
    await flush(); await flush()
    assert.strictEqual(countCalls(stub, 'reconcileEffect'), effectsBefore, '已接纳计划不得再次自动编排')
    assert.strictEqual(p.cancelAdoptionPending === false, true, '已接纳 → 取消采纳待办不成立')
    p.syncRequired = false
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D3_REVIEW3_CANCEL_ADOPTION_FULL_CHAIN_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
