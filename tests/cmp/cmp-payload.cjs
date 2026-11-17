// CMP 属性请求装配 + 幂等键会话回归（契约 §6 B1/B2、A4）：
// 请求体只含白名单键（绝不泄漏正文/资产位置）；幂等键页面会话内生成一次、复用。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const payload = require(path.resolve(__dirname, '../../src/api/cmp/payload'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

;(async () => {
  await test('payload keeps only allowed keys (no text/asset leak)', () => {
    const p = payload.buildPropertyPayload({
      propertyId: 'PROP-TITLE',
      businessObjectId: 'BO-1',
      sectionIds: ['S1'],
      includeDescendants: true,
      // 恶意/误带字段：契约明令禁止正文与资产位置
      text: '正文泄漏',
      rows: [['x']],
      assetId: 'IM1',
      bbox: [0, 0, 1, 1],
      page: 3,
      value: { items: [] },
      documentId: 'cmp-mvp-evil',
      resultRef: { jobId: 'pj-x' }
    })
    assert.deepStrictEqual(Object.keys(p).sort(), ['businessObjectId', 'includeDescendants', 'propertyId', 'sectionIds'])
    assert.strictEqual(p.text, undefined)
    assert.strictEqual(p.assetId, undefined)
    assert.strictEqual(p.documentId, undefined)
  })
  await test('payload keeps optional resultId and normalizes includeDescendants', () => {
    const p = payload.buildPropertyPayload({
      propertyId: 'PROP-TITLE',
      businessObjectId: 'BO-1',
      sectionIds: ['S1'],
      includeDescendants: true,
      resultId: 'pj-1:1'
    })
    assert.strictEqual(p.resultId, 'pj-1:1')
    assert.strictEqual(p.includeDescendants, true)
    const p2 = payload.buildPropertyPayload({
      propertyId: 'PROP-TITLE',
      businessObjectId: 'BO-1',
      sectionIds: ['S1'],
      includeDescendants: 'yes'
    })
    assert.strictEqual(p2.includeDescendants, false, 'non-true normalizes to boolean false')
  })
  await test('payload validates required fields', () => {
    assert.throws(() => payload.buildPropertyPayload({ businessObjectId: 'BO-1', sectionIds: [] }), /propertyId/)
    assert.throws(() => payload.buildPropertyPayload({ propertyId: 'P', sectionIds: [] }), /businessObjectId/)
    assert.throws(() => payload.buildPropertyPayload({ propertyId: 'P', businessObjectId: 'B' }), /sectionIds/)
  })
  await test('payload dedupes sectionIds and drops non-string entries', () => {
    const p = payload.buildPropertyPayload({
      propertyId: 'P',
      businessObjectId: 'B',
      sectionIds: ['S2', 'S1', 'S2', '', 42, null, 'S1']
    })
    assert.deepStrictEqual(p.sectionIds, ['S2', 'S1'])
  })
  await test('idempotency key generated once per session and reused on double submit', () => {
    let n = 0
    const rng = () => (n += 0.25) % 1
    const s1 = payload.createIdempotencyKeySession(rng)
    assert.strictEqual(s1.peek(), null, 'no key before first use')
    const k1 = s1.getKey()
    const k2 = s1.getKey()
    assert.strictEqual(k1, k2, 'double submit reuses the same key')
    assert.ok(payload.IDEMPOTENCY_KEY_PATTERN.test(k1), 'key matches [A-Za-z0-9._-]{8,128}: ' + k1)
    const s2 = payload.createIdempotencyKeySession(() => 0.5)
    assert.notStrictEqual(s2.getKey(), k1, 'different sessions get different keys')
  })
  await test('double getKey with default rng still stable and well-formed', () => {
    const s = payload.createIdempotencyKeySession()
    const a = s.getKey()
    const b = s.getKey()
    assert.strictEqual(a, b)
    assert.ok(payload.IDEMPOTENCY_KEY_PATTERN.test(a))
  })
  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
