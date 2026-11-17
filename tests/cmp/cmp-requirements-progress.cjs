// 正式 54 条目填充进度回归（契约 §7）：只统计 state==='SAVED'；
// SOURCE_VERSION_STALE / 仅有历史 不算完成；total 来自概览分组（=54）。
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
  await test('empty overview counts 0/54 with total 54', () => {
    const p = requirements.progress(fixtures.buildOverview({}))
    assert.strictEqual(p.total, 54)
    assert.strictEqual(p.saved, 0)
    assert.strictEqual(p.stale, 0)
    assert.strictEqual(p.empty, 54)
    assert.strictEqual(p.label, '已保存 0/54')
    assert.strictEqual(p.isFillProgressNotQuality, true, '明确标注为填充进度而非合格率')
  })

  await test('SAVED counts toward numerator; label N/54', () => {
    const overview = fixtures.buildOverview({
      'CMP-REQ-0001': 'SAVED',
      'CMP-REQ-0002': 'SAVED',
      'CMP-REQ-0003': 'SAVED'
    })
    const p = requirements.progress(overview)
    assert.strictEqual(p.total, 54)
    assert.strictEqual(p.saved, 3)
    assert.strictEqual(p.label, '已保存 3/54')
    assert.strictEqual(p.empty, 51)
  })

  await test('SOURCE_VERSION_STALE does NOT count as saved', () => {
    const overview = fixtures.buildOverview({
      'CMP-REQ-0010': 'SAVED',
      'CMP-REQ-0011': 'SOURCE_VERSION_STALE',
      'CMP-REQ-0012': 'SOURCE_VERSION_STALE'
    })
    const p = requirements.progress(overview)
    assert.strictEqual(p.saved, 1)
    assert.strictEqual(p.stale, 2)
    assert.strictEqual(p.empty, 51)
    assert.strictEqual(p.label, '已保存 1/54')
  })

  await test('row with only history (latestValueId but EMPTY) is NOT complete', () => {
    const overview = fixtures.buildOverview({})
    // 手工构造"仅有历史"的条目：EMPTY 但带 latestValueId（有历史行未计入完成）
    const item = overview.groups[0].items[0]
    item.latestValueId = 'val-history-only'
    item.versionNo = 3
    const p = requirements.progress(overview)
    assert.strictEqual(p.saved, 0, '有历史行不等于已保存')
    assert.strictEqual(requirements.hasHistoryOnly(item), true)
    const savedItem = Object.assign({}, overview.groups[0].items[1], { state: 'SAVED' })
    assert.strictEqual(requirements.hasHistoryOnly(savedItem), false, 'SAVED 不再是"仅有历史"')
  })

  await test('progress tolerates missing groups/items (total 0)', () => {
    const p = requirements.progress(null)
    assert.strictEqual(p.total, 0)
    assert.strictEqual(p.saved, 0)
    const p2 = requirements.progress({ groups: [{ items: null }] })
    assert.strictEqual(p2.total, 0)
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
