// CMP 属性值请求装配 + 幂等键会话（纯逻辑，无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require）。
// 契约依据：CONTRACT.md §6 B1/B2（前端只允许传 propertyId/businessObjectId/sectionIds/
// includeDescendants + 可选 resultId，绝不传正文/资产位置）与 §6 A4（idempotencyKey 必填，
// 页面会话内生成一次、双击复用）。
// TASK-CMP-ITEMS-01：buildRequirementPayload 供正式 54 条目使用，businessObjectId 由服务端
// 按 documentId 派生，前端禁止发送（见文件尾）。
'use strict'

const ALLOWED_KEYS = Object.freeze(['propertyId', 'businessObjectId', 'sectionIds', 'includeDescendants', 'resultId'])
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._-]{8,128}$/

// 白名单过滤：任何 text/asset/bbox 等正文或资产位置字段都会被剔除（防御性，契约明令禁止）。
function buildPropertyPayload (input) {
  const src = input || {}
  const payload = {}
  for (const key of ALLOWED_KEYS) {
    if (src[key] !== undefined) payload[key] = src[key]
  }
  if (!payload.propertyId || typeof payload.propertyId !== 'string') {
    throw new Error('propertyId is required')
  }
  if (!payload.businessObjectId || typeof payload.businessObjectId !== 'string') {
    throw new Error('businessObjectId is required')
  }
  if (!Array.isArray(payload.sectionIds)) {
    throw new Error('sectionIds must be an array')
  }
  // 规范化：仅保留非空字符串并去重（保持首次出现顺序）
  const seen = new Set()
  payload.sectionIds = payload.sectionIds.filter(function (id) {
    if (typeof id !== 'string' || id.length === 0) return false
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  payload.includeDescendants = payload.includeDescendants === true
  return payload
}

// 页面会话级幂等键：第一次调用生成，后续（含双击/重试）复用同一键。
// rng 可注入以便测试；默认使用 Math.random。
function createIdempotencyKeySession (rng) {
  const rand = rng || Math.random
  let cached = null
  return {
    // R2-1 整改：若页面加载到"已有任务"（服务端已保存幂等键），必须复用该键，
    // 不能另生成新键——否则会绕开服务端的同键恢复，产生第二条 CMP 记录。
    adopt: function (existingKey) {
      if (typeof existingKey === 'string' && existingKey.length > 0) {
        cached = existingKey
      }
    },
    peek: function () { return cached },
    getKey: function () {
      if (cached === null) {
        const time = Date.now().toString(36)
        let random = ''
        for (let i = 0; i < 4; i++) {
          random += Math.floor(rand() * 0xffffffff).toString(36)
        }
        cached = ('cmp-' + time + '-' + random).replace(/[^A-Za-z0-9._-]/g, 'x')
        if (cached.length < 8) cached = (cached + 'xxxxxxxx').slice(0, 8)
        if (cached.length > 128) cached = cached.slice(0, 128)
      }
      return cached
    },
    peek: function () { return cached }
  }
}

// ---------------- 正式条目（TASK-CMP-ITEMS-01） ----------------

// 正式写入（preview/save）白名单：契约 CONTRACT.md §3.2/§6 明确
// "前端只允许传 propertyId、sectionIds、includeDescendants、resultIdentity"，
// businessObjectId 由服务端按路由 documentId 派生，前端**禁止**发送。
const REQUIREMENT_ALLOWED_KEYS = Object.freeze(['propertyId', 'sectionIds', 'includeDescendants', 'resultIdentity'])

// 装配正式条目请求体。与 buildPropertyPayload 的区别：
//   1. 显式拒绝 businessObjectId（误带即抛错，防止服务端 422 OBJECT_ID_MISMATCH）；
//   2. 要求完整 resultIdentity（jobId + attemptNo + manifestSha256，契约 §4 结果身份），
//      缺任一项即抛错——宁可前端拦住，也不让服务端 409/422 兜底。
// 任何 text/asset/bbox 等正文或资产位置字段仍被白名单剔除（契约明令禁止）。
function buildRequirementPayload (input) {
  const src = input || {}
  if (src.businessObjectId !== undefined) {
    throw new Error('businessObjectId must not be sent (server derives it from documentId)')
  }
  const payload = {}
  for (const key of REQUIREMENT_ALLOWED_KEYS) {
    if (src[key] !== undefined) payload[key] = src[key]
  }
  if (!payload.propertyId || typeof payload.propertyId !== 'string') {
    throw new Error('propertyId is required')
  }
  if (!Array.isArray(payload.sectionIds)) {
    throw new Error('sectionIds must be an array')
  }
  // 规范化：仅保留非空字符串并去重（保持首次出现顺序）
  const seen = new Set()
  payload.sectionIds = payload.sectionIds.filter(function (id) {
    if (typeof id !== 'string' || id.length === 0) return false
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  payload.includeDescendants = payload.includeDescendants === true
  const rid = payload.resultIdentity
  if (!rid || typeof rid !== 'object') {
    throw new Error('resultIdentity is required')
  }
  if (!rid.jobId || typeof rid.jobId !== 'string') {
    throw new Error('resultIdentity.jobId is required')
  }
  if (typeof rid.attemptNo !== 'number' || isNaN(rid.attemptNo)) {
    throw new Error('resultIdentity.attemptNo must be a number')
  }
  if (!rid.manifestSha256 || typeof rid.manifestSha256 !== 'string') {
    throw new Error('resultIdentity.manifestSha256 is required')
  }
  // cmpJobId 可选：按契约 §4 形状原样带回（非字符串则置 null）
  payload.resultIdentity = {
    jobId: rid.jobId,
    attemptNo: rid.attemptNo,
    manifestSha256: rid.manifestSha256,
    cmpJobId: (typeof rid.cmpJobId === 'string' && rid.cmpJobId.length > 0) ? rid.cmpJobId : null
  }
  return payload
}

module.exports = {
  ALLOWED_KEYS: ALLOWED_KEYS,
  IDEMPOTENCY_KEY_PATTERN: IDEMPOTENCY_KEY_PATTERN,
  buildPropertyPayload: buildPropertyPayload,
  createIdempotencyKeySession: createIdempotencyKeySession,
  REQUIREMENT_ALLOWED_KEYS: REQUIREMENT_ALLOWED_KEYS,
  buildRequirementPayload: buildRequirementPayload
}
