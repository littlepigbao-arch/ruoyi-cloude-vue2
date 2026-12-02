/**
 * C5-D2 批次计划协调器（独立模块；不修改旧受控执行器语义）。
 *
 * 顺序（任务书 §5.1）：登记（原 requestId 重试保留；重试被拒或传输未知走 resolve-create 核实——重试后
 * definitive 仅限 {400,413}，409 一律核实（P2 复审修正：时变开关/占用冲突不构成未创建证明），网关
 * 5xx/无响应一律结果未知；重试前与心跳发送前后均校验工作区票据，失效即停止保护）→ 精确核实
 * {kind:'BATCH_WRITE',planId,runId,effectId,requestId,workbookId,branchId} → 逐 Sheet 串行：
 * 续派（版本三元组：上一 Sheet 终态 checkpoint.savedDraftVersion/contentHash + 计划基线 expectedBranchVersion）
 * → 逐批 claim（仅持完整契约才执行；replayAllowed=false / 缺 token / 缺 manifest 一律不执行）
 * → 浏览器执行与独立回读（复用工作区既有受控执行原语 workspace.applyControlled，批次身份
 * (runId,effectId,batchId,batchIndex,paramsHash,fencingToken) 六元组绑定，callId 由批次身份派生防重复执行）
 * → receipt 白名单载荷（同一回执幂等重传一次，绝不重做 SDK 执行；发送与重传前均校验工作区票据，
 * 失效即停止该失效协调器——P1-3，与登记重试/心跳同一 requireCurrent 判定）→ 接纳 draftVersion/loadedRevision
 * （workspace.reload 独立接纳路径 + 版本探针与 checkpoint 核对；不走旧 acceptControlledResult）
 * → 下一批。全链 epoch + workspace identity 校验；取消先提交后拒绝一切续派/领取/执行；lease-heartbeat 覆盖长批次。
 *
 * 旧受控执行器（controlled-write-executor.js）零改动：本模块只通过 workspace 适配器调用其原语，
 * 回执走批次端点而非 /controlled-results，接纳走 reload 而非 acceptControlledResult。
 */
import { registerBatchPlan, resolveBatchPlanCreation, getBatchPlan, continueBatchPlanSheet, cancelBatchPlan, claimBatch, submitBatchReceipt, getAgent, agentRequest } from '@/api/ai/agent'
import { inspectStoredBatchPlan } from './batch-plan-recovery'

const BATCH_CONTRACT_VERSION = 1
const HEARTBEAT_INTERVAL_MS = 20000
const HEARTBEAT_MAX_CONSECUTIVE_FAILURES = 2
// 服务器切批口径（BatchWriteService）：rowsPerBatch = floor(1000/width)，仅用于面板预估展示
const SERVER_BATCH_CELLS = 1000

// ---------- requestDigest：与后端 WriteManifest.digest 逐字节一致的客户端复刻 ----------
// 后端 pipeline：Jackson parse（整数→IntegralNode，小数→DoubleNode）→ TreeSet 键排序 →
// 数值 DecimalNode.valueOf(decimalValue().stripTrailingZeros()) → 紧凑 JSON toString → SHA-256 hex。
// 已用项目 Jackson 2.13.5 / Java 8 探针验证：整数尾零科学计数（100→1E+2、1200000→1.2E+6）、
// 小数去尾零（1.0→1、3.0→3）、键序无关。JS String(number) 与 JSON.stringify 同为最短往返表示，
// 经 stripTrailingZeros 归一化后与 Java 侧一致（extreme subnormal 等罕见双精度表示差异为已知残余风险，
// 失败模式是 resolve-create 409 冲突——安全停止，不会重复创建）。
function bigDecimalToString(digits, scale, negative) {
  if (digits === '0') return '0'
  const sign = negative ? '-' : ''
  const precision = digits.length
  const adjusted = precision - scale - 1
  if (scale === 0) return sign + digits
  if (scale > 0 && adjusted >= -6) {
    const integerDigits = precision - scale
    if (integerDigits > 0) return sign + digits.slice(0, integerDigits) + '.' + digits.slice(integerDigits)
    return sign + '0.' + '0'.repeat(-integerDigits) + digits
  }
  const mantissa = precision > 1 ? digits.charAt(0) + '.' + digits.slice(1) : digits
  return sign + mantissa + 'E' + (adjusted >= 0 ? '+' : '-') + Math.abs(adjusted)
}
function jacksonNumberText(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('BATCH_PLAN_INVALID: 登记请求数值必须是有限标量')
  const text = String(value)
  if (/^-?\d+$/.test(text)) { // 整数文本：BigDecimal(整数, scale 0).stripTrailingZeros()
    const negative = text.charAt(0) === '-'
    const digits = negative ? text.slice(1) : text
    if (digits === '0') return '0'
    const stripped = digits.replace(/0+$/, '')
    if (stripped === digits) return text
    return bigDecimalToString(stripped, -(digits.length - stripped.length), negative)
  }
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text) // 小数/指数文本：DoubleNode → BigDecimal.valueOf(d)
  if (!match) throw new Error('BATCH_PLAN_INVALID: 数值无法规范化: ' + text)
  let digits = (match[2] + (match[3] || '')).replace(/^0+/, '') || '0'
  let scale = (match[3] || '').length - (match[4] ? parseInt(match[4], 10) : 0)
  if (digits === '0') return '0'
  const stripped = digits.replace(/0+$/, '') || '0'
  if (stripped !== digits) scale -= digits.length - stripped.length
  return bigDecimalToString(stripped, scale, match[1] === '-')
}
function canonicalJson(value) {
  if (value === null) return 'null'
  const type = typeof value
  if (type === 'string') return JSON.stringify(value)
  if (type === 'boolean') return value ? 'true' : 'false'
  if (type === 'number') return jacksonNumberText(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (type === 'object') {
    const keys = Object.keys(value).sort() // UTF-16 码元序 = TreeSet(String.compareTo)
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}'
  }
  throw new Error('BATCH_PLAN_INVALID: 登记请求包含无法序列化的值')
}
function utf8Bytes(text) {
  const out = []
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i)
    if (c >= 0xD800 && c <= 0xDBFF && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xDC00 && low <= 0xDFFF) { i++; c = 0x10000 + ((c - 0xD800) << 10) + (low - 0xDC00) }
    }
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return out
}
const SHA256_K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]
function sha256Hex(bytes) {
  const message = bytes.slice()
  const bitLength = bytes.length * 8
  message.push(0x80)
  while (message.length % 64 !== 56) message.push(0)
  for (const word of [Math.floor(bitLength / 0x100000000), bitLength >>> 0]) {
    message.push((word >>> 24) & 255, (word >>> 16) & 255, (word >>> 8) & 255, word & 255)
  }
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a, h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Array(64)
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))
  for (let offset = 0; offset < message.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = (message[offset + i * 4] << 24) | (message[offset + i * 4 + 1] << 16) | (message[offset + i * 4 + 2] << 8) | message[offset + i * 4 + 3]
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) | 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (s0 + maj) | 0
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(x => ('00000000' + (x >>> 0).toString(16)).slice(-8)).join('')
}
/** 原始登记请求的规范化摘要（= 后端 WriteManifest.digest(登记请求)，用于 resolve-create 的 requestDigest）。 */
export function batchRequestDigest(request) {
  return sha256Hex(utf8Bytes(canonicalJson(request)))
}
/** 面板预估展示用：与服务器切批同口径的批次数（width ≤ 1000）。 */
export function estimateBatchCount(rowCount, columnCount) {
  const rowsPerBatch = Math.max(1, Math.floor(SERVER_BATCH_CELLS / columnCount))
  return Math.ceil(rowCount / rowsPerBatch)
}

// ---------- 协调器 ----------
function stopError(message) {
  const error = new Error('RESULT_UNKNOWN: ' + message)
  error.resultUnknown = true
  return error
}
function uncertainError(message, cause) {
  const error = stopError(message)
  error.creationUncertain = true
  if (cause) error.cause = cause && cause.message ? cause.message : String(cause)
  return error
}
function epochError(where) {
  const error = stopError(where + '时页面或工作簿已切换，批次协调已停止，保持保护；不执行旧操作、不回填新工作区')
  error.epoch = true
  return error
}
function cancelStopError() {
  const error = stopError('用户已请求取消批次计划：已保存批次事实保留，未执行批次不再派发；请在核实计划状态后继续或收口')
  error.cancelled = true
  return error
}
export function createBatchPlanCoordinator({ request, workspace, isCurrent = () => true, onEvent = () => {}, api = {}, recovery = null }) {
  if (!request || request.transportVersion !== 2 || !Array.isArray(request.sheets) || !request.sheets.length) throw new Error('BATCH_PLAN_INVALID: 缺少有效的批次计划请求')
  if (!workspace || typeof workspace.applyControlled !== 'function') throw new Error('BATCH_PLAN_INVALID: 缺少工作区执行原语')
  const transport = Object.assign({ registerBatchPlan, resolveBatchPlanCreation, getBatchPlan, continueBatchPlanSheet, cancelBatchPlan, claimBatch, submitBatchReceipt, getAgent, agentRequest }, api)
  const state = {
    phase: 'idle', planId: recovery ? recovery.planId : null, message: '', sheets: [], persistedCount: 0, totalBatches: 0,
    cancelRequested: false, cancelCalled: false, cancelled: false, cancelProjection: null, cancelCallError: null,
    stopped: false, stopError: null, heartbeatStopped: false, heartbeatFailures: 0,
    childRunId: null, childFence: null, listenerError: null
  }
  let heartbeatTimer = null
  const emit = event => {
    if (event.phase) state.phase = event.phase
    if (event.message !== undefined) state.message = event.message
    try { onEvent(event) } catch (e) { state.listenerError = e && e.message ? e.message : String(e) }
  }
  const requireCurrent = async where => { if (!isCurrent()) throw epochError(where) }
  const assertDispatchable = where => {
    if (state.stopped) throw state.stopError || stopError('批次协调已停止，保持保护')
    if (state.heartbeatStopped) throw state.stopError || stopError('租约心跳未维持，停止批次派发，保持保护')
    if (state.cancelled || state.cancelRequested) throw cancelStopError()
  }
  // D2 复审收窄：definitive 仅由错误对象上的业务拒绝标记决定（本链路业务码 {400,409,413}）；
  // "携带 HTTP 响应"（hasServerResponse）不再是 definitive 依据——网关 502/504、带响应的
  // AI_CAPABILITY_BLOCKED 等一律=结果未知，走 resolve-create 核实（保留原 requestId）。
  // 首次登记的拒绝由服务端对本请求的权威裁决背书（BatchWriteService 在创建前 require 能力开关/
  // 归属校验），definitive 即未登记，如实透传安全。
  const isDefinitive = e => !!(e && e.definitive === true)
  // P2 复审修正：登记【重试】被 409 拒绝不构成"未创建"证明——AI_CAPABILITY_BLOCKED 是时变开关状态
  // （首次可能在开关开启时已登记），WRITE_IDEMPOTENCY_CONFLICT 在重试时可能恰由首次登记占用 requestId
  // 引起；即使错误被上游按通用口径标记 definitive=true（agent.js 生产分类），登记重试阶段的 409 一律
  // 改走 resolve-create 核实（原 requestId+requestDigest 查询是安全的：已登记 → 接纳，未登记 → 停止并
  // 保护，requestId 被不同参数占用 → 冲突 → 停止并保护如实报告）。{400,413} 是 body 内容的确定性函数
  // （首次相同请求必然同样被拒）→ 保持 definitive 跳过核实。
  const isRegistrationDefinitive = e => !!(e && e.definitive === true && (e.code === 400 || e.code === 413))

  // ---- 登记：原 requestId 重试保留，重试被拒或传输未知走 resolve-create（requestDigest 精确核实） ----
  async function register() {
    await requireCurrent('登记批次计划')
    emit({ phase: 'registering', message: '正在登记批次计划（服务端先落库清单与检查点，不下发）…' })
    let response
    try {
      response = await transport.registerBatchPlan(request)
    } catch (e) {
      if (isDefinitive(e)) throw e
      // 失效工作区防护（D2 复审 P1-2）：重试前校验工作区票据——已失效（epoch/generation/workbookId
      // 变化）则不重发第二次登记、不自动核实续跑（§5.2：工作区失效=停止并保护），保留未知状态如实停止。
      await requireCurrent('登记重试前身份校验')
      emit({ phase: 'registering', message: '登记响应未确认，保留原 requestId 重试一次（仍未确认则走创建核实）…' })
      try {
        response = await transport.registerBatchPlan(request)
      } catch (retry) {
        if (isRegistrationDefinitive(retry)) throw retry
        await requireCurrent('创建核实')
        const verify = { transportVersion: 2, requestId: request.requestId, workbookId: request.workbookId, branchId: request.branchId, requestDigest: batchRequestDigest(request) }
        let resolved
        try { resolved = await transport.resolveBatchPlanCreation(verify) } catch (verifyError) {
          throw uncertainError('登记与创建核实请求均未返回，保留原请求与保护状态；不得重新提交任务', verifyError)
        }
        await requireCurrent('创建核实响应')
        if (!resolved || resolved.creationVerified !== true) {
          throw uncertainError('创建身份尚未核实（creationVerified=' + (resolved && resolved.creationVerified) + '），保持原请求与保护状态；空查询或旧任务不能证明未创建')
        }
        response = resolved
      }
    }
    await requireCurrent('登记响应')
    verifyCreationIdentity(response)
    state.planId = response.plan.planId
    state.totalBatches = response.plan.totalBatches
    state.persistedCount = response.plan.persistedCount
    state.sheets = response.plan.sheets.map(sheet => Object.assign({}, sheet))
    if (state.cancelRequested) { await performCancel(); throw cancelStopError() }
    emit({ phase: 'registered', plan: response.plan, message: '计划已登记（' + state.totalBatches + ' 批），开始按确认顺序逐 Sheet 串行派发' })
    return response
  }
  function verifyCreationIdentity(response) {
    if (!response || !response.progress || !response.creation || !response.plan) throw stopError('登记/核实响应缺少 progress、creation 或 plan 投影，保持保护并核实')
    const creation = response.creation, progress = response.progress, plan = response.plan
    if (creation.kind !== 'BATCH_WRITE') throw stopError('创建身份 kind 必须为 BATCH_WRITE，实际: ' + creation.kind)
    if (creation.requestId !== request.requestId) throw stopError('创建身份 requestId 与确认计划不符')
    if (String(creation.workbookId) !== String(request.workbookId) || String(creation.branchId) !== String(request.branchId)) throw stopError('创建身份工作簿或分支与确认计划不符')
    if (!progress.runId || !creation.runId || plan.planId !== creation.runId || progress.runId !== creation.runId) throw stopError('计划 ID 与 run/effect 身份不一致')
    if (progress.effectId !== creation.effectId) throw stopError('effect 身份不一致')
    if (String(plan.workbookId) !== String(request.workbookId) || String(plan.branchId) !== String(request.branchId)) throw stopError('计划投影工作簿或分支与确认计划不符')
    if (!Array.isArray(plan.sheets) || plan.sheets.length !== request.sheets.length) throw stopError('计划投影 Sheet 数与确认计划不符')
    if (!plan.sheets[0] || plan.sheets[0].sheetId !== request.sheets[0].sheetId) throw stopError('计划投影首 Sheet 与确认顺序不符')
    if (!(progress.totalBatches > 0) || !(plan.totalBatches > 0)) throw stopError('计划总批数必须大于 0')
  }
  // ---- 取消：先提交服务端取消，之后一切续派/领取/执行被拒 ----
  // C5-D4 P1（取消竞态第二形态，wb10 实测 114-b12-second-variant）：取消 POST 迟于 run 终态收尾的
  // 时序竞态——取消点击 → cancelRequested=true → performCancel 开始 await 取消 POST；run 循环下一步
  // assertDispatchable 抛 cancelStopError → run catch 先 emit 终态（cancelled/failed）并置 stopped；
  // 取消 POST 响应后到时，若仍 emit 非终态 'cancelling'，终态相位被覆盖回非终态：面板取消采纳
  // watcher（要求 phase==='cancelled'）与核实入口 batchRecoveryAvailable（要求 phase ∈ {failed,cancelled}）
  // 同时失效、batchCloseGuard 锁死——工作区无任何 UI 收口路径（协调器自身 state.phase 亦被污染）。
  // 复审裁决依据：以核实后的服务端终态选择恢复路径——终态一旦写入（stopped=true，或 run 已正常收敛
  // completed），取消响应不再改写相位，改按既有终态相位补发事实（取消响应携带的 CANCELLED 投影仍
  // 并入事件流，面板 planStatus 收敛判定与采纳路由自然可达）；终态前（run 仍在运行，如登记中取消 →
  // cancelling 先行、cancelStopError 终态后到）保持现 emit 行为不变。
  // 前置不变式：stopped=true 与终态 emit 在 run catch 同步块内完成，故 stopped=true ⟹ state.phase 已是终态。
  const cancelFactPhase = () =>
    state.stopped || ['completed', 'cancelled', 'failed'].includes(state.phase) ? state.phase : 'cancelling'
  async function performCancel() {
    if (!state.planId || state.cancelCalled) return
    state.cancelCalled = true
    try {
      const projection = await transport.cancelBatchPlan(state.planId)
      state.cancelProjection = projection
      emit({ phase: cancelFactPhase(), plan: projection, message: '取消请求已提交：已保存批次事实保留，未执行批次不再派发' })
    } catch (e) {
      state.cancelCallError = e
      emit({ phase: cancelFactPhase(), message: '取消请求提交失败：' + (e && e.message) + '；保护保持，请在核实后重试取消' })
    }
  }
  const requestCancel = async () => {
    state.cancelRequested = true
    await performCancel()
    return state.cancelProjection
  }
  // ---- claim 契约完整性：仅持完整派发契约才执行 ----
  function requireDispatchableContract(claim, expectedIndex, effectId, runId) {
    if (!claim || typeof claim !== 'object') throw stopError('批次领取响应无效，保持保护并核实')
    if (claim.replayAllowed === false) throw stopError('该批次已派发且服务端不允许重放（replayAllowed=false），不执行；丢失契约不得作为未执行证明，请核实批次结果')
    const required = ['batchContractVersion', 'batchId', 'batchIndex', 'effectId', 'runId', 'chunkRef', 'chunkRows', 'rowStart', 'verificationSpecId', 'paramsHash', 'status', 'fencingToken', 'argsHash', 'manifest', 'claimToken']
    for (const field of required) {
      if (claim[field] === undefined || claim[field] === null) throw stopError('批次派发契约不完整（缺少 ' + field + '），不执行；请核实批次结果')
    }
    if (claim.batchContractVersion !== BATCH_CONTRACT_VERSION) throw stopError('批次契约版本不符，不执行')
    if (claim.batchIndex !== expectedIndex) throw stopError('批次序号与检查点不符（期望 ' + expectedIndex + '，实际 ' + claim.batchIndex + '），不执行')
    if (claim.effectId !== effectId || claim.runId !== runId) throw stopError('批次身份与当前 Sheet 任务不符，不执行')
    if (claim.status !== 'DISPATCHED') throw stopError('批次状态不可执行: ' + claim.status)
    if (!Number.isInteger(claim.fencingToken) || claim.fencingToken <= 0) throw stopError('批次栅栏无效，不执行')
    const manifest = claim.manifest
    if (!manifest || manifest.transportVersion !== 2 || !Array.isArray(manifest.actions) || !manifest.actions.length || manifest.actions.length > 30 ||
      !Array.isArray(manifest.cells) || !manifest.cells.length || manifest.cells.length > 1000) throw stopError('批次清单无效，不执行；请核实批次结果')
    if (typeof claim.claimToken !== 'string' || !claim.claimToken || typeof claim.paramsHash !== 'string' || !claim.paramsHash) throw stopError('批次回执身份不完整，不执行')
  }
  // ---- 回执响应核实 ----
  function requireReceiptAck(ack, runId, effectId, receipt) {
    if (!ack || typeof ack !== 'object' || ack.runId !== runId || ack.effectId !== effectId) throw stopError('保存回执响应身份不符，保持保护并核实')
    if (['FAILED', 'CANCELLED'].includes(String(ack.effectStatus))) throw stopError('批次任务服务端终态为 ' + ack.effectStatus + '，停止派发并保持保护；已保存批次事实保留')
    if (!receipt.ok) throw stopError('批次执行失败（服务端已记录待核实）：' + receipt.error + '；本地半执行态保持保护，不自动保存、不续派，请核实服务器草稿后收口')
    if (!ack.checkpoint || typeof ack.checkpoint !== 'object' || ack.checkpoint.batchIndex !== receipt.batchIndex) {
      throw stopError('检查点未推进到本批（batchIndex=' + (ack.checkpoint && ack.checkpoint.batchIndex) + '），保持保护并核实')
    }
    if (!Number.isInteger(ack.checkpoint.savedDraftVersion) || typeof ack.checkpoint.contentHash !== 'string' || !ack.checkpoint.contentHash) throw stopError('检查点版本信息不完整，保持保护并核实')
    if (!(ack.totalBatches > 0) || !(ack.persistedCount >= 1)) throw stopError('已保存批数未推进，保持保护并核实')
    return ack
  }
  // ---- 接纳：服务器草稿已保存本批 → 独立接纳路径（reload + 版本探针与 checkpoint 核对） ----
  // P1（复审）：恢复首次接纳与逐批接纳共用本路径，应用前必须复核身份与本地状态——在 reload 的 GET
  // 等待期间若用户产生新编辑或工作区切换，不得覆盖本地、不得继续领取；失败保持保护。
  function acceptBeforeApply(baselineFingerprint) {
    return () => {
      if (!isCurrent()) return false
      // 工作区提供恢复基线原语时（产品路径必然提供）必须在应用前复核身份与本地指纹；
      // 旧桩工作区没有该原语时退化为 isCurrent 复核，不虚构本地检查。
      if (typeof workspace.captureBatchRecoveryState !== 'function') return true
      const local = workspace.captureBatchRecoveryState()
      if (!local || !local.identity) return false
      if (String(local.identity.workbookId) !== String(request.workbookId) || String(local.identity.branchId) !== String(request.branchId)) return false
      if (baselineFingerprint === undefined || baselineFingerprint === null || local.fingerprint !== baselineFingerprint) return false
      return true
    }
  }
  async function acceptProgress(progress, accepted) {
    if (typeof workspace.reload !== 'function') throw stopError('工作区缺少接纳原语（reload），不得接纳草稿版本')
    const entry = typeof workspace.captureBatchRecoveryState === 'function' ? workspace.captureBatchRecoveryState() : null
    if (entry && (!entry.identity || !entry.fingerprint || String(entry.identity.workbookId) !== String(request.workbookId) || String(entry.identity.branchId) !== String(request.branchId))) {
      throw stopError('批次接纳前身份或本地基线不符，保持保护并核实')
    }
    await workspace.reload(isCurrent, { skipPreserve: true, beforeApply: acceptBeforeApply(entry && entry.fingerprint) })
    await requireCurrent('批次接纳')
    const probe = typeof workspace.captureAuthorization === 'function' ? await Promise.resolve(workspace.captureAuthorization()) : null
    if (!probe || !probe.identity || String(probe.identity.workbookId) !== String(request.workbookId) || String(probe.identity.branchId) !== String(request.branchId)) {
      throw stopError('批次接纳探针身份不符，保持保护并核实')
    }
    if (probe.draftVersion !== progress.checkpoint.savedDraftVersion || probe.loadedRevision !== progress.checkpoint.contentHash) {
      throw stopError('本地接纳版本与服务器检查点不一致（draft ' + probe.draftVersion + '/' + progress.checkpoint.savedDraftVersion + '），保持保护并核实')
    }
    accepted.loadedRevision = probe.loadedRevision
    accepted.draftVersion = probe.draftVersion
    accepted.branchVersion = probe.branchVersion
  }
  function updateSheetFacts(sheetIndex, progress) {
    const sheet = state.sheets[sheetIndex]
    if (sheet) {
      sheet.persistedCount = progress.persistedCount
      if (progress.status === 'COMPLETED') sheet.status = 'COMPLETED'
      else if (sheet.status === 'NOT_STARTED') sheet.status = 'EXECUTING'
    }
    state.persistedCount = state.sheets.reduce((sum, sheet) => sum + (sheet.persistedCount || 0), 0)
  }
  // ---- 单 Sheet 串行批次循环 ----
  async function runSheet(sheetIndex, sheetProgress, accepted) {
    await requireCurrent('Sheet ' + sheetIndex + ' 派发')
    const runId = sheetProgress.runId, effectId = sheetProgress.effectId
    if (!runId || !effectId) throw stopError('Sheet ' + sheetIndex + ' 缺少 run/effect 身份，保持保护并核实')
    if (String(sheetProgress.workbookId) !== String(request.workbookId) || String(sheetProgress.branchId) !== String(request.branchId)) throw stopError('Sheet ' + sheetIndex + ' 任务工作簿或分支与确认计划不符')
    if (!(sheetProgress.totalBatches > 0)) throw stopError('Sheet ' + sheetIndex + ' 批次数必须大于 0')
    state.childRunId = runId
    state.childFence = null
    emit({ phase: 'sheet-start', sheetIndex, progress: sheetProgress, message: 'Sheet ' + sheetIndex + ' 开始派发（' + sheetProgress.totalBatches + ' 批）' })
    const total = sheetProgress.totalBatches
    let persisted = sheetProgress.persistedCount || 0
    if (persisted >= total) {
      // 已全部保存（如登记响应丢失后核实回来的计划）：仍须先接纳本地基线再继续
      if (sheetProgress.status !== 'COMPLETED' || sheetProgress.effectStatus !== 'PERSISTED') throw stopError('Sheet ' + sheetIndex + ' 已保存 ' + persisted + '/' + total + ' 批但未到达完成终态，保持保护并核实')
      await acceptProgress(sheetProgress, accepted)
      updateSheetFacts(sheetIndex, sheetProgress)
      emit({ phase: 'sheet-completed', sheetIndex, progress: sheetProgress, message: 'Sheet ' + sheetIndex + ' 已保存并接纳（核实既有事实）' })
      return sheetProgress
    }
    let lastAck = null
    while (persisted < total) {
      await requireCurrent('领取批次')
      assertDispatchable('领取批次')
      const runView = await transport.getAgent(runId)
      await requireCurrent('核实批次任务')
      if (!runView || runView.runId !== runId || String(runView.workbookId) !== String(request.workbookId) || String(runView.branchId) !== String(request.branchId)) throw stopError('批次任务核实身份不符，保持保护')
      if (runView.status !== 'EXECUTING') throw stopError('批次任务当前状态不可派发: ' + runView.status + '；请核实或取消，保持保护')
      if (recovery && (!Number.isInteger(runView.deadline) || Date.now() >= runView.deadline)) throw stopError('未完成子任务已到截止期，不延长 deadline')
      if (!Number.isInteger(runView.fencingToken) || runView.fencingToken <= 0) throw stopError('批次任务栅栏无效，保持保护')
      state.childFence = runView.fencingToken
      // 服务器最新栅栏领取（GET run 的 fence，而非上一契约旧值）
      const claim = await transport.claimBatch(effectId, persisted, runView.fencingToken)
      await requireCurrent('批次领取响应')
      requireDispatchableContract(claim, persisted, effectId, runId)
      assertDispatchable('执行批次')
      // 浏览器执行：复用工作区受控执行原语；身份以批次六元组绑定，callId 由批次身份派生（防同批重复执行）
      const manifest = Object.assign({}, claim.manifest, {
        workbookId: request.workbookId, branchId: request.branchId, loadedRevision: accepted.loadedRevision,
        callId: 'batch:' + claim.batchId,
        batchIdentity: { runId: claim.runId, effectId: claim.effectId, batchId: claim.batchId, batchIndex: claim.batchIndex, paramsHash: claim.paramsHash, fencingToken: claim.fencingToken }
      })
      let outcome = null, executeError = null
      try { outcome = await workspace.applyControlled(manifest) } catch (e) { executeError = e }
      await requireCurrent('批次执行完成')
      const readback = outcome && outcome.ok === true && Array.isArray(outcome.cells) && outcome.cells.length ? outcome.cells : null
      // 回执白名单载荷：ok=true 恰 9 字段且无 error；ok=false 携 error 无 cells
      const receipt = { transportVersion: 2, effectId, batchId: claim.batchId, batchIndex: claim.batchIndex, claimToken: claim.claimToken, paramsHash: claim.paramsHash, fencingToken: claim.fencingToken, ok: !!readback }
      if (readback) receipt.cells = readback
      else receipt.error = (executeError && executeError.message) || (outcome && outcome.error) || '批次执行或独立回读失败'
      // 失效工作区防护（D2 复审 P1-3）：回执发送与重传前均校验工作区票据——沿用登记重试的同一
      // requireCurrent 判定。已失效（epoch/generation/workbookId 变化）则不发送/不重发第二次回执：
      // 停止该失效协调器（停止错误经 run 的 catch/finally 统一置 stopped 并清除心跳定时器——本实现的
      // 重传为内联单次重试、无独立重传定时器，停止后重传路径不可达），保持工作区锁与保护状态
      // （不释放锁、不显示成功），如实上报"首次回执响应未收到（服务端可能已保存），且工作区已失效"
      // （复审收口：保留服务端可能已保存的语义，不再断言"未送达"）。
      await requireCurrent('回执发送前身份校验')
      // 同一回执幂等重传一次；绝不重做 SDK 执行
      let ack = null
      try { ack = await transport.submitBatchReceipt(effectId, claim.batchIndex, receipt) } catch (e) {
        if (isDefinitive(e)) throw e
        await requireCurrent('回执重传前身份校验（首次回执响应未收到（服务端可能已保存），且工作区已失效，停止该失效协调器并不再重传）')
        try { ack = await transport.submitBatchReceipt(effectId, claim.batchIndex, receipt) } catch (retry) {
          throw stopError('保存回执与重传均未返回，保持保护并核实；不得再次执行本批（' + (retry && retry.message ? retry.message : retry) + '）')
        }
      }
      // 回执已送达（HTTP 响应收到）后的失效：不重传、状态保持、如实报告——不虚构结果
      await requireCurrent('保存回执响应')
      const progress = requireReceiptAck(ack, runId, effectId, receipt)
      await acceptProgress(progress, accepted)
      persisted = progress.persistedCount
      lastAck = progress
      updateSheetFacts(sheetIndex, progress)
      emit({ phase: 'batch-saved', sheetIndex, progress, message: 'Sheet ' + sheetIndex + ' 批次 ' + claim.batchIndex + ' 已保存并接纳（' + persisted + '/' + total + '）' })
    }
    if (!lastAck || lastAck.status !== 'COMPLETED' || lastAck.effectStatus !== 'PERSISTED') {
      throw stopError('Sheet ' + sheetIndex + ' 未到达完成终态（status=' + (lastAck && lastAck.status) + '/effect=' + (lastAck && lastAck.effectStatus) + '）；不显示整体成功，请核实')
    }
    return lastAck
  }
  // ---- 心跳：覆盖长批次；发送前后均校验工作区票据；definitive 失败或连续两次失败即停止后续派发 ----
  async function heartbeatTick() {
    if (state.stopped || state.cancelled || state.cancelRequested || !state.childRunId) return null
    // 失效工作区防护（D2 复审 P1-2）：发送前校验票据——已失效则清除定时器并停止，
    // 绝不代表新工作区为旧任务续发心跳。
    if (!isCurrent()) {
      stopHeartbeat()
      if (!state.stopError) state.stopError = epochError('租约心跳发送')
      state.heartbeatStopped = true
      emit({ phase: 'failed', message: state.stopError.message })
      return null
    }
    const runId = state.childRunId, fence = state.childFence
    try {
      const view = await transport.agentRequest('/runs/' + runId + '/lease-heartbeat', { fencingToken: fence })
      // 迟到的旧心跳响应（工作区已失效或已切到下一 Sheet 子任务）不得更新状态
      if (!isCurrent() || runId !== state.childRunId) return null
      state.heartbeatFailures = 0
      return view
    } catch (e) {
      if (!isCurrent() || runId !== state.childRunId) return null
      state.heartbeatFailures++
      if (isDefinitive(e) || state.heartbeatFailures >= HEARTBEAT_MAX_CONSECUTIVE_FAILURES) {
        state.heartbeatStopped = true
        if (!state.stopError) state.stopError = stopError('租约心跳未维持（' + (e && e.message) + '），停止批次派发，保持保护；在途批次按服务端隔离策略收口')
        emit({ phase: 'failed', message: state.stopError.message })
      } else emit({ phase: 'heartbeat-degraded', message: '租约心跳失败一次：' + (e && e.message) + '；继续观察' })
      return null
    }
  }
  function startHeartbeat() {
    if (heartbeatTimer) return
    heartbeatTimer = setInterval(() => { heartbeatTick() }, HEARTBEAT_INTERVAL_MS)
  }
  function stopHeartbeat() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null }
  }
  // ---- 主流程 ----
  const run = async () => {
    try {
      let recovered = null
      if (recovery) {
        const local = typeof workspace.captureBatchRecoveryState === 'function' ? workspace.captureBatchRecoveryState() : null
        if (!local || local.clean !== true) throw stopError('本地存在未保存变化或恢复基线不可确认，请保留编辑后重新载入服务器草稿')
        if (String(local.identity.workbookId) !== String(request.workbookId) || String(local.identity.branchId) !== String(request.branchId)) throw stopError('恢复工作区身份已变化')
        recovered = await inspectStoredBatchPlan({ planId: recovery.planId, identity: { workbookId: request.workbookId, branchId: request.branchId }, api, isCurrent })
        if (state.cancelRequested) { await performCancel(); throw cancelStopError() }
        if (recovery.verifiedKey && recovered.key !== recovery.verifiedKey) throw stopError('人工确认后计划事实已变化，请重新核实再确认继续')
        if (workspace.captureBatchRecoveryState().clean !== true) throw stopError('核实期间本地出现未保存变化，请先处理本地编辑')
        request.expectedBranchVersion = recovered.expectedBranchVersion
        request.expectedDraftVersion = recovered.checkpoint.savedDraftVersion
        request.loadedRevision = recovered.checkpoint.contentHash
        request.sheets = recovered.plan.sheets.map(s => ({ sheetId: s.sheetId }))
        state.planId = recovered.plan.planId; state.totalBatches = recovered.plan.totalBatches
        state.persistedCount = recovered.plan.persistedCount; state.sheets = recovered.plan.sheets.map(s => Object.assign({}, s))
        emit({ phase: 'registered', plan: recovered.plan, message: '已核实原计划，仅继续未保存批次；不重新登记、不重做已保存前缀' })
      }
      const registered = recovered ? { plan: recovered.plan, progress: recovered.currentProgress } : await register()
      state.childRunId = registered.progress ? registered.progress.runId : null
      startHeartbeat()
      const accepted = { loadedRevision: request.loadedRevision, draftVersion: request.expectedDraftVersion, branchVersion: request.expectedBranchVersion }
      if (recovered) await acceptProgress({ checkpoint: recovered.checkpoint }, accepted)
      let previous = recovered ? recovered.previous : registered.progress
      const startIndex = recovered ? recovered.firstIndex : 0
      for (let sheetIndex = startIndex; sheetIndex < registered.plan.sheets.length; sheetIndex++) {
        await requireCurrent('Sheet ' + sheetIndex + ' 续派')
        assertDispatchable('Sheet ' + sheetIndex + ' 续派')
        let progress
        if (recovered && sheetIndex === startIndex && recovered.currentProgress) {
          progress = recovered.currentProgress
        } else if (sheetIndex === 0) {
          progress = registered.progress
        } else {
          // 版本接续（§9.2 冻结项）：expectedDraftVersion/loadedRevision 取上一 Sheet 终态 checkpoint，
          // expectedBranchVersion 保留计划基线；外部版本变化由服务端拒绝，客户端绝不自动换新基线重试。
          const checkpoint = previous.checkpoint
          if (!checkpoint || !Number.isInteger(checkpoint.savedDraftVersion) || typeof checkpoint.contentHash !== 'string' || !checkpoint.contentHash) throw stopError('上一 Sheet 检查点缺失，不得续派；保持保护并核实')
          const triple = { transportVersion: 2, expectedDraftVersion: checkpoint.savedDraftVersion, expectedBranchVersion: request.expectedBranchVersion, loadedRevision: checkpoint.contentHash }
          const continued = await transport.continueBatchPlanSheet(state.planId, sheetIndex, triple)
          await requireCurrent('续派响应')
          const creation = continued && continued.creation
          if (!creation || creation.kind !== 'BATCH_WRITE' || String(creation.workbookId) !== String(request.workbookId) || String(creation.branchId) !== String(request.branchId)) throw stopError('续派创建身份不符，保持保护')
          if (!continued.progress || continued.progress.runId !== creation.runId || !continued.progress.effectId) throw stopError('续派进度身份不符，保持保护')
          progress = continued.progress
          emit({ phase: 'sheet-start', sheetIndex, progress, message: 'Sheet ' + sheetIndex + ' 已续派（' + progress.totalBatches + ' 批）' })
        }
        previous = await runSheet(sheetIndex, progress, accepted)
        emit({ phase: 'sheet-completed', sheetIndex, progress: previous, message: 'Sheet ' + sheetIndex + ' 已全部保存并接纳' })
      }
      // 最终一致性核验：只有全部 Sheet 收敛才显示成功
      const final = await transport.getBatchPlan(state.planId)
      await requireCurrent('最终计划核实')
      if (!final || final.planId !== state.planId || String(final.workbookId) !== String(request.workbookId) || String(final.branchId) !== String(request.branchId)) throw stopError('最终计划身份不符，保持保护')
      const allSheets = Array.isArray(final.sheets) && final.sheets.length === registered.plan.sheets.length && final.sheets.every(sheet => sheet.status === 'COMPLETED' && sheet.persistedCount === sheet.totalBatches)
      if (final.status !== 'COMPLETED' || !(final.totalBatches > 0) || final.persistedCount !== final.totalBatches || !allSheets) {
        throw stopError('计划尚未收敛（status=' + (final && final.status) + '，' + (final && final.persistedCount) + '/' + (final && final.totalBatches) + ' 批）；不显示整体成功，请核实计划状态')
      }
      state.sheets = final.sheets.map(sheet => Object.assign({}, sheet))
      state.persistedCount = final.persistedCount
      state.totalBatches = final.totalBatches
      emit({ phase: 'completed', plan: final, message: '全部 Sheet 已保存并核实（' + final.persistedCount + '/' + final.totalBatches + ' 批）' })
      return { planId: state.planId, plan: final, sheets: state.sheets }
    } catch (e) {
      state.stopped = true
      if (!state.stopError) state.stopError = e
      emit({ phase: e && e.cancelled ? 'cancelled' : 'failed', message: e && e.message })
      throw e
    } finally {
      stopHeartbeat()
    }
  }
  return {
    run, requestCancel, heartbeatTick,
    state, // 只读事实：phase/planId/sheets/persistedCount/totalBatches/cancelRequested/stopped…
    estimateBatchCount
  }
}

/** Resume an existing authoritative plan: identity only; no values, register, or prepare path. */
export function createBatchRecoveryCoordinator({ planId, identity, verifiedKey, workspace, isCurrent, onEvent, api }) {
  if (!planId || !identity) throw new Error('BATCH_RECOVERY_INVALID: 缺少原计划身份')
  return createBatchPlanCoordinator({
    request: { transportVersion: 2, workbookId: identity.workbookId, branchId: identity.branchId, sheets: [{ sheetId: '__recovery_identity_only' }] },
    recovery: { planId, verifiedKey }, workspace, isCurrent, onEvent, api
  })
}
