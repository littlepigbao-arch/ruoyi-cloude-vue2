// CMP 错误分类回归（契约 §6、§8 任务书错误种类）：
// 404/409/422/502/503/504 + 断网 → NOT_FOUND | NOT_READY | INTEGRITY | CONFLICT |
// VALIDATION | UNKNOWN_SYNC | NETWORK | SERVER；blob 错误体（PDF/图片端点）也能正确分类。
// 无真实浏览器/无后端/无网络。
const path = require('path')
const assert = require('assert')
const errors = require(path.resolve(__dirname, '../../src/api/cmp/errors'))

let passed = 0
let failures = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const K = errors.KINDS

;(async () => {
  await test('404 → NOT_FOUND', () => {
    const r = errors.classifyHttp({ httpStatus: 404, businessCode: '404', message: 'DOCUMENT_NOT_FOUND' })
    assert.strictEqual(r.ok, false)
    assert.strictEqual(r.kind, K.NOT_FOUND)
    assert.strictEqual(r.httpStatus, 404)
  })
  await test('409 RESULT_INTEGRITY → INTEGRITY; RESULT_NOT_READY/UNAVAILABLE → NOT_READY; others → CONFLICT', () => {
    assert.strictEqual(errors.classifyHttp({ httpStatus: 409, businessCode: 'RESULT_INTEGRITY' }).kind, K.INTEGRITY)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 409, businessCode: 'RESULT_NOT_READY' }).kind, K.NOT_READY)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 409, businessCode: 'RESULT_UNAVAILABLE' }).kind, K.NOT_READY)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 409, businessCode: 'IDEMPOTENCY_CONFLICT' }).kind, K.CONFLICT)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 409, businessCode: 'CANCEL_NOT_ALLOWED' }).kind, K.CONFLICT)
  })
  await test('422 → VALIDATION (also 400/413/416)', () => {
    assert.strictEqual(errors.classifyHttp({ httpStatus: 422 }).kind, K.VALIDATION)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 400, businessCode: '400' }).kind, K.VALIDATION)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 413, businessCode: 'UPLOAD_TOO_LARGE' }).kind, K.VALIDATION)
    assert.strictEqual(errors.classifyHttp({ httpStatus: 416, businessCode: 'RANGE_NOT_SATISFIABLE' }).kind, K.VALIDATION)
  })
  await test('502/503/504 → UNKNOWN_SYNC (上游同步失败，对应 sync_state=UNKNOWN 待核对)', () => {
    for (const s of [502, 503, 504]) {
      const r = errors.classifyHttp({ httpStatus: s, message: 'UPSTREAM_UNAVAILABLE' })
      assert.strictEqual(r.kind, K.UNKNOWN_SYNC, 'status=' + s)
    }
  })
  await test('other 5xx → SERVER', () => {
    assert.strictEqual(errors.classifyHttp({ httpStatus: 500 }).kind, K.SERVER)
  })
  await test('no HTTP response (断网/超时) → NETWORK', () => {
    const r = errors.classifyHttp({ httpStatus: 0, message: 'Network Error' })
    assert.strictEqual(r.kind, K.NETWORK)
    assert.strictEqual(r.httpStatus, 0)
  })
  await test('ok() shapes success results', () => {
    const r = errors.ok({ a: 1 })
    assert.deepStrictEqual(r, { ok: true, data: { a: 1 } })
  })
  await test('classifyAxiosError maps envelope code from JSON body', async () => {
    const err = { response: { status: 409, data: { code: 409, msg: '结果校验失败' } } }
    const r = await errors.classifyAxiosError(err)
    assert.strictEqual(r.kind, K.CONFLICT)
    assert.strictEqual(r.message, '结果校验失败')
    const err2 = { response: { status: 502, data: { code: 502, msg: '上游不可用' } } }
    assert.strictEqual((await errors.classifyAxiosError(err2)).kind, K.UNKNOWN_SYNC)
  })
  await test('classifyAxiosError maps blob error bodies (PDF/image endpoints)', async () => {
    const blob = new Blob([JSON.stringify({ code: 404, msg: 'ASSET_NOT_FOUND' })], { type: 'application/json' })
    const err = { response: { status: 404, data: blob }, message: 'fail' }
    const r = await errors.classifyAxiosError(err)
    assert.strictEqual(r.kind, K.NOT_FOUND)
    assert.strictEqual(r.message, 'ASSET_NOT_FOUND')
  })
  await test('classifyAxiosError without response → NETWORK', async () => {
    const r = await errors.classifyAxiosError({ message: 'Network Error', code: 'ERR_NETWORK' })
    assert.strictEqual(r.kind, K.NETWORK)
    const r2 = await errors.classifyAxiosError(null)
    assert.strictEqual(r2.kind, K.NETWORK)
  })
  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
