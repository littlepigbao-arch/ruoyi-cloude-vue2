import axios from 'axios'
import { getToken } from '@/utils/auth'

// Stable server request/call IDs provide idempotency. Do not suppress an identical receipt retry.
const agentHttp = axios.create({ baseURL: process.env.VUE_APP_BASE_API, timeout: 60000 })
const TASK_REQUEST_TIMEOUT_MS = 180000

export async function agentRequest(path, data, method = 'post') {
  const token = getToken()
  // A stalled heartbeat must finish before the current two-minute lease expires.
  const longTask = /^\/(runs|workspace)(?:[/?]|$)/.test(path) && !path.endsWith('/lease-heartbeat')
  const result = await agentHttp.request({ url: '/ai/agent' + path, method, data,
    ...(longTask ? { timeout: TASK_REQUEST_TIMEOUT_MS } : {}),
    headers: { 'Content-Type': 'application/json', Authorization: token ? 'Bearer ' + token : '' } })
  const response = result.data
  if (!response || response.code !== 200) {
    const error = new Error((response && response.msg) || '智能体请求失败')
    error.code = response && response.code
    error.definitive = error.code === 409 || error.code === 422
    throw error
  }
  return response.data
}
export const agentCapabilities = () => agentRequest('/capabilities', null, 'get')
export const agentWorkspace = id => agentRequest('/workspace/' + id, null, 'get')
export const activeAgent = id => agentRequest('/runs/active?workbookId=' + encodeURIComponent(id), null, 'get')
export const getAgent = id => agentRequest('/runs/' + id, null, 'get')
// C4 切片 3：C2 批次进度查询面（BatchWriteController，前缀 /ai/agent）。
export const getEffectBatches = effectId => agentRequest('/effects/' + encodeURIComponent(effectId) + '/batches', null, 'get')
export const reconcileEffect = (effectId, transportVersion) => agentRequest('/effects/' + encodeURIComponent(effectId) + '/reconcile', { transportVersion }, 'post')

// C5-D2 批次计划客户端（后端 D1 五端点 + claim/receipt）。错误语义与 agentRequest 一致（HTTP 200 外壳 +
// body.code 业务错，抛 Error 携带 code）；网关级 HTTP 错误（413/400/…）如实透传服务端响应体 msg，
// 不做任何客户端改写；无响应（超时/网络中断）标记 transportUnknown 供登记超时核实路径区分。
// D2 复审收窄：definitive 仅限本链路真实业务拒绝的业务码 {400, 409, 413}（网关 413 体积上限/400 改写与
// UTF-8 预检、业务 409 如 BATCH_PLAN_INVALID/WRITE_IDEMPOTENCY_CONFLICT，具体消息保持逐字透传）；
// 其余（网关 5xx/502/504、网络错误、无响应、422）一律=结果未知，由协调器保留原 requestId 走
// resolve-create 核实。携带 HTTP 响应（hasServerResponse）本身不再是 definitive 依据。
// P2 复审修正（登记端点每端点覆盖）：registerBatchPlan 的 409 非 definitive——AI_CAPABILITY_BLOCKED 是
// 时变开关状态（首次可能在开关开启时已登记），WRITE_IDEMPOTENCY_CONFLICT 在重试时可能恰由首次登记
// 占用 requestId 引起，重试的 409 不构成"未创建"证明，必须保留原 requestId 走 resolve-create 核实；
// {400,413}（网关改写/UTF-8/体积拒绝）是 body 内容的确定性函数，保持 definitive。其余端点
// （查询/续派/取消/claim/receipt）的 409 保持 definitive——归属/版本/栅栏拒绝是身份的确定性函数，重试必然同拒。
const BATCH_DEFINITIVE_CODES = [400, 409, 413]
// 登记端点覆盖：409 非 definitive，其余码沿用通用口径
const BATCH_REGISTER_DEFINITIVE_CODES = [400, 413]
async function batchRequest(path, data, method = 'post', definitiveCodes) {
  const codes = definitiveCodes || BATCH_DEFINITIVE_CODES
  try {
    return await agentRequest(path, data, method)
  } catch (e) {
    if (!e || !e.isAxiosError) {
      // HTTP 200 外壳业务错误：本链路 definitive 收窄到端点业务码（422 不再判 definitive），消息不动
      if (e && e.definitive === true && !codes.includes(e.code)) e.definitive = false
      throw e
    }
    const response = e.response
    const body = response && response.data
    const error = new Error((body && (body.msg || body.message)) || e.message || '批次计划请求失败')
    error.code = body && body.code != null ? body.code : response ? response.status : undefined
    error.hasServerResponse = !!response
    error.transportUnknown = !response
    if (response) error.definitive = codes.includes(error.code)
    throw error
  }
}
// 登记 POST /ai/agent/batch-plans：白名单 {transportVersion:2,requestId,workbookId,branchId,
// expectedDraftVersion,expectedBranchVersion,loadedRevision,overwrite,sheets:[{sheetId,startRow,startColumn,values}]}
export const registerBatchPlan = request => batchRequest('/batch-plans', request, 'post', BATCH_REGISTER_DEFINITIVE_CODES)
// 创建核实 POST /ai/agent/batch-plans/resolve-create：{transportVersion:2,requestId,workbookId,branchId,requestDigest}
export const resolveBatchPlanCreation = query => batchRequest('/batch-plans/resolve-create', query, 'post')
export const getBatchPlan = planId => batchRequest('/batch-plans/' + encodeURIComponent(planId), null, 'get')
export const listBatchPlans = (workbookId, branchId, page = 1, pageSize = 20) =>
  batchRequest('/batch-plans?workbookId=' + encodeURIComponent(workbookId) + '&branchId=' + encodeURIComponent(branchId) + '&page=' + encodeURIComponent(page) + '&pageSize=' + encodeURIComponent(pageSize), null, 'get')
// 续派 POST /ai/agent/batch-plans/{planId}/sheets/{sheetIndex}：仅版本三元组 {transportVersion:2,
// expectedDraftVersion,expectedBranchVersion,loadedRevision}
export const continueBatchPlanSheet = (planId, sheetIndex, versions) =>
  batchRequest('/batch-plans/' + encodeURIComponent(planId) + '/sheets/' + encodeURIComponent(sheetIndex), Object.assign({ transportVersion: 2 }, versions), 'post')
// 整计划取消 POST /ai/agent/batch-plans/{planId}/cancel：{transportVersion:2}
export const cancelBatchPlan = planId => batchRequest('/batch-plans/' + encodeURIComponent(planId) + '/cancel', { transportVersion: 2 }, 'post')
// 逐批领取 POST /ai/agent/effects/{effectId}/batches/{batchIndex}/claim：{transportVersion:2,fencingToken}
export const claimBatch = (effectId, batchIndex, fencingToken) =>
  batchRequest('/effects/' + encodeURIComponent(effectId) + '/batches/' + encodeURIComponent(batchIndex) + '/claim', { transportVersion: 2, fencingToken }, 'post')
// 逐批回执 POST /ai/agent/effects/{effectId}/batches/{batchIndex}/receipt：白名单载荷
export const submitBatchReceipt = (effectId, batchIndex, receipt) =>
  batchRequest('/effects/' + encodeURIComponent(effectId) + '/batches/' + encodeURIComponent(batchIndex) + '/receipt', receipt, 'post')
