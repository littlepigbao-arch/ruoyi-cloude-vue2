// CMP 专用 axios 客户端（浏览器侧；纯逻辑分类在 ./errors.js，已被 Node 测试覆盖）。
// 设计要点（任务书）：
//   - 不改动 src/utils/request.js 的全局语义；CMP 错误绝不弹全局 Notification/MessageBox，
//     统一返回 {ok:true,data} / {ok:false,code,message,httpStatus,kind} 由页面内联渲染。
//   - 与 RuoYi 一致地携带 Bearer token（读取 @/utils/auth 的 getToken，但不改变登录行为）。
//   - 支持 responseType:'blob'（PDF/图片），blob 错误体会被读取并按 JSON envelope 分类。
import axios from 'axios'
import { getToken } from '@/utils/auth'
import { ok, classifyAxiosError, classifyHttp } from './errors'

// 开发代理：/dev-api/cmp → http://127.0.0.1:9302/v1（vue.config.js，契约 §1）
const instance = axios.create({
  baseURL: (process.env.VUE_APP_BASE_API || '') + '/cmp',
  timeout: 10000
})

// 预览/保存要对整份结果做全量字节核验（manifest + structure + 逐资产实算 SHA），
// 耗时随资产数线性增长（30 页样本 36 个资产实测 ~12s）。沿用上传的 120s 上限，
// 否则前端 10s 先超时、后端已落库，用户会看到"超时"但版本已增加。
const RESULT_VERIFY_TIMEOUT_MS = 120000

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

async function requestJson (config) {
  try {
    const response = await instance(config)
    return unwrapEnvelope(response)
  } catch (err) {
    return classifyAxiosError(err)
  }
}

async function requestBlob (config) {
  try {
    const response = await instance({ ...config, responseType: 'blob' })
    const status = response.status
    if (status === 200 || status === 206) {
      return ok(response.data)
    }
    return classifyHttp({ httpStatus: status, message: '文件响应状态异常' })
  } catch (err) {
    return classifyAxiosError(err)
  }
}

export function listDocuments (params) {
  return requestJson({ method: 'get', url: '/v1/documents', params: { pageNum: params.pageNum, pageSize: params.pageSize } })
}

export function getDocument (documentId) {
  return requestJson({ method: 'get', url: '/v1/documents/' + encodeURIComponent(documentId) })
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

export function getParseJob (cmpJobId) {
  return requestJson({ method: 'get', url: '/v1/parse-jobs/' + encodeURIComponent(cmpJobId) })
}

export function cancelParseJob (cmpJobId) {
  return requestJson({ method: 'post', url: '/v1/parse-jobs/' + encodeURIComponent(cmpJobId) + '/cancel', data: {} })
}

export function getStructure (documentId) {
  return requestJson({ method: 'get', url: '/v1/documents/' + encodeURIComponent(documentId) + '/structure' })
}

export function getAsset (documentId, assetId) {
  return requestBlob({ method: 'get', url: '/v1/documents/' + encodeURIComponent(documentId) + '/assets/' + encodeURIComponent(assetId) })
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

export function getRequirementValues (documentId) {
  return requestJson({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/requirement-values'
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
      encodeURIComponent(valueId) + '/assets/' + encodeURIComponent(assetId)
  })
}


/** 预览同版本资产（复核 P1-2(3)）：必须携带预览响应里的 resultIdentity。 */
export function getResultAsset (documentId, assetId, identity) {
  const id = identity || {}
  const q = '?jobId=' + encodeURIComponent(id.jobId || '') +
    '&attemptNo=' + encodeURIComponent(id.attemptNo === undefined ? '' : id.attemptNo) +
    '&manifestSha256=' + encodeURIComponent(id.manifestSha256 || '')
  return requestBlob({
    method: 'get',
    url: '/v1/documents/' + encodeURIComponent(documentId) + '/result-assets/' +
      encodeURIComponent(assetId) + q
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
  getResultAsset
}
