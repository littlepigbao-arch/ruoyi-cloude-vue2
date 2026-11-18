// CMP 错误分类（纯逻辑，无 axios / DOM 依赖，可被 Node .cjs 测试直接 require）。
// 契约依据：docs/ai-collab/cmp-mvp-01/CONTRACT.md §6（业务失败 code 400/404/409/422/502/503/504）
// 与 §8 任务书要求的页面可渲染错误种类：
//   NOT_FOUND | NOT_READY | INTEGRITY | CONFLICT | VALIDATION | UNKNOWN_SYNC | NETWORK | SERVER
'use strict'

const KINDS = Object.freeze({
  NOT_FOUND: 'NOT_FOUND',
  NOT_READY: 'NOT_READY',
  INTEGRITY: 'INTEGRITY',
  CONFLICT: 'CONFLICT',
  VALIDATION: 'VALIDATION',
  UNKNOWN_SYNC: 'UNKNOWN_SYNC',
  NETWORK: 'NETWORK',
  SERVER: 'SERVER'
})

function ok (data) {
  return { ok: true, data: data }
}

// 依据 HTTP 状态 + 业务 code（RuoYi AjaxResult 的 code 字段）判别错误种类。
// 注意：业务 code 与 HTTP 状态在网关层可能一致（404/409/422/502/503/504），
// 但 409 需要按业务码细分（RESULT_* vs IDEMPOTENCY_CONFLICT/CANCEL_NOT_ALLOWED）。
// 复核 P2-2：控制器真实响应形如
//   {"code":409,"msg":"RESULT_VERSION_CONFLICT: result changed","data":null}
// 此时 code 是 HTTP 状态，**机器业务码在 msg 开头**。若不解析出来，
// 面板永远拿不到 RESULT_VERSION_CONFLICT，版本冲突锁不会触发。
const MACHINE_CODE_RE = /^\s*([A-Z][A-Z0-9_]{2,40})\s*:/

function messageCode (message) {
  const m = MACHINE_CODE_RE.exec(String(message || ''))
  return m ? m[1] : null
}

function classifyHttp (input) {
  const httpStatus = (input && typeof input.httpStatus === 'number') ? input.httpStatus : 0
  let businessCode = input && input.businessCode != null ? String(input.businessCode) : null
  const message = (input && input.message) ? String(input.message) : '请求失败'
  // code 与 HTTP 状态相同（纯数字）时视为"没有业务码"，改从 msg 前缀解析
  if (!businessCode || /^[0-9]{3}$/.test(businessCode)) {
    businessCode = messageCode(message)
  }

  // 无 HTTP 响应（断网 / DNS / CORS / 超时）：NETWORK
  if (!httpStatus) {
    return { ok: false, code: businessCode || 'NETWORK_ERROR', message: message, httpStatus: 0, kind: KINDS.NETWORK }
  }

  // 404：文档 / 任务 / 资产不存在
  if (httpStatus === 404) {
    return { ok: false, code: businessCode || 'NOT_FOUND', message: message, httpStatus: httpStatus, kind: KINDS.NOT_FOUND }
  }

  // 409：结果类错误细分，其余按冲突处理
  if (httpStatus === 409) {
    if (businessCode === 'RESULT_INTEGRITY') {
      return { ok: false, code: 'RESULT_INTEGRITY', message: message, httpStatus: httpStatus, kind: KINDS.INTEGRITY }
    }
    // RESULT_NOT_READY / RESULT_UNAVAILABLE 均表示"暂无正式结果可展示"（契约 §4.3 / §6 A7）
    if (businessCode === 'RESULT_NOT_READY' || businessCode === 'RESULT_UNAVAILABLE') {
      return { ok: false, code: businessCode, message: message, httpStatus: httpStatus, kind: KINDS.NOT_READY }
    }
    // 复核 P2-2：结果版本冲突必须带出机器码，供面板锁定并要求重载
    if (businessCode === 'RESULT_VERSION_CONFLICT') {
      return { ok: false, code: 'RESULT_VERSION_CONFLICT', message: message, httpStatus: httpStatus, kind: KINDS.CONFLICT }
    }
    return { ok: false, code: businessCode || 'CONFLICT', message: message, httpStatus: httpStatus, kind: KINDS.CONFLICT }
  }

  // 参数校验类（含上传过大 / Range 不可满足）
  if (httpStatus === 400 || httpStatus === 413 || httpStatus === 416 || httpStatus === 422) {
    return { ok: false, code: businessCode || 'VALIDATION', message: message, httpStatus: httpStatus, kind: KINDS.VALIDATION }
  }

  // 网关 / 上游同步失败（Python 侧 5xx、超时、断网）→ 对应 sync_state=UNKNOWN 的"待核对"语义
  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return { ok: false, code: businessCode || 'UPSTREAM_UNAVAILABLE', message: message, httpStatus: httpStatus, kind: KINDS.UNKNOWN_SYNC }
  }

  // 其余 5xx / 未识别状态（含 500：区分"网关/上游 5xx"与"请求已被服务端接收并报错"）
  return { ok: false, code: businessCode || ('HTTP_' + httpStatus), message: message, httpStatus: httpStatus, kind: KINDS.SERVER }
}

/**
 * 写请求（保存/提交）是否属于"结果未知"（可重试须先核对）。
 *
 * TASK-CMP-STATUS-QUERY-03 §5.3：除既有 NETWORK / 502 / 503 / 504 外，
 * 500 与 HTTP 408 也归入未知——请求可能已被服务端接收，不能当作"明确未保存"。
 * 注意：本函数**只用于写请求**；只读查询（预览/概览/状态）不能用它把失败说成"可能已保存"。
 */
function isUnknownWriteOutcome (res) {
  if (!res || res.ok) return false
  if (res.kind === KINDS.NETWORK || res.kind === KINDS.UNKNOWN_SYNC) return true
  const st = res.httpStatus
  return st === 408 || st === 500 || st === 502 || st === 503 || st === 504
}

/**
 * 只读查询失败的诊断标签（§5.3）：区分"超时 / 连接不可达 / 上游 HTTP 5xx / 无响应"。
 * 只读失败永不进入"结果未知（可能已提交）"分支。
 */
function readFailureLabel (res) {
  if (!res || res.ok) return ''
  if (res.diagnosis === 'REQUEST_TIMEOUT') return '请求超时'
  if (res.diagnosis === 'NETWORK_UNREACHABLE') return '无法连接服务'
  if (res.diagnosis && res.diagnosis.indexOf('UPSTREAM_HTTP_') === 0) return '服务端错误 ' + res.diagnosis.slice(-3)
  if (res.kind === KINDS.NETWORK) return '网络异常'
  if (res.kind === KINDS.UNKNOWN_SYNC) return '上游暂不可用'
  return res.kind || '失败'
}

// 把 axios 错误（或任意 {response,request,message} 形状）规范化为页面可渲染结果。
// 支持 blob 响应（PDF/图片）中的 JSON 错误体：异步读取后解析。
async function classifyAxiosError (err) {
  if (!err) {
    return classifyHttp({ httpStatus: 0, message: '未知错误' })
  }
  const response = err.response
  if (!response) {
    // 断网 / 超时（ECONNABORTED 等）
    return classifyHttp({ httpStatus: 0, message: err.message || '网络错误' })
  }
  const httpStatus = response.status || 0
  let data = response.data
  // blob 错误体：先读文本再按 JSON envelope 解析
  if (data && typeof Blob !== 'undefined' && data instanceof Blob && typeof data.text === 'function') {
    try {
      const text = await data.text()
      data = JSON.parse(text)
    } catch (e) {
      data = null
    }
  }
  const businessCode = data && (data.code !== undefined) ? String(data.code) : null
  const message = (data && data.msg) || err.message || '请求失败'
  return classifyHttp({ httpStatus: httpStatus, businessCode: businessCode, message: message })
}

module.exports = {
  KINDS: KINDS,
  ok: ok,
  classifyHttp: classifyHttp,
  classifyAxiosError: classifyAxiosError,
  isUnknownWriteOutcome: isUnknownWriteOutcome,
  readFailureLabel: readFailureLabel
}
