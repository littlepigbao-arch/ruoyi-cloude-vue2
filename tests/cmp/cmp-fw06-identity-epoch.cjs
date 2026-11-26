// TASK-CMP-FILL-WORKSPACE-07 FW05/FW06：身份与代次回归。
//
// 覆盖（对应任务书 C-4）：
//   1. sameFillIdentity / workspaceKey：身份全等口径（jobId+attemptNo+manifestSha256，
//      cmpJobId 双方都带时必须一致）
//   2. validateWorkspace 拒绝错版本/缺字段（不猜测、不降级）
//   3. 迟到响应不得写入：两次整体加载只认最新代次；切文档后旧保存响应作废
//   4. 结果身份换代 → 未保存草稿作废并显式提示
//   5. object URL 释放：切换章节释放旧图、销毁释放全部
//   6. runner 纪律：unhandledRejection 计入失败（本项目踩过"异步断言未等待"的坑）
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const fw = require(path.resolve(ROOT, 'src/api/cmp/fillWorkspace'))
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/components/FillWorkbench.vue'), 'utf8')
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))

let passed = 0
let failures = 0
const queue = []
function test (name, fn) { queue.push({ name: name, fn: fn }) }
const tick = (ms) => new Promise(function (r) { setTimeout(r, ms || 0) })

const unhandled = []
process.on('unhandledRejection', function (e) { unhandled.push(e) })
process.on('uncaughtException', function (e) { unhandled.push(e) })

// 提供真实 Blob / URL 环境：createObjectURL 只接受真实 Blob（沿用 .cux5 的教训）
const createdUrls = []
const revokedUrls = []
global.Blob = global.Blob || require('buffer').Blob
const realURL = global.URL
global.URL = {
  createObjectURL: function (obj) {
    if (!(obj instanceof global.Blob)) {
      throw new TypeError('URL.createObjectURL requires a Blob instance')
    }
    const u = 'blob:fw-mock-' + (createdUrls.length + 1)
    createdUrls.push(u)
    return u
  },
  revokeObjectURL: function (u) { revokedUrls.push(u) }
}

// ---------------------------------------------------------------- 合成夹具

const ID_A = { cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
const ID_B = { cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 2, manifestSha256: 'b'.repeat(64) }
const SOURCE_TREE = [
  { sectionId: 'S012', number: '8.1', title: '基线', parentId: null, level: 1, children: [] },
  { sectionId: 'S019', number: '8.2', title: '评审', parentId: null, level: 1, children: [] }
]
const BLOCKS = [
  { blockId: 'B007', sectionId: 'S012', type: 'text', order: 30, page: 18, text: '基线1' },
  { blockId: 'B008', sectionId: 'S012', type: 'image', order: 31, page: 18, assetId: 'IM1' },
  { blockId: 'B009', sectionId: 'S019', type: 'text', order: 32, page: 21, text: '评审1' }
]
function sel (sectionIds, identity) {
  return { sectionIds: sectionIds, resolvedSectionIds: sectionIds, includeDescendants: true,
    resultIdentity: identity || ID_A }
}
function workspace (identity) {
  const id = identity || ID_A
  return {
    contractVersion: 'cmp-fill-workspace-v2',
    documentId: 'doc-t1',
    catalogVersion: 'cmp-requirements-v1',
    resultIdentity: id,
    sourceTree: SOURCE_TREE,
    formalTree: [
      { propertyId: 'CMP-G09', targetKind: 'GROUP', fillable: true, sourceCode: 'A.8', labelZh: 'A.8 大类',
        versionNo: 2, valueId: 1201, selection: sel(['S012'], id), itemCount: 2,
        cleared: false, stale: false,
        children: [
          { propertyId: 'CMP-REQ-0051', targetKind: 'ITEM', fillable: false, legacy: true, groupId: 'CMP-G09',
            sourceCode: 'A.8', labelZh: '小类一',
            versionNo: 1, valueId: 1202, selection: sel(['S012'], id), itemCount: 2,
            cleared: false, stale: false, children: [] }
        ] },
      { propertyId: 'CMP-G05', targetKind: 'GROUP', fillable: true, sourceCode: 'A.5', labelZh: 'A.5 大类',
        versionNo: null, valueId: null, selection: null, itemCount: 0,
        cleared: false, stale: false, children: [] }
    ],
    coverage: { totalBlocks: 3, linkedBlocks: 2, unlinkedBlocks: 1, sharedBlocks: 1,
      unassignedBlocks: 0, unassignedBlockIds: [], unlinkedBlockIds: ['B009'],
      owners: {}, verifiable: true, truncated: false },
    targets: {},
    generatedFrom: 'LATEST_SAVED'
  }
}

// ---------------------------------------------------------------- 纯逻辑用例

test('sameFillIdentity：三者全等才同身份；cmpJobId 双方都带时必须一致', function () {
  assert.strictEqual(fw.sameFillIdentity(ID_A, ID_A), true)
  assert.strictEqual(fw.sameFillIdentity(ID_A, { cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 1,
    manifestSha256: 'A'.repeat(64) }), true, 'sha256 大小写不敏感')
  assert.strictEqual(fw.sameFillIdentity(ID_A, ID_B), false, 'attemptNo/sha 不同即不同身份')
  assert.strictEqual(fw.sameFillIdentity(ID_A, { jobId: 'job-t1', attemptNo: 1,
    manifestSha256: 'a'.repeat(64) }), true, 'cmpJobId 缺失不否决（一方未带）')
  assert.strictEqual(fw.sameFillIdentity(ID_A, { cmpJobId: 'cmpj-t2', jobId: 'job-t1', attemptNo: 1,
    manifestSha256: 'a'.repeat(64) }), false, 'cmpJobId 双方都带且不同 → 不同身份')
  assert.strictEqual(fw.sameFillIdentity(ID_A, null), false)
  assert.strictEqual(fw.sameFillIdentity(null, null), false)
})

test('workspaceKey：文档 + 完整结果身份，任一不同键即不同', function () {
  const k1 = fw.workspaceKey('doc-t1', ID_A)
  assert.strictEqual(fw.workspaceKey('doc-t1', ID_A), k1)
  assert.notStrictEqual(fw.workspaceKey('doc-t2', ID_A), k1, '不同文档不同键')
  assert.notStrictEqual(fw.workspaceKey('doc-t1', ID_B), k1, '不同结果身份不同键')
  assert.notStrictEqual(fw.workspaceKey('doc-t1', null), k1, '无身份与有身份不同键')
})

test('validateWorkspace 拒绝错版本/缺字段（不猜测、不降级）', function () {
  assert.strictEqual(fw.validateWorkspace(workspace()).ok, true)
  assert.strictEqual(fw.validateWorkspace(null).ok, false)
  assert.strictEqual(fw.validateWorkspace({ contractVersion: 'other-v9' }).ok, false, '契约版本不符')
  const noTree = workspace(); delete noTree.sourceTree
  assert.strictEqual(fw.validateWorkspace(noTree).ok, false, '缺 sourceTree')
  const noFormal = workspace(); delete noFormal.formalTree
  assert.strictEqual(fw.validateWorkspace(noFormal).ok, false, '缺 formalTree')
  const noCov = workspace(); delete noCov.coverage
  assert.strictEqual(fw.validateWorkspace(noCov).ok, false, '缺 coverage')
  const noId = workspace(); delete noId.resultIdentity
  assert.strictEqual(fw.validateWorkspace(noId).ok, false, '缺 resultIdentity')
})

test('runner 纪律：unhandledRejection / uncaughtException 监听已就位', function () {
  assert.ok(process.listenerCount('unhandledRejection') >= 1)
  assert.ok(process.listenerCount('uncaughtException') >= 1)
})

// ---------------------------------------------------------------- 组件（迟到响应 / 换代 / URL 释放）

function loadOptions () {
  const raw = SFC.slice(SFC.indexOf('<script>') + 8, SFC.lastIndexOf('</script>'))
  const lines = raw.split('\n')
  const folded = []
  let buf = null
  lines.forEach(function (line) {
    if (buf === null && /^import\s*\{/.test(line) && line.indexOf("'") < 0) { buf = line; return }
    if (buf !== null) {
      buf += ' ' + line.trim()
      if (line.indexOf("'") >= 0) { folded.push(buf.replace(/\s+/g, ' ')); buf = null }
      return
    }
    folded.push(line)
  })
  if (buf !== null) folded.push(buf)
  const converted = folded.map(function (line) {
    let m = line.match(/^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?\s*$/)
    if (m) return 'const {' + m[1] + '} = require("' + m[2] + '");'
    m = line.match(/^import\s+\*\s+as\s+(\w+)\s+from\s*['"]([^'"]+)['"]\s*;?\s*$/)
    if (m) return 'const ' + m[1] + ' = require("' + m[2] + '");'
    m = line.match(/^import\s+(\w+)\s+from\s*['"]([^'"]+)['"]\s*;?\s*$/)
    if (m) return 'const ' + m[1] + ' = require("' + m[2] + '");'
    return line
  })
  const code = converted.join('\n').replace('export default {', 'module.exports = {')
  const stub = function (spec) {
    if (spec === '@/api/cmp/request') return apiStub()
    if (spec === '@/api/cmp/fillWorkspace') return require(path.resolve(ROOT, 'src/api/cmp/fillWorkspace'))
    if (spec === '@/api/cmp/assetQueue') return require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))
    if (spec === '@/api/cmp/errors') return require(path.resolve(ROOT, 'src/api/cmp/errors'))
    if (spec === './FwBlockList') return {}
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}

let workspaceImpl = null
let saveImpl = null
function apiStub () {
  return {
    getFillWorkspace: function () { return workspaceImpl.apply(null, arguments) },
    saveFillWorkspace: function () { return saveImpl.apply(null, arguments) },
    getFillTargetContent: function () {
      return Promise.resolve({ ok: true, data: { propertyId: 'CMP-G09', targetKind: 'GROUP',
        directCount: 0, descendantCount: 0, mergedCount: 0, items: [] } })
    },
    getFillOperation: function () { return Promise.resolve({ ok: false, code: 'NOT_FOUND' }) }
  }
}
workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace() }) }
saveImpl = function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'x' }) }
const opts = loadOptions()

function blobQueue () {
  return {
    request: function (kind, params) {
      return {
        promise: Promise.resolve(new global.Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })),
        state: function () { return { state: 'LOADED', detail: '' } },
        consumer: { cancelled: false }
      }
    },
    invalidatePending: function () {},
    subscribe: function () { return function () {} }
  }
}
function makeWorkbench (docId) {
  return new Vue(Object.assign({}, opts, {
    template: '<div></div>',
    propsData: { documentId: docId || 'doc-t1', blocks: BLOCKS, assetQueue: blobQueue(), visible: false }
  }))
}

test('迟到响应不得写入：两次整体加载只认最新代次', async function () {
  const resolvers = []
  workspaceImpl = function () {
    return new Promise(function (resolve) { resolvers.push(resolve) })
  }
  const vm = makeWorkbench()
  const p1 = vm.loadWorkspace()
  const p2 = vm.loadWorkspace()
  assert.strictEqual(resolvers.length, 2)
  // 先到的旧响应（epoch 已过期）必须整体丢弃
  resolvers[0]({ ok: true, data: workspace() })
  await tick()
  assert.strictEqual(vm.workspace, null, '旧代次响应不得写入')
  resolvers[1]({ ok: true, data: workspace(ID_B) })
  await p2
  await p1
  assert.ok(vm.workspace, '最新代次响应落地')
  assert.strictEqual(vm.workspace.resultIdentity.manifestSha256, 'b'.repeat(64))
  assert.strictEqual(vm.loading, false)
  vm.$destroy()
})

test('切文档后旧保存响应作废：不写入新文档上下文', async function () {
  workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace() }) }
  let resolveSave = null
  saveImpl = function () {
    return new Promise(function (resolve) { resolveSave = resolve })
  }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  vm.onSourceClick({ sectionId: 'S019' })
  vm.onTargetClick({ propertyId: 'CMP-G05' })
  vm.addAssociation()
  vm.openSavePreview()
  const p = vm.confirmSave()
  await tick()
  assert.ok(resolveSave, '保存请求已发出')
  // 响应未回 → 用户切文档（epoch 换代 + 上下文清空）
  vm.$props.documentId = 'doc-t2'
  await tick()
  assert.strictEqual(vm.workspace, null, '切文档清空旧整体结果')
  resolveSave({
    ok: true,
    data: {
      operationId: vm.saveOperationId,
      committed: true,
      resultIdentity: ID_A,
      items: [{ propertyId: 'CMP-G05', action: 'SET', status: 'SAVED', versionNo: 1 }],
      summary: { SAVED: 1, UNCHANGED: 0, CONFLICT: 0, FAILED: 0, UNKNOWN: 0 },
      aborted: null
    }
  })
  await p
  assert.strictEqual(vm.saveItems.length, 0, '旧文档的保存回执不得写入')
  assert.strictEqual(vm.saveResultVisible, false)
  vm.$destroy()
})

test('结果身份换代：未保存草稿作废并显式提示', async function () {
  let reads = 0
  workspaceImpl = function () {
    reads++
    return Promise.resolve({ ok: true, data: workspace(reads >= 2 ? ID_B : ID_A) })
  }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  vm.onSourceClick({ sectionId: 'S019' })
  vm.onTargetClick({ propertyId: 'CMP-G05' })
  vm.addAssociation()
  assert.strictEqual(vm.hasUnsavedDrafts, true)
  // 同文档刷新但身份换代（他人重跑了解析）
  await vm.loadWorkspace()
  assert.deepStrictEqual(vm.localAssoc, {}, '换代后旧草稿一律作废')
  assert.ok(vm.identityNotice.indexOf('草稿已作废') >= 0, '必须显式提示')
  assert.strictEqual(vm.hasUnsavedDrafts, false)
  vm.$destroy()
})

test('object URL：切换章节释放旧图，销毁释放全部', async function () {
  createdUrls.length = 0
  revokedUrls.length = 0
  workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace() }) }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  // S012 含图片块 IM1
  vm.onSourceClick({ sectionId: 'S012' })
  for (let i = 0; i < 20 && createdUrls.length === 0; i++) await tick(5)
  assert.strictEqual(createdUrls.length, 1, '图片经共享队列加载后建立 object URL')
  assert.strictEqual(vm.previewAssetUrls.IM1, createdUrls[0])
  // 切到无图章节：旧 URL 立即释放
  vm.onSourceClick({ sectionId: 'S019' })
  await tick()
  assert.strictEqual(revokedUrls.length, 1, '切换章节释放旧 object URL')
  assert.strictEqual(vm.previewAssetUrls.IM1, undefined)
  // 切回再建，销毁时全部释放
  vm.onSourceClick({ sectionId: 'S012' })
  for (let i = 0; i < 20 && createdUrls.length < 2; i++) await tick(5)
  assert.strictEqual(createdUrls.length, 2)
  vm.$destroy()
  await tick()
  assert.strictEqual(revokedUrls.length, 2, '销毁释放全部 object URL')
  assert.deepStrictEqual(revokedUrls.sort(), createdUrls.slice().sort())
})

// ---------------------------------------------------------------- 汇总
;(async function () {
  for (const c of queue) {
    try {
      await c.fn()
      passed++
      console.log('PASS ' + c.name)
    } catch (e) {
      failures++
      console.error('FAIL ' + c.name + ': ' + (e && e.message))
    }
  }
  // 复核 .cux5 R5-2：等事件循环清空，让未处理拒绝全部落地后再判定
  await new Promise(function (r) { setTimeout(r, 60) })
  if (unhandled.length > 0) {
    failures += unhandled.length
    unhandled.forEach(function (e) {
      console.error('FAIL unhandled: ' + (e && (e.stack || e.message || e)))
    })
  }
  if (realURL) global.URL = realURL
  console.log('---')
  console.log('unhandled=' + unhandled.length)
  console.log('passed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  process.exit(failures > 0 ? 1 : 0)
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
