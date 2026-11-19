// 内容占用纯逻辑（TASK-CMP-UX-IMPORT-02 §5.1 / §5.2）。
// 无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require。
//
// 核心口径（与 Java 端 CmpRequirementUsageService 一致，前端只做**辅助灰显**，
// 最终以服务端锁内校验为准）：
//   占用键 = documentId + 完整 resultIdentity(jobId, attemptNo, manifestSha256) + blockId
// 注意：相同文字、相同标题、相同 assetId **不是**占用键；不同文档/结果版本互不污染。
'use strict'

/** 从 content-usage 响应构建 blockId → 所有者 的映射。 */
function buildUsageIndex (usage) {
  const index = Object.create(null)
  const src = usage && Array.isArray(usage.blocks) ? usage.blocks : []
  for (let i = 0; i < src.length; i++) {
    const b = src[i]
    if (!b || !b.blockId) continue
    index[b.blockId] = {
      blockId: b.blockId,
      propertyIds: Array.isArray(b.propertyIds) ? b.propertyIds.slice() : [],
      valueIds: Array.isArray(b.valueIds) ? b.valueIds.slice() : []
    }
  }
  return index
}

/** 占用状态是否可用于灰显决策（不可核验时必须禁用"加入"）。 */
function isUsageUsable (usage) {
  if (!usage) return false
  // 复核 .cux3 P2-3：**截断**占用只覆盖部分已用块，不得据此给出"剩余可用"结论。
  // 与不可核验同等处理：前端禁用加入，服务端锁内另有独立拒绝。
  if (usage.truncated === true) return false
  return usage.verifiable === true
}

/** 某个 blockId 是否已被占用。 */
function isBlockUsed (index, blockId) {
  return !!(index && blockId && index[blockId])
}

/**
 * 章节在占用视角下的状态（§5.1 左侧树标记）。
 *
 * @returns {'available'|'used'|'partial'|'empty'}
 *   - empty：无直属块（提示"本章节无直属内容，可查看子章节"）
 *   - used：全部直属块都被占用（整体不可加入）
 *   - partial：部分直属块被占用（须明确提示，不得静默过滤）
 *   - available：无占用
 */
function sectionUsageState (directBlockIds, index) {
  const ids = Array.isArray(directBlockIds) ? directBlockIds : []
  if (ids.length === 0) return 'empty'
  let used = 0
  for (let i = 0; i < ids.length; i++) {
    if (isBlockUsed(index, ids[i])) used++
  }
  if (used === 0) return 'available'
  if (used === ids.length) return 'used'
  return 'partial'
}

/**
 * 章节能否加入右侧草稿（§5.1：含已占用块的章节**整体**不可加入）。
 * 首期以章节为提交单位，不在服务端悄悄过滤占用块——避免预览与保存不一致。
 */
function canAddSection (directBlockIds, index) {
  return sectionUsageState(directBlockIds, index) === 'available'
}

/**
 * 计算一组章节的合并块集合（按 blockId 去重，保持**文档顺序**而非点击顺序）。
 *
 * @param sections [{sectionId, order, directBlockIds}]
 * @returns {blockIds: string[], bySection: {sectionId: string[]}}
 */
function mergeSectionBlocks (sections) {
  const seen = Object.create(null)
  const blockIds = []
  const bySection = Object.create(null)
  const ordered = (sections || []).slice().sort(function (a, b) {
    return (a.order || 0) - (b.order || 0)
  })
  for (let i = 0; i < ordered.length; i++) {
    const s = ordered[i]
    const own = []
    const ids = Array.isArray(s.directBlockIds) ? s.directBlockIds : []
    for (let j = 0; j < ids.length; j++) {
      const id = ids[j]
      if (!id || seen[id]) continue
      seen[id] = true
      blockIds.push(id)
      own.push(id)
    }
    bySection[s.sectionId] = own
  }
  return { blockIds: blockIds, bySection: bySection }
}

/**
 * 草稿冲突检查（§5.1：父子交叉、重复点选最终按 blockId 合并；
 * 部分重叠必须明确提示，不能左右看似不同而保存后重复）。
 *
 * @returns {overlap: string[], withExisting: string[]}
 *   overlap = 与草稿中已有块重复的块；withExisting = 与已占用块重复的块
 */
function draftConflicts (candidateBlockIds, draftBlockIds, index) {
  const inDraft = Object.create(null)
  for (let i = 0; i < (draftBlockIds || []).length; i++) inDraft[draftBlockIds[i]] = true
  const overlap = []
  const withExisting = []
  const ids = Array.isArray(candidateBlockIds) ? candidateBlockIds : []
  for (let i = 0; i < ids.length; i++) {
    if (inDraft[ids[i]]) overlap.push(ids[i])
    if (isBlockUsed(index, ids[i])) withExisting.push(ids[i])
  }
  return { overlap: overlap, withExisting: withExisting }
}

/** 从 409 冲突响应中提取冲突块（供页面定位）。 */
function parseConflictBlocks (response) {
  const data = response && response.data
  if (!data || !Array.isArray(data.conflicts)) return []
  return data.conflicts.map(function (c) {
    return {
      blockId: c.blockId,
      propertyIds: Array.isArray(c.propertyIds) ? c.propertyIds.slice() : [],
      valueIds: Array.isArray(c.valueIds) ? c.valueIds.slice() : []
    }
  })
}

module.exports = {
  buildUsageIndex: buildUsageIndex,
  isUsageUsable: isUsageUsable,
  isBlockUsed: isBlockUsed,
  sectionUsageState: sectionUsageState,
  canAddSection: canAddSection,
  mergeSectionBlocks: mergeSectionBlocks,
  draftConflicts: draftConflicts,
  parseConflictBlocks: parseConflictBlocks
}
