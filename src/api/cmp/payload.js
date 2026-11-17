// CMP 属性值请求装配 + 幂等键会话（纯逻辑，无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require）。
// 契约依据：CONTRACT.md §6 B1/B2（前端只允许传 propertyId/businessObjectId/sectionIds/
// includeDescendants + 可选 resultId，绝不传正文/资产位置）与 §6 A4（idempotencyKey 必填，
// 页面会话内生成一次、双击复用）。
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

module.exports = {
  ALLOWED_KEYS: ALLOWED_KEYS,
  IDEMPOTENCY_KEY_PATTERN: IDEMPOTENCY_KEY_PATTERN,
  buildPropertyPayload: buildPropertyPayload,
  createIdempotencyKeySession: createIdempotencyKeySession
}
