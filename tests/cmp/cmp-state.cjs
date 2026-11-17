// CMP 状态映射回归（契约 §4 / §6.1）：UNKNOWN 不得显示为 FAILED 或成功；
// resultAvailable 门控；解析/取消按钮使能逻辑。
// 无真实浏览器/无后端/无网络；直接 require 纯逻辑模块。
const path = require('path')
const assert = require('assert')
const state = require(path.resolve(__dirname, '../../src/api/cmp/state'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const job = (syncState, nativeState, extra) => Object.assign({ syncState, nativeState }, extra)

;(async () => {
  await test('UNKNOWN renders as warning 待核对, never FAILED, never success', () => {
    const d = state.jobDisplay(job('UNKNOWN', null))
    assert.strictEqual(d.key, 'UNKNOWN')
    assert.strictEqual(d.type, 'warning')
    assert.ok(d.label.indexOf('待核对') !== -1)
    assert.notStrictEqual(d.type, 'danger')
    assert.notStrictEqual(d.type, 'success')
    for (const native of ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', null]) {
      const dd = state.jobDisplay(job('UNKNOWN', native))
      assert.ok(dd.label.indexOf('待核对') !== -1, 'native=' + native)
      assert.strictEqual(dd.key, 'UNKNOWN')
    }
  })
  await test('PENDING renders 提交中', () => {
    const d = state.jobDisplay(job('PENDING', null))
    assert.strictEqual(d.key, 'PENDING')
    assert.strictEqual(d.label, '提交中')
  })
  await test('SYNCED uses nativeState for display', () => {
    const cases = { QUEUED: '排队中', RUNNING: '解析中', WAITING: '等待资源', CANCELLING: '取消中', SUCCEEDED: '解析成功', FAILED: '解析失败', CANCELLED: '已取消' }
    for (const [native, label] of Object.entries(cases)) {
      assert.strictEqual(state.jobDisplay(job('SYNCED', native)).label, label, native)
    }
    assert.strictEqual(state.jobDisplay(job('SYNCED', 'SUCCEEDED')).type, 'success')
    assert.strictEqual(state.jobDisplay(job('SYNCED', 'FAILED')).type, 'danger')
  })
  await test('shouldPoll only for PENDING/SYNCED with active native state', () => {
    assert.strictEqual(state.shouldPoll(job('PENDING', 'QUEUED')), true)
    assert.strictEqual(state.shouldPoll(job('SYNCED', 'RUNNING')), true)
    assert.strictEqual(state.shouldPoll(job('SYNCED', 'WAITING')), true)
    assert.strictEqual(state.shouldPoll(job('SYNCED', 'CANCELLING')), true)
    assert.strictEqual(state.shouldPoll(job('SYNCED', 'SUCCEEDED')), false)
    assert.strictEqual(state.shouldPoll(job('SYNCED', 'FAILED')), false)
    assert.strictEqual(state.shouldPoll(job('SYNCED', 'CANCELLED')), false)
    assert.strictEqual(state.shouldPoll(job('SYNCED', null)), false)
    assert.strictEqual(state.shouldPoll(job('UNKNOWN', 'RUNNING')), false, 'UNKNOWN must not poll')
    assert.strictEqual(state.shouldPoll(null), false)
  })
  await test('canStartParse disabled while active job or in flight', () => {
    assert.strictEqual(state.canStartParse(null, false), true)
    assert.strictEqual(state.canStartParse(null, true), false, 'in flight')
    for (const native of ['QUEUED', 'RUNNING', 'WAITING', 'CANCELLING']) {
      assert.strictEqual(state.canStartParse(job('SYNCED', native), false), false, native)
    }
    assert.strictEqual(state.canStartParse(job('SYNCED', 'FAILED'), false), true)
    assert.strictEqual(state.canStartParse(job('SYNCED', 'SUCCEEDED'), false), true)
    assert.strictEqual(state.canStartParse(job('SYNCED', 'CANCELLED'), false), true)
    assert.strictEqual(state.canStartParse(job('UNKNOWN', null), false), true, 'UNKNOWN does not block start')
  })
  await test('canCancel only for QUEUED/RUNNING/WAITING and not in flight', () => {
    assert.strictEqual(state.canCancel(null, false), false)
    assert.strictEqual(state.canCancel(job('SYNCED', 'QUEUED'), false), true)
    assert.strictEqual(state.canCancel(job('SYNCED', 'RUNNING'), false), true)
    assert.strictEqual(state.canCancel(job('SYNCED', 'WAITING'), false), true)
    assert.strictEqual(state.canCancel(job('SYNCED', 'CANCELLING'), false), false)
    assert.strictEqual(state.canCancel(job('SYNCED', 'SUCCEEDED'), false), false)
    assert.strictEqual(state.canCancel(job('SYNCED', 'RUNNING'), true), false, 'in flight')
  })
  await test('resultGate available only when resultAvailable === true', () => {
    assert.strictEqual(state.resultGate(job('SYNCED', 'SUCCEEDED', { resultAvailable: true })).available, true)
    const g1 = state.resultGate(job('SYNCED', 'RUNNING', { resultAvailable: false }))
    assert.strictEqual(g1.available, false)
    assert.strictEqual(g1.reason.code, 'RESULT_NOT_READY')
    const g2 = state.resultGate(job('SYNCED', 'SUCCEEDED', { resultAvailable: false }))
    assert.strictEqual(g2.available, false)
    assert.strictEqual(g2.reason.code, 'RESULT_UNAVAILABLE')
  })
  await test('resultGate maps API error codes to honest messages', () => {
    const cases = {
      RESULT_NOT_READY: '解析未完成或无正式结果',
      RESULT_UNAVAILABLE: '任务未成功发布正式结果',
      RESULT_INTEGRITY: '结果校验失败，已阻止显示'
    }
    for (const [code, message] of Object.entries(cases)) {
      const g = state.resultGate(null, { ok: false, code, message: 'x', kind: 'X' })
      assert.strictEqual(g.available, false)
      assert.strictEqual(g.reason.code, code)
      assert.strictEqual(g.reason.message, message)
    }
  })
  await test('truncateSha and formatBytes', () => {
    const sha = 'a'.repeat(64)
    const t = state.truncateSha(sha)
    assert.ok(t.indexOf('…') !== -1)
    assert.ok(t.length < 64)
    assert.strictEqual(state.truncateSha('abc'), 'abc')
    assert.strictEqual(state.formatBytes(0), '0 B')
    assert.strictEqual(state.formatBytes(2048), '2.0 KB')
    assert.strictEqual(state.formatBytes(-1), '-')
  })
  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
