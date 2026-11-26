// CMP 填充工作台（TASK-CMP-FILL-WORKSPACE-07 FW05/FW06）纯逻辑。
//
// 唯一口径来源：fill-workspace-contract-v2.md（cmp-fill-workspace-v2）。
// V1.1：写入目标收敛为 **9 个 A. 顶层大类**（targetKind=GROUP）；
// 54 个小类只作归类说明与历史回查，fillable=false，不能建关联、不能保存。
//
// 本模块无 Vue / DOM / axios 依赖，可被 Node .cjs 测试直接 require。
//
// 关键纪律（本项目已踩过的坑，务必保持）：
//   - 覆盖计数与保存 payload **同源**：所有映射都按 propertyId / sectionId / blockId
//     建键，读取时也按同一种键查，绝不混用（如按 sectionId 建键却按 id 查）。
//   - 本地只算"草稿口径"覆盖；判定保存成功的依据只能是服务端回执 + fill-workspace 回读。
'use strict'

const CONTRACT_VERSION = 'cmp-fill-workspace-v2'

const TARGET_KIND = Object.freeze({ GROUP: 'GROUP', ITEM: 'ITEM' })
const ACTION = Object.freeze({ SET: 'SET', CLEAR: 'CLEAR' })

/** 可写目标 ID 形态（CMP-G01..CMP-G09）：前端最后一道防线，服务端仍为准。 */
const WRITABLE_TARGET_RE = /^CMP-G\d{2}$/

/** 计入覆盖分母的有效正文块类型（契约 §2.1）。 */
const VALID_BLOCK_TYPES = Object.freeze({ text: true, table: true, image: true })

const OPERATION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

// ---------------------------------------------------------------- 目标状态（契约 §9）

const TARGET_STATE_META = Object.freeze({
  UNLINKED: { key: 'UNLINKED', label: '未关联', type: 'info' },
  DRAFT: { key: 'DRAFT', label: '草稿（未保存）', type: 'warning' },
  SAVED: { key: 'SAVED', label: '已保存', type: 'success' },
  CLEARED: { key: 'CLEARED', label: '已清除', type: 'info' },
  STALE: { key: 'STALE', label: '来源版本待核对', type: 'warning' },
  CLEAR_DRAFT: { key: 'CLEAR_DRAFT', label: '待清除（未保存）', type: 'warning' },
  // V1.1：小类不是写入目标，只展示归类说明与历史回查
  HISTORY: { key: 'HISTORY', label: '归类说明（历史只读）', type: 'info' }
})

function targetStateMeta (state) {
  return TARGET_STATE_META[state] || { key: 'UNKNOWN', label: '状态未知', type: 'danger' }
}

// ---------------------------------------------------------------- 逐项保存状态（契约 §5.2）

const ITEM_STATUS = Object.freeze(['SAVED', 'UNCHANGED', 'CONFLICT', 'FAILED', 'UNKNOWN'])

const ITEM_STATUS_META = Object.freeze({
  SAVED: { key: 'SAVED', label: '已保存', type: 'success' },
  UNCHANGED: { key: 'UNCHANGED', label: '内容相同，未生成新版本', type: 'info' },
  CONFLICT: { key: 'CONFLICT', label: '版本冲突', type: 'warning' },
  FAILED: { key: 'FAILED', label: '保存失败', type: 'danger' },
  UNKNOWN: { key: 'UNKNOWN', label: '结果待核对', type: 'warning' }
})

function itemStatusMeta (status) {
  return ITEM_STATUS_META[status] || { key: 'UNKNOWN', label: '结果待核对', type: 'warning' }
}

// ---------------------------------------------------------------- 身份

/**
 * 工作台结果身份全等比较（契约 §3.1：jobId + attemptNo + manifestSha256 三者全等；
 * cmpJobId 双方都带时也必须一致）。
 */
function sameFillIdentity (a, b) {
  if (!a || !b) return false
  if (String(a.jobId || '') !== String(b.jobId || '')) return false
  const an = a.attemptNo === 0 ? 0 : (a.attemptNo || '')
  const bn = b.attemptNo === 0 ? 0 : (b.attemptNo || '')
  if (String(an) !== String(bn)) return false
  if (String(a.manifestSha256 || '').toLowerCase() !== String(b.manifestSha256 || '').toLowerCase()) return false
  if (a.cmpJobId && b.cmpJobId && String(a.cmpJobId) !== String(b.cmpJobId)) return false
  return true
}

/** 守卫键：文档 + 完整结果身份（迟到响应不得写入另一文档/另一结果）。 */
function workspaceKey (documentId, identity) {
  const id = identity || {}
  return [
    documentId || '',
    id.cmpJobId || '',
    id.jobId || '',
    id.attemptNo === undefined || id.attemptNo === null ? '' : String(id.attemptNo),
    id.manifestSha256 || ''
  ].join('|')
}

// ---------------------------------------------------------------- 正式树

/**
 * 前序展开正式树（大类 + 小类都在内），携带父目标与深度。
 * @returns [{node, propertyId, parentPropertyId, depth}]
 */
function flattenFormalTree (formalTree) {
  const out = []
  const walk = function (nodes, parentId, depth) {
    ;(nodes || []).forEach(function (n) {
      if (!n || !n.propertyId) return
      out.push({ node: n, propertyId: n.propertyId, parentPropertyId: parentId || null, depth: depth })
      walk(n.children, n.propertyId, depth + 1)
    })
  }
  walk(formalTree, null, 0)
  return out
}

/**
 * propertyId → 节点 的扁平索引。**建键与查找都用 propertyId**（同源纪律：
 * 计算属性按什么键建、就按什么键查）。
 */
function buildTargetIndex (formalTree) {
  const byId = Object.create(null)
  flattenFormalTree(formalTree).forEach(function (e) { byId[e.propertyId] = e.node })
  return byId
}

/**
 * 是否可写填充目标（V1.1 §3.1）：仅 9 个顶层大类。
 *
 * 判据以服务端 `fillable=true` 为准；同时要求 targetKind=GROUP 且 ID 形如 CMP-Gxx，
 * 三者任一不成立都不得建关联或保存（小类只展示说明）。
 */
function isFillableTarget (node) {
  return !!(node && node.fillable === true && node.targetKind === TARGET_KIND.GROUP &&
    WRITABLE_TARGET_RE.test(String(node.propertyId || '')))
}

/**
 * 从 fill-workspace 响应提取"已保存关联"快照（权威 saved 口径）。
 * 覆盖**全部可写目标**（含无值/已清除），键 = propertyId；小类历史值不进此结构。
 */
function associationsFromWorkspace (workspace) {
  const out = Object.create(null)
  flattenFormalTree(workspace && workspace.formalTree).forEach(function (e) {
    const n = e.node
    if (!isFillableTarget(n)) return
    const sel = n.selection || null
    out[n.propertyId] = {
      propertyId: n.propertyId,
      targetKind: n.targetKind || null,
      labelZh: n.labelZh || '',
      sourceCode: n.sourceCode || null,
      sectionIds: sel && Array.isArray(sel.sectionIds) ? sel.sectionIds.slice() : [],
      includeDescendants: sel ? sel.includeDescendants === true : true,
      versionNo: n.versionNo === undefined ? null : n.versionNo,
      valueId: n.valueId === undefined ? null : n.valueId,
      cleared: n.cleared === true,
      stale: n.stale === true,
      resultIdentity: sel && sel.resultIdentity ? sel.resultIdentity : null
    }
  })
  return out
}

/** 选择是否相同（章节集合 + 含子章节标志；顺序无关）。 */
function sameSelection (a, b) {
  if (!a || !b) return false
  const as = Array.isArray(a.sectionIds) ? a.sectionIds : []
  const bs = Array.isArray(b.sectionIds) ? b.sectionIds : []
  if (as.length !== bs.length) return false
  const set = Object.create(null)
  as.forEach(function (s) { set[s] = true })
  for (let i = 0; i < bs.length; i++) {
    if (!set[bs[i]]) return false
  }
  return (a.includeDescendants === true) === (b.includeDescendants === true)
}

/**
 * 目标展示状态（契约 §9）。localEntry 为页面草稿（{sectionIds, includeDescendants,
 * cleared, touched}），savedEntry 为 associationsFromWorkspace 的一行。
 * 草稿只有在**确实与保存值不同**时才显示"草稿"，避免"打开过"被误标。
 */
function targetStateOf (node, localEntry, savedEntry) {
  if (!node) return 'UNLINKED'
  // V1.1：小类不是写入目标，只有归类说明与历史回查（不得出现草稿/保存态）
  if (!isFillableTarget(node)) return 'HISTORY'
  const touched = !!(localEntry && localEntry.touched === true)
  if (touched && localEntry.cleared === true) return 'CLEAR_DRAFT'
  if (touched) {
    if (!savedEntry || savedEntry.cleared === true || !sameSelection(localEntry, savedEntry)) {
      return 'DRAFT'
    }
  }
  if (node.stale === true) return 'STALE'
  if (node.cleared === true) return 'CLEARED'
  if (node.versionNo !== null && node.versionNo !== undefined && node.selection) return 'SAVED'
  return 'UNLINKED'
}

/**
 * 小类归类说明（V1.1）：返回该小类所属大类的元数据，供右树展示
 * "小类 X 属于大类 Y（只读说明）"；不是小类返回 null。
 */
function classificationOf (node) {
  if (!node || node.targetKind !== TARGET_KIND.ITEM) return null
  if (!node.classification || typeof node.classification !== 'object') return null
  return node.classification
}

// ---------------------------------------------------------------- 源树与覆盖

/** 源章节树索引：byId / parentOf / order（文档顺序），键 = sectionId。 */
function buildSourceIndex (sourceTree) {
  const byId = Object.create(null)
  const parentOf = Object.create(null)
  const order = []
  const walk = function (nodes, parentId) {
    ;(nodes || []).forEach(function (n) {
      if (!n || !n.sectionId) return
      byId[n.sectionId] = n
      parentOf[n.sectionId] = parentId || null
      order.push(n.sectionId)
      walk(n.children, n.sectionId)
    })
  }
  walk(sourceTree, null)
  return { byId: byId, parentOf: parentOf, order: order }
}

/**
 * 展开一个章节的关联范围（契约 §1.2-4）：
 * includeDescendants=true 时按 children 递归（父章节无直属内容也可关联，
 * 内容来自后代）；false 时只取直属。返回按文档先序的 sectionId 列表。
 */
function expandSectionScope (index, sectionId, includeDescendants) {
  const out = []
  const root = index && index.byId ? index.byId[sectionId] : null
  if (!root) return out
  if (includeDescendants !== true) {
    out.push(sectionId)
    return out
  }
  const walk = function (n) {
    out.push(n.sectionId)
    ;(n.children || []).forEach(walk)
  }
  walk(root)
  return out
}

/**
 * 覆盖统计（契约 §2；本地草稿口径）。
 *
 * @param {Object} input
 *   - sourceTree   fill-workspace 的 sourceTree（章节层级）
 *   - blocks       已核验结构的 blocks（{blockId, sectionId, type, order, ...}）
 *   - associations [{propertyId, targetKind, labelZh, sourceCode, sectionIds, includeDescendants}]
 * @returns 与契约 Coverage 同形 + targetBlocks（每目标展开后的块集合，供共享判定）
 *
 * 同源纪律：denominator/owners/sectionBlocks 全部按 blockId/sectionId 建键，
 * 读取处用同一种键；unlinkedBlockIds 与 unlinkedBlocks 必然同数。
 */
function computeCoverage (input) {
  const src = input || {}
  const index = buildSourceIndex(src.sourceTree)
  const blocks = Array.isArray(src.blocks) ? src.blocks : []
  const associations = Array.isArray(src.associations) ? src.associations : []

  const sectionBlocks = Object.create(null)   // sectionId -> [blockId]（文档顺序）
  const denominator = Object.create(null)     // blockId -> order（有效正文块）
  const orderOf = Object.create(null)
  const blockSection = Object.create(null)    // blockId -> sectionId（与 denominator 同键空间）
  const unassignedBlockIds = []
  blocks.forEach(function (b, i) {
    if (!b || !b.blockId || !VALID_BLOCK_TYPES[b.type]) return
    const order = typeof b.order === 'number' ? b.order : i
    if (b.sectionId === null || b.sectionId === undefined || b.sectionId === '') {
      // 未归属块：不从分母删除，单列（契约 §2.4）
      unassignedBlockIds.push(b.blockId)
      return
    }
    denominator[b.blockId] = order
    orderOf[b.blockId] = order
    blockSection[b.blockId] = b.sectionId
    ;(sectionBlocks[b.sectionId] = sectionBlocks[b.sectionId] || []).push(b.blockId)
  })
  Object.keys(sectionBlocks).forEach(function (sid) {
    sectionBlocks[sid].sort(function (a, b) { return orderOf[a] - orderOf[b] })
  })

  const owners = Object.create(null)          // blockId -> [owner]
  const targetBlocks = Object.create(null)    // propertyId -> [blockId]
  associations.forEach(function (a) {
    if (!a || !a.propertyId) return
    // V1.1：只有 9 个大类参与覆盖/共享；小类历史值不进当前归属
    if (!WRITABLE_TARGET_RE.test(String(a.propertyId))) return
    const chosen = Object.create(null)
    ;(Array.isArray(a.sectionIds) ? a.sectionIds : []).forEach(function (sid) {
      expandSectionScope(index, sid, a.includeDescendants === true).forEach(function (id) {
        chosen[id] = true
      })
    })
    const seen = Object.create(null)
    const own = []
    Object.keys(chosen).forEach(function (sid) {
      ;(sectionBlocks[sid] || []).forEach(function (bid) {
        // denominator 是 Object.create(null)：无原型方法，必须走 Object.prototype
        if (seen[bid] || !Object.prototype.hasOwnProperty.call(denominator, bid)) return
        seen[bid] = true
        own.push(bid)
      })
    })
    own.sort(function (a, b) { return orderOf[a] - orderOf[b] })
    targetBlocks[a.propertyId] = own
    own.forEach(function (bid) {
      ;(owners[bid] = owners[bid] || []).push({
        propertyId: a.propertyId,
        targetKind: a.targetKind || null,
        labelZh: a.labelZh || '',
        sourceCode: a.sourceCode === undefined ? null : a.sourceCode
      })
    })
  })

  const totalBlocks = Object.keys(denominator).length
  const linkedBlockIds = Object.keys(owners)
  const unlinkedBlockIds = Object.keys(denominator).filter(function (bid) { return !owners[bid] })
  let sharedBlocks = 0
  linkedBlockIds.forEach(function (bid) {
    if (owners[bid].length >= 2) sharedBlocks++
  })
  return {
    totalBlocks: totalBlocks,
    linkedBlocks: linkedBlockIds.length,
    unlinkedBlocks: unlinkedBlockIds.length,
    sharedBlocks: sharedBlocks,
    unassignedBlocks: unassignedBlockIds.length,
    unassignedBlockIds: unassignedBlockIds,
    unlinkedBlockIds: unlinkedBlockIds,
    owners: owners,
    targetBlocks: targetBlocks,
    // blockId -> sectionId（与 denominator 同键空间）：sectionLinkState 按子树块归属判定。
    // 必须与 computeCoverage 共用同一份键空间，否则筛选会退化为"全部为空"。
    blockSection: blockSection,
    verifiable: true,
    truncated: false
  }
}

/**
 * 左树章节的关联状态（筛选口径）：
 *   empty    子树无任何有效块
 *   unlinked 子树有块但全部未关联
 *   partial  子树内同时存在已关联与未关联块
 *   shared   子树内存在被 ≥2 个目标引用的块
 *   linked   子树全部块已关联（且无共享）
 */
function sectionLinkState (sectionId, coverage, sourceIndex) {
  const index = sourceIndex || buildSourceIndex([])
  const cov = coverage || { owners: {} }
  const scope = expandSectionScope(index, sectionId, true)
  // 子树块集合：从 coverage 的 denominator 反查——这里用 owners/unlinked 两个键空间判定，
  // 与 computeCoverage 同一份键（blockId）。
  let total = 0
  let linked = 0
  let shared = 0
  const inScope = Object.create(null)
  scope.forEach(function (sid) { inScope[sid] = true })
  // 遍历 owners 与 unlinkedBlockIds 即覆盖了全部分母块（两者互补）
  Object.keys(cov.owners || {}).forEach(function (bid) {
    const b = (cov.blockSection || {})[bid]
    if (b === undefined) return
    if (!inScope[b]) return
    total++
    linked++
    if (cov.owners[bid].length >= 2) shared++
  })
  ;(cov.unlinkedBlockIds || []).forEach(function (bid) {
    const b = (cov.blockSection || {})[bid]
    if (b === undefined || !inScope[b]) return
    total++
  })
  if (total === 0) return 'empty'
  if (shared > 0) return 'shared'
  if (linked === 0) return 'unlinked'
  if (linked === total) return 'linked'
  return 'partial'
}

/**
 * 按筛选模式裁剪源树（全部 / 未关联 / 部分关联 / 共享）。
 * 保留命中节点的祖先链；'all' 原样返回。
 */
function filterSourceTree (nodes, mode, stateOf) {
  const list = nodes || []
  if (mode === 'all' || !mode) return list
  const match = function (node) {
    const st = stateOf(node)
    if (mode === 'unlinked') return st === 'unlinked'
    if (mode === 'partial') return st === 'partial'
    if (mode === 'shared') return st === 'shared'
    return true
  }
  const walk = function (ns) {
    const out = []
    ns.forEach(function (n) {
      const children = walk(n.children || [])
      if (match(n) || children.length > 0) {
        out.push(Object.assign({}, n, { children: children }))
      }
    })
    return out
  }
  return walk(list)
}

// ---------------------------------------------------------------- 目标汇总内容（契约 §4.2）

/**
 * 目标汇总内容的客户端防御性归并：服务端已承诺"同块只出现一次、按文档顺序、
 * 注明全部来源"，这里再兜一次——同 blockId 只保留首次出现的位置，owners 按
 * propertyId 去重合并，direct 任一为真即真；整体按 order 升序（缺 order 的排尾，
 * 保持原有相对顺序）。不猜测、不补造字段。
 */
function mergeTargetContentItems (items) {
  const list = Array.isArray(items) ? items : []
  const byId = Object.create(null)
  const merged = []
  const noId = []
  list.forEach(function (it) {
    if (!it || typeof it !== 'object') return
    const bid = it.blockId
    if (!bid) { noId.push(it); return }
    const cur = byId[bid]
    if (cur) {
      const seen = Object.create(null)
      cur.owners.forEach(function (o) { if (o && o.propertyId) seen[o.propertyId] = true })
      ;(Array.isArray(it.owners) ? it.owners : []).forEach(function (o) {
        if (o && o.propertyId && !seen[o.propertyId]) {
          seen[o.propertyId] = true
          cur.owners.push(o)
        }
      })
      if (it.direct === true) cur.direct = true
      return
    }
    const copy = Object.assign({}, it)
    copy.owners = Array.isArray(it.owners) ? it.owners.slice() : []
    byId[bid] = copy
    merged.push(copy)
  })
  merged.sort(function (a, b) {
    const ao = typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER
    const bo = typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER
    return ao - bo
  })
  return merged.concat(noId)
}

// ---------------------------------------------------------------- 批量保存（契约 §5）

/**
 * 本地草稿与已保存快照的差异 → 批量保存 targets。
 *
 * @param {Object} localAssoc  {pid: {sectionIds, includeDescendants, cleared, touched}}
 * @param {Object} savedAssoc  associationsFromWorkspace 的结果
 * @param {Object} opts        {order: [pid...], sharedByTarget: {pid: true}}
 * @returns [{propertyId, action, sectionIds?, includeDescendants?, expectedVersion,
 *            sharedReferences?, reason?}]
 *
 * 规则：
 *   - 显式清除且已有保存值 → CLEAR（expectedVersion = 保存 versionNo）；
 *   - 选择与保存值不同（或保存为清除行/无值）→ SET；expectedVersion = 读取整体结果时
 *     看到的 versionNo（含清除行的 versionNo），无已保存值时为 null；
 *   - 与保存值相同 → 不提交（同内容重试由服务端 UNCHANGED 兜底，客户端不制造噪声）；
 *   - sharedReferences 由草稿覆盖的共享判定给出（同文档同结果身份内与其它目标相交）。
 */
function diffSaveTargets (localAssoc, savedAssoc, opts) {
  const local = localAssoc || {}
  const saved = savedAssoc || {}
  const o = opts || {}
  const order = Array.isArray(o.order) && o.order.length > 0
    ? o.order
    : Object.keys(local)
  const shared = o.sharedByTarget || {}
  const out = []
  const seen = Object.create(null)
  order.forEach(function (pid) {
    if (seen[pid]) return
    seen[pid] = true
    // V1.1：小类不是写入目标——本地草稿理论上不会出现，出现也不提交（防御）
    if (!WRITABLE_TARGET_RE.test(String(pid))) return
    const loc = local[pid]
    if (!loc || loc.touched !== true) return
    const sav = saved[pid] || null
    if (loc.cleared === true) {
      // 清除一个从未保存过的目标 = 本地操作，无需提交
      if (!sav || sav.versionNo === null || sav.versionNo === undefined ||
          (sav.cleared === true && sav.sectionIds.length === 0)) {
        // 保存值已是清除行且无内容：再清除一次无意义
        if (sav && sav.cleared === true) return
        if (!sav || sav.versionNo === null || sav.versionNo === undefined) return
      }
      out.push({
        propertyId: pid,
        action: ACTION.CLEAR,
        expectedVersion: sav && sav.versionNo !== undefined ? sav.versionNo : null,
        reason: typeof loc.reason === 'string' && loc.reason ? loc.reason : undefined
      })
      return
    }
    const sectionIds = (Array.isArray(loc.sectionIds) ? loc.sectionIds : []).filter(Boolean)
    if (sectionIds.length === 0) return                    // 空选择不提交（UI 另行提示）
    if (sav && sav.cleared !== true && sameSelection(loc, sav)) return   // 未变化
    out.push({
      propertyId: pid,
      action: ACTION.SET,
      sectionIds: sectionIds,
      includeDescendants: loc.includeDescendants === true,
      expectedVersion: sav && sav.versionNo !== undefined ? sav.versionNo : null,
      sharedReferences: shared[pid] === true
    })
  })
  return out
}

/** 由草稿覆盖计算"哪些目标与其它目标共享块"（sharedReferences 声明依据）。 */
function sharedByTargetFromCoverage (coverage) {
  const out = Object.create(null)
  const cov = coverage || {}
  const owners = cov.owners || {}
  Object.keys(owners).forEach(function (bid) {
    const list = owners[bid]
    if (list.length < 2) return
    list.forEach(function (o) { if (o && o.propertyId) out[o.propertyId] = true })
  })
  return out
}

/**
 * 装配批量保存请求体（契约 §5.1）。任何不合法输入直接抛错——
 * 宁可前端拦住，也不把畸形请求发给服务端。
 */
function buildSaveRequest (input) {
  const src = input || {}
  if (!OPERATION_ID_RE.test(String(src.operationId || ''))) {
    throw new Error('operationId 必填，1-64 字符（A-Za-z0-9_-）')
  }
  const rid = src.resultIdentity
  if (!rid || typeof rid !== 'object') throw new Error('resultIdentity is required')
  if (!rid.jobId || typeof rid.jobId !== 'string') throw new Error('resultIdentity.jobId is required')
  if (typeof rid.attemptNo !== 'number' || isNaN(rid.attemptNo)) {
    throw new Error('resultIdentity.attemptNo must be a number')
  }
  if (!rid.manifestSha256 || typeof rid.manifestSha256 !== 'string') {
    throw new Error('resultIdentity.manifestSha256 is required')
  }
  const targets = Array.isArray(src.targets) ? src.targets : []
  if (targets.length < 1 || targets.length > 200) {
    throw new Error('targets 必须为 1-200 项')
  }
  const seen = Object.create(null)
  const outTargets = targets.map(function (t) {
    if (!t || !t.propertyId || typeof t.propertyId !== 'string') {
      throw new Error('target.propertyId is required')
    }
    // V1.1：只有 9 个大类是写入目标；小类 ID 必须在发请求前就被拦住
    if (!WRITABLE_TARGET_RE.test(t.propertyId)) {
      throw new Error('不是可写目标（仅 9 个 A. 大类）：' + t.propertyId)
    }
    if (seen[t.propertyId]) {
      throw new Error('同一 propertyId 重复出现：' + t.propertyId)
    }
    seen[t.propertyId] = true
    if (t.action !== ACTION.SET && t.action !== ACTION.CLEAR) {
      throw new Error('action 必须为 SET 或 CLEAR：' + t.propertyId)
    }
    const ev = t.expectedVersion
    if (ev !== null && ev !== undefined && (typeof ev !== 'number' || isNaN(ev))) {
      throw new Error('expectedVersion 必须为数字或 null：' + t.propertyId)
    }
    const out = {
      propertyId: t.propertyId,
      action: t.action,
      expectedVersion: ev === undefined ? null : ev
    }
    if (t.action === ACTION.SET) {
      const ids = []
      const idSeen = Object.create(null)
      ;(Array.isArray(t.sectionIds) ? t.sectionIds : []).forEach(function (sid) {
        if (typeof sid !== 'string' || !sid || idSeen[sid]) return
        idSeen[sid] = true
        ids.push(sid)
      })
      if (ids.length === 0) throw new Error('SET 必须携带非空 sectionIds：' + t.propertyId)
      out.sectionIds = ids
      out.includeDescendants = t.includeDescendants === true
      out.sharedReferences = t.sharedReferences === true
    } else if (typeof t.reason === 'string' && t.reason) {
      out.reason = t.reason
    }
    return out
  })
  return {
    operationId: String(src.operationId),
    resultIdentity: {
      cmpJobId: (typeof rid.cmpJobId === 'string' && rid.cmpJobId) ? rid.cmpJobId : null,
      jobId: rid.jobId,
      attemptNo: rid.attemptNo,
      manifestSha256: rid.manifestSha256
    },
    targets: outTargets
  }
}

/** operationId 会话：同一笔操作（双击/重试/响应丢失重发）复用同一 ID；结算后才换新。 */
function createOperationIdSession (rng) {
  const rand = rng || Math.random
  let cached = null
  // 单调序号 + 会话盐：complete() 后同一毫秒内立即换新也绝不得到相同 ID
  // （相同 ID 携带不同请求摘要会被服务端判 OPERATION_ID_REUSED 而拒绝）
  let counter = 0
  const salt = Math.floor(rand() * 0xffffffff).toString(36)
  return {
    peek: function () { return cached },
    adopt: function (key) {
      if (typeof key === 'string' && OPERATION_ID_RE.test(key)) cached = key
    },
    getKey: function () {
      if (cached === null) {
        let random = ''
        for (let i = 0; i < 4; i++) {
          random += Math.floor(rand() * 0xffffffff).toString(36)
        }
        counter += 1
        cached = ('fw-' + Date.now().toString(36) + '-' + salt + '-' + counter.toString(36) + '-' + random)
          .replace(/[^A-Za-z0-9_-]/g, 'x')
          .slice(0, 64)
      }
      return cached
    },
    /** 一笔操作拿到确定回执后调用：下一次操作换新 ID。 */
    complete: function () { cached = null }
  }
}

/** fill-workspace 响应结构校验（缺关键字段即不可用，不猜测）。 */
function validateWorkspace (data) {
  if (!data || typeof data !== 'object') return { ok: false, reason: '响应为空' }
  if (data.contractVersion !== CONTRACT_VERSION) {
    return { ok: false, reason: '契约版本不符：' + (data.contractVersion || '缺失') }
  }
  if (!Array.isArray(data.sourceTree)) return { ok: false, reason: '缺少 sourceTree' }
  if (!Array.isArray(data.formalTree)) return { ok: false, reason: '缺少 formalTree' }
  if (!data.coverage || typeof data.coverage !== 'object') return { ok: false, reason: '缺少 coverage' }
  if (!data.resultIdentity || !data.resultIdentity.jobId) return { ok: false, reason: '缺少 resultIdentity' }
  // V1.1：可写目标必须只有大类；出现非 CMP-G 的 targets 键说明契约不符
  const keys = Object.keys(data.targets || {})
  for (let i = 0; i < keys.length; i++) {
    if (!WRITABLE_TARGET_RE.test(keys[i])) {
      return { ok: false, reason: 'targets 含非可写目标：' + keys[i] }
    }
  }
  return { ok: true }
}

/** 批量保存响应结构校验：每项恰一个合法 status。 */
function validateSaveResponse (data) {
  if (!data || typeof data !== 'object') return { ok: false, reason: '响应为空' }
  if (typeof data.operationId !== 'string' || !data.operationId) {
    return { ok: false, reason: '响应缺少 operationId' }
  }
  if (!Array.isArray(data.items)) return { ok: false, reason: '响应缺少 items' }
  for (let i = 0; i < data.items.length; i++) {
    const it = data.items[i]
    if (!it || !it.propertyId) return { ok: false, reason: '第 ' + (i + 1) + ' 项缺少 propertyId' }
    if (ITEM_STATUS.indexOf(it.status) < 0) {
      return { ok: false, reason: '第 ' + (i + 1) + ' 项 status 非法：' + it.status }
    }
  }
  return { ok: true }
}

/** 汇总逐项状态计数（与服务端 summary 对账；缺 summary 时以实算为准）。 */
function summarizeItems (items) {
  const counts = { SAVED: 0, UNCHANGED: 0, CONFLICT: 0, FAILED: 0, UNKNOWN: 0 }
  ;(items || []).forEach(function (it) {
    if (it && counts[it.status] !== undefined) counts[it.status]++
  })
  return counts
}

/** 单项结果的人读说明（CONFLICT 必须给出期望/当前版本）。 */
function describeSaveItem (item) {
  if (!item) return ''
  if (item.status === 'CONFLICT') {
    return '期望版本 ' + (item.expectedVersion === null || item.expectedVersion === undefined ? '（无）' : item.expectedVersion) +
      '，当前版本 ' + (item.currentVersion === undefined ? '未知' : item.currentVersion) +
      (item.message ? '：' + item.message : '')
  }
  if (item.status === 'FAILED') {
    return (item.errorCode ? '[' + item.errorCode + '] ' : '') + (item.message || '保存失败')
  }
  if (item.status === 'UNKNOWN') {
    return item.message || '结果待核对：请查询回执或重发同一操作'
  }
  if (item.status === 'SAVED') {
    return 'versionNo=' + (item.versionNo === undefined ? '-' : item.versionNo) +
      (item.cleared ? '（已清除）' : '')
  }
  if (item.status === 'UNCHANGED') {
    return '内容与最新有效值相同（versionNo=' + (item.versionNo === undefined ? '-' : item.versionNo) + '）'
  }
  return ''
}

module.exports = {
  CONTRACT_VERSION: CONTRACT_VERSION,
  TARGET_KIND: TARGET_KIND,
  ACTION: ACTION,
  VALID_BLOCK_TYPES: VALID_BLOCK_TYPES,
  OPERATION_ID_RE: OPERATION_ID_RE,
  TARGET_STATE_META: TARGET_STATE_META,
  targetStateMeta: targetStateMeta,
  ITEM_STATUS: ITEM_STATUS,
  ITEM_STATUS_META: ITEM_STATUS_META,
  itemStatusMeta: itemStatusMeta,
  sameFillIdentity: sameFillIdentity,
  workspaceKey: workspaceKey,
  flattenFormalTree: flattenFormalTree,
  buildTargetIndex: buildTargetIndex,
  associationsFromWorkspace: associationsFromWorkspace,
  sameSelection: sameSelection,
  targetStateOf: targetStateOf,
  isFillableTarget: isFillableTarget,
  classificationOf: classificationOf,
  buildSourceIndex: buildSourceIndex,
  expandSectionScope: expandSectionScope,
  computeCoverage: computeCoverage,
  sectionLinkState: sectionLinkState,
  filterSourceTree: filterSourceTree,
  mergeTargetContentItems: mergeTargetContentItems,
  diffSaveTargets: diffSaveTargets,
  sharedByTargetFromCoverage: sharedByTargetFromCoverage,
  buildSaveRequest: buildSaveRequest,
  createOperationIdSession: createOperationIdSession,
  validateWorkspace: validateWorkspace,
  validateSaveResponse: validateSaveResponse,
  summarizeItems: summarizeItems,
  describeSaveItem: describeSaveItem
}
