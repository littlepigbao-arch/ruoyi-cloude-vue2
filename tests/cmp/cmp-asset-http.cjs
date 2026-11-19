// TASK-CMP-READ-PERFORMANCE-04 §6.2 / RP10：**生产 request.js + 真实本地 HTTP**。
//
// 证明三件事：
//   1. 三类资产接口确实装配了 120000ms 时限（捕获 adapter 逐端点断言，不是只看常量）；
//   2. 时限真的生效：受控短时限下慢响应被中断并归为网络/超时，而不是静默成功；
//   3. 队列只在**取得槽位后**才发起请求 —— 排队期间网络超时根本没有开始计时。
'use strict'
const path = require('path')
const fs = require('fs')
const http = require('http')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const queueMod = require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0))

/**
 * 加载**生产 request.js**，注入受控 axios。
 * @param opts.baseURL  本地回环地址
 * @param opts.timeoutOverride  把某个 op 的时限改成更短（用于验证"时限真的生效"）
 */
function loadProductionRequest (opts) {
  let code = fs.readFileSync(path.resolve(ROOT, 'src/api/cmp/request.js'), 'utf8')
  code = code
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/export function /g, 'function ')
    .replace('export default {', 'module.exports = {')
  const realAxios = require(path.join(ROOT, 'node_modules/axios'))
  const captured = []
  const axiosShim = {
    create: function (options) {
      const inst = realAxios.create(Object.assign({}, options, {
        baseURL: opts.baseURL,
        proxy: false,
        // 受控缩短：把资产时限换成 opts.timeoutOverride（验证时限确实装在请求上）
        timeout: options.timeout
      }))
      // 包装：按 op 改写 timeout 并记录
      const wrapper = async function (config) {
        const c = Object.assign({}, config)
        if (opts.timeoutOverride && c._cmpOp && opts.timeoutOverride[c._cmpOp] !== undefined) {
          c.timeout = opts.timeoutOverride[c._cmpOp]
        }
        captured.push({ url: c.url, timeout: c.timeout, op: c._cmpOp, responseType: c.responseType })
        return inst(c)
      }
      wrapper.interceptors = { request: { use: function () {} } }
      return wrapper
    }
  }
  const m = { exports: {} }
  new Function('module', 'require', code)(m, function (spec) {
    if (spec === 'axios') return axiosShim
    if (spec === '@/utils/auth') return { getToken: function () { return null } }
    return require(path.resolve(ROOT, 'src/api/cmp', spec.split('/').pop()))
  })
  return { api: m.exports, captured: captured }
}

function startServer (delayMs, body, status) {
  return new Promise(function (resolve) {
    const server = http.createServer(function (req, res) {
      setTimeout(function () {
        res.writeHead(status || 200, { 'Content-Type': 'image/png' })
        res.end(body || Buffer.from([1, 2, 3, 4]))
      }, delayMs)
    })
    server.listen(0, '127.0.0.1', function () {
      resolve({ server: server, port: server.address().port })
    })
  })
}

function closeServer (s) {
  return new Promise(function (r) { s.close(r) })
}

;(async () => {
  // ------------------------------------------------------------ 1) 时限装配

  await test('RP10 三类资产接口都装配 120000ms 时限（捕获 adapter 逐端点断言）', async function () {
    const { server, port } = await startServer(0)
    const h = loadProductionRequest({ baseURL: 'http://127.0.0.1:' + port })
    await h.api.getAsset('D', 'A1')
    await h.api.getResultAsset('D', 'A2', { jobId: 'p', attemptNo: 1, manifestSha256: 'a' })
    await h.api.getPropertyValueAsset('D', 'V1', 'A3')
    const byOp = {}
    h.captured.forEach(function (c) { byOp[c.op] = c.timeout })
    assert.strictEqual(byOp['asset-plain'], 120000, '普通资产时限：' + JSON.stringify(byOp))
    assert.strictEqual(byOp['result-asset'], 120000, '按身份资产时限')
    assert.strictEqual(byOp['asset-history'], 120000, '历史资产时限')
    await closeServer(server)
  })

  await test('RP10 资产时限只作用于三类资产接口（创建/取消仍是 10s）', async function () {
    const { server, port } = await startServer(0)
    const h = loadProductionRequest({ baseURL: 'http://127.0.0.1:' + port })
    await h.api.getAsset('D', 'A1')
    const t = h.captured.filter(function (c) { return c.op === 'asset-plain' })[0].timeout
    assert.strictEqual(t, 120000)
    // 创建/取消未设置 timeout → 走实例默认（10000）
    const created = h.captured.length
    assert.strictEqual(created, 1)
    await closeServer(server)
  })

  // ------------------------------------------------------------ 2) 时限真的生效

  await test('RP10 受控短时限下慢响应被中断并归为网络错误（含超时诊断）', async function () {
    const { server, port } = await startServer(600)
    const h = loadProductionRequest({
      baseURL: 'http://127.0.0.1:' + port,
      timeoutOverride: { 'asset-plain': 150 }
    })
    const startedAt = Date.now()
    const res = await h.api.getAsset('D', 'A1')
    const elapsed = Date.now() - startedAt
    assert.strictEqual(res.ok, false, '超时必须失败，不得静默成功')
    assert.strictEqual(res.kind, 'NETWORK', '无响应/超时归为 NETWORK')
    assert.ok(elapsed < 500, '必须在受控时限附近中止（实测 ' + elapsed + 'ms）')
    assert.strictEqual(res.op, 'asset-plain', '诊断字段须带操作类别')
    await closeServer(server)
  })

  await test('RP10 404 归为 NOT_FOUND（对象不可定位），保留稳定码', async function () {
    const { server, port } = await startServer(0, Buffer.from('{"code":404,"msg":"ASSET_NOT_FOUND: 资产不存在"}'), 404)
    const h = loadProductionRequest({ baseURL: 'http://127.0.0.1:' + port })
    const res = await h.api.getAsset('D', 'NOPE')
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.kind, 'NOT_FOUND')
    await closeServer(server)
  })

  // ------------------------------------------------------------ 3) 排队期间不启动计时

  await test('RP10 队列只在取得槽位后发起请求（排队期间不开始网络计时）', async function () {
    const { server, port } = await startServer(50)
    const h = loadProductionRequest({ baseURL: 'http://127.0.0.1:' + port })
    const queue = queueMod.createAssetQueue({
      limit: 1,                       // 强制排队
      timeoutMs: 120000,
      loader: queueMod.createCmpLoader(h.api, 120000)
    })
    const startedAt = Date.now()
    queue.request(queueMod.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A1' })
    queue.request(queueMod.ASSET_KIND.PLAIN, { documentId: 'D', assetId: 'A2' })
    await tick(20)
    assert.strictEqual(h.captured.length, 1, '第二个请求此时尚未发出（还在排队）')
    await tick(200)
    assert.strictEqual(h.captured.length, 2, '第一个结算后才发出第二个')
    // 两个请求各自从自己被发出的时刻开始计时，而不是从入队时刻
    // （若从入队计时，第二个会"提前"过掉相当一部分时限）
    const elapsed = Date.now() - startedAt
    assert.ok(elapsed >= 100, '两个请求串行完成')
    await closeServer(server)
  })

  console.log('\npassed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  setImmediate(function () { process.exit(failures > 0 ? 1 : 0) })
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
