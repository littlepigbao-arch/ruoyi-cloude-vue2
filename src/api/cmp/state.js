// CMP 任务状态映射（纯逻辑，无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require）。
// 契约依据：CONTRACT.md §4（状态与同步语义）、§6.1 ParseJobView、任务书详情页要求。
'use strict'

// Python 原生状态（只读映射，不重写状态机）
const NATIVE_STATES = Object.freeze(['QUEUED', 'RUNNING', 'WAITING', 'CANCELLING', 'SUCCEEDED', 'FAILED', 'CANCELLED'])
// 会随时间推进的非终态：这些状态下需要轮询刷新
const ACTIVE_NATIVE_STATES = Object.freeze(['QUEUED', 'RUNNING', 'WAITING', 'CANCELLING'])
// 终态：轮询必须停止
const TERMINAL_NATIVE_STATES = Object.freeze(['SUCCEEDED', 'FAILED', 'CANCELLED'])

const SYNC_STATES = Object.freeze(['PENDING', 'SYNCED', 'UNKNOWN'])

// 详情页状态卡片展示映射。
// 铁律（契约 §4.2）：UNKNOWN 不得显示为 FAILED，也不得显示为成功。
function jobDisplay (job) {
  if (!job || typeof job !== 'object') {
    return { key: 'NONE', label: '未开始', type: 'info', syncState: null, nativeState: null }
  }
  const syncState = job.syncState || null
  const nativeState = job.nativeState || null

  if (syncState === 'PENDING') {
    return { key: 'PENDING', label: '提交中', type: 'info', syncState: syncState, nativeState: nativeState }
  }
  if (syncState === 'UNKNOWN') {
    // 待核对：不代表任务失败；使用区别于失败/成功的警告样式
    return { key: 'UNKNOWN', label: '待核对（不代表任务失败）', type: 'warning', syncState: syncState, nativeState: nativeState }
  }
  // SYNCED：以 nativeState 显示
  switch (nativeState) {
    case 'QUEUED': return { key: 'QUEUED', label: '排队中', type: 'primary', syncState: syncState, nativeState: nativeState }
    case 'RUNNING': return { key: 'RUNNING', label: '解析中', type: 'primary', syncState: syncState, nativeState: nativeState }
    case 'WAITING': return { key: 'WAITING', label: '等待资源', type: 'primary', syncState: syncState, nativeState: nativeState }
    case 'CANCELLING': return { key: 'CANCELLING', label: '取消中', type: 'warning', syncState: syncState, nativeState: nativeState }
    case 'SUCCEEDED': return { key: 'SUCCEEDED', label: '解析成功', type: 'success', syncState: syncState, nativeState: nativeState }
    case 'FAILED': return { key: 'FAILED', label: '解析失败', type: 'danger', syncState: syncState, nativeState: nativeState }
    case 'CANCELLED': return { key: 'CANCELLED', label: '已取消', type: 'info', syncState: syncState, nativeState: nativeState }
    default: return { key: 'SYNCED', label: '已同步', type: 'info', syncState: syncState, nativeState: nativeState }
  }
}

function isActiveNativeState (nativeState) {
  return ACTIVE_NATIVE_STATES.indexOf(nativeState) !== -1
}

// 有界轮询谓词（契约/任务书）：
// syncState ∈ {PENDING, SYNCED} 且 nativeState ∈ {QUEUED, RUNNING, WAITING, CANCELLING} 时轮询。
function shouldPoll (job) {
  if (!job || typeof job !== 'object') return false
  const sync = job.syncState
  if (sync !== 'PENDING' && sync !== 'SYNCED') return false
  return isActiveNativeState(job.nativeState)
}

// "开始解析"按钮可用性：
// inFlight（请求进行中）禁用；已存在活跃任务（QUEUED/RUNNING/WAITING/CANCELLING）禁用。
// CANCELLING 一并禁用：取消是异步过程，期间不允许并发发起新任务（与轮询活跃集合一致）。
function canStartParse (job, inFlight) {
  if (inFlight) return false
  if (!job || typeof job !== 'object') return true
  return !isActiveNativeState(job.nativeState)
}

// 取消按钮可用性：仅当任务处于可取消状态（活跃且未在取消中）且请求未在途中。
function canCancel (job, inFlight) {
  if (inFlight) return false
  if (!job || typeof job !== 'object') return false
  return job.nativeState === 'QUEUED' || job.nativeState === 'RUNNING' || job.nativeState === 'WAITING'
}

// 结果区渲染门控（任务书）：仅在 resultAvailable === true 时渲染结果。
// 否则依据 API 错误码给出诚实文案；无错误码时按"解析未完成"处理。
const RESULT_ERROR_MESSAGES = Object.freeze({
  RESULT_NOT_READY: '解析未完成或无正式结果',
  RESULT_UNAVAILABLE: '任务未成功发布正式结果',
  RESULT_INTEGRITY: '结果校验失败，已阻止显示'
})

function resultGate (job, fetchError) {
  if (job && job.resultAvailable === true) {
    return { available: true, reason: null }
  }
  let code = null
  if (fetchError && !fetchError.ok) {
    code = fetchError.code
  } else if (job && job.resultAvailable === false && job.syncState === 'SYNCED' && job.nativeState === 'SUCCEEDED') {
    // 服务端判定未达 §4.3 硬条件（无 resultRef / manifest 缺失等）
    code = 'RESULT_UNAVAILABLE'
  }
  const message = RESULT_ERROR_MESSAGES[code] || '解析未完成或无正式结果'
  return { available: false, reason: { code: code || 'RESULT_NOT_READY', message: message } }
}

// sha256 截断显示（工作台列）
function truncateSha (sha, head, tail) {
  if (!sha || typeof sha !== 'string') return ''
  const h = typeof head === 'number' ? head : 10
  const t = typeof tail === 'number' ? tail : 6
  if (sha.length <= h + t + 1) return sha
  return sha.slice(0, h) + '…' + sha.slice(sha.length - t)
}

// 字节数可读化
function formatBytes (n) {
  if (typeof n !== 'number' || isNaN(n) || n < 0) return '-'
  if (n < 1024) return n + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n; let i = -1
  do { v = v / 1024; i++ } while (v >= 1024 && i < units.length - 1)
  return v.toFixed(1) + ' ' + units[i]
}

module.exports = {
  NATIVE_STATES: NATIVE_STATES,
  ACTIVE_NATIVE_STATES: ACTIVE_NATIVE_STATES,
  TERMINAL_NATIVE_STATES: TERMINAL_NATIVE_STATES,
  SYNC_STATES: SYNC_STATES,
  jobDisplay: jobDisplay,
  isActiveNativeState: isActiveNativeState,
  shouldPoll: shouldPoll,
  canStartParse: canStartParse,
  canCancel: canCancel,
  resultGate: resultGate,
  RESULT_ERROR_MESSAGES: RESULT_ERROR_MESSAGES,
  truncateSha: truncateSha,
  formatBytes: formatBytes
}
