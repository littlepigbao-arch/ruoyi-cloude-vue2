// 结果身份回归（契约 §4）：sameResultIdentity 三要素全等；
// willConflictOnSave 本地预判；identityFromStructure 缺失返回 null。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const requirements = require(path.resolve(__dirname, '../../src/api/cmp/requirements'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

const base = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'ABCD' + '0'.repeat(60), cmpJobId: 'cmpj-1' }

;(async () => {
  await test('identical identity (incl. cmpJobId) is the same version', () => {
    const a = Object.assign({}, base)
    const b = Object.assign({}, base)
    assert.strictEqual(requirements.sameResultIdentity(a, b), true)
    assert.strictEqual(requirements.willConflictOnSave(a, b), false)
  })

  await test('same jobId but different attemptNo ⇒ conflict', () => {
    const b = Object.assign({}, base, { attemptNo: 2 })
    assert.strictEqual(requirements.sameResultIdentity(base, b), false)
    assert.strictEqual(requirements.willConflictOnSave(base, b), true)
  })

  await test('different manifestSha256 ⇒ conflict (case-insensitive compare)', () => {
    const b = Object.assign({}, base, { manifestSha256: 'ffff' + '0'.repeat(60) })
    assert.strictEqual(requirements.sameResultIdentity(base, b), false)
    assert.strictEqual(requirements.willConflictOnSave(base, b), true)
    // 大小写不同视为同一哈希
    const c = Object.assign({}, base, { manifestSha256: ('abcd' + '0'.repeat(60)) })
    assert.strictEqual(requirements.sameResultIdentity(base, c), true)
  })

  await test('different jobId ⇒ conflict even if attempt/manifest equal', () => {
    const b = Object.assign({}, base, { jobId: 'pj-2' })
    assert.strictEqual(requirements.sameResultIdentity(base, b), false)
    assert.strictEqual(requirements.willConflictOnSave(base, b), true)
  })

  await test('cmpJobId difference alone does NOT decide identity (jobId+attemptNo+sha do)', () => {
    const b = Object.assign({}, base, { cmpJobId: 'cmpj-2' })
    assert.strictEqual(requirements.sameResultIdentity(base, b), true)
    assert.strictEqual(requirements.willConflictOnSave(base, b), false)
  })

  await test('willConflictOnSave with missing side is false (server is the final arbiter)', () => {
    assert.strictEqual(requirements.willConflictOnSave(null, base), false)
    assert.strictEqual(requirements.willConflictOnSave(base, null), false)
    assert.strictEqual(requirements.willConflictOnSave(null, null), false)
  })

  await test('identityFromStructure extracts identity from structure response', () => {
    const rid = requirements.identityFromStructure({ structure: {}, resultIdentity: base })
    assert.deepStrictEqual(rid, base)
  })

  await test('identityFromStructure returns null when any required part missing', () => {
    assert.strictEqual(requirements.identityFromStructure(null), null)
    assert.strictEqual(requirements.identityFromStructure({}), null)
    assert.strictEqual(requirements.identityFromStructure({ resultIdentity: null }), null)
    assert.strictEqual(requirements.identityFromStructure({ resultIdentity: { attemptNo: 1, manifestSha256: 'x' } }), null, 'no jobId')
    assert.strictEqual(requirements.identityFromStructure({ resultIdentity: { jobId: 'pj', manifestSha256: 'x' } }), null, 'no attemptNo')
    assert.strictEqual(requirements.identityFromStructure({ resultIdentity: { jobId: 'pj', attemptNo: null, manifestSha256: 'x' } }), null, 'null attemptNo')
    assert.strictEqual(requirements.identityFromStructure({ resultIdentity: { jobId: 'pj', attemptNo: 1 } }), null, 'no manifestSha256')
  })

  await test('identityFromStructure keeps cmpJobId null when absent (optional field)', () => {
    const rid = requirements.identityFromStructure({
      resultIdentity: { jobId: 'pj-9', attemptNo: 3, manifestSha256: 'ff' + '0'.repeat(62) }
    })
    assert.deepStrictEqual(rid, { jobId: 'pj-9', attemptNo: 3, manifestSha256: 'ff' + '0'.repeat(62), cmpJobId: null })
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
