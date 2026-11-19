// 内容占用纯逻辑回归（TASK-CMP-UX-IMPORT-02 §5.2）。
// 覆盖：占用键口径、父子共享块、部分占用、草稿去重与顺序、409 冲突解析。
'use strict'
const path = require('path')
const assert = require('assert')

const cu = require(path.resolve(__dirname, '../../src/api/cmp/contentUsage'))

let passed = 0
let failures = 0
function test (name, fn) {
  try { fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

function usage (blocks, extra) {
  return Object.assign({
    documentId: 'DOC1',
    verifiable: true,
    truncated: false,
    usedBlockCount: blocks.length,
    blocks: blocks
  }, extra || {})
}

const USED_B1 = usage([{ blockId: 'B1', propertyIds: ['CMP-REQ-0010'], valueIds: [17] }])

test('builds index keyed by blockId (not by assetId or title)', function () {
  const idx = cu.buildUsageIndex(USED_B1)
  assert.ok(idx.B1, 'blockId 应可查到')
  assert.deepStrictEqual(idx.B1.propertyIds, ['CMP-REQ-0010'])
  assert.deepStrictEqual(idx.B1.valueIds, [17])
  // assetId / 文字 不是键
  assert.strictEqual(idx.IM1, undefined)
})

test('unverifiable usage disables grey-out decisions', function () {
  const bad = usage([], { verifiable: false, problemDetail: '属性值 9 内容损坏' })
  assert.strictEqual(cu.isUsageUsable(bad), false, '不可核验时不得用于灰显')
  assert.strictEqual(cu.isUsageUsable(USED_B1), true)
  assert.strictEqual(cu.isUsageUsable(null), false)
})

test('section with no direct blocks is marked empty', function () {
  assert.strictEqual(cu.sectionUsageState([], cu.buildUsageIndex(USED_B1)), 'empty')
  assert.strictEqual(cu.canAddSection([], cu.buildUsageIndex(USED_B1)), false)
})

test('section fully used cannot be added as a whole', function () {
  const idx = cu.buildUsageIndex(USED_B1)
  assert.strictEqual(cu.sectionUsageState(['B1', 'B1'], idx), 'used')
  assert.strictEqual(cu.canAddSection(['B1'], idx), false,
    '含已占用块的章节整体不可加入（不在服务端悄悄过滤）')
})

test('partially used section is flagged, not silently filtered', function () {
  const idx = cu.buildUsageIndex(USED_B1)
  assert.strictEqual(cu.sectionUsageState(['B1', 'B2'], idx), 'partial')
  assert.strictEqual(cu.canAddSection(['B1', 'B2'], idx), false,
    '部分重叠同样不可整节加入')
})

test('parent/child sharing the same block conflicts', function () {
  const idx = cu.buildUsageIndex(USED_B1)
  // S1 直属 B1,B2；S2（S1 的子）直属 B1,B3 —— 共用 B1
  assert.strictEqual(cu.sectionUsageState(['B1', 'B3'], idx), 'partial',
    '父子章节引用同一块按 blockId 判冲突')
})

test('merge dedupes by blockId and keeps document order', function () {
  // 故意按点击顺序传入 S3(order 2) → S1(order 0)
  const merged = cu.mergeSectionBlocks([
    { sectionId: 'S3', order: 2, directBlockIds: ['B4'] },
    { sectionId: 'S1', order: 0, directBlockIds: ['B1', 'B2'] }
  ])
  assert.deepStrictEqual(merged.blockIds, ['B1', 'B2', 'B4'], '应按文档顺序而非点击顺序')
  assert.deepStrictEqual(merged.bySection.S1, ['B1', 'B2'])
})

test('merge dedupes overlapping blocks across sections', function () {
  const merged = cu.mergeSectionBlocks([
    { sectionId: 'S1', order: 0, directBlockIds: ['B1', 'B2'] },
    { sectionId: 'S2', order: 1, directBlockIds: ['B2', 'B3'] }
  ])
  assert.deepStrictEqual(merged.blockIds, ['B1', 'B2', 'B3'], '共用块只出现一次')
  assert.deepStrictEqual(merged.bySection.S2, ['B3'], '第二章节只记新增块')
})

test('draft conflicts report both duplicates and occupied blocks', function () {
  const idx = cu.buildUsageIndex(USED_B1)
  const r = cu.draftConflicts(['B2', 'B1'], ['B2'], idx)
  assert.deepStrictEqual(r.overlap, ['B2'], '与草稿已有块重复')
  assert.deepStrictEqual(r.withExisting, ['B1'], '与已占用块重复')
})

test('no conflicts when candidate is fresh', function () {
  const idx = cu.buildUsageIndex(USED_B1)
  const r = cu.draftConflicts(['B2', 'B3'], ['B9'], idx)
  assert.deepStrictEqual(r.overlap, [])
  assert.deepStrictEqual(r.withExisting, [])
})

test('parses 409 conflict payload for page locating', function () {
  const res = {
    ok: false,
    code: 'CONTENT_ALREADY_ASSIGNED',
    data: { conflicts: [{ blockId: 'B12', propertyIds: ['CMP-REQ-0010'], valueIds: [17] }] }
  }
  const blocks = cu.parseConflictBlocks(res)
  assert.strictEqual(blocks.length, 1)
  assert.strictEqual(blocks[0].blockId, 'B12')
  assert.deepStrictEqual(blocks[0].valueIds, [17])
})

test('empty/malformed payloads never throw', function () {
  assert.deepStrictEqual(cu.parseConflictBlocks(null), [])
  assert.deepStrictEqual(cu.parseConflictBlocks({ ok: false }), [])
  assert.strictEqual(Object.keys(cu.buildUsageIndex(null)).length, 0)
  assert.deepStrictEqual(cu.mergeSectionBlocks(null).blockIds, [])
})

console.log('---')
console.log('passed=' + passed + ' failures=' + failures)
process.exit(failures === 0 ? 0 : 1)
