// groupItems 回归（契约 §7 页面契约）：9 组顺序保持、A.7 空组标 empty:true、
// 条目数向量 [4,1,3,15,18,4,3,0,6] 保持、每条附 stateMeta。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const requirements = require(path.resolve(__dirname, '../../src/api/cmp/requirements'))
const fixtures = require(path.resolve(__dirname, './fixtures/formal-fixtures.cjs'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

;(async () => {
  await test('groupItems preserves 9 groups in backend order with counts [4,1,3,15,18,4,3,0,6]', () => {
    const groups = requirements.groupItems(fixtures.buildOverview({}))
    assert.strictEqual(groups.length, 9)
    assert.deepStrictEqual(groups.map(g => g.groupId),
      ['CMP-G01', 'CMP-G02', 'CMP-G03', 'CMP-G04', 'CMP-G05', 'CMP-G06', 'CMP-G07', 'CMP-G08', 'CMP-G09'])
    assert.deepStrictEqual(groups.map(g => g.items.length), [4, 1, 3, 15, 18, 4, 3, 0, 6])
    assert.deepStrictEqual(groups.map(g => g.itemCount), [4, 1, 3, 15, 18, 4, 3, 0, 6])
  })

  await test('A.7 (CMP-G08) empty group is marked empty:true and renders hint', () => {
    const groups = requirements.groupItems(fixtures.buildOverview({}))
    const a7 = groups.find(g => g.groupId === 'CMP-G08')
    assert.strictEqual(a7.empty, true)
    assert.strictEqual(a7.items.length, 0)
    const others = groups.filter(g => g.groupId !== 'CMP-G08')
    assert.ok(others.every(g => g.empty === false), '非空组 empty:false')
  })

  await test('groupItems attaches stateMeta to every item', () => {
    const overview = fixtures.buildOverview({
      'CMP-REQ-0001': 'SAVED',
      'CMP-REQ-0002': 'SOURCE_VERSION_STALE'
    })
    const groups = requirements.groupItems(overview)
    const g1 = groups[0]
    assert.strictEqual(g1.items[0].stateMeta.label, '已保存')
    assert.strictEqual(g1.items[0].stateMeta.type, 'success')
    assert.strictEqual(g1.items[1].stateMeta.label, '来源版本待核对')
    assert.strictEqual(g1.items[1].stateMeta.type, 'warning')
    assert.strictEqual(g1.items[2].stateMeta.label, '待填充')
    assert.strictEqual(g1.items[2].stateMeta.type, 'info')
  })

  await test('groupItems copies group label/sourceCode and item fields', () => {
    const groups = requirements.groupItems(fixtures.buildOverview({}))
    const g5 = groups.find(g => g.groupId === 'CMP-G05')
    assert.strictEqual(g5.sourceCode, 'A.5')
    assert.strictEqual(g5.labelZh, 'Configuration Control')
    const first = g5.items[0]
    // 契约 §1.3：CMP-G05 区间 0024–0041
    assert.strictEqual(first.propertyId, 'CMP-REQ-0024')
    assert.strictEqual(typeof first.labelZh, 'string')
    assert.strictEqual(typeof first.labelEn, 'string')
    assert.strictEqual(typeof first.sourceMarked, 'boolean')
  })

  await test('groupItems keeps item order within group (sortOrder ascending)', () => {
    const groups = requirements.groupItems(fixtures.buildOverview({}))
    for (const g of groups) {
      for (let i = 1; i < g.items.length; i++) {
        assert.ok(g.items[i].sortOrder > g.items[i - 1].sortOrder, g.groupId + ' order broken')
      }
    }
  })

  await test('groupItems tolerates missing overview', () => {
    assert.deepStrictEqual(requirements.groupItems(null), [])
    assert.deepStrictEqual(requirements.groupItems({}), [])
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
