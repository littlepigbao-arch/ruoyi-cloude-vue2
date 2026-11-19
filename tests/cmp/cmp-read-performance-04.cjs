// TASK-CMP-READ-PERFORMANCE-04 §6.2：资产加载队列（RP09 / RP10）。
//
// 边界（任务书 §6.2）：
//   - 三类资产共享**实际网络并发上限 2**（不是各限 2）；
//   - 未取得槽位的排队项**不启动超时**；计时只在拿到槽位后开始；
//   - 切换上下文撤销尚未发出的项；**已发出的保持名额直到真实结算**；
//   - 去重按 documentId + 完整身份 + assetId（历史再加 valueId）；
//   - 共享请求某个消费者离开，不影响其他消费者。
'use strict'
const path = require('path')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const q = require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0))

function deferred () {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** 手工驱动时钟：记录 setTimer 的延迟，只有测试显式推进才触发。 */
function fakeClock () {
  let id = 0
  const timers = new Map()
  return {
    setTimer (fn, ms) { const h = ++id; timers.set(h, { fn, ms }); return h },
    clearTimer (h) { timers.delete(h) },
    fireAll () {
      const list = Array.from(timers.entries())
      timers.clear()
      list.forEach(([, t]) => t.fn())
      return list.length
    },
    pending () { return timers.size },
    delays () { return Array.from(timers.values()).map((t) => t.ms) }
  }
}

;(async () => {
  // ------------------------------------------------------------ 并发上限 2

  await test('RP09 三类资产共享并发上限 2（实际在途不超过 2）', async function () {
    const releases = []
    const queue = q.createAssetQueue({
      limit: 2,
      timeoutMs: 5000,
      loader: function (key) {
        return new Promise(function (r) { releases.push(r) })
      }
    })
    const reqs = [
      queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' }),
      queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A2' }, { jobId: 'p', attemptNo: 1, manifestSha256: 'a' }),
      queue.request(q.ASSET_KIND.HISTORY_VALUE, { documentId: 'D', assetId: 'A3', valueId: 'V1' }),
      queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A4' }),
      queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A5' })
    ]
    let maxActive = 0
    const unsub = queue.subscribe(function (s) { maxActive = Math.max(maxActive, s.active) })
    await tick(5)
    assert.strictEqual(releases.length, 2, '实际发出请求数必须为 2（其余排队）')
    assert.strictEqual(queue.stats().active, 2)
    assert.strictEqual(queue.stats().waiting, 3)
    releases[0]('v1')
    await tick(5)
    assert.strictEqual(releases.length, 3, '释放一个名额后推进一个')
    releases[1]('v2'); releases[2]('v3'); await tick(5)
    releases[3]('v4'); await tick(5)
    releases[4] && releases[4]('v5')
    await Promise.all(reqs.map(function (r) { return r.promise }))
    assert.ok(maxActive <= 2, '实际在途峰值不得超过 2（实测 ' + maxActive + '）')
    assert.strictEqual(queue.stats().active, 0)
    unsub()
  })

  await test('RP09 同键共享：同身份同资产只发一次物理请求', async function () {
    let calls = 0
    const d = deferred()
    const queue = q.createAssetQueue({
      loader: function () { calls++; return d.promise }
    })
    const id = { jobId: 'p', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
    const a = queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A1' }, id)
    const b = queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A1' }, id)
    await tick(5)
    assert.strictEqual(calls, 1, '同键只允许一次物理请求')
    assert.strictEqual(b.shared, true)
    d.resolve('bytes')
    assert.strictEqual(await a.promise, 'bytes')
    assert.strictEqual(await b.promise, 'bytes')
  })

  await test('RP09 不同身份/不同操作不合并', async function () {
    let calls = 0
    const queue = q.createAssetQueue({
      loader: function () { calls++; return Promise.resolve('x') }
    })
    const id1 = { jobId: 'p', attemptNo: 1, manifestSha256: 'a' }
    const id2 = { jobId: 'p', attemptNo: 2, manifestSha256: 'b' }
    await Promise.all([
      queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A1' }, id1).promise,
      queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A1' }, id2).promise,
      queue.request(q.ASSET_KIND.HISTORY_VALUE, { documentId: 'D', assetId: 'A1', valueId: 'V1' }).promise,
      queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' }).promise
    ])
    assert.strictEqual(calls, 4, '不同身份/操作必须各自请求')
  })

  // ------------------------------------------------------------ 超时只在取槽后起算

  await test('RP09 排队项不启动超时；只有取得槽位的请求才开始计时', async function () {
    const clock = fakeClock()
    const releases = []
    const queue = q.createAssetQueue({
      limit: 1,
      timeoutMs: 120000,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      loader: function () { return new Promise(function (r) { releases.push(r) }) }
    })
    const a = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    const b = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A2' })
    await tick(5)
    assert.strictEqual(clock.pending(), 1, '只有已发出的请求才挂计时器（排队项没有）')
    assert.deepStrictEqual(clock.delays(), [120000], '资产时限为 120000ms')
    // 排队项在排队期间不会被判定超时
    clock.fireAll()
    assert.strictEqual(b.state().state, 'QUEUED', '排队项不得被超时打断')
    assert.strictEqual(a.state().state, 'TIMEOUT', '已发出的请求超时如实上报')
    releases[0]('late')
    await tick(5)
    assert.strictEqual(clock.pending(), 1, '轮到 B 时才为 B 起算')
  })

  await test('RP09 取得槽位后名额立即计入，且在真实结算前不被归还（同步采样）', async function () {
    // 强断言：**同步**采样（不经任何 await/pump），若 start() 里提前扣减名额，这里立刻失败。
    const releases = []
    const queue = q.createAssetQueue({
      limit: 2,
      loader: function () { return new Promise(function (r) { releases.push(r) }) }
    })
    queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    assert.strictEqual(queue.stats().active, 1, '第一个请求发出后，活动名额必须为 1')
    queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A2' })
    assert.strictEqual(queue.stats().active, 2, '两个请求在途时活动名额必须为 2')
    queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A3' })
    assert.strictEqual(queue.stats().active, 2, '第三个只能在排队，不得额外占名额')
    assert.strictEqual(queue.stats().waiting, 1)
    await tick(5)
    assert.strictEqual(queue.stats().active, 2, '等待后名额仍为 2（未被提前归还）')
    releases[0]('x')
    await tick(5)
    assert.strictEqual(queue.stats().active, 2, '结算一个后补位一个，仍是 2')
  })

  await test('RP09 超时后名额仍按真实结算归还（不提前）', async function () {
    const clock = fakeClock()
    let release
    const queue = q.createAssetQueue({
      limit: 1,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      loader: function () { return new Promise(function (r) { release = r }) }
    })
    const a = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A2' })
    await tick(5)
    clock.fireAll()                       // A1 超时
    assert.strictEqual(queue.stats().active, 1, '超时只影响状态，不归还名额')
    assert.strictEqual(queue.stats().waiting, 1)
    release('x')                          // 真实结算
    await tick(5)
    assert.strictEqual(queue.stats().waiting, 0, '结算后才推进排队项')
    void a
  })

  // ------------------------------------------------------------ 取消与名额

  await test('RP09 切换上下文撤销未发出的排队项，已发出的保持名额直到结算', async function () {
    const releases = []
    const queue = q.createAssetQueue({
      limit: 1,
      loader: function () { return new Promise(function (r) { releases.push(r) }) }
    })
    const a = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    const b = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A2' })
    const c = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A3' })
    await tick(5)
    assert.strictEqual(queue.stats().active, 1, 'A1 已发出')
    assert.strictEqual(queue.stats().waiting, 2)
    // 已发出的 cancel 不得归还名额。
    // RP15 P1（.crp12）：cancel() 的返回值现在表示"该消费者的需求已撤销"，
    // 唯一消费者离开时对已发出请求同样返回 true，但**名额仍只在真实结算后归还**。
    // 因此这里断言的是名额事实（active 不变），而不是返回值。
    a.cancel()
    assert.strictEqual(queue.stats().active, 1, '已发出的请求不能通过 cancel 归还名额')
    // 切换上下文：撤销排队项
    const revoked = queue.invalidatePending()
    assert.strictEqual(revoked, 2, '撤销两个未发出的排队项')
    assert.strictEqual(queue.stats().waiting, 0)
    await b.promise.then(function () { throw new Error('应被取消') }, function (e) {
      assert.strictEqual(e.code, 'CANCELLED')
    })
    await c.promise.catch(function () {})
    releases[0]('done')
    await tick(5)
    assert.strictEqual(queue.stats().active, 0, '已发出的请求结算后才归还名额')
  })

  await test('RP09 共享请求的某个消费者离开不影响其他消费者', async function () {
    const d = deferred()
    let calls = 0
    const queue = q.createAssetQueue({
      loader: function () { calls++; return d.promise }
    })
    const id = { jobId: 'p', attemptNo: 1, manifestSha256: 'a' }
    const consumer1 = queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A1' }, id)
    const consumer2 = queue.request(q.ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'A1' }, id)
    consumer1.cancel()                  // 消费方 1 离开
    d.resolve('bytes')
    assert.strictEqual(await consumer2.promise, 'bytes', '消费方 2 仍须拿到结果')
    assert.strictEqual(calls, 1)
  })

  // ------------------------------------------------------------ 错误分类

  await test('RP10 错误分类保留稳定码（超时/不可定位/读取失败/身份不匹配）', async function () {
    const mk = function (err) {
      return q.createAssetQueue({ loader: function () { return Promise.reject(err) } })
    }
    const timeoutErr = Object.assign(new Error('timeout'), { timedOut: true })
    assert.strictEqual(q.classifyError(timeoutErr), q.STATE.TIMEOUT)
    assert.strictEqual(q.classifyError({ code: 'ASSET_NOT_FOUND' }), q.STATE.NOT_FOUND)
    assert.strictEqual(q.classifyError({ code: 'RESULT_INTEGRITY' }), q.STATE.IDENTITY_MISMATCH)
    assert.strictEqual(q.classifyError({ code: 'BOOM' }), q.STATE.READ_FAILED)
    const queue = mk({ code: 'ASSET_NOT_FOUND', message: '资产不存在' })
    const r = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    await r.promise.catch(function () {})
    await tick(5)
    assert.strictEqual(r.state().state, 'NOT_FOUND', '状态须保留具体错误码')
  })

  await test('RP10 失败不无限自动重发（一次请求只发一次物理调用）', async function () {
    let calls = 0
    const queue = q.createAssetQueue({
      loader: function () { calls++; return Promise.reject({ code: 'BOOM' }) }
    })
    const r = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    await r.promise.catch(function () {})
    await tick(50)
    assert.strictEqual(calls, 1, '失败不得自动重发')
    // 用户显式重试 = 重新 request（新的一次物理调用）
    const r2 = queue.request(q.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    await r2.promise.catch(function () {})
    assert.strictEqual(calls, 2, '显式重试才再发一次')
  })

  await test('RP09 队列默认并发为 2，默认资产时限为 120000ms', function () {
    assert.strictEqual(q.DEFAULT_CONCURRENCY, 2)
    assert.strictEqual(q.DEFAULT_TIMEOUT_MS, 120000)
  })

  console.log('\npassed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  setImmediate(function () { process.exit(failures > 0 ? 1 : 0) })
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
