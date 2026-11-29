'use strict'
// C5-D3 复审四轮 P1（failed 相位取消采纳路由缺陷）回归（失败先行；复审反例即测试用例 A）。
// 缺陷史实（复审 P1 原文，已复现）：批次计划取消竞态后，协调器收到 UNKNOWN 响应以 failed 相位收尾，
// 而服务端计划已 CANCELLED。用户点「核实批次落盘结果（人工触发）」：
//   1) 现码 verifyBatchRecovery 只在 phase==='cancelled' && cancelConverged && syncRequired 时路由到取消
//      采纳编排（adoptCancelledBatchPlan）；
//   2) phase==='failed' 走 reconcileBatchPlanFacts（事实核实），返回 accepted=false（未落盘批次存在）；
//   3) 核实后的服务端权威终态复核（getBatchPlan 刷新 planStatus）只在 phase==='cancelled' 分支执行——
//      failed 相位永远拿不到 planStatus='CANCELLED'，cancelConverged 不成立；
//   4) 结果：采纳编排调用次数为 0，syncRequired=true，关闭护栏（batchCloseGuard failed 分支）永远
//      保持——工作区被永久锁死。
// 复审裁决：应以核实后的服务端终态选择恢复路径，并保留本地版本核对后才释放保护。
// 整改（AgentTaskPanel.vue verifyBatchRecovery，采纳编排本体 index.vue 不改一行）：
//   a) accepted=false 后的服务端权威终态复核不再限于 cancelled 相位——failed 相位同样执行；
//   b) 复核确认服务端 status=CANCELLED 且本地尚未接纳（!batchCancelAdopted）时，路由到取消采纳编排
//      （与 cancelled 既有分支完全相同的内部路径 this.adoptCancelledBatchPlan()，batchRecoveryBusy 随
//      核实流程持有；编排内 batchAdoptBusy/batchCancelAdopted 幂等闸防重入）；
//   c) 确认 CANCELLED 时同步将本地相位归一为 cancelled（failed 来自 UNKNOWN 收尾、非服务端事实）——
//      cancelAdoptionPending 自动 watcher（幂等锚 batchCancelAdopted 保留）与 batchCloseGuard 即随
//      cancelled 既有语义同轨生效：护栏在接纳成功前保持、接纳成功后放行；服务端非 CANCELLED
//     （PAUSED/EXECUTING/CANCELLING 等）时相位保持既有终态、结论如实展示、保护保持、核实入口保留。
// 覆盖（stub workspace / 无协调器 / 无 jsdom / 无浏览器 / 无后端 / 无网络；面板为真实组件选项含 watch）：
//   A  复审反例：phase='failed'、planStatus 未写、服务端 getBatchPlan 返回 CANCELLED、Sheet 有未落盘
//      批次 → 点核实（verifyBatchRecovery）→ 采纳编排恰好调用 1 次（RED 史实=0）、syncRequired=false、
//      batchCloseGuard=false（护栏放行）、UI 状态「已取消（本地已同步）」。
//   B  负例：phase='failed'、服务端返回 PAUSED → 核实后采纳编排调用 0 次、syncRequired=true、护栏保持、
//      核实入口保留、事实结论如实展示（相位保持 failed、planStatus 如实刷新为 PAUSED）。
//   C  幂等：采纳成功后再次核实 → 采纳编排不重复调用（batchCancelAdopted 幂等锚）；直接重复触发采纳
//      与重复 CANCELLED 投影（applyBatchEvent）同样不重复编排。
//   D  既有 cancelled 路径回归（确认未被破坏）：D1 早路由（已收敛直接采纳，不经事实核实/终态复核）；
//      D2 终态复核路径（CANCELLING → 复核确认 CANCELLED → 路由采纳恰 1 次，watcher 并发被幂等闸短路）。
// C5-D4 追加（取消竞态第二形态，wb10 实测证据 20261128-d4-isolation/114-b12-second-variant.md）：
//   E  面板层（本形态时序）：run 终态（cancelled）先收尾 → 迟到的 emit cancelling（携带 CANCELLED 投影）
//      → 相位保持 cancelled 不降级、投影事实照常并入 → 采纳 watcher 触发恰 1 次、护栏放行
//      （RED 史实：phase 被覆盖回 cancelling → watcher/核实入口同时失效、batchCloseGuard 锁死）。
//   F  协调器层（batch-write-executor.performCancel）：run 已 stopped 后取消 POST 才返回 → 不产生非终态
//      emit（CANCELLED 投影按既有终态相位补发，协调器 state.phase 不被污染）；run 未停止时 POST 返回
//      → 现行为不变（cancelling + 投影）。
//   G  新计划复位不受影响：终态（已采纳）后游离非终态事件不降级；确认新计划 → beginStateChange 复位
//      幂等锚 batchCancelAdopted 与 batchRunState → 新计划事件正常覆盖（防终态护栏把复位路径挡死）。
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

// ---------- 装载器（与 c5-d3-review3-cancel-adoption 同源） ----------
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
      if (name.includes('controlled-write-executor')) return { createOrResolveControlledRun: async () => {} }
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

const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const panelSource = fs.readFileSync(panelFile, 'utf8')
const panelTemplate = panelSource.slice(panelSource.indexOf('<template>') + '<template>'.length, panelSource.lastIndexOf('</template>'))
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }

// ---------- 夹具：取消竞态 failed 收尾形状（取消竞态后协调器 UNKNOWN 收尾；Sheet 0 已保存 1/2 批 = 有未落盘批次） ----------
const PLAN_ID = 'plan-fx'
function failedSheets() {
  return [{ sheetIndex: 0, sheetId: 'sheet-0', runId: PLAN_ID, effectId: 'effect-0', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }]
}
// 事实核实结论：未落盘批次存在（accepted=false，如实标注不续派）
function reconcileOutcome() {
  return { outcome: 'PLANNED', accepted: false,
    message: '已核实：Sheet 0 存在未落盘批次（服务器无该批保存事实）；已保存部分保留，未落盘部分不自动续派，保护保持',
    sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', runId: PLAN_ID, effectId: 'effect-0', status: 'STOPPED_UNSAVED', persistedCount: 1, totalBatches: 2 }] }
}
// 采纳编排结论（stub workspace 采纳成功：草稿同步 + 检查点版本核对通过 + 保护释放）
function adoptOutcome() {
  return { outcome: 'ADOPTED', accepted: true,
    message: '已按服务端 CANCELLED 终态接纳：草稿已同步，检查点版本核对通过，保护释放',
    sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', runId: PLAN_ID, effectId: 'effect-0', status: 'CANCELLED', persistedCount: 1, totalBatches: 2 }] }
}
// 服务端权威终态（getBatchPlan 响应；D1 投影形状：CANCELLED 仍保留 effectId 与部分保存计数）
function finalPlan(status) {
  return { planId: PLAN_ID, workbookId: 10, branchId: 100, status,
    totalBatches: 2, persistedCount: 1,
    sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', runId: PLAN_ID, effectId: 'effect-0', status: status === 'CANCELLED' ? 'CANCELLED' : 'EXECUTING', persistedCount: 1, totalBatches: 2 }] }
}

// ---------- workspace 桩：lock/reconcileBatchPlanFacts/adoptCancelledBatchPlan 全部计数 ----------
function stubWorkspace() {
  const calls = { lock: [], reconcile: [], adopt: [] }
  return { calls,
    lock: v => { calls.lock.push(v) },
    reconcileBatchPlanFacts: async plan => { calls.reconcile.push(plan); return reconcileOutcome() },
    adoptCancelledBatchPlan: async plan => { calls.adopt.push(plan); return adoptOutcome() } }
}

// ---------- 面板（真实组件选项，含 watch——自动触发链路必须真实） ----------
function fullPanel(ws) {
  const component = load(panelFile).default
  const p = new Vue({
    data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
    methods: component.methods, computed: component.computed, watch: component.watch, beforeDestroy: component.beforeDestroy
  })
  Object.assign(p, { enabled: true, useAgent: false, run: null, syncRequired: false })
  p.workspace = ws
  return p
}
// failed 相位夹具：planStatus 未写（复审反例形状）
function failedPhasePanel(ws) {
  const p = fullPanel(ws)
  p.batchRunState = { phase: 'failed', planId: PLAN_ID,
    message: '保存回执与重传均未返回（UNKNOWN 响应），协调器以 failed 收尾，保持保护并核实',
    sheets: failedSheets(), persistedCount: 1, totalBatches: 2 }
  p.syncRequired = true
  return p
}

// ---------- E/F/G 夹具（C5-D4 取消竞态第二形态） ----------
// 终态相位集合（与面板 BATCH_TERMINAL_PHASES / 协调器 run() 三种收尾一一对应）
const TERMINAL_PHASES = ['completed', 'cancelled', 'failed']
const executorFile = path.join(dir, 'batch-write-executor.js')
// 协调器层最小桩（与 c5-d2-batch-plan-coordinator 同口径；仅覆盖 F 用例链路：
// 登记 → sheet-start → getAgent（可控挂起）→ claim → assertDispatchable 取消门，不执行批次）
const F_REQ = { transportVersion: 2, requestId: 'req-fx', workbookId: 10, branchId: 100,
  expectedDraftVersion: 3, expectedBranchVersion: 12, loadedRevision: 'hash-base', overwrite: 'confirmed' }
function fSheetEntry() {
  return { sheetId: 'sheet-0', startRow: 0, startColumn: 0, values: [['a', 'b'], ['c', 'd']] }
}
function fSheetRow(over) {
  return Object.assign({ sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', rowCount: 2, columnCount: 2,
    totalBatches: 1, status: 'NOT_STARTED', persistedCount: 0 }, over || {})
}
function fRegisterResponse(planId, requestId) {
  return { progress: { runId: planId, effectId: 'effect-0', workbookId: F_REQ.workbookId, branchId: F_REQ.branchId,
      status: 'EXECUTING', totalBatches: 1, persistedCount: 0 },
    creation: { runId: planId, effectId: 'effect-0', requestId: requestId || F_REQ.requestId, kind: 'BATCH_WRITE',
      workbookId: F_REQ.workbookId, branchId: F_REQ.branchId },
    plan: { planId, workbookId: F_REQ.workbookId, branchId: F_REQ.branchId, overwrite: 'confirmed', status: 'ACTIVE',
      totalBatches: 1, persistedCount: 0, sheets: [fSheetRow({ status: 'EXECUTING', runId: planId, effectId: 'effect-0' })] } }
}
// 取消 POST 响应携带的服务端权威投影（D1 实际形状：CANCELLED 仍保留 effectId 与计数）
function fCancelledProjection(planId) {
  return { planId, workbookId: F_REQ.workbookId, branchId: F_REQ.branchId, overwrite: 'confirmed', status: 'CANCELLED',
    totalBatches: 1, persistedCount: 0, sheets: [fSheetRow({ status: 'CANCELLED', runId: planId, effectId: 'effect-0' })] }
}
function fRunView(planId) {
  return { runId: planId, kind: 'BATCH_WRITE', requestId: 'child', workbookId: F_REQ.workbookId, branchId: F_REQ.branchId,
    status: 'EXECUTING', version: 1, fencingToken: 7 }
}
function fClaimContract(planId) {
  return { batchContractVersion: 1, batchId: 'batch-0', batchIndex: 0, effectId: 'effect-0', runId: planId,
    chunkRef: 'chunk-0', chunkRows: 2, rowStart: 0, verificationSpecId: 'vs-0', paramsHash: 'ph-0',
    status: 'DISPATCHED', fencingToken: 7, argsHash: 'ph-0',
    manifest: { transportVersion: 2, overwrite: 'confirmed', writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }],
      actions: [{ schemaVersion: '2.0', type: 'setValues', target: { sheetId: 'sheet-0', range: 'A1:B2' }, values: [['a', 'b'], ['c', 'd']] }],
      cells: [{ sheetId: 'sheet-0', row: 0, column: 0, value: 'a', before: {} }, { sheetId: 'sheet-0', row: 0, column: 1, value: 'b', before: {} }] },
    claimToken: 'token-0' }
}
function fApiStub() {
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
  const api = {}
  for (const name of Object.keys(queues)) api[name] = make(name)
  return { api, calls, queues }
}
// F 用例队列：登记成功（Sheet 0 EXECUTING 0/1）→ getAgent → claim（run 将停在 getAgent/取消门）
function fCoordinatorQueues(stub, planId) {
  stub.queues.registerBatchPlan.push(fRegisterResponse(planId))
  stub.queues.claimBatch.push(fClaimContract(planId))
  return stub
}
function fWorkspace() {
  return { lock() {}, applyControlled: async () => ({ ok: true, cells: [] }) }
}
// G 用例工作区桩：在既有 stubWorkspace（reconcile/adopt/lock 计数）之上补齐 confirmBatchPlan 所需
// captureAuthorization/prepare，以及协调器创建校验所需的 applyControlled（G 链路在首次任务核实处停止，不执行批次）。
function batchConfirmWorkspace(base) {
  const ws = base || stubWorkspace()
  ws.captureAuthorization = () => ({ identity: { workbookId: 10, branchId: 100 } })
  ws.prepare = async authorization => ({ branchId: 100, draftVersion: 3, branchVersion: 12, loadedRevision: 'hash-base',
    revision: 'rev', snapshot: {}, activeSheetId: 'sheet-0', writeScopes: authorization.writeScopes })
  ws.applyControlled = async () => ({ ok: true, cells: [] })
  return ws
}

;(async () => {
  // ================= A：复审反例（RED 基线 = 复审 P1 缺陷事实） =================
  await test('A [复审反例] phase=failed + planStatus 未写 + 服务端 getBatchPlan=CANCELLED + Sheet 有未落盘批次 → 点核实 → 采纳编排恰 1 次（RED 史实=0）、syncRequired=false、护栏放行、UI「已取消（本地已同步）」', async () => {
    const ws = stubWorkspace()
    const p = failedPhasePanel(ws)
    let planQueries = 0
    agentApi.getBatchPlan = async () => { planQueries++; return finalPlan('CANCELLED') }
    // ---- 核实前基线：护栏保持、入口可用、自动待办不成立（以核实后的服务端终态为准） ----
    assert.strictEqual(p.batchRecoveryAvailable, true, 'failed + 未落盘批次 → 核实入口可用')
    assert.strictEqual(p.batchCloseGuard, true, '核实前关闭护栏保持（保护优先）')
    assert.strictEqual(p.cancelAdoptionPending, false, 'failed 相位未经核实 → 自动采纳待办不成立')
    const emissions = []
    p.$on('batch-close-guard', v => emissions.push(v))
    // ---- 点核实（人工触发） ----
    await p.verifyBatchRecovery()
    await flush()
    // ---- 复审 P1 反例核心断言（RED 史实：采纳编排调用 0 次、护栏永久保持） ----
    assert.strictEqual(ws.calls.reconcile.length, 1, '事实核实恰一次（accepted=false 先行）')
    assert.strictEqual(planQueries, 1, '服务端权威终态复核恰一次（getBatchPlan，不再限于 cancelled 相位）')
    assert.strictEqual(ws.calls.adopt.length, 1, '采纳编排必须恰好调用 1 次（RED 史实=0，实际=' + ws.calls.adopt.length + '）')
    assert.strictEqual(ws.calls.adopt[0].planId, PLAN_ID, '采纳编排携带计划身份')
    assert.strictEqual(p.syncRequired, false, '接纳成功后核实保护释放')
    assert.strictEqual(p.batchCloseGuard, false, '接纳成功后关闭护栏放行（RED 史实：failed 分支永久保持）')
    assert.strictEqual(p.batchRecoveryAvailable, false, '接纳成功后核实入口收起')
    assert.strictEqual(p.batchError, '', '接纳成功不得报错，实际: ' + p.batchError)
    assert.ok(ws.calls.lock.length > 0 && ws.calls.lock[ws.calls.lock.length - 1] === false, '工作区锁必须真实释放（lock false），实际: ' + JSON.stringify(ws.calls.lock))
    // ---- 以核实后的服务端终态选择恢复路径：相位归一 + planStatus 写入 ----
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED', '服务端权威终态写入 planStatus（cancelConverged 生效）')
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '本地相位归一为 cancelled（failed 来自 UNKNOWN 收尾、非服务端事实）')
    assert.strictEqual(p.cancelConverged, true)
    assert.strictEqual(p.cancelLocallyAdopted, true, '本地已接纳（取消 + 同步完成）')
    // ---- UI 状态「已取消（本地已同步）」（来源级断言，同 c5-d3-review3 C-01b 模式） ----
    assert.ok(panelTemplate.indexOf('已取消（本地已同步）') >= 0, '模板必须提供「已取消（本地已同步）」文案')
    assert.ok(panelTemplate.indexOf("cancelLocallyAdopted ? '已取消（本地已同步）'") >= 0, '文案必须绑定本地接纳状态（cancelLocallyAdopted）')
    // ---- sheets 保留（接纳结论回填，不清空） ----
    assert.strictEqual(p.batchRunState.sheets.length, 1, 'sheets 保留（不清空）')
    assert.strictEqual(p.batchRunState.sheets[0].status, 'CANCELLED', 'Sheet 取消事实保留展示')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'effect-0', 'effect 身份保留')
    // ---- 护栏语义：接纳成功前保持（true），接纳成功后放行（最终 false） ----
    assert.ok(emissions.includes(true), '接纳完成前护栏必须发射 true（保护保持），实际: ' + JSON.stringify(emissions))
    assert.strictEqual(emissions[emissions.length - 1], false, '接纳成功后护栏最终发射 false（放行），实际: ' + JSON.stringify(emissions))
    // ---- 自动采纳 watcher 幂等：人工路由与 watcher 并发下编排恰一次（batchAdoptBusy/batchCancelAdopted 幂等闸） ----
    await flush()
    assert.strictEqual(ws.calls.adopt.length, 1, 'watcher 与人工路由并发下编排仍恰一次（幂等锚防重入）')
  })

  // ================= B：负例——服务端非 CANCELLED（PAUSED）保持现行为 =================
  await test('B [负例] phase=failed + 服务端 getBatchPlan=PAUSED → 采纳编排 0 次、syncRequired=true、护栏保持、核实入口保留、结论如实展示', async () => {
    const ws = stubWorkspace()
    const p = failedPhasePanel(ws)
    agentApi.getBatchPlan = async () => finalPlan('PAUSED')
    await p.verifyBatchRecovery()
    await flush()
    assert.strictEqual(ws.calls.reconcile.length, 1, '事实核实先行')
    assert.strictEqual(ws.calls.adopt.length, 0, '服务端非 CANCELLED 绝不路由采纳编排，实际=' + ws.calls.adopt.length)
    assert.strictEqual(p.syncRequired, true, '未接纳 → 核实保护保持')
    assert.strictEqual(p.batchCloseGuard, true, '未接纳 → 关闭护栏保持')
    assert.strictEqual(p.batchRecoveryAvailable, true, '核实入口保留（可重试）')
    assert.ok(/未落盘/.test(p.batchError), '事实核实结论如实展示，实际: ' + p.batchError)
    assert.strictEqual(p.batchRunState.phase, 'failed', '相位保持既有终态（如实「已停止（保持保护）」）')
    assert.strictEqual(p.batchRunState.planStatus, 'PAUSED', '服务端权威终态如实刷新 planStatus（非 CANCELLED 不构成收敛）')
    assert.strictEqual(p.cancelConverged, false, 'PAUSED → 未收敛')
    assert.strictEqual(p.cancelAdoptionPending, false, '自动采纳待办不成立')
    assert.deepStrictEqual(ws.calls.lock.filter(v => v === false), [], '绝不释放工作区锁')
    assert.strictEqual(p.batchRunState.sheets[0].status, 'STOPPED_UNSAVED', '事实区按核实结论更新')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'effect-0', 'effect 身份保留')
  })

  // ================= C：幂等——采纳成功后再次核实 → 编排不重复调用 =================
  await test('C [幂等] 采纳成功后再次核实 → 采纳编排不重复调用（batchCancelAdopted 幂等锚）；直接重复触发采纳与重复 CANCELLED 投影同样不重复编排', async () => {
    const ws = stubWorkspace()
    const p = failedPhasePanel(ws)
    agentApi.getBatchPlan = async () => finalPlan('CANCELLED')
    await p.verifyBatchRecovery()
    await flush()
    assert.strictEqual(ws.calls.adopt.length, 1, '前置事实：采纳编排已成功执行一次')
    assert.strictEqual(p.batchCancelAdopted, true, '前置事实：已标记接纳')
    const adoptedCount = ws.calls.adopt.length
    // 再次核实（接纳后入口已收起，防御性直呼必须幂等）
    await p.verifyBatchRecovery()
    await flush()
    assert.strictEqual(ws.calls.adopt.length, adoptedCount, '已接纳后再次核实不得重复编排，实际=' + ws.calls.adopt.length)
    // 直接重复触发采纳入口 → 幂等短路
    await p.adoptCancelledBatchPlan()
    await flush()
    assert.strictEqual(ws.calls.adopt.length, adoptedCount, '已接纳后重复触发必须短路')
    // 重复 CANCELLED 投影到达（applyBatchEvent 真实路径）
    p.applyBatchEvent(p.stateTicket(), { phase: 'cancelled', message: '重复投影',
      plan: { planId: PLAN_ID, status: 'CANCELLED', totalBatches: 2, persistedCount: 1, sheets: failedSheets() } })
    await flush(); await flush()
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED')
    assert.strictEqual(ws.calls.adopt.length, adoptedCount, '重复投影不得重复编排（reconcile/reload 由幂等闸短路）')
    assert.strictEqual(p.batchCancelAdopted, true, '已接纳态不被破坏')
    assert.strictEqual(p.cancelAdoptionPending, false, '已接纳 → 取消采纳待办不成立')
    assert.strictEqual(p.batchCloseGuard, false, '已接纳态护栏保持放行')
  })

  // ================= D：既有 cancelled 路径回归（确认未被破坏） =================
  await test('D1 [既有路径回归] phase=cancelled + 已收敛（planStatus=CANCELLED）+ 本地未接纳 → 点核实直接路由采纳编排（不经事实核实/终态复核），接纳释放', async () => {
    const ws = stubWorkspace()
    const p = fullPanel(ws)
    p.batchRunState = { phase: 'cancelled', planId: 'plan-ca', planStatus: 'CANCELLED',
      message: '已请求取消；服务端已确认收敛', sheets: failedSheets(), persistedCount: 1, totalBatches: 2 }
    p.syncRequired = true
    let planQueries = 0
    agentApi.getBatchPlan = async () => { planQueries++; return finalPlan('CANCELLED') }
    await p.verifyBatchRecovery()
    await flush()
    assert.strictEqual(ws.calls.adopt.length, 1, '既有早路由分支：直接采纳编排恰一次')
    assert.strictEqual(ws.calls.reconcile.length, 0, '既有早路由分支不重复事实核实')
    assert.strictEqual(planQueries, 0, '既有早路由分支不做终态复核（收敛已知）')
    assert.strictEqual(p.syncRequired, false, '接纳成功后保护释放')
    assert.strictEqual(p.batchCloseGuard, false, '接纳成功后护栏放行')
    assert.strictEqual(p.cancelLocallyAdopted, true)
    assert.strictEqual(p.batchError, '', '接纳成功不得报错，实际: ' + p.batchError)
  })

  await test('D2 [既有路径回归] phase=cancelled + planStatus=CANCELLING（未收敛）→ 核实（accepted=false）→ 终态复核确认 CANCELLED → 路由采纳编排恰 1 次（watcher 并发被幂等闸短路），既有语义不回归', async () => {
    const ws = stubWorkspace()
    const p = fullPanel(ws)
    p.batchRunState = { phase: 'cancelled', planId: 'plan-cb', planStatus: 'CANCELLING',
      message: '已请求取消；服务端计划仍为 CANCELLING，等待核实落盘结果', sheets: failedSheets(), persistedCount: 1, totalBatches: 2 }
    p.syncRequired = true
    agentApi.getBatchPlan = async () => ({ planId: 'plan-cb', workbookId: 10, branchId: 100, status: 'CANCELLED',
      totalBatches: 2, persistedCount: 1, sheets: failedSheets() })
    await p.verifyBatchRecovery()
    await flush()
    assert.strictEqual(ws.calls.reconcile.length, 1, '事实核实先行（accepted=false）')
    assert.strictEqual(ws.calls.adopt.length, 1, '复核确认 CANCELLED → 路由采纳编排恰一次（watcher 并发不重复）')
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED', '终态复核写入 planStatus')
    assert.strictEqual(p.batchRunState.phase, 'cancelled', 'cancelled 相位保持')
    assert.strictEqual(p.cancelConverged, true)
    assert.strictEqual(p.syncRequired, false, '接纳成功后保护释放')
    assert.strictEqual(p.batchCloseGuard, false, '接纳成功后护栏放行')
    assert.strictEqual(p.cancelLocallyAdopted, true)
    assert.strictEqual(p.batchError, '', '接纳成功不得报错，实际: ' + p.batchError)
  })

  // ================= E：取消竞态第二形态（C5-D4 wb10 实测：取消 POST 迟于 run 终态，终态相位被 cancelling 覆盖） =================
  await test('E [第二形态] run 终态（cancelled）先收尾 → 迟到 cancelling 事件携带 CANCELLED 投影 → 相位保持 cancelled 不降级、投影事实照常并入、采纳 watcher 触发恰 1 次、护栏放行（RED 史实：phase 被覆盖回 cancelling → watcher/核实入口同时失效、护栏锁死）', async () => {
    const ws = stubWorkspace()
    const p = fullPanel(ws)
    // wb10 面板形状：批次运行中（Sheet 0 已保存 1/2），用户已点取消、取消 POST 在途
    p.batchRunState = { phase: 'batch-saved', planId: PLAN_ID, planStatus: null, message: 'Sheet 0 批次 0 已保存并接纳（1/2）',
      workbookId: 10, branchId: 100, overwrite: 'confirmed',
      sheets: failedSheets(), persistedCount: 1, totalBatches: 2 }
    p.syncRequired = true
    p.batchRunning = true
    const emissions = []
    p.$on('batch-close-guard', v => emissions.push(v))
    // 时序 1：run 终态先到（assertDispatchable 抛 cancelStopError → run catch emit cancelled）
    p.applyBatchEvent(p.stateTicket(), { phase: 'cancelled',
      message: 'RESULT_UNKNOWN: 用户已请求取消批次计划：已保存批次事实保留，未执行批次不再派发；请在核实计划状态后继续或收口' })
    // 时序 2：run promise 拒绝 → confirmBatchPlan catch 收尾（batchRunning=false、batchError 置位）
    p.batchRunning = false
    p.batchError = 'RESULT_UNKNOWN: 用户已请求取消批次计划：已保存批次事实保留，未执行批次不再派发；请在核实计划状态后继续或收口'
    await flush()
    // 前置事实：终态已写入但 planStatus 未写（服务端收敛事实尚未到达）→ 采纳待办不成立
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '前置事实：run 终态 cancelled 已写入')
    assert.strictEqual(p.cancelAdoptionPending, false, 'planStatus 未写 → 采纳待办不成立（等待取消响应投影）')
    assert.strictEqual(ws.calls.adopt.length, 0, '投影到达前不编排')
    // 时序 3（本形态核心）：取消 POST 响应后到 → 协调器 emit cancelling（携带 CANCELLED 投影）
    p.applyBatchEvent(p.stateTicket(), { phase: 'cancelling', message: '取消请求已提交：已保存批次事实保留，未执行批次不再派发',
      plan: finalPlan('CANCELLED') })
    await flush()
    // 相位不得被降级（RED 史实：phase 被覆盖回 'cancelling' → 采纳 watcher（要求 phase==='cancelled'）与
    // 核实入口（要求 phase ∈ {failed,cancelled}）同时失效、batchCloseGuard 锁死，工作区无 UI 收口路径）
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '终态相位不得被迟到的 cancelling 降级（RED 史实：被覆盖回 cancelling）')
    assert.strictEqual(p.batchRunState.planStatus, 'CANCELLED', '非终态事件中的投影事实照常并入（现口径：planStatus 更新）')
    assert.strictEqual(p.cancelConverged, true, '取消收敛判定随投影到达生效')
    // 采纳 watcher 触发恰 1 次（幂等闸防重入）
    assert.strictEqual(ws.calls.adopt.length, 1, '采纳编排恰调用 1 次（watcher 自动触发），实际=' + ws.calls.adopt.length)
    await flush(); await flush()
    assert.strictEqual(ws.calls.adopt.length, 1, 'watcher 幂等：不重复编排')
    // 接纳成功 → 收敛放行（护栏、保护、入口、文案全部随 cancelled 既有语义收敛，本修复不改其判定）
    assert.strictEqual(p.batchCancelAdopted, true, '幂等锚置位')
    assert.strictEqual(p.syncRequired, false, '接纳成功后核实保护释放')
    assert.strictEqual(p.batchCloseGuard, false, '护栏放行（RED 史实：非终态相位锁死）')
    assert.strictEqual(emissions[emissions.length - 1], false, '护栏事件最终发射 false（放行），实际: ' + JSON.stringify(emissions))
    assert.strictEqual(p.batchRecoveryAvailable, false, '接纳成功后核实入口收起')
    assert.strictEqual(p.cancelLocallyAdopted, true, '「已取消（本地已同步）」成立')
    assert.strictEqual(p.batchError, '', '接纳成功不得报错，实际: ' + p.batchError)
    assert.ok(ws.calls.lock.length > 0 && ws.calls.lock[ws.calls.lock.length - 1] === false, '工作区锁真实释放，实际: ' + JSON.stringify(ws.calls.lock))
    assert.strictEqual(p.batchRunState.sheets[0].status, 'CANCELLED', 'Sheet 取消事实保留展示')
    assert.strictEqual(p.batchRunState.sheets[0].effectId, 'effect-0', 'effect 身份保留')
  })

  // ================= F：协调器层（batch-write-executor.performCancel 取消 POST 迟到竞态） =================
  await test('F [协调器层] run 已 stopped 后取消 POST 才返回 → 不产生非终态 emit（CANCELLED 投影按既有终态相位补发、state.phase 不被污染）；run 未停止时 POST 返回 → 现行为不变（cancelling + 投影）', async () => {
    const executor = load(executorFile)
    // (a) 本形态（wb10 时序）：取消 POST 挂起期间 run 已以 cancelled 终态收尾 → POST 返回后不得 emit 'cancelling'
    {
      const stub = fApiStub()
      fCoordinatorQueues(stub, 'plan-f1')
      let releaseAgent
      stub.queues.getAgent.push(() => new Promise(resolve => { releaseAgent = () => resolve(fRunView('plan-f1')) }))
      let releaseCancel
      stub.queues.cancelBatchPlan.push(() => new Promise(resolve => { releaseCancel = () => resolve(fCancelledProjection('plan-f1')) }))
      const events = []
      const coordinator = executor.createBatchPlanCoordinator({ request: Object.assign({}, F_REQ, { sheets: [fSheetEntry()] }),
        workspace: fWorkspace(), isCurrent: () => true, onEvent: e => events.push(e), api: stub.api })
      const runPromise = coordinator.run().catch(e => e)
      await flush() // run 停在 getAgent（登记完成、sheet-start 已 emit）
      assert.deepStrictEqual(events.map(e => e.phase), ['registering', 'registered', 'sheet-start'],
        '前置：run 停在 getAgent，实际: ' + JSON.stringify(events.map(e => e.phase)))
      const cancelPromise = coordinator.requestCancel() // cancelRequested 同步生效；取消 POST 挂起
      await flush()
      assert.strictEqual(stub.calls.filter(c => c.method === 'cancelBatchPlan').length, 1, '取消 POST 恰提交一次')
      assert.deepStrictEqual(events.map(e => e.phase), ['registering', 'registered', 'sheet-start'], 'POST 未返回前无新事件（更无 cancelling）')
      releaseAgent() // run 续跑 → claim → assertDispatchable('执行批次') 抛 cancelStopError → 终态收尾
      const error = await runPromise
      await flush()
      assert.ok(error && error.cancelled === true, 'run 以取消停止错误收尾，实际: ' + (error && error.message))
      const terminalIndex = events.findIndex(e => TERMINAL_PHASES.includes(e.phase))
      assert.ok(terminalIndex >= 0, 'run 必须先以终态收尾')
      assert.strictEqual(events[terminalIndex].phase, 'cancelled', '取消竞态以 cancelled 终态收尾')
      assert.strictEqual(coordinator.state.stopped, true, '前置事实：run 已置 stopped（终态 emit 在 run catch 同步块内完成）')
      assert.deepStrictEqual(events.slice(terminalIndex + 1).map(e => e.phase), [], '取消 POST 返回前终态之后无其他事件')
      // 本形态核心：取消 POST 响应后到 → 不得再 emit 非终态相位覆盖终态（RED 史实：cancelling 覆盖终态）
      releaseCancel()
      await cancelPromise
      await flush()
      const phasesAfterTerminal = events.slice(terminalIndex + 1).map(e => e.phase)
      assert.ok(phasesAfterTerminal.length > 0 && phasesAfterTerminal.every(phase => TERMINAL_PHASES.includes(phase)),
        'POST 返回后只能按终态相位补发事实、不得 emit 非终态相位（RED 史实：cancelling 覆盖终态），实际: ' + JSON.stringify(events.map(e => e.phase)))
      assert.strictEqual(coordinator.state.phase, 'cancelled', '协调器终态相位不被污染（RED 史实：被覆盖回 cancelling）')
      const last = events[events.length - 1]
      assert.strictEqual(last.phase, 'cancelled', '取消响应事实按既有终态相位补发')
      assert.ok(last.plan && last.plan.status === 'CANCELLED', 'CANCELLED 投影仍并入事件流（面板 planStatus 收敛判定与采纳路由可达）')
      assert.strictEqual(last.message, '取消请求已提交：已保存批次事实保留，未执行批次不再派发', '取消响应消息照常并入')
      assert.strictEqual(stub.calls.filter(c => c.method === 'cancelBatchPlan').length, 1, '取消 POST 全程恰一次')
      assert.ok(!stub.calls.some(c => c.method === 'continueBatchPlanSheet' || c.method === 'submitBatchReceipt'),
        '取消后不得续派/回执（终态保护保持）')
    }
    // (b) 现行为回归：run 未停止（停在 getAgent）时取消 POST 返回 → cancelling + 投影照旧 emit
    {
      const stub = fApiStub()
      fCoordinatorQueues(stub, 'plan-f2')
      let releaseAgent
      stub.queues.getAgent.push(() => new Promise(resolve => { releaseAgent = () => resolve(fRunView('plan-f2')) }))
      stub.queues.cancelBatchPlan.push(fCancelledProjection('plan-f2'))
      const events = []
      const coordinator = executor.createBatchPlanCoordinator({ request: Object.assign({}, F_REQ, { sheets: [fSheetEntry()] }),
        workspace: fWorkspace(), isCurrent: () => true, onEvent: e => events.push(e), api: stub.api })
      const runPromise = coordinator.run().catch(e => e)
      await flush() // run 停在 getAgent（未停止）
      await coordinator.requestCancel() // POST 立即返回（run 仍在运行）→ 现行为：cancelling + 投影
      const cancellingIndex = events.findIndex(e => e.phase === 'cancelling')
      assert.ok(cancellingIndex >= 0, 'run 未停止时取消 POST 返回 → 现行为不变（cancelling emit），实际: ' + JSON.stringify(events.map(e => e.phase)))
      assert.ok(events[cancellingIndex].plan && events[cancellingIndex].plan.status === 'CANCELLED', 'cancelling 事件携带服务端投影（现口径）')
      assert.ok(!events.some(e => TERMINAL_PHASES.includes(e.phase)), 'run 未收尾前不得有终态事件')
      releaseAgent() // run 续跑 → 取消门拒绝 → cancelled 终态后到
      const error = await runPromise
      await flush()
      assert.ok(error && error.cancelled === true, '取消以停止错误收尾')
      assert.strictEqual(events[events.length - 1].phase, 'cancelled', '终态后到，相位收敛为 cancelled')
      assert.strictEqual(coordinator.state.phase, 'cancelled', '协调器终态相位为 cancelled')
      assert.ok(cancellingIndex < events.length - 1, 'cancelling 先于终态（终态前路径现行为不变）')
    }
  })

  // ================= G：新计划复位不受影响（终态护栏不得挡 beginStateChange/confirmBatchPlan 复位路径） =================
  await test('G [新计划复位] 终态（已采纳）后游离非终态事件不降级；确认新计划 → beginStateChange 复位幂等锚 batchCancelAdopted 与 batchRunState → 新计划事件正常覆盖（防终态护栏把复位路径挡死）', async () => {
    const ws = batchConfirmWorkspace(stubWorkspace())
    const p = fullPanel(ws)
    // 前置：上一计划终态（cancelled + 已采纳收尾形状：幂等锚已置、保护已释放、护栏放行）
    p.batchRunState = { phase: 'cancelled', planId: PLAN_ID, planStatus: 'CANCELLED',
      message: '已按服务端 CANCELLED 终态接纳：草稿已同步，检查点版本核对通过，保护释放',
      workbookId: 10, branchId: 100, overwrite: 'confirmed',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', runId: PLAN_ID, effectId: 'effect-0', status: 'CANCELLED', persistedCount: 1, totalBatches: 2 }],
      persistedCount: 1, totalBatches: 2 }
    p.syncRequired = false
    p.batchCancelAdopted = true
    assert.strictEqual(p.batchCloseGuard, false, '前置：已采纳态护栏放行（下一份计划可进入确认）')
    // 修复 2 基线：终态后游离非终态事件不得降级
    p.applyBatchEvent(p.stateTicket(), { phase: 'cancelling', message: '迟到的取消事件（第二形态防御基线）' })
    assert.strictEqual(p.batchRunState.phase, 'cancelled', '终态不被游离 cancelling 降级')
    // 用户确认新计划 → confirmBatchPlan → beginStateChange 复位 → 新协调器事件正常覆盖
    p.batchProposal = { requestId: 'req-new-1', workbookId: 10, identityBranchId: 100, overwrite: 'confirmed',
      totalBatches: 1, totalCells: 4,
      sheets: [{ sheetId: 'sheet-0', startRow: 0, startColumn: 0, values: [['a', 'b'], ['c', 'd']],
        rowCount: 2, columnCount: 2, batchCount: 1, range: 'A1:B2' }] }
    agentApi.registerBatchPlan = async () => fRegisterResponse('plan-new', 'req-new-1') // requestId 先行冻结（beginStateChange 会置空 batchProposal）
    agentApi.getAgent = async () => null // 新计划在首次批次任务核实处停止（保持保护）——足以证明事件覆盖
    await p.confirmBatchPlan()
    await flush()
    assert.strictEqual(p.batchCancelAdopted, false, '幂等锚随 beginStateChange 复位（新计划生命周期，复位路径未被挡）')
    assert.strictEqual(p.batchRunState.phase, 'failed', '新计划事件正常覆盖：registering → registered → failed（修复 2 未挡复位路径）')
    assert.strictEqual(p.batchRunState.planId, 'plan-new', '新计划身份写入（旧计划事实被替换）')
    assert.strictEqual(p.batchRunState.planStatus, 'ACTIVE', '新计划投影照常并入 planStatus')
    assert.strictEqual(p.batchRunning, false, '新计划 run 收尾后运行态复位')
    assert.ok(/批次任务核实身份不符/.test(p.batchError), '新计划失败消息如实透传，实际: ' + p.batchError)
    assert.strictEqual(ws.calls.adopt.length, 0, '复位后旧计划采纳锚不复用（不误触发编排）')
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D3_REVIEW4_FAILED_PHASE_ADOPTION_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
