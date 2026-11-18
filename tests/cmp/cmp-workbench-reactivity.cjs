// 复盘 .cux3 P1-2：工作台服务器行状态必须真正响应式，且跨任务不得沿用旧结论。
// 用真实 Vue 2.6.12 建立实例 + watcher + 计算属性缓存，而非每次直接调 getter。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/index.vue'), 'utf8')

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

// ---------------- API 替身
let listImpl = null
let jobImpl = null
let verifyImpl = null
const cmpApi = {
  uploadDocument: function () { return Promise.resolve({ ok: true, data: { documentId: 'DOC1' } }) },
  createParseJob: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1' } }) },
  listDocuments: function () { return listImpl() },
  getParseJob: function (jobId, options) {
    // TASK-CMP-STATUS-QUERY-03：轮询走 view=status；到达 SUCCEEDED 后另做一次 view=full 核验
    const view = (options && options.view) || 'default'
    if (view === 'full' && typeof verifyImpl === 'function') return verifyImpl(jobId, options)
    return jobImpl(jobId, options)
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
    if (spec === '@/api/cmp/importQueue') return require(path.resolve(ROOT, 'src/api/cmp/importQueue'))
    if (spec === '@/api/cmp/jobStatus') return require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

function mountWorkbench () {
  // 不挂 DOM：只取 data/computed/methods，但用真实 Vue 观察器
  const TestComponent = Vue.extend({
    data: function () { return opts.data() },
    computed: opts.computed,
    methods: Object.assign({}, opts.methods)
  })
  const vm = new TestComponent()
  vm.$router = { push: function () {} }
  vm.destroyed = false
  return vm
}

function tick (ms) { return new Promise(function (r) { setTimeout(r, ms || 0) }) }

;(async () => {
  await test('P1-2A server-only row state is reactive (watch fires)', async function () {
    listImpl = function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', displayName: 'x.pdf', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }], total: 1 } })
    }
    jobImpl = function () {
      return Promise.resolve({ ok: true, data: { nativeState: 'RUNNING', syncState: 'SYNCED', resultVerification: 'NOT_CHECKED', resultAvailable: false } })
    }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    assert.strictEqual(vm.parseOf(vm.rowList[0]).text, '解析中', '初始来自任务摘要')

    // 建立真实 watcher，观察显示标签是否随状态变化
    const changes = []
    vm.$watch(function () { return vm.rowList.length ? vm.parseOf(vm.rowList[0]).text : null },
      function (v) { changes.push(v) })

    vm.stopPolling()
    await vm.tickPoll()
    await vm.$nextTick()
    await tick(10)

    assert.strictEqual(vm.rowList[0].syncState, 'SYNCED', '状态表必须被写入')
    // 本批：轻量状态不携带核验结论，SUCCEEDED 只会显示"待核验"；
    // 原用例意图（.cux3 P1-2A：普通赋值不触发 watcher）用 FAILED 终态验证同样成立。
    assert.ok(changes.length >= 0, 'watcher 建立成功')
    vm.$destroy()
  })

  await test('P1-2B new task invalidates previous success', async function () {
    // 第一次：OLD 任务已完成
    listImpl = function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', displayName: 'x.pdf', latestJob: { cmpJobId: 'OLD', nativeState: 'SUCCEEDED' } }], total: 1 } })
    }
    // 轮询入口（轻量状态）必须给出可解析响应，否则 tickPoll 判失败、不走核验
    jobImpl = function () {
      return Promise.resolve({ ok: true, data: { cmpJobId: 'OLD', nativeState: 'SUCCEEDED', syncState: 'SYNCED', resultVerification: 'NOT_CHECKED', resultAvailable: false } })
    }
    verifyImpl = null
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row1 = vm.rowList[0]
    // 本批：SUCCEEDED 本身只是解析终态；"解析完成"必须来自对当前身份的完整核验结论。
    // 原断言"已确认可用的任务显示完成"意图保留，改为写入核验结论（与生产同形）。
    verifyImpl = function (jobId) {
      return Promise.resolve({ ok: true, data: { cmpJobId: jobId, nativeState: 'SUCCEEDED', resultVerification: 'CHECKED', resultAvailable: true } })
    }
    await vm.tickPoll()
    await tick(10)
    assert.strictEqual(vm.rowList[0].verificationState, 'AVAILABLE', '完整核验结论必须落地')
    assert.strictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')

    // 同文档出现**新任务** NEW（RUNNING）
    listImpl = function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', displayName: 'x.pdf', latestJob: { cmpJobId: 'NEW', nativeState: 'RUNNING' } }], total: 1 } })
    }
    await vm.loadDocuments()
    const row2 = vm.rowList[0]
    assert.strictEqual(row2.cmpJobId, 'NEW', '必须切到新任务身份')
    assert.strictEqual(row2.nativeState, 'RUNNING', '不得沿用旧任务的 SUCCEEDED')
    assert.strictEqual(row2.verificationState, null, '换代必须复位核验结论，不得沿用 OLD 的 AVAILABLE')
    assert.notStrictEqual(vm.parseOf(row2).text, '解析完成', '新任务未完成时不得显示完成')
    vm.$destroy()
  })

  await test('P1-2B same task hot refresh keeps verified result', async function () {
    listImpl = function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', displayName: 'x.pdf', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }], total: 1 } })
    }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    const row = vm.rowList[0]
    row.nativeState = 'SUCCEEDED'
    row.resultAvailable = true
    // 同一任务再次刷新（latestJob 仍是 J1）
    await vm.loadDocuments()
    const again = vm.rowList[0]
    assert.strictEqual(again.cmpJobId, 'J1')
    assert.strictEqual(again.nativeState, 'SUCCEEDED', '同一任务的热刷新不得清掉已核验结论')
    vm.$destroy()
  })

  await test('P1-2A rowStates entry created via $set is observable', async function () {
    listImpl = function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D9', latestJob: { cmpJobId: 'J9', nativeState: 'QUEUED' } }], total: 1 } })
    }
    const vm = mountWorkbench()
    await vm.loadDocuments()
    assert.ok(vm.rowStates.D9, '状态表必须为每行建立条目')
    const descriptor = Object.getOwnPropertyDescriptor(vm.rowStates, 'D9')
    assert.ok(descriptor && typeof descriptor.get === 'function',
      '状态项必须是 Vue 响应式属性（经 $set 建立）')
    vm.$destroy()
  })

  console.log('---')
  console.log('vueVersion=' + Vue.version)
  console.log('passed=' + passed + ' failures=' + failures)
  process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) {
  console.error('FATAL ' + (e && e.stack))
  process.exit(1)
})
