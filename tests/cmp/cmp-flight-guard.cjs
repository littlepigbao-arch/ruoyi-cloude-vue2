// 在途请求守卫回归（契约 §7：切换条目/销毁组件取消在途响应）：
// cancelAll 使未完成 token 失效；过期 token 不得再落地状态；
// 已 end 的 token 不影响后续判定；换代后旧 token 一律失效。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const guardModule = require(path.resolve(__dirname, '../../src/views/cmp/components/flightGuard'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

;(async () => {
  await test('token is current while outstanding, still current after end (same generation)', () => {
    const g = guardModule.createFlightGuard()
    const t = g.begin()
    assert.strictEqual(g.isCurrent(t), true)
    assert.strictEqual(g.outstandingCount(), 1)
    g.end(t)
    assert.strictEqual(g.isCurrent(t), true, 'completed token of current generation stays valid for its own response')
    assert.strictEqual(g.outstandingCount(), 0)
  })

  await test('cancelAll invalidates all outstanding tokens (item switch / destroy)', () => {
    const g = guardModule.createFlightGuard()
    const t1 = g.begin()
    const t2 = g.begin()
    assert.strictEqual(g.outstandingCount(), 2)
    g.cancelAll()
    assert.strictEqual(g.isCurrent(t1), false, 'stale response must be dropped before touching state/URLs')
    assert.strictEqual(g.isCurrent(t2), false)
    assert.strictEqual(g.outstandingCount(), 0)
  })

  await test('tokens begun after cancelAll belong to the new generation', () => {
    const g = guardModule.createFlightGuard()
    const old = g.begin()
    g.cancelAll()
    const fresh = g.begin()
    assert.strictEqual(g.isCurrent(old), false)
    assert.strictEqual(g.isCurrent(fresh), true)
    g.end(fresh)
    assert.strictEqual(g.isCurrent(fresh), true)
  })

  await test('isCurrent rejects null/garbage tokens', () => {
    const g = guardModule.createFlightGuard()
    assert.strictEqual(g.isCurrent(null), false)
    assert.strictEqual(g.isCurrent({}), false)
    assert.strictEqual(g.isCurrent({ generation: 99, cancelled: false }), false)
  })

  await test('multiple cancelAll cycles are independent', () => {
    const g = guardModule.createFlightGuard()
    const a = g.begin()
    g.cancelAll()
    const b = g.begin()
    g.cancelAll()
    const c = g.begin()
    assert.strictEqual(g.isCurrent(a), false)
    assert.strictEqual(g.isCurrent(b), false)
    assert.strictEqual(g.isCurrent(c), true)
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
