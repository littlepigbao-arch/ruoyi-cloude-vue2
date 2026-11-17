// 正式条目（TASK-CMP-ITEMS-01）：目录与概览的 API 适配 + 纯逻辑辅助。
//
// 目录**只有后端一个来源**（GET /v1/requirement-catalog），前端不维护 54 项常量。
// 本文件同时导出可被 Node 测试 require 的纯函数（状态映射、进度计算、结果身份比较）。
'use strict'

// 纯逻辑模块：**不直接依赖网络层**，便于 Node 逻辑测试 require。
// 网络调用位于 src/api/cmp/request.js（ESM），由 detail.vue 组合使用。

// ---------------------------------------------------------------- 纯逻辑

/** 条目状态文案与样式（待填充 / 已保存 / 来源版本待核对）。 */
const STATE_META = Object.freeze({
  EMPTY: { key: 'EMPTY', label: '待填充', type: 'info' },
  SAVED: { key: 'SAVED', label: '已保存', type: 'success' },
  SOURCE_VERSION_STALE: {
    key: 'SOURCE_VERSION_STALE',
    label: '来源版本待核对',
    type: 'warning'
  }
})

function stateMeta (state) {
  return STATE_META[state] || { key: 'UNKNOWN', label: '状态未知', type: 'danger' }
}

/**
 * 填充进度：“已保存 N/54”——明确是**填充进度**，不是合格率。
 * 只统计 SAVED（来源版本待核对的不算完成）。
 */
function progress (overview) {
  const groups = (overview && overview.groups) || []
  let total = 0
  let saved = 0
  let stale = 0
  let empty = 0
  groups.forEach(function (g) {
    (g.items || []).forEach(function (it) {
      total++
      if (it.state === 'SAVED') saved++
      else if (it.state === 'SOURCE_VERSION_STALE') stale++
      else empty++
    })
  })
  return {
    saved: saved,
    stale: stale,
    empty: empty,
    total: total,
    label: '已保存 ' + saved + '/' + total,
    isFillProgressNotQuality: true
  }
}

/**
 * 结果身份比较：jobId + attemptNo + manifestSha256 三者全等才算同一版本。
 * 仅比较 jobId 会把“同 job 不同 attempt”误判为同一版本。
 */
function sameResultIdentity (a, b) {
  if (!a || !b) return false
  return String(a.jobId || '') === String(b.jobId || '') &&
    String(a.attemptNo === 0 ? 0 : a.attemptNo || '') === String(b.attemptNo === 0 ? 0 : b.attemptNo || '') &&
    String(a.manifestSha256 || '').toLowerCase() === String(b.manifestSha256 || '').toLowerCase()
}

/** 由结构响应构造保存用的结果身份（缺失则返回 null，让服务端拒绝）。 */
function identityFromStructure (structureResponse) {
  const identity = structureResponse && structureResponse.resultIdentity
  if (!identity || !identity.jobId || identity.attemptNo === undefined ||
      identity.attemptNo === null || !identity.manifestSha256) {
    return null
  }
  return {
    jobId: identity.jobId,
    attemptNo: identity.attemptNo,
    manifestSha256: identity.manifestSha256,
    cmpJobId: identity.cmpJobId || null
  }
}

/**
 * 本地预判保存是否会发生版本冲突：页面浏览身份 vs 概览返回的当前身份。
 * 仅用于提前提示；最终以服务端 409 为准。
 */
function willConflictOnSave (browsedIdentity, currentIdentity) {
  if (!browsedIdentity || !currentIdentity) return false
  return !sameResultIdentity(browsedIdentity, currentIdentity)
}

/** 按分组组织条目（保持后端顺序），并给每条附上状态。 */
function groupItems (overview) {
  return ((overview && overview.groups) || []).map(function (g) {
    return {
      groupId: g.groupId,
      sourceCode: g.sourceCode,
      labelZh: g.labelZh,
      labelEn: g.labelEn,
      itemCount: g.itemCount,
      empty: (g.itemCount === 0),
      items: (g.items || []).map(function (it) {
        return Object.assign({}, it, { stateMeta: stateMeta(it.state) })
      })
    }
  })
}

/**
 * "仅有历史、未计完成"：概览条目带 latestValueId 但 state !== 'SAVED'。
 * 契约 §7：不得因"有一行历史记录"就计为完成——进度只看 state==='SAVED'，
 * 此 helper 供页面把这类条目单独标注出来（诚实展示，不参与计数）。
 */
function hasHistoryOnly (item) {
  return !!(item && item.latestValueId && item.state !== 'SAVED')
}

// ---------------------------------------------------------------- 目录校验

// 契约 §1.4 的分组条目数向量（9 组，含 A.7 空组）。
const EXPECTED_GROUP_COUNTS = Object.freeze([4, 1, 3, 15, 18, 4, 3, 0, 6])
const EXPECTED_GROUP_COUNT = 9
const EXPECTED_ITEM_COUNT = 54
const EXPECTED_SOURCE_MARKED = 13

function pad4 (n) {
  let s = String(n)
  while (s.length < 4) s = '0' + s
  return s
}

/**
 * 正式目录结构自检（契约 §1.4 的前端可核验子集；sourceSha256 相等性由服务端保证，
 * 前端不内嵌哈希值）。任一项不满足 → {ok:false, reason}，页面据此拒绝提供正式写入，
 * 绝不回落到演示属性或空目录。
 */
function validateCatalog (catalog) {
  const fail = function (reason) { return { ok: false, reason: reason } }
  if (!catalog || typeof catalog !== 'object') return fail('catalog missing')
  const groups = Array.isArray(catalog.groups) ? catalog.groups : []
  const items = Array.isArray(catalog.items) ? catalog.items : []
  if (groups.length !== EXPECTED_GROUP_COUNT) return fail('groupCount != 9 (' + groups.length + ')')
  if (items.length !== EXPECTED_ITEM_COUNT) return fail('itemCount != 54 (' + items.length + ')')
  const marked = items.filter(function (it) { return it && it.sourceMarked === true }).length
  if (marked !== EXPECTED_SOURCE_MARKED) return fail('sourceMarked != 13 (' + marked + ')')
  // propertyId 唯一且连续 CMP-REQ-0001..0054
  const ids = items.map(function (it) { return String((it && it.propertyId) || '') })
  const idSet = new Set(ids)
  if (idSet.size !== EXPECTED_ITEM_COUNT) return fail('propertyId not unique')
  for (let i = 1; i <= EXPECTED_ITEM_COUNT; i++) {
    if (!idSet.has('CMP-REQ-' + pad4(i))) return fail('propertyId not sequential at ' + i)
  }
  const groupIds = new Set(groups.map(function (g) { return g && g.groupId }))
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi] || {}
    if (!g.labelZh || !g.labelEn) return fail('group label empty: ' + g.groupId)
    const declared = typeof g.itemCount === 'number' ? g.itemCount : null
    if (declared !== EXPECTED_GROUP_COUNTS[gi]) {
      return fail('group itemCount mismatch at ' + g.groupId)
    }
  }
  for (let ii = 0; ii < items.length; ii++) {
    const it = items[ii] || {}
    if (!groupIds.has(it.groupId)) return fail('unknown groupId: ' + it.groupId + ' (' + it.propertyId + ')')
    if (!it.labelZh || !it.labelEn) return fail('label empty: ' + it.propertyId)
  }
  // 分组条目数向量（逐项核对，防止组声明与实际项不符）
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi] || {}
    const actual = items.filter(function (it) { return it && it.groupId === g.groupId }).length
    if (actual !== EXPECTED_GROUP_COUNTS[gi]) {
      return fail('group items mismatch at ' + g.groupId + ' (' + actual + ')')
    }
  }
  return { ok: true, catalogVersion: catalog.catalogVersion || null }
}

module.exports = {
  STATE_META,
  stateMeta,
  progress,
  sameResultIdentity,
  identityFromStructure,
  willConflictOnSave,
  groupItems,
  hasHistoryOnly,
  validateCatalog,
  EXPECTED_GROUP_COUNTS
}
