'use strict'
// C5-D3 进度与恢复集成（index.vue 产品级）回归（失败先行）。
// 红线史实：D2 批次协调器只接入 AgentTaskPanel 事实区（batchRunState），产品级 persistBusy/进度遮罩
// （runPersistTask 双收敛既有实现，c4-batch-progress 修复史实）完全没有批次通道——批次执行期间无
// persistBusy 保护遮罩、无产品级真实 persistedCount/totalBatches 进度；登记重试提示"登记响应未返回"
// 对"已收到 409"场景措辞不精确；UNKNOWN 停止后无人工核实入口。
// 复用 c4-batch-progress 的 index.vue 轻量装载 + c5-d2 的协调器/面板装载与真实 D1 契约夹具
// （progressView = BatchWriteService.progressView 真实形状：batches[].status/journal、checkpoint.
// savedDraftVersion/contentHash、actualProgress、reconciledBy；reconcile 结算 PERSISTED/PLANNED/仍 UNKNOWN）。
// 无浏览器/无后端/无网络。
// 覆盖（D3 交付 + §7 B10/B11/B13/D3 UNKNOWN 恢复）：
//   A1  B11 双收敛正例：进度只由服务端事实事件驱动（0→1/2→2/2），ratio=100 时封顶 99 + "等待执行收敛核实"，
//       执行器收敛（协调器内部核验服务端计划终态+版本一致）后才置 100/"批量写入完成"；interval（心跳）触发不改变进度
//   A2  B11 服务端账本先到（persistedCount==total + actualProgress=100 事实）但执行器未收敛（最终计划未收敛）
//       → 不假完成：bar 99、无成功文案，如实报错
//   A2b 双收敛锚点兜底：执行器返回未收敛计划 → index 独立复核拒绝，不置成功
//   A3  执行器侧未收敛（接纳探针与 checkpoint 版本不一致）→ 不假成功；agentLocked/agentSyncRequired 不被触碰
//   A4  B10 进度查询挂起但执行器仍挂起 → persistBusy 保持、第二次保存拒绝、停止新 claim；
//       在途收敛（挂起查询失败）后如实报错，不假完成
//   A5  B13 切换工作簿后迟到 progress/终态事实 → 不回填新工作区、不误释放新上下文锁
//   A6  取消收尾 → "批量写入已停止（保护保持）"，保护不释放，已保存事实保留
//   B1  面板 confirmBatchPlan 路由 workspace.runBatchPersistTask（双收敛既有实现）+ 事实仅上报服务端投影
//       （plan/progress；'registering' 不上报估算值），事实形状契约
//   B2  回退兼容：workspace 未提供 runBatchPersistTask（D2 时代桩）→ 按 D2 原语义直接运行，零回归
//   B3  人工核实入口（PERSISTED 分支）：核实编排走 workspace.reconcileBatchPlanFacts → 接纳后释放保护、事实区更新
//   B4  PLANNED 分支：如实标注未落盘（绝不宣称回滚），保护保持，不自动续派
//   B5  UNKNOWN 分支：保持保护并提示，不接纳不续派
//   B6  核实入口可见性（failed/cancelled 且存在待核实 Sheet）与能力缺失守卫
//   B7  核实 epoch 隔离：切换工作簿后旧核实结论不回填、不误释放新上下文
//   C1  index 核实编排 PERSISTED 全接纳：reconcile → 计划级收敛核查（getBatchPlan 身份+COMPLETED+persisted==total）
//       → reload（跳过脏草稿保留）+ 检查点版本核对 → 才释放保护；顺序与版本断言
//   C1b 版本不一致 → RESULT_UNKNOWN，保护恢复（syncRequired/lock 重新置位），不释放
//   C2  PLANNED 编排分支：未落盘如实标注、不宣称回滚、无 reload、无计划核查、保护保持
//   C3  UNKNOWN 编排分支：VERIFY_REQUIRED、无 reload、保护保持
//   C4  核实编排 epoch 守卫：切换后旧响应丢弃，不触碰新上下文
//   C5  适配器接线与任务描述映射：adapter 暴露 runBatchPersistTask/reconcileBatchPlanFacts；
//       persistTaskDescription 的 batch/effectId 归一化；批次任务初始备注
//   D1  登记重试提示中性措辞："登记响应未确认…"（如实描述重试/核实两种结局），不得再断言"未返回"
// 取消收敛判定回归（D1 复审 5 点，PART E；T-取消-01~07）：
//   E1  T-取消-01 [要点1 失败用例] plan CANCELLED（cancelConverged）且 sheets 保留已保存 Sheet（COMPLETED
//       2/2 + effectId）、NOT_STARTED Sheet（0/2 + effectId）→ batchCloseGuard=false 放行；sheets 两条
//       保留（已保存事实+未执行展示，不清空）；batchRecoveryAvailable=false（已确认取消无核实入口）
//   E2  T-取消-02 [要点2] CANCELLING（phase=cancelling）与 phase=cancelled 但 planStatus 缺失两态：
//       batchCloseGuard=true 继续拦截、batchRecoveryAvailable=true 提供核实入口、sheets 保留；
//       cancelling 非终态 → 确认区不放行（batchRunActive=true），cancelled 终态展示保留但护栏不放宽
//   E3  T-取消-03 [要点2] 核实编排返回 UNKNOWN（Sheet 仍 VERIFY_REQUIRED）→ 保护保持（lock+syncRequired）、
//       关闭不放行、sheets 保留展示、核实入口可重试；守护信号显式发射保持 true
//   E4a T-取消-04 [要点2] 取消后核实放行必须三锚点齐备：逐 Sheet reconcile 全 PERSISTED → 计划级收敛
//       核查（getBatchPlan 身份+COMPLETED+persisted==total）→ reload（跳过脏草稿保留）+ 最后完成 Sheet
//       checkpoint 版本核对通过 → 才接纳释放保护；顺序与版本断言；sheets 合并服务端事实保留
//   E4b T-取消-04b [要点2] 版本核对不一致 → RESULT_UNKNOWN 拒绝接纳、保护重置（lock+syncRequired 重新
//       置位）不放行；已 reload 但不接纳
//   E5  T-取消-05 [要点3] 仅协调器相位 cancelled（catch 终态事件无 plan 投影，planStatus 缺失）→ 拦截
//       不得放行；放行只认服务端计划投影事件写入的 planStatus=CANCELLED；投影替换保留 sheets 事实
//       （effectId/已保存批数）
//   E6  T-取消-06 [要点4] 普通 Agent 关闭回归：无批次信号（batchRunState=null、batchRunning=false）→
//       batchCloseGuard=false 护栏不覆盖普通路径；批次信号出现才收紧（准备期 batchRunning / registered /
//       executing 逐相位拦截），干净完成终态解除，回到无批次保持放行（受控写入 close-guard 行为不回归）
//   E7  T-取消-07 [要点4] 连续计划正常：计划1 COMPLETED（护栏放行）→ 计划2 提案→确认区可见→确认执行→
//       COMPLETED（护栏再次放行）；requestId 不同、版本三元组接续计划1 checkpoint、守护信号显式发射
//       序列逐计划 [false(复位),true(准备期),true(登记),false(完成)]（DOM 级点击链路由
//       c5-d3-review2-close-guard-regression.cjs P1-A~P1-E 覆盖）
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

// ---------- 装载器（c4-batch-progress + c5-d2 混合：setTimeout 丢弃回调沿用 c4 约定，setInterval 记录供行为取证） ----------
let agentApi = {}, datasetApi = {}
const intervals = []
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
    setInterval: (fn, delay) => { intervals.push({ fn, delay }); return intervals.length },
    clearInterval: () => {},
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

const indexFile = path.join(dir, 'index.vue')
const executorFile = path.join(dir, 'batch-write-executor.js')
const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const panelSource = fs.readFileSync(panelFile, 'utf8')
const panelTemplate = panelSource.slice(panelSource.indexOf('<template>') + '<template>'.length, panelSource.lastIndexOf('</template>'))

// ---------- 夹具：后端 D1 契约真实形状（与 c5-d2 同源，reconcile 响应补 reconciledBy） ----------
const REQ_BASE = { transportVersion: 2, requestId: 'req-plan-1', workbookId: 10, branchId: 100,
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
function planProjection(planId, sheets) {
  return { planId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, overwrite: REQ_BASE.overwrite,
    totalBatches: sheets.reduce((n, s) => n + s.totalBatches, 0), persistedCount: sheets.reduce((n, s) => n + s.persistedCount, 0),
    status: sheets.every(s => s.status === 'COMPLETED') ? 'COMPLETED' : 'ACTIVE',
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
function batchRow(index, status, journal) {
  const row = { batchId: 'batch-' + index, batchIndex: index, chunkRef: 'chunk-' + index, chunkRows: 2, verificationSpecId: 'vs-' + index, status }
  if (status === 'PERSISTED') { row.journal = 'BATCH_PERSISTED'; row.journalText = '批次已物化并核实' }
  else { row.journal = journal || 'CHECKPOINT_SAVED'; row.journalText = '检查点已保存' }
  return row
}
// reconcile 响应 = progressView + reconciledBy（服务端核实声明，客户端声明一律不收）
function reconcileView(runId, effectId, opts) {
  return Object.assign(progressView(runId, effectId, opts), { reconciledBy: { basis: 'server-verified-draft-hash', clientDeclarationsAccepted: false } })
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
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }

// 单 Sheet 双批完整通过夹具
function happySingleSheetQueues(stub, planId, ws) {
  const s0 = sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })
  stub.queues.registerBatchPlan.push(registerResponse(planId, [s0]))
  stub.queues.getAgent.push(runView(planId, 7))
  stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
  ws.expectAccepted(4, 'hash-1')
  stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 1, nextBatchIndex: 1, effectStatus: 'CLAIMED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0,
    batches: [batchRow(0, 'PERSISTED')] }))
  stub.queues.getAgent.push(runView(planId, 7))
  stub.queues.claimBatch.push(claimContract('effect-0', planId, 1, { batchId: 'batch-1' }))
  ws.expectAccepted(5, 'hash-2')
  stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 2, nextBatchIndex: 2, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 5, contentHash: 'hash-2', checkpointBatchIndex: 1,
    batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'PERSISTED')] }))
  const done0 = sheetRow(0, { status: 'COMPLETED', runId: planId, effectId: 'effect-0', persistedCount: 2, totalBatches: 2 })
  stub.queues.getBatchPlan.push(planProjection(planId, [done0]))
  return stub
}

// ---------- index 页面对象（c4-batch-progress 模式） ----------
function indexPage() {
  const c = load(indexFile).default
  const p = c.data()
  for (const [k, v] of Object.entries(c.methods)) p[k] = v.bind(p)
  p.errors = []
  p.$modal = { msgError: e => p.errors.push(String(e)), msgWarning() {}, msgSuccess() {} }
  p.nextUiFrame = async () => {}
  return p
}

// 测试侧事实装配器：与面板 batchPersistFact 的形状契约一致（B1 单独验证真实实现）。
// 仅上报携带服务端投影（plan/progress）或失败/取消收尾（且计划已登记）的事件；登记中不上报估算值。
function makeFactForwarder(report) {
  const state = { phase: 'registering', planId: null, totalBatches: 0, persistedCount: 0, sheets: [] }
  return event => {
    if (event.plan && Array.isArray(event.plan.sheets)) {
      state.planId = event.plan.planId; state.totalBatches = event.plan.totalBatches
      state.persistedCount = event.plan.persistedCount
      state.sheets = event.plan.sheets.map(sheet => Object.assign({}, sheet))
    }
    if (event.progress && event.sheetIndex != null) {
      const sheet = state.sheets[event.sheetIndex]
      if (sheet) {
        sheet.persistedCount = event.progress.persistedCount
        if (event.phase === 'sheet-completed') sheet.status = 'COMPLETED'
        else if (sheet.status === 'NOT_STARTED') sheet.status = 'EXECUTING'
      }
      state.persistedCount = state.sheets.reduce((sum, sheet) => sum + (sheet.persistedCount || 0), 0)
    }
    if (event.phase) state.phase = event.phase
    if (event.plan || event.progress || ((event.phase === 'failed' || event.phase === 'cancelled') && state.planId)) {
      report({ phase: state.phase, planId: state.planId, totalBatches: state.totalBatches, persistedCount: state.persistedCount,
        actualProgress: event.progress && event.progress.actualProgress !== undefined && event.progress.actualProgress !== null ? event.progress.actualProgress : null,
        sheets: state.sheets.map(sheet => Object.assign({}, sheet)), message: event.message !== undefined ? event.message : '' })
    }
  }
}

;(async () => {
  // ================= PART A：index 产品级批次执行任务（真实协调器） =================
  await test('A1 B11 双收敛正例：进度只由服务端事实驱动(0→1/2→2/2)，ratio=100 封顶99+等待收敛文案，执行器收敛后才置100/"批量写入完成"；interval 不改变进度', async () => {
    intervals.length = 0
    const executor = load(executorFile)
    const p = indexPage()
    p.agentLocked = true; p.agentSyncRequired = true // 面板确认即锁定的保护语义（面板级在 B1 断言）
    const ws = workspaceStub()
    const stub = apiStub()
    happySingleSheetQueues(stub, 'plan-a1', ws)
    let releaseFinal
    stub.queues.getBatchPlan.length = 0
    stub.queues.getBatchPlan.push(() => new Promise(resolve => { releaseFinal = () => resolve(planProjection('plan-a1', [sheetRow(0, { status: 'COMPLETED', runId: 'plan-a1', effectId: 'effect-0', persistedCount: 2, totalBatches: 2 })])) }))
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, report => {
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws,
        isCurrent: () => true, onEvent: makeFactForwarder(report), api: stub.api })
      return coordinator.run()
    })
    const settled = { done: false, error: null }
    task.then(() => { settled.done = true }, e => { settled.done = true; settled.error = e })
    await flush(); await flush()
    assert.strictEqual(settled.done, false, '最终计划核实挂起期间任务不得收敛')
    assert.strictEqual(p.persistBusy, true, '执行器未收敛时 persistBusy 必须保持')
    assert.ok(/已保存 2\/2 批（服务端事实）/.test(p.persistTitle), '进度必须是真实 persistedCount/totalBatches，实际: ' + p.persistTitle)
    assert.ok(/actualProgress 100%/.test(p.persistTitle), '服务器 actualProgress=100 必须作为事实记录，实际: ' + p.persistTitle)
    assert.ok(/等待执行收敛核实/.test(p.persistTitle), '执行器/本地接纳未收敛时必须明示等待收敛，实际: ' + p.persistTitle)
    assert.strictEqual(p.persistProgress, 99, '未收敛时进度条必须封顶 99（不得置 100），实际 ' + p.persistProgress)
    assert.notStrictEqual(p.persistTitle, '批量写入完成', '未收敛不得显示完成文案')
    assert.strictEqual(intervals.length, 1, '批次路径不得安排进度定时器（唯一 interval 是协调器心跳），实际 ' + intervals.length)
    intervals[0].fn() // 心跳 interval 触发不得驱动进度（无定时器增长）
    assert.strictEqual(p.persistProgress, 99, 'interval 触发后进度不得变化（无定时器增长），实际 ' + p.persistProgress)
    assert.strictEqual(p.persistTitle.indexOf('已保存 2/3') < 0, true, '进度绝不定时自增')
    releaseFinal()
    const result = await task
    assert.strictEqual(settled.error, null, '双收敛后必须成功：' + (settled.error && settled.error.message))
    assert.strictEqual(result.planId, 'plan-a1')
    assert.strictEqual(p.persistProgress, 100, '执行器收敛+服务端计划终态+全 Sheet 收敛齐备后才置 100')
    assert.strictEqual(p.persistTitle, '批量写入完成', '完成文案，实际: ' + p.persistTitle)
    assert.strictEqual(p.persistNote, '', '完成后清空备注')
    assert.strictEqual(p.agentLocked, true, 'runBatchPersistTask 不得触碰保护（释放由调用方承担）')
  })

  await test('A2 B11 服务端账本先到（persistedCount==total + actualProgress=100 事实）但执行器未收敛（最终计划未收敛）→ 不假完成，如实报错', async () => {
    intervals.length = 0
    const executor = load(executorFile)
    const p = indexPage()
    const ws = workspaceStub()
    const stub = apiStub()
    happySingleSheetQueues(stub, 'plan-a2', ws)
    stub.queues.getBatchPlan.length = 0
    // 服务端已全部保存（persisted==total）但计划级终态未收敛（status=ACTIVE）——persisted==total 单独不构成成功
    stub.queues.getBatchPlan.push(Object.assign(planProjection('plan-a2', [sheetRow(0, { status: 'EXECUTING', runId: 'plan-a2', effectId: 'effect-0', persistedCount: 2, totalBatches: 2 })]), { status: 'ACTIVE', persistedCount: 2 }))
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, report => {
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: makeFactForwarder(report), api: stub.api })
      return coordinator.run()
    })
    const settled = { done: false, error: null }
    task.then(() => { settled.done = true }, e => { settled.done = true; settled.error = e })
    await flush(); await flush()
    await assert.rejects(async () => { throw settled.error || new Error('任务不应成功') }, /计划尚未收敛/, '计划未收敛必须如实报错')
    assert.strictEqual(settled.done, true)
    assert.strictEqual(p.persistProgress, 99, '服务端账本 100% 事实也不得置 100（未收敛），实际 ' + p.persistProgress)
    assert.notStrictEqual(p.persistTitle, '批量写入完成', '任一未收敛不得显示成功')
    assert.strictEqual(p.persistTitle, '批量写入失败', '失败文案，实际: ' + p.persistTitle)
    assert.ok(/计划尚未收敛/.test(p.persistNote), '失败备注必须如实携带错误，实际: ' + p.persistNote)
    assert.ok(!ws.calls.lock.includes(false), '失败路径不得释放保护')
  })

  await test('A2b 双收敛锚点兜底：执行器返回未收敛计划 → index 独立复核拒绝，不置成功', async () => {
    const p = indexPage()
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, async () => ({ planId: 'plan-x',
      plan: { status: 'EXECUTING', totalBatches: 2, persistedCount: 2, sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] } }))
    await assert.rejects(task, /双收敛锚点/, '执行器返回未收敛计划必须被产品页锚点拒绝')
    assert.strictEqual(p.persistTitle, '批量写入失败', '不得显示成功，实际: ' + p.persistTitle)
    assert.notStrictEqual(p.persistProgress, 100)
    assert.ok(/双收敛/.test(p.persistNote), '备注必须说明锚点未满足，实际: ' + p.persistNote)
  })

  await test('A3 执行器侧未收敛（接纳探针与 checkpoint 版本不一致）→ 不假成功；保护不被触碰', async () => {
    const executor = load(executorFile)
    const p = indexPage()
    p.agentLocked = true; p.agentSyncRequired = true
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-a3'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
    stub.queues.getAgent.push(runView(planId, 7))
    stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 1, nextBatchIndex: 1, effectStatus: 'CLAIMED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getAgent.push(runView(planId, 7))
    stub.queues.claimBatch.push(claimContract('effect-0', planId, 1, { batchId: 'batch-1' }))
    // 服务端终态 COMPLETED/PERSISTED 已到（最后一笔回执），但本地接纳探针版本不一致 → 执行器不收敛
    stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 2, nextBatchIndex: 2, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 5, contentHash: 'hash-2', checkpointBatchIndex: 1 }))
    ws.expectAccepted(999, 'other-hash')
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, report => {
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: makeFactForwarder(report), api: stub.api })
      return coordinator.run()
    })
    await assert.rejects(task, /本地接纳版本与服务器检查点不一致|RESULT_UNKNOWN/, '版本不一致必须停住不成功')
    assert.strictEqual(p.persistTitle, '批量写入失败', '服务端 COMPLETED/PERSISTED 单独不构成成功，实际: ' + p.persistTitle)
    assert.strictEqual(p.persistProgress, 50, '进度停留在最后一次已接纳的真实事实（1/2），实际 ' + p.persistProgress)
    assert.ok(/不一致/.test(p.persistNote) && /999\/5/.test(p.persistNote), '备注如实携带版本不一致错误（draft 999/5），实际: ' + p.persistNote)
    assert.strictEqual(p.agentLocked, true, '保护不得被产品页任务释放')
    assert.strictEqual(p.agentSyncRequired, true, '核实保护不得被产品页任务清除')
    assert.strictEqual(ws.calls.reload.length, 2, '两批各自走 reload 接纳路径（第二批 reload 后探针版本不一致才失败）')
  })

  await test('A4 B10 进度查询挂起但执行器仍挂起 → persistBusy 保持、第二次保存拒绝、停止新 claim；在途收敛后如实报错，不假完成', async () => {
    const executor = load(executorFile)
    const p = indexPage()
    p.agentLocked = true; p.agentSyncRequired = true
    p.hasData = true; p.univerAPI = {}
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-a4'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    let releaseGetAgent
    stub.queues.getAgent.push(() => new Promise((_, reject) => { releaseGetAgent = () => reject(unknownTransport('进度查询传输中断')) }))
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, report => {
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: makeFactForwarder(report), api: stub.api })
      return coordinator.run()
    })
    const settled = { done: false, error: null }
    task.then(() => { settled.done = true }, e => { settled.done = true; settled.error = e })
    await flush()
    assert.strictEqual(settled.done, false, '进度查询挂起期间执行器仍挂起，任务不得收敛')
    assert.strictEqual(p.persistBusy, true, 'persistBusy 必须保持（不得提前释放），实际 ' + p.persistBusy)
    await assert.rejects(() => p.saveCurrentWorkbook(false), /请先停止或完成智能体任务/, '第二次保存必须被拒绝')
    assert.strictEqual(stub.calls.filter(c => c.method === 'claimBatch').length, 0, '进度查询未收敛期间停止新派发（无 claim）')
    releaseGetAgent()
    const error = await task.catch(e => e)
    assert.ok(error && /RESULT_UNKNOWN|进度查询传输中断/.test(String(error && error.message)), '在途收敛后必须如实报错')
    assert.strictEqual(settled.done, true)
    assert.strictEqual(p.persistTitle, '批量写入失败', '不假完成，实际: ' + p.persistTitle)
    assert.notStrictEqual(p.persistProgress, 100, '绝不置 100 假完成')
    assert.ok(/进度查询传输中断/.test(p.persistNote), '备注如实携带失败原因，实际: ' + p.persistNote)
    assert.strictEqual(stub.calls.filter(c => c.method === 'claimBatch').length, 0, '查询失败后停止新派发')
  })

  await test('A5 B13 切换工作簿后迟到 progress/终态事实 → 不回填新工作区、不误释放新上下文锁', async () => {
    const executor = load(executorFile)
    const p = indexPage()
    p.agentLocked = true
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-a5'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
    let releaseGetAgent
    stub.queues.getAgent.push(() => new Promise((_, reject) => { releaseGetAgent = () => reject(unknownTransport('进度查询传输中断')) }))
    let current = true
    const reportCalls = []
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, report => {
      const forward = makeFactForwarder(report)
      const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws,
        isCurrent: () => current, onEvent: event => { forward(event); reportCalls.push(event.phase) }, api: stub.api })
      return coordinator.run()
    })
    const settled = { done: false, error: null }
    task.then(() => { settled.done = true }, e => { settled.done = true; settled.error = e })
    await flush()
    assert.strictEqual(p.persistProgress, 0, '登记事实（0/2）已驱动进度条')
    assert.ok(/已保存 0\/2 批/.test(p.persistTitle), '登记事实已展示')
    // 切换工作簿：新工作区干净（无锁、无核实态）
    current = false
    p.currentDocumentId = 999; p.workspaceGeneration++
    p.agentLocked = false; p.agentSyncRequired = false
    // 迟到的 progress 事实（模拟旧协调器事件）不得回填新工作区
    const oldIdentity = { workbookId: 10, branchId: 100, generation: p.workspaceGeneration - 1 }
    p.applyBatchPersistProgress({ phase: 'batch-saved', planId, totalBatches: 2, persistedCount: 1, actualProgress: 50, sheets: [{ sheetIndex: 0, status: 'EXECUTING', persistedCount: 1, totalBatches: 2, effectId: 'effect-0' }], message: '' })
    assert.strictEqual(p.persistProgress, 0, '迟到事实不得回填（进度保持旧任务最后事实 0），实际 ' + p.persistProgress)
    assert.ok(!/已保存 1\/2/.test(p.persistTitle), '迟到事实不得改写状态文案')
    releaseGetAgent()
    await task.catch(() => {})
    assert.strictEqual(settled.done, true, '旧任务以停止收尾')
    assert.strictEqual(p.agentLocked, false, '旧任务失败不得触碰新上下文锁')
    assert.strictEqual(p.agentSyncRequired, false, '旧任务失败不得触碰新上下文核实态')
    assert.strictEqual(p.persistProgress, 0, '终态事实（经切换后的上报）不得回填')
  })

  await test('A6 取消收尾 → "批量写入已停止（保护保持）"，保护不释放，已保存事实保留', async () => {
    const executor = load(executorFile)
    const p = indexPage()
    p.agentLocked = true; p.agentSyncRequired = true
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-a6'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 2 })]))
    stub.queues.getAgent.push(runView(planId, 7))
    stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
    ws.expectAccepted(4, 'hash-1')
    let releaseReceipt
    stub.queues.submitBatchReceipt.push(() => new Promise(resolve => { releaseReceipt = () => resolve(progressView(planId, 'effect-0', { totalBatches: 2, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0, batches: [batchRow(0, 'PERSISTED')] })) }))
    stub.queues.cancelBatchPlan.push(planProjection(planId, [sheetRow(0, { status: 'COMPLETED', runId: planId, effectId: 'effect-0', persistedCount: 1, totalBatches: 2 })]))
    let coordinatorRef = null
    const task = p.runBatchPersistTask({ title: '正在执行批量写入计划…' }, report => {
      coordinatorRef = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 2, 2)]), workspace: ws, isCurrent: () => true, onEvent: makeFactForwarder(report), api: stub.api })
      return coordinatorRef.run()
    })
    await flush()
    await coordinatorRef.requestCancel()
    releaseReceipt()
    const error = await task.catch(e => e)
    assert.ok(error && error.cancelled === true, '取消以停止错误收尾')
    assert.strictEqual(p.persistTitle, '批量写入已停止（保护保持）', '取消收尾文案，实际: ' + p.persistTitle)
    assert.strictEqual(p.persistProgress, 50, '已保存批次事实保留（1/2），实际 ' + p.persistProgress)
    assert.notStrictEqual(p.persistProgress, 100, '取消绝不显示成功')
    assert.strictEqual(p.agentLocked, true, '取消后保护保持（释放由核实流程承担）')
    assert.strictEqual(p.agentSyncRequired, true, '取消后核实保护保持')
    assert.strictEqual(stub.calls.filter(c => c.method === 'cancelBatchPlan').length, 1, '取消恰提交一次')
    assert.strictEqual(stub.calls.filter(c => c.method === 'claimBatch').length, 1, '取消后不得续派（取消前批次恰一次）')
  })

  // ================= PART B：面板接线（AgentTaskPanel） =================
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

  await test('B1 面板路由 workspace.runBatchPersistTask + 事实仅上报服务端投影（plan/progress；registering 不上报），事实形状契约', async () => {
    const { p, ws } = panel()
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    const planId = 'plan-b1'
    happySingleSheetQueues(stub, planId, ws)
    stub.queues.registerBatchPlan[0].creation.requestId = null // 由面板冻结 requestId 覆盖（下方 confirm 前）
    const routed = [], factCalls = []
    ws.runBatchPersistTask = (description, runCoordinator) => { routed.push(description); return runCoordinator(facts => factCalls.push(facts)) }
    p.proposeBatchPlan([sheetEntry(0, 2, 2)], 'confirmed')
    stub.queues.registerBatchPlan[0].creation.requestId = p.batchProposal.requestId
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '', '成功路径不得报错: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'completed')
    assert.strictEqual(routed.length, 1, '批次执行必须路由产品级 runBatchPersistTask')
    assert.strictEqual(routed[0].title, '正在执行批量写入计划…', '任务标题，实际: ' + JSON.stringify(routed[0]))
    const phases = factCalls.map(f => f.phase)
    assert.deepStrictEqual(phases, ['registered', 'sheet-start', 'batch-saved', 'batch-saved', 'sheet-completed', 'completed'],
      '事实仅来自服务端投影事件（无 registering 估算），实际: ' + JSON.stringify(phases))
    assert.strictEqual(factCalls[0].planId, planId)
    assert.strictEqual(factCalls[0].totalBatches, 2, 'totalBatches 必须来自服务端计划投影')
    assert.strictEqual(factCalls[0].persistedCount, 0)
    assert.strictEqual(factCalls[0].sheets[0].effectId, 'effect-0', '事实必须携带服务端 effect 身份')
    const saved = factCalls.find(f => f.phase === 'batch-saved')
    assert.strictEqual(saved.persistedCount, 1, 'batch-saved 事实必须是服务端 persistedCount')
    assert.strictEqual(saved.actualProgress, 50, 'actualProgress 事实必须透传（真实 progress 形状）')
    assert.strictEqual(ws.calls.lock.includes(false), true, '成功收敛后释放工作区锁')
    assert.strictEqual(p.syncRequired, false, '成功后核实态释放')
  })

  await test('B2 回退兼容：workspace 未提供 runBatchPersistTask（D2 时代桩）→ 按 D2 原语义直接运行', async () => {
    const { p, ws } = panel()
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    const planId = 'plan-b2'
    happySingleSheetQueues(stub, planId, ws)
    p.proposeBatchPlan([sheetEntry(0, 2, 2)], 'confirmed')
    stub.queues.registerBatchPlan[0].creation.requestId = p.batchProposal.requestId
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '')
    assert.strictEqual(p.batchRunState.phase, 'completed', '回退路径必须与 D2 语义一致')
    assert.strictEqual(p.batchRunState.persistedCount, 2)
    assert.strictEqual(ws.calls.lock.includes(false), true)
    assert.strictEqual(stub.calls.filter(c => c.method === 'registerBatchPlan').length, 1)
  })

  await test('B3 人工核实入口 PERSISTED 分支：核实走 workspace.reconcileBatchPlanFacts → 接纳后释放保护、事实区更新', async () => {
    const { p, ws } = panel()
    const outcome = { outcome: 'PERSISTED', accepted: true, message: '已按服务端核实接纳：全部 Sheet 已保存（2/2 批），工作区保护已释放',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] }
    const received = []
    ws.reconcileBatchPlanFacts = async plan => { received.push(plan); return outcome }
    p.batchRunState = { phase: 'failed', planId: 'plan-b3', message: '保存回执与重传均未返回，保持保护并核实',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }],
      persistedCount: 1, totalBatches: 2 }
    assert.strictEqual(p.batchRecoveryAvailable, true, '停止且存在待核实 Sheet 时核实入口必须可用')
    await p.verifyBatchRecovery()
    assert.strictEqual(received.length, 1, '核实必须经产品页编排（人工触发恰一次）')
    assert.strictEqual(received[0].planId, 'plan-b3')
    assert.strictEqual(received[0].sheets[0].effectId, 'effect-0')
    assert.strictEqual(p.syncRequired, false, '接纳后核实保护释放')
    assert.strictEqual(ws.calls.lock.includes(false), true, '接纳后释放工作区锁')
    assert.strictEqual(p.batchError, '', '接纳后不得报错')
    assert.deepStrictEqual(p.batchRunState.sheets, outcome.sheets, '事实区必须按核实结论更新')
    assert.ok(p.batchRunState.message.includes('已按服务端核实接纳'), '结论消息必须展示')
  })

  await test('B4 PLANNED 分支：如实标注未落盘（绝不宣称回滚），保护保持，不自动续派', async () => {
    const { p, ws } = panel()
    const outcome = { outcome: 'PLANNED', accepted: false,
      message: '已核实：Sheet 0 存在未落盘批次（服务器无该批保存事实）；已保存部分保留，未落盘部分不自动续派，保护保持',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'STOPPED_UNSAVED', persistedCount: 1, totalBatches: 2 }] }
    ws.reconcileBatchPlanFacts = async () => outcome
    p.batchRunState = { phase: 'failed', planId: 'plan-b4', message: '',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }],
      persistedCount: 1, totalBatches: 2 }
    await p.verifyBatchRecovery()
    assert.strictEqual(p.syncRequired, true, '未接纳必须保持核实保护')
    assert.ok(!ws.calls.lock.includes(false), '未接纳不得释放工作区锁')
    assert.ok(/未落盘/.test(p.batchError), '必须如实标注未落盘，实际: ' + p.batchError)
    assert.ok(!/回滚/.test(p.batchError.replace('不会自动回滚', '')) && p.batchError.indexOf('已回滚') < 0 && !/已回滚|已撤销/.test(p.batchError),
      '绝不宣称回滚/撤销，实际: ' + p.batchError)
    assert.strictEqual(p.batchRunState.sheets[0].status, 'STOPPED_UNSAVED', '事实区按未落盘结论更新')
    assert.strictEqual(p.batchRunState.phase, 'failed', '计划不得显示为已完成')
  })

  await test('B5 UNKNOWN 分支：保持保护并提示，不接纳不续派', async () => {
    const { p, ws } = panel()
    const outcome = { outcome: 'UNKNOWN', accepted: false,
      message: 'Sheet 0 的批次无法由服务端草稿哈希核实（保持 UNKNOWN），已保持保护；请稍后重试核实或停止任务',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'VERIFY_REQUIRED', persistedCount: 1, totalBatches: 2 }] }
    ws.reconcileBatchPlanFacts = async () => outcome
    p.batchRunState = { phase: 'failed', planId: 'plan-b5', message: '',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }],
      persistedCount: 1, totalBatches: 2 }
    await p.verifyBatchRecovery()
    assert.strictEqual(p.syncRequired, true, 'UNKNOWN 必须保持核实保护')
    assert.ok(!ws.calls.lock.includes(false), 'UNKNOWN 不得释放工作区锁')
    assert.ok(/UNKNOWN|无法/.test(p.batchError), '必须提示无法核实，实际: ' + p.batchError)
    assert.strictEqual(p.batchRunState.sheets[0].status, 'VERIFY_REQUIRED', '待核实状态展示')
  })

  await test('B6 核实入口可见性与能力缺失守卫', async () => {
    const { p, ws } = panel()
    // 可见性：failed + 待核实 Sheet
    p.batchRunState = { phase: 'failed', planId: 'plan-b6', sheets: [{ sheetIndex: 0, effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }] }
    assert.strictEqual(p.batchRecoveryAvailable, true)
    p.batchRunState = { phase: 'completed', planId: 'plan-b6', sheets: [{ sheetIndex: 0, effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] }
    assert.strictEqual(p.batchRecoveryAvailable, false, '已完成计划不提供核实入口')
    p.batchRunState = { phase: 'failed', planId: null, sheets: [{ sheetIndex: 0, effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }] }
    assert.strictEqual(p.batchRecoveryAvailable, false, '计划未登记（无身份）不提供核实入口')
    p.batchRunState = { phase: 'failed', planId: 'plan-b6', sheets: [{ sheetIndex: 0, effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] }
    // C5-D3 复审整改（已在交付报告申报，非静默改）：该夹具正是「全部 Sheet 本地已 COMPLETED 但计划级
    // 收敛未确认（终态收敛失败，如最终计划查询失败）」的恢复卡死反例状态。旧断言 false（"全部 Sheet 已完成
    // 不提供核实入口"）是复审修复前的旧契约；复审 P1-3 要求该状态必须提供计划级重查入口（重查成功前
    // 保护保持、入口可重试），故期望值改为 true。已完成计划（phase=completed）仍不提供入口（见上）。
    assert.strictEqual(p.batchRecoveryAvailable, true, '全部 Sheet 本地已 COMPLETED 但计划级收敛未确认（终态收敛失败）必须提供计划级重查入口')
    p.batchRunState = { phase: 'failed', planId: 'plan-b6', sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', status: 'NOT_STARTED', persistedCount: 0, totalBatches: 2 }] }
    assert.strictEqual(p.batchRecoveryAvailable, false, '无 effect 身份（未创建子任务）不提供核实入口')
    // 能力缺失守卫：workspace 未提供编排能力 → 如实报错且保护保持
    delete ws.reconcileBatchPlanFacts
    p.batchRunState = { phase: 'failed', planId: 'plan-b6b', sheets: [{ sheetIndex: 0, effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }] }
    await p.verifyBatchRecovery()
    assert.ok(/核实入口不可用|保护保持/.test(p.batchError), '能力缺失必须如实报错，实际: ' + p.batchError)
    assert.ok(!ws.calls.lock.includes(false))
  })

  await test('B7 核实 epoch 隔离：切换工作簿后旧核实结论不回填、不误释放新上下文', async () => {
    const { p, ws } = panel()
    let release
    const outcome = { outcome: 'PERSISTED', accepted: true, message: '已按服务端核实接纳', sheets: [] }
    ws.reconcileBatchPlanFacts = () => new Promise(resolve => { release = () => resolve(outcome) })
    p.batchRunState = { phase: 'failed', planId: 'plan-b7', sheets: [{ sheetIndex: 0, effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }] }
    const promise = p.verifyBatchRecovery()
    await flush()
    p.generation++; p.responseEpoch++ // 切换工作簿
    release()
    await promise.catch(() => {})
    await flush()
    assert.ok(!ws.calls.lock.includes(false), '旧核实不得误释放新上下文锁')
    assert.strictEqual(p.batchRunState.sheets[0].status, 'EXECUTING', '旧核实结论不得回填事实区')
    assert.strictEqual(p.batchRunState.phase, 'failed', '事实区相位不得被旧结论改写')
  })

  // ================= PART C：index 核实编排（真实 reconcileBatchPlanFacts） =================
  let cCalls = [], cReconcileQueue = [], cPlanQueue = [], cWorkspaceQueue = [], cApplied = []
  function resetPartC() {
    cCalls = []; cReconcileQueue = []; cPlanQueue = []; cWorkspaceQueue = []; cApplied = []
    agentApi = {
      agentCapabilities: () => Promise.resolve({}),
      agentWorkspace: () => { cCalls.push(['agentWorkspace']); return Promise.resolve(cWorkspaceQueue.length ? cWorkspaceQueue.shift() : {}) },
      activeAgent: () => Promise.resolve({}),
      getAgent: () => Promise.resolve({}),
      agentRequest: () => Promise.resolve({}),
      getEffectBatches: () => Promise.resolve({}),
      reconcileEffect: (effectId, tv) => { cCalls.push(['reconcileEffect', effectId, tv]); return Promise.resolve(cReconcileQueue.shift()) },
      getBatchPlan: planId => { cCalls.push(['getBatchPlan', planId]); return Promise.resolve(cPlanQueue.length ? cPlanQueue.shift() : null) }
    }
  }
  function recoveryPage() {
    resetPartC()
    const p = indexPage()
    p.currentDocumentId = 10; p.currentBranchId = 100; p.workspaceGeneration = 1
    p.getSnapshot = () => ({ stub: true })
    p.applyAgentSnapshot = async snapshot => { cApplied.push(snapshot); return snapshot }
    return p
  }
  const fullPlanView = () => reconcileView('run-c1', 'effect-1', { status: 'COMPLETED', effectStatus: 'PERSISTED', totalBatches: 2, persistedCount: 2,
    checkpointBatchIndex: 1, savedDraftVersion: 12, contentHash: 'hash-final',
    batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'PERSISTED')] })
  const finalPlan = () => ({ planId: 'plan-c1', workbookId: 10, branchId: 100, status: 'COMPLETED', totalBatches: 4, persistedCount: 4,
    sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
      { sheetIndex: 1, sheetId: 'sheet-1', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] })
  const recoveryPlan = () => ({ planId: 'plan-c1', sheets: [
    { sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
    { sheetIndex: 1, sheetId: 'sheet-1', effectId: 'effect-1', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }] })

  await test('C1 PERSISTED 全接纳：reconcile → 计划级收敛核查 → reload（跳过脏草稿保留）+ 检查点版本核对 → 才释放保护', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    cReconcileQueue.push(fullPlanView())
    cPlanQueue.push(finalPlan())
    cWorkspaceQueue.push({ workbookId: 10, branchId: 100, branchName: 'main', version: 5, headCommitId: 'h', workbookVersion: 1,
      workingState: null, loadedRevision: 'hash-final', draftVersion: 12, snapshot: { stub: true } })
    const outcome = await p.reconcileBatchPlanFacts(recoveryPlan())
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-1', 2], ['getBatchPlan', 'plan-c1'], ['agentWorkspace']],
      '核实顺序必须 reconcile→计划收敛核查→本地接纳 reload，实际: ' + JSON.stringify(cCalls))
    assert.strictEqual(outcome.outcome, 'PERSISTED')
    assert.strictEqual(outcome.accepted, true, '三锚点齐备才接纳')
    assert.ok(/已按服务端核实接纳/.test(outcome.message) && /2\/4 批|4\/4/.test(outcome.message), '接纳消息，实际: ' + outcome.message)
    assert.strictEqual(outcome.sheets[1].status, 'COMPLETED', 'Sheet 事实按服务端核实更新')
    assert.strictEqual(cApplied.length, 1, '接纳必须 reload 服务器草稿')
    assert.strictEqual(p.agentLocked, false, '接纳后释放工作区锁')
    assert.strictEqual(p.agentSyncRequired, false, '接纳后核实态释放')
    assert.strictEqual(p.draftVersion, 12, '本地基线版本必须与服务端检查点一致')
    assert.strictEqual(p.loadedRevision, 'hash-final')
  })

  await test('C1b 接纳版本与检查点不一致 → RESULT_UNKNOWN，保护恢复，不释放', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    cReconcileQueue.push(fullPlanView())
    cPlanQueue.push(finalPlan())
    cWorkspaceQueue.push({ workbookId: 10, branchId: 100, branchName: 'main', version: 5, headCommitId: 'h', workbookVersion: 1,
      workingState: null, loadedRevision: 'other-hash', draftVersion: 999, snapshot: { stub: true } })
    await assert.rejects(() => p.reconcileBatchPlanFacts(recoveryPlan()), /RESULT_UNKNOWN[\s\S]*版本/, '版本不一致必须拒绝接纳')
    assert.strictEqual(p.agentLocked, true, '版本不一致保护恢复（不得释放）')
    assert.strictEqual(p.agentSyncRequired, true, '核实保护恢复')
    assert.strictEqual(cApplied.length, 1, '已 reload 但未接纳（保护保持）')
  })

  await test('C2 PLANNED 编排分支：未落盘如实标注、不宣称回滚、无 reload、无计划核查、保护保持', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    cReconcileQueue.push(reconcileView('run-c2', 'effect-1', { status: 'EXECUTING', effectStatus: 'CLAIMED', totalBatches: 2, persistedCount: 1,
      checkpointBatchIndex: 0, savedDraftVersion: 9, contentHash: 'hash-1',
      batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'PLANNED')] }))
    const outcome = await p.reconcileBatchPlanFacts(recoveryPlan())
    assert.strictEqual(outcome.outcome, 'PLANNED')
    assert.strictEqual(outcome.accepted, false, '未落盘不接纳')
    assert.ok(/未落盘/.test(outcome.message), '必须如实标注未落盘，实际: ' + outcome.message)
    assert.ok(!/回滚/.test(outcome.message), '绝不宣称回滚，实际: ' + outcome.message)
    assert.ok(!/自动续派/.test('') && /不自动续派/.test(outcome.message), '必须明示不自动续派')
    assert.strictEqual(outcome.sheets[1].status, 'STOPPED_UNSAVED')
    assert.strictEqual(outcome.sheets[1].persistedCount, 1, '已保存事实保留')
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-1', 2]], 'PLANNED 分支不核查计划、不接纳 reload')
    assert.strictEqual(cApplied.length, 0)
    assert.strictEqual(p.agentLocked, true, '保护保持')
    assert.strictEqual(p.agentSyncRequired, true, '核实保护保持')
  })

  await test('C3 UNKNOWN 编排分支：VERIFY_REQUIRED、无 reload、保护保持', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    cReconcileQueue.push(reconcileView('run-c3', 'effect-1', { status: 'PAUSED', effectStatus: 'CLAIMED', totalBatches: 2, persistedCount: 1,
      checkpointBatchIndex: 0, savedDraftVersion: 9, contentHash: 'hash-1',
      batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'UNKNOWN')] }))
    const outcome = await p.reconcileBatchPlanFacts(recoveryPlan())
    assert.strictEqual(outcome.outcome, 'UNKNOWN')
    assert.strictEqual(outcome.accepted, false)
    assert.ok(/UNKNOWN|无法/.test(outcome.message), '必须提示无法核实，实际: ' + outcome.message)
    assert.strictEqual(outcome.sheets[1].status, 'VERIFY_REQUIRED')
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-1', 2]], 'UNKNOWN 分支不得继续核查计划或接纳')
    assert.strictEqual(cApplied.length, 0)
    assert.strictEqual(p.agentLocked, true)
    assert.strictEqual(p.agentSyncRequired, true)
  })

  await test('C4 核实编排 epoch 守卫：切换后旧响应丢弃，不触碰新上下文', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    let release
    cReconcileQueue = [] // 程序化挂起
    agentApi.reconcileEffect = (effectId, tv) => { cCalls.push(['reconcileEffect', effectId, tv]); return new Promise(resolve => { release = () => resolve(fullPlanView()) }) }
    const promise = p.reconcileBatchPlanFacts(recoveryPlan())
    await flush()
    p.currentDocumentId = 999; p.workspaceGeneration++
    p.agentLocked = false; p.agentSyncRequired = false // 新工作区干净
    release()
    await assert.rejects(promise, /工作簿已切换/, '切换后旧核实响应必须丢弃')
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-1', 2]], '切换后不得继续计划核查或接纳')
    assert.strictEqual(cApplied.length, 0)
    assert.strictEqual(p.agentLocked, false, '旧核实不得触碰新上下文锁')
    assert.strictEqual(p.agentSyncRequired, false)
  })

  await test('C5 适配器接线与任务描述映射：adapter 暴露批次执行/核实编排；batch 描述归一化；批次初始备注', async () => {
    const c = load(indexFile).default
    const p = indexPage()
    const adapter = c.computed.agentWorkspaceAdapter.call(p)
    assert.strictEqual(typeof adapter.runBatchPersistTask, 'function', '适配器必须暴露 runBatchPersistTask（面板路由通道）')
    assert.strictEqual(typeof adapter.reconcileBatchPlanFacts, 'function', '适配器必须暴露 reconcileBatchPlanFacts（人工核实编排）')
    const desc = p.persistTaskDescription({ title: '正在执行批量写入计划…', batch: true })
    assert.strictEqual(desc.batch, true); assert.strictEqual(desc.effectId, null)
    const stringDesc = p.persistTaskDescription('正在保存表格…')
    assert.strictEqual(stringDesc.batch, false); assert.strictEqual(stringDesc.effectId, null)
    const effectDesc = p.persistTaskDescription({ title: 'x', effectId: 'e1' })
    assert.strictEqual(effectDesc.batch, false); assert.strictEqual(effectDesc.effectId, 'e1')
    // 批次任务初始备注（无批次计数说明）；既有字符串路径备注不变（c4 正例4 红线）
    let noteDuring = null
    const task = p.runPersistTask('正在保存表格…', async () => { noteDuring = p.persistNote; return { code: 200, data: {} } })
    await flush(); await task
    assert.strictEqual(noteDuring, '处理中（无批次计数）', '既有无 effectId 任务备注零回归')
    // 沙盒丢弃 setTimeout（350ms 尾收口不触发），模拟尾收口完成后复位再启动批次任务
    p.persistBusy = false
    const batchTask = p.runPersistTask({ title: '正在执行批量写入计划…', batch: true }, async () => ({ plan: { status: 'COMPLETED', totalBatches: 1, persistedCount: 1, sheets: [{ sheetIndex: 0, status: 'COMPLETED', persistedCount: 1, totalBatches: 1 }] } }))
    await flush(); await batchTask
    assert.strictEqual(p.persistTitle, '批量写入完成', 'batch 描述成功文案')
  })

  // ================= PART D：登记重试文案（中性措辞） =================
  await test('D1 登记重试提示中性措辞："登记响应未确认…"（如实描述重试/核实两种结局），不再断言"未返回"', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    stub.queues.registerBatchPlan.push(() => Promise.reject(unknownTransport()))
    const planId = 'plan-d1'
    stub.queues.registerBatchPlan.push(registerResponse(planId, [sheetRow(0, { status: 'EXECUTING', runId: planId, effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })]))
    stub.queues.getAgent.push(runView(planId, 7))
    stub.queues.claimBatch.push(claimContract('effect-0', planId, 0))
    ws.expectAccepted(4, 'hash-1')
    stub.queues.submitBatchReceipt.push(progressView(planId, 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 4, contentHash: 'hash-1', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection(planId, [sheetRow(0, { status: 'COMPLETED', runId: planId, effectId: 'effect-0', persistedCount: 1 })]))
    const messages = []
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 1, 1)]), workspace: ws, isCurrent: () => true,
      onEvent: event => { if (event.message) messages.push(event.message) }, api: stub.api })
    await coordinator.run()
    const retry = messages.find(m => String(m).indexOf('登记响应未确认') >= 0)
    assert.ok(retry, '登记重试提示必须为中性措辞"登记响应未确认…"，实际: ' + JSON.stringify(messages))
    assert.ok(/requestId/.test(retry), '必须说明保留原 requestId')
    assert.ok(/创建核实/.test(retry), '必须如实描述核实结局，实际: ' + retry)
    assert.ok(String(retry).indexOf('未返回') < 0, '不得再使用"未返回"措辞（409 也可能是已收到响应），实际: ' + retry)
  })

  // ================= PART E：取消收敛判定关闭护栏回归（D1 复审 5 点，T-取消-01~07） =================
  // 服务端权威投影形状（后端 BatchWriteService.projectPlan / D1 实际响应）：取消收敛（planStatus=CANCELLED）
  // 的响应仍保留已创建 Sheet 的 effectId、已保存批数与 NOT_STARTED 的未开始 Sheet——收敛判定只认
  // planStatus，不得凭 sheets 形状（有无 effectId/未全部保存）推断收敛或未收敛。
  const pendingCancelSheets = () => ([
    { sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', rowCount: 2, columnCount: 2, totalBatches: 2,
      status: 'EXECUTING', persistedCount: 1, runId: 'run-e', effectId: 'effect-e' }
  ])

  await test('E1/T-取消-01 [要点1 失败用例] plan CANCELLED（cancelConverged=true）且 sheets 保留已保存 Sheet（COMPLETED 2/2 + effectId）与 NOT_STARTED Sheet（0/2 + effectId）→ batchCloseGuard=false 放行；sheets 两条保留不清空；batchRecoveryAvailable=false 无核实入口', async () => {
    const { p } = panel()
    const sheets = [
      { sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', rowCount: 2, columnCount: 2, totalBatches: 2,
        status: 'COMPLETED', persistedCount: 2, runId: 'plan-e1', effectId: 'e1' },
      { sheetIndex: 1, sheetId: 'sheet-1', range: 'A1:B2', rowCount: 2, columnCount: 2, totalBatches: 2,
        status: 'NOT_STARTED', persistedCount: 0, effectId: 'e2' }
    ]
    p.batchRunState = { phase: 'cancelled', planId: 'plan-e1', planStatus: 'CANCELLED', workbookId: 10, branchId: 100,
      message: '批次计划已取消并确认收敛（已保存部分批次作为事实保留）', sheets, persistedCount: 2, totalBatches: 4 }
    assert.strictEqual(p.cancelConverged, true, 'planStatus=CANCELLED（服务端计划投影）→ 已确认取消收敛')
    assert.strictEqual(p.batchCloseGuard === false, true,
      '服务端已确认取消收敛 → 关闭放行；不得因 sheets 仍有 effectId/NOT_STARTED（真实 D1 投影形状）而拒关。实际 batchCloseGuard=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRecoveryAvailable === false, true,
      '已确认取消收敛 → 已保存部分作为既成事实保留（不是待核实），不提供核实入口。实际=' + p.batchRecoveryAvailable)
    assert.strictEqual(p.batchRunActive === false, true, 'cancelled 为终态 → 批次运行不再是活跃态（确认区不阻塞）')
    // 已保存事实与未执行 Sheet 展示保留（不清空、不改写）——复审要点 3
    assert.strictEqual(p.batchRunState.sheets === sheets, true, 'sheets 数组引用保持（面板不得清空/替换投影）')
    assert.strictEqual(p.batchRunState.sheets.length, 2, '两条 Sheet 保留')
    assert.deepStrictEqual(p.batchRunState.sheets, sheets, 'Sheet 投影逐字段保留（已保存事实 + NOT_STARTED 展示）')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'e1', '已保存 Sheet 的 effectId 保留')
    assert.strictEqual(p.batchRunState.sheets[0].persistedCount, 2, '已保存批数保留（2/2）')
    assert.strictEqual(p.batchRunState.sheets[1].status, 'NOT_STARTED', '未执行 Sheet 展示保留')
    assert.strictEqual(p.batchRunState.persistedCount, 2, '计划级已保存批数保留')
    assert.strictEqual(p.batchRunState.totalBatches, 4, '计划级总批数保留')
  })

  await test('E2/T-取消-02 [要点2] CANCELLING（phase=cancelling）与 phase=cancelled 但 planStatus 缺失两态：batchCloseGuard=true 继续拦截、batchRecoveryAvailable=true 提供核实入口、sheets 保留；cancelling 非终态确认区不放行（batchRunActive=true）', async () => {
    const { p } = panel()
    // 态一：服务端仍在核实收口（CANCELLING）——"仍待核实"分支
    p.batchRunState = { phase: 'cancelling', planId: 'plan-e2a', planStatus: 'CANCELLING', workbookId: 10, branchId: 100,
      message: '取消请求已提交：已保存批次事实保留，未执行批次不再派发', sheets: pendingCancelSheets(), persistedCount: 1, totalBatches: 2 }
    assert.strictEqual(p.cancelConverged, false, 'CANCELLING → 未收敛')
    assert.strictEqual(p.batchCloseGuard === true, true, 'CANCELLING 未收敛 → 继续拦截关闭。实际=' + p.batchCloseGuard)
    // cancelling 是活动相位（协调器仍在结算在途批次）：核实入口尚未提供（入口仅 stopped 终态 failed/cancelled
    // 提供，见态二），拦截由活跃态门禁（batchRunActive）与关闭护栏承担——活动期拒绝人工核实与关闭双保护。
    assert.strictEqual(p.batchRecoveryAvailable === false, true, 'cancelling 活动期 → 核实入口未提供（run 收尾停止后才提供，见态二）。实际=' + p.batchRecoveryAvailable)
    assert.strictEqual(p.batchRunActive === true, true, 'cancelling 非终态 → 确认区不放行（保护优先）')
    assert.strictEqual(p.batchRunState.sheets.length, 1, 'sheets 保留')
    assert.ok(p.batchRunState.sheets[0].effectId, '待核实事实（effectId）保留展示')
    // 态二：协调器已以 cancelled 收尾但服务端计划投影缺失/非 CANCELLED（planStatus 缺失 = 未确认收敛）
    p.batchRunState = { phase: 'cancelled', planId: 'plan-e2b', workbookId: 10, branchId: 100,
      message: '已请求取消；服务端计划仍为 CANCELLING，等待核实落盘结果', sheets: pendingCancelSheets(), persistedCount: 1, totalBatches: 2 }
    assert.strictEqual(p.cancelConverged, false, 'planStatus 缺失 → 一律视为未收敛（保护优先）')
    assert.strictEqual(p.batchCloseGuard === true, true, 'cancelled 但未确认收敛 → 继续拦截（终态展示保留但护栏不放宽）。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRecoveryAvailable === true, true, '核实入口保持可用。实际=' + p.batchRecoveryAvailable)
    assert.strictEqual(p.batchRunActive === false, true, 'cancelled 为终态 → 确认区门放开，但关闭护栏独立收紧（两道门语义分离）')
    // 非 CANCELLED 的其他 planStatus 值同样不构成收敛
    p.batchRunState = { phase: 'cancelled', planId: 'plan-e2c', planStatus: 'ACTIVE', workbookId: 10, branchId: 100,
      message: '取消请求已提交', sheets: pendingCancelSheets(), persistedCount: 1, totalBatches: 2 }
    assert.strictEqual(p.cancelConverged === false, true, 'planStatus=ACTIVE → 未收敛')
    assert.strictEqual(p.batchCloseGuard === true, true, 'planStatus 非 CANCELLED → 继续拦截。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRecoveryAvailable === true, true, '核实入口保持可用')
  })

  await test('E3/T-取消-03 [要点2] 取消后核实编排返回 UNKNOWN（Sheet 仍 VERIFY_REQUIRED）→ 保护保持、关闭不放行、sheets 保留展示、核实入口可重试', async () => {
    const { p, ws } = panel()
    const outcome = { outcome: 'UNKNOWN', accepted: false,
      message: 'Sheet 0 的批次无法由服务端草稿哈希核实（保持 UNKNOWN），已保持保护；请稍后重试核实或停止任务',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-e', status: 'VERIFY_REQUIRED', persistedCount: 1, totalBatches: 2 }] }
    const received = []
    ws.reconcileBatchPlanFacts = async plan => { received.push(plan); return outcome }
    p.batchRunState = { phase: 'cancelled', planId: 'plan-e3', planStatus: 'CANCELLING', workbookId: 10, branchId: 100,
      message: '已请求取消；服务端计划仍为 CANCELLING，等待核实落盘结果', sheets: pendingCancelSheets(), persistedCount: 1, totalBatches: 2 }
    const emissions = []
    p.$on('batch-close-guard', v => emissions.push(v))
    await p.verifyBatchRecovery()
    assert.strictEqual(received.length, 1, '核实恰一次（人工触发，经产品页编排 workspace.reconcileBatchPlanFacts）')
    assert.strictEqual(received[0].planId, 'plan-e3', '核实必须携带计划身份')
    assert.strictEqual(p.syncRequired, true, 'UNKNOWN（VERIFY_REQUIRED）→ 核实保护保持')
    assert.ok(!ws.calls.lock.includes(false), '不得释放工作区锁')
    assert.ok(/UNKNOWN|无法/.test(p.batchError), '必须如实提示无法核实，实际: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '相位保持既有终态（不得显示完成/放行）')
    assert.strictEqual(p.batchRunState.sheets.length, 1, 'sheets 保留（不清空）')
    assert.strictEqual(p.batchRunState.sheets[0].status, 'VERIFY_REQUIRED', 'sheets 按服务端核实结论保留展示')
    assert.ok(p.batchRunState.sheets[0].effectId, 'effect 身份保留')
    assert.strictEqual(p.batchCloseGuard === true, true, '核实未通过 → 关闭/确认区不放行。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRecoveryAvailable === true, true, '核实入口保持可用（可重试）。实际=' + p.batchRecoveryAvailable)
    assert.deepStrictEqual(emissions, [true], '核实结论必须显式发射守护信号（保持 true，不因相位终态误放行），实际: ' + JSON.stringify(emissions))
  })

  const cancelledRecoveryPlan = () => ({ planId: 'plan-e4', sheets: [
    { sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-e0', status: 'CANCELLED', persistedCount: 2, totalBatches: 2 },
    { sheetIndex: 1, sheetId: 'sheet-1', effectId: 'effect-e1', status: 'CANCELLED', persistedCount: 1, totalBatches: 2 } ] })
  const e4FinalPlan = () => ({ planId: 'plan-e4', workbookId: 10, branchId: 100, status: 'COMPLETED', totalBatches: 4, persistedCount: 4,
    sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
      { sheetIndex: 1, sheetId: 'sheet-1', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] })
  const e4ReconcileQueues = () => {
    cReconcileQueue.push(reconcileView('run-e4-0', 'effect-e0', { status: 'COMPLETED', effectStatus: 'PERSISTED', totalBatches: 2, persistedCount: 2,
      checkpointBatchIndex: 1, savedDraftVersion: 11, contentHash: 'hash-a', batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'PERSISTED')] }))
    cReconcileQueue.push(reconcileView('run-e4-1', 'effect-e1', { status: 'COMPLETED', effectStatus: 'PERSISTED', totalBatches: 2, persistedCount: 2,
      checkpointBatchIndex: 1, savedDraftVersion: 12, contentHash: 'hash-final', batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'PERSISTED')] }))
    cPlanQueue.push(e4FinalPlan())
  }

  await test('E4a/T-取消-04 [要点2] 取消后核实放行必须三锚点齐备：逐 Sheet reconcile 全 PERSISTED → 计划级收敛核查（getBatchPlan 身份+COMPLETED+persisted==total）→ reload + 最后完成 Sheet checkpoint 版本核对通过 → 才接纳释放保护；顺序与版本断言；sheets 合并服务端事实保留', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    e4ReconcileQueues()
    cWorkspaceQueue.push({ workbookId: 10, branchId: 100, branchName: 'main', version: 5, headCommitId: 'h', workbookVersion: 1,
      workingState: null, loadedRevision: 'hash-final', draftVersion: 12, snapshot: { stub: true } })
    const plan = cancelledRecoveryPlan()
    const outcome = await p.reconcileBatchPlanFacts(plan)
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-e0', 2], ['reconcileEffect', 'effect-e1', 2], ['getBatchPlan', 'plan-e4'], ['agentWorkspace']],
      '顺序必须 逐 Sheet reconcile → 计划级收敛核查 → 本地接纳 reload，实际: ' + JSON.stringify(cCalls))
    assert.strictEqual(outcome.outcome, 'PERSISTED', '三锚点齐备 → PERSISTED')
    assert.strictEqual(outcome.accepted === true, true, '齐备才接纳。实际 accepted=' + outcome.accepted)
    assert.strictEqual(outcome.sheets.length, 2, 'sheets 合并服务端事实保留（不清空）')
    assert.strictEqual(outcome.sheets[0].status, 'COMPLETED', 'Sheet 事实按服务端核实更新')
    assert.strictEqual(outcome.sheets[0].effectId, 'effect-e0', 'effect 身份保留')
    assert.strictEqual(outcome.sheets[1].persistedCount, 2, '已保存批数按服务端事实更新')
    assert.strictEqual(p.agentLocked === false, true, '三锚点齐备才释放工作区锁。实际 agentLocked=' + p.agentLocked)
    assert.strictEqual(p.agentSyncRequired === false, true, '核实态释放。实际=' + p.agentSyncRequired)
    assert.strictEqual(cApplied.length, 1, '接纳必须 reload 服务器草稿')
    assert.strictEqual(p.draftVersion, 12, '本地基线版本必须与最后完成 Sheet（sheetIndex 最大）检查点一致')
    assert.strictEqual(p.loadedRevision, 'hash-final')
    assert.strictEqual(plan.sheets[0].status, 'CANCELLED', '输入计划投影不得被改写（合并只进返回投影）')
  })

  await test('E4b/T-取消-04b [要点2] 取消后核实版本核对不一致 → RESULT_UNKNOWN 拒绝接纳、保护重置（lock+syncRequired 重新置位）不放行；已 reload 但不接纳', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    e4ReconcileQueues()
    cWorkspaceQueue.push({ workbookId: 10, branchId: 100, branchName: 'main', version: 5, headCommitId: 'h', workbookVersion: 1,
      workingState: null, loadedRevision: 'other-hash', draftVersion: 999, snapshot: { stub: true } })
    await assert.rejects(() => p.reconcileBatchPlanFacts(cancelledRecoveryPlan()), /RESULT_UNKNOWN[\s\S]*版本/, '版本不一致必须拒绝接纳')
    assert.strictEqual(p.agentLocked === true, true, '保护重置（不得释放）。实际 agentLocked=' + p.agentLocked)
    assert.strictEqual(p.agentSyncRequired === true, true, '核实保护重置。实际=' + p.agentSyncRequired)
    assert.strictEqual(cApplied.length, 1, '已 reload 但未接纳（保护保持）')
    assert.notStrictEqual(cCalls[cCalls.length - 1][0], 'getBatchPlan', '版本不一致后不得继续任何接纳动作')
  })

  await test('E5/T-取消-05 [要点3] 仅协调器相位 cancelled（catch 终态事件无 plan 投影，planStatus 缺失）→ 拦截不得放行；放行只认服务端计划投影事件写入的 planStatus=CANCELLED；投影替换保留 sheets 事实', async () => {
    const { p } = panel()
    // confirmBatchPlan 初始化 planStatus:null；服务端取消投影未到达前协调器即以 cancelled 收尾（真实事件形状：无 plan/progress）
    p.batchRunState = { phase: 'cancelling', planId: 'plan-e5', planStatus: null, workbookId: 10, branchId: 100,
      message: '取消请求已提交', sheets: pendingCancelSheets(), persistedCount: 1, totalBatches: 2 }
    const ticket = p.stateTicket()
    p.applyBatchEvent(ticket, { phase: 'cancelled', message: '用户已请求取消批次计划：已保存批次事实保留，未执行批次不再派发；请在核实计划状态后继续或收口' })
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '协调器相位已到 cancelled（applyBatchEvent 真实路径）')
    assert.strictEqual(p.batchRunState.planStatus == null, true, '无服务端投影 → planStatus 仍缺失，实际: ' + p.batchRunState.planStatus)
    assert.strictEqual(p.cancelConverged === false, true, 'planStatus 缺失 → 未收敛。实际=' + p.cancelConverged)
    assert.strictEqual(p.batchCloseGuard === true, true, '仅协调器相位 cancelled → 不得放行（不得仅凭协调器相位收敛）。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRecoveryAvailable === true, true, '有待核实事实 → 核实入口保持。实际=' + p.batchRecoveryAvailable)
    assert.strictEqual(p.batchRunState.sheets.length, 1, 'sheets 保留')
    assert.ok(p.batchRunState.sheets[0].effectId, '已保存事实（effectId）保留展示')
    // 服务端权威计划投影到达（applyBatchEvent 写入 planStatus）→ 才收敛放行
    p.applyBatchEvent(ticket, { phase: 'cancelled', message: '批次计划已取消并确认收敛（已保存部分批次作为事实保留）',
      plan: { planId: 'plan-e5', status: 'CANCELLED', totalBatches: 2, persistedCount: 1,
        sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-e', status: 'CANCELLED', persistedCount: 1, totalBatches: 2 }] } })
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED', 'planStatus 必须来自服务端计划投影事件')
    assert.strictEqual(p.cancelConverged === true, true, '服务端确认收敛。实际=' + p.cancelConverged)
    assert.strictEqual(p.batchCloseGuard === false, true, '服务端确认收敛后才放行。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRunState.sheets.length, 1, '投影替换后 sheets 仍保留（服务端事实）')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'effect-e', 'effect 身份保留')
    assert.strictEqual(p.batchRunState.sheets[0].persistedCount, 1, '已保存批数保留')
    assert.strictEqual(p.batchRecoveryAvailable === false, true, '已确认收敛 → 无核实入口。实际=' + p.batchRecoveryAvailable)
  })

  await test('E6/T-取消-06 [要点4] 普通 Agent 关闭回归：无批次信号（batchRunState=null、batchRunning=false）→ batchCloseGuard=false 护栏不覆盖普通路径（受控写入 close-guard 行为不回归）；批次信号出现才收紧（准备期/registered/executing），干净完成终态解除', async () => {
    const { p } = panel()
    assert.strictEqual(p.batchRunState, null, '普通 Agent 路径无批次计划')
    assert.strictEqual(p.batchRunning, false)
    assert.strictEqual(p.batchCloseGuard === false, true, '无任何批次信号 → 护栏不覆盖普通 Agent 路径，关闭照常放行。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRecoveryAvailable === false, true, '无批次计划 → 无核实入口')
    assert.strictEqual(p.cancelConverged === false, true, '无批次计划 → 取消收敛判定为 false（不影响放行）')
    // 批次信号出现才收紧——准备期（batchRunning，batchRunState 仍为空）
    p.batchRunning = true
    assert.strictEqual(p.batchCloseGuard === true, true, '准备期（batchRunning=true）→ 拦截。实际=' + p.batchCloseGuard)
    p.batchRunning = false
    // 登记期（registered）
    p.batchRunState = { phase: 'registered', planId: 'plan-e6', planStatus: 'ACTIVE', workbookId: 10, branchId: 100,
      message: '计划已登记', sheets: pendingCancelSheets(), persistedCount: 0, totalBatches: 2 }
    assert.strictEqual(p.batchCloseGuard === true, true, '登记期（registered）→ 拦截。实际=' + p.batchCloseGuard)
    // 执行期（executing）
    p.batchRunState = { phase: 'executing', planId: 'plan-e6', planStatus: 'ACTIVE', workbookId: 10, branchId: 100,
      message: '执行中', sheets: pendingCancelSheets(), persistedCount: 1, totalBatches: 2 }
    assert.strictEqual(p.batchCloseGuard === true, true, '执行期（executing）→ 拦截。实际=' + p.batchCloseGuard)
    // 干净完成终态 → 解除（连续计划前提，普通流转不受影响）
    p.batchRunState = { phase: 'completed', planId: 'plan-e6', planStatus: 'COMPLETED', workbookId: 10, branchId: 100,
      message: '全部 Sheet 已保存并核实：2/2 批',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-e', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }], persistedCount: 2, totalBatches: 2 }
    assert.strictEqual(p.batchCloseGuard === false, true, '完成终态 → 放行。实际=' + p.batchCloseGuard)
    // 回到无批次：普通路径保持放行
    p.batchRunState = null
    assert.strictEqual(p.batchCloseGuard === false, true, '批次信号消失 → 护栏解除（普通路径恢复）。实际=' + p.batchCloseGuard)
  })

  await test('E7/T-取消-07 [要点4] 连续计划正常：计划1 COMPLETED（护栏放行）→ 计划2 提案→确认区可见→确认执行→COMPLETED（再次放行）；requestId 不同、版本三元组接续计划1 checkpoint、守护信号显式发射序列逐计划 [false,true,true,false]', async () => {
    const { p, ws } = panel()
    const stub = apiStub()
    agentApi = {}
    for (const key of Object.keys(stub.api)) agentApi[key] = (...args) => stub.api[key](...args)
    const emissions = []
    p.$on('batch-close-guard', v => emissions.push(v))
    // 连续计划接续（P2-05 同语义）：prepare 必须返回当前接纳基线（默认桩固定 {3,hash-base} 只够单计划场景）。
    // 基线由测试按真实时序推进：计划1 prepare 读初始基线；计划1 两批接纳后 accepted=最终 checkpoint（5/hash-2），
    // 计划2 prepare 必须读到它（D1 版本接续规则）。
    let baseline = { draftVersion: 3, branchVersion: 12, loadedRevision: 'hash-base' }
    ws.prepare = async authorization => { ws.calls.prepare.push(authorization); return { branchId: REQ_BASE.branchId,
      draftVersion: baseline.draftVersion, branchVersion: baseline.branchVersion, loadedRevision: baseline.loadedRevision,
      revision: 'rev-' + baseline.draftVersion, snapshot: {}, activeSheetId: 'sheet-0', writeScopes: authorization.writeScopes } }
    // ---- 计划 1：登记 → 执行 → COMPLETED ----
    happySingleSheetQueues(stub, 'plan-e7-a', ws)
    p.proposeBatchPlan([sheetEntry(0, 2, 2)], 'confirmed')
    const r1 = p.batchProposal.requestId
    stub.queues.registerBatchPlan[0].creation.requestId = r1
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '', '计划1 不得报错: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'completed', '计划1 必须到达完成终态')
    assert.strictEqual(p.batchRunState.planStatus, 'COMPLETED', 'planStatus 来自服务端最终计划投影')
    assert.strictEqual(p.batchRunning, false, '计划1 成功后不处于运行态')
    assert.strictEqual(p.batchCloseGuard === false, true, '计划1 干净完成 → 护栏放行。实际=' + p.batchCloseGuard)
    assert.strictEqual(p.batchRunActive === false, true, '完成终态不阻塞确认区')
    assert.strictEqual(ws.calls.lock.includes(false), true, '计划1 成功后释放工作区锁')
    // 计划1 最终 checkpoint（两批接纳：4/hash-1 → 5/hash-2）成为计划2 的 prepare 基线（D1 版本接续）
    baseline = { draftVersion: 5, branchVersion: 12, loadedRevision: 'hash-2' }
    // ---- 计划 2 提案：终态旧 batchRunState 保留展示，但不阻塞确认区 ----
    p.proposeBatchPlan([sheetEntry(1, 2, 2)], 'confirmed')
    const r2 = p.batchProposal.requestId
    assert.ok(r2 && r2 !== r1, '第二份提案必须生成且 requestId 必须不同')
    assert.strictEqual(p.batchProposalOpen === true, true, '计划2 确认区可见（终态旧 batchRunState 不阻塞）')
    assert.strictEqual(p.batchCloseGuard === false, true, '提案期护栏保持放行。实际=' + p.batchCloseGuard)
    // ---- 计划 2 确认执行 → COMPLETED ----
    const respB = registerResponse('plan-e7-b', [sheetRow(1, { status: 'EXECUTING', runId: 'plan-e7-b', effectId: 'effect-0', persistedCount: 0, totalBatches: 1 })])
    respB.creation.requestId = r2
    stub.queues.registerBatchPlan.push(respB)
    stub.queues.getAgent.push(runView('plan-e7-b', 7))
    stub.queues.claimBatch.push(claimContract('effect-0', 'plan-e7-b', 0))
    ws.expectAccepted(6, 'hash-3') // 计划2 接纳基线接续计划1 checkpoint（5/hash-2 之后）
    stub.queues.submitBatchReceipt.push(progressView('plan-e7-b', 'effect-0', { totalBatches: 1, persistedCount: 1, nextBatchIndex: 1, status: 'COMPLETED', effectStatus: 'PERSISTED', savedDraftVersion: 6, contentHash: 'hash-3', checkpointBatchIndex: 0 }))
    stub.queues.getBatchPlan.push(planProjection('plan-e7-b', [sheetRow(1, { status: 'COMPLETED', runId: 'plan-e7-b', effectId: 'effect-0', persistedCount: 1, totalBatches: 1 })]))
    await p.confirmBatchPlan()
    assert.strictEqual(p.batchError, '', '计划2 不得报错: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'completed', '计划2 必须到达完成终态')
    assert.strictEqual(p.batchRunState.sheets.length, 1, '计划2 展示状态来自其自身计划（sheets 保留不清空）')
    assert.strictEqual(p.batchRunState.sheets[0].sheetId, 'sheet-1', '计划2 Sheet 投影正确')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'effect-0', '计划2 effect 身份保留')
    assert.strictEqual(p.batchCloseGuard === false, true, '计划2 完成后护栏再次放行。实际=' + p.batchCloseGuard)
    // 登记事实：两份计划各登记一次、requestId 各自冻结、计划2 版本三元组接续计划1 checkpoint
    const registers = stub.calls.filter(c => c.method === 'registerBatchPlan')
    assert.strictEqual(registers.length, 2, '两份计划各登记一次，实际 ' + registers.length)
    assert.strictEqual(registers[0].args[0].requestId, r1, '计划1 登记必须使用其冻结 requestId')
    assert.strictEqual(registers[1].args[0].requestId, r2, '计划2 登记必须使用其冻结 requestId')
    assert.strictEqual(registers[1].args[0].expectedDraftVersion, 5, '计划2 expectedDraftVersion 必须接续计划1 保存后 checkpoint.savedDraftVersion=5，实际: ' + registers[1].args[0].expectedDraftVersion)
    assert.strictEqual(registers[1].args[0].loadedRevision, 'hash-2', '计划2 loadedRevision 必须接续计划1 checkpoint.contentHash，实际: ' + registers[1].args[0].loadedRevision)
    assert.strictEqual(registers[1].args[0].expectedBranchVersion, 12, '计划2 expectedBranchVersion 必须来自当前分支基线')
    // 守护信号显式发射序列（confirmBatchPlan 显式发射点）：逐计划 [beginStateChange 复位 false, 准备期 true, 登记 true, 完成 false]
    assert.deepStrictEqual(emissions, [false, true, true, false, false, true, true, false],
      '两份计划的守护信号发射序列必须完整且终态放行，实际: ' + JSON.stringify(emissions))
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D3_BATCH_PROGRESS_RECOVERY_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
