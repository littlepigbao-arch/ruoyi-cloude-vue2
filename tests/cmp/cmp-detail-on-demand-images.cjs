// RP15：**按需图片加载**回归。
//
// 结构加载完成时**不得**拉取任何资产；只有选中章节后才拉该章节的图片，
// 且切换章节不重复拉取已缓存的图片。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const { createAssetQueue, createCmpLoader, ASSET_KIND } = require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/detail.vue'), 'utf8')

// RP15 P1（.crp13）：URL 计量垫片。
// 注意 Node 24 已原生提供 URL.createObjectURL（返回 blob:nodedata:…），
// 因此必须**无条件包装**而不能只在"函数不存在时"安装——否则计量恒为 0，用例失去判别力。
const urlStats = { created: 0, revoked: 0, live: [] }
URL.createObjectURL = function (blob) {
  urlStats.created++
  const u = 'blob:rp15test-' + urlStats.created
  urlStats.live.push(u)
  return u
}
URL.revokeObjectURL = function (u) {
  urlStats.revoked++
  const i = urlStats.live.indexOf(u)
  if (i >= 0) urlStats.live.splice(i, 1)
}

let passed = 0
let failures = 0
// 串行队列：前一条用例的异步请求必须发完并落账，再做下一条（否则跨用例串扰）
const queue = []
function test (name, fn) { queue.push({ name, fn }) }
const tick = () => new Promise((r) => setTimeout(r, 0))
async function drain () {
  for (const t of queue) {
    try { await t.fn(); passed++; console.log('PASS ' + t.name) }
    catch (e) { failures++; console.error('FAIL ' + t.name + ': ' + e.message) }
    await new Promise((r) => setTimeout(r, 60))   // 让在途请求结算
  }
}

// ---------- 资产请求记录（真实 request.js 的形状）
const assetCalls = []
// 可控结算：每个资产返回一个待决 promise，由用例决定何时完成
const resolvers = {}
let gated = false
const cmpApi = {
  getParseJob: function () { return Promise.resolve({ ok: false, kind: 'NOT_FOUND' }) },
  getDocument: function () { return new Promise(function () {}) },
  getStructure: function () { return new Promise(function () {}) },
  getContentUsage: function () { return new Promise(function () {}) },
  previewPropertyValues: function () { return Promise.resolve({ ok: false }) },
  savePropertyValues: function () { return Promise.resolve({ ok: false }) },
  listPropertyValues: function () { return Promise.resolve({ ok: false }) },
  getPropertyValue: function () { return Promise.resolve({ ok: false }) },
  getPropertyValueAsset: function () { return Promise.resolve({ ok: false }) },
  getRequirementCatalog: function () { return Promise.resolve({ ok: false }) },
  getRequirementValues: function () { return Promise.resolve({ ok: false }) },
  getResultAsset: function (documentId, assetId) {
    assetCalls.push(assetId)
    if (!gated) return Promise.resolve({ ok: true, data: new Blob([assetId], { type: 'image/png' }) })
    return new Promise(function (resolve) { resolvers[assetId] = function () { resolve({ ok: true, data: new Blob([assetId], { type: 'image/png' }) }) } })
  },
  getAsset: function (documentId, assetId) {
    assetCalls.push(assetId)
    if (!gated) return Promise.resolve({ ok: true, data: new Blob([assetId], { type: 'image/png' }) })
    return new Promise(function (resolve) { resolvers[assetId] = function () { resolve({ ok: true, data: new Blob([assetId], { type: 'image/png' }) }) } })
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
    if (spec === './components/RequirementPanel' || spec === './components/ParseWarnings' ||
        spec === './components/FillWorkbench') return {}
    return require(path.resolve(ROOT, 'src/api/cmp/' + spec.replace('@/api/cmp/', '')))
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

const STRUCTURE = {
  sections: [
    { sectionId: 'S1', number: '1', title: '概述', level: 1, parentId: null, directBlockIds: ['B1'] },
    { sectionId: 'S2', number: '2', title: '要求', level: 1, parentId: null, directBlockIds: ['B2'] }
  ],
  blocks: [
    { blockId: 'B1', sectionId: 'S1', type: 'image', assetId: 'A1', order: 0 },
    { blockId: 'B2', sectionId: 'S2', type: 'image', assetId: 'A2', order: 0 }
  ]
}

function makeVm () {
  // 与既有用例一致：**不挂载**（不需要 DOM），只建立响应式实例，watch 依然生效
  const C = Vue.extend({
    data: function () {
      const self = Object.create(null)
      self.$route = { params: { documentId: 'D' } }
      return opts.data.call(self)
    },
    computed: opts.computed,
    watch: opts.watch,
    methods: Object.assign({}, opts.methods)
  })
  const vm = new C()
  vm.$route = { params: { documentId: 'D' } }
  // 资产队列由 created 建立；这里按同样参数手工建立，避免触发文档加载
  vm.idemSession = null
  vm.assetQueue = createAssetQueue({ limit: 2, timeoutMs: 120000, loader: createCmpLoader(cmpApi, 120000) })
  return vm
}

test('结构加载完成后不拉取任何资产（未选章节）', async () => {
  const vm = makeVm()
  vm.structure = STRUCTURE
  await tick()
  await tick()
  assert.deepStrictEqual(assetCalls, [], '未选章节时不应有资产请求，实际：' + JSON.stringify(assetCalls))
})

test('点击空直属父章节展示所有后代内容，重复块只显示一次', () => {
  const vm = makeVm()
  vm.structure = {
    sections: [
      { sectionId: 'P', parentId: null, directBlockIds: [] },
      { sectionId: 'C', parentId: 'P', directBlockIds: ['B1'] },
      { sectionId: 'G', parentId: 'C', directBlockIds: ['B1', 'B2'] },
      { sectionId: 'OTHER', parentId: null, directBlockIds: ['B3'] }
    ],
    blocks: [
      { blockId: 'B2', order: 2, type: 'text' },
      { blockId: 'B1', order: 1, type: 'text' },
      { blockId: 'B3', order: 3, type: 'text' }
    ]
  }
  vm.currentSectionId = 'P'
  assert.deepStrictEqual(vm.currentBlocks.map(block => block.blockId), ['B1', 'B2'])
  vm.$destroy()
})

test('选章节1 只请求 A1', async () => {
  assetCalls.length = 0
  const vm = makeVm()
  vm.structure = STRUCTURE
  vm.currentSectionId = 'S1'
  await tick(); await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A1'], '应为 [A1]，实际：' + JSON.stringify(assetCalls))
})

test('切到章节2 才请求 A2，且不重复请求 A1', async () => {
  assetCalls.length = 0
  const vm = makeVm()
  vm.structure = STRUCTURE
  vm.currentSectionId = 'S1'
  await tick(); await tick(); await tick()
  vm.currentSectionId = 'S2'
  await tick(); await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A1', 'A2'], '应为 [A1,A2]，实际：' + JSON.stringify(assetCalls))
})

test('ensureSectionImages 只遍历当前章节的块', async () => {
  assetCalls.length = 0
  const vm = makeVm()
  vm.structure = STRUCTURE
  vm.currentSectionId = 'S2'
  await tick(); await tick()
  vm.ensureSectionImages()
  await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A2'], '应为 [A2]，实际：' + JSON.stringify(assetCalls))
})

test('切章撤销旧章节排队项：A3 不再发出，B1 先取得槽位', async () => {
  // 复刻复核 .crp11 P1：章节1 有 A1/A2/A3（两个槽位被占，A3 排队），任一在途图结算前切到章节2（B1）
  gated = true
  assetCalls.length = 0
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  const STRUCT = {
    sections: [
      { sectionId: 'S1', number: '1', title: '概述', level: 1, parentId: null, directBlockIds: ['A1b', 'A2b', 'A3b'] },
      { sectionId: 'S2', number: '2', title: '要求', level: 1, parentId: null, directBlockIds: ['B1b'] }
    ],
    blocks: [
      { blockId: 'A1b', sectionId: 'S1', type: 'image', assetId: 'A1', order: 0 },
      { blockId: 'A2b', sectionId: 'S1', type: 'image', assetId: 'A2', order: 1 },
      { blockId: 'A3b', sectionId: 'S1', type: 'image', assetId: 'A3', order: 2 },
      { blockId: 'B1b', sectionId: 'S2', type: 'image', assetId: 'B1', order: 0 }
    ]
  }
  const vm = makeVm()
  vm.structure = STRUCT
  vm.currentSectionId = 'S1'
  await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A1', 'A2'], '首轮应只发出 A1/A2（A3 排队），实际：' + JSON.stringify(assetCalls))
  // 任一在途图结算前切章
  vm.currentSectionId = 'S2'
  await tick(); await tick()
  // 结算 A1：旧章节的 A3 不得抢在 B1 之前发出
  resolvers.A1()
  await tick(); await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A1', 'A2', 'B1'], '切章后应发出 B1 而非 A3，实际：' + JSON.stringify(assetCalls))
  assert(assetCalls.indexOf('A3') < 0, 'A3 永远不得发出')
  // 其余结算不改变结论
  resolvers.A2(); resolvers.B1()
  await tick(); await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A1', 'A2', 'B1'], 'A3 始终未发出，实际：' + JSON.stringify(assetCalls))
  gated = false
})

test('共享需求：章节先请求、预览后加入 → 切章后预览仍取得结果', async () => {
  // 复核 .crp12 要求的两条对照之一：留下的是**后加入**的消费者
  gated = true
  assetCalls.length = 0
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  const queue = createAssetQueue({ limit: 1, timeoutMs: 120000, loader: createCmpLoader(cmpApi, 120000) })
  const sec = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'X1' }, null)
  const prev = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'X1' }, null)
  assert.strictEqual(prev.shared, true, '预览应复用同一物理请求')
  sec.cancel()                       // 章节离开（只有自己的需求被撤销）
  assert.deepStrictEqual(assetCalls, ['X1'], '物理请求应已发出且只有一次')
  resolvers.X1()
  const got = await prev.promise
  // createCmpLoader 会把 {ok, data} 解包成 data（Blob），这里断言拿到的是 loader 的真实产物
  assert(got instanceof Blob, '留下的预览消费者必须拿到资产数据，实际：' + String(got))
  gated = false
})

test('共享需求：预览先请求、章节后加入 → 切章后预览仍取得结果', async () => {
  // 对照之二：留下的是**先请求**的消费者
  gated = true
  assetCalls.length = 0
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  const queue = createAssetQueue({ limit: 1, timeoutMs: 120000, loader: createCmpLoader(cmpApi, 120000) })
  const prev = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'X2' }, null)
  const sec = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'X2' }, null)
  assert.strictEqual(sec.shared, true, '章节应复用同一物理请求')
  sec.cancel()
  assert.deepStrictEqual(assetCalls, ['X2'], '物理请求只发一次')
  resolvers.X2()
  const got = await prev.promise
  assert(got instanceof Blob, '先请求的预览消费者必须拿到资产数据，实际：' + String(got))
  gated = false
})

test('共享需求：两项都还在**排队**时章节离开，预览仍能得到同一物理请求', async () => {
  // 复核 .crp12 的核心场景：A3 尚未发出（槽位被占），侧面板/预览与章节共享同一键
  gated = true
  assetCalls.length = 0
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  const queue = createAssetQueue({ limit: 1, timeoutMs: 120000, loader: createCmpLoader(cmpApi, 120000) })
  const blocker = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'BLK' }, null) // 占满唯一槽位
  const sec = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'X3' }, null)
  const prev = queue.request(ASSET_KIND.RESULT_IDENTITY, { documentId: 'D', assetId: 'X3' }, null)
  assert.strictEqual(prev.shared, true, '预览应复用同一物理请求')
  assert.strictEqual(queue.stats().waiting, 1, 'X3 应仍在排队（只有一项）')
  sec.cancel()                                  // 章节切走：只撤自己的需求
  assert.strictEqual(queue.stats().waiting, 1, '有其它消费者时排队项必须保留')
  resolvers.BLK()                               // 释放槽位 → X3 才真正发出
  await tick(); await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['BLK', 'X3'], 'X3 必须发出且只发一次，实际：' + JSON.stringify(assetCalls))
  resolvers.X3()
  const got = await prev.promise
  assert(got instanceof Blob, '预览消费者必须拿到资产数据')
  gated = false
})

test('切走后订阅退出的消费者不写回图片，且清理后无残留 URL', async () => {
  // 复核 .crp13 第一案：S1 请求 A1，切到 S2 后才结算
  gated = true
  assetCalls.length = 0
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  urlStats.created = 0; urlStats.revoked = 0; urlStats.live.length = 0
  const STRUCT = {
    sections: [
      { sectionId: 'S1', number: '1', title: '概述', level: 1, parentId: null, directBlockIds: ['C1'] },
      { sectionId: 'S2', number: '2', title: '要求', level: 1, parentId: null, directBlockIds: [] }
    ],
    blocks: [{ blockId: 'C1', sectionId: 'S1', type: 'image', assetId: 'A1', order: 0 }]
  }
  const vm = makeVm()
  vm.structure = STRUCT
  vm.currentSectionId = 'S1'
  await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A1'], 'A1 应已发出')
  vm.currentSectionId = 'S2'          // 切走（A1 已发出，槽位保留直到结算）
  await tick(); await tick()
  resolvers.A1()                      // 结算发生在切走之后
  await tick(); await tick(); await tick()
  assert.strictEqual(vm.assetUrls.A1, undefined, '已退出订阅不得写回 assetUrls')
  assert.strictEqual(urlStats.created, 0, '已退出订阅不得创建 blob URL')
  vm.revokeObjectUrls()
  assert.deepStrictEqual(urlStats.live, [], '页面清理后不得有残留 URL')
  gated = false
})

test('切回原章节只发一次网络请求、只创建一个 URL，且无残留', async () => {
  // 复核 .crp13 第二案：S1 请求 A1，S2 → S1 后才结算
  gated = true
  assetCalls.length = 0
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  urlStats.created = 0; urlStats.revoked = 0; urlStats.live.length = 0
  const STRUCT = {
    sections: [
      { sectionId: 'S1', number: '1', title: '概述', level: 1, parentId: null, directBlockIds: ['C2'] },
      { sectionId: 'S2', number: '2', title: '要求', level: 1, parentId: null, directBlockIds: [] }
    ],
    blocks: [{ blockId: 'C2', sectionId: 'S1', type: 'image', assetId: 'A2', order: 0 }]
  }
  const vm = makeVm()
  vm.structure = STRUCT
  vm.currentSectionId = 'S1'
  await tick(); await tick()
  vm.currentSectionId = 'S2'
  await tick(); await tick()
  vm.currentSectionId = 'S1'          // 切回：旧订阅已退出，重新订阅同键
  await tick(); await tick()
  assert.deepStrictEqual(assetCalls, ['A2'], '切回不得重复发起网络请求，实际：' + JSON.stringify(assetCalls))
  resolvers.A2()
  await tick(); await tick(); await tick()
  assert.strictEqual(urlStats.created, 1, '同一次响应只应创建一个 URL，实际：' + urlStats.created)
  assert(typeof vm.assetUrls.A2 === 'string' && vm.assetUrls.A2, '存活消费者必须能显示图片')
  vm.revokeObjectUrls()
  assert.deepStrictEqual(urlStats.live, [], '页面清理后不得有残留 URL')
  gated = false
})

drain().then(() => {
  console.log(JSON.stringify({ suites: 1, items: passed + failures, passed, failures }))
  process.exit(failures ? 1 : 0)
})
