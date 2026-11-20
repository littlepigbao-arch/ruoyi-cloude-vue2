// 清册前端纯逻辑回归：幂等键会话、上传缓存、文案与文件校验。
// 无真实浏览器/无后端/无网络（对照 tests/cmp/cmp-payload.cjs 的组织方式）。
const path = require('path')
const assert = require('assert')
const idem = require(path.resolve(__dirname, '../../src/api/inventory/idempotency'))
const text = require(path.resolve(__dirname, '../../src/api/inventory/statusText'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

function fakeFile (name, size, lastModified) {
  return { name: name, size: size, lastModified: lastModified }
}

;(async () => {
  await test('uuid matches RFC 4122 v4 (200 rounds)', () => {
    for (let i = 0; i < 200; i++) {
      assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(idem.uuid()))
    }
  })

  await test('key store reuses key for identical params and file', () => {
    let n = 0
    const keys = idem.createKeyStore(() => 'k' + (++n))
    const a = fakeFile('a.xlsx', 10, 1)
    assert.strictEqual(keys.keyFor(['module', a, a]), 'k1')
    assert.strictEqual(keys.keyFor(['module', a, a]), 'k1')
  })

  await test('key store renews when type or file changes', () => {
    let n = 0
    const keys = idem.createKeyStore(() => 'k' + (++n))
    const a = fakeFile('a.xlsx', 10, 1)
    const b = fakeFile('b.xlsx', 10, 1)
    assert.strictEqual(keys.keyFor(['module', a, a]), 'k1')
    assert.strictEqual(keys.keyFor(['module', a, b]), 'k2')
    assert.strictEqual(keys.keyFor(['device', a, b]), 'k3')
  })

  await test('key store renews for same params after renew (new round)', () => {
    let n = 0
    const keys = idem.createKeyStore(() => 'k' + (++n))
    const a = fakeFile('a.xlsx', 10, 1)
    keys.keyFor(['module', a, a])
    assert.strictEqual(keys.renew(), 'k2')
    assert.strictEqual(keys.keyFor(['module', a, a]), 'k2')
  })

  await test('upload cache reuses file_id for the same file', async () => {
    let uploads = 0
    const cache = idem.createUploadCache(async () => ({ file_id: 'id-' + (++uploads) }))
    const file = fakeFile('ref.xlsx', 100, 1)
    assert.strictEqual(await cache(file), 'id-1')
    assert.strictEqual(await cache(file), 'id-1')
    assert.strictEqual(uploads, 1)
  })

  await test('upload cache re-uploads after failure and file change', async () => {
    let uploads = 0
    let fail = true
    const cache = idem.createUploadCache(async () => {
      uploads++
      if (fail) throw new Error('network down')
      return { file_id: 'id-' + uploads }
    })
    const file = fakeFile('ref.xlsx', 100, 1)
    await assert.rejects(() => cache(file))
    fail = false
    assert.strictEqual(await cache(file), 'id-2')
    const other = fakeFile('other.xlsx', 100, 1)
    assert.strictEqual(await cache(other), 'id-3')
    assert.strictEqual(uploads, 3)
  })

  await test('status text and tag type mapping', () => {
    assert.strictEqual(text.statusText('queued'), '排队中')
    assert.strictEqual(text.statusType('succeeded'), 'success')
    assert.strictEqual(text.statusText('weird'), '未知状态')
  })

  await test('role text joins and translates roles', () => {
    assert.strictEqual(text.roleText('previous'), '上一版')
    assert.strictEqual(text.roleText('module,device'), '设计模块、机载设备')
    assert.strictEqual(text.roleText(''), '')
  })

  await test('errorText rewrites leading role code and appends when missing', () => {
    assert.strictEqual(text.errorText({ message: 'current 缺少列：DDM版本', role: 'current' }), '本次 缺少列：DDM版本')
    assert.strictEqual(text.errorText({ message: 'previous 无法打开：File is not a zip file', role: 'previous' }), '上一版 无法打开：File is not a zip file')
    assert.strictEqual(text.errorText({ message: '比较处理失败', role: 'current' }), '比较处理失败（文件：本次）')
    assert.strictEqual(text.errorText({ message: '报告存储失败', role: 'module,device' }), '报告存储失败（文件：设计模块、机载设备）')
    assert.strictEqual(text.errorText(null), '')
  })

  await test('checkFile validates extension, empty and size limit', () => {
    const LIMIT = 64 * 1024 * 1024
    assert.strictEqual(text.checkFile(null, LIMIT), '请选择文件')
    assert.ok(/\.xlsx/.test(text.checkFile(fakeFile('a.xls', 10, 1), LIMIT)))
    assert.ok(/空文件/.test(text.checkFile(fakeFile('a.xlsx', 0, 1), LIMIT)))
    assert.ok(/超过 64 MiB/.test(text.checkFile(fakeFile('a.xlsx', LIMIT + 1, 1), LIMIT, '上一版清册')))
    assert.strictEqual(text.checkFile(fakeFile('a.XLSX', LIMIT, 1), LIMIT, '上一版清册'), '')
  })

  await test('formatSize renders human readable sizes', () => {
    assert.strictEqual(text.formatSize(512), '512 B')
    assert.strictEqual(text.formatSize(2048), '2.0 KB')
    assert.strictEqual(text.formatSize(64 * 1024 * 1024), '64.0 MB')
  })

  console.log('\n' + passed + ' passed, ' + failures + ' failed')
  if (failures) process.exit(1)
})()
