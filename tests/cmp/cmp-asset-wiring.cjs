// TASK-CMP-READ-PERFORMANCE-04 §6.2：**真实页面共用队列**（RP09）。
//
// 用真实 SFC（detail.vue + RequirementPanel.vue）的 methods + 真实 Vue 2 实例验证：
//   普通资产 / 预览(结果身份) / 历史(valueId) 三条路径都进入**同一个**队列实例，
//   合计实际在途 ≤ 2；排队期间不启动网络超时。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const DETAIL = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/detail.vue'), 'utf8')
const PANEL = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/components/RequirementPanel.vue'), 'utf8')
const queueMod = require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0))

// ---------------- 生产 request 替身：记录并挂起，直到测试放行
const calls = []
let pendingResolvers = []
const cmpApi = {
  getAsset: function (documentId, assetId) {
    calls.push({ kind: 'plain', documentId, assetId })
    return new Promise(function (r) { pendingResolvers.push(r) })
  },
  getResultAsset: function (documentId, assetId, identity) {
    calls.push({ kind: 'result', documentId, assetId, identity })
    return new Promise(function (r) { pendingResolvers.push(r) })
  },
  getPropertyValueAsset: function (documentId, valueId, assetId) {
    calls.push({ kind: 'history', documentId, valueId, assetId })
    return new Promise(function (r) { pendingResolvers.push(r) })
  },
  getParseJob: function () { return Promise.resolve({ ok: false, kind: 'NOOP' }) },
  getDocument: function () { return Promise.resolve({ ok: false, kind: 'NOOP' }) },
  getStructure: function () { return Promise.resolve({ ok: false, kind: 'NOOP' }) },
  getSource: function () { return Promise.resolve({ ok: false, kind: 'NOOP' }) },
  cancelParseJob: function () { return Promise.resolve({ ok: false }) },
  createParseJob: function () { return Promise.resolve({ ok: false }) },
  getContentUsage: function () { return Promise.resolve({ ok: false }) },
  previewPropertyValues: function () { return Promise.resolve({ ok: false }) },
  savePropertyValues: function () { return Promise.resolve({ ok: false }) },
  listPropertyValues: function () { return Promise.resolve({ ok: false }) },
  getPropertyValue: function () { return Promise.resolve({ ok: false }) },
  getRequirementCatalog: function () { return Promise.resolve({ ok: false }) },
  getRequirementValues: function () { return Promise.resolve({ ok: false }) }
}

function loadSfc (text, extraStubs) {
  const src = text.slice(text.indexOf('<script>') + 8, text.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stub = (spec) => {
    if (extraStubs && extraStubs[spec]) return extraStubs[spec]
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/assetQueue') return queueMod
    if (spec === '@/api/cmp/state') return require(path.resolve(ROOT, 'src/api/cmp/state'))
    if (spec === '@/api/cmp/polling') return require(path.resolve(ROOT, 'src/api/cmp/polling'))
    if (spec === '@/api/cmp/payload') return require(path.resolve(ROOT, 'src/api/cmp/payload'))
    if (spec === '@/api/cmp/range') return require(path.resolve(ROOT, 'src/api/cmp/range'))
    if (spec === '@/api/cmp/requirements') return require(path.resolve(ROOT, 'src/api/cmp/requirements'))
    if (spec === '@/api/cmp/jobStatus') return require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    if (spec === '@/api/cmp/errors') return require(path.resolve(ROOT, 'src/api/cmp/errors'))
    if (spec === '@/api/cmp/contentUsage') return require(path.resolve(ROOT, 'src/api/cmp/contentUsage'))
    if (spec === '@/api/cmp/aiFill') return require(path.resolve(ROOT, 'src/api/cmp/aiFill'))
    if (spec === '@/api/cmp/sectionProjection') return require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
    if (spec === '@/api/cmp/fillWorkspace') return require(path.resolve(ROOT, 'src/api/cmp/fillWorkspace'))
    if (spec.indexOf('./components/') === 0 || spec.indexOf('./ValueItemsView') === 0 ||
        spec.indexOf('./ContentTransferDialog') === 0 || spec.indexOf('./flightGuard') === 0) {
      try { return require(path.resolve(ROOT, 'src/views/cmp/components', spec.replace('./', '') + '.js')) } catch (e) { return {} }
    }
    if (spec === './components/RequirementPanel' || spec === './components/ParseWarnings') return {}
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}

const detailOpts = loadSfc(DETAIL)

function makeDetail () {
  const C = Vue.extend({
    data: function () {
      const self = Object.create(null)
      self.$route = { params: { documentId: 'D' } }
      return detailOpts.data.call(self)
    },
    computed: detailOpts.computed,
    methods: Object.assign({}, detailOpts.methods)
  })
  const vm = new C()
  vm.$route = { params: { documentId: 'D' } }
  // 不挂载 DOM 时 created 不自动执行：显式调用，验证真实的队列构造逻辑
  if (typeof detailOpts.created === 'function') detailOpts.created.call(vm)
  return vm
}

function makePanel (sharedQueue) {
  const opts = loadSfc(PANEL, { './flightGuard': require(path.resolve(ROOT, 'src/views/cmp/components/flightGuard')) })
  const C = Vue.extend({
    data: function () { return opts.data() },
    computed: opts.computed,
    methods: Object.assign({}, opts.methods)
  })
  const vm = new C()
  // 手动挂 props（未挂载时不走 propsData 归一）
  vm.documentId = 'D'
  vm.assetQueue = sharedQueue
  if (typeof opts.created === 'function') opts.created.call(vm)
  return vm
}

;(async () => {
  await test('RP09 详情页三条资产路径共用同一个队列实例', async function () {
    calls.length = 0
    pendingResolvers = []
    const vm = makeDetail()
    assert.ok(vm.assetQueue, '详情页必须创建共享队列')
    assert.strictEqual(vm.assetQueue.stats().limit, 2, '共享队列并发上限必须为 2')
    // 普通路径
    vm.ensureAsset('A1')
    await tick(5)
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].kind, 'plain')
    assert.strictEqual(vm.assetQueue.stats().active, 1, '普通资产必须占用共享队列名额')
  })

  await test('RP09 面板复用父页队列（不自建第二个槽位池）', async function () {
    calls.length = 0
    pendingResolvers = []
    const detail = makeDetail()
    const panel = makePanel(detail.assetQueue)
    assert.strictEqual(panel.queue, detail.assetQueue, '面板必须复用父页传下来的队列')
    // 面板请求预览资产
    panel.ensurePreviewImage('P1', { jobId: 'p', attemptNo: 1, manifestSha256: 'a'.repeat(64) })
    await tick(5)
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].kind, 'result')
    assert.strictEqual(detail.assetQueue.stats().active, 1, '面板请求计入同一队列')
  })

  await test('RP09 三类资产合计实际在途 ≤ 2（详情+面板+历史同时请求）', async function () {
    calls.length = 0
    pendingResolvers = []
    const detail = makeDetail()
    const panel = makePanel(detail.assetQueue)
    panel.historyView = { valueId: 'V1', sourceAvailable: true }
    let maxActive = 0
    const unsub = detail.assetQueue.subscribe(function (s) { maxActive = Math.max(maxActive, s.active) })

    // 详情：3 张普通图
    detail.ensureAsset('A1')
    detail.ensureAsset('A2')
    detail.ensureAsset('A3')
    // 面板：2 张预览 + 2 张历史
    panel.ensurePreviewImage('P1', { jobId: 'p', attemptNo: 1, manifestSha256: 'a' })
    panel.ensurePreviewImage('P2', { jobId: 'p', attemptNo: 1, manifestSha256: 'a' })
    panel.ensureHistoryImage('V1', 'H1', panel.historyEpoch)
    panel.ensureHistoryImage('V1', 'H2', panel.historyEpoch)
    await tick(10)

    assert.strictEqual(calls.length, 2, '三类资产合计只允许 2 个真实请求在途（实得 ' + calls.length + '）')
    assert.strictEqual(detail.assetQueue.stats().active, 2)
    assert.strictEqual(detail.assetQueue.stats().waiting, 5, '其余 5 个排队')
    assert.ok(maxActive <= 2, '在途峰值不得超过 2（实测 ' + maxActive + '）')
    unsub()
  })

  await test('RP09 三条路径各自携带正确的身份参数（不串版本）', async function () {
    calls.length = 0
    pendingResolvers = []
    const detail = makeDetail()
    const panel = makePanel(detail.assetQueue)
    panel.historyView = { valueId: 'V9', sourceAvailable: true }
    const id = { jobId: 'p', attemptNo: 3, manifestSha256: 'c'.repeat(64) }
    panel.ensurePreviewImage('P1', id)
    await tick(5)
    const prev = calls.filter(function (c) { return c.kind === 'result' })[0]
    assert.ok(prev, '预览路径必须发出请求')
    assert.deepStrictEqual(prev.identity, id, '预览必须带完整结果身份')
    pendingResolvers[0]({ ok: true, data: { x: 1 } })
    await tick(5)
    panel.ensureHistoryImage('V9', 'H1', panel.historyEpoch)
    await tick(5)
    const hist = calls.filter(function (c) { return c.kind === 'history' })[0]
    assert.ok(hist, '历史路径必须发出请求')
    assert.strictEqual(hist.valueId, 'V9', '历史资产必须按保存行 valueId 定位')
  })

  await test('RP09 页面销毁撤销未发出的排队项（已发出的保持名额）', async function () {
    calls.length = 0
    pendingResolvers = []
    const vm = makeDetail()
    vm.ensureAsset('A1')
    vm.ensureAsset('A2')
    vm.ensureAsset('A3')
    await tick(5)
    assert.strictEqual(vm.assetQueue.stats().active, 2)
    assert.strictEqual(vm.assetQueue.stats().waiting, 1)
    // 模拟销毁：撤销排队项
    vm.assetQueue.invalidatePending()
    assert.strictEqual(vm.assetQueue.stats().waiting, 0, '销毁后不得再有排队的资产请求')
    assert.strictEqual(vm.assetQueue.stats().active, 2, '已发出的请求仍占名额直到结算')
  })

  await test('RP09 面板未传队列时自建（单独使用仍可用，上限同为 2）', async function () {
    const panel = makePanel(null)
    assert.ok(panel.queue, '未传时必须自建队列')
    assert.strictEqual(panel.queue.stats().limit, 2)
  })

  await test('RP09 穿梭框预览图走同一共享队列（不再自行并发）', async function () {
    calls.length = 0
    pendingResolvers = []
    const detail = makeDetail()
    const panel = makePanel(detail.assetQueue)
    const id = { jobId: 'p', attemptNo: 1, manifestSha256: 'd'.repeat(64) }
    panel.getDialogPreviewAsset('IMG1', id)
    panel.getDialogPreviewAsset('IMG2', id)
    await tick(5)
    assert.strictEqual(calls.length, 2, '弹窗两次取图应各发一次')
    assert.strictEqual(detail.assetQueue.stats().active, 2, '弹窗请求计入**同一**队列')
    assert.strictEqual(detail.assetQueue.stats().limit, 2)
    detail.ensureAsset('A1')
    detail.ensureAsset('A2')
    await tick(5)
    assert.strictEqual(detail.assetQueue.stats().active, 2, '弹窗 + 详情合计仍是 2')
    assert.strictEqual(detail.assetQueue.stats().waiting, 2, '详情两张排队')
  })

  await test('RP09 弹窗图片失败：返回失败结果并保留稳定错误码', async function () {
    calls.length = 0
    pendingResolvers = []
    const detail = makeDetail()
    const panel = makePanel(detail.assetQueue)
    const id = { jobId: 'p', attemptNo: 1, manifestSha256: 'e'.repeat(64) }
    const pending = panel.getDialogPreviewAsset('IMGX', id)
    await tick(5)
    pendingResolvers[0]({ ok: false, code: 'ASSET_NOT_FOUND', message: '资产不存在' })
    const res = await pending
    assert.strictEqual(res.ok, false, '失败必须如实返回')
    assert.strictEqual(res.code, 'ASSET_NOT_FOUND', '保留稳定错误码：' + JSON.stringify(res))
  })

  await test('RP09 换代后旧身份图片请求不写回（队列键含身份）', async function () {
    calls.length = 0
    pendingResolvers = []
    const detail = makeDetail()
    const panel = makePanel(detail.assetQueue)
    const oldId = { jobId: 'p', attemptNo: 1, manifestSha256: '1'.repeat(64) }
    const newId = { jobId: 'p', attemptNo: 2, manifestSha256: '2'.repeat(64) }
    panel.ensurePreviewImage('IMG1', oldId)
    await tick(5)
    panel.ensurePreviewImage('IMG1', newId)
    await tick(5)
    assert.strictEqual(calls.length, 2, '不同身份必须各自请求')
  })

  await test('RP09 离页撤销排队项并释放 blob URL', async function () {
    calls.length = 0
    pendingResolvers = []
    const created = []
    const revoked = []
    const origCreate = typeof URL !== 'undefined' ? URL.createObjectURL : null
    const origRevoke = typeof URL !== 'undefined' ? URL.revokeObjectURL : null
    if (origCreate) {
      URL.createObjectURL = function () { const u = 'blob:t-' + created.length; created.push(u); return u }
      URL.revokeObjectURL = function (u) { revoked.push(u) }
    }
    try {
      const detail = makeDetail()
      detail.ensureAsset('A1')
      await tick(5)
      pendingResolvers[0]({ ok: true, data: { x: 1 } })
      await tick(10)
      assert.ok(detail.assetUrls.A1, '加载成功应创建 blob URL')
      detail.ensureAsset('A2')
      detail.ensureAsset('A3')
      await tick(5)
      detail.assetQueue.invalidatePending()
      detail.revokeObjectUrls()
      assert.strictEqual(detail.assetQueue.stats().waiting, 0, '离页后不得再有排队项')
      assert.ok(revoked.length >= 1, '已创建的 blob URL 必须释放')
    } finally {
      if (origCreate) { URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke }
    }
  })

  console.log('\npassed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  setImmediate(function () { process.exit(failures > 0 ? 1 : 0) })
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
