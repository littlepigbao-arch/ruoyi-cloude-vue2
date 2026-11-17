// CMP 有界轮询控制器回归（任务书详情页）：
// 终态停止 / UNKNOWN 停止 / destroy 停止且无计时器遗留 / hidden 暂停+可见恢复 /
// 轮询上限 / 刷新只读同一 job（GET，绝不创建任务）。
// 无真实浏览器（document.hidden 以注入桩替代）/无后端/无网络。
const path = require('path')
const assert = require('assert')
const polling = require(path.resolve(__dirname, '../../src/api/cmp/polling'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const job = (syncState, nativeState) => ({ cmpJobId: 'cmpj-1', syncState, nativeState })

function makeHarness(opts) {
  const o = opts || {}
  const calls = []
  const timers = []
  const stops = []
  const updates = []
  const errors = []
  let hidden = false
  let handleSeq = 0
  const controller = polling.createPollingController({
    fetchJob: async (id) => { calls.push(id); return o.fetch(id) },
    intervalMs: o.intervalMs || 3000,
    maxPolls: o.maxPolls || 200,
    setTimer: (fn, ms) => { const h = ++handleSeq; timers.push({ fn, ms, handle: h }); return h },
    clearTimer: (h) => { const i = timers.findIndex(t => t.handle === h); if (i >= 0) timers.splice(i, 1) },
    isHidden: () => hidden,
    onUpdate: (j) => updates.push(j),
    onStop: (r) => stops.push(r),
    onError: (e) => errors.push(e)
  })
  const flushMicro = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
  const runNextTimer = async () => { const t = timers.shift(); if (t) { t.fn(); await flushMicro() } }
  return { controller, calls, timers, stops, updates, errors, setHidden: (v) => { hidden = v }, flushMicro, runNextTimer }
}

;(async () => {
  await test('stops on terminal state and leaves no timers', async () => {
    const jobs = [job('SYNCED', 'QUEUED'), job('SYNCED', 'RUNNING'), job('SYNCED', 'SUCCEEDED')]
    const h = makeHarness({ fetch: async () => jobs.shift() })
    h.controller.start('cmpj-1')
    await h.flushMicro()
    assert.strictEqual(h.controller.getState().polls, 1)
    assert.strictEqual(h.timers.length, 1)
    assert.strictEqual(h.timers[0].ms, 3000, 'poll interval must be 3s')
    await h.runNextTimer()
    assert.strictEqual(h.controller.getState().polls, 2)
    assert.strictEqual(h.timers.length, 1)
    await h.runNextTimer()
    assert.deepStrictEqual(h.stops, ['terminal'])
    assert.strictEqual(h.timers.length, 0, 'no timer left after terminal')
    assert.strictEqual(h.updates.length, 3)
  })

  await test('stops on UNKNOWN (待核对) without polling further', async () => {
    const jobs = [job('SYNCED', 'QUEUED'), job('UNKNOWN', null)]
    const h = makeHarness({ fetch: async () => jobs.shift() })
    h.controller.start('cmpj-1')
    await h.flushMicro()
    await h.runNextTimer()
    assert.deepStrictEqual(h.stops, ['unknown'])
    assert.strictEqual(h.timers.length, 0)
    assert.strictEqual(h.controller.getState().stopped, true)
  })

  await test('destroy stops polling and discards in-flight response', async () => {
    let resolveFetch
    let calls = 0
    const h = makeHarness({
      fetch: () => {
        calls++
        if (calls === 1) return Promise.resolve(job('SYNCED', 'RUNNING'))
        return new Promise((resolve) => { resolveFetch = resolve })
      }
    })
    h.controller.start('cmpj-1')
    await h.flushMicro()
    assert.strictEqual(h.timers.length, 1)
    await h.runNextTimer() // second tick now in flight, blocked on resolveFetch
    assert.strictEqual(h.calls.length, 2)
    h.controller.destroy()
    assert.deepStrictEqual(h.stops, ['destroyed'])
    assert.strictEqual(h.timers.length, 0, 'no timer left after destroy')
    resolveFetch(job('SYNCED', 'RUNNING')) // late response must be ignored
    await h.flushMicro()
    assert.strictEqual(h.updates.length, 1, 'late response after destroy must not update')
    assert.strictEqual(h.timers.length, 0, 'late response must not reschedule')
  })

  await test('pauses while hidden and resumes on visible without extra timers', async () => {
    const h = makeHarness({ fetch: async () => job('SYNCED', 'RUNNING') })
    h.setHidden(true)
    h.controller.start('cmpj-1')
    await h.flushMicro()
    assert.strictEqual(h.controller.getState().paused, true)
    assert.strictEqual(h.timers.length, 0, 'hidden page must not schedule timers')
    h.setHidden(false)
    h.controller.notifyVisible()
    await h.flushMicro()
    assert.strictEqual(h.controller.getState().paused, false)
    assert.strictEqual(h.controller.getState().polls, 2, 'visible resume triggers one catch-up poll')
    assert.strictEqual(h.timers.length, 1, 'back to bounded scheduling')
  })

  await test('bounded: stops after maxPolls while job still active', async () => {
    const h = makeHarness({ fetch: async () => job('SYNCED', 'RUNNING'), maxPolls: 3 })
    h.controller.start('cmpj-1')
    await h.flushMicro() // poll 1
    await h.runNextTimer() // poll 2
    await h.runNextTimer() // poll 3
    assert.deepStrictEqual(h.stops, ['max-polls'])
    assert.strictEqual(h.calls.length, 3)
    assert.strictEqual(h.timers.length, 0)
  })

  await test('refresh re-reads the SAME job (GET) and never creates one', async () => {
    // fetchJob 即页面里的 GET /cmp/v1/parse-jobs/{id}；控制器只可能以 jobId 调它，
    // 断言所有调用均为同一 cmpJobId 即证明刷新不会创建新任务。
    const seen = []
    const h = makeHarness({ fetch: async (id) => { seen.push(id); return job('SYNCED', 'SUCCEEDED') } })
    h.controller.start('cmpj-9')
    await h.flushMicro()
    h.controller.stop('terminal')
    const refreshed = await h.controller.refresh()
    assert.strictEqual(refreshed.nativeState, 'SUCCEEDED')
    assert.ok(seen.length >= 2, 'initial poll + refresh both read the job')
    assert.ok(seen.every(id => id === 'cmpj-9'), 'every fetch used the same cmpJobId')
  })

  await test('refresh restarts bounded polling when job is active again', async () => {
    let current = job('SYNCED', 'SUCCEEDED')
    const h = makeHarness({ fetch: async () => current })
    h.controller.start('cmpj-1')
    await h.flushMicro()
    assert.deepStrictEqual(h.stops, ['terminal'])
    current = job('SYNCED', 'QUEUED')
    await h.controller.refresh()
    assert.strictEqual(h.controller.getState().running, true)
    await h.flushMicro()
    assert.strictEqual(h.controller.getState().polls, 1)
    assert.strictEqual(h.timers.length, 1)
  })

  await test('transient fetch error does not kill bounded polling', async () => {
    let calls = 0
    const h = makeHarness({
      fetch: async () => {
        calls++
        if (calls === 2) throw new Error('network blip')
        return job('SYNCED', 'RUNNING')
      }
    })
    h.controller.start('cmpj-1')
    await h.flushMicro()
    await h.runNextTimer() // second fetch rejects
    assert.strictEqual(h.errors.length, 1)
    assert.deepStrictEqual(h.stops, [])
    assert.strictEqual(h.timers.length, 1, 'polling continues after transient error')
  })

  // ---------------- 复核 R5 / R6 反例 ----------------

  // R5：连续网络错误必须同样消耗轮询上限（修复前 catch 分支直接 schedule，永不达上限）
  await test('R5 consecutive network errors still hit maxPolls', async () => {
    const h = makeHarness({
      maxPolls: 2,
      fetch: async () => { throw new Error('network down') }
    })
    h.controller.start('cmpj-1')
    await h.flushMicro()              // 第 1 次失败
    await h.runNextTimer()            // 第 2 次失败 -> 达到上限
    await h.flushMicro()
    assert.strictEqual(h.errors.length, 2)
    assert.deepStrictEqual(h.stops, ['max-polls'], '连续失败也必须在上限停止')
    assert.strictEqual(h.timers.length, 0, '达到上限后不得继续调度')
    assert.strictEqual(h.controller.getState().running, false)
  })

  // R6：页面打开时任务终态（控制器从未 start），手动 refresh 恢复出活跃任务后，
  // 后续轮询必须使用本次核对过的 jobId，而不是空值（修复前用 ctl.jobId=null）
  await test('R6 refresh restoring active job polls with the verified id', async () => {
    const h = makeHarness({ fetch: async () => job('SYNCED', 'RUNNING') })
    assert.strictEqual(h.controller.getState().jobId, null, '前置：控制器尚未 start')
    await h.controller.refresh('cmpj-restored')
    // refresh 自身先发一次请求；恢复出活跃任务后会立即启动轮询（首轮再发一次）
    assert.ok(h.calls.length >= 1 && h.calls[0] === 'cmpj-restored', 'refresh 使用显式传入的 id')
    await h.flushMicro()
    assert.strictEqual(h.controller.getState().jobId, 'cmpj-restored',
      '控制器必须以已核对 id 初始化')
    await h.runNextTimer()
    assert.deepStrictEqual(h.calls.slice(-1), ['cmpj-restored'],
      '后续轮询不得使用空 id')
    assert.ok(h.calls.every(id => id), '任何请求都不得携带空 id')
  })

  // R6 对照：refresh 得到终态时不得启动轮询
  await test('R6 refresh to terminal state does not start polling', async () => {
    const h = makeHarness({ fetch: async () => job('SYNCED', 'SUCCEEDED') })
    await h.controller.refresh('cmpj-done')
    assert.strictEqual(h.controller.getState().running, false)
    assert.strictEqual(h.timers.length, 0)
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
