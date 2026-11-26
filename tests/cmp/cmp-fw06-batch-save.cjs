// TASK-CMP-FILL-WORKSPACE-07 FW06：整体保存回归（契约 §5）。
//
// 覆盖（对应任务书 C-3）：
//   纯逻辑：
//   1. operationId 会话：双击/重试复用同一 ID，结算后 complete() 换新
//   2. buildSaveRequest 装配字段（operationId/resultIdentity/targets 全字段）
//   3. 非法输入抛错（operationId/身份/targets 数量/重复/动作/空来源/版本类型）
//   4. validateSaveResponse / summarizeItems / describeSaveItem 五种状态
//   组件（FillWorkbench 真实方法）：
//   5. 真实保存 payload 字段断言（双击拦截 + operationId 复用 + 回读 + 换新）
//   6. 网络错误 → 「结果待核对」，同一 operationId 重发收敛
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

// ---------------------------------------------------------------- 合成夹具

const IDENTITY = { cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
const SOURCE_TREE = [
  { sectionId: 'S010', number: '8', title: '供应商管理', parentId: null, level: 1, children: [
    { sectionId: 'S012', number: '8.1', title: '基线', parentId: 'S010', level: 2, children: [] },
    { sectionId: 'S019', number: '8.2', title: '评审', parentId: 'S010', level: 2, children: [] }
  ] },
  { sectionId: 'S021', number: '', title: '附录 A', parentId: null, level: 1, children: [] }
]
const BLOCKS = [
  { blockId: 'B007', sectionId: 'S012', type: 'text', order: 30, page: 18, text: '基线1' },
  { blockId: 'B008', sectionId: 'S012', type: 'image', order: 31, page: 18, assetId: 'IM1' },
  { blockId: 'B009', sectionId: 'S019', type: 'text', order: 32, page: 21, text: '评审1' },
  { blockId: 'B011', sectionId: 'S021', type: 'text', order: 40, page: 30, text: '术语' }
]
function sel (sectionIds) {
  return { sectionIds: sectionIds, resolvedSectionIds: sectionIds, includeDescendants: true, resultIdentity: IDENTITY }
}
function formalTree (g05Version, g07Version) {
  // V1.1：只有大类 fillable；小类只作归类说明 + 历史回查（fillable=false）
  return [
    { propertyId: 'CMP-G09', targetKind: 'GROUP', fillable: true, sourceCode: 'A.8',
      labelZh: 'A.8 次级供应商构型管理',
      versionNo: 2, valueId: 1201, selection: sel(['S010']), itemCount: 3, cleared: false, stale: false,
      children: [
        { propertyId: 'CMP-REQ-0051', targetKind: 'ITEM', fillable: false, legacy: true, groupId: 'CMP-G09',
          sourceCode: 'A.8', labelZh: '供应商构型基线评审',
          versionNo: 1, valueId: 1202, selection: sel(['S012']), itemCount: 2,
          cleared: false, stale: false, children: [] },
        { propertyId: 'CMP-REQ-0052', targetKind: 'ITEM', fillable: false, legacy: true, groupId: 'CMP-G09',
          sourceCode: 'A.8', labelZh: '供应商年度审核',
          versionNo: null, valueId: null, selection: null, itemCount: 0,
          cleared: false, stale: false, children: [] }
      ] },
    { propertyId: 'CMP-G05', targetKind: 'GROUP', fillable: true, sourceCode: 'A.5',
      labelZh: 'A.5 构型控制',
      versionNo: g05Version, valueId: g05Version ? 900 : null,
      selection: g05Version ? sel(['S019']) : null, itemCount: g05Version ? 1 : 0,
      cleared: false, stale: false, children: [] },
    { propertyId: 'CMP-G07', targetKind: 'GROUP', fillable: true, sourceCode: 'A.6',
      labelZh: 'A.6 构型标识',
      versionNo: g07Version, valueId: g07Version ? 1300 : null,
      selection: g07Version ? sel(['S012']) : null, itemCount: g07Version ? 2 : 0,
      cleared: false, stale: false, children: [] }
  ]
}
function workspace (g05Version, g07Version) {
  return {
    contractVersion: 'cmp-fill-workspace-v2',
    documentId: 'doc-t1',
    catalogVersion: 'cmp-requirements-v1',
    resultIdentity: IDENTITY,
    sourceTree: SOURCE_TREE,
    formalTree: formalTree(g05Version, g07Version),
    coverage: { totalBlocks: 4, linkedBlocks: 3, unlinkedBlocks: 1, sharedBlocks: 0,
      unassignedBlocks: 0, unassignedBlockIds: [], unlinkedBlockIds: ['B011'],
      owners: {}, verifiable: true, truncated: false },
    targets: {},
    generatedFrom: 'LATEST_SAVED'
  }
}

// ---------------------------------------------------------------- 纯逻辑用例

test('operationId 会话：同一笔操作复用同一 ID，结算后换新', function () {
  const rngCalls = []
  const rng = function () { rngCalls.push(1); return 0.42 }
  const s = fw.createOperationIdSession(rng)
  assert.strictEqual(s.peek(), null)
  const k1 = s.getKey()
  assert.ok(fw.OPERATION_ID_RE.test(k1), 'ID 必须满足 ^[A-Za-z0-9_-]{1,64}$')
  assert.strictEqual(s.getKey(), k1, '未结算前重复 getKey 必须复用同一 ID（双击）')
  assert.strictEqual(s.peek(), k1)
  s.complete()
  assert.strictEqual(s.peek(), null, '结算后缓存清空')
  const k2 = s.getKey()
  assert.notStrictEqual(k2, k1, '结算后换新 ID')
  // adopt：合法 ID 才收养，非法忽略
  s.adopt('fw-resend-ok_1')
  assert.strictEqual(s.getKey(), 'fw-resend-ok_1')
  s.adopt('!!bad id!!')
  assert.strictEqual(s.getKey(), 'fw-resend-ok_1', '非法 ID 不得覆盖会话')
})

test('buildSaveRequest 装配字段：operationId/resultIdentity/targets 全字段', function () {
  const body = fw.buildSaveRequest({
    operationId: 'fw-op-1',
    resultIdentity: IDENTITY,
    targets: [
      { propertyId: 'CMP-G01', action: 'SET', sectionIds: ['S002'], includeDescendants: true,
        expectedVersion: null, sharedReferences: false },
      { propertyId: 'CMP-G05', action: 'CLEAR', expectedVersion: 3, reason: '改由小类覆盖' }
    ]
  })
  assert.strictEqual(body.operationId, 'fw-op-1')
  assert.deepStrictEqual(body.resultIdentity, {
    cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 1, manifestSha256: 'a'.repeat(64)
  })
  assert.strictEqual(body.targets.length, 2)
  const set = body.targets[0]
  assert.strictEqual(set.propertyId, 'CMP-G01')
  assert.strictEqual(set.action, 'SET')
  assert.deepStrictEqual(set.sectionIds, ['S002'])
  assert.strictEqual(set.includeDescendants, true)
  assert.strictEqual(set.expectedVersion, null)
  assert.strictEqual(set.sharedReferences, false)
  const clr = body.targets[1]
  assert.strictEqual(clr.action, 'CLEAR')
  assert.strictEqual(clr.expectedVersion, 3)
  assert.strictEqual(clr.reason, '改由小类覆盖')
  assert.strictEqual(clr.sectionIds, undefined, 'CLEAR 不带 sectionIds')
  // sectionIds 去重 + 非法值过滤
  const dup = fw.buildSaveRequest({
    operationId: 'fw-op-2', resultIdentity: IDENTITY,
    targets: [{ propertyId: 'CMP-G07', action: 'SET', sectionIds: ['S3', 'S3', '', 7], includeDescendants: false }]
  })
  assert.deepStrictEqual(dup.targets[0].sectionIds, ['S3'])
})

test('buildSaveRequest 非法输入一律抛错（宁可前端拦住）', function () {
  const good = { operationId: 'fw-op-3', resultIdentity: IDENTITY,
    targets: [{ propertyId: 'CMP-G01', action: 'SET', sectionIds: ['S1'] }] }
  const throws = function (mutate, hint) {
    const input = JSON.parse(JSON.stringify(good))
    mutate(input)
    assert.throws(function () { fw.buildSaveRequest(input) }, null, hint)
  }
  throws(function (i) { i.operationId = '' }, 'operationId 必填')
  throws(function (i) { i.operationId = 'has space!' }, 'operationId 字符集')
  throws(function (i) { delete i.resultIdentity }, '身份必填')
  throws(function (i) { delete i.resultIdentity.jobId }, '身份 jobId 必填')
  throws(function (i) { i.resultIdentity.attemptNo = 'x' }, 'attemptNo 必须是数字')
  throws(function (i) { delete i.resultIdentity.manifestSha256 }, 'manifestSha256 必填')
  throws(function (i) { i.targets = [] }, 'targets 1-200 项')
  throws(function (i) {
    i.targets = []
    for (let k = 0; k < 201; k++) i.targets.push({ propertyId: 'P' + k, action: 'SET', sectionIds: ['S1'] })
  }, '超过 200 项')
  throws(function (i) { i.targets.push({ propertyId: 'CMP-G01', action: 'SET', sectionIds: ['S2'] }) },
    '同一 propertyId 重复 → 拒绝（不猜哪个为准）')
  throws(function (i) { i.targets[0].action = 'DELETE' }, 'action 只允许 SET/CLEAR')
  throws(function (i) { i.targets[0].sectionIds = [] }, 'SET 必须带非空 sectionIds')
  throws(function (i) { i.targets[0].expectedVersion = '3' }, 'expectedVersion 必须数字或 null')
})

test('validateSaveResponse：逐项恰一个合法 status，否则拒绝', function () {
  const ok = fw.validateSaveResponse({
    operationId: 'fw-op-4',
    items: [
      { propertyId: 'P1', status: 'SAVED' },
      { propertyId: 'P2', status: 'UNCHANGED' },
      { propertyId: 'P3', status: 'CONFLICT' },
      { propertyId: 'P4', status: 'FAILED' },
      { propertyId: 'P5', status: 'UNKNOWN' }
    ]
  })
  assert.strictEqual(ok.ok, true, '五种状态全部合法')
  assert.strictEqual(fw.validateSaveResponse(null).ok, false)
  assert.strictEqual(fw.validateSaveResponse({ items: [] }).ok, false, '缺 operationId')
  assert.strictEqual(fw.validateSaveResponse({ operationId: 'x' }).ok, false, '缺 items')
  const bad = fw.validateSaveResponse({ operationId: 'x', items: [{ propertyId: 'P1', status: 'MAYBE' }] })
  assert.strictEqual(bad.ok, false, '非法 status 拒绝')
})

test('summarizeItems 与服务端 summary 对账', function () {
  const items = [
    { propertyId: 'P1', status: 'SAVED' },
    { propertyId: 'P2', status: 'SAVED' },
    { propertyId: 'P3', status: 'UNCHANGED' },
    { propertyId: 'P4', status: 'CONFLICT' },
    { propertyId: 'P5', status: 'FAILED' }
  ]
  assert.deepStrictEqual(fw.summarizeItems(items),
    { SAVED: 2, UNCHANGED: 1, CONFLICT: 1, FAILED: 1, UNKNOWN: 0 })
  assert.deepStrictEqual(fw.summarizeItems(null),
    { SAVED: 0, UNCHANGED: 0, CONFLICT: 0, FAILED: 0, UNKNOWN: 0 })
})

test('describeSaveItem 五种状态文案：CONFLICT 必给期望/当前版本', function () {
  const meta = fw.itemStatusMeta
  assert.strictEqual(meta('SAVED').label, '已保存')
  assert.strictEqual(meta('UNCHANGED').label, '内容相同，未生成新版本')
  assert.strictEqual(meta('CONFLICT').label, '版本冲突')
  assert.strictEqual(meta('FAILED').label, '保存失败')
  assert.strictEqual(meta('UNKNOWN').label, '结果待核对')
  assert.strictEqual(meta('???').label, '结果待核对', '未知状态回退待核对')
  const c = fw.describeSaveItem({ propertyId: 'P1', status: 'CONFLICT', expectedVersion: 1, currentVersion: 2 })
  assert.ok(c.indexOf('期望版本 1') >= 0, 'CONFLICT 文案含期望版本：' + c)
  assert.ok(c.indexOf('当前版本 2') >= 0, 'CONFLICT 文案含当前版本：' + c)
  assert.ok(fw.describeSaveItem({ propertyId: 'P2', status: 'FAILED', errorCode: 'EMPTY_SOURCE', message: '空来源' }).indexOf('[EMPTY_SOURCE]') === 0)
  assert.ok(fw.describeSaveItem({ propertyId: 'P3', status: 'SAVED', versionNo: 4 }).indexOf('versionNo=4') >= 0)
  assert.ok(fw.describeSaveItem({ propertyId: 'P4', status: 'UNCHANGED', versionNo: 3 }).indexOf('versionNo=3') >= 0)
  assert.ok(fw.describeSaveItem({ propertyId: 'P5', status: 'UNKNOWN' }).indexOf('待核对') >= 0)
})

// ---------------------------------------------------------------- 组件（真实方法 + 真实 payload）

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

// 每次加载都拿到**当前** API 替身（用例可替换实现）
const calls = { workspace: 0, save: 0, targetContent: 0, operation: 0 }
const captured = { saves: [] }
let workspaceImpl = null
let saveImpl = null
let targetContentImpl = null
function apiStub () {
  return {
    getFillWorkspace: function () { calls.workspace++; return workspaceImpl.apply(null, arguments) },
    saveFillWorkspace: function (docId, payload) {
      calls.save++
      captured.saves.push({ documentId: docId, payload: payload })
      return saveImpl(docId, payload)
    },
    getFillTargetContent: function () { calls.targetContent++; return targetContentImpl.apply(null, arguments) },
    getFillOperation: function () { calls.operation++; return Promise.resolve({ ok: false, code: 'NOT_FOUND' }) }
  }
}
function resetApi () {
  calls.workspace = 0; calls.save = 0; calls.targetContent = 0; calls.operation = 0
  captured.saves.length = 0
  workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace(null, 1) }) }
  saveImpl = function () { return Promise.resolve({ ok: true, data: { operationId: 'x', items: [] } }) }
  targetContentImpl = function () {
    return Promise.resolve({ ok: true, data: { propertyId: 'CMP-G09', targetKind: 'GROUP',
      directCount: 1, descendantCount: 1, mergedCount: 2, items: [] } })
  }
}
resetApi()
const opts = loadOptions()

function fakeQueue () {
  return {
    request: function () {
      return { promise: Promise.resolve(null), state: function () { return { state: 'LOADED', detail: '' } },
        consumer: { cancelled: false } }
    },
    invalidatePending: function () {},
    subscribe: function () { return function () {} }
  }
}
function makeWorkbench () {
  return new Vue(Object.assign({}, opts, {
    template: '<div></div>',
    propsData: { documentId: 'doc-t1', blocks: BLOCKS, assetQueue: fakeQueue(), visible: false }
  }))
}

test('真实保存 payload：字段齐全（operationId/resultIdentity/targets 全字段）+ 回读 + 结算换新', async function () {
  resetApi()
  // 第一读：REQ-0051 已保存(v1)；保存后回读：REQ-0052 已保存(v1)
  let reads = 0
  workspaceImpl = function () {
    reads++
    return Promise.resolve({ ok: true, data: workspace(reads >= 2 ? 1 : null, 1) })
  }
  saveImpl = function (docId, payload) {
    return Promise.resolve({
      ok: true,
      data: {
        operationId: payload.operationId,
        committed: true,
        resultIdentity: IDENTITY,
        items: [{ propertyId: 'CMP-G05', action: 'SET', status: 'SAVED', versionNo: 1, valueId: 900 }],
        summary: { SAVED: 1, UNCHANGED: 0, CONFLICT: 0, FAILED: 0, UNKNOWN: 0 },
        aborted: null
      }
    })
  }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  assert.ok(vm.workspace, '整体结果已加载')

  // 建立草稿：S019 → CMP-G05（未保存过 → expectedVersion=null）
  vm.onSourceClick({ sectionId: 'S019' })
  vm.onTargetClick({ propertyId: 'CMP-G05' })
  vm.addAssociation()
  assert.strictEqual(vm.hasUnsavedDrafts, true)

  vm.openSavePreview()
  assert.strictEqual(vm.savePreviewVisible, true)
  assert.strictEqual(vm.savePreviewTargets.length, 1)
  await vm.confirmSave()

  // ---- 真实请求 payload 字段断言 ----
  assert.strictEqual(calls.save, 1)
  const sent = captured.saves[0]
  assert.strictEqual(sent.documentId, 'doc-t1')
  assert.strictEqual(typeof sent.payload.operationId, 'string')
  assert.ok(/^fw-[A-Za-z0-9_-]{1,64}$/.test(sent.payload.operationId), 'operationId 形状合法')
  assert.deepStrictEqual(sent.payload.resultIdentity, {
    cmpJobId: 'cmpj-t1', jobId: 'job-t1', attemptNo: 1, manifestSha256: 'a'.repeat(64)
  })
  const t = sent.payload.targets[0]
  assert.strictEqual(t.propertyId, 'CMP-G05')
  assert.strictEqual(t.action, 'SET')
  assert.deepStrictEqual(t.sectionIds, ['S019'])
  assert.strictEqual(t.includeDescendants, true)
  assert.strictEqual(t.expectedVersion, null, '未保存过的目标 expectedVersion=null')
  // 草稿 S019 与 CMP-G09 已保存关联（S010 含子章节）相交 → 必须显式声明共享（契约 §3.2）
  assert.strictEqual(t.sharedReferences, true)

  // ---- 回执逐项展示：SAVED 真展示，不得把"已发出"显示成"已保存" ----
  assert.strictEqual(vm.saveResultVisible, true)
  assert.strictEqual(vm.saveItems.length, 1)
  assert.strictEqual(vm.itemStatusMetaOf(vm.saveItems[0].status).label, '已保存')
  assert.ok(vm.describeItem(vm.saveItems[0]).indexOf('versionNo=1') >= 0)

  // ---- AC17：保存成功后回读，回读 versionNo 成为下次 expectedVersion ----
  assert.strictEqual(reads, 2, '保存成功后必须回读 fill-workspace')
  assert.deepStrictEqual(vm.savedAssoc['CMP-G05'].versionNo, 1)
  assert.strictEqual(vm.hasUnsavedDrafts, false, '已结算草稿随回读消失')

  // ---- 结算后换新 operationId ----
  const firstId = sent.payload.operationId
  assert.strictEqual(vm.operationSession.peek(), null, 'complete() 后缓存清空')
  vm.onSourceClick({ sectionId: 'S021' })
  vm.addAssociation()   // 0052: [S019] → [S019, S021]
  vm.openSavePreview()
  await vm.confirmSave()
  assert.strictEqual(calls.save, 2)
  assert.notStrictEqual(captured.saves[1].payload.operationId, firstId, '下一笔操作换新 ID')
  vm.$destroy()
})

test('双击拦截 + operationId 复用（响应丢失重发收敛）', async function () {
  resetApi()
  workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace(null, 1) }) }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  vm.onSourceClick({ sectionId: 'S019' })
  vm.onTargetClick({ propertyId: 'CMP-G05' })
  vm.addAssociation()
  vm.openSavePreview()

  // 第一次保存：网络错误 → 「结果待核对」，ID 保留
  saveImpl = function () {
    return Promise.resolve({ ok: false, kind: 'NETWORK', message: '请求超时', diagnosis: 'REQUEST_TIMEOUT' })
  }
  const p1 = vm.confirmSave()
  const p2 = vm.confirmSave()   // 双击：在途期间第二击不得再发请求
  assert.strictEqual(calls.save, 1, '双击只发一笔')
  await p1
  await p2
  assert.strictEqual(vm.saveUnknown, true, '网络错误必须显示「结果待核对」')
  assert.strictEqual(vm.saveResultVisible, true)
  assert.strictEqual(vm.saveItems.length, 0, '没有确定回执不得展示逐项结果')
  assert.ok(vm.saveError.indexOf('请求超时') >= 0)

  // 响应丢失重发：同一 operationId
  const firstId = captured.saves[0].payload.operationId
  saveImpl = function (docId, payload) {
    return Promise.resolve({
      ok: true,
      data: {
        operationId: payload.operationId,
        committed: true,
        resultIdentity: IDENTITY,
        items: [{ propertyId: 'CMP-G05', action: 'SET', status: 'SAVED', versionNo: 1, valueId: 900 }],
        summary: { SAVED: 1, UNCHANGED: 0, CONFLICT: 0, FAILED: 0, UNKNOWN: 0 },
        aborted: null
      }
    })
  }
  await vm.confirmSave()
  assert.strictEqual(calls.save, 2)
  assert.strictEqual(captured.saves[1].payload.operationId, firstId, '重发必须复用同一 operationId')
  assert.strictEqual(vm.saveUnknown, false, '拿到确定回执后不再是待核对')
  assert.strictEqual(vm.operationSession.peek(), null, '结算后换新')
  vm.$destroy()
})

test('CLEAR 草稿：确认保存 payload 为 CLEAR 且带期望版本与原因', async function () {
  resetApi()
  workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace(null, 1) }) }
  saveImpl = function (docId, payload) {
    return Promise.resolve({
      ok: true,
      data: {
        operationId: payload.operationId,
        committed: true,
        resultIdentity: IDENTITY,
        items: [{ propertyId: 'CMP-G07', action: 'CLEAR', status: 'SAVED', versionNo: 2, valueId: 901, cleared: true }],
        summary: { SAVED: 1, UNCHANGED: 0, CONFLICT: 0, FAILED: 0, UNKNOWN: 0 },
        aborted: null
      }
    })
  }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  vm.onTargetClick({ propertyId: 'CMP-G07' })
  vm.clearReason = '原文不属于该条目'
  vm.markClearSelected()
  assert.strictEqual(vm.hasUnsavedDrafts, true)
  vm.openSavePreview()
  await vm.confirmSave()
  const t = captured.saves[0].payload.targets[0]
  assert.strictEqual(t.propertyId, 'CMP-G07')
  assert.strictEqual(t.action, 'CLEAR')
  assert.strictEqual(t.expectedVersion, 1, 'CLEAR 基于读取时的 versionNo')
  assert.strictEqual(t.reason, '原文不属于该条目')
  assert.strictEqual(t.sectionIds, undefined)
  // 回执：已清除
  assert.ok(vm.describeItem(vm.saveItems[0]).indexOf('已清除') >= 0)
  vm.$destroy()
})

test('回执含 CONFLICT 时：未决草稿保留待调整，其余照常结算', async function () {
  resetApi()
  // 0051 已保存(v1)；0052 草稿同时提交：0051 改选 CONFLICT，0052 SET SAVED
  workspaceImpl = function () { return Promise.resolve({ ok: true, data: workspace(null, 1) }) }
  saveImpl = function (docId, payload) {
    return Promise.resolve({
      ok: true,
      data: {
        operationId: payload.operationId,
        committed: true,
        resultIdentity: IDENTITY,
        items: [
          { propertyId: 'CMP-G05', action: 'SET', status: 'SAVED', versionNo: 1, valueId: 900 },
          { propertyId: 'CMP-G07', action: 'SET', status: 'CONFLICT',
            errorCode: 'FILL_VERSION_CONFLICT', expectedVersion: 1, currentVersion: 2 }
        ],
        summary: { SAVED: 1, UNCHANGED: 0, CONFLICT: 1, FAILED: 0, UNKNOWN: 0 },
        aborted: null
      }
    })
  }
  const vm = makeWorkbench()
  await vm.loadWorkspace()
  // 草稿 1：0052 ← S019
  vm.onSourceClick({ sectionId: 'S019' })
  vm.onTargetClick({ propertyId: 'CMP-G05' })
  vm.addAssociation()
  // 草稿 2：0051 改选 S019（与保存的 S012 不同）
  vm.onSourceClick({ sectionId: 'S019' })
  vm.onTargetClick({ propertyId: 'CMP-G07' })
  vm.addAssociation()
  assert.strictEqual(vm.pendingSaveTargets.length, 2)
  vm.openSavePreview()
  await vm.confirmSave()
  // 0052 已结算消失；0051 CONFLICT 保留
  assert.strictEqual(vm.localAssoc['CMP-G05'], undefined, '已结算草稿清除')
  assert.ok(vm.localAssoc['CMP-G07'], 'CONFLICT 草稿保留')
  assert.ok(vm.describeItem(vm.saveItems[1]).indexOf('当前版本 2') >= 0)
  vm.$destroy()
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
  await new Promise(function (r) { setTimeout(r, 60) })
  if (unhandled.length > 0) {
    failures += unhandled.length
    unhandled.forEach(function (e) {
      console.error('FAIL unhandled: ' + (e && (e.stack || e.message || e)))
    })
  }
  console.log('---')
  console.log('unhandled=' + unhandled.length)
  console.log('passed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  process.exit(failures > 0 ? 1 : 0)
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
