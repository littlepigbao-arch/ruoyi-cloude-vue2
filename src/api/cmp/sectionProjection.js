// 章节树节点适配（TASK-CMP-UX-IMPORT-02 §4.2 / §5.1）。
//
// 复核 .cux3 P1-1：生产结构（detail.vue）把完整章节放在节点 `raw` 里，
// 顶层只有 id/label/children；而面板/弹窗按顶层 directBlockIds 读取，导致
// **所有真实章节都被当成"无直属内容"**。普通组件测试直接传顶层字段，
// 掩盖了这条真实数据链。
//
// 本模块是**唯一的节点适配入口**：无论上游给的是
//   - 原始 structure.sections（带 sectionId/directBlockIds/pageStart/order）
//   - detail.vue 的 {id, raw, label, children}
//   - 已投影过的 {id, label, directBlockIds, ...}
// 都归一成同一形状。**缺失元信息不得默认为"确实没内容"**：无法判定时
// 以 explicitMissing 标记，由调用方提示，而不是静默当空。
'use strict'

/**
 * 从任意形态的章节节点提取规范化信息。
 *
 * @returns {{id, label, number, title, pageStart, order, directBlockIds, childIds, explicitMissing}}
 */
function projectSectionNode (node) {
  if (!node) {
    return null
  }
  // 原始章节优先：node.raw 存在时以它为准（detail.vue 的形态）
  const raw = node.raw && typeof node.raw === 'object' ? node.raw : null
  const src = raw || node

  const id = pick(src.sectionId, node.id, src.id)
  const label = pick(node.label,
    src.sectionId ? joinLabel(src.number, src.title, src.sectionId) : null,
    joinLabel(src.number, src.title, id))

  const rawBlocks = firstArray(src.directBlockIds, node.directBlockIds)
  // 无法从任何来源取到 directBlockIds 数组时，标记"元信息缺失"，
  // 不把 undefined 当成"空内容"。
  const explicitMissing = rawBlocks === null

  return {
    id: id,
    label: label || id,
    number: src.number || null,
    title: src.title || null,
    pageStart: firstDefined(src.pageStart, node.pageStart),
    order: firstDefined(src.order, node.order, 0),
    directBlockIds: rawBlocks || [],
    explicitMissing: explicitMissing
  }
}

/**
 * 投影章节树。
 *
 * 兼容两种上游形态：
 *   1) 已是树（detail.vue 的 {id, raw, label, children}）；
 *   2) **扁平 structure.sections**（带 parentId）——此时按 parentId 自建层级，
 *      否则所有节点会被当成兄弟，父章节"含子章节"永远取不到后代（.cux3 P2-2）。
 */
function projectSectionTree (nodes) {
  const list = nodes || []
  // 判据：存在任何带 parentId 的原始章节且没有树形 children → 视为扁平表
  const looksFlat = list.length > 0 &&
    list.every(function (n) {
      return !Array.isArray(n.children) || n.children.length === 0
    }) &&
    list.some(function (n) {
      const raw = n.raw || n
      return raw && raw.parentId !== undefined
    })
  if (looksFlat) {
    return buildTreeFromFlat(list)
  }
  return list.map(function (n) {
    const p = projectSectionNode(n)
    return Object.assign(p, { children: projectSectionTree(n && n.children) })
  })
}

/** 由扁平章节表（含 parentId）构建投影后的树。 */
function buildTreeFromFlat (list) {
  const projected = list.map(function (n) { return projectSectionNode(n) })
  const byId = Object.create(null)
  const parentOf = Object.create(null)
  projected.forEach(function (p) { byId[p.id] = Object.assign({}, p, { children: [] }) })
  list.forEach(function (n, i) {
    const raw = n.raw || n
    parentOf[projected[i].id] = raw.parentId || null
  })
  const roots = []
  Object.keys(byId).forEach(function (id) {
    const parentId = parentOf[id]
    if (parentId && byId[parentId]) {
      byId[parentId].children.push(byId[id])
    } else {
      roots.push(byId[id])
    }
  })
  // 保持文档顺序
  const sortDeep = function (arr) {
    arr.sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
    arr.forEach(function (n) { sortDeep(n.children) })
  }
  sortDeep(roots)
  return roots
}

/** 按 id 索引扁平化（供占用/展开计算）。 */
function flattenSections (nodes) {
  const out = []
  const walk = function (list) {
    (list || []).forEach(function (n) {
      out.push(n)
      walk(n.children)
    })
  }
  walk(nodes)
  return out
}

/**
 * 显式展开后代（§5.1「含子章节」）。
 *
 * @param nodes 投影后的树
 * @param selectedIds 用户直接选中的章节 id
 * @param includeDescendants 是否展开
 * @returns {{sectionIds: string[], blockIds: string[], bySection: Object}}
 *   sectionIds 按文档顺序；blockIds 去重；bySection 记录每节贡献的块
 */
function resolveSectionSelection (nodes, selectedIds, includeDescendants) {
  const all = flattenSections(nodes)
  const byId = Object.create(null)
  all.forEach(function (n) { byId[n.id] = n })

  const chosen = Object.create(null)
  ;(selectedIds || []).forEach(function (id) {
    if (!byId[id]) return
    chosen[id] = true
    if (!includeDescendants) return
    // 显式展开：沿 children 递归加入后代。
    // 注意：**不能因为父章节直属块为空就停止**——空直属父章节的子章节正是
    // 「含子章节」要取到的内容（.cux3 P2-2 反例）。
    const walk = function (node) {
      (node.children || []).forEach(function (c) {
        chosen[c.id] = true
        walk(c)
      })
    }
    walk(byId[id])
  })

  const ordered = all.filter(function (n) { return chosen[n.id] })
    .sort(function (a, b) { return (a.order || 0) - (b.order || 0) })

  const seen = Object.create(null)
  const blockIds = []
  const bySection = Object.create(null)
  ordered.forEach(function (n) {
    const own = []
    ;(n.directBlockIds || []).forEach(function (b) {
      if (!b || seen[b]) return
      seen[b] = true
      blockIds.push(b)
      own.push(b)
    })
    bySection[n.id] = own
  })
  return {
    sectionIds: ordered.map(function (n) { return n.id }),
    blockIds: blockIds,
    bySection: bySection
  }
}

function pick () {
  for (let i = 0; i < arguments.length; i++) {
    const v = arguments[i]
    if (v !== undefined && v !== null && v !== '') return v
  }
  return null
}

function firstDefined () {
  for (let i = 0; i < arguments.length; i++) {
    const v = arguments[i]
    if (v !== undefined && v !== null) return v
  }
  return null
}

function firstArray () {
  for (let i = 0; i < arguments.length; i++) {
    if (Array.isArray(arguments[i])) return arguments[i].slice()
  }
  return null
}

function joinLabel (number, title, fallback) {
  const t = title || fallback
  if (!t) return null
  return (number ? number + ' ' : '') + t
}

module.exports = {
  projectSectionNode: projectSectionNode,
  projectSectionTree: projectSectionTree,
  flattenSections: flattenSections,
  resolveSectionSelection: resolveSectionSelection,
  // TASK-CMP-FILL-WORKSPACE-07：工作台左树复用同一套"编号 + 标题"拼接
  // （number 可能是空串或 "A.1" 等非数字形态，空编号只显示标题）。
  joinLabel: joinLabel
}
