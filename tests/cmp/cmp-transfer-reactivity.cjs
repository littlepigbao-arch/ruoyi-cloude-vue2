// 复盘 .cux2 P1-2：穿梭框必须用**真实 Vue 2 计算属性缓存**验证。
//
// 普通 Node 测试每次直接调用计算函数，会掩盖"非响应式字段 + 缓存"缺陷：
// 首次求值 false 被缓存，之后即便字段变了也不会重算。
// 本文件用仓库内真实 vue 运行时创建实例（不挂 DOM），走真实 DefineReactive + 缓存。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/components/ContentTransferDialog.vue'), 'utf8')
const contentUsage = require(path.resolve(ROOT, 'src/api/cmp/contentUsage'))

let passed = 0
let failures = 0
function test (name, fn) {
  try { fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

function loadOptions () {
  const src = SFC.slice(SFC.indexOf('<script>') + 8, SFC.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stub = (spec) => {
    if (spec === '@/api/cmp/contentUsage') return contentUsage
    if (spec === '@/api/cmp/sectionProjection') return require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
    if (spec === './ValueItemsView') return { name: 'ValueItemsView', render: function (h) { return h('div') } }
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

const TREE = [{
  id: 'S1',
  label: '1 概述',
  pageStart: 5,
  order: 0,
  directBlockIds: ['B1', 'B2'],
  children: [{ id: 'S2', label: '1.1 适用', pageStart: 6, order: 1, directBlockIds: ['B3'], children: [] }]
}]

function mountDialog (usage) {
  const Ctor = Vue.extend(opts)
  return new Ctor({
    propsData: {
      visible: true,
      documentId: 'DOC1',
      propertyId: 'CMP-REQ-0010',
      propertyLabel: '产品标识号编号规则',
      sectionTree: TREE,
      contentUsage: usage || { verifiable: true, truncated: false, blocks: [] },
      resultIdentity: { jobId: 'J1', attemptNo: 1, manifestSha256: 'a'.repeat(64) },
      previewHandler: function () { return Promise.resolve({ ok: true, data: { value: { items: [] } } }) },
      saveHandler: function () { return Promise.resolve({ ok: true, data: { versionNo: 1 } }) },
      unsettled: false
    }
  })
}

test('uses real Vue 2.6.x runtime', function () {
  assert.ok(/^2\./.test(Vue.version), '必须是 Vue 2 运行时，实际 ' + Vue.version)
})

test('加入 disabled before any node is picked', function () {
  const vm = mountDialog()
  assert.strictEqual(vm.canAdd, false)
  assert.strictEqual(vm.pickedNode, null)
  vm.$destroy()
})

test('picking a node RE-ENABLES 加入 under real computed cache', function () {
  const vm = mountDialog()
  // 先求值一次，让 canAdd 进入缓存（这正是旧实现出错的时机）
  assert.strictEqual(vm.canAdd, false, '初始禁用')
  const node = vm.treeData[0]
  vm.onNodeClick(node)
  assert.ok(vm.pickedNode, '选中的节点必须写入响应式 data')
  assert.strictEqual(vm.canAdd, true, '真实 Vue 缓存下点击后必须启用（.cux2 P1-2）')
  vm.$destroy()
})

test('adding moves node to draft and clears selection', function () {
  const vm = mountDialog()
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.canAdd, true)
  vm.addSelected()
  assert.strictEqual(vm.draft.length, 1)
  assert.strictEqual(vm.draft[0].id, 'S1')
  assert.strictEqual(vm.pickedNode, null, '加入后清空选中')
  assert.strictEqual(vm.canAdd, false, '无选中时再次禁用')
  vm.$destroy()
})

test('select another node after add enables again, remove works', function () {
  const vm = mountDialog()
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  // 选子章节
  vm.onNodeClick(vm.treeData[0].children[0])
  assert.strictEqual(vm.canAdd, true, '重新选节点必须再次启用')
  vm.addSelected()
  assert.strictEqual(vm.draft.length, 2)
  // 移回：draft 行变化后仍可再操作
  vm.removeRow(vm.draftRows[0])
  assert.strictEqual(vm.draft.length, 1)
  // 移回后重新选中被移除的那个节点（子节点或根节点均可）
  vm.onNodeClick(vm.treeData[0].children[0])
  assert.strictEqual(vm.canAdd, true, '移回后重选仍可用')
  vm.$destroy()
})

test('node with occupied block cannot be added (whole-section rule)', function () {
  const vm = mountDialog({ verifiable: true, truncated: false, blocks: [{ blockId: 'B1', propertyIds: ['X'], valueIds: [1] }] })
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.canAdd, false, '含已占用块的章节整体不可加入')
  assert.strictEqual(vm.treeData[0].usageState, 'partial')
  vm.onNodeClick(vm.treeData[0])
  vm.addSelected()
  assert.strictEqual(vm.draft.length, 0, '违规点击不得加入')
  assert.ok(/不可加入/.test(vm.errorText))
  vm.$destroy()
})

test('unverifiable usage keeps 加入 disabled', function () {
  const vm = mountDialog({ verifiable: false, truncated: false, blocks: [] })
  vm.onNodeClick(vm.treeData[0])
  assert.strictEqual(vm.canAdd, false, '占用不可核验时不得加入')
  vm.$destroy()
})

test('reactive data carries the picked node (no private field)', function () {
  const src = SFC.slice(SFC.indexOf('data ()'), SFC.indexOf('computed:'))
  assert.ok(/pickedNode:\s*null/.test(src), 'pickedNode 必须声明在 data 中')
  const codeLines = SFC.split(/\r?\n/).filter(function (l) {
    return !/^\s*(\/\/|\*|\/\*)/.test(l)
  }).join('\n')
  assert.ok(!/this\._pickedRaw/.test(codeLines), '不得依赖非响应式私有字段（注释除外）')
})

console.log('---')
console.log('vueVersion=' + Vue.version)
console.log('passed=' + passed + ' failures=' + failures)
process.exit(failures === 0 ? 0 : 1)
