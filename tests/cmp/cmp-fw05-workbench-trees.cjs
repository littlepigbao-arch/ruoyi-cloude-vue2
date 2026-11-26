// TASK-CMP-FILL-WORKSPACE-07 FW05：工作台双树纯逻辑回归。
//
// 覆盖（对应任务书 C-1）：
//   1. 目标索引按 propertyId 建键（GROUP 与 ITEM 同空间，建键/查找同口径）
//   2. 附录根 number 为空串：排序一律按文档先序（order），绝不 parseInt(number)
//   3. 覆盖四数对账：linked + unlinked == total；shared ⊆ linked；未归属不进分母
//   4. **blockSection 必须随 computeCoverage 返回**（回归守卫：曾漏 return 导致
//      sectionLinkState 恒判 empty、左树筛选全废）
//   5. sectionLinkState 五态（empty/unlinked/partial/shared/linked）与四种筛选
//   6. targetStateOf 六态（含 CLEAR_DRAFT）与 V1.1 小类 HISTORY（归类说明）
//   7. V1.1 写入目标只有 CMP-Gxx：小类不可填充、不进覆盖、不进保存请求
'use strict'
const path = require('path')
const assert = require('assert')

const fw = require(path.resolve(__dirname, '../../src/api/cmp/fillWorkspace'))

let passed = 0
let failures = 0
const queue = []
function test (name, fn) { queue.push({ name: name, fn: fn }) }

// 复核 .cux5 R5-2：未处理的异步拒绝必须计入失败并最终非零退出。
const unhandled = []
process.on('unhandledRejection', function (e) { unhandled.push(e) })
process.on('uncaughtException', function (e) { unhandled.push(e) })

// ---------------------------------------------------------------- 合成夹具（契约 §4 形状）

// 源树：S010 无直属块（内容来自后代，AC05）；S020 附录根 number 为空串。
const SOURCE_TREE = [
  { sectionId: 'S001', number: '1', title: '范围', parentId: null, level: 1, headingPage: 1,
    directBlockCount: 2, subtreeBlockCount: 2, children: [] },
  { sectionId: 'S010', number: '8', title: '供应商管理', parentId: null, level: 1, headingPage: 18,
    directBlockCount: 0, subtreeBlockCount: 4, children: [
      { sectionId: 'S012', number: '8.1', title: '供应商构型基线', parentId: 'S010', level: 2, headingPage: 18,
        directBlockCount: 2, subtreeBlockCount: 2, children: [] },
      { sectionId: 'S019', number: '8.2', title: '供应商评审', parentId: 'S010', level: 2, headingPage: 21,
        directBlockCount: 2, subtreeBlockCount: 2, children: [] }
    ] },
  { sectionId: 'S020', number: '', title: '附录', parentId: null, level: 1, headingPage: 30,
    directBlockCount: 0, subtreeBlockCount: 1, children: [
      { sectionId: 'S021', number: '', title: '附录 A 术语', parentId: 'S020', level: 2, headingPage: 30,
        directBlockCount: 1, subtreeBlockCount: 1, children: [] }
    ] },
  { sectionId: 'S030', number: '9', title: '空章节', parentId: null, level: 1, headingPage: 40,
    directBlockCount: 0, subtreeBlockCount: 0, children: [] }
]

const BLOCKS = [
  { blockId: 'B001', sectionId: 'S001', type: 'text', order: 0, page: 1, text: '范围正文' },
  { blockId: 'B002', sectionId: 'S001', type: 'table', order: 1, page: 1, rows: [['a']] },
  { blockId: 'B007', sectionId: 'S012', type: 'text', order: 30, page: 18, text: '基线要求' },
  { blockId: 'B008', sectionId: 'S012', type: 'image', order: 31, page: 18, assetId: 'IM1' },
  { blockId: 'B009', sectionId: 'S019', type: 'text', order: 32, page: 21, text: '评审要求' },
  { blockId: 'B010', sectionId: 'S019', type: 'text', order: 33, page: 21, text: '评审记录' },
  { blockId: 'B011', sectionId: 'S021', type: 'text', order: 40, page: 30, text: '术语表' },
  // 未归属块：不进分母，单列
  { blockId: 'B099', sectionId: null, type: 'text', order: 99, page: 41, text: '未归属' },
  // 非有效正文块类型：不计入分母
  { blockId: 'B100', sectionId: 'S001', type: 'page_render', order: 100, page: 1 }
]

const IDENTITY = { cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }

function sel (sectionIds) {
  return { sectionIds: sectionIds, resolvedSectionIds: sectionIds, includeDescendants: true, resultIdentity: IDENTITY }
}

const FORMAL_TREE = [
  { propertyId: 'CMP-G09', targetKind: 'GROUP', fillable: true, sourceCode: 'A.8', labelZh: 'A.8 次级供应商构型管理',
    versionNo: 2, valueId: 1201, selection: sel(['S010']), itemCount: 4, cleared: false, stale: false,
    children: [
      { propertyId: 'CMP-REQ-0051', targetKind: 'ITEM', fillable: false, legacy: true, groupId: 'CMP-G09',
        sourceCode: 'A.8', labelZh: '供应商构型基线评审',
        classification: { groupId: 'CMP-G09', propertyId: 'CMP-REQ-0051', sourceCode: 'A.8',
          labelZh: '供应商构型基线评审', labelEn: 'Baseline review', targetKind: 'ITEM' },
        versionNo: 1, valueId: 1202, selection: sel(['S012']), itemCount: 2, cleared: false, stale: false, children: [] },
      { propertyId: 'CMP-REQ-0052', targetKind: 'ITEM', fillable: false, legacy: true, groupId: 'CMP-G09',
        sourceCode: 'A.8', labelZh: '供应商年度审核',
        classification: { groupId: 'CMP-G09', propertyId: 'CMP-REQ-0052', sourceCode: 'A.8',
          labelZh: '供应商年度审核', labelEn: 'Annual audit', targetKind: 'ITEM' },
        versionNo: null, valueId: null, selection: null, itemCount: 0, cleared: false, stale: false, children: [] }
    ] },
  { propertyId: 'CMP-G05', targetKind: 'GROUP', fillable: true, sourceCode: 'A.5', labelZh: 'A.5 构型控制',
    versionNo: null, valueId: null, selection: null, itemCount: 0, cleared: false, stale: false,
    children: [
      { propertyId: 'CMP-REQ-0033', targetKind: 'ITEM', fillable: false, legacy: true, groupId: 'CMP-G05',
        sourceCode: 'A.5', labelZh: '变更影响分析',
        classification: { groupId: 'CMP-G05', propertyId: 'CMP-REQ-0033', sourceCode: 'A.5',
          labelZh: '变更影响分析', labelEn: 'Change impact', targetKind: 'ITEM' },
        versionNo: null, valueId: null, selection: null, itemCount: 0, cleared: false, stale: false, children: [] }
    ] }
]

function workspace () {
  return {
    contractVersion: 'cmp-fill-workspace-v2',
    documentId: 'doc-t1',
    catalogVersion: 'cmp-requirements-v1',
    resultIdentity: IDENTITY,
    sourceTree: SOURCE_TREE,
    formalTree: FORMAL_TREE,
    coverage: { totalBlocks: 7, linkedBlocks: 4, unlinkedBlocks: 3, sharedBlocks: 2,
      unassignedBlocks: 1, unassignedBlockIds: ['B099'], unlinkedBlockIds: ['B001', 'B002', 'B011'],
      owners: {}, verifiable: true, truncated: false },
    targets: {},
    generatedFrom: 'LATEST_SAVED'
  }
}

// ---------------------------------------------------------------- 用例

test('目标索引按 propertyId 建键：GROUP 与 ITEM 同空间可查', function () {
  const idx = fw.buildTargetIndex(FORMAL_TREE)
  assert.ok(idx['CMP-G09'], '大类 CMP-G09 必须可查')
  assert.strictEqual(idx['CMP-G09'].targetKind, 'GROUP')
  assert.ok(idx['CMP-REQ-0051'], '小类 CMP-REQ-0051 必须可查')
  assert.strictEqual(idx['CMP-REQ-0051'].targetKind, 'ITEM')
  // 建键口径 = propertyId：按 sourceCode/labelZh 查不到（同源纪律）
  assert.strictEqual(idx['A.8'], undefined, '不得按 sourceCode 建键')
  assert.strictEqual(idx['供应商构型基线评审'], undefined, '不得按 labelZh 建键')
})

test('flattenFormalTree 前序展开并携带父目标与深度', function () {
  const flat = fw.flattenFormalTree(FORMAL_TREE)
  assert.deepStrictEqual(flat.map(function (e) { return e.propertyId }),
    ['CMP-G09', 'CMP-REQ-0051', 'CMP-REQ-0052', 'CMP-G05', 'CMP-REQ-0033'])
  const child = flat[1]
  assert.strictEqual(child.parentPropertyId, 'CMP-G09')
  assert.strictEqual(child.depth, 1)
  assert.strictEqual(flat[0].parentPropertyId, null)
})

test('附录 number 为空串：排序按文档先序，绝不 parseInt(number)', function () {
  const idx = fw.buildSourceIndex(SOURCE_TREE)
  // 先序展开顺序 = 树给定顺序；parseInt('') = NaN 会把附录排飞，这里必须钉死
  assert.deepStrictEqual(idx.order, ['S001', 'S010', 'S012', 'S019', 'S020', 'S021', 'S030'])
  assert.strictEqual(idx.byId.S020.number, '', '附录根 number 就是空串')
  // 父章节无直属内容也可展开（AC05）：S020 无直属块，includeDescendants 取到 S021
  assert.deepStrictEqual(fw.expandSectionScope(idx, 'S020', true), ['S020', 'S021'])
  assert.deepStrictEqual(fw.expandSectionScope(idx, 'S020', false), ['S020'], '不含后代时只取直属')
})

test('覆盖四数对账 + blockSection 必须随 computeCoverage 返回（回归守卫）', function () {
  const cov = fw.computeCoverage({
    sourceTree: SOURCE_TREE,
    blocks: BLOCKS,
    associations: [
      { propertyId: 'CMP-G09', targetKind: 'GROUP', labelZh: 'A.8', sourceCode: 'A.8',
        sectionIds: ['S010'], includeDescendants: true },
      { propertyId: 'CMP-G05', targetKind: 'GROUP', labelZh: 'A.5', sourceCode: 'A.5',
        sectionIds: ['S012'], includeDescendants: true }
    ]
  })
  // 分母：7 个有效块（B099 未归属、B100 非正文类型均不进分母）
  assert.strictEqual(cov.totalBlocks, 7)
  // G09 展开 S010 子树 = B007..B010；REQ-0051 = B007,B008 → 并集 4 块
  assert.strictEqual(cov.linkedBlocks, 4)
  assert.strictEqual(cov.unlinkedBlocks, 3)
  assert.strictEqual(cov.linkedBlocks + cov.unlinkedBlocks, cov.totalBlocks, 'linked+unlinked==total（AC11）')
  // B007/B008 被两个目标引用 → shared=2，且 shared ⊆ linked
  assert.strictEqual(cov.sharedBlocks, 2)
  assert.ok(cov.sharedBlocks <= cov.linkedBlocks, 'shared ⊆ linked')
  // 未归属块单列，不进分母
  assert.strictEqual(cov.unassignedBlocks, 1)
  assert.deepStrictEqual(cov.unassignedBlockIds, ['B099'])
  // **blockSection 必须存在**：曾漏 return 导致 sectionLinkState 恒 empty、筛选全废
  assert.ok(cov.blockSection, 'computeCoverage 必须返回 blockSection')
  assert.strictEqual(cov.blockSection.B007, 'S012')
  assert.strictEqual(cov.blockSection.B011, 'S021')
  assert.strictEqual(cov.blockSection.B099, undefined, '未归属块不在 blockSection（与 denominator 同键空间）')
  // owners 只覆盖已关联块，且列出全部来源
  const owners = cov.owners.B007
  assert.strictEqual(owners.length, 2)
  assert.deepStrictEqual(owners.map(function (o) { return o.propertyId }).sort(),
    ['CMP-G05', 'CMP-G09'])
  assert.strictEqual(cov.owners.B001, undefined, '未关联块无 owners')
  // 每目标展开后的块集合（共享判定依据）
  assert.deepStrictEqual(cov.targetBlocks['CMP-G05'], ['B007', 'B008'])
  assert.deepStrictEqual(cov.targetBlocks['CMP-G09'], ['B007', 'B008', 'B009', 'B010'])
})

test('sectionLinkState 五态：empty/unlinked/partial/shared/linked', function () {
  const idx = fw.buildSourceIndex(SOURCE_TREE)
  const mk = function (associations) {
    return fw.computeCoverage({ sourceTree: SOURCE_TREE, blocks: BLOCKS, associations: associations })
  }
  // empty：S030 子树无任何有效块
  assert.strictEqual(fw.sectionLinkState('S030', mk([]), idx), 'empty')
  // unlinked：S001 有块但无关联
  assert.strictEqual(fw.sectionLinkState('S001', mk([]), idx), 'unlinked')
  // partial：只关联 S012 → S010 子树内已关联(B007,B008)与未关联(B009,B010)并存
  const partial = mk([{ propertyId: 'CMP-G05', sectionIds: ['S012'], includeDescendants: true }])
  assert.strictEqual(fw.sectionLinkState('S010', partial, idx), 'partial')
  // shared：G09 + REQ-0051 共享 B007/B008
  const shared = mk([
    { propertyId: 'CMP-G09', sectionIds: ['S010'], includeDescendants: true },
    { propertyId: 'CMP-G05', sectionIds: ['S012'], includeDescendants: true }
  ])
  assert.strictEqual(fw.sectionLinkState('S012', shared, idx), 'shared')
  // linked：两个不相交关联覆盖 S010 全部块且无共享
  const linked = mk([
    { propertyId: 'CMP-G05', sectionIds: ['S012'], includeDescendants: true },
    { propertyId: 'CMP-G01', sectionIds: ['S019'], includeDescendants: true }
  ])
  assert.strictEqual(fw.sectionLinkState('S010', linked, idx), 'linked')
})

test('filterSourceTree 四种筛选：命中节点保留祖先链，all 原样返回', function () {
  const idx = fw.buildSourceIndex(SOURCE_TREE)
  const cov = fw.computeCoverage({
    sourceTree: SOURCE_TREE,
    blocks: BLOCKS,
    associations: [
      { propertyId: 'CMP-G09', sectionIds: ['S010'], includeDescendants: true },
      { propertyId: 'CMP-G05', sectionIds: ['S012'], includeDescendants: true }
    ]
  })
  const stateOf = function (node) { return fw.sectionLinkState(node.sectionId, cov, idx) }
  // all：原样（引用相等，未裁剪）
  assert.strictEqual(fw.filterSourceTree(SOURCE_TREE, 'all', stateOf), SOURCE_TREE)
  // shared：S012 命中，祖先 S010 保留；S001/S020/S030 不出现
  const shared = fw.filterSourceTree(SOURCE_TREE, 'shared', stateOf)
  assert.deepStrictEqual(shared.map(function (n) { return n.sectionId }), ['S010'])
  assert.deepStrictEqual(shared[0].children.map(function (n) { return n.sectionId }), ['S012'])
  // unlinked：S001 与 S021（S020 因子命中保留）
  const unlinked = fw.filterSourceTree(SOURCE_TREE, 'unlinked', stateOf)
  assert.deepStrictEqual(unlinked.map(function (n) { return n.sectionId }), ['S001', 'S020'])
  assert.deepStrictEqual(unlinked[1].children.map(function (n) { return n.sectionId }), ['S021'])
  // partial：当前覆盖下无 partial 节点（S010 全 linked 且含 shared → shared）
  const partial = fw.filterSourceTree(SOURCE_TREE, 'partial', stateOf)
  assert.deepStrictEqual(partial, [])
})

test('targetStateOf 六态（大类）+ V1.1 小类恒为 HISTORY', function () {
  const saved = fw.associationsFromWorkspace(workspace())
  const byId = fw.buildTargetIndex(FORMAL_TREE)
  // SAVED：大类有保存值且非清除非过期
  assert.strictEqual(fw.targetStateOf(byId['CMP-G09'], null, saved['CMP-G09']), 'SAVED')
  // UNLINKED：无保存值无草稿
  assert.strictEqual(fw.targetStateOf(byId['CMP-G05'], null, saved['CMP-G05']), 'UNLINKED')
  // DRAFT：草稿与保存值不同
  const draft = { sectionIds: ['S019'], includeDescendants: true, cleared: false, touched: true }
  assert.strictEqual(fw.targetStateOf(byId['CMP-G09'], draft, saved['CMP-G09']), 'DRAFT')
  // 草稿与保存值相同 → 仍 SAVED（"打开过"不得误标草稿）
  const same = { sectionIds: ['S010'], includeDescendants: true, cleared: false, touched: true }
  assert.strictEqual(fw.targetStateOf(byId['CMP-G09'], same, saved['CMP-G09']), 'SAVED')
  // CLEAR_DRAFT：显式清除但未保存
  const clearing = { sectionIds: [], includeDescendants: false, cleared: true, touched: true }
  assert.strictEqual(fw.targetStateOf(byId['CMP-G09'], clearing, saved['CMP-G09']), 'CLEAR_DRAFT')
  // CLEARED / STALE：由节点保存态给出
  const clearedNode = Object.assign({}, byId['CMP-G09'], { cleared: true, selection: null })
  assert.strictEqual(fw.targetStateOf(clearedNode, null, { cleared: true, versionNo: 3 }), 'CLEARED')
  const staleNode = Object.assign({}, byId['CMP-G09'], { stale: true })
  assert.strictEqual(fw.targetStateOf(staleNode, null, saved['CMP-G09']), 'STALE')
  // V1.1：小类不是写入目标——即使带着旧 selection/草稿也只显示归类说明（HISTORY）
  assert.strictEqual(fw.targetStateOf(byId['CMP-REQ-0051'], null, saved['CMP-REQ-0051']), 'HISTORY')
  assert.strictEqual(fw.targetStateOf(byId['CMP-REQ-0051'], draft, null), 'HISTORY')
})

test('V1.1 可写目标判定：仅 fillable 的 CMP-Gxx；小类归类说明只读', function () {
  const byId = fw.buildTargetIndex(FORMAL_TREE)
  assert.strictEqual(fw.isFillableTarget(byId['CMP-G09']), true)
  assert.strictEqual(fw.isFillableTarget(byId['CMP-REQ-0051']), false)
  // 中间态防护：分别破坏任一条件都不得判为可写
  assert.strictEqual(fw.isFillableTarget(Object.assign({}, byId['CMP-G09'], { fillable: false })), false)
  assert.strictEqual(fw.isFillableTarget(Object.assign({}, byId['CMP-G09'], { targetKind: 'ITEM' })), false)
  assert.strictEqual(fw.isFillableTarget(Object.assign({}, byId['CMP-G09'], { propertyId: 'CMP-REQ-0051' })), false)
  // 小类归类说明：返回所属大类与说明字段
  const cls = fw.classificationOf(byId['CMP-REQ-0051'])
  assert.strictEqual(cls.groupId, 'CMP-G09')
  assert.strictEqual(cls.labelZh, '供应商构型基线评审')
  assert.strictEqual(fw.classificationOf(byId['CMP-G09']), null, '大类不是"归类说明"')
})

test('V1.1 保存请求：小类目标在发请求前被拒绝，大类正常通过', function () {
  const rid = { jobId: 'job-t1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
  assert.throws(function () {
    fw.buildSaveRequest({
      operationId: 'fw-t1', resultIdentity: rid,
      targets: [{ propertyId: 'CMP-REQ-0051', action: 'SET', sectionIds: ['S012'], includeDescendants: true }]
    })
  }, /不是可写目标/)
  const ok = fw.buildSaveRequest({
    operationId: 'fw-t1', resultIdentity: rid,
    targets: [{ propertyId: 'CMP-G09', action: 'SET', sectionIds: ['S010'], includeDescendants: true, sharedReferences: false }]
  })
  assert.strictEqual(ok.targets.length, 1)
  assert.strictEqual(ok.targets[0].propertyId, 'CMP-G09')
})

test('associationsFromWorkspace 快照：仅大类；小类历史值不进关联', function () {
  const saved = fw.associationsFromWorkspace(workspace())
  assert.strictEqual(saved['CMP-REQ-0051'], undefined, 'V1.1：小类历史值不是当前关联')
  assert.strictEqual(saved['CMP-REQ-0052'], undefined)
  assert.strictEqual(saved['CMP-G05'].versionNo, null, '契约不变量 I7：未关联 versionNo=null')
  assert.deepStrictEqual(saved['CMP-G05'].sectionIds, [])
  assert.strictEqual(saved['CMP-G09'].versionNo, 2)
  assert.deepStrictEqual(saved['CMP-G09'].sectionIds, ['S010'])
  assert.strictEqual(saved['CMP-G09'].targetKind, 'GROUP')
})

// ---------------------------------------------------------------- 汇总（逐个 await + 未处理拒绝计入失败）
;(async function () {
  for (const c of queue) {
    try {
      await c.fn()
      passed++
      console.log('PASS ' + c.name)
    } catch (e) {
      failures++
      console.error('FAIL ' + c.name + ': ' + (e && e.message))
    }
  }
  await new Promise(function (r) { setTimeout(r, 30) })
  if (unhandled.length > 0) {
    failures += unhandled.length
    unhandled.forEach(function (e) {
      console.error('FAIL unhandled: ' + (e && (e.stack || e.message || e)))
    })
  }
  console.log('---')
  console.log('unhandled=' + unhandled.length)
  console.log('passed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  process.exit(failures > 0 ? 1 : 0)
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
