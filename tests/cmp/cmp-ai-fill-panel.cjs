// TASK-CMP-FILL-WORKSPACE-07 V1.1：旧逐条入口（RequirementPanel）只读回归。
//
// V1.1 将填充目标收敛为 9 个 A. 大类：旧入口只保留小类目录、归类说明与历史回查，
// **停止生成填充草稿与写入正式值**。本套件确认：
//   1. AI 填充入口禁用（canStartAiFill=false；调用 startAiFill 不发请求）
//   2. 预览/保存入口禁用（canPreview/canOpenTransfer=false；调用方法不发请求）
//   3. 模板明确说明迁移去向；按钮文案标明不可用
//   4. 小类归类说明（所属大类）可读
//   5. 历史版本回查仍可用（V1.1 明确保留）
// 原 AI-FILL-05 的时序用例（在途/迟到/换代）随入口退役而移除——那套时序现由
// FillWorkbench（工作台侧）承担，见 cmp-fw06-identity-epoch / cmp-fw07-ai-to-workbench-dom。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const SFC = fs.readFileSync(path.resolve(ROOT, 'src/views/cmp/components/RequirementPanel.vue'), 'utf8')

let passed = 0
let failures = 0
const queue = []
function test (name, fn) { queue.push({ name: name, fn: fn }) }
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0))

// ---------------- API 替身（记录是否被调用）
const calls = { aiFill: 0, preview: 0, save: 0, history: 0 }
let historyImpl = function () { return Promise.resolve({ ok: false }) }
const cmpApi = {
  previewAiFill: function () { calls.aiFill++; return Promise.resolve({ ok: false }) },
  getRequirementCatalog: function () { return Promise.resolve({ ok: false }) },
  getRequirementValues: function () { return Promise.resolve({ ok: false }) },
  getContentUsage: function () { return Promise.resolve({ ok: false }) },
  previewPropertyValues: function () { calls.preview++; return Promise.resolve({ ok: false }) },
  savePropertyValues: function () { calls.save++; return Promise.resolve({ ok: false }) },
  listPropertyValues: function () { calls.history++; return historyImpl() },
  getPropertyValue: function () { return Promise.resolve({ ok: false }) },
  getPropertyValueAsset: function () { return Promise.resolve({ ok: false }) },
  getResultAsset: function () { return Promise.resolve({ ok: false }) }
}

function loadOptions () {
  const raw = SFC.slice(SFC.indexOf('<script>') + 8, SFC.lastIndexOf('</script>'))
  const lines = raw.split("\n")
  const folded = []
  let buf = null
  lines.forEach(function (line) {
    if (buf === null && /^import\s*\{/.test(line) && line.indexOf("'") < 0) { buf = line; return }
    if (buf !== null) {
      buf += " " + line.trim()
      if (line.indexOf("'") >= 0) { folded.push(buf.replace(/\s+/g, " ")); buf = null }
      return
    }
    folded.push(line)
  })
  if (buf !== null) folded.push(buf)
  const converted = folded.map(function (line) {
    let m = line.match(/^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?\s*$/)
    if (m) return "const {" + m[1] + "} = require('" + m[2] + "');"
    m = line.match(/^import\s+\*\s+as\s+(\w+)\s+from\s*['"]([^'"]+)['"]\s*;?\s*$/)
    if (m) return "const " + m[1] + " = require('" + m[2] + "');"
    m = line.match(/^import\s+(\w+)\s+from\s*['"]([^'"]+)['"]\s*;?\s*$/)
    if (m) return "const " + m[1] + " = require('" + m[2] + "');"
    return line
  })
  const code = converted.join("\n").replace("export default {", "module.exports = {")
  const stub = (spec) => {
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/requirements') return require(path.resolve(ROOT, 'src/api/cmp/requirements'))
    if (spec === '@/api/cmp/payload') return require(path.resolve(ROOT, 'src/api/cmp/payload'))
    if (spec === '@/api/cmp/contentUsage') return require(path.resolve(ROOT, 'src/api/cmp/contentUsage'))
    if (spec === '@/api/cmp/sectionProjection') return require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
    if (spec === '@/api/cmp/errors') return { readFailureLabel: function () { return '失败' } }
    if (spec === '@/api/cmp/aiFill') return require(path.resolve(ROOT, 'src/api/cmp/aiFill'))
    if (spec === '@/api/cmp/assetQueue') return require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))
    if (spec === './flightGuard') return require(path.resolve(ROOT, 'src/views/cmp/components/flightGuard'))
    if (spec === './ValueItemsView' || spec === './ContentTransferDialog') return {}
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}

const opts = loadOptions()

// 合法目录（9 类 54 项）：用于证明"目录有效时旧入口仍然只读"
const GROUP_SPEC = [4, 1, 3, 15, 18, 4, 3, 0, 6]
const CATALOG = (function () {
  const groups = []
  const items = []
  let seq = 0
  GROUP_SPEC.forEach(function (count, gi) {
    const gid = "CMP-G" + String(gi + 1).padStart(2, "0")
    const g = { groupId: gid, sourceCode: "A." + (gi + 1), labelZh: "A." + (gi + 1) + " 分类",
      labelEn: "Group " + (gi + 1), sortOrder: gi + 1, itemCount: count, items: [] }
    for (let i = 0; i < count; i++) {
      seq++
      const pid = "CMP-REQ-" + String(seq).padStart(4, "0")
      const item = { propertyId: pid, groupId: gid, sortOrder: i + 1, labelZh: "条目" + seq,
        labelEn: "Item " + seq, sourceMarked: seq <= 13, sourceRecordNos: [seq] }
      g.items.push(item)
      items.push(item)
    }
    groups.push(g)
  })
  return {
    catalogVersion: "cmp-requirements-v1",
    groupCount: 9,
    itemCount: 54,
    sourceMarkedCount: 13,
    source: { file: "synthetic", format: "test", sha256: "x".repeat(64) },
    groups: groups,
    items: items
  }
})()

const IDENTITY = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' }

function makePanel (overrides) {
  const Vue = require('vue')
  const options = Object.assign({}, opts, { template: '<div></div>' })
  const vm = new Vue(Object.assign({}, options, { propsData: { documentId: "D1" } }))
  vm.sectionTree = [
    { sectionId: "S1", number: "1", title: "章节1", children: [], directBlockIds: ["B1"] },
    { sectionId: "S2", number: "2", title: "章节2", children: [], directBlockIds: ["B2"] }
  ]
  vm.documentId = 'D1'
  vm.structureIdentity = IDENTITY
  vm.catalog = CATALOG
  vm.selectedPropertyId = ''
  vm.selectedSectionIds = []
  if (overrides) Object.keys(overrides).forEach(function (k) { vm[k] = overrides[k] })
  return vm
}

// ---------------------------------------------------------------- 用例

test('V1.1 旧入口标记为只读：目录有效也不开启 AI 填充', function () {
  const vm = makePanel()
  assert.strictEqual(vm.legacyEntryReadOnly, true)
  assert.strictEqual(vm.canStartAiFill, false, 'AI 填充不得可用（已迁移到工作台）')
  assert.strictEqual(vm.canOpenTransfer, false, '章节穿梭（写入前置）不得可用')
  assert.strictEqual(vm.canPreview, false, '预览/保存不得可用')
})

test('调用 startAiFill 不发请求（即使绕过按钮）', async function () {
  calls.aiFill = 0
  const vm = makePanel()
  await vm.startAiFill()
  await tick()
  assert.strictEqual(calls.aiFill, 0, '旧入口不得再向 AI 预览接口发请求')
  assert.strictEqual(vm.aiFillPreview, null, '不得生成小类草稿')
})

test('调用 preview/save 不发请求（即使绕过按钮）', async function () {
  calls.preview = 0
  calls.save = 0
  const vm = makePanel({ selectedPropertyId: 'CMP-REQ-0001', selectedSectionIds: ['S1'] })
  await vm.previewValues()
  await vm.saveValues()
  await tick()
  assert.strictEqual(calls.preview, 0, '旧入口不得再发预览请求')
  assert.strictEqual(calls.save, 0, '旧入口不得再发保存请求')
})

test('openTransferDialog 不再打开写入弹窗', async function () {
  const vm = makePanel({ selectedPropertyId: 'CMP-REQ-0001' })
  await vm.openTransferDialog()
  assert.strictEqual(vm.transferVisible, false, 'V1.1 旧入口不提供写入用章节选择')
})

test('模板明确说明迁移与不可用（不是只改了 computed）', function () {
  const template = SFC.slice(0, SFC.indexOf('<script>'))
  assert.ok(/AI 填充已迁移到「AI 填充（工作台）」/.test(template), '必须有迁移说明')
  assert.ok(/AI 填充（已迁移，不可用）/.test(template), '按钮必须标明不可用')
  assert.ok(/旧逐条入口已停止写入/.test(template), '编辑器必须说明停止写入')
  assert.ok(/归类说明/.test(template), '小类定位为归类说明')
  assert.ok(/历史版本/.test(template), '历史回查必须保留')
})

function minimalOverview () {
  return {
    resultIdentity: IDENTITY,
    groups: [{
      groupId: 'CMP-G01', sourceCode: 'A.1', labelZh: 'A.1 分类', labelEn: 'A.1',
      itemCount: 2, items: [
        { propertyId: 'CMP-REQ-0001', groupId: 'CMP-G01', labelZh: '条目1', state: 'EMPTY' },
        { propertyId: 'CMP-REQ-0002', groupId: 'CMP-G01', labelZh: '条目2', state: 'EMPTY' }
      ]
    }]
  }
}

test('小类归类说明：显示所属大类名称', function () {
  const vm = makePanel({ selectedPropertyId: 'CMP-REQ-0001' })
  vm.overview = minimalOverview()
  assert.ok(vm.selectedItem, '选中条目必须解析成功')
  assert.strictEqual(vm.selectedItemGroupLabel, 'A.1 分类')
})

test('历史版本回查仍可用（V1.1 明确保留）', async function () {
  calls.history = 0
  historyImpl = function () {
    return Promise.resolve({
      ok: true,
      data: [
        { valueId: 1, versionNo: 2, createdAt: '2026-01-01T00:00:00Z', itemCount: 2, value: { items: [] } },
        { valueId: 2, versionNo: 1, createdAt: '2025-12-01T00:00:00Z', itemCount: 1, value: { items: [] } }
      ]
    })
  }
  const vm = makePanel({ selectedPropertyId: 'CMP-REQ-0001' })
  vm.overview = minimalOverview()
  await vm.loadHistory()
  await tick()
  assert.strictEqual(calls.history, 1, '历史回查必须真的发请求')
  assert.strictEqual(vm.history.length, 2, '历史版本按原条目可见')
  assert.strictEqual(vm.history[0].versionNo, 2)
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
  await new Promise(function (r) { setTimeout(r, 30) })
  console.log('---')
  console.log('passed=' + passed + ' failures=' + failures)
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures)
  process.exit(failures > 0 ? 1 : 0)
})().catch(function (e) {
  console.error('SUITE ERROR: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
