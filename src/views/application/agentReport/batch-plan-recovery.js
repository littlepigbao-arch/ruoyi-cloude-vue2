/** Read-only discovery inspection and explicit manual reconciliation; never registers or reconstructs values. */
import { getBatchPlan, getAgent, getEffectBatches, reconcileEffect, agentWorkspace } from '@/api/ai/agent'

const equal = (a, b) => a != null && b != null && String(a) === String(b)
function refuse(message) { throw new Error('RESULT_UNKNOWN: ' + message + '；保持保护，不自动续派') }
function identityOf(value, identity, label) {
  if (!value || !equal(value.workbookId, identity.workbookId) || !equal(value.branchId, identity.branchId)) refuse(label + '工作簿或分支身份不符')
}
function checkPlan(plan, planId, identity) {
  identityOf(plan, identity, '计划')
  if (plan.planId !== planId || !Array.isArray(plan.sheets) || !plan.sheets.length) refuse('计划身份或 Sheet 清单无效')
  if (['CANCELLED', 'CANCELLING', 'FAILED', 'EXPIRED'].includes(plan.status)) refuse('计划已停止或取消（' + plan.status + '）')
  if (!['ACTIVE', 'VERIFY_REQUIRED', 'COMPLETED'].includes(plan.status)) refuse('计划状态不可恢复')
  if (!Number.isInteger(plan.totalBatches) || plan.totalBatches < 1 || plan.totalBatches > 64) refuse('历史计划超过整计划 64 批预算，不迁移、不续派')
  let cells = 0, batches = 0, saved = 0
  const ids = new Set()
  for (let i = 0; i < plan.sheets.length; i++) {
    const s = plan.sheets[i]
    if (!s || s.sheetIndex !== i || !s.sheetId || ids.has(s.sheetId) || !Number.isInteger(s.totalBatches) || s.totalBatches <= 0 ||
      !Number.isInteger(s.persistedCount) || s.persistedCount < 0 || s.persistedCount > s.totalBatches ||
      !Number.isInteger(s.rowCount) || s.rowCount < 1 || !Number.isInteger(s.columnCount) || s.columnCount < 1 || s.columnCount > 1000) refuse('计划 Sheet 预算或身份无效')
    ids.add(s.sheetId); cells += s.rowCount * s.columnCount; batches += s.totalBatches; saved += s.persistedCount
  }
  if (cells > 200000 || batches !== plan.totalBatches || saved !== plan.persistedCount) refuse('计划总预算或批次计数不一致')
}
function checkProgress(progress, run, sheet, identity) {
  identityOf(progress, identity, 'effect'); identityOf(run, identity, '任务')
  if (!run || run.kind !== 'BATCH_WRITE' || run.runId !== sheet.runId || progress.runId !== sheet.runId || progress.effectId !== sheet.effectId) refuse('任务/effect 身份不符')
  if (progress.totalBatches !== sheet.totalBatches || progress.persistedCount !== sheet.persistedCount || !Array.isArray(progress.batches) || progress.batches.length !== progress.totalBatches) refuse('计划与批次账本不一致，请重新核实')
  const n = progress.persistedCount, cp = progress.checkpoint
  for (let i = 0; i < progress.batches.length; i++) {
    const b = progress.batches[i]
    if (!b || b.batchIndex !== i) refuse('批次账本顺序不完整')
    if (b.status === 'UNKNOWN' || b.status === 'DISPATCHED') refuse('批次 ' + i + ' 为 ' + b.status + '（待核实或在途），不得继续')
    if (b.status !== (i < n ? 'PERSISTED' : 'PLANNED')) refuse('已保存批次不是连续前缀或剩余账本无效')
  }
  if (progress.nextBatchIndex !== n || !cp || cp.state !== 'SAVED' || cp.batchIndex !== n - 1 || !Number.isInteger(cp.savedDraftVersion) || typeof cp.contentHash !== 'string' || !cp.contentHash) refuse('检查点与连续前缀不一致')
  if (n === progress.totalBatches && (progress.status !== 'COMPLETED' || progress.effectStatus !== 'PERSISTED' || sheet.status !== 'COMPLETED')) refuse('已保存批次尚未收敛')
  if (n < progress.totalBatches && (run.status !== 'EXECUTING' || progress.status !== 'EXECUTING')) refuse('未完成任务尚未恢复为可执行状态，请人工核实')
}

export async function inspectStoredBatchPlan({ planId, identity, isCurrent = () => true, api = {}, reconcile = false, now = () => Date.now() }) {
  const transport = Object.assign({ getBatchPlan, getAgent, getEffectBatches, reconcileEffect, agentWorkspace }, api)
  const current = () => { if (!isCurrent()) refuse('页面、分支或计划已切换，旧响应失效') }
  const read = async fn => { current(); const result = await fn(); current(); return result }
  let plan = await read(() => transport.getBatchPlan(planId)); checkPlan(plan, planId, identity)
  // Only an explicit user action can reconcile. Discovery/confirmation/execution inspection is read-only.
  if (reconcile) {
    for (const s of plan.sheets) if (s.effectId && s.status !== 'COMPLETED') await read(() => transport.reconcileEffect(s.effectId, 2))
    plan = await read(() => transport.getBatchPlan(planId)); checkPlan(plan, planId, identity)
  }
  const anchor = await read(() => transport.getAgent(planId))
  identityOf(anchor, identity, '计划锚点')
  if (anchor.runId !== planId || anchor.kind !== 'BATCH_WRITE' || !Number.isInteger(anchor.expectedBranchVersion)) refuse('计划冻结分支版本缺失')
  const firstIndex = plan.sheets.findIndex(s => s.status !== 'COMPLETED')
  if (firstIndex < 0 || plan.status === 'COMPLETED') refuse('计划已完成，请核实接纳已有结果，无需续派')
  const progress = [], runs = []
  let notStarted = false
  for (let i = 0; i < plan.sheets.length; i++) {
    const s = plan.sheets[i]
    if (!s.runId && !s.effectId && s.status === 'NOT_STARTED' && s.persistedCount === 0) { notStarted = true; continue }
    if (notStarted || !s.runId || !s.effectId || i > firstIndex) refuse('计划子任务顺序或身份不一致')
    const p = await read(() => transport.getEffectBatches(s.effectId))
    const r = i === 0 ? anchor : await read(() => transport.getAgent(s.runId))
    if (p.persistedCount < p.totalBatches && (!Number.isInteger(r.deadline) || now() >= r.deadline)) refuse('未完成子任务已到截止期，不延长 deadline')
    checkProgress(p, r, s, identity); progress[i] = p; runs[i] = r
  }
  const currentProgress = progress[firstIndex] || null
  const previous = firstIndex > 0 ? progress[firstIndex - 1] : null
  if (!currentProgress && !previous) refuse('计划缺少已登记的首张 Sheet')
  if (currentProgress) {
    const run = runs[firstIndex]
    if (!Number.isInteger(run.deadline) || now() >= run.deadline) refuse('未完成子任务已到截止期，不延长 deadline')
    if (!Number.isInteger(run.fencingToken) || run.fencingToken <= 0) refuse('任务栅栏无效')
  }
  // The latest CREATED Sheet owns the current checkpoint. Never reload an older completed Sheet
  // over a partly saved later one. A completed previous Sheet's expired deadline is irrelevant.
  const checkpoint = (currentProgress || previous).checkpoint
  const server = await read(() => transport.agentWorkspace(identity.workbookId))
  identityOf(server, identity, '工作区')
  if (server.branchVersion !== anchor.expectedBranchVersion || server.draftVersion !== checkpoint.savedDraftVersion || server.loadedRevision !== checkpoint.contentHash) refuse('服务器版本与最后检查点不一致，不采纳外部推进')
  const key = JSON.stringify({ plan, checkpoint, branchVersion: anchor.expectedBranchVersion, activeDeadline: currentProgress ? runs[firstIndex].deadline : null })
  return { plan, firstIndex, currentProgress, previous, checkpoint, expectedBranchVersion: anchor.expectedBranchVersion, key }
}

/**
 * B14 实测修正（A04 真实浏览器）：批次回执会把每批 action/change 追加进服务器草稿流水，刷新后由
 * applyVersionStatus 原样恢复到 pendingChanges/pendingActions。这些是“已保存批次”的服务端事实，不是
 * 用户新编辑；把恢复续派一律判脏会让刷新后无法继续。判据改为“没有超出载入基线的本地追加”：
 * 内容指纹必须等于载入指纹（真实编辑会改变它），且两个流水数组不超过载入时恢复的数量。
 * 载入后的人工编辑只会追加（> 基线即脏）；提交/丢弃把数组截短（<= 基线）仍视为干净。
 */
export function batchRecoveryClean({ historyPreview, hasSnapshot, loadedFingerprint, fingerprint, pendingChanges, pendingActions, restored }) {
  const base = restored || { changes: 0, actions: 0 }
  return !historyPreview && !!hasSnapshot && !!loadedFingerprint && fingerprint === loadedFingerprint &&
    (pendingChanges || 0) <= (base.changes || 0) && (pendingActions || 0) <= (base.actions || 0)
}
