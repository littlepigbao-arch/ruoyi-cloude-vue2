// 单机清册专用 axios 客户端（浏览器侧；纯逻辑分类在 ./idempotency.js 与 ./statusText.js，
// 已被 Node .cjs 测试覆盖）。
//
// 设计要点（对照 src/api/cmp/request.js 的模块惯例）：
//   - 不改动 src/utils/request.js 的全局语义；清册错误绝不弹全局 Notification/MessageBox，
//     统一返回 {ok:true,data} / {ok:false,code,message,httpStatus,kind} 由窗口内联渲染；
//   - 与 RuoYi 一致地携带 Bearer token（读取 @/utils/auth 的 getToken，但不改变登录行为）；
//   - 支持 responseType:'blob'（ZIP / XLSX 下载），blob 错误体会被读取并按 JSON 解析；
//   - 提交类请求带 Idempotency-Key 头（值由 ./idempotency.js 的键会话生成）。
import axios from 'axios'
import { getToken } from '@/utils/auth'

// 路径映射（与 cmp 一致）：前端 URL 含 /v1/**，
//   开发代理 /dev-api/inventory/v1/jobs → ruoyi-inventory 服务 /v1/jobs（vue.config.js 剥前缀）；
//   生产网关 /inventory/v1/jobs → StripPrefix=1 → 服务 /v1/jobs；
// 服务内部再转发到 8848 的 /api/v1/inventory/jobs。
const BASE = (process.env.VUE_APP_BASE_API || '') + '/inventory'

// 上游错误形状：FastAPI 的 detail 可能是字符串，也可能是校验错误数组；8848 任务的
// error.message 是自定义形状。这里只负责把“一条可读文本”提出来，供窗口渲染。
function messageFrom (body, fallback) {
  if (body === null || body === undefined) return fallback
  if (typeof body === 'string') {
    return body.trim() ? body : fallback
  }
  var detail = body.detail
  if (Array.isArray(detail)) {
    // FastAPI 校验错误（如 multipart 缺少字段）：取第一条的 msg，避免显示成 [object Object]
    var first = detail[0] || {}
    var where = Array.isArray(first.loc)
      ? first.loc.filter(function (item) { return item !== 'body' }).join('.')
      : ''
    return (where ? where + '：' : '') + (first.msg || fallback)
  }
  if (detail !== undefined && detail !== null) {
    if (typeof detail === 'object') return detail.message || detail.msg || fallback
    return String(detail)
  }
  return body.msg || body.message || fallback
}

function classify (httpStatus, body, message) {
  var status = httpStatus || 0
  var kind = 'SERVER'
  if (!status) kind = 'NETWORK'
  else if (status === 401) kind = 'AUTH'
  else if (status === 403) kind = 'FORBIDDEN'
  else if (status === 404) kind = 'NOT_FOUND'
  else if (status === 409) kind = 'CONFLICT'
  else if (status === 413) kind = 'TOO_LARGE'
  else if (status === 422) kind = 'VALIDATION'
  else if (status >= 200 && status < 300) kind = 'OK'
  return {
    ok: false,
    code: status,
    message: message || '请求失败',
    httpStatus: status,
    kind: kind,
    // 请求可能已到达服务端（超时/断网/网关 5xx）：重试必须沿用原幂等键
    unknownOutcome: !status || status >= 500
  }
}

async function readBlobError (data) {
  if (data && typeof Blob !== 'undefined' && data instanceof Blob && typeof data.text === 'function') {
    try {
      var text = await data.text()
      return JSON.parse(text)
    } catch (e) {
      return { detail: '服务返回了无法识别的错误响应' }
    }
  }
  return data
}

/** 统一请求入口：2xx 返回 {ok:true,data,filename?}；其余返回 {ok:false,...}，绝不抛到全局。 */
async function request (config) {
  var headers = Object.assign({}, config.headers)
  var token = getToken()
  if (token && headers.Authorization === undefined) {
    headers.Authorization = 'Bearer ' + token
  }
  var startedAt = Date.now()
  try {
    var response = await axios.request(Object.assign({}, config, { headers: headers, baseURL: BASE }))
    if (config.responseType === 'blob') {
      return {
        ok: true,
        data: response.data,
        // Content-Disposition 里的文件名（RFC 5987 优先）；下载保存用
        filename: filenameFrom(response.headers && response.headers['content-disposition'])
      }
    }
    return { ok: true, data: response.data }
  } catch (err) {
    var status = (err.response && err.response.status) || 0
    var body = err.response ? err.response.data : null
    if (config.responseType === 'blob') body = await readBlobError(body)
    var fallback = !status ? '网络不可用或服务无响应' : '请求失败（' + status + '）'
    return classify(status, body, messageFrom(body, fallback))
  }
  void startedAt
}

/** 从 Content-Disposition 解析文件名：优先 RFC 5987 的 filename*，其次普通 filename。 */
function filenameFrom (disposition) {
  if (!disposition) return ''
  var star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(disposition)
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch (e) { /* 非法编码时退回普通 filename */ }
  }
  var plain = /filename\s*=\s*"?'?([^";]+)"?/i.exec(disposition)
  if (plain) return plain[1].trim()
  return ''
}

// ---------------------------------------------------------------- 接口
// 路径依据 8848 服务（inventory_deploy/service.py 与 comparison.py），经若依转发层前缀为 /v1：

/** 上传参考软件清册，返回 { file_id }。 */
export function uploadReference (file) {
  var data = new FormData()
  data.append('file', file)
  return request({
    method: 'post',
    url: '/v1/references',
    data: data,
    // 由浏览器生成带 boundary 的 multipart 头；参考文件上限 32 MiB，放宽时限
    timeout: 120000
  })
}

/** 提交生成任务。eff 按文本提交保留前导零；idempotencyKey 为 UUID。 */
export function submitJob (payload, idempotencyKey) {
  return request({
    method: 'post',
    url: '/v1/jobs',
    data: payload,
    headers: { 'Idempotency-Key': idempotencyKey },
    timeout: 120000
  })
}

/** 查询生成任务状态（轮询高频路径，短时限）。 */
export function getJob (jobId) {
  return request({ method: 'get', url: '/v1/jobs/' + encodeURIComponent(jobId), timeout: 15000 })
}

/** 待确认后继续：沿用同一任务 ID。 */
export function continueJob (jobId) {
  return request({ method: 'post', url: '/v1/jobs/' + encodeURIComponent(jobId) + '/continue', timeout: 30000 })
}

/** 下载生成结果 ZIP。 */
export function downloadJob (jobId) {
  return request({ method: 'get', url: '/v1/jobs/' + encodeURIComponent(jobId) + '/download', responseType: 'blob', timeout: 300000 })
}

/** 提交比对：multipart（comparison_type / previous_file / current_file）。 */
export function submitComparison (type, previous, current, idempotencyKey) {
  var data = new FormData()
  data.append('comparison_type', type)
  data.append('previous_file', previous)
  data.append('current_file', current)
  return request({
    method: 'post',
    url: '/v1/comparisons',
    data: data,
    headers: { 'Idempotency-Key': idempotencyKey, 'Content-Type': undefined },
    timeout: 180000
  })
}

export function getComparison (comparisonId) {
  return request({ method: 'get', url: '/v1/comparisons/' + encodeURIComponent(comparisonId), timeout: 15000 })
}

export function downloadComparison (comparisonId) {
  return request({ method: 'get', url: '/v1/comparisons/' + encodeURIComponent(comparisonId) + '/download', responseType: 'blob', timeout: 300000 })
}

export default { uploadReference, submitJob, getJob, continueJob, downloadJob, submitComparison, getComparison, downloadComparison }
