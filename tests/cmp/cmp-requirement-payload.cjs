// 正式条目请求装配回归（契约 CONTRACT.md §3.2/§6）：
// 请求体只含 {propertyId, sectionIds, includeDescendants, resultIdentity}；
// businessObjectId 禁止发送（误带即抛错）；绝不泄漏正文/资产位置。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const payload = require(path.resolve(__dirname, '../../src/api/cmp/payload'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

const identity = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'ab' + '0'.repeat(62), cmpJobId: 'cmpj-1' }

;(async () => {
  await test('formal payload contains ONLY the 4 allowed keys', () => {
    const p = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010',
      sectionIds: ['S1', 'S2'],
      includeDescendants: true,
      resultIdentity: identity
    })
    assert.deepStrictEqual(Object.keys(p).sort(),
      ['includeDescendants', 'propertyId', 'resultIdentity', 'sectionIds'])
    assert.strictEqual(p.propertyId, 'CMP-REQ-0010')
    assert.deepStrictEqual(p.sectionIds, ['S1', 'S2'])
    assert.strictEqual(p.includeDescendants, true)
    assert.deepStrictEqual(p.resultIdentity, identity)
  })

  await test('businessObjectId must NOT be sent (server derives it) — presence throws', () => {
    assert.throws(() => payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010',
      businessObjectId: 'doc-1',
      sectionIds: ['S1'],
      resultIdentity: identity
    }), /businessObjectId/)
  })

  await test('no text/asset leak: body/content fields are stripped', () => {
    const p = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010',
      sectionIds: ['S1'],
      includeDescendants: false,
      resultIdentity: identity,
      text: '正文泄漏',
      rows: [['x']],
      assetId: 'IM1',
      bbox: [0, 0, 1, 1],
      page: 3,
      value: { items: [] },
      documentId: 'evil-doc',
      resultRef: { jobId: 'pj-x' }
    })
    assert.strictEqual(p.text, undefined)
    assert.strictEqual(p.assetId, undefined)
    assert.strictEqual(p.documentId, undefined)
    assert.deepStrictEqual(Object.keys(p).sort(),
      ['includeDescendants', 'propertyId', 'resultIdentity', 'sectionIds'])
  })

  await test('resultIdentity is required with jobId + numeric attemptNo + manifestSha256', () => {
    assert.throws(() => payload.buildRequirementPayload({ propertyId: 'P', sectionIds: ['S1'] }), /resultIdentity/)
    assert.throws(() => payload.buildRequirementPayload({
      propertyId: 'P', sectionIds: ['S1'], resultIdentity: { attemptNo: 1, manifestSha256: 'x' }
    }), /jobId/)
    assert.throws(() => payload.buildRequirementPayload({
      propertyId: 'P', sectionIds: ['S1'], resultIdentity: { jobId: 'pj', manifestSha256: 'x' }
    }), /attemptNo/)
    assert.throws(() => payload.buildRequirementPayload({
      propertyId: 'P', sectionIds: ['S1'], resultIdentity: { jobId: 'pj', attemptNo: '1', manifestSha256: 'x' }
    }), /attemptNo/, 'string attemptNo rejected')
    assert.throws(() => payload.buildRequirementPayload({
      propertyId: 'P', sectionIds: ['S1'], resultIdentity: { jobId: 'pj', attemptNo: 1 }
    }), /manifestSha256/)
  })

  await test('cmpJobId optional: dropped when not a non-empty string', () => {
    const p = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010', sectionIds: ['S1'],
      resultIdentity: { jobId: 'pj', attemptNo: 1, manifestSha256: 'ab' }
    })
    assert.strictEqual(p.resultIdentity.cmpJobId, null)
    const p2 = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010', sectionIds: ['S1'],
      resultIdentity: { jobId: 'pj', attemptNo: 1, manifestSha256: 'ab', cmpJobId: 'cmpj-9' }
    })
    assert.strictEqual(p2.resultIdentity.cmpJobId, 'cmpj-9')
  })

  await test('sectionIds normalized: deduped, non-string dropped, order preserved', () => {
    const p = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010',
      sectionIds: ['S2', 'S1', 'S2', '', 42, null, 'S1'],
      resultIdentity: identity
    })
    assert.deepStrictEqual(p.sectionIds, ['S2', 'S1'])
  })

  await test('includeDescendants normalized to strict boolean', () => {
    const p = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010', sectionIds: ['S1'], includeDescendants: 'yes', resultIdentity: identity
    })
    assert.strictEqual(p.includeDescendants, false)
    const p2 = payload.buildRequirementPayload({
      propertyId: 'CMP-REQ-0010', sectionIds: ['S1'], includeDescendants: true, resultIdentity: identity
    })
    assert.strictEqual(p2.includeDescendants, true)
  })

  await test('propertyId required and must be a string', () => {
    assert.throws(() => payload.buildRequirementPayload({ sectionIds: [], resultIdentity: identity }), /propertyId/)
    assert.throws(() => payload.buildRequirementPayload({ propertyId: 42, sectionIds: [], resultIdentity: identity }), /propertyId/)
  })

  await test('sectionIds must be an array', () => {
    assert.throws(() => payload.buildRequirementPayload({ propertyId: 'P', resultIdentity: identity }), /sectionIds/)
    assert.throws(() => payload.buildRequirementPayload({ propertyId: 'P', sectionIds: 'S1', resultIdentity: identity }), /sectionIds/)
  })

  await test('legacy buildPropertyPayload still requires businessObjectId (backward compat)', () => {
    // 旧演示装配器行为不变：businessObjectId 必填（既有 cmp-payload.cjs 依赖）
    assert.throws(() => payload.buildPropertyPayload({ propertyId: 'P', sectionIds: [] }), /businessObjectId/)
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
