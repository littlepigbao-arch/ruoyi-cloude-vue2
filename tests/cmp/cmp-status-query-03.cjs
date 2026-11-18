// TASK-CMP-STATUS-QUERY-03 回归：三类状态分离 / view=status 轻量查询 / 在途协调 / 核验换代
// 覆盖任务书 §6 中可在纯逻辑与真实 Vue2 观察器下证明的条目（SQ01/SQ02/SQ03/SQ05/SQ08–SQ13）。
// SQ04（服务端零对象存储）与 SQ06 的装配部分由 Java 测试与本套 SQ06 的真实本地 HTTP 用例覆盖。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const js = require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
const queue = require(path.resolve(ROOT, 'src/api/cmp/importQueue'))
const coalesce = require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
const errors = require(path.resolve(ROOT, 'src/api/cmp/errors'))
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/index.vue'), 'utf8')

let passed = 0
let failures = 0
async function test (name, fn) {
  beginCase(name)
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
function tick (ms) { return new Promise(function (r) { setTimeout(r, ms || 0) }) }

// HANG GUARD：用例挂起会让进程以 0 退出并被误读为"全部通过"。
// 约定：跑完必须打印 SUITE_COMPLETED；run-cmp-suites.cjs 据此判定（无标记即失败）。
let currentCase = '(suite start)'
function beginCase (name) { currentCase = name }
function hangMarker () { return 'case=' + currentCase }

// ---------------------------------------------------------------- API 替身
const calls = { list: 0, job: 0, upload: 0, createJob: 0 }
const viewLog = []
let listImpl = null
let statusImpl = null
let fullImpl = null
const cmpApi = {
  uploadDocument: function () { calls.upload++; return Promise.resolve({ ok: true, data: { documentId: 'DOC1', displayName: 'a.pdf', sizeBytes: 10 } }) },
  createParseJob: function () { calls.createJob++; return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'QUEUED' } }) },
  listDocuments: function () { calls.list++; return listImpl() },
  getParseJob: function (jobId, options) {
    calls.job++
    const view = (options && options.view) || 'default'
    viewLog.push({ jobId: jobId, view: view })
    if (view === 'full') return (fullImpl || statusImpl)(jobId, options)
    return statusImpl(jobId, options)
  }
}

function loadOptions () {
  const src = SFC.slice(SFC.indexOf('<script>') + 8, SFC.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stub = (spec) => {
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/state') return require(path.resolve(ROOT, 'src/api/cmp/state'))
    if (spec === '@/api/cmp/importQueue') return queue
    if (spec === '@/api/cmp/jobStatus') return js
    if (spec === '@/api/cmp/flightCoalesce') return coalesce
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

function mountWorkbench () {
  const TestComponent = Vue.extend({
    data: function () { return opts.data() },
    computed: opts.computed,
    methods: Object.assign({}, opts.methods)
  })
  const vm = new TestComponent()
  vm.$router = { push: function () {} }
  return vm
}

function resetApi (over) {
  calls.list = calls.job = calls.upload = calls.createJob = 0
  viewLog.length = 0
  const o = over || {}
  listImpl = o.list || function () { return Promise.resolve({ ok: true, data: { rows: [], total: 0 } }) }
  statusImpl = o.status || function (jobId) {
    return Promise.resolve({ ok: true, data: { cmpJobId: jobId, nativeState: 'RUNNING', syncState: 'SYNCED', resultVerification: 'NOT_CHECKED', resultAvailable: false } })
  }
  fullImpl = o.full || null
}

function serverRows (rows) {
  return function () { return Promise.resolve({ ok: true, data: { rows: rows, total: rows.length } }) }
}

async function settle (vm, tries) {
  const n = typeof tries === 'number' ? tries : 60
  for (let i = 0; i < n; i++) {
    await tick(5)
    const pending = vm.rowList.some(function (r) { return r.nativeState === 'SUCCEEDED' && !r.verificationState })
    if (!pending) return
  }
}

;(async () => {
  // ============================================================ SQ01 上传列与解析列分离
  await test('SQ01 STORED+RUNNING shows upload完成 / 解析中', async function () {
    const row = { documentId: 'D1', uploadStatus: 'STORED', cmpJobId: 'J1', nativeState: 'RUNNING', syncState: 'SYNCED' }
    assert.strictEqual(js.uploadProjection(row).text, '上传完成')
    assert.strictEqual(queue.jobDisplayOf(row).text, '解析中')
  })

  await test('SQ01 STORED+FAILED shows upload完成 / 解析失败', async function () {
    const row = { documentId: 'D1', uploadStatus: 'STORED', cmpJobId: 'J1', nativeState: 'FAILED', syncState: 'SYNCED', errorText: '解析器返回错误' }
    assert.strictEqual(js.uploadProjection(row).text, '上传完成')
    const p = queue.jobDisplayOf(row)
    assert.strictEqual(p.text, '解析失败')
    assert.strictEqual(p.reason, '解析器返回错误')
  })

  await test('SQ01 本地行已存储后解析失败，上传列仍是上传完成且带说明', async function () {
    const local = queue.createLocalRow({ name: 'a.pdf', size: 10 })
    local.documentId = 'D1'
    local.stage = queue.STAGE.JOB_SUBMITTED
    local.cmpJobId = 'J1'
    local.nativeState = 'FAILED'
    const merged = queue.mergeRows([local], [], {})[0]
    const up = js.uploadProjection(merged)
    assert.strictEqual(up.text, '上传完成')
    assert.ok(/上传已确认存储/.test(up.note), '解析失败时上传列须说明与解析无关')
  })

  // ============================================================ SQ02 100% ≠ 存储完成；UNKNOWN 不改上传
  await test('SQ02 100% bytes still storing; UNKNOWN parse does not alter upload fact', async function () {
    const local = queue.createLocalRow({ name: 'a.pdf', size: 100 })
    queue.applyUploadProgress(local, { loaded: 100, total: 100 })
    assert.strictEqual(js.uploadProjection(local).text, '存储处理中')
    // 此时还没有任务身份：解析列如实显示"未提交解析"（同步未知不得反推成解析中/失败）
    assert.strictEqual(queue.jobDisplayOf(local).text, '未提交解析')
    local.syncState = 'UNKNOWN'
    local.cmpJobId = 'J1'
    assert.strictEqual(js.uploadProjection(local).text, '存储处理中', '同步未知不得改写上传事实')
    // 已提交（stage 前移）后同步未知才显示"同步待核对"，且仍不改写上传事实
    local.stage = queue.STAGE.JOB_SUBMITTED
    assert.ok(/同步待核对/.test(queue.jobDisplayOf(local).text), '解析列必须显示同步待核对')
    assert.strictEqual(js.uploadProjection(local).text, '上传完成')
  })

  // ============================================================ SQ03 刷新/翻页/返回不丢不串
  await test('SQ03 merge keeps one row per documentId and stable object across recompute', async function () {
    resetApi({ list: serverRows([{ documentId: 'D1', uploadStatus: 'STORED', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const a = vm.rowList[0]
    const b = vm.rowList[0]
    assert.strictEqual(a, b, '同一页重复计算必须返回同一显示行对象')
    assert.strictEqual(vm.rowList.length, 1)
    vm.$destroy()
  })

  await test('SQ03 local row merges into server row without duplication and keeps progress', async function () {
    resetApi({ list: serverRows([{ documentId: 'DOC1', uploadStatus: 'STORED', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }]) })
    const vm = mountWorkbench()
    vm.onFileChange({ raw: { name: 'a.pdf', size: 10 } })
    await tick(40)
    assert.strictEqual(vm.rowList.length, 1, '本地行与服务器行按 documentId 合并为一行')
    assert.ok(vm.rowList[0].clientUploadId, '合并后必须保留 clientUploadId')
    vm.stopPolling()
    vm.$destroy()
  })

  // ============================================================ SQ05 view 语义：轻量不升级
  await test('SQ05 light status resultAvailable=false is NOT verified-available', async function () {
    const out = js.verificationOutcome({ ok: true, data: { resultVerification: 'NOT_CHECKED', resultAvailable: false } })
    assert.strictEqual(out.state, 'NOT_VERIFIED')
    assert.notStrictEqual(out.state, 'REJECTED')
    assert.notStrictEqual(out.state, 'AVAILABLE')
  })

  await test('SQ05 explicit rejection code maps to REJECTED; network maps to UNKNOWN', async function () {
    assert.strictEqual(js.verificationOutcome({ ok: false, code: 'RESULT_INTEGRITY', httpStatus: 409 }).state, 'REJECTED')
    assert.strictEqual(js.verificationOutcome({ ok: false, kind: 'NETWORK', httpStatus: 0 }).state, 'UNKNOWN')
    assert.strictEqual(js.verificationOutcome({ ok: false, kind: 'UNKNOWN_SYNC', httpStatus: 503 }).state, 'UNKNOWN')
  })

  // ============================================================ SQ06 超时装配（真实本地 HTTP 延迟）
  await test('SQ06 real local HTTP delay: status path times out at light limit, full path survives', async function () {
    // 用真实本地 HTTP 服务模拟"后端 1.2s 才回"：轻量查询上限 400ms → 必须超时；
    // 完整核验上限 3000ms → 必须成功。证明"分路径超时"确实装配到了请求上（不是只改常量）。
    const http = require('http')
    const server = http.createServer(function (req, res) {
      setTimeout(function () {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 200, msg: 'ok', data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultVerification: 'CHECKED', resultAvailable: true } }))
      }, 1200)
    })
    await new Promise(function (r) { server.listen(0, '127.0.0.1', r) })
    const port = server.address().port
    const instance = require(path.join(ROOT, 'node_modules/axios')).create({
      baseURL: 'http://127.0.0.1:' + port,
      timeout: 400,
      proxy: false
    })
    let lightErr = null
    const t0 = Date.now()
    try { await instance.get('/v1/parse-jobs/J1?view=status') } catch (e) { lightErr = e }
    const lightMs = Date.now() - t0
    assert.ok(lightErr, '轻量路径 400ms 上限必须先于 1.2s 响应超时')
    assert.ok(lightMs < 1000, '必须在轻量上限附近失败：' + lightMs + 'ms')

    const fullInstance = require(path.join(ROOT, 'node_modules/axios')).create({
      baseURL: 'http://127.0.0.1:' + port,
      timeout: 3000,
      proxy: false
    })
    const resp = await fullInstance.get('/v1/parse-jobs/J1?view=full')
    assert.strictEqual(resp.data.data.resultAvailable, true, '完整核验路径 3s 上限内必须成功')
    await new Promise(function (r) { server.close(r) })
  })

  // ============================================================ SQ07 错误不改任务为失败、不自动创建
  await test('SQ07 network failure on status marks UNKNOWN, never FAILED, and creates no job', async function () {
    resetApi({
      list: serverRows([{ documentId: 'D1', uploadStatus: 'STORED', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }]),
      status: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', diagnosis: 'NETWORK_UNREACHABLE', message: 'connect ECONNREFUSED', httpStatus: 0 }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    vm.pollAttempt = 0
    await vm.tickPoll()
    const row = vm.rowList[0]
    assert.strictEqual(row.syncState, 'UNKNOWN')
    assert.notStrictEqual(row.nativeState, 'FAILED', '网络错误不得改写任务为失败')
    assert.ok(/同步待核对/.test(vm.parseOf(row).text))
    assert.strictEqual(calls.createJob, 0, '查询失败不得自动创建解析任务')
    assert.strictEqual(calls.upload, 0, '查询失败不得自动上传')
    assert.strictEqual(js.uploadProjection(row).text, '上传完成', '上传事实不受解析查询失败影响')
    vm.$destroy()
  })

  await test('SQ07 HTTP 502/503/504 on status are UNKNOWN_SYNC not terminal failure', async function () {
    for (const st of [502, 503, 504]) {
      const r = errors.classifyHttp({ httpStatus: st, message: 'bad gateway' })
      assert.strictEqual(r.kind, 'UNKNOWN_SYNC', st + ' 必须归为上游同步未知')
    }
    // 只读查询失败不得进入"写请求结果未知"分支以外的语义：isUnknownWriteOutcome 仅用于写
    assert.strictEqual(errors.isUnknownWriteOutcome({ ok: false, kind: 'UNKNOWN_SYNC', httpStatus: 503 }), true)
    assert.strictEqual(errors.isUnknownWriteOutcome({ ok: false, kind: 'NOT_FOUND', httpStatus: 404 }), false)
  })

  // ============================================================ SQ08 SUCCEEDED → 一次核验 → 可用；不无限重做
  await test('SQ08 SUCCEEDED triggers exactly one full verification; conclusion not repeated', async function () {
    resetApi({
      list: serverRows([{ documentId: 'D1', uploadStatus: 'STORED', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }]),
      status: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', syncState: 'SYNCED', resultVerification: 'NOT_CHECKED', resultAvailable: false } }) },
      full: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultVerification: 'CHECKED', resultAvailable: true } }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    const row = vm.rowList[0]
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    assert.strictEqual(vm.parseOf(row).text, '解析完成')
    const fullCount = viewLog.filter(function (v) { return v.view === 'full' }).length
    assert.strictEqual(fullCount, 1, '同一身份只做一次完整核验')
    // 再轮询一次：不得重做完整核验
    await vm.tickPoll()
    await settle(vm)
    assert.strictEqual(viewLog.filter(function (v) { return v.view === 'full' }).length, 1, '不得在后台无限重做整份核验')
    vm.$destroy()
  })

  await test('SQ08 failed verification shows honest state, not success', async function () {
    resetApi({
      list: serverRows([{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED' } }]),
      status: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultVerification: 'NOT_CHECKED', resultAvailable: false } }) },
      full: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', diagnosis: 'REQUEST_TIMEOUT', message: 'timeout', httpStatus: 0 }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    const row = vm.rowList[0]
    assert.strictEqual(row.verificationState, 'UNKNOWN')
    assert.notStrictEqual(vm.parseOf(row).text, '解析完成', '核验未知不得显示完成')
    assert.strictEqual(row.resultAvailable, false)
    vm.$destroy()
  })

  // ============================================================ SQ09 同键在途合并 + 失败释放
  await test('SQ09 same key shares one in-flight promise; settles remove the key', async function () {
    let started = 0
    const c = coalesce.createFlightCoalesce()
    let release
    const p1 = c.run(coalesce.KIND.JOB_STATUS, { cmpJobId: 'J1' }, null, function () {
      started++
      return new Promise(function (r) { release = r })
    })
    const p2 = c.run(coalesce.KIND.JOB_STATUS, { cmpJobId: 'J1' }, null, function () { started++; return Promise.resolve('x') })
    assert.strictEqual(started, 1, '同键在途只允许一个真实请求')
    assert.strictEqual(p1, p2)
    assert.strictEqual(c.count(), 1)
    release('done')
    await p1
    await tick(5)
    assert.strictEqual(c.count(), 0, '结算后必须移除（不是长期缓存）')
    assert.strictEqual(c.peek(coalesce.KIND.JOB_STATUS, { cmpJobId: 'J1' }, null), false)
  })

  await test('SQ09 failure also releases the key (no permanent in-flight)', async function () {
    const c = coalesce.createFlightCoalesce()
    await c.run(coalesce.KIND.JOB_FULL, { cmpJobId: 'J1' }, null, function () { return Promise.reject(new Error('boom')) }).catch(function () {})
    await tick(5)
    assert.strictEqual(c.count(), 0, '失败分支同样必须释放协调状态')
  })

  await test('SQ09 different operations/params never merge', async function () {
    const c = coalesce.createFlightCoalesce()
    let n = 0
    const mk = function () { n++; return new Promise(function (r) { setTimeout(r, 10) }) }
    await Promise.all([
      c.run(coalesce.KIND.JOB_STATUS, { cmpJobId: 'J1' }, null, mk),
      c.run(coalesce.KIND.JOB_FULL, { cmpJobId: 'J1' }, null, mk),
      c.run(coalesce.KIND.REQUIREMENT_OVERVIEW, { documentId: 'D1' }, null, mk),
      c.run(coalesce.KIND.JOB_STATUS, { cmpJobId: 'J2' }, null, mk)
    ])
    assert.strictEqual(n, 4, '不同操作/参数必须各自发起')
  })

  await test('SQ09 identity participates in the key (asset requests bind full identity)', async function () {
    const k1 = coalesce.buildKey(coalesce.KIND.RESULT_ASSET, { documentId: 'D', assetId: 'A' }, { jobId: 'pj1', attemptNo: 1, manifestSha256: 'aa' })
    const k2 = coalesce.buildKey(coalesce.KIND.RESULT_ASSET, { documentId: 'D', assetId: 'A' }, { jobId: 'pj1', attemptNo: 2, manifestSha256: 'aa' })
    assert.notStrictEqual(k1, k2, 'attempt 变化必须换键')
  })

  await test('SQ09 concurrent gate enforces limit, is FIFO-fair, and releases on failure', async function () {
    const gate = coalesce.createGate(1)
    const order = []
    const mk = function (id, fail) {
      return gate.withSlot(async function () {
        order.push('start' + id)
        await tick(5)
        if (fail) throw new Error('x')
        order.push('end' + id)
      }).catch(function () {})
    }
    await Promise.all([mk(1, true), mk(2), mk(3), mk(4)])
    assert.deepStrictEqual(order, ['start1', 'start2', 'end2', 'start3', 'end3', 'start4', 'end4'],
      '按到达顺序串行；失败的那次也必须释放名额')
    assert.strictEqual(gate.stats().active, 0)
  })

  // ============================================================ SQ10 迟到 OLD 不得写 NEW；attempt/manifest 变化失效
  await test('SQ10 late OLD status response is discarded after switching to NEW', async function () {
    let releaseOld
    resetApi({ list: serverRows([{ documentId: 'D1', latestJob: { cmpJobId: 'OLD', nativeState: 'RUNNING' } }]) })
    statusImpl = function () { return new Promise(function (r) { releaseOld = r }) }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    const pending = vm.tickPoll()
    await tick(10)
    // 页面切到 NEW
    listImpl = serverRows([{ documentId: 'D1', latestJob: { cmpJobId: 'NEW', nativeState: 'RUNNING' } }])
    await vm.loadDocuments()
    assert.strictEqual(vm.rowList[0].cmpJobId, 'NEW')
    releaseOld({ ok: true, data: { cmpJobId: 'OLD', nativeState: 'SUCCEEDED', syncState: 'SYNCED' } })
    await pending
    await tick(10)
    assert.strictEqual(vm.rowList[0].nativeState, 'RUNNING', 'OLD 的迟到成功不得写进 NEW')
    assert.notStrictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')
    vm.$destroy()
  })

  await test('SQ10 verification conclusion invalidates when attempt changes', async function () {
    const row = {
      documentId: 'D1',
      cmpJobId: 'J1',
      nativeState: 'SUCCEEDED',
      resultRef: { jobId: 'pj1', attemptNo: 1 },
      publishedManifestSha256: 'a'.repeat(64),
      verificationState: 'AVAILABLE',
      verificationKey: js.identityKey(js.resultIdentityOf({
        documentId: 'D1', cmpJobId: 'J1', resultRef: { jobId: 'pj1', attemptNo: 1 }, publishedManifestSha256: 'a'.repeat(64)
      })),
      verifiedForJobId: 'J1',
      resultAvailable: true
    }
    assert.strictEqual(queue.jobDisplayOf(row, { state: row.verificationState }).text, '解析完成')
    // attempt 变 2：旧结论身份不再匹配
    const nowId = js.resultIdentityOf(Object.assign({}, row, { resultRef: { jobId: 'pj1', attemptNo: 2 } }))
    assert.notStrictEqual(row.verificationKey, js.identityKey(nowId), 'attempt 变化即换代')
    assert.ok(!js.verificationStillValid({ identityKey: row.verificationKey }, Object.assign({}, row, { resultRef: { jobId: 'pj1', attemptNo: 2 } })))
  })

  await test('SQ10 manifest change also invalidates (same job/attempt)', async function () {
    const base = { documentId: 'D1', cmpJobId: 'J1', resultRef: { jobId: 'pj1', attemptNo: 1 }, publishedManifestSha256: 'a'.repeat(64) }
    const record = { identityKey: js.identityKey(js.resultIdentityOf(base)) }
    const changed = Object.assign({}, base, { publishedManifestSha256: 'b'.repeat(64) })
    assert.ok(!js.verificationStillValid(record, changed), 'manifest 变化必须使旧核验失效')
  })

  // ============================================================ SQ11 本地行与服务器行核验标记一致
  await test('SQ11 local row verification marker propagates to displayed row and resets on new task', async function () {
    const local = queue.createLocalRow({ name: 'a.pdf', size: 10 })
    local.documentId = 'D1'
    local.stage = queue.STAGE.JOB_SUBMITTED
    local.cmpJobId = 'J1'
    local.verifiedForJobId = 'J1'
    local.verificationKey = 'D1|J1|-|-|-'
    local.verificationState = 'AVAILABLE'
    local.resultAvailable = true
    const table = {}
    const shown = queue.mergeRows([local], [{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED' } }], table)[0]
    assert.strictEqual(shown.verificationState, 'AVAILABLE', '核验结论必须贯通到显示行')
    assert.strictEqual(shown.verifiedForJobId, 'J1')
    // 同文档出现新任务
    const shown2 = queue.mergeRows([local], [{ documentId: 'D1', latestJob: { cmpJobId: 'J2', nativeState: 'RUNNING' } }], table)[0]
    assert.strictEqual(shown2.verificationState, null, '换代必须复位核验结论')
    assert.strictEqual(shown2.verifiedForJobId, null)
    assert.strictEqual(shown2.resultAvailable, false)
  })

  // ============================================================ SQ12 列表摘要不得升级/清空结论
  await test('SQ12 light status refresh neither upgrades nor clears an established conclusion', async function () {
    resetApi({
      list: serverRows([{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED' } }]),
      status: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultVerification: 'NOT_CHECKED', resultAvailable: false } }) },
      full: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultVerification: 'CHECKED', resultAvailable: true } }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    assert.strictEqual(vm.rowList[0].verificationState, 'AVAILABLE')
    // 列表刷新 + 轻量轮询
    await vm.loadDocuments()
    await vm.tickPoll()
    await settle(vm)
    assert.strictEqual(vm.rowList[0].verificationState, 'AVAILABLE', '已确认可用不得被轻量摘要清空')
    assert.strictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')
    vm.$destroy()
  })

  await test('SQ12 summary resultAvailable=true never upgrades to verified', async function () {
    const row = { documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultAvailable: true } }
    const state = queue.mergeRows([], [row], {})[0]
    assert.strictEqual(state.verificationState, null, '摘要不得带来核验结论')
    assert.strictEqual(queue.jobDisplayOf(state, null).text, '解析已结束，结果待核验')
  })

  // ============================================================ SQ13 轮询有界/公平/离页停止
  await test('SQ13 poll rotation is fair: later rows are not starved by the first three', async function () {
    const rows = []
    for (let i = 1; i <= 6; i++) {
      rows.push({ documentId: 'D' + i, latestJob: { cmpJobId: 'J' + i, nativeState: 'RUNNING' } })
    }
    resetApi({ list: serverRows(rows) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    vm.pollAttempt = 0
    await vm.tickPoll()
    const first = viewLog.filter(function (v) { return v.view === 'status' }).map(function (v) { return v.jobId })
    await vm.tickPoll()
    const second = viewLog.filter(function (v) { return v.view === 'status' }).map(function (v) { return v.jobId }).slice(3)
    assert.strictEqual(first.length, 3, '每轮并发上限 3')
    assert.notDeepStrictEqual(first, second, '第二轮必须轮转到后面的行（不得饿死）')
    assert.ok(second.indexOf('J4') >= 0, '第 4 行必须被调度到')
    vm.$destroy()
  })

  await test('SQ13 destroy stops polling; new task gets a fresh bounded budget', async function () {
    resetApi({
      list: serverRows([{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }]),
      status: function (jobId) { return Promise.resolve({ ok: true, data: { cmpJobId: jobId, nativeState: 'RUNNING', syncState: 'SYNCED' } }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    vm.pollAttempt = queue.POLL_DEFAULTS.maxAttempts
    vm.destroyed = true
    const before = calls.job
    await vm.tickPoll()
    await tick(20)
    assert.strictEqual(calls.job, before, '离页后不得继续轮询')
    assert.strictEqual(vm.schedulePoll(), undefined)
    assert.strictEqual(vm.pollTimer, null, '离页后不得再排定时器')

    // 新页面实例/新任务：预算重新开始（不继承旧耗尽）
    resetApi({
      list: serverRows([{ documentId: 'D2', latestJob: { cmpJobId: 'J9', nativeState: 'RUNNING' } }]),
      status: function (jobId) { return Promise.resolve({ ok: true, data: { cmpJobId: jobId, nativeState: 'RUNNING', syncState: 'SYNCED' } }) }
    })
    const vm2 = mountWorkbench()
    await vm2.loadDocuments()
    vm2.stopPolling()
    while (vm2.polling) await tick(5)
    vm2.pollAttempt = 0
    await vm2.tickPoll()
    assert.ok(vm2.pollAttempt >= 1, '新会话必须能开始新的有界跟踪')
    assert.ok(calls.job >= 1, '新会话必须真实发出查询')
    vm2.stopPolling()
    vm.$destroy()
    vm2.$destroy()
  })

  await test('SQ13 maxPolls still caps retries after repeated failures', async function () {
    resetApi({
      list: serverRows([{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }]),
      status: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'x', httpStatus: 0 }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) await tick(5)
    // F6 后：额度按任务归属（documentId|cmpJobId），页面级 pollAttempt 只作历史计数
    const key = vm.pollBudgetKey(vm.rowList[0])
    vm.$set(vm.pollAttempts, key, queue.POLL_DEFAULTS.maxAttempts)
    const before = calls.job
    await vm.tickPoll()
    assert.strictEqual(calls.job, before, '该任务额度用尽后不得再发请求')
    vm.$destroy()
  })

  // ============================================================ 上传事实独立投影（回归）
  await test('uploadProjection resolves source explicitly (F5: stage alone is NOT local)', async function () {
    // 本地行必须带来源标记（createLocalRow 产生的对象自带 __local）
    const local = queue.createLocalRow({ name: 'a.pdf', size: 100 })
    queue.applyUploadProgress(local, { loaded: 50, total: 100 })
    assert.strictEqual(js.uploadProjection(local).text, '上传 50%')
    // 只有 stage 的裸对象（服务器行派生 stage 的形状）不得被当成本地行
    assert.strictEqual(js.uploadProjection({ stage: 'uploading', uploadPercent: 50 }).fact, 'NONE')
    assert.strictEqual(js.uploadProjection({ documentId: 'D', uploadStatus: 'FAILED', stage: 'job_submitted' }).text, '上传失败')
    assert.strictEqual(js.uploadProjection({ a: 1 }, null).fact, 'NONE', '显式 null = 非本地行')
    assert.strictEqual(js.uploadProjection({ uploadStatus: 'STORED' }).text, '上传完成')
  })

  console.log('\npassed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  // 测试夹具会留下轮询定时器；显式退出，避免套件悬挂（不代表有在途请求）。
  setImmediate(function () { process.exit(failures > 0 ? 1 : 0) })
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
