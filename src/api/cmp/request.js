// CMP 专用 axios 客户端（浏览器侧；纯逻辑分类在 ./errors.js，已被 Node 测试覆盖）。
// 设计要点（任务书）：
//   - 不改动 src/utils/request.js 的全局语义；CMP 错误绝不弹全局 Notification/MessageBox，
//     统一返回 {ok:true,data} / {ok:false,code,message,httpStatus,kind} 由页面内联渲染。
//   - 与 RuoYi 一致地携带 Bearer token（读取 @/utils/auth 的 getToken，但不改变登录行为）。
//   - 支持 responseType:'blob'（PDF/图片），blob 错误体会被读取并按 JSON envelope 分类。
import axios from 'axios'
import { getToken } from '@/utils/auth'
import { ok, classifyAxiosError, classifyHttp } from './errors'
import { KIND, createFlightCoalesce } from './flightCoalesce'

// 开发代理：/dev-api/cmp → http://127.0.0.1:9302/v1（vue.config.js，契约 §1）
const instance = axios.create({
  baseURL: (process.env.VUE_APP_BASE_API || '') + '/cmp',
  timeout: 10000
})

// 预览/保存要对整份结果做全量字节核验（manifest + structure + 逐资产实算 SHA），
// 耗时随资产数线性增长（30 页样本 36 个资产实测 ~12s）。沿用上传的 120s 上限，
// 否则前端 10s 先超时、后端已落库，用户会看到"超时"但版本已增加。
const RESULT_VERIFY_TIMEOUT_MS = 120000
// AI 填充预览：真实智能体单次可能约 7 分钟（任务书 §4.2）。
// 必须与网关/反向代理（≥600s）匹配，并留出余量；否则浏览器先在 120s 结束等待，
// 页面显示"结果未知"，而服务端仍在执行。
const AI_FILL_TIMEOUT_MS = 660000

// 轻量状态查询上限：自动轮询/手动刷新只走 view=status（不读 MinIO、不做结果核验），
// 因此保持 10s 级短等待；**不得**用它的超时去等待整份资产核验。
const STATUS_QUERY_TIMEOUT_MS = 10000

// 条目概览（requireVerified）与结构（manifest 核验 + structure 读取）同样执行完整核验，
// 只是返回 JSON——它们必须与预览/保存同档等待，否则 10s 先超时、后端还在核验，
// 用户看到“超时”却以为是失败（TASK-CMP-STATUS-QUERY-03 §5.1）。
const REQUIREMENT_TIMEOUT_MS = RESULT_VERIFY_TIMEOUT_MS
const STRUCTURE_TIMEOUT_MS = RESULT_VERIFY_TIMEOUT_MS

// TASK-CMP-READ-PERFORMANCE-04 §6.2：**三类资产**（普通 / 按结果身份 / 历史属性）统一使用
// 资产读取时限。原先它们沿用默认 10 秒，批量排队时必然先超时而后端仍在读。
// **只作用于这三类资产接口**，不改平台全局 Axios，也不改创建/取消的时限。
const ASSET_TIMEOUT_MS = 120000

// 同键在途共享（§5.2）：只合并**同一操作+同一规范参数（+完整身份）**的在途请求，
// 不同操作的响应绝不互相顶替。结束即移除，不是长期缓存。
const flights = createFlightCoalesce()

instance.interceptors.request.use(config => {
  const token = getToken()
  if (token) {
    config.headers['Authorization'] = 'Bearer ' + token
  }
  return config
})

// JSON envelope：{code,msg,data}。2xx 且 code 为 200/201 → 取 data；
// 其余按业务码分类。非 envelope 的 2xx（兼容直接返回体）原样返回。
function unwrapEnvelope (response) {
  const body = response.data
  if (body && typeof body === 'object' && typeof body.code !== 'undefined') {
    if (body.code === 200 || body.code === 201) {
      return ok(body.data)
    }
    return classifyHttp({
      httpStatus: response.status,
      businessCode: String(body.code),
      message: body.msg || '请求失败'
    })
  }
  return ok(body)
}

// 诊断字段（§5.3）：把“等待超时”与“连接/协议失败”在结果里如实区分，供页面显示与日志关联。
// 只含操作类别、耗时与稳定错误码；不含 token、密钥或响应正文。
function diagnose (result, config, startedAt) {
  const elapsed = Date.now() - startedAt
  const out = Object.assign({}, result)
  out.op = config && config._cmpOp ? config._cmpOp : null
  out.elapsedMs = elapsed
  if (!result || result.ok) {
    return out
  }
  if (result.kind === 'NETWORK') {
    // axios: ECONNABORTED / ETIMEDOUT = 等待超时；其余无响应 = 连接层失败
    const timedOut = !!(config && typeof config.timeout === 'number' && elapsed >= config.timeout - 250)
    out.diagnosis = timedOut ? 'REQUEST_TIMEOUT' : 'NETWORK_UNREACHABLE'
  } else if (result.httpStatus >= 500) {
    out.diagnosis = 'UPSTREAM_HTTP_' + result.httpStatus
  } else if (result.kind === 'INTEGRITY') {
    out.diagnosis = 'RESULT_INTEGRITY_REJECTED'
  } else {
    out.diagnosis = result.kind || 'UNKNOWN'
  }
  return out
}

async function requestJson (config) {
  const startedAt = Date.now()
  const key = config._cmpFlight ? { kind: config._cmpFlight.kind, params: config._cmpFlight.params, identity: config._cmpFlight.identity } : null
  const exec = async () => {
    try {
      const response = await instance(config)
      return unwrapEnvelope(response)
    } catch (err) {
      return classifyAxiosError(err)
    }
  }
  let result
  if (key) {
    result = await flights.run(key.kind, key.params, key.identity, exec)
  } else {
    result = await exec()
  }
  return diagnose(result, config, startedAt)
}

async function requestBlob (config) {
  // 与 requestJson 同口径的诊断：资产/PDF 是字节流，同样需要区分
  // "等待超时 / 连接不可达 / 上游 5xx"，否则页面只能显示一个笼统的坏图标。
  const startedAt = Date.now()
  let result
  try {
    const response = await instance({ ...config, responseType: 'blob' })
    const status = response.status
    if (status === 200 || status === 206) {
      result = ok(response.data)
    } else {
      result = Object.assign(
        classifyHttp({ httpStatus: status, message: '文件响应状态异常' }),
        { responseStatus: status }
      )
    }
  } catch (err) {
    // 缺陷修复：classifyAxiosError 是 async，**必须 await**，
    // 否则这里拿到的是 Promise，会把 blob 端点的全部错误分类/业务码丢掉。
    result = await classifyAxiosError(err)
  }
  // 诊断按"本次请求的时限"判定（排队的请求不会走到这里，见 assetQueue）
  return diagnose(result, config, startedAt)
}

export function listDocuments (params) {
  return requestJson({ method: 'get', url: '/v1/documents', params: { pageNum: params.pageNum, pageSize: params.pageSize } })
}

// 文档详情：服务端返回 `latestJob` 时对 latestJob 调用 `parseJobService.toView`，
// 即**包含完整结果核验**（isResultAvailable）——它同样是详情页的第一个入口请求，
// 若沿用 10s 默认值，会在后端仍在核验时先失败（§5.1）。
export function getDocument (documentId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId),
    timeout: REQUIREMENT_TIMEOUT_MS,
    _cmpOp: 'document-detail',
    _cmpFlight: { kind: KIND.DOCUMENT_DETAIL, params: { documentId: documentId } }
  })
}

// multipart：字段 file（唯一），可选 displayName；onProgress 用于真实进度条
export function uploadDocument (file, displayName, onProgress) {
  const formData = new FormData()
  formData.append('file', file)
  if (displayName) {
    formData.append('displayName', displayName)
  }
  return requestJson({
    method: 'post',
    url: '/v1/documents',
    data: formData,
    timeout: 120000,
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: onProgress
  })
}

export function createParseJob (documentId, idempotencyKey) {
  return requestJson({
    method: 'post',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/parse-jobs',
    data: { idempotencyKey: idempotencyKey }
  })
}

/**
 * 任务查询（TASK-CMP-STATUS-QUERY-03）。
 *
 * options.view：
 *   'status'（缺省）→ 轻量投影：服务端不读 MinIO、不做结果核验，10s 上限；
 *   'full'          → 既有完整契约（含完整结果核验），120s 上限。
 * 缺省取 status，是因为自动轮询/刷新是**高频**路径；需要核验结论的调用方（到达
 * SUCCEEDED 后的一次有界核验）必须显式传 'full'，不得依赖缺省值。
 */
export function getParseJob (cmpJobId, options) {
  const opts = options || {}
  const view = opts.view === 'full' ? 'full' : 'status'
  return requestJson({
    method: 'get',
    url: '/v1/parse-jobs/' + encodeURIComponent(cmpJobId),
    params: { view: view },
    timeout: view === 'full' ? RESULT_VERIFY_TIMEOUT_MS : STATUS_QUERY_TIMEOUT_MS,
    _cmpOp: view === 'full' ? 'job-full' : 'job-status',
    _cmpFlight: {
      kind: view === 'full' ? KIND.JOB_FULL : KIND.JOB_STATUS,
      params: { cmpJobId: cmpJobId, view: view },
      identity: opts.identity || null
    }
  })
}

export function cancelParseJob (cmpJobId) {
  return requestJson({ method: 'post', url: '/v1/parse-jobs/' + encodeURIComponent(cmpJobId) + '/cancel', data: {} })
}

// 结构读取会触发服务端 manifest 完整核验 + structure 读取 → 与预览/保存同档等待
export function getStructure (documentId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/structure',
    timeout: STRUCTURE_TIMEOUT_MS,
    _cmpOp: 'structure',
    _cmpFlight: { kind: KIND.STRUCTURE, params: { documentId: documentId } }
  })
}

export function getAsset (documentId, assetId) {
  return requestBlob({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/assets/' + encodeURIComponent(assetId),
    timeout: ASSET_TIMEOUT_MS,
    _cmpOp: 'asset-plain'
  })
}

// range：可选 {Range:'bytes=a-b'}（见 ./range.js buildRangeHeader）
export function getSource (documentId, rangeHeaders) {
  return requestBlob({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/source',
    headers: rangeHeaders || {}
  })
}

export function previewPropertyValues (documentId, payload) {
  return requestJson({
    method: 'post',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/property-values/preview',
    data: payload,
    timeout: RESULT_VERIFY_TIMEOUT_MS
  })
}

export function savePropertyValues (documentId, payload) {
  return requestJson({
    method: 'post',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/property-values',
    data: payload,
    timeout: RESULT_VERIFY_TIMEOUT_MS
  })
}

export function listPropertyValues (documentId, params) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/property-values',
    params: {
      businessObjectId: params.businessObjectId,
      propertyId: params.propertyId,
      version: params.version
    }
  })
}


// ---------------- 正式条目（TASK-CMP-ITEMS-01） ----------------

export function getRequirementCatalog () {
  return requestJson({ method: 'get', url: '/v1/requirement-catalog' })
}

// 条目概览调用服务端 requireVerified（完整结果核验）→ 长等待路径。
// 注意：它与任务 DTO 是**不同操作**，在途共享键含操作种类，绝不互相顶替。
export function getRequirementValues (documentId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/requirement-values',
    timeout: REQUIREMENT_TIMEOUT_MS,
    _cmpOp: 'requirement-overview',
    _cmpFlight: { kind: KIND.REQUIREMENT_OVERVIEW, params: { documentId: documentId } }
  })
}

export function getPropertyValue (documentId, valueId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/property-values/' + encodeURIComponent(valueId)
  })
}

export function getPropertyValueAsset (documentId, valueId, assetId) {
  return requestBlob({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/property-values/' +
      encodeURIComponent(valueId) + '/assets/' + encodeURIComponent(assetId),
    timeout: ASSET_TIMEOUT_MS,
    _cmpOp: 'asset-history'
  })
}


/**
 * 可用内容/占用（TASK-CMP-UX-IMPORT-02 §6.1）：一次返回当前结果身份与已用块摘要。
 * 只读；不创建解析、不保存条目、不改占用。
 */
export function getContentUsage (documentId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/content-usage',
    _cmpOp: 'content-usage',
    _cmpFlight: { kind: KIND.CONTENT_USAGE, params: { documentId: documentId } }
  })
}

// AI 填充预览（TASK-CMP-AI-FILL-05）：服务端建两棵树 → 调 AI → 校验归并。
// 只读接口，不写任何正式值；与保存是**不同操作**，在途键单独（不与预览/保存互顶）。
export function previewAiFill (documentId, payload) {
  return requestJson({
    method: 'post',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/ai-fill/preview',
    data: payload,
    timeout: AI_FILL_TIMEOUT_MS,
    _cmpOp: 'ai-fill'
    // r16 P2：AI 填充**不做在途合并**。它的输入是完整的两棵树 + 人工草稿，
    // 任何差异（草稿 S1/S2、结果身份、目录版本）都必须各自送达；
    // 早前只把 documentId/身份/目录版本放入合并键，仍会合并"草稿不同"的请求，
    // 导致第二次调用拿到第一次的响应。此处改为每次独立请求。
    // （低频只读预览，牺牲少量去重，换取请求与结果一一对应。）
  })
}

/** 预览同版本资产（复核 P1-2(3)）：必须携带预览响应里的 resultIdentity。 */
export function getResultAsset (documentId, assetId, identity) {
  const id = identity || {}
  const q = '?jobId=' + encodeURIComponent(id.jobId || '') +
    '&attemptNo=' + encodeURIComponent(id.attemptNo === undefined ? '' : id.attemptNo) +
    '&manifestSha256=' + encodeURIComponent(id.manifestSha256 || '')
  // 图片是字节流：不与任何 JSON 请求共享在途键（§5.2）；同身份同资产的重复点击才合并
  return requestBlob({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/result-assets/' +
      encodeURIComponent(assetId) + q,
    timeout: ASSET_TIMEOUT_MS,
    _cmpOp: 'result-asset',
    _cmpFlight: {
      kind: KIND.RESULT_ASSET,
      params: { documentId: documentId, assetId: assetId },
      identity: { jobId: id.jobId, attemptNo: id.attemptNo, manifestSha256: id.manifestSha256 }
    }
  })
}

// ---------------- 填充工作台（TASK-CMP-FILL-WORKSPACE-07 FW05/FW06，契约 cmp-fill-workspace-v2） ----------------

/**
 * 整体填充结果（只读，权威 saved 口径）：一次返回源树/正式树/覆盖/目标索引。
 * 服务端基于已核验结构装配 → 与预览/保存同档长等待；按 documentId 合并在途。
 */
export function getFillWorkspace (documentId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/fill-workspace',
    timeout: RESULT_VERIFY_TIMEOUT_MS,
    _cmpOp: 'fill-workspace',
    _cmpFlight: { kind: KIND.FILL_WORKSPACE, params: { documentId: documentId } }
  })
}

/**
 * 目标汇总内容（契约 §4.2）：直接关联 + 下属叶子关联按文档顺序合并，
 * 同块只出现一次并注明全部来源。只读；按 (documentId, propertyId) 合并在途。
 */
export function getFillTargetContent (documentId, propertyId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/fill-targets/' +
      encodeURIComponent(propertyId) + '/content',
    timeout: RESULT_VERIFY_TIMEOUT_MS,
    _cmpOp: 'fill-target-content',
    _cmpFlight: {
      kind: KIND.FILL_TARGET_CONTENT,
      params: { documentId: documentId, propertyId: propertyId }
    }
  })
}

/**
 * 批量保存（契约 §5）：**写请求绝不做在途合并**——同一 operationId 的幂等由服务端
 * 持久化回执保证，前端只负责双击/重试复用同一 operationId（fillWorkspace.js 会话）。
 */
export function saveFillWorkspace (documentId, payload) {
  return requestJson({
    method: 'post',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/fill-workspace/save',
    data: payload,
    timeout: RESULT_VERIFY_TIMEOUT_MS,
    _cmpOp: 'fill-workspace-save'
  })
}

/** 保存回执查询（契约 §5.3）：响应丢失后用同一 operationId 核对已存回执。只读。 */
export function getFillOperation (documentId, operationId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/fill-operations/' +
      encodeURIComponent(operationId),
    _cmpOp: 'fill-operation',
    _cmpFlight: {
      kind: KIND.FILL_OPERATION,
      params: { documentId: documentId, operationId: operationId }
    }
  })
}

export default {
  listDocuments,
  getDocument,
  uploadDocument,
  createParseJob,
  getParseJob,
  cancelParseJob,
  getStructure,
  getAsset,
  getSource,
  previewPropertyValues,
  savePropertyValues,
  listPropertyValues,
  getRequirementCatalog,
  getRequirementValues,
  getPropertyValue,
  getPropertyValueAsset,
  getContentUsage,
  getResultAsset,
  previewAiFill,
  getFillWorkspace,
  getFillTargetContent,
  saveFillWorkspace,
  getFillOperation
}
