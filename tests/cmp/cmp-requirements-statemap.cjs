// 条目状态映射 + 目录结构自检回归（契约 §7 / §1.4）：
// EMPTY/SAVED/SOURCE_VERSION_STALE 三种状态文案；未知状态绝不得显示为成功；
// validateCatalog 对 9 组 54 项 13 星及各项约束的判定。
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
  await test('EMPTY renders 待填充 (info)', () => {
    const m = requirements.stateMeta('EMPTY')
    assert.strictEqual(m.key, 'EMPTY')
    assert.strictEqual(m.label, '待填充')
    assert.strictEqual(m.type, 'info')
  })

  await test('SAVED renders 已保存 (success)', () => {
    const m = requirements.stateMeta('SAVED')
    assert.strictEqual(m.label, '已保存')
    assert.strictEqual(m.type, 'success')
  })

  await test('SOURCE_VERSION_STALE renders 来源版本待核对 (warning, not success)', () => {
    const m = requirements.stateMeta('SOURCE_VERSION_STALE')
    assert.strictEqual(m.label, '来源版本待核对')
    assert.strictEqual(m.type, 'warning')
    assert.notStrictEqual(m.type, 'success')
  })

  await test('unknown state is 状态未知 (danger) — never rendered as success', () => {
    const m = requirements.stateMeta('SOMETHING_ELSE')
    assert.strictEqual(m.key, 'UNKNOWN')
    assert.strictEqual(m.label, '状态未知')
    assert.strictEqual(m.type, 'danger')
    assert.notStrictEqual(m.type, 'success')
    const m2 = requirements.stateMeta(null)
    assert.strictEqual(m2.type, 'danger')
    const m3 = requirements.stateMeta(undefined)
    assert.strictEqual(m3.key, 'UNKNOWN')
  })

  await test('validateCatalog accepts the formal fixture (9/54/13)', () => {
    const v = requirements.validateCatalog(fixtures.buildCatalog())
    assert.strictEqual(v.ok, true)
    assert.strictEqual(v.catalogVersion, 'cmp-requirements-v1')
  })

  await test('validateCatalog rejects wrong item count', () => {
    const catalog = fixtures.buildCatalog()
    catalog.items = catalog.items.slice(0, 53)
    const v = requirements.validateCatalog(catalog)
    assert.strictEqual(v.ok, false)
    assert.ok(/itemCount/.test(v.reason))
  })

  await test('validateCatalog rejects wrong group count', () => {
    const catalog = fixtures.buildCatalog()
    catalog.groups = catalog.groups.slice(0, 8)
    const v = requirements.validateCatalog(catalog)
    assert.strictEqual(v.ok, false)
    assert.ok(/groupCount/.test(v.reason))
  })

  await test('validateCatalog rejects wrong star count', () => {
    const catalog = fixtures.buildCatalog()
    catalog.items[0].sourceMarked = false // 13 → 12
    const v = requirements.validateCatalog(catalog)
    assert.strictEqual(v.ok, false)
    assert.ok(/sourceMarked/.test(v.reason))
  })

  await test('validateCatalog rejects non-sequential / duplicate propertyId', () => {
    const dup = fixtures.buildCatalog()
    dup.items[1].propertyId = 'CMP-REQ-0001' // duplicate
    assert.strictEqual(requirements.validateCatalog(dup).ok, false)
    const gap = fixtures.buildCatalog()
    gap.items[10].propertyId = 'CMP-REQ-0099' // gap at 11
    const v = requirements.validateCatalog(gap)
    assert.strictEqual(v.ok, false)
    assert.ok(/sequential|unique/.test(v.reason))
  })

  await test('validateCatalog rejects item whose groupId is not in groups', () => {
    const catalog = fixtures.buildCatalog()
    catalog.items[5].groupId = 'CMP-GXX'
    const v = requirements.validateCatalog(catalog)
    assert.strictEqual(v.ok, false)
    assert.ok(/unknown groupId/.test(v.reason))
  })

  await test('validateCatalog rejects empty labels', () => {
    const itemLabel = fixtures.buildCatalog()
    itemLabel.items[3].labelEn = ''
    assert.strictEqual(requirements.validateCatalog(itemLabel).ok, false)
    const groupLabel = fixtures.buildCatalog()
    groupLabel.groups[2].labelZh = ''
    const v = requirements.validateCatalog(groupLabel)
    assert.strictEqual(v.ok, false)
    assert.ok(/group label empty/.test(v.reason))
  })

  await test('validateCatalog rejects group itemCount vector mismatch (declared vs actual)', () => {
    const declared = fixtures.buildCatalog()
    declared.groups[3].itemCount = 14 // CMP-G04 declared 14 but actually 15
    assert.strictEqual(requirements.validateCatalog(declared).ok, false)
    const moved = fixtures.buildCatalog()
    // 实际分组与向量不符：把 G05 的一项挪到 G04
    const it = moved.items.find(x => x.propertyId === 'CMP-REQ-0024')
    it.groupId = 'CMP-G04'
    const v = requirements.validateCatalog(moved)
    assert.strictEqual(v.ok, false)
    assert.ok(/mismatch/.test(v.reason))
  })

  await test('validateCatalog rejects missing catalog', () => {
    assert.strictEqual(requirements.validateCatalog(null).ok, false)
    assert.strictEqual(requirements.validateCatalog('x').ok, false)
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
