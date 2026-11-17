// CMP 原件回查辅助回归（契约 §6 A9）：Range 头构造、200/206 判定、#page=N 片段追加。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const range = require(path.resolve(__dirname, '../../src/api/cmp/range'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

;(async () => {
  await test('buildRangeHeader sends bytes=a-b', () => {
    assert.deepStrictEqual(range.buildRangeHeader(0, 99), { Range: 'bytes=0-99' })
    assert.deepStrictEqual(range.buildRangeHeader(1000), { Range: 'bytes=1000-' })
  })
  await test('buildRangeHeader rejects invalid ranges', () => {
    assert.throws(() => range.buildRangeHeader(-1))
    assert.throws(() => range.buildRangeHeader(0, -5))
    assert.throws(() => range.buildRangeHeader(10, 5))
    assert.throws(() => range.buildRangeHeader('x'))
  })
  await test('isRangeResponseOk accepts 200 and 206 only', () => {
    assert.strictEqual(range.isRangeResponseOk(200), true)
    assert.strictEqual(range.isRangeResponseOk(206), true)
    for (const s of [199, 201, 204, 301, 404, 416, 500]) assert.strictEqual(range.isRangeResponseOk(s), false, 'status=' + s)
  })
  await test('appendPageFragment appends #page=N and replaces existing fragment', () => {
    assert.strictEqual(range.appendPageFragment('blob:http://x/abc', 3), 'blob:http://x/abc#page=3')
    assert.strictEqual(range.appendPageFragment('blob:http://x/abc#page=9', 2), 'blob:http://x/abc#page=2')
  })
  await test('appendPageFragment rejects invalid pages', () => {
    assert.throws(() => range.appendPageFragment('blob:x', 0))
    assert.throws(() => range.appendPageFragment('blob:x', -1))
    assert.throws(() => range.appendPageFragment('blob:x', 1.5))
  })
  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
