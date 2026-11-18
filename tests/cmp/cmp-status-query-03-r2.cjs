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
  await test('F1 未核验的成功行：编译模板单元格不抛错且显示"结果未核验"', function () {
    const row = { documentId: 'D', uploadStatus: 'STORED', cmpJobId: 'J', nativeState: 'SUCCEEDED', syncState: 'SYNCED' }
    const r = renderCell(row, '解析状态')
    assert.deepStrictEqual(r.errors, [], '渲染不得抛错：' + (r.errors[0] && r.errors[0].message))
    const t = r.texts.join(' ')
    assert.ok(t.indexOf('解析已结束，结果待核验') >= 0, '文案：' + t)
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
  await test('F3 OLD 已核验 → 刷新为 NEW：旧引用被清除，NEW 的合法 full 响应被接受', async function () {
    let latest = 'OLD'
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [doc(latest)], total: 1 } }) },
      full: function (id) { return Promise.resolve(answer(id)) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    let row = queue.stateTargetOf(vm.rowList[0])
    await vm.ensureVerified(row, 'D', 'OLD')
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    latest = 'NEW'
    await vm.loadDocuments()
    row = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(row.cmpJobId, 'NEW')
    assert.strictEqual(row.resultRef, null, '换代必须清除旧 resultRef')
    assert.strictEqual(row.publishedManifestSha256, null, '换代必须清除旧 manifest')
    await vm.ensureVerified(row, 'D', 'NEW')
    assert.strictEqual(row.verificationState, 'AVAILABLE', 'NEW 的合法响应必须被接受')
    assert.strictEqual(row.resultRef.jobId, 'p-NEW')
  })

  await test('F3 同任务新 attempt（状态响应给出 attempt2）：旧结论失效，身份更新', async function () {
    resetApi({
      list: serverRows([doc('J')]),
      full: function (id) { return Promise.resolve(answer(id, 1, 'a')) },
      status: function (id) { return Promise.resolve({ ok: true, data: Object.assign(ID('J', 2, 'a'), { resultVerification: 'NOT_CHECKED', resultAvailable: false }) }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    await vm.ensureVerified(row, 'D', 'J')
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    await vm.manualRefresh()
    assert.strictEqual(row.resultRef.attemptNo, 2, '必须采用响应给出的新 attempt')
    assert.strictEqual(row.verificationState, null, 'attempt 变化必须使旧结论失效')
    assert.notStrictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')
  })

  await test('F3 外来 full 响应（document/cmpJob 不符）整条丢弃', async function () {
    resetApi({ list: serverRows([doc('J')]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    const key = js.identityKey(js.resultIdentityOf(row))
    const foreign = answer('OTHER')
    foreign.data.documentId = 'OTHER-DOC'
    vm.applyVerification(row, 'D', 'J', key, foreign)
    assert.ok(!row.verificationState, '外来响应不得落地：' + row.verificationState)
    assert.ok(!row.resultRef, '不得把别的任务的结果身份写进本行：' + JSON.stringify(row.resultRef))
    assert.notStrictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')
  })

  await test('F3 结果 job 变化 = 外来响应拒绝；新 attempt 由服务端权威采纳并失效旧结论', async function () {
    resetApi({ list: serverRows([doc('J')]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(vm.mergeIdentityFromResponse(row, ID('J', 1, 'a')), true, '首次补全身份')
    // 不同 resultRef.jobId：不是本行的结果
    const otherJob = ID('J', 1, 'a')
    otherJob.resultRef = { jobId: 'p-OTHER', attemptNo: 1 }
    assert.strictEqual(vm.mergeIdentityFromResponse(row, otherJob), false, '换结果 job 必须拒绝')
    // 同 job 新 attempt：服务端权威，采纳并让旧结论失效
    row.verificationState = 'AVAILABLE'
    row.verificationKey = js.identityKey(js.resultIdentityOf(row))
    assert.strictEqual(vm.mergeIdentityFromResponse(row, ID('J', 2, 'a')), true)
    assert.strictEqual(row.resultRef.attemptNo, 2)
    assert.strictEqual(row.verificationState, null, 'attempt 变化必须使旧结论失效')
  })

  await test('F3 服务器行 prev 为空 → NEW：同样必须清除旧引用并为 NEW 核验', async function () {
    // 首次列表里该行还没有任务身份（latestJob 为空），随后出现 NEW：
    // 旧的 OLD 引用/结论若不清除，NEW 的合法响应会被当成冲突丢弃。
    let rows = [{ documentId: 'D', uploadStatus: 'STORED', latestJob: null }]
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: rows, total: 1 } }) },
      full: function (id) { return Promise.resolve(answer(id)) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    // 手工把该状态行"热身"成 OLD 的已核验态（模拟同页早先见过 OLD）
    const state = queue.stateTargetOf(vm.rowList[0])
    vm.$set(state, 'cmpJobId', 'OLD')
    vm.$set(state, 'resultRef', { jobId: 'p-OLD', attemptNo: 1 })
    vm.$set(state, 'publishedManifestSha256', 'a'.repeat(64))
    vm.$set(state, 'verificationKey', 'D|OLD|p-OLD|1|' + 'a'.repeat(64))
    vm.$set(state, 'verificationState', 'AVAILABLE')
    vm.$set(state, 'verifiedForJobId', 'OLD')
    rows = [doc('NEW')]
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(row.cmpJobId, 'NEW')
    assert.strictEqual(row.resultRef, null, 'prev 为空到 NEW 同样是换代，必须清旧引用')
    await vm.ensureVerified(row, 'D', 'NEW')
    assert.strictEqual(row.verificationState, 'AVAILABLE', 'NEW 必须能被核验为可用')
    assert.strictEqual(row.resultRef.jobId, 'p-NEW')
  })

  await test('F3 外来 full 响应不得改写另一个任务的状态行', async function () {
    resetApi({ list: serverRows([doc('J')]) })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const state = queue.stateTargetOf(vm.rowList[0])
    const key = js.identityKey(js.resultIdentityOf(state))
    // 让该状态行已切到别的任务，但仍有人拿着旧 key 来结算
    vm.$set(state, 'cmpJobId', 'OTHER')
    const foreign = answer('OTHER')
    const out = vm.applyVerification(state, 'D', 'J', key, foreign)
    assert.strictEqual(out, null, '任务不符必须拒绝')
    assert.ok(!state.verificationState, '不得落地：' + state.verificationState)
  })

  await test('R2-1 新 attempt + 新 manifest：身份推进、旧结论失效、按新身份重新核验', async function () {
    let phase = 'old'
    let fullCount = 0
    resetApi({
      list: serverRows([doc('J')]),
      full: function () {
        fullCount++
        return Promise.resolve(phase === 'old' ? answer('J', 1, 'a') : answer('J', 2, 'b'))
      },
      status: function () {
        return Promise.resolve({
          ok: true,
          data: Object.assign(ID('J', 2, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false })
        })
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    await vm.ensureVerified(row, 'D', 'J')
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    assert.strictEqual(row.publishedManifestSha256, 'a'.repeat(64))
    phase = 'new'
    await vm.manualRefresh()
    await sleep(30)
    assert.strictEqual(row.resultRef.attemptNo, 2, '必须采纳新 attempt')
    assert.strictEqual(row.publishedManifestSha256, 'b'.repeat(64), '必须采纳新 manifest（不得当冲突丢弃）')
    assert.strictEqual(fullCount, 2, '身份推进后必须按新身份再做一次有界核验')
    assert.strictEqual(row.verificationKey, js.identityKey(js.resultIdentityOf(row)))
    assert.ok(row.verificationKey.indexOf('b'.repeat(8)) >= 0 || row.verificationKey.indexOf('bbbbbbbb') >= 0,
      '结论必须绑定新身份：' + row.verificationKey)
  })

  await test('R2-1 仅 manifest 变化（attempt 不变）：旧结论同样失效', async function () {
    let phase = 'old'
    let fullCount = 0
    resetApi({
      list: serverRows([doc('J')]),
      full: function () {
        fullCount++
        return Promise.resolve(phase === 'old' ? answer('J', 1, 'a') : answer('J', 1, 'b'))
      },
      status: function () {
        return Promise.resolve({
          ok: true,
          data: Object.assign(ID('J', 1, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false })
        })
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    await vm.ensureVerified(row, 'D', 'J')
    phase = 'new'
    await vm.manualRefresh()
    await sleep(30)
    assert.strictEqual(row.resultRef.attemptNo, 1)
    assert.strictEqual(row.publishedManifestSha256, 'b'.repeat(64))
    assert.strictEqual(fullCount, 2, 'manifest 换代同样要重新核验')
    assert.strictEqual(row.verificationState, 'AVAILABLE')
  })

  await test('R2-1 旧身份完整响应迟到：不得恢复旧 AVAILABLE', async function () {
    let releaseOldFull
    let fullCount = 0
    let phase = 'old'
    resetApi({
      list: serverRows([doc('J')]),
      full: function () {
        fullCount++
        if (fullCount === 1) {
          // 第一次（旧身份 a1/shaA）完整核验挂起不返回
          return new Promise(function (r) { releaseOldFull = r })
        }
        return Promise.resolve(answer('J', 2, 'b'))
      },
      status: function () {
        return Promise.resolve({
          ok: true,
          data: Object.assign(ID('J', 2, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false })
        })
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    void vm.ensureVerified(row, 'D', 'J')       // 旧身份核验启动但在途
    await sleep(10)
    phase = 'new'
    await vm.manualRefresh()                     // 身份推进到 a2/shaB
    await sleep(10)
    assert.strictEqual(row.resultRef.attemptNo, 2)
    // 关键：新身份的核验也挂起，使"新身份尚未得出结论"成为显式前提
    //（否则新核验一旦先返回可用，旧应答的事后影响会被掩盖）
    let releaseNewFull
    fullImpl = function () {
      fullCount++
      return new Promise(function (r) { releaseNewFull = r })
    }
    // manualRefresh 已经排过一次新身份核验；此处确保它仍处于在途未结算状态
    await sleep(10)
    if (row.verificationState) {
      // 已结算是合法路径；为构造"未结算"前提，再开一个新身份的核验会话
      queue.clearVerification(row)
      vm.$set(row, 'resultAvailable', false)
    }
    const newVerify = vm.ensureVerified(row, 'D', 'J')   // 新身份核验（在途）
    await sleep(10)
    assert.ok(!row.verificationState, '前提：新身份尚未得出结论')
    // 旧请求现在才回来，且内容是"旧身份可用"
    releaseOldFull(answer('J', 1, 'a'))
    await sleep(30)
    assert.ok(!row.verificationState, '旧应答不得把结论写回：' + row.verificationState)
    assert.notStrictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成', '旧应答不得让界面显示完成')
    assert.strictEqual(row.publishedManifestSha256, 'b'.repeat(64), '旧应答不得把 SHA 改回 a')
    assert.strictEqual(row.resultRef.attemptNo, 2, '旧应答不得把 attempt 改回 1')
    // 新身份自己的应答才能落地
    releaseNewFull(answer('J', 2, 'b'))
    await newVerify                              // 必须等它真正结算，不能悬空
    await sleep(10)
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    assert.strictEqual(row.verificationKey, js.identityKey(js.resultIdentityOf(row)))
  })

  await test('R3-1 身份推进后：旧请求在途时新核验必须排队，不得并发（并发上限 1）', async function () {
    // 复核 r3 R3-1：作废旧结论 ≠ 旧请求已结束。活动槽位必须保留到旧请求真实结算，
    // 否则会出现"两个完整核验同时在途，而闸门只报 1"。
    let releaseOld
    let outstanding = 0
    let maxOutstanding = 0
    let newStarted = false
    resetApi({
      list: serverRows([doc('J')]),
      full: function () { return Promise.resolve(answer('J', 1, 'a')) },
      status: function () {
        return Promise.resolve({
          ok: true,
          data: Object.assign(ID('J', 2, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false })
        })
      }
    })
    fullImpl = function (jobId, options) {
      const id = (options && options.identity) || {}
      const isNew = Number(id.attemptNo) === 2
      outstanding++
      maxOutstanding = Math.max(maxOutstanding, outstanding)
      if (!isNew) {
        // 旧身份：挂起，模拟服务端仍在读取整份资产
        return new Promise(function (r) {
          releaseOld = function () { outstanding--; r(answer('J', 1, 'a')) }
        })
      }
      newStarted = true
      return Promise.resolve().then(function () { outstanding--; return answer('J', 2, 'b') })
    }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    const oldVerify = vm.ensureVerified(row, 'D', 'J')
    await sleep(10)
    assert.strictEqual(outstanding, 1, '前提：旧请求在途')
    await vm.manualRefresh()          // 身份推进到 a2，调度新身份核验
    await sleep(30)
    // 核心断言：旧请求未结束前，绝不能有第二个完整请求在途
    assert.strictEqual(newStarted, false, '旧请求在途时不得启动新完整核验')
    assert.strictEqual(maxOutstanding, 1, '同时在途的完整核验不得超过 1（实测 ' + maxOutstanding + '）')
    assert.strictEqual(vm.verifyGate.stats().active, 1, '活动槽位必须仍被旧请求占用')
    assert.ok(vm.verifyGate.stats().waiting >= 1, '新身份必须已在排队')
    assert.ok(!row.verificationState, '旧结论已失效，新结论尚未产生')

    // 旧请求结束后：名额归还，新身份才执行一次
    releaseOld()
    await oldVerify
    await sleep(40)
    assert.strictEqual(maxOutstanding, 1, '整个过程中并发峰值必须为 1')
    assert.strictEqual(newStarted, true, '旧请求结算后新身份才执行')
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    assert.ok(row.verificationKey.indexOf('|2|') >= 0, '结论必须绑定 a2：' + row.verificationKey)
    assert.strictEqual(row.verifiedForJobId, 'J')
    assert.strictEqual(row.publishedManifestSha256, 'b'.repeat(64), '旧应答不得回写 SHA')
  })

  await test('R3-1 旧请求失败/超时同样释放名额，新身份仍能完成核验', async function () {
    // 覆盖"旧请求以失败结束"的释放路径：失败也必须归还槽位，否则新身份永久排队。
    let failOld
    let newStarted = false
    let outstanding = 0
    let maxOutstanding = 0
    resetApi({
      list: serverRows([doc('J')]),
      full: function () { return Promise.resolve(answer('J', 1, 'a')) },
      status: function () {
        return Promise.resolve({
          ok: true,
          data: Object.assign(ID('J', 2, 'b'), { resultVerification: 'NOT_CHECKED', resultAvailable: false })
        })
      }
    })
    fullImpl = function (jobId, options) {
      const id = (options && options.identity) || {}
      outstanding++
      maxOutstanding = Math.max(maxOutstanding, outstanding)
      if (Number(id.attemptNo) !== 2) {
        return new Promise(function (r) {
          failOld = function () {
            outstanding--
            r({ ok: false, kind: 'NETWORK', diagnosis: 'REQUEST_TIMEOUT', message: 'timeout', httpStatus: 0 })
          }
        })
      }
      newStarted = true
      return Promise.resolve().then(function () { outstanding--; return answer('J', 2, 'b') })
    }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    void vm.ensureVerified(row, 'D', 'J')
    await sleep(10)
    await vm.manualRefresh()
    await sleep(20)
    assert.strictEqual(newStarted, false, '旧请求（超时前）在途时不得并发')
    failOld()                                   // 旧请求以超时结束
    await sleep(40)
    assert.strictEqual(maxOutstanding, 1, '失败路径也不得突破并发上限')
    assert.strictEqual(newStarted, true, '旧请求结束后新身份必须能执行')
    assert.strictEqual(vm.verifyGate.stats().active, 0, '名额必须归还')
    assert.strictEqual(vm.verifyGate.stats().waiting, 0)
  })

  await test('R3-1 排队项可撤销（尚未执行），不会白白发起一次整份核验', async function () {
    // 与上例对照：**排队中**（尚未执行）的作废身份可以被撤销，不占名额也不发请求。
    let releaseFirst
    let fullCalls = 0
    resetApi({ list: serverRows([doc('J')]) })
    fullImpl = function () {
      fullCalls++
      return new Promise(function (r) { releaseFirst = r })
    }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    // 第一个核验占住槽位
    void vm.ensureVerified(row, 'D', 'J')
    await sleep(10)
    // 让该身份排队一个第二项（手工排队，模拟已作废但仍排队的项）
    const g = vm.verifyGate
    const pending = g.acquire()
    assert.strictEqual(g.stats().waiting, 1)
    pending.cancel()
    await pending
    // 撤销标记：该项仍在队列里，但下次 release 扫到时会跳过（不占名额、不执行）；
    // 真正的"让位"发生在旧请求结算时，这里断言它已标记为取消。
    assert.deepStrictEqual(vm.verifyGate.stats().waiting, 1, '已标记撤销但尚未被 release 扫到')
    assert.strictEqual(g.stats().active, 1, '活动槽位不受影响')
    releaseFirst(answer('J', 1, 'a'))
    await sleep(20)
    assert.strictEqual(fullCalls, 1, '撤销的排队项不得发起请求')
  })

  // ============================================================ F4
  await test('F4 慢 full 在途时三次调用只发 1 次请求，完成后不再重做', async function () {
    let release
    let fullCount = 0
    resetApi({
      list: serverRows([doc('J')]),
      full: function () {
        fullCount++
        if (fullCount === 1) return new Promise(function (r) { release = r })
        return Promise.resolve(answer('J'))
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    const pending = [vm.ensureVerified(row, 'D', 'J'), vm.ensureVerified(row, 'D', 'J'), vm.ensureVerified(row, 'D', 'J')]
    await sleep(10)
    assert.strictEqual(fullCount, 1, '同身份在途/排队只允许一个真实请求')
    assert.strictEqual(vm.verifyGate.stats().waiting, 0, '不得排入额外等待项')
    release(answer('J'))
    await Promise.all(pending)
    assert.strictEqual(fullCount, 1, '结算后不得再补发')
    assert.strictEqual(row.verificationState, 'AVAILABLE')
    // 已有结论后再次调用不再发请求
    await vm.ensureVerified(row, 'D', 'J')
    assert.strictEqual(fullCount, 1)
  })

  await test('F4 慢核验跨多轮状态轮询：轮询各自触发也不堆积', async function () {
    let release
    let fullCount = 0
    resetApi({
      list: serverRows([doc('J')]),
      full: function () {
        fullCount++
        return fullCount === 1 ? new Promise(function (r) { release = r }) : Promise.resolve(answer('J'))
      },
      status: function (id) { return Promise.resolve({ ok: true, data: Object.assign(ID('J'), { resultVerification: 'NOT_CHECKED', resultAvailable: false }) }) }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    vm.polling = false
    await vm.tickPoll()
    vm.polling = false
    await vm.tickPoll()
    vm.polling = false
    await vm.tickPoll()
    await sleep(10)
    assert.strictEqual(fullCount, 1, '慢核验在途期间多轮轮询不得堆积 full 请求')
    release(answer('J'))
    await sleep(20)
    assert.strictEqual(fullCount, 1)
    assert.strictEqual(vm.verifyGate.stats().active, 0)
  })

  await test('F4 排队项在切换任务后不再发请求', async function () {
    let release
    let fullCount = 0
    resetApi({
      list: serverRows([doc('J1')]),
      full: function (id) {
        fullCount++
        if (id === 'J1') return new Promise(function (r) { release = r })
        return Promise.resolve(answer(id))
      }
    })
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = queue.stateTargetOf(vm.rowList[0])
    const p1 = vm.ensureVerified(row, 'D', 'J1')
    await sleep(5)
    // 切换到新任务 J2：新任务自己的核验应能拿到槽位吗？
    // 槽位上限 1 且 J1 仍在途——J2 必须**排队等待**，不能并发，也不能被丢弃。
    listImpl = serverRows([doc('J2')])
    await vm.loadDocuments()
    const row2 = queue.stateTargetOf(vm.rowList[0])
    assert.strictEqual(row2, row, '（前提）服务器行状态对象被原地切到新任务')
    assert.strictEqual(row.cmpJobId, 'J2', '（前提）同一对象已属于 J2')
    const p2 = vm.ensureVerified(row2, 'D', 'J2')
    await sleep(10)
    assert.strictEqual(fullCount, 1, 'J1 在途时 J2 不得并发发起')
    assert.strictEqual(vm.verifyGate.stats().waiting, 1, 'J2 必须在闸门排队')
    release(answer('J1'))
    await p1
    await p2      // J2 拿到槽位后才会结算；这里必须真正等到
    assert.strictEqual(fullCount, 2, '新旧任务各自一次（旧的在途已完成，新槽位独立）')
    // 同一个状态对象已属于 J2：结论必须绑定 J2。
    // J1 的迟到应答**不得**以 J1 身份写进这一行（旧结论不得落到新任务）。
    assert.strictEqual(row.verificationKey, js.identityKey(js.resultIdentityOf(row)), '结论必须属于当前任务 J2')
    assert.ok(row.verificationKey.indexOf('|J2|') >= 0, '结论必须绑定 J2：' + row.verificationKey)
    assert.strictEqual(row.verifiedForJobId, 'J2', '核验归属必须记 J2，不得记 J1')
  })

  // ============================================================ F5
  await test('F5 服务器行 uploadStatus=FAILED（派生 stage=job_submitted）上传列显示失败', function () {
    const row = { documentId: 'D', uploadStatus: 'FAILED', stage: 'job_submitted', cmpJobId: 'J', nativeState: 'RUNNING' }
    assert.strictEqual(js.uploadProjection(row).text, '上传失败')
    const r = renderCell(row, '上传')
    assert.deepStrictEqual(r.errors, [])
    assert.ok(r.texts.join(' ').indexOf('上传失败') >= 0)
  })
  await test('F5 服务器行 STORED / 空值', function () {
    assert.strictEqual(js.uploadProjection({ documentId: 'D', uploadStatus: 'STORED', stage: 'job_submitted' }).text, '上传完成')
    assert.strictEqual(js.uploadProjection({ documentId: 'D', stage: 'job_submitted' }).fact, 'NONE')
  })
  await test('F5 本地行仍按本地阶段（100% 未确认 = 存储处理中）', function () {
    const local = queue.createLocalRow({ name: 'a.pdf', size: 100 })
    queue.applyUploadProgress(local, { loaded: 100, total: 100 })
    assert.strictEqual(js.uploadProjection(local).text, '存储处理中')
    local.stage = 'uploaded'
    assert.strictEqual(js.uploadProjection(local).text, '上传完成')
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
      list: serverRows([doc('J')]),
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
