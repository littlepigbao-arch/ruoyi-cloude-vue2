// TASK-CMP-READ-PERFORMANCE-04 §5.2：**完整核验保护的职责迁移**
//
// 列表不再做完整核验（终态零轮询、零 full），原列表侧的"核验保护"断言在此文件里
// 用 detail.vue 的**真实方法**重新验证——不是改个测试名就算数：
//   1. 同一身份只发起一次 full（在途去重）
//   2. 完整核验并发上限 1
//   3. attempt / manifest 换代使旧结论失效、旧在途响应丢弃（token 作废）
//   4. 迟到的旧身份响应不得写回
//   5. 结论只在当前身份下有效
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/detail.vue'), 'utf8')
const js = require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
const { createIdempotencyKeySession } = require(path.resolve(ROOT, 'src/api/cmp/payload'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0))

// ---------------- API 替身
const calls = { job: 0 }
const views = []
let jobImpl = null
const cmpApi = {
  getParseJob: function (jobId, options) {
    calls.job++
    const view = (options && options.view) || 'default'
    views.push(view)
    return jobImpl(jobId, options)
  },
  getDocument: function () { return Promise.resolve({ ok: false, kind: 'NOT_FOUND', message: 'n/a' }) },
  getStructure: function () { return Promise.resolve({ ok: true, data: { structure: { sections: [], blocks: [] } } }) },
  cancelParseJob: function () { return Promise.resolve({ ok: false, kind: 'CONFLICT', message: 'n/a' }) },
  createParseJob: function () { return Promise.resolve({ ok: false, kind: 'CONFLICT', message: 'n/a' }) },
  getAsset: function () { return Promise.resolve({ ok: false }) },
  getSource: function () { return Promise.resolve({ ok: false }) },
  getContentUsage: function () { return Promise.resolve({ ok: false }) },
  previewPropertyValues: function () { return Promise.resolve({ ok: false }) },
  savePropertyValues: function () { return Promise.resolve({ ok: false }) },
  listPropertyValues: function () { return Promise.resolve({ ok: false }) },
  getPropertyValue: function () { return Promise.resolve({ ok: false }) },
  getPropertyValueAsset: function () { return Promise.resolve({ ok: false }) },
  getRequirementCatalog: function () { return Promise.resolve({ ok: false }) },
  getRequirementValues: function () { return Promise.resolve({ ok: false }) },
  getResultAsset: function () { return Promise.resolve({ ok: false }) }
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
    if (spec === '@/api/cmp/polling') return require(path.resolve(ROOT, 'src/api/cmp/polling'))
    if (spec === '@/api/cmp/payload') return require(path.resolve(ROOT, 'src/api/cmp/payload'))
    if (spec === '@/api/cmp/range') return require(path.resolve(ROOT, 'src/api/cmp/range'))
    if (spec === '@/api/cmp/requirements') return require(path.resolve(ROOT, 'src/api/cmp/requirements'))
    if (spec === '@/api/cmp/sectionProjection') return require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
    if (spec === '@/api/cmp/jobStatus') return js
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    if (spec === '@/api/cmp/assetQueue') return require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))
    if (spec === './components/RequirementPanel' || spec === './components/ParseWarnings' ||
        spec === './components/FillWorkbench') return {}
    if (spec === '@/api/cmp/fillWorkspace') return require(path.resolve(ROOT, 'src/api/cmp/fillWorkspace'))
    if (spec === '@/api/cmp/aiFill') return require(path.resolve(ROOT, 'src/api/cmp/aiFill'))
    if (spec === '@/api/cmp/errors') return require(path.resolve(ROOT, 'src/api/cmp/errors'))
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

function identity (attempt, sha) {
  return {
    documentId: 'D',
    cmpJobId: 'J',
    resultRef: { jobId: 'p-J', attemptNo: attempt },
    publishedManifestSha256: String(sha || 'a').repeat(64)
  }
}

function makeVm (jobOverride) {
  const C = Vue.extend({
    // data() 里读 this.$route.params.documentId：用一个临时 this 提供路由再取 data
    data: function () {
      const self = Object.create(null)
      self.$route = { params: { documentId: 'D' } }
      return opts.data.call(self)
    },
    computed: opts.computed,
    methods: Object.assign({}, opts.methods)
  })
  const vm = new C()
  vm.$route = { params: { documentId: 'D' } }
  vm.latestJob = jobOverride || {
    cmpJobId: 'J',
    documentId: 'D',
    nativeState: 'SUCCEEDED',
    syncState: 'SYNCED',
    resultRef: { jobId: 'p-J', attemptNo: 1 },
    publishedManifestSha256: 'a'.repeat(64)
  }
  return vm
}

function answer (attempt, sha, available) {
  const data = Object.assign({}, identity(attempt, sha), {
    nativeState: 'SUCCEEDED',
    syncState: 'SYNCED',
    resultAvailable: available !== false
  })
  return { ok: true, data: data }
}

function reset () {
  calls.job = 0
  views.length = 0
  jobImpl = function () { return Promise.resolve(answer(1, 'a')) }
}

;(async () => {
  await test('解析失败后换新键，提交超时后重试复用同一个新键', async function () {
    const vm = makeVm({ cmpJobId: 'J', idempotencyKey: 'failed-job-key', nativeState: 'FAILED', syncState: 'SYNCED' })
    vm.idemSession = createIdempotencyKeySession()
    vm.idemSession.adopt(vm.latestJob.idempotencyKey)
    const keys = []
    const original = cmpApi.createParseJob
    cmpApi.createParseJob = async (documentId, key) => {
      assert.strictEqual(documentId, 'D')
      keys.push(key)
      throw new Error('响应超时')
    }
    try {
      assert.strictEqual(vm.canRetryParse, true)
      await vm.startParse()
      await vm.startParse()
      assert.strictEqual(keys.length, 2)
      assert.notStrictEqual(keys[0], 'failed-job-key')
      assert.strictEqual(keys[1], keys[0])
    } finally {
      cmpApi.createParseJob = original
    }
  })
  await test('身份待核对的失败摘要仍使用服务端原键', async function () {
    const vm = makeVm({ cmpJobId: 'J', idempotencyKey: 'unknown-job-key', nativeState: 'FAILED', syncState: 'UNKNOWN' })
    vm.idemSession = createIdempotencyKeySession()
    vm.idemSession.adopt(vm.latestJob.idempotencyKey)
    const keys = []
    const original = cmpApi.createParseJob
    cmpApi.createParseJob = async (documentId, key) => {
      keys.push(key)
      return { ok: false, kind: 'CONFLICT' }
    }
    try {
      assert.strictEqual(vm.canRetryParse, false)
      await vm.startParse()
      assert.deepStrictEqual(keys, ['unknown-job-key'])
    } finally {
      cmpApi.createParseJob = original
    }
  })
  await test('详情：同一身份只发起一次 full（在途去重）', async function () {
    reset()
    let release
    let count = 0
    jobImpl = function () {
      count++
      return new Promise(function (r) { release = r })
    }
    const vm = makeVm()
    vm.ensureVerified()
    vm.ensureVerified()
    vm.ensureVerified()
    await tick(10)
    assert.strictEqual(count, 1, '同一身份在途只允许一个 full 请求')
    assert.strictEqual(views.filter(function (v) { return v === 'full' }).length, 1)
    release(answer(1, 'a'))
    await tick(10)
    assert.strictEqual(vm.verification.state, 'AVAILABLE')
  })

  await test('详情：已有当前身份结论时不再重复核验', async function () {
    reset()
    const vm = makeVm()
    await vm.ensureVerified()
    await tick(10)
    const first = calls.job
    await vm.ensureVerified()
    await tick(10)
    assert.strictEqual(calls.job, first, '同一身份已有结论不重复核验')
  })

  await test('详情：attempt 换代使旧结论失效，并按新身份重新核验', async function () {
    reset()
    const vm = makeVm()
    await vm.ensureVerified()
    await tick(10)
    assert.strictEqual(vm.verification.state, 'AVAILABLE')
    // 同一任务推进到 attempt 2
    vm.latestJob = Object.assign({}, vm.latestJob, identity(2, 'b'))
    vm.invalidateVerification('任务身份已变化')
    await vm.ensureVerified()
    await tick(10)
    assert.strictEqual(vm.verification.key, js.identityKey(js.resultIdentityOf(vm.latestJob)),
      '结论必须绑定新身份')
    assert.ok(vm.verification.key.indexOf('|2|') >= 0, '必须指向 attempt 2：' + vm.verification.key)
  })

  await test('详情：迟到的旧身份响应不得写回（token 作废）', async function () {
    reset()
    let releaseOld
    jobImpl = function () { return new Promise(function (r) { releaseOld = r }) }
    const vm = makeVm()
    vm.ensureVerified()
    await tick(10)
    // 身份换代：token +1 使旧响应作废
    vm.invalidateVerification('任务已换代')
    assert.strictEqual(vm.verification, null)
    releaseOld(answer(1, 'a'))
    await tick(20)
    assert.strictEqual(vm.verification, null, '迟到的旧应答不得落地')
  })

  await test('详情：结论只在当前身份下有效（verificationStillValid）', async function () {
    reset()
    const vm = makeVm()
    await vm.ensureVerified()
    await tick(10)
    assert.strictEqual(vm.verificationStillValid, true)
    vm.latestJob = Object.assign({}, vm.latestJob, identity(2, 'a'))
    assert.strictEqual(vm.verificationStillValid, false, '身份变化后旧结论立即失效')
  })

  await test('详情：核验走 full 档、并发闸门存在', async function () {
    reset()
    const vm = makeVm()
    await vm.ensureVerified()
    await tick(10)
    assert.deepStrictEqual(views, ['full'], '详情核验必须使用 view=full')
    assert.strictEqual(vm.verifyGate.stats().limit, 1, '完整核验并发上限必须为 1')
  })

  await test('详情：失败/未知结论如实记录，不冒认成功', async function () {
    reset()
    jobImpl = function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'timeout', httpStatus: 0 }) }
    const vm = makeVm()
    await vm.ensureVerified()
    await tick(10)
    assert.strictEqual(vm.verification.state, 'UNKNOWN')
    assert.notStrictEqual(vm.verification.state, 'AVAILABLE')
  })

  await test('详情：重新核对（reverify）只对原任务再核一次，不创建任务', async function () {
    reset()
    const vm = makeVm()
    await vm.ensureVerified()
    await tick(10)
    const before = calls.job
    await vm.reverify()
    await tick(10)
    assert.ok(calls.job > before, '重新核对必须再发一次 full')
    assert.deepStrictEqual(views.slice(-1), ['full'])
  })

  console.log('\npassed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  setImmediate(function () { process.exit(failures > 0 ? 1 : 0) })
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
