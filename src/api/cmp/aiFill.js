// AI 填充（TASK-CMP-AI-FILL-05 T4）：请求负载、状态分类与套用草稿的纯逻辑。
//
// 本模块**不直接依赖网络层**，可被 Node 测试 require（与 requirements.js 同风格）。
// 职责边界：
//   - 只处理服务端 AI_FILLED / MANUAL_REQUIRED 两态的展示与草稿套用；
//     已有保存（SAVED）与人工草稿（MANUAL_DRAFT）由服务端给出且优先保留；
//   - 不做标题匹配、不推导占用——配对决定与占用判定都在服务端；
//   - 不写入任何正式值：套用草稿只改当前详情页会话内的章节选择。
'use strict'

/** 服务端四态（与 Java CmpAiFillMerge 一致）。 */
const AI_FILL_STATE = Object.freeze({
  SAVED: 'SAVED',
  MANUAL_DRAFT: 'MANUAL_DRAFT',
  AI_FILLED: 'AI_FILLED',
  MANUAL_REQUIRED: 'MANUAL_REQUIRED'
})

/** 展示文案与样式。 */
const AI_FILL_STATE_META = Object.freeze({
  SAVED: { key: 'SAVED', label: '已有保存', type: 'success', group: 'filled' },
  MANUAL_DRAFT: { key: 'MANUAL_DRAFT', label: '人工草稿', type: 'primary', group: 'filled' },
  AI_FILLED: { key: 'AI_FILLED', label: 'AI 已填充', type: 'success', group: 'filled' },
  MANUAL_REQUIRED: { key: 'MANUAL_REQUIRED', label: '待人工配对', type: 'warning', group: 'manual' }
})

/** 原因码文案（AI 推断与 CMP 查证分层）。 */
const AI_FILL_REASON_LABEL = Object.freeze({
  // AI 推断
  CLEAR_TITLE_MATCH: '标题明确匹配',
  AMBIGUOUS_TITLE: '标题存在歧义',
  NO_TITLE_MATCH: '无匹配标题',
  // CMP 查证
  EMPTY_SECTION: '章节无可取内容',
  CONTENT_CONFLICT: '内容冲突',
  NO_AI_DECISION: 'AI 未给出结论',
  MALFORMED_COMBINATION: 'AI 结论字段不规范',
  MALFORMED_DECISION: 'AI 结论格式非法',
  MALFORMED_MANUAL: 'AI 转人工结论不规范',
  UNKNOWN_SECTION: '引用章节不存在',
  UNKNOWN_PROPERTY: '引用条目不存在',
  DUPLICATE_DECISION: 'AI 对同一条目给出多个结论'
})

function stateMeta (state) {
  return AI_FILL_STATE_META[state] || {
    key: 'UNKNOWN', label: '状态未知', type: 'danger', group: 'manual'
  }
}

function reasonLabel (reasonCode) {
  if (!reasonCode) return ''
  return AI_FILL_REASON_LABEL[reasonCode] || reasonCode
}

/**
 * 构造预览请求体（只在浏览器侧组身份，不上传两棵树与业务原文）。
 *
 * @param {Object} p
 * @param {string} p.catalogVersion   服务端目录版本（来自 requirement-catalog 响应）
 * @param {Object} p.resultIdentity   当前浏览结构的身份（jobId/attemptNo/manifestSha256）
 * @param {Object} p.manualDrafts     {propertyId: [sectionId]} 当前会话内人工选择
 * @returns {Object} {catalogVersion, resultIdentity, manualDrafts}
 */
function buildPreviewPayload (p) {
  const payload = {
    catalogVersion: p && p.catalogVersion ? String(p.catalogVersion) : ''
  }
  // V1.1：AI 填充只有工作台模式——候选目标仅 9 个 A. 大类，服务端要求
  // sourceCoverage=true（旧逐条面板不传该字段会被服务端以 AI_FILL_WORKBENCH_ONLY 拒绝）。
  if (p && p.sourceCoverage === true) {
    payload.sourceCoverage = true
  }
  if (p && p.resultIdentity) {
    payload.resultIdentity = {
      jobId: p.resultIdentity.jobId || null,
      attemptNo: p.resultIdentity.attemptNo === undefined ? null : p.resultIdentity.attemptNo,
      manifestSha256: p.resultIdentity.manifestSha256 || null,
      cmpJobId: p.resultIdentity.cmpJobId || null
    }
  }
  const drafts = {}
  const src = (p && p.manualDrafts) || {}
  Object.keys(src).forEach(function (pid) {
    const secs = Array.isArray(src[pid]) ? src[pid].filter(Boolean) : []
    if (secs.length > 0) drafts[pid] = secs.slice()
  })
  payload.manualDrafts = drafts
  return payload
}

/**
 * 校验预览响应：缺 entries 或条数与目录不一致时视为不可用（不猜测）。
 * 服务端契约保证 entries 覆盖当前目录全部正式条目。
 */
function validatePreviewResponse (response, expectedTotal) {
  if (!response || typeof response !== 'object') {
    return { ok: false, reason: '响应为空' }
  }
  if (!Array.isArray(response.entries)) {
    return { ok: false, reason: '响应缺少条目列表' }
  }
  if (typeof expectedTotal === 'number' && expectedTotal > 0 &&
      response.entries.length !== expectedTotal) {
    return {
      ok: false,
      reason: '条目数与目录不一致（' + response.entries.length + '/' + expectedTotal + '）'
    }
  }
  return { ok: true }
}

/**
 * 按目录分组组织 AI 填充结果（保持目录顺序；每项附展示元信息）。
 *
 * @param {Object} catalog  requirement-catalog 响应（groups[].items[]）
 * @param {Object} preview  AI 填充预览响应（entries[]）
 * @returns {Array} [{groupId, labelZh, sourceCode, items:[{propertyId,labelZh,state,...}]}]
 */
function groupPreview (catalog, preview) {
  const byPid = {}
  ;((preview && preview.entries) || []).forEach(function (e) {
    if (e && e.propertyId) byPid[e.propertyId] = e
  })
  // 目录接口的 groups[] **不含 items 子数组**（条目在顶层 items[]，按 groupId 关联）。
  // 同时兼容两种形态：groups[].items 存在则用它，否则从顶层 items[] 按 groupId 分组。
  const itemsByGroup = {}
  ;((catalog && catalog.items) || []).forEach(function (it) {
    if (!it || !it.groupId) return
    ;(itemsByGroup[it.groupId] = itemsByGroup[it.groupId] || []).push(it)
  })
  const groups = ((catalog && catalog.groups) || []).map(function (g) {
    const groupItems = (g.items && g.items.length)
      ? g.items
      : (itemsByGroup[g.groupId] || []).slice().sort(function (a, b) {
        return (a.sortOrder || 0) - (b.sortOrder || 0)
      })
    const items = groupItems.map(function (it) {
      const e = byPid[it.propertyId]
      const state = e ? e.state : null
      return {
        propertyId: it.propertyId,
        labelZh: it.labelZh,
        sourceMarked: !!it.sourceMarked,
        state: state,
        stateMeta: stateMeta(state),
        sectionIds: (e && e.sectionIds) || [],
        sectionNumbers: (e && e.sectionNumbers) || [],
        sectionPages: (e && e.sectionPages) || [],
        reasonCode: (e && e.reasonCode) || '',
        reasonLayer: (e && e.reasonLayer) || '',
        reasonLabel: reasonLabel(e && e.reasonCode),
        reasonDetail: (e && e.reasonDetail) || ''
      }
    })
    return {
      groupId: g.groupId,
      sourceCode: g.sourceCode,
      labelZh: g.labelZh,
      items: items
    }
  })
  return groups
}

/**
 * 汇总各态数量（互斥四态，合计 = 当前目录正式条目数）。
 * AI 已填充与正式保存分别统计（不混算）。
 */
function summarize (groups) {
  const counts = { SAVED: 0, MANUAL_DRAFT: 0, AI_FILLED: 0, MANUAL_REQUIRED: 0 }
  let total = 0
  ;(groups || []).forEach(function (g) {
    (g.items || []).forEach(function (it) {
      total++
      if (counts[it.state] !== undefined) counts[it.state]++
    })
  })
  counts.total = total
  return counts
}

/**
 * 筛选：'all' 全部 / 'manual' 仅待人工配对。
 * 分组内无匹配项时整组省略（避免空分类噪声）。
 */
function filterGroups (groups, mode) {
  if (mode !== 'manual') return groups || []
  return (groups || []).map(function (g) {
    return Object.assign({}, g, {
      items: (g.items || []).filter(function (it) {
        return it.state === AI_FILL_STATE.MANUAL_REQUIRED
      })
    })
  }).filter(function (g) { return g.items.length > 0 })
}

/**
 * 只允许套用可预览的 AI 草稿：AI_FILLED 且来源章节非空。
 * 已有保存/人工草稿/待人工一律不套用（S 保存与人工编辑优先）。
 */
function isApplicable (item) {
  return !!item && item.state === AI_FILL_STATE.AI_FILLED &&
    Array.isArray(item.sectionIds) && item.sectionIds.length > 0
}

/**
 * 从响应中提取可套用的草稿映射 {propertyId: sectionIds}。
 */
function draftsFromPreview (preview) {
  const out = {}
  ;((preview && preview.entries) || []).forEach(function (e) {
    if (e && isApplicable(e)) out[e.propertyId] = e.sectionIds.slice()
  })
  return out
}

/**
 * 身份键：用于"迟到响应不得写入另一文档/另一结果"的守卫。
 * 文档切换或结果身份变化都会得到不同键。
 */
function identityKey (documentId, identity) {
  if (!identity) return ''
  return [
    documentId || '',
    identity.jobId || '',
    identity.attemptNo === undefined || identity.attemptNo === null ? '' : String(identity.attemptNo),
    identity.manifestSha256 || ''
  ].join('|')
}

module.exports = {
  AI_FILL_STATE: AI_FILL_STATE,
  AI_FILL_STATE_META: AI_FILL_STATE_META,
  stateMeta: stateMeta,
  reasonLabel: reasonLabel,
  buildPreviewPayload: buildPreviewPayload,
  validatePreviewResponse: validatePreviewResponse,
  groupPreview: groupPreview,
  summarize: summarize,
  filterGroups: filterGroups,
  isApplicable: isApplicable,
  draftsFromPreview: draftsFromPreview,
  identityKey: identityKey
}
