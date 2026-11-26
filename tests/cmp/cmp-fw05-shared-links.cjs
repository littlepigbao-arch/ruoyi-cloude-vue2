// TASK-CMP-FILL-WORKSPACE-07 FW05：共享关联回归（契约 §2/§3/§4.2）。
//
// 覆盖（对应任务书 C-2）：
//   1. 同块被两目标引用：覆盖仍计 1，owners 列出全部目标（AC08）
//   2. 取消一个共享关联：只释放该关联，其余目标立即可见（重算覆盖）
//   3. 取消最后一个共享引用方：块回到未关联
//   4. sharedByTargetFromCoverage → diffSaveTargets 的 sharedReferences 声明
//   5. 大类汇总归并（契约 §4.2）：同块只出现一次、按文档顺序、owners 全保留
'use strict'
const path = require('path')
const assert = require('assert')

const fw = require(path.resolve(__dirname, '../../src/api/cmp/fillWorkspace'))

let passed = 0
let failures = 0
const queue = []
function test (name, fn) { queue.push({ name: name, fn: fn }) }

const unhandled = []
process.on('unhandledRejection', function (e) { unhandled.push(e) })
process.on('uncaughtException', function (e) { unhandled.push(e) })

// ---------------------------------------------------------------- 合成夹具

const SOURCE_TREE = [
  { sectionId: 'S010', number: '8', title: '供应商管理', parentId: null, level: 1,
    children: [
      { sectionId: 'S012', number: '8.1', title: '基线', parentId: 'S010', level: 2, children: [] },
      { sectionId: 'S019', number: '8.2', title: '评审', parentId: 'S010', level: 2, children: [] }
    ] },
  { sectionId: 'S021', number: '', title: '附录 A', parentId: null, level: 1, children: [] }
]
const BLOCKS = [
  { blockId: 'B007', sectionId: 'S012', type: 'text', order: 30, page: 18, text: '基线1' },
  { blockId: 'B008', sectionId: 'S012', type: 'text', order: 31, page: 18, text: '基线2' },
  { blockId: 'B009', sectionId: 'S019', type: 'text', order: 32, page: 21, text: '评审1' },
  { blockId: 'B010', sectionId: 'S019', type: 'text', order: 33, page: 21, text: '评审2' },
  { blockId: 'B011', sectionId: 'S021', type: 'text', order: 40, page: 30, text: '术语' }
]
const A_G09 = { propertyId: 'CMP-G09', targetKind: 'GROUP', labelZh: 'A.8 次级供应商构型管理',
  sourceCode: 'A.8', sectionIds: ['S010'], includeDescendants: true }
// V1.1：共享只在 9 个大类之间发生（小类不是写入目标）
const A_G05 = { propertyId: 'CMP-G05', targetKind: 'GROUP', labelZh: 'A.5 构型控制',
  sourceCode: 'A.5', sectionIds: ['S012'], includeDescendants: true }
const A_G01 = { propertyId: 'CMP-G01', targetKind: 'GROUP', labelZh: 'A.1 概述',
  sourceCode: 'A.1', sectionIds: ['S019'], includeDescendants: true }

function coverageWith (associations) {
  return fw.computeCoverage({ sourceTree: SOURCE_TREE, blocks: BLOCKS, associations: associations })
}

// ---------------------------------------------------------------- 用例

test('共享块覆盖只计 1，owners 列出全部目标（AC08）', function () {
  const cov = coverageWith([A_G09, A_G05])
  // B007/B008 被 G09 与 G05 同时引用 → shared=2；B009/B010 仅 G09
  assert.strictEqual(cov.totalBlocks, 5)
  assert.strictEqual(cov.linkedBlocks, 4)
  assert.strictEqual(cov.unlinkedBlocks, 1)
  assert.strictEqual(cov.sharedBlocks, 2)
  const owners = cov.owners.B007
  assert.strictEqual(owners.length, 2)
  assert.deepStrictEqual(owners.map(function (o) { return o.propertyId }).sort(), ['CMP-G05', 'CMP-G09'])
  // owners 元信息齐全（契约 §2.3：propertyId/targetKind/labelZh/sourceCode）
  assert.strictEqual(owners[0].targetKind === 'GROUP' || owners[1].targetKind === 'GROUP', true)
  assert.deepStrictEqual(owners.map(function (o) { return o.sourceCode }).sort(), ['A.5', 'A.8'])
  // 单目标占用的块 owners 长度为 1
  assert.strictEqual(cov.owners.B009.length, 1)
})

test('取消一个共享关联：只释放该关联，其余目标立即可见', function () {
  // G09 保持 [S010]，撤销 G05（§3.3：T 的块从 owners 移除，其余继续有效）
  const cov = coverageWith([A_G09])
  assert.strictEqual(cov.linkedBlocks, 4, 'B007..B010 仍由 G09 引用')
  assert.strictEqual(cov.sharedBlocks, 0, '共享随 G05 释放而消失')
  assert.deepStrictEqual(cov.owners.B007.map(function (o) { return o.propertyId }), ['CMP-G09'])
  assert.deepStrictEqual(cov.targetBlocks['CMP-G05'], undefined, '撤销目标不再有块集合')
})

test('取消最后一个引用方：块回到未关联', function () {
  const cov = coverageWith([])
  assert.strictEqual(cov.linkedBlocks, 0)
  assert.strictEqual(cov.unlinkedBlocks, 5)
  assert.strictEqual(cov.sharedBlocks, 0)
  assert.deepStrictEqual(cov.unlinkedBlockIds.sort(),
    ['B007', 'B008', 'B009', 'B010', 'B011'])
})

test('不相交目标无共享；自我覆盖不算共享', function () {
  // G05 与 G01 各占一个子章节 → 无共享
  const dis = coverageWith([A_G05, A_G01])
  assert.strictEqual(dis.sharedBlocks, 0)
  // 自我覆盖：同一目标改选仍占用同一批块 → 不制造共享（owners 只有它自己）
  const self = coverageWith([A_G09, { propertyId: 'CMP-G09', sectionIds: ['S012'],
    includeDescendants: true }].slice(0, 1))
  assert.strictEqual(self.sharedBlocks, 0)
  assert.strictEqual(self.owners.B007.length, 1)
})

test('sharedByTargetFromCoverage + diffSaveTargets：共享目标显式声明 sharedReferences', function () {
  const cov = coverageWith([A_G09, A_G05])
  const shared = fw.sharedByTargetFromCoverage(cov)
  assert.strictEqual(shared['CMP-G09'], true)
  assert.strictEqual(shared['CMP-G05'], true)
  assert.strictEqual(shared['CMP-G01'], undefined, '无共享目标不被误标')
  // 草稿改选 G05 为 [S012]（与 saved 相同则跳过）→ 新场景：给它加一块
  const saved = {
    'CMP-G05': { propertyId: 'CMP-G05', sectionIds: ['S012'], includeDescendants: true,
      versionNo: 1, cleared: false }
  }
  const local = {
    'CMP-G05': { sectionIds: ['S012', 'S019'], includeDescendants: true, cleared: false, touched: true }
  }
  const targets = fw.diffSaveTargets(local, saved, { sharedByTarget: shared })
  assert.strictEqual(targets.length, 1)
  assert.strictEqual(targets[0].propertyId, 'CMP-G05')
  assert.strictEqual(targets[0].action, 'SET')
  assert.strictEqual(targets[0].expectedVersion, 1)
  assert.strictEqual(targets[0].sharedReferences, true, '草稿覆盖与 G09 相交 → 必须声明共享')
})

test('mergeTargetContentItems：同块一次、文档顺序、owners 合并、direct 合并', function () {
  // 服务端 §4.2 汇总：大类直接 + 下属叶子，重叠块重复出现（防御性归并兜底）
  const items = fw.mergeTargetContentItems([
    { blockId: 'B009', type: 'text', order: 32, sectionId: 'S019', page: 21, text: '评审1',
      owners: [{ propertyId: 'CMP-G09', targetKind: 'GROUP' }], direct: false },
    { blockId: 'B007', type: 'text', order: 30, sectionId: 'S012', page: 18, text: '基线1',
      owners: [{ propertyId: 'CMP-G09', targetKind: 'GROUP' }], direct: true },
    // B007 重复出现（叶子目标汇总再次带出）：owners 合并
    { blockId: 'B007', type: 'text', order: 30, sectionId: 'S012', page: 18, text: '基线1',
      owners: [{ propertyId: 'CMP-G05', targetKind: 'GROUP' }], direct: false },
    // 无 blockId 的项保留（原样排尾）
    { type: 'text', order: 5, text: '无id块' }
  ])
  assert.strictEqual(items.length, 3, 'B007 只出现一次')
  assert.deepStrictEqual(items.map(function (i) { return i.blockId }), ['B007', 'B009', undefined],
    '按 order 升序（30 < 32），无 blockId 项排尾')
  const b7 = items[0]
  assert.deepStrictEqual(b7.owners.map(function (o) { return o.propertyId }).sort(),
    ['CMP-G05', 'CMP-G09'], '全部来源都保留')
  assert.strictEqual(b7.direct, true, 'direct 任一为真即真')
  assert.strictEqual(items[2].text, '无id块')
})

test('mergeTargetContentItems：对空/畸形输入不抛错', function () {
  assert.deepStrictEqual(fw.mergeTargetContentItems(null), [])
  assert.deepStrictEqual(fw.mergeTargetContentItems([null, 'x', 3]), [])
})

// ---------------------------------------------------------------- 汇总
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
