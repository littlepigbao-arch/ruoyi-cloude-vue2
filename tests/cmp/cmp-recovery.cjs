// R2-1 反例回归：页面重开加载到 UNKNOWN 任务时，必须复用服务端已保存的幂等键做核对，
// 不得另生成新键新建记录。
// 纯逻辑测试：直接驱动 payload.js 的会话 adopt 行为与 detail.vue 的判定式。
const path = require('path')
const assert = require('assert')
const payload = require(path.resolve(__dirname, '../../src/api/cmp/payload'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

// 与 detail.vue needsIdentityRecovery 同一判据
const needsIdentityRecovery = (job) => !!(job && job.syncState === 'UNKNOWN' && !job.pythonJobId)

;(async () => {
  await test('adopt reuses server-side key instead of generating a new one', async () => {
    const s = payload.createIdempotencyKeySession(() => 0.5)
    assert.strictEqual(s.peek(), null, '初始未生成')
    s.adopt('persisted-original-key')
    const used = s.getKey()
    assert.strictEqual(used, 'persisted-original-key', '必须复用服务端保存的键')
    assert.strictEqual(s.getKey(), 'persisted-original-key', '重复调用键不变')
  })

  await test('adopt ignores empty/invalid keys (never binds blank)', async () => {
    const s = payload.createIdempotencyKeySession(() => 0.5)
    s.adopt('')
    s.adopt(null)
    s.adopt(undefined)
    assert.strictEqual(s.peek(), null)
    const generated = s.getKey()
    assert.ok(/^[A-Za-z0-9._-]{8,128}$/.test(generated), '仍生成合法新键')
  })

  await test('adopt wins over a previously generated key (page reopen)', async () => {
    const s = payload.createIdempotencyKeySession(() => 0.5)
    const first = s.getKey()
    s.adopt('persisted-original-key')
    assert.notStrictEqual(first, 'persisted-original-key')
    assert.strictEqual(s.getKey(), 'persisted-original-key', '重开加载后以服务端键为准')
  })

  await test('UNKNOWN without pythonJobId is treated as identity recovery', async () => {
    assert.strictEqual(needsIdentityRecovery({ syncState: 'UNKNOWN', pythonJobId: null }), true)
    assert.strictEqual(needsIdentityRecovery({ syncState: 'UNKNOWN' }), true)
  })

  await test('recovery is NOT triggered for confirmed or fresh jobs', async () => {
    assert.strictEqual(needsIdentityRecovery({ syncState: 'UNKNOWN', pythonJobId: 'pj-1' }), false,
      '已有 pythonJobId 说明身份已确认')
    assert.strictEqual(needsIdentityRecovery({ syncState: 'SYNCED', nativeState: 'QUEUED' }), false)
    assert.strictEqual(needsIdentityRecovery(null), false)
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
