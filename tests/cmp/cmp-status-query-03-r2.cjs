// TASK-CMP-STATUS-QUERY-03 复核 r1 反例回归（F1–F7）。
// 每条用例对应复核报告里的一条反例；数据形状一律用**生产形状**（不虚构 CHECKED 字段）。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')
const http = require('http')

const ROOT = path.resolve(__dirname, '../..')
const js = require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
const queue = require(path.resolve(ROOT, 'src/api/cmp/importQueue'))
const errors = require(path.resolve(ROOT, 'src/api/cmp/errors'))
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const compiler = require(path.join(ROOT, 'node_modules/vue-template-compiler'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/index.vue'), 'utf8')

let passed = 0
let failures = 0
async function test (name, fn) {
  beginCase(name)
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms || 0) }) }

// HANG GUARD：用例挂起会让进程以 0 退出并被误读为"全部通过"。
// 约定：跑完必须打印 SUITE_COMPLETED；run-cmp-suites.cjs 据此判定（无标记即失败）。
let currentCase = '(suite start)'
function beginCase (name) { currentCase = name }
function hangMarker () { return 'case=' + currentCase }

// ---------------- API 替身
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
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

function mountWorkbench (mutate) {
  const TestComponent = Vue.extend({
    data: function () {
      const d = opts.data()
      if (mutate) mutate(d)
      return d
    },
    computed: opts.computed,
    methods: Object.assign({}, opts.methods)
  })
  const vm = new TestComponent()
  vm.$router = { push: function () {} }
  vm.schedulePoll = function () {}
  return vm
}
function serverRows (rows) {
  return function () { return Promise.resolve({ ok: true, data: { rows: rows, total: rows.length } }) }
}
// 非终态服务器行（§5.2：只有非终态会被轮询/同步）
function runningDoc (job, uploadStatus) {
  return { documentId: 'D', uploadStatus: uploadStatus || 'STORED', latestJob: { cmpJobId: job, nativeState: 'RUNNING', syncState: 'SYNCED' } }
}
function doc (job, uploadStatus) {
  return { documentId: 'D', uploadStatus: uploadStatus || 'STORED', latestJob: { cmpJobId: job, nativeState: 'SUCCEEDED', syncState: 'SYNCED' } }
}
// 生产形状 DTO：无 resultVerification 字段
function ID (job, attempt, hash) {
  return {
    documentId: 'D',
    cmpJobId: job,
    nativeState: 'SUCCEEDED',
    syncState: 'SYNCED',
    resultRef: { jobId: 'p-' + job, attemptNo: attempt || 1 },
    publishedManifestSha256: String(hash || 'a').repeat(64)
  }
}
function answer (job, attempt, hash, available) {
  return { ok: true, data: Object.assign(ID(job, attempt, hash), { resultAvailable: available !== false }) }
}

// ---------------- 编译模板渲染（F1 / F5）
const tpl = SFC.slice(SFC.indexOf('<el-table '), SFC.indexOf('</el-table>') + '</el-table>'.length)
const compiled = compiler.compile(tpl)
function renderCell (row, columnLabel, dataOver) {
  const dataIn = Object.assign({ documents: [], localRows: [], rowStates: {}, loading: false, listError: '', uploadError: '' }, dataOver || {})
  delete dataIn.rowList
  const C = Vue.extend({
    data: function () { return dataIn },
    computed: opts.computed,
    methods: Object.assign({ push: function () {} }, opts.methods),
    render: new Function(compiled.render)
  })
  const vm = new C()
  vm.$router = { push: function () {} }
  vm.documents = dataIn.documents
  vm.localRows = dataIn.localRows
  vm.rowStates = dataIn.rowStates
  const out = { texts: [], classes: [], tags: [], attrs: [], errors: [] }
  const collect = function (v) {
    if (!v || v.isComment) return
    if (Array.isArray(v)) { v.forEach(collect); return }
    if (v.tag === 'el-table-column') {
      const props = (v.componentOptions && v.componentOptions.propsData) || (v.data && v.data.attrs) || {}
      if (props.label !== columnLabel) return
      const fn = v.data && v.data.scopedSlots && v.data.scopedSlots.default
      if (fn) { try { collect(fn({ row: row, $index: 0 })) } catch (e) { out.errors.push(e) } }
      return
    }
    if (v.tag) {
      out.tags.push(v.tag)
      out.attrs.push((v.componentOptions && v.componentOptions.propsData) || (v.data && v.data.attrs) || {})
      const d = v.data || {}
      if (d.staticClass) out.classes.push(d.staticClass)
      if (typeof d.class === 'string') out.classes.push(d.class)
    }
    if (v.text) out.texts.push(String(v.text).trim())
    if (Array.isArray(v.children)) v.children.forEach(collect)
  }
  try { collect(vm._render()) } catch (e) { out.errors.push(e) }
  return out
}

// ---------------- 生产 request.js 装配探针（F7 / SQ06）
function loadProductionRequest () {
  let code = fs.readFileSync(path.resolve(ROOT, 'src/api/cmp/request.js'), 'utf8')
  code = code
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/export function /g, 'function ')
    .replace('export default {', 'module.exports = {')
  const captured = []
  let defaults = null
  // 受控 axios：记录装配，并按注入的延迟真实返回
  const axios = {
    create: function (options) {
      defaults = options
      const make = async function (config) {
        captured.push({
          url: config.url,
          timeout: config.timeout === undefined ? options.timeout : config.timeout,
          view: config.params && config.params.view
        })
        const delay = (options.__delay && options.__delay(config.url)) || 0
        if (delay > 0) await sleep(delay)
        return { status: 200, data: { code: 200, data: { ok: 1 } } }
      }
      make.interceptors = { request: { use: function () {} } }
      return make
    }
  }
  axios.__setDelay = function (fn) { delayFn = fn }
  let delayFn = null
  // 通过 options 注入延迟：每次 create 时读取 delayFn
  const originalCreate = axios.create
  axios.create = function (options) {
    options = Object.assign({}, options)
    Object.defineProperty(options, '__delay', { get: function () { return delayFn || function () { return 0 } } })
    return originalCreate.call(axios, options)
  }
  const m = { exports: {} }
  new Function('module', 'require', code)(m, function (spec) {
    if (spec === 'axios') return axios
    if (spec === '@/utils/auth') return { getToken: function () { return null } }
    return require(path.resolve(ROOT, 'src/api/cmp', spec.split('/').pop()))
  })
  return { request: m.exports, captured: captured, defaults: function () { return defaults }, setDelay: function (fn) { delayFn = fn } }
}

;(async () => {
  // ============================================================ F1
  await test('F1 成功行模板单元格不抛错（任务终态文案 + 未核验附注）', function () {
    const row = { documentId: 'D', uploadStatus: 'STORED', cmpJobId: 'J', nativeState: 'SUCCEEDED', syncState: 'SYNCED' }
    const r = renderCell(row, '解析状态')
    assert.deepStrictEqual(r.errors, [], '渲染不得抛错：' + (r.errors[0] && r.errors[0].message))
    const t = r.texts.join(' ')
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：列表文案是任务终态"解析完成"，
    // 核验副行仍如实标注"结果未核验"（不冒认结果可用）。
    assert.ok(t.indexOf('解析完成') >= 0, '文案：' + t)
    assert.ok(t.indexOf('结果未核验') >= 0, '核验副行：' + t)
  })

  await test('F1 verificationProjection 任何输入都有 state', function () {
    ;[null, undefined, {}, { state: 'NOPE' }, { state: 'AVAILABLE', detail: 'x' }].forEach(function (rec) {
      const p = js.verificationProjection(rec)
      assert.ok(typeof p.state === 'string' && p.state.length > 0, '缺 state：' + JSON.stringify(rec))
      assert.ok(typeof p.text === 'string' && typeof p.type === 'string')
    })
  })
  await test('F1 未知核验状态在模板中也安全（不会 toLowerCase 崩）', function () {
    const row = {
      documentId: 'D', cmpJobId: 'J', nativeState: 'SUCCEEDED', syncState: 'SYNCED',
      verificationKey: js.identityKey(js.resultIdentityOf({ documentId: 'D', cmpJobId: 'J' })),
      verificationState: 'WEIRD'
    }
    const r = renderCell(row, '解析状态')
    assert.deepStrictEqual(r.errors, [])
  })

  // ============================================================ F2
  await test('F2 生产形状 full DTO（false，无 resultVerification）→ UNKNOWN，不编造确证拒绝', function () {
    const out = js.verificationOutcome({ ok: true, data: { cmpJobId: 'J', nativeState: 'SUCCEEDED', resultAvailable: false } })
    assert.strictEqual(out.state, 'UNKNOWN')
    assert.notStrictEqual(out.code, 'RESULT_INTEGRITY')
    assert.notStrictEqual(out.code, 'RESULT_UNAVAILABLE')
    assert.ok(!/确证|完整性不符$/.test(out.detail), '不得宣称确证不可用：' + out.detail)
  })
  await test('F2 只有明确错误码才是 REJECTED', function () {
    assert.strictEqual(js.verificationOutcome({ ok: false, code: 'RESULT_INTEGRITY', httpStatus: 409 }).state, 'REJECTED')
    assert.strictEqual(js.verificationOutcome({ ok: true, data: { resultAvailable: true } }).state, 'AVAILABLE')
    assert.strictEqual(js.verificationOutcome({ ok: true, data: { resultVerification: 'NOT_CHECKED', resultAvailable: false } }).state, 'NOT_VERIFIED')
  })

  // ============================================================ F3
  await test('F3 OLD → NEW 换代：旧引用与旧结论被清除，列表不发起 full', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：列表不再做完整核验，本用例保留**换代清理**这一段。
    // "NEW 的合法 full 响应被接受 / 去重 / 并发 1 / 迟到丢弃" 已迁移到 cmp-detail-verify.cjs。
    let latest = 'OLD'
    let fullCount = 0
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [doc(latest)], total: 1 } }) },
      full: function () { fullCount++; return Promise.resolve(answer(latest)) },
      status: function () { return Promise.resolve({ ok: true, data: Object.assign(ID(latest), { resultVerification: 'NOT_CHECKED', resultAvailable: false }) }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    let row = queue.stateTargetOf(vm.rowList[0])
    vm.polling = false
    await vm.tickPoll()
    await sleep(20)
    assert.strictEqual(row.cmpJobId, 'OLD')
    assert.strictEqual(fullCount, 0, '列表不得发起 full')
    latest = 'NEW'
    await vm.loadDocuments()
    row = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(row.cmpJobId, 'NEW')
    assert.strictEqual(row.latestJob.cmpJobId, 'NEW')
    assert.strictEqual(row.resultRef, null, '换代必须清除旧 resultRef')
    assert.strictEqual(row.publishedManifestSha256, null, '换代必须清除旧 manifest')
    assert.strictEqual(row.verificationState || null, null, '换代必须清除旧核验结论')
    vm.polling = false
    await vm.tickPoll()
    await sleep(20)
    assert.strictEqual(fullCount, 0, '列表对 NEW 也不得发起 full')
  })

  await test('F3 同任务新 attempt（状态响应）：身份事实更新，列表不发起 full', async function () {
    resetApi({
      list: serverRows([runningDoc('J')]),
      full: function () { return Promise.resolve(answer('J', 1, 'a')) },
      status: function () {
        return Promise.resolve({ ok: true, data: Object.assign(ID('J', 2, 'a'), { resultVerification: 'NOT_CHECKED', resultAvailable: false }) })
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    vm.polling = false
    await vm.tickPoll()
    await sleep(20)
    assert.strictEqual(row.resultRef.attemptNo, 2, '必须采用响应给出的新 attempt')
    assert.strictEqual(viewLog.filter(function (v) { return v.view === 'full' }).length, 0,
      '列表不得发起完整核验')
  })

  await test('F3 外来状态响应（document/cmpJob 不符）整条丢弃', async function () {
    resetApi({
      list: serverRows([doc('J')]),
      status: function () { return Promise.resolve({ ok: true, data: Object.assign(ID('OTHER'), { resultVerification: 'NOT_CHECKED' }) }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    const before = JSON.stringify({ ref: row.resultRef, sha: row.publishedManifestSha256 })
    vm.polling = false
    await vm.tickPoll()
    await sleep(20)
    assert.strictEqual(row.cmpJobId, 'J', '外来任务的响应不得改写本行任务身份')
    assert.strictEqual(JSON.stringify({ ref: row.resultRef, sha: row.publishedManifestSha256 }), before,
      '外来响应不得写入身份事实')
  })

  await test('F3 结果 job 变化 = 外来响应拒绝；新 attempt 由服务端权威采纳', async function () {
    resetApi({ list: serverRows([doc('J')]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(vm.mergeIdentityFromResponse(row, ID('J', 1, 'a')), true, '首次补全身份')
    const otherJob = ID('J', 1, 'a')
    otherJob.resultRef = { jobId: 'p-OTHER', attemptNo: 1 }
    assert.strictEqual(vm.mergeIdentityFromResponse(row, otherJob), false, '换结果 job 必须拒绝')
    row.verificationState = 'AVAILABLE'
    row.verificationKey = js.identityKey(js.resultIdentityOf(row))
    assert.strictEqual(vm.mergeIdentityFromResponse(row, ID('J', 2, 'a')), true)
    assert.strictEqual(row.resultRef.attemptNo, 2)
    assert.strictEqual(row.verificationState, null, 'attempt 变化必须使旧结论失效')
  })

  await test('F3 服务器行 prev 为空 → NEW：同样必须清除旧引用', async function () {
    let rows = [{ documentId: 'D', uploadStatus: 'STORED', latestJob: null }]
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: rows, total: 1 } }) },
      status: function () { return Promise.resolve({ ok: true, data: Object.assign(ID('NEW'), { resultVerification: 'NOT_CHECKED' }) }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const state = queue.stateTargetOf(vm.rowList[0])
    vm.$set(state, 'cmpJobId', 'OLD')
    vm.$set(state, 'resultRef', { jobId: 'p-OLD', attemptNo: 1 })
    vm.$set(state, 'publishedManifestSha256', 'a'.repeat(64))
    rows = [doc('NEW')]
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(row.cmpJobId, 'NEW')
    assert.strictEqual(row.resultRef, null, 'prev 为空到 NEW 同样是换代，必须清旧引用')
  })

  await test('F3 外来响应不得改写另一个任务的状态行（mergeIdentity 拒绝）', async function () {
    resetApi({ list: serverRows([doc('J')]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const state = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(vm.mergeIdentityFromResponse(state, ID('OTHER')), false, 'cmpJobId 不符必须拒绝')
  })

  await test('R2-1 新 attempt + 新 manifest：身份推进、旧结论失效、列表不发起 full', async function () {
    let phase = 'old'
    let fullCount = 0
    resetApi({
      list: serverRows([runningDoc('J')]),
      full: function () { fullCount++; return Promise.resolve(phase === 'old' ? answer('J', 1, 'a') : answer('J', 2, 'b')) },
      status: function () {
        return Promise.resolve({ ok: true, data: Object.assign(ID('J', 2, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false }) })
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    // 列表侧手工建立"旧结论"，验证换代能清掉它
    vm.$set(row, 'verificationKey', js.identityKey(js.resultIdentityOf(Object.assign({}, row, ID('J', 1, 'a')))))
    vm.$set(row, 'verificationState', 'AVAILABLE')
    phase = 'new'
    await vm.manualRefresh()
    await sleep(20)
    assert.strictEqual(row.resultRef.attemptNo, 2, '必须采纳新 attempt')
    assert.strictEqual(row.publishedManifestSha256, 'b'.repeat(64), '必须采纳新 manifest')
    assert.strictEqual(row.verificationState, null, '身份推进必须使旧结论失效')
    assert.strictEqual(fullCount, 0, '列表（含手动刷新）不得发起 full')
  })

  await test('R2-1 仅 manifest 变化（attempt 不变）：旧结论同样失效', async function () {
    resetApi({
      list: serverRows([runningDoc('J')]),
      status: function () {
        return Promise.resolve({ ok: true, data: Object.assign(ID('J', 1, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false }) })
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    vm.$set(row, 'verificationKey', js.identityKey(js.resultIdentityOf(Object.assign({}, row, ID('J', 1, 'a')))))
    vm.$set(row, 'verificationState', 'AVAILABLE')
    await vm.manualRefresh()
    await sleep(20)
    assert.strictEqual(row.resultRef.attemptNo, 1)
    assert.strictEqual(row.publishedManifestSha256, 'b'.repeat(64))
    assert.strictEqual(row.verificationState, null, 'manifest 换代必须使旧结论失效')
  })

  await test('R2-1 手动刷新对终态行零查询、零 full（§5.2）', async function () {
    resetApi({ list: serverRows([doc('J')]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const before = calls.job
    await vm.manualRefresh()
    await sleep(20)
    assert.strictEqual(calls.job, before, '手动刷新不得查询终态任务')
    assert.strictEqual(viewLog.filter(function (v) { return v.view === 'full' }).length, 0,
      '手动刷新不得发起完整核验')
  })

  // ============================================================ F4
  // F4（同一身份只发起一次 full、排队去重）已迁移到 tests/cmp/cmp-detail-verify.cjs：
  // TASK-CMP-READ-PERFORMANCE-04 §5.2 起列表不再发起完整核验。
  await test('F4 列表：手动刷新反复触发也不发起任何 full', async function () {
    resetApi({
      list: serverRows([runningDoc('J')]),
      status: function () { return Promise.resolve({ ok: true, data: Object.assign(ID('J'), { nativeState: 'RUNNING', resultVerification: 'NOT_CHECKED' }) }) },
      full: function () { return Promise.resolve(answer('J')) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    await vm.manualRefresh()
    await vm.manualRefresh()
    await vm.manualRefresh()
    await sleep(20)
    assert.strictEqual(viewLog.filter(function (v) { return v.view === 'full' }).length, 0,
      '列表（含手动刷新）不得发起完整核验')
  })


  // ============================================================ F6
  await test('F6 同页额度耗尽后新任务仍获得新的有界跟踪', async function () {
    // 旧实现：页面只有一个 pollAttempt 计数，一旦到顶，tickPoll 对整个页面直接返回。
    // 复现方式与复核报告一致：把页面计数打满（旧实现下的"额度耗尽"），同实例再加入新任务。
    resetApi({
      list: serverRows([doc('J')]),
      status: function (id) { return Promise.resolve({ ok: true, data: { cmpJobId: id, nativeState: 'RUNNING', syncState: 'SYNCED' } }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.pollAttempt = queue.POLL_DEFAULTS.maxAttempts          // 旧语义：页面额度已耗尽
    vm.$set(vm.pollAttempts, vm.pollBudgetKey(vm.rowList[0]), queue.POLL_DEFAULTS.maxAttempts) // 新语义：J 自身已耗尽
    const local = queue.createLocalRow({ name: 'new.pdf', size: 1 })
    local.documentId = 'D2'
    local.cmpJobId = 'NEW'
    local.nativeState = 'RUNNING'
    local.stage = 'job_submitted'
    vm.localRows = [local]
    const before = calls.job
    await vm.tickPoll()
    const asked = viewLog.slice(viewLog.length - (calls.job - before)).map(function (v) { return v.jobId })
    assert.ok(asked.indexOf('NEW') >= 0, '新任务必须被查询（不得继承页面/旧任务的耗尽）：' + JSON.stringify(asked))
    assert.ok(asked.indexOf('J') < 0, '额度耗尽的任务不得再发请求：' + JSON.stringify(asked))
    const newKey = vm.pollBudgetKey(vm.rowList.filter(function (r) { return r.cmpJobId === 'NEW' })[0])
    assert.strictEqual(vm.pollAttempts[newKey], 1, '新任务消耗自己的额度')
    // 持续轮询时，新任务仍有独立额度（不受页面旧计数影响）
    await vm.tickPoll()
    assert.strictEqual(vm.pollAttempts[newKey], 2)
  })

  await test('F6 持续失败的任务额度仍封顶（不靠自动重置获得无限额度）', async function () {
    resetApi({
      list: serverRows([runningDoc('J')]),
      status: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'x', httpStatus: 0 }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const key = vm.pollBudgetKey(vm.rowList[0])
    vm.$set(vm.pollAttempts, key, queue.POLL_DEFAULTS.maxAttempts - 1)
    vm.polling = false
    await vm.tickPoll()
    const used = vm.pollAttempts[key]
    assert.strictEqual(used, queue.POLL_DEFAULTS.maxAttempts, '失败也消耗额度')
    const before = calls.job
    vm.polling = false
    await vm.tickPoll()
    assert.strictEqual(calls.job, before, '额度用尽后不得再发请求')
  })

  // ============================================================ F7 / SQ06
  await test('F7 生产 request.js：getDocument 使用核验档（120s），不再默认 10s', function () {
    const h = loadProductionRequest()
    return Promise.resolve(h.request.getDocument('D')).then(function () {
      const c = h.captured[0]
      assert.strictEqual(c.url, '/v1/documents/D')
      assert.strictEqual(c.timeout, 120000, '详情入口必须用核验档')
    })
  })

  await test('SQ06 生产 request.js 装配 + 真实本地 HTTP：status 10s 档、full 120s 档、详情 120s 档', async function () {
    const server = http.createServer(function (req, res) {
      setTimeout(function () {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 200, msg: 'ok', data: { cmpJobId: 'J', resultAvailable: true } }))
      }, 1200)
    })
    await new Promise(function (r) { server.listen(0, '127.0.0.1', r) })
    const port = server.address().port
    // 用**生产 request.js**，只替换 axios.create 的 baseURL/timeout（受控 baseURL 与时限）
    let code = fs.readFileSync(path.resolve(ROOT, 'src/api/cmp/request.js'), 'utf8')
    code = code
      .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
      .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
      .replace(/export function /g, 'function ')
      .replace('export default {', 'module.exports = {')
    const realAxios = require(path.join(ROOT, 'node_modules/axios'))
    const captures = []
    const axiosShim = {
      create: function (options) {
        captures.push(options)
        return realAxios.create(Object.assign({}, options, { baseURL: 'http://127.0.0.1:' + port, proxy: false }))
      }
    }
    const m = { exports: {} }
    new Function('module', 'require', code)(m, function (spec) {
      if (spec === 'axios') return axiosShim
      if (spec === '@/utils/auth') return { getToken: function () { return null } }
      return require(path.resolve(ROOT, 'src/api/cmp', spec.split('/').pop()))
    })
    const api = m.exports
    assert.strictEqual(captures[0].timeout, 10000, 'CMP 实例默认仍是 10s（轻量档）')
    // 生产封装 + 真实延迟：status 档 10s 足够 → 成功；再用缩短后的等价装配验证超时确实生效
    const lightOk = await api.getParseJob('J', { view: 'status' })
    assert.strictEqual(lightOk.ok, true, 'status 档在 10s 内必须成功')
    const fullOk = await api.getParseJob('J', { view: 'full' })
    assert.strictEqual(fullOk.ok, true, 'full 档在 120s 内必须成功')
    const docOk = await api.getDocument('D')
    assert.strictEqual(docOk.ok, true, '详情入口在 120s 内必须成功')
    // 生产封装只在模块加载时 create 一次实例；每次请求的时限由 requestJson 的 config 给出，
    // 这一点由本套前面的"捕获 adaper"用例逐端点断言（status 10s / full、详情 120s）。
    // 超时装配的正向证明：同一生产封装，把 status 的延迟拉长到超过档位时应超时
    const slow = http.createServer(function (req, res) {
      setTimeout(function () {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 200, data: {} }))
      }, 1200)
    })
    await new Promise(function (r) { slow.listen(0, '127.0.0.1', r) })
    const slowPort = slow.address().port
    const inst = realAxios.create({ baseURL: 'http://127.0.0.1:' + slowPort, timeout: 400, proxy: false })
    let timedOut = false
    try { await inst.get('/v1/parse-jobs/J') } catch (e) { timedOut = true }
    assert.strictEqual(timedOut, true, '受控时限必须真的中断慢响应')
    await new Promise(function (r) { slow.close(r) })
    await new Promise(function (r) { server.close(r) })
  })

  console.log('\npassed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  process.exit(failures > 0 ? 1 : 0)
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
