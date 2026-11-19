// 复盘 .cux3：跨组件真实数据链 + 真实 Vue 2 响应式回归。
//
// 关键教训：此前测试直接给弹窗传"顶层已带 directBlockIds"的节点，
// 跳过了 detail.vue 真实产生的 {id, raw, label, children} 形态，
// 于是"所有章节都是空的"这条缺陷被完全掩盖。
// 本文件从**生产结构契约**出发，逐层验证：detail 节点 → 投影 → 弹窗 → 可加入。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const sp = require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
const contentUsage = require(path.resolve(ROOT, 'src/api/cmp/contentUsage'))

let passed = 0
let failures = 0
// 复核 .cux4 R4-4：用例可能是异步的，必须 **await** 完成后再判定。
// 原实现只调用 fn() 不等待 Promise，异步断言尚未运行就被记为通过（任务书禁止）。
async function test (name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS ' + name)
  } catch (e) {
    failures++
    console.error('FAIL ' + name + ': ' + (e && e.message))
  }
}

// 复核 .cux5 R5-2：未处理的异步拒绝**必须计入失败**并最终导致非零退出。
// 原实现只 push 到数组却从不参与判定，运行时 TypeError 被吞掉、退出码仍为 0。
const unhandled = []
process.on('unhandledRejection', function (e) { unhandled.push(e) })
process.on('uncaughtException', function (e) { unhandled.push(e) })

// 提供真实 Blob / URL 环境：createObjectURL 只接受真实 Blob，
// 用字符串冒充会抛 TypeError（这正是上一轮被吞掉的异常）。
const createdUrls = []
const revokedUrls = []
global.Blob = global.Blob || require('buffer').Blob
global.URL = {
  createObjectURL: function (obj) {
    if (!(obj instanceof global.Blob)) {
      throw new TypeError('URL.createObjectURL requires a Blob instance')
    }
    const u = 'blob:mock-' + (createdUrls.length + 1)
    createdUrls.push(u)
    return u
  },
  revokeObjectURL: function (u) { revokedUrls.push(u) }
}
function makeBlob () { return new global.Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) }

// ---------------- 生产结构（structure.sections 契约）
const SECTIONS = [
  { sectionId: 'S1', parentId: null, number: '1', title: '概述', order: 0, pageStart: 5, directBlockIds: ['B1', 'B2'] },
  { sectionId: 'S2', parentId: 'S1', number: '1.1', title: '适用范围', order: 1, pageStart: 6, directBlockIds: ['B3'] },
  { sectionId: 'S3', parentId: 'S1', number: '1.2', title: '术语', order: 2, pageStart: 7, directBlockIds: [] },
  { sectionId: 'S4', parentId: null, number: '2', title: '组织', order: 3, pageStart: 8, directBlockIds: ['B9'] }
]

/** 精确复刻 detail.vue 的 sectionTree 构建方式。 */
function buildDetailTree (sections) {
  const byParent = new Map()
  for (const s of sections) {
    const pid = s.parentId || null
    if (!byParent.has(pid)) byParent.set(pid, [])
    byParent.get(pid).push({
      id: s.sectionId,
      raw: s,
      label: (s.number ? s.number + ' ' : '') + (s.title || s.sectionId),
      children: []
    })
  }
  const attach = (nodes) => {
    for (const n of nodes) n.children = attach(byParent.get(n.id) || [])
    return nodes
  }
  return attach(byParent.get(null) || [])
}

const DETAIL_TREE = buildDetailTree(SECTIONS)

// ---------------- P1-1：投影必须读 raw
;async function runAll () {
await test('P1-1 projection reads block info from detail node.raw', function () {
  const p = sp.projectSectionNode(DETAIL_TREE[0])
  assert.deepStrictEqual(p.directBlockIds, ['B1', 'B2'],
    'detail 节点块信息在 raw 中，投影必须读到（否则所有章节都被当空）')
  assert.strictEqual(p.pageStart, 5)
  assert.strictEqual(p.order, 0)
  assert.strictEqual(p.explicitMissing, false)
})

await test('P1-1 tree projection keeps hierarchy, order and pages', function () {
  const tree = sp.projectSectionTree(DETAIL_TREE)
  assert.strictEqual(tree.length, 2, '两个根章节')
  assert.strictEqual(tree[0].children.length, 2, 'S1 有两个子章节')
  assert.strictEqual(tree[0].label, '1 概述')
  const flat = sp.flattenSections(tree)
  assert.deepStrictEqual(flat.map(function (n) { return n.id }), ['S1', 'S2', 'S3', 'S4'])
  assert.deepStrictEqual(flat.map(function (n) { return n.order }), [0, 1, 2, 3])
})

await test('P1-1 missing metadata is flagged, not silently treated as empty', function () {
  const p = sp.projectSectionNode({ id: 'X', label: 'X', children: [] })
  assert.strictEqual(p.explicitMissing, true, '无任何来源的块信息必须标记缺失')
  const real = sp.projectSectionNode({ id: 'S3', raw: SECTIONS[2], label: '1.2 术语', children: [] })
  assert.strictEqual(real.explicitMissing, false)
  assert.deepStrictEqual(real.directBlockIds, [], '真实空章节是"有数组但为空"')
})

await test('P1-1 accepts plain structure sections too', function () {
  const p = sp.projectSectionNode(SECTIONS[0])
  assert.deepStrictEqual(p.directBlockIds, ['B1', 'B2'])
  assert.strictEqual(p.id, 'S1')
})

// ---------------- P2-2：含子章节展开
await test('P2-2 descendants excluded by default', function () {
  const tree = sp.projectSectionTree(DETAIL_TREE)
  const r = sp.resolveSectionSelection(tree, ['S1'], false)
  assert.deepStrictEqual(r.sectionIds, ['S1'])
  assert.deepStrictEqual(r.blockIds, ['B1', 'B2'])
})

await test('P2-2 descendants included when enabled (ordered, deduped)', function () {
  const tree = sp.projectSectionTree(DETAIL_TREE)
  const r = sp.resolveSectionSelection(tree, ['S1'], true)
  assert.deepStrictEqual(r.sectionIds, ['S1', 'S2', 'S3'], '父与全部后代，按文档顺序')
  assert.deepStrictEqual(r.blockIds, ['B1', 'B2', 'B3'], '合并去重')
})

await test('P2-2 parent with empty own blocks still yields child content', function () {
  const tree = sp.projectSectionTree([
    { sectionId: 'P', parentId: null, number: '1', title: 'P', order: 0, pageStart: 1, directBlockIds: [] },
    { sectionId: 'C', parentId: 'P', number: '1.1', title: 'C', order: 1, pageStart: 2, directBlockIds: ['B7'] }
  ])
  const off = sp.resolveSectionSelection(tree, ['P'], false)
  assert.deepStrictEqual(off.blockIds, [], '关闭时父章无直属块')
  const on = sp.resolveSectionSelection(tree, ['P'], true)
  assert.deepStrictEqual(on.blockIds, ['B7'], '开启后可取到子章内容')
})

// ---------------- 弹窗（真实 Vue 实例）
const DIALOG_SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/components/ContentTransferDialog.vue'), 'utf8')
function loadDialogOptions () {
  const src = DIALOG_SFC.slice(DIALOG_SFC.indexOf('<script>') + 8, DIALOG_SFC.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stub = (spec) => {
    if (spec === '@/api/cmp/contentUsage') return contentUsage
    if (spec === '@/api/cmp/sectionProjection') return sp
    if (spec === './ValueItemsView') return { name: 'ValueItemsView', render: function (h) { return h('div') } }
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const DIALOG_OPTS = loadDialogOptions()

function mountDialog (over) {
  const Ctor = Vue.extend(DIALOG_OPTS)
  return new Ctor({
    propsData: Object.assign({
      visible: true,
      documentId: 'DOC1',
      propertyId: 'CMP-REQ-0010',
      propertyLabel: '产品标识号编号规则',
      sectionTree: DETAIL_TREE,      // 直接用 detail 产出的形态
      contentUsage: { verifiable: true, truncated: false, blocks: [] },
      resultIdentity: { jobId: 'J1', attemptNo: 1, manifestSha256: 'a'.repeat(64) },
      previewHandler: function () { return Promise.resolve({ ok: true, data: { value: { items: [] } } }) },
      saveHandler: function () { return Promise.resolve({ ok: true, data: { versionNo: 1 } }) },
      getPreviewAsset: function () { return Promise.resolve({ ok: true, data: makeBlob() }) },
      unsettled: false
    }, over || {})
  })
}

await test('P1-1 dialog marks real sections as available (not empty)', function () {
  const vm = mountDialog()
  const s1 = vm.treeData[0]
  assert.strictEqual(s1.blockCount, 2)
  assert.strictEqual(s1.usageState, 'available', '真实有内容章节必须是可用，不能是 empty')
  vm.onNodeClick(s1)
  assert.strictEqual(vm.canAdd, true, '真实数据链下"加入"必须可用')
  vm.$destroy()
})

await test('P1-1 dialog flags unverifiable nodes instead of empty', function () {
  const vm = mountDialog({ sectionTree: [{ id: 'Z', label: 'Z', children: [] }] })
  assert.strictEqual(vm.treeData[0].usageState, 'unverifiable')
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.canAdd, false)
  vm.$destroy()
})

await test('P2-2 含子章节 switch changes effective blocks and payload', function () {
  const vm = mountDialog()
  // 关闭时加入：只提交 S1
  vm.includeDescendants = false
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.canAdd, true)
  vm.addSelected()
  assert.deepStrictEqual(vm.buildPayload().sectionIds, ['S1'], '关闭时只提交直属章节')
  // 清空后开启含子章节再加入：提交展开后的集合
  vm.clearDraft()
  vm.includeDescendants = true
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.canAdd, true)
  vm.addSelected()
  assert.deepStrictEqual(vm.buildPayload().sectionIds, ['S1', 'S2', 'S3'],
    '含子章节必须真正展开并提交展开后的章节集合')
  // 右侧块数必须与展开后的集合一致（同一有效块集合）
  assert.deepStrictEqual(vm.merged.blockIds, ['B1', 'B2', 'B3'])
  vm.$destroy()
})

await test('P2-2 enabled descendants respect child occupancy', function () {
  const vm = mountDialog({
    contentUsage: { verifiable: true, truncated: false, blocks: [{ blockId: 'B3', propertyIds: ['X'], valueIds: [1] }] }
  })
  vm.onNodeClick(vm.treeData[0])   // S1 自身可用（B1,B2），但子章节 S2 的 B3 已占用
  assert.strictEqual(vm.includeDescendants, false)
  assert.strictEqual(vm.canAdd, true, '仅直属内容时 S1 可用')
  vm.includeDescendants = true
  assert.strictEqual(vm.canAdd, false, '开启含子章节后，子章占用必须被计入，不得绕过')
  vm.$destroy()
})

// ---------------- P2-3：截断占用前端禁用
await test('P2-3 truncated usage disables adding in real Vue instance', function () {
  const vm = mountDialog({ contentUsage: { verifiable: true, truncated: true, blocks: [], usedBlockCount: 5001 } })
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.usageUsable, false, '截断占用不得用于加入决策')
  assert.strictEqual(vm.canAdd, false)
  vm.addSelected()
  assert.strictEqual(vm.draft.length, 0, '截断时不得加入')
  assert.ok(/超过|上限|无法核对/.test(vm.errorText), '应给出明确原因：' + vm.errorText)
  vm.$destroy()
})

// ---------------- P2-1：预览图片按身份加载
await test('P2-1 preview loads images via identity-bound asset API', async function () {
  let assetCalls = []
  const vm = mountDialog({
    previewHandler: function () {
      return Promise.resolve({
        ok: true,
        data: {
          value: { items: [{ type: 'image', assetId: 'IM1' }] },
          resultIdentity: { jobId: 'J1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
        }
      })
    },
    getPreviewAsset: function (assetId) {
      assetCalls.push(assetId)
      return Promise.resolve({ ok: true, data: makeBlob() })
    }
  })
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  await vm.doPreview()
  await new Promise(function (r) { setTimeout(r, 30) })
  assert.deepStrictEqual(assetCalls, ['IM1'], '必须按预览身份请求图片资产')
  assert.ok(vm.previewIdentity && vm.previewIdentity.jobId, '必须保存预览结果身份')
  vm.$destroy()
})

await test('P2-1 preview without identity does not fall back to latest asset', async function () {
  let called = false
  const vm = mountDialog({
    previewHandler: function () {
      return Promise.resolve({ ok: true, data: { value: { items: [{ type: 'image', assetId: 'IM1' }] } } })
    },
    getPreviewAsset: function () { called = true; return Promise.resolve({ ok: true, data: makeBlob() }) }
  })
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  await vm.doPreview()
  await new Promise(function (r) { setTimeout(r, 10) })
  assert.strictEqual(called, false, '缺身份时不得退回最新资产加载')
  assert.ok(/结果身份/.test(vm.errorText), '应明确提示缺身份')
  vm.$destroy()
})


// ================= 复核 .cux4 R4-1：草稿与预览绑定上下文
await test('R4-1 switching property invalidates draft (parent prop close/reopen)', async function () {
  const vm = mountDialog()
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  assert.strictEqual(vm.draft.length, 1, '原条目下已有草稿')
  // 父组件通过 prop 关闭
  vm.$props.visible = false
  await vm.$nextTick()
  // 切到第二个条目并重新打开
  vm.$props.propertyId = 'CMP-REQ-0002'
  vm.$props.visible = true
  await vm.$nextTick()
  assert.strictEqual(vm.draft.length, 0, '换条目后旧草稿必须失效（不得映射到新条目）')
  assert.deepStrictEqual(vm.buildPayload().sectionIds, [])
  vm.$destroy()
})

await test('R4-1 result version change invalidates draft', async function () {
  const vm = mountDialog()
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  const beforeSig = vm.draftContextSignature
  // 换结果版本（同一 jobId 不同 manifest）
  vm.$props.resultIdentity = { jobId: 'J2', attemptNo: 1, manifestSha256: 'b'.repeat(64) }
  await vm.$nextTick()
  assert.notStrictEqual(vm.contextSignature, beforeSig, '签名必须变化')
  assert.strictEqual(vm.draft.length, 0, '结果版本变化后旧草稿必须失效')
  vm.$destroy()
})

await test('R4-1 late preview response after close is discarded', async function () {
  let resolvePreview
  const pending = new Promise(function (r) { resolvePreview = r })
  let assetCalls = 0
  const vm = mountDialog({
    previewHandler: function () { return pending },
    getPreviewAsset: function () { assetCalls += 1; return Promise.resolve({ ok: true, data: makeBlob() }) }
  })
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  vm.doPreview()               // 预览在途
  await vm.$nextTick()
  vm.$props.visible = false    // 父组件关闭
  await vm.$nextTick()
  resolvePreview({
    ok: true,
    data: {
      value: { items: [{ type: 'image', assetId: 'IM1' }] },
      resultIdentity: { jobId: 'J1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
    }
  })
  await new Promise(function (r) { setTimeout(r, 30) })
  assert.strictEqual(vm.previewItems.length, 0, '关闭后的迟到预览不得写入')
  assert.strictEqual(assetCalls, 0, '不得为过期预览发起图片读取')
  vm.$destroy()
})

// ================= 复核 .cux4 R4-3：右侧计数与共享块
await test('R4-3 right pane block count is non-zero for a normal section', async function () {
  const vm = mountDialog()
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  const row = vm.draftRows[0]
  assert.ok(row.blockCount > 0, '普通章节右侧块数不得为 0（原实现键名不一致恒为 0）')
  assert.strictEqual(row.blockCount, 2, 'S1 直属 B1、B2')
  vm.$destroy()
})

await test('R4-3 descendant expansion does NOT warn about shared content', async function () {
  const vm = mountDialog()
  vm.includeDescendants = true
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  assert.deepStrictEqual(vm.merged.blockIds, ['B1', 'B2', 'B3'], '父子展开应包含子章块')
  assert.deepStrictEqual(vm.draftWarnings, [], '父子展开不是"共享内容"，不得误报')
  assert.ok(vm.draftRows[0].blockCount >= 3, '右侧计入展开后的块')
  vm.$destroy()
})

await test('R4-3 genuine overlap between two sections still warns', async function () {
  // 构造两个共享块的不同章节
  const shared = [
    { id: 'X1', raw: { sectionId: 'X1', parentId: null, number: '1', title: 'X1', order: 0, pageStart: 1, directBlockIds: ['B1', 'B2'] }, label: '1 X1', children: [] },
    { id: 'X2', raw: { sectionId: 'X2', parentId: null, number: '2', title: 'X2', order: 1, pageStart: 2, directBlockIds: ['B2', 'B3'] }, label: '2 X2', children: [] }
  ]
  const vm = mountDialog({ sectionTree: shared })
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  vm.onNodeClick(vm.treeData[1])
  vm.addSelected()
  assert.deepStrictEqual(vm.merged.blockIds, ['B1', 'B2', 'B3'], '合并去重')
  assert.ok(vm.draftWarnings.length > 0, '真正共享块必须提示')
  vm.$destroy()
})

await test('R4-3 empty-own parent with descendants counted via expansion', async function () {
  const tree = [
    { id: 'P', raw: { sectionId: 'P', parentId: null, number: '1', title: 'P', order: 0, pageStart: 1, directBlockIds: [] }, label: '1 P', children: [
      { id: 'C', raw: { sectionId: 'C', parentId: 'P', number: '1.1', title: 'C', order: 1, pageStart: 2, directBlockIds: ['BC'] }, label: '1.1 C', children: [] }
    ] }
  ]
  const vm = mountDialog({ sectionTree: tree })
  vm.includeDescendants = true
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  assert.deepStrictEqual(vm.merged.blockIds, ['BC'])
  assert.strictEqual(vm.draftRows[0].blockCount, 1, '空直属父节展开后仍应计入子章块')
  assert.deepStrictEqual(vm.draftWarnings, [])
  vm.$destroy()
})
await test('R5-2 preview creates a real blob URL and releases it on close', async function () {
  createdUrls.length = 0
  revokedUrls.length = 0
  const vm = mountDialog({
    previewHandler: function () {
      return Promise.resolve({
        ok: true,
        data: {
          value: { items: [{ type: 'image', assetId: 'IM1' }] },
          resultIdentity: { jobId: 'J1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
        }
      })
    },
    getPreviewAsset: function () { return Promise.resolve({ ok: true, data: makeBlob() }) }
  })
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  await vm.doPreview()
  // 等待图片 Promise 真正结束
  for (let i = 0; i < 20 && createdUrls.length === 0; i++) {
    await new Promise(function (r) { setTimeout(r, 10) })
  }
  assert.strictEqual(createdUrls.length, 1, '真实 Blob 必须成功建立 object URL')
  assert.ok(vm.previewAssets.IM1, '预览图 URL 必须挂到组件状态')
  // 关闭后必须释放
  vm.$props.visible = false
  await vm.$nextTick()
  assert.strictEqual(revokedUrls.length, 1, '关闭后必须释放 blob URL')
  assert.strictEqual(Object.keys(vm.previewAssets).length, 0)
  vm.$destroy()
})

}
runAll().then(async function () {
// 复核 .cux5 R5-2：等事件循环清空，让未处理拒绝全部落地后再判定
await new Promise(function (r) { setTimeout(r, 60) })
if (unhandled.length > 0) {
  failures += unhandled.length
  unhandled.forEach(function (e) {
    console.error('FAIL unhandled: ' + (e && (e.stack || e.message || e)))
  })
}
console.log('---')
console.log('vueVersion=' + Vue.version)
console.log('unhandled=' + unhandled.length)
console.log('passed=' + passed + ' failures=' + failures)
process.exit(failures === 0 ? 0 : 1)
}).catch(function (e) { console.error("FATAL", e && e.stack); process.exit(1) })
