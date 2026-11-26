// r15 P1：AI 填充生产请求层——同一文档的两个结果身份**不得合并**（真实 Axios + 本机 HTTP 回环）。
//
// 复现复核者的场景：同一文档、两个解析版本并发请求 → 服务端须收到**两次** POST，
// 且两个调用各自拿到自己的响应（而不是第二次拿到第一次的结果）。
// 另验：同一身份重复请求仍合并（在途去重不被削弱）；目录版本不同不合并。
'use strict'
const path = require('path')
const fs = require('fs')
const http = require('http')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')

function loadProductionRequest (baseURL, capture) {
  let code = fs.readFileSync(path.join(ROOT, 'src/api/cmp/request.js'), 'utf8')
  code = code
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/export function /g, 'function ')
    .replace('export default {', 'module.exports = {')
  const realAxios = require(path.join(ROOT, 'node_modules/axios'))
  const axiosShim = {
    create: function (options) {
      const inst = realAxios.create(Object.assign({}, options, { baseURL: baseURL, proxy: false }))
      const wrapper = function (config) {
      if (capture) capture.push(config)
      return inst(config)
    }
      wrapper.interceptors = { request: { use: function () {} } }
      return wrapper
    }
  }
  const m = { exports: {} }
  new Function('module', 'require', code)(m, function (spec) {
    if (spec === 'axios') return axiosShim
    if (spec === '@/utils/auth') return { getToken: function () { return null } }
    return require(path.join(ROOT, 'src/api/cmp', spec.split('/').pop()))
  })
  return m.exports
}

function startServer () {
  const posts = []
  const server = http.createServer(function (req, res) {
    let body = ''
    req.on('data', function (d) { body += d })
    req.on('end', function () {
      let parsed = null
      try { parsed = JSON.parse(body) } catch (e) { parsed = null }
      posts.push({ url: req.url, body: parsed })
      const jobId = parsed && parsed.resultIdentity ? parsed.resultIdentity.jobId : 'none'
      const delay = posts.length === 1 ? 60 : 10
      setTimeout(function () {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        // R 封套：业务数据放在 data，requestJson 解包后为 { ok, data }
        res.end(JSON.stringify({ code: 200, msg: 'ok', data: { jobId: jobId } }))
      }, delay)
    })
  })
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      resolve({ server: server, port: server.address().port, posts: posts })
    })
  })
}

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) {
    failures++; console.error('FAIL ' + name + ': ' + e.message)
  }
}

;(async function () {
  const srv = await startServer()
  const api = loadProductionRequest('http://127.0.0.1:' + srv.port)
  try {
    await test('同一文档两个结果身份 → 回环收到两次 POST，各自拿到自己的结果', async function () {
      srv.posts.length = 0
      const doc = 'cmp-doc-A0001'
      const p1 = api.previewAiFill(doc, {
        catalogVersion: 'cmp-requirements-v1',
        resultIdentity: { jobId: 'pj-OLD', attemptNo: 1, manifestSha256: 'sha-old' }
      })
      const p2 = api.previewAiFill(doc, {
        catalogVersion: 'cmp-requirements-v1',
        resultIdentity: { jobId: 'pj-NEW', attemptNo: 1, manifestSha256: 'sha-new' }
      })
      const [r1, r2] = await Promise.all([p1, p2])
      assert.strictEqual(srv.posts.length, 2, '两个结果身份须各自发出，实际 ' + srv.posts.length)
      // requestJson 返回 { ok, data } 封套
      assert.ok(r1.ok && r2.ok, '两次均应为成功封套')
      assert.strictEqual(r1.data.jobId, 'pj-OLD', '第一次调用须拿到旧身份结果')
      assert.strictEqual(r2.data.jobId, 'pj-NEW', '第二次调用须拿到新身份结果（不得复用旧结果）')
    })

    await test('同一身份但草稿不同（S1 vs S2）→ 各自发出，各自拿到自己的响应', async function () {
      srv.posts.length = 0
      const doc = 'cmp-doc-A0002'
      const id = { jobId: 'pj-SAME', attemptNo: 3, manifestSha256: 'sha-same' }
      const [r1, r2] = await Promise.all([
        api.previewAiFill(doc, { catalogVersion: 'cmp-requirements-v1', resultIdentity: id,
          manualDrafts: { 'CMP-REQ-0001': ['S1'] } }),
        api.previewAiFill(doc, { catalogVersion: 'cmp-requirements-v1', resultIdentity: id,
          manualDrafts: { 'CMP-REQ-0001': ['S2'] } })
      ])
      assert.strictEqual(srv.posts.length, 2, '草稿不同的请求须各自发出，实际 ' + srv.posts.length)
      const sentDrafts = srv.posts.map(function (p) {
        return p.body && p.body.manualDrafts && p.body.manualDrafts['CMP-REQ-0001'][0]
      }).sort()
      assert.deepStrictEqual(sentDrafts, ['S1', 'S2'], '服务端须分别收到 S1 与 S2')
      assert.ok(r1.ok && r2.ok, '两次均应为成功封套')
    })

    await test('同一身份同一输入重复请求 → 也不合并（AI 填充取消在途共用）', async function () {
      srv.posts.length = 0
      const doc = 'cmp-doc-A0004'
      const body = {
        catalogVersion: 'cmp-requirements-v1',
        resultIdentity: { jobId: 'pj-X', attemptNo: 1, manifestSha256: 'sha-x' }
      }
      await Promise.all([api.previewAiFill(doc, body), api.previewAiFill(doc, body)])
      assert.strictEqual(srv.posts.length, 2, 'AI 填充不再合并在途请求，实际 ' + srv.posts.length)
    })

    await test('AI 预览使用长超时（覆盖约 7 分钟调用，不能沿用 120s）', async function () {
      const captured = []
      const api2 = loadProductionRequest('http://127.0.0.1:' + srv.port, captured)
      await api2.previewAiFill('cmp-doc-timeout', {
        catalogVersion: 'cmp-requirements-v1',
        resultIdentity: { jobId: 'pj-t', attemptNo: 1, manifestSha256: 'sha-t' }
      })
      assert.strictEqual(captured.length, 1, '应发出一次预览请求')
      assert.strictEqual(captured[0].timeout, 660000,
        'AI 预览超时必须为 660s（≥ 网关 600s），实际 ' + captured[0].timeout)
    })

    await test('目录版本不同 → 不合并', async function () {
      srv.posts.length = 0
      const doc = 'cmp-doc-A0003'
      const id = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' }
      await Promise.all([
        api.previewAiFill(doc, { catalogVersion: 'cmp-requirements-v1', resultIdentity: id }),
        api.previewAiFill(doc, { catalogVersion: 'cmp-requirements-v2', resultIdentity: id })
      ])
      assert.strictEqual(srv.posts.length, 2, '目录版本不同须各自发出，实际 ' + srv.posts.length)
    })
  } finally {
    srv.server.close()
  }
  console.log('---')
  console.log(passed + ' passed, ' + failures + ' failed')
  if (failures > 0) process.exitCode = 1
})()
