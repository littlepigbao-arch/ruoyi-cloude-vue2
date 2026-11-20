// TASK-CMP-AI-FILL-05 T4：RequirementPanel **真实方法**的 AI 填充时序回归。
//
// 不是测替身：SFC 的 <script> 段被原地变换后 require，直接调用面板真实方法
// startAiFill / applyAiFillDrafts / focusAiFillItem / clearAiFill。
//
// 覆盖（对应任务书 AF07 与 §3.2 第 6 条）：
//   1. 连续点击受限：在途期间第二次 startAiFill 不发起请求
//   2. 迟到响应：AI 返回前结果身份换代 → 旧响应整体丢弃（不写草稿、不报成功）
//   3. 切文档：AI 返回前切换文档 → 旧响应丢弃
//   4. 条目数与目录不一致 → 不可用提示，不套用草稿
//   5. 套用只发生在 AI_FILLED；已有保存/人工草稿/待人工不动
//   6. 清除结果不影响当前章节选择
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

// ---------------- API 替身
const calls = { aiFill: 0, payloads: [] }
let aiFillImpl = null
let overviewImpl = function () { return Promise.resolve({ ok: false }) }
const cmpApi = {
  previewAiFill: function (documentId, payload) {
    calls.aiFill++
    calls.payloads.push({ documentId: documentId, payload: payload })
    return aiFillImpl(documentId, payload)
  },
  getRequirementCatalog: function () { return Promise.resolve({ ok: false }) },
  getRequirementValues: function () { return overviewImpl() },
  getContentUsage: function () { return Promise.resolve({ ok: false }) },
  previewPropertyValues: function () { return Promise.resolve({ ok: false }) },
  savePropertyValues: function () { return Promise.resolve({ ok: false }) },
  listPropertyValues: function () { return Promise.resolve({ ok: false }) },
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

// 合法目录：9 类 54 项（validateCatalog 的硬性要求，否则 catalogInvalidReason 非空会禁用 AI 填充）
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

function previewBody (states) {
  return {
    requestId: "af-1",
    catalogVersion: "cmp-requirements-v1",
    resultIdentity: { jobId: "pj-1", attemptNo: 1, manifestSha256: "sha-1" },
    entries: [
      { propertyId: "CMP-REQ-0001", state: states[0], sectionIds: ["S1"], sectionNumbers: ["1"], sectionPages: [3] },
      { propertyId: "CMP-REQ-0002", state: states[1], sectionIds: [], reasonCode: "NO_TITLE_MATCH" },
      { propertyId: "CMP-REQ-0003", state: states[2], sectionIds: ["S2"], sectionNumbers: ["2"], sectionPages: [4] }
    ].concat(FILL_REST())
  }
}

/** 其余 51 项补齐为 MANUAL_REQUIRED（契约要求 entries 覆盖全部正式条目）。 */
function FILL_REST () {
  const out = []
  for (let i = 4; i <= 54; i++) {
    out.push({ propertyId: "CMP-REQ-" + String(i).padStart(4, "0"), state: "MANUAL_REQUIRED",
      sectionIds: [], reasonCode: "NO_AI_DECISION" })
  }
  return out
}



/** r19：走真实入口设置编辑器选择（与用户改选同口径：watcher 会盖身份戳）。 */
async function setSections (vm, pid, ids) {
  // 与用户操作同序：先选中条目（会清空章节），再勾选章节
  vm.selectedPropertyId = pid
  await tick()
  vm.selectedSectionIds = ids.slice()
  return tick()
}

/** 最小正式概览（仅含用例用到的 3 个条目，供 groupsView / selectItem 命中）。 */
function minimalOverview () {
  return {
    resultIdentity: { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' },
    groups: [{
      groupId: 'CMP-G01',
      sourceCode: 'A.1',
      labelZh: 'A.1 概览',
      labelEn: 'A.1',
      itemCount: 3,
      items: [
        { propertyId: 'CMP-REQ-0001', labelZh: '条目1', state: 'EMPTY' },
        { propertyId: 'CMP-REQ-0002', labelZh: '条目2', state: 'EMPTY' },
        { propertyId: 'CMP-REQ-0003', labelZh: '条目3', state: 'EMPTY' }
      ]
    }]
  }
}

/** 用真实 Vue 构造成分（含 computed/methods/data），不渲染模板。 */
function makePanel (overrides) {
  const Vue = require('vue')
  const options = Object.assign({}, opts, {
    template: '<div></div>'
  })
  // 提供 required prop（不渲染模板，仅满足 Vue 校验）
  const vm = new Vue(Object.assign({}, options, { propsData: { documentId: "D1" } }))
  // r17：默认章节树（当前解析结果的 sectionId 集合）
  vm.sectionTree = [
    { sectionId: "S1", number: "1", title: "章节1", children: [], directBlockIds: ["B1"] },
    { sectionId: "S2", number: "2", title: "章节2", children: [], directBlockIds: ["B2"] },
    { sectionId: "S9", number: "9", title: "章节9", children: [], directBlockIds: ["B9"] }
  ]
  vm.sectionTreeWithBlocksOverride = null
  vm.documentId = 'D1'
  vm.structureIdentity = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' }
  vm.catalog = CATALOG
  vm.selectedPropertyId = ''
  vm.selectedSectionIds = []
  if (overrides) {
    Object.keys(overrides).forEach(function (k) { vm[k] = overrides[k] })
  }
  return vm
}

// ---------------------------------------------------------------- 用例

test('连续点击受限：在途期间第二次调用不再发起请求', async function () {
  calls.aiFill = 0
  let release
  aiFillImpl = function () {
    return new Promise(function (resolve) { release = function () { resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) }) } })
  }
  const vm = makePanel()
  const first = vm.startAiFill()
  await tick()
  assert.strictEqual(calls.aiFill, 1, '第一次应发起')
  assert.strictEqual(vm.aiFillInFlight, true)
  await vm.startAiFill()          // 第二次：被 canStartAiFill 拦住
  assert.strictEqual(calls.aiFill, 1, '在途期间不得重复发起')
  release()
  await first
  assert.strictEqual(vm.aiFillInFlight, false)
})

test('迟到响应：结果身份换代后旧响应整体丢弃', async function () {
  calls.aiFill = 0
  let release
  aiFillImpl = function () {
    return new Promise(function (resolve) { release = function () { resolve({ ok: true, data: previewBody(['AI_FILLED', 'AI_FILLED', 'AI_FILLED']) }) } })
  }
  const vm = makePanel()
  const p = vm.startAiFill()
  await tick()
  // 身份换代（新任务）
  vm.structureIdentity = { jobId: 'pj-2', attemptNo: 1, manifestSha256: 'sha-2' }
  release()
  await p
  assert.strictEqual(vm.aiFillPreview, null, '旧响应不得写入')
  assert.deepStrictEqual(vm.aiFillGroups, [])
  assert.deepStrictEqual(vm.aiFillApplied, {})
  assert.strictEqual(vm.aiFillNotice, '', '不得报成功')
})

test('切换文档：旧响应丢弃且标志复位', async function () {
  calls.aiFill = 0
  let release
  aiFillImpl = function () {
    return new Promise(function (resolve) { release = function () { resolve({ ok: true, data: previewBody(['AI_FILLED', 'AI_FILLED', 'AI_FILLED']) }) } })
  }
  const vm = makePanel()
  const p = vm.startAiFill()
  await tick()
  vm.documentId = 'D2'
  release()
  await p
  assert.strictEqual(vm.aiFillPreview, null)
  assert.deepStrictEqual(vm.aiFillApplied, {})
})

test('条目数与目录不一致 → 不可用提示，不套用草稿', async function () {
  calls.aiFill = 0
  aiFillImpl = function () {
    const body = previewBody(['AI_FILLED', 'AI_FILLED', 'AI_FILLED'])
    body.entries.pop()          // 只给 53 项，目录 54 项 → 不一致
    return Promise.resolve({ ok: true, data: body })
  }
  const vm = makePanel()
  await vm.startAiFill()
  assert.strictEqual(vm.aiFillPreview, null)
  assert.deepStrictEqual(vm.aiFillApplied, {})
  assert.ok(vm.aiFillNotice.indexOf('不可用') >= 0, vm.aiFillNotice)
})

test('套用只发生在 AI_FILLED；已有保存/待人工不套用', async function () {
  calls.aiFill = 0
  aiFillImpl = function () { return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) }) }
  const vm = makePanel()
  await vm.startAiFill()
  assert.deepStrictEqual(Object.keys(vm.aiFillApplied), ['CMP-REQ-0001'])
  assert.deepStrictEqual(vm.aiFillApplied['CMP-REQ-0001'], ['S1'])
  assert.strictEqual(vm.aiFillCounts.AI_FILLED, 1)
  assert.strictEqual(vm.aiFillCounts.MANUAL_REQUIRED, 52)
  assert.strictEqual(vm.aiFillCounts.SAVED, 1)
  assert.strictEqual(vm.aiFillCounts.total, 54)
})

test('仅待人工筛选省略空分组', async function () {
  calls.aiFill = 0
  aiFillImpl = function () { return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) }) }
  const vm = makePanel()
  await vm.startAiFill()
  assert.strictEqual(vm.aiFillGroupsView.length, 9)
  vm.aiFillFilter = 'manual'
  // 仅待人工：A.1 组保留（0002 待人工），空分组省略
  assert.ok(vm.aiFillGroupsView.length >= 1)
  const g1 = vm.aiFillGroupsView[0]
  assert.ok(g1.items.some(i => i.propertyId === 'CMP-REQ-0002'))
  assert.ok(g1.items.every(i => i.state === 'MANUAL_REQUIRED'))
})

test('清除结果不影响当前章节选择', async function () {
  calls.aiFill = 0
  aiFillImpl = function () { return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) }) }
  const vm = makePanel()
  await vm.startAiFill()
  vm.selectedPropertyId = 'CMP-REQ-0001'
  vm.selectedSectionIds = ['S9']
  vm.clearAiFill()
  assert.strictEqual(vm.aiFillPreview, null)
  assert.deepStrictEqual(vm.selectedSectionIds, ['S9'], '用户已编辑的选择不得被清除')
})

test('请求负载携带目录版本/身份/人工草稿，不含树与正文', async function () {
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () { return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) }) }
  const vm = makePanel()
  // r16：草稿作用域须为当前 (文档, 结果身份)——模拟已在该文档上编辑
  vm.resetAiFillDraftScope()
  await setSections(vm, 'CMP-REQ-0003', ['S2'])   // 真实入口（watcher 盖身份戳）
  await tick()
  await vm.startAiFill()
  const sent = calls.payloads[0].payload
  assert.strictEqual(sent.catalogVersion, 'cmp-requirements-v1')
  assert.strictEqual(sent.resultIdentity.jobId, 'pj-1')
  assert.deepStrictEqual(sent.manualDrafts, { 'CMP-REQ-0003': ['S2'] })
  const text = JSON.stringify(sent)
  assert.ok(text.indexOf('sourceTree') < 0 && text.indexOf('formalTree') < 0)
})


// ---------------------------------------------------------------- r15 反例

test('r15-P1-a 人工改选后点回同一行：保留人工选择（不得回到 AI 原值）', async function () {
  calls.aiFill = 0
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  await vm.startAiFill()
  const item = vm.aiFillGroups[0].items[0]
  vm.focusAiFillItem(item)
  assert.deepStrictEqual(vm.selectedSectionIds, ['S1'], '首次点开用 AI 来源')
  // 用户手动改选为 S2
  vm.selectedSectionIds = ['S2']
  vm.setManualEdit('CMP-REQ-0001', ['S2'])
  vm.focusAiFillItem(item)             // 再点同一行
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '人工编辑必须优先恢复')
})

test('r15-P1-b 点击 MANUAL_DRAFT 行不清空已有选择', async function () {
  calls.aiFill = 0
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['MANUAL_REQUIRED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  await vm.startAiFill()
  vm.selectedPropertyId = 'CMP-REQ-0003'
  vm.selectedSectionIds = ['S9']
  vm.setManualEdit('CMP-REQ-0003', ['S9'])
  const it2 = vm.aiFillGroups[0].items[1]
  vm.focusAiFillItem(it2)
  // 切到另一条（0002）不应影响 0003 已记录的人工选择
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])
  vm.focusAiFillItem(it2)
  assert.deepStrictEqual(vm.selectedSectionIds, [], '0002 无人工编辑 → 空选择')
})

test('r15-P1-c A→B→A 后发起新请求：旧响应不得抢占，也不得清掉新请求的在途标记', async function () {
  calls.aiFill = 0
  const pending = []
  aiFillImpl = function () {
    return new Promise(function (resolve) { pending.push(resolve) })
  }
  const vm = makePanel()
  const first = vm.startAiFill()
  await tick()
  assert.strictEqual(pending.length, 1)
  // 切走再切回（同一文档、同一身份 → 键与第一次相同）
  vm.documentId = 'D2'
  await tick()
  vm.documentId = 'D1'
  await tick()
  // r21：换文档会走 bootstrap（清空目录）——模拟重新加载完成后再发起
  vm.catalog = CATALOG
  vm.resetAiFillDraftScope()
  const second = vm.startAiFill()
  await tick()
  assert.strictEqual(pending.length, 2, '两次都应发出（不得被合并）')
  assert.strictEqual(vm.aiFillInFlight, true)
  // 第一笔（旧）响应先回来
  pending[0]({ ok: true, data: previewBody(['AI_FILLED', 'AI_FILLED', 'AI_FILLED']) })
  await first
  assert.strictEqual(vm.aiFillInFlight, true, '旧响应不得清掉新请求的在途标记')
  assert.strictEqual(vm.aiFillPreview, null, '旧响应不得落地')
  pending[1]({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  await second
  assert.strictEqual(vm.aiFillInFlight, false)
  assert.ok(vm.aiFillPreview !== null, '新响应应落地')
  assert.strictEqual(vm.aiFillCounts.MANUAL_REQUIRED, 52)
})

test('r15-P1-d 响应结果身份与发起时不符 → 丢弃', async function () {
  calls.aiFill = 0
  aiFillImpl = function () {
    const body = previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED'])
    body.resultIdentity = { jobId: 'pj-OLD', attemptNo: 9, manifestSha256: 'old' }
    return Promise.resolve({ ok: true, data: body })
  }
  const vm = makePanel()
  await vm.startAiFill()
  assert.strictEqual(vm.aiFillPreview, null)
  assert.ok(vm.aiFillNotice.indexOf('不一致') >= 0, vm.aiFillNotice)
})

test('r15-P1-e 目录版本变更后旧响应丢弃', async function () {
  calls.aiFill = 0
  let release
  aiFillImpl = function () {
    return new Promise(function (resolve) { release = function () { resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) }) } })
  }
  const vm = makePanel()
  const p0 = vm.startAiFill()
  await tick()
  vm.catalog = Object.assign({}, vm.catalog, { catalogVersion: 'cmp-requirements-v2' })
  release()
  await p0
  assert.strictEqual(vm.aiFillPreview, null, '目录版本变更后旧响应不得落地')
})

test('r15-P2-a 重跑只提交人工草稿，未编辑的 AI 草稿不进入 manualDrafts', async function () {
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'AI_FILLED']) })
  }
  const vm = makePanel()
  await vm.startAiFill()
  assert.deepStrictEqual(Object.keys(vm.aiFillApplied).sort(), ['CMP-REQ-0001', 'CMP-REQ-0003'])
  // 人工只改 0001
  vm.setManualEdit('CMP-REQ-0001', ['S2'])   // r17：须为当前解析结果中的章节
  vm.selectedPropertyId = ''
  await vm.startAiFill()
  const sent = calls.payloads[1].payload
  assert.deepStrictEqual(sent.manualDrafts, { 'CMP-REQ-0001': ['S2'] },
    '未编辑的 AI 草稿（0003）不得作为保护项提交')
})

test('r15-P2-b 正式概览回读（loadOverview 真实路径）后 AI 汇总同步', async function () {
  calls.aiFill = 0
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  // 概览接口返回"两条已保存"（模拟保存成功后的权威回读）
  overviewImpl = function () {
    return Promise.resolve({
      ok: true,
      data: {
        resultIdentity: { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' },
        groups: [{
          groupId: 'CMP-G01',
          items: [
            { propertyId: 'CMP-REQ-0001', state: 'SAVED' },
            { propertyId: 'CMP-REQ-0003', state: 'SAVED' }
          ]
        }]
      }
    })
  }
  // 用例隔离：structureIdentity 的 watcher 会触发 loadOverview；
  // 先让首轮回读（返回空概览）结束，再启动 AI 填充。
  const vm = makePanel()
  vm.overview = null
  vm.verificationState = null
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  await vm.loadOverview()
  await vm.startAiFill()
  overviewImpl = function () {
    return Promise.resolve({
      ok: true,
      data: {
        resultIdentity: { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' },
        groups: [{
          groupId: 'CMP-G01',
          items: [
            { propertyId: 'CMP-REQ-0001', state: 'SAVED' },
            { propertyId: 'CMP-REQ-0003', state: 'SAVED' }
          ]
        }]
      }
    })
  }
  assert.strictEqual(vm.aiFillCounts.SAVED, 1)
  assert.strictEqual(vm.aiFillCounts.AI_FILLED, 1)
  await vm.loadOverview()                 // 真实回读路径（内部须触发合并）
  assert.ok(vm.overview, '概览应已回读')
  assert.strictEqual(vm.aiFillCounts.SAVED, 2, '已保存数须与正式概览一致')
  assert.strictEqual(vm.aiFillCounts.AI_FILLED, 0, '已保存条目不得再计为 AI 草稿')
  assert.deepStrictEqual(vm.aiFillApplied, {}, '已保存条目的 AI 草稿须移除')
})


// ---------------------------------------------------------------- r16 反例

test('r16-P1-a 切走再切回：从真实修改入口记录的人工选择被恢复', async function () {
  // 用例隔离：概览桩重置（上一条用例可能留下返回值）
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  const item1 = vm.aiFillGroups[0].items[0]     // 0001：AI 建议 S1
  const item2 = vm.aiFillGroups[0].items[1]     // 0002
  vm.focusAiFillItem(item1)
  assert.deepStrictEqual(vm.selectedSectionIds, ['S1'])
  // 用户在章节树上改选为 S2 —— **只改值**，由 watcher（真实修改入口）记录，
  // 不直接调用内部记录方法，以验证入口本身有效。
  vm.selectedSectionIds = ['S2']
  await tick()          // 等 watcher 刷新
  // 切到 0002，再切回 0001（不调用内部 setManualEdit）
  vm.focusAiFillItem(item2)
  vm.focusAiFillItem(item1)
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '切回后须恢复人工改选 S2')
})

test('r16-P1-b 切换文档后草稿不复用', async function () {
  // 用例隔离：概览桩重置（上一条用例可能留下返回值）
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await setSections(vm, 'CMP-REQ-0003', ['S2'])
  await tick()
  assert.deepStrictEqual(vm.currentManualDrafts(), { 'CMP-REQ-0003': ['S2'] })
  // 切到另一个文档（同一组件实例）
  vm.documentId = 'D2'
  vm.selectedPropertyId = ''
  vm.selectedSectionIds = []
  await tick()
  assert.deepStrictEqual(vm.currentManualDrafts(), {}, '跨文档不得提交旧草稿')
})

test('r16-P1-c 切换解析身份后草稿不复用', async function () {
  // 用例隔离：概览桩重置（上一条用例可能留下返回值）
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  vm.selectedPropertyId = 'CMP-REQ-0003'
  vm.selectedSectionIds = ['S2']
  vm.captureManualEditFromEditor()
  // 同一文档换到新解析结果（章节 ID 在新结构里可能不存在或含义不同）
  vm.structureIdentity = { jobId: 'pj-2', attemptNo: 1, manifestSha256: 'sha-2' }
  vm.selectedPropertyId = ''
  vm.selectedSectionIds = []
  assert.deepStrictEqual(vm.currentManualDrafts(), {}, '跨解析版本不得提交旧草稿')
})

test('r16-P2-a 只打开未改选 → 重跑不把它当人工草稿', async function () {
  // 用例隔离：概览桩重置（上一条用例可能留下返回值）
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])   // 只打开（S1），不改选
  assert.deepStrictEqual(vm.selectedSectionIds, ['S1'])
  await tick()                                      // 让 watcher 跑过（载入不应记为人工）
  assert.deepStrictEqual(vm.aiFillManualEdits, {}, '打开建议不得写入人工编辑记录')
  await vm.startAiFill()                            // 直接重跑
  const sent = calls.payloads[1].payload
  assert.deepStrictEqual(sent.manualDrafts, {}, '只打开未改选的 AI 建议不得作为保护项')

  // 反向对照：真实改选后重跑 → 该条进入 manualDrafts
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])
  vm.selectedSectionIds = ['S2']
  vm.captureManualEditFromEditor()
  await vm.startAiFill()
  const sent2 = calls.payloads[2].payload
  assert.deepStrictEqual(sent2.manualDrafts, { 'CMP-REQ-0001': ['S2'] }, '真实改选须作为保护项提交')
})


// ---------------------------------------------------------------- r17 反例

test('r17-P1-a 弹窗与面板草稿双向接通（回灌 + 弹窗改选回写）', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])      // 0001 → S1
  assert.deepStrictEqual(vm.selectedSectionIds, ['S1'])
  // 打开弹窗时应回灌当前选择（面板已选 S1 → 弹窗不为空）
  assert.deepStrictEqual(vm.transferInitialSections, ['S1'], '弹窗须回灌面板已有选择')

  // 弹窗里改选为 S2 并确认（弹窗通过 previewViaDialog 提交）
  await vm.previewViaDialog({ propertyId: 'CMP-REQ-0001', sectionIds: ['S2'] })
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '弹窗改选须回写面板')
  assert.deepStrictEqual(vm.aiFillManualEdits['CMP-REQ-0001'].sectionIds, ['S2'], '弹窗选择须记入人工草稿')

  // 下一次请求须携带该人工草稿
  await vm.startAiFill()
  const sent = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent.manualDrafts, { 'CMP-REQ-0001': ['S2'] },
    '弹窗改选后下一次请求须提交该草稿')
})

test('r17-P1-b 切换文档/解析版本后旧章节不进新请求', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await tick()                       // 等 makePanel 的 identity watcher 跑完
  await setSections(vm, 'CMP-REQ-0001', ['S1'])
  await tick()
  assert.deepStrictEqual(vm.currentManualDrafts(), { 'CMP-REQ-0001': ['S1'] })

  // 换到新解析版本：新结构只有 S10/S11（旧 S1 不存在）
  vm.sectionTree = [
    { sectionId: 'S10', number: '1', title: '新章节1', children: [], directBlockIds: ['B10'] },
    { sectionId: 'S11', number: '2', title: '新章节2', children: [], directBlockIds: ['B11'] }
  ]
  vm.structureIdentity = { jobId: 'pj-2', attemptNo: 1, manifestSha256: 'sha-2' }
  await tick()
  // r19：换版入口本身就作废编辑器选择（不依赖测试手工清空）
  assert.deepStrictEqual(vm.selectedSectionIds, [], '换版后编辑器选择须被作废')
  vm.selectedPropertyId = ''
  await tick()
  await vm.startAiFill()
  const sent = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent.manualDrafts, {}, '换版后不得携带旧章节 id')
  const text = JSON.stringify(sent.manualDrafts)
  assert.ok(text.indexOf('S1') < 0, '旧 S1 不得出现在新请求中')

  // 补充：在当前结果（S10/S11）上正常选择 S10 → 可提交（正向对照，证明过滤不是恒空）
  vm.structureIdentity = { jobId: 'pj-3', attemptNo: 1, manifestSha256: 'sha-3' }
  await tick()
  vm.resetAiFillDraftScope()
  vm.selectedPropertyId = 'CMP-REQ-0001'
  vm.selectedSectionIds = ['S10']
  await tick()
  assert.deepStrictEqual(vm.currentManualDrafts(), { 'CMP-REQ-0001': ['S10'] },
    '属于当前结果的章节应可提交')
  // 章节被移除（S10 不再存在）→ 同一条记录不得再提交
  vm.sectionTree = [
    { sectionId: 'S11', number: '2', title: '新章节2', children: [], directBlockIds: ['B11'] }
  ]
  assert.deepStrictEqual(vm.currentManualDrafts(), {}, '章节已被移除 → 不得提交')
})

test('r17-P2 仅浏览两条 AI 结果（未改选）→ 不产生任何人工草稿', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    const body = previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'AI_FILLED'])
    body.entries[0].sectionIds = ['S1']
    body.entries[2].sectionIds = ['S2']
    return Promise.resolve({ ok: true, data: body })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])      // 0001 → S1
  vm.focusAiFillItem(vm.aiFillGroups[0].items[2])      // 0003 → S2（不切回）
  await tick()
  assert.deepStrictEqual(vm.aiFillManualEdits, {}, '仅浏览不得产生人工草稿')
  await vm.startAiFill()
  const sent = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent.manualDrafts, {}, '仅浏览后的请求不得携带人工草稿')

  // 反向顺序：先看 0003（S2）再回看 0001（S1），最后停在 0001 重跑 —— 也不得产生草稿
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[2])      // 0003 → S2
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])      // 回 0001 → S1
  await tick()
  await vm.startAiFill()
  const sent2 = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent2.manualDrafts, {}, '先看 S2 再看 S1 也不得产生人工草稿')
})


// ---------------------------------------------------------------- r18 反例

test('r18-P1-a 换版后新旧结果都用 S1：旧选择不得进入新请求', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  // r19：makePanel 里赋值 structureIdentity 的 watcher 会在下一个 tick 清空选择，
  // 所以先等它跑完，再在"旧版本"下做人工改选。
  await tick()
  vm.selectedPropertyId = 'CMP-REQ-0001'
  vm.selectedSectionIds = ['S2']
  await tick()
  assert.ok(vm.aiFillManualEdits['CMP-REQ-0001'], '旧版本下应记录人工草稿')
  // 换到新版本：章节 id 仍叫 S1/S2，但内容不同
  vm.structureIdentity = { jobId: 'pj-NEW', attemptNo: 1, manifestSha256: 'sha-new' }
  vm.sectionTree = [
    { sectionId: 'S1', number: '1', title: '新版章节1', children: [], directBlockIds: ['B1x'] },
    { sectionId: 'S2', number: '2', title: '新版章节2', children: [], directBlockIds: ['B2x'] }
  ]
  vm.selectedPropertyId = ''
  await tick()
  assert.deepStrictEqual(vm.selectedSectionIds, [], '换版后编辑器选择须被作废（同名 S1 也算）')
  await vm.startAiFill()
  const sent = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent.manualDrafts, {}, '换版后（即使 id 相同）不得提交旧选择')

  // 补充：**不走 watcher**（不重置作用域）直接给旧记录换身份——
  // 若草稿不带版本戳，这里会错误地把旧 S2 提交给新结果。
  vm.aiFillManualEdits = { 'CMP-REQ-0001': { sectionIds: ['S2'], owner: 'D1|pj-OLD|1|sha-OLD' } }
  vm.aiFillDraftScopeKey = vm.aiFillCurrentKey
  vm.selectedPropertyId = ''
  vm.selectedSectionIds = []
  assert.deepStrictEqual(vm.currentManualDrafts(), {},
    '草稿所属身份与当前不符（id 相同）→ 不得提交')
})

test('r18-P1-b 重新打开人工草稿后仍作为保护项提交', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  const item1 = vm.aiFillGroups[0].items[0]      // 0001 → S1
  const item2 = vm.aiFillGroups[0].items[1]      // 0002
  vm.focusAiFillItem(item1)
  vm.selectedSectionIds = ['S2']                 // 人工改选
  await tick()
  vm.focusAiFillItem(item2)                      // 切走
  vm.focusAiFillItem(item1)                      // 切回（重新打开）
  await tick()
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '切回后编辑器显示人工值')
  assert.ok(vm.aiFillManualEdits['CMP-REQ-0001'], '重新打开后人工草稿记录仍须存在')
  await vm.startAiFill()
  const sent = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent.manualDrafts, { 'CMP-REQ-0001': ['S2'] },
    '重新打开后下一次请求仍须携带该人工草稿')
})

test('r18-P2 重跑后编辑器与列表一致（编辑器同步为最新建议）', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  let round = 0
  aiFillImpl = function () {
    round += 1
    const body = previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED'])
    // 第一轮建议 S1，第二轮改为 S2
    body.entries[0].sectionIds = [round === 1 ? 'S1' : 'S2']
    return Promise.resolve({ ok: true, data: body })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])
  assert.deepStrictEqual(vm.selectedSectionIds, ['S1'])
  // 重跑：列表 0001 变为 S2，编辑器须同步（预览/保存取自编辑器）
  await vm.startAiFill()
  const item = vm.findAiFillItem('CMP-REQ-0001')
  assert.deepStrictEqual(item.sectionIds, ['S2'], '列表显示最新建议')
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '编辑器须与列表一致')
})


// ---------------------------------------------------------------- r19 反例

test('r19-P1-a 换版时保持编辑器不手动清空：旧 S1 也不得进入新请求', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  calls.payloads = []
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await tick()
  vm.selectedPropertyId = 'CMP-REQ-0001'
  vm.selectedSectionIds = ['S1']
  await tick()
  const before = vm.currentManualDrafts()
  assert.deepStrictEqual(Object.keys(before), ['CMP-REQ-0001'], '换版前应有选择')

  // 换到同名 ID、不同内容的新结果——**不手动清空编辑器**
  vm.sectionTree = [
    { sectionId: 'S1', number: '1', title: '新版章节1', children: [], directBlockIds: ['B1n'] }
  ]
  vm.structureIdentity = { jobId: 'pj-NEW', attemptNo: 1, manifestSha256: 'sha-new' }
  await tick()
  // 即便有人把同名 id 重新塞回编辑器，也不得被当作当前结果的合法选择
  vm.selectedSectionIds = ['S1']
  await tick()
  await vm.startAiFill()
  const sent = calls.payloads[calls.payloads.length - 1].payload
  assert.deepStrictEqual(sent.manualDrafts, {}, '同名 S1 在换版后也不得作为人工草稿提交')
})

test('r19-P1-b 重跑后旧预览必须作废（供模板展示的 previewView 不得停留在旧内容）', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  let round = 0
  aiFillImpl = function () {
    round += 1
    const body = previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED'])
    body.entries[0].sectionIds = [round === 1 ? 'S1' : 'S2']
    return Promise.resolve({ ok: true, data: body })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])        // 0001 → S1
  // 模拟预览已装配 S1 的内容
  vm.previewView = { items: [{ blockId: 'B1' }], itemCount: 1, resultIdentity: null }
  vm.previewOwner = { propertyId: 'CMP-REQ-0001', includeDescendants: false, sections: ['S1'] }
  // 重跑：建议改为 S2
  await vm.startAiFill()
  await tick()
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '编辑器已切到 S2')
  assert.strictEqual(vm.previewView, null, '旧预览须作废（不得展示 S1 内容）')
  assert.strictEqual(vm.previewOwner, null)
})

test('r19-P1-c 预览后改选章节 → 旧预览立即作废', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = 'CMP-REQ-0001'
  vm.resetAiFillDraftScope()
  await tick()
  vm.selectedSectionIds = ['S1']
  await tick()
  vm.selectedSectionOwner = vm.aiFillSectionOwner
  vm.previewView = { items: [{ blockId: 'B1' }], itemCount: 1, resultIdentity: null }
  vm.previewOwner = { propertyId: 'CMP-REQ-0001', includeDescendants: false, sections: ['S1'] }
  assert.ok(vm.previewView, '前提：已有预览')
  vm.selectedSectionIds = ['S2']       // 用户改选
  await tick()
  assert.strictEqual(vm.previewView, null, '选择变化后旧预览须作废')
})


// ---------------------------------------------------------------- r20 反例

test('r20-P1-a 改选后迟到的正文预览不得写回（AI 先完成，预览后到）', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  let round = 0
  aiFillImpl = function () {
    round += 1
    const body = previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'SAVED'])
    body.entries[0].sectionIds = [round === 1 ? 'S1' : 'S2']
    return Promise.resolve({ ok: true, data: body })
  }
  // 正文预览：挂起，由测试决定何时返回
  let releasePreview
  let previewCalls = 0
  cmpApi.previewPropertyValues = function (docId, payload) {
    previewCalls++
    return new Promise(function (resolve) {
      releasePreview = function () {
        resolve({ ok: true, data: { value: { items: [{ blockId: 'B1', type: 'text' }] }, itemCount: 1, resultIdentity: null } })
      }
    })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await tick()
  await vm.startAiFill()
  vm.focusAiFillItem(vm.aiFillGroups[0].items[0])       // 0001 → S1
  vm.canPreviewOverride = true
  // 发起 S1 的正文预览（挂起）
  const pending = vm.previewValues()
  await tick()
  assert.strictEqual(previewCalls, 1, '前提：预览已发出')
  // 预览仍在途时不能重跑（canStartAiFill 含 !previewInFlight）——
  // 这里模拟"用户在预览未返回时就重跑"：先让 UI 视为空闲再发起。
  vm.previewInFlight = false
  await vm.startAiFill()
  await tick()
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '选择已切到 S2')
  // 迟到预览返回
  releasePreview()
  await pending
  await tick()
  assert.strictEqual(vm.previewView, null, '迟到的 S1 预览不得写回可见预览')
})

test('r20-P1-b 换版后迟到的正文预览不得写回（预览在换版后返回）', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  let releasePreview
  cmpApi.previewPropertyValues = function () {
    return new Promise(function (resolve) {
      releasePreview = function () {
        resolve({ ok: true, data: { value: { items: [{ blockId: 'B1', type: 'text' }] }, itemCount: 1, resultIdentity: null } })
      }
    })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.resetAiFillDraftScope()
  await tick()
  await setSections(vm, 'CMP-REQ-0001', ['S1'])
  const pending = vm.previewValues()
  await tick()
  // 换到新解析结果（内容不同）
  vm.structureIdentity = { jobId: 'pj-NEW', attemptNo: 1, manifestSha256: 'sha-new' }
  await tick()
  assert.strictEqual(vm.previewView, null, '换版后预览已清空')
  releasePreview()
  await pending
  await tick()
  assert.strictEqual(vm.previewView, null, '换版后迟到的预览不得恢复旧内容')
})

test('r20-P2 同一解析结果重新加载（同值新对象）保留人工草稿', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.resetAiFillDraftScope()
  await tick()
  await setSections(vm, 'CMP-REQ-0001', ['S2'])
  const before = vm.currentManualDrafts()
  assert.deepStrictEqual(before, { 'CMP-REQ-0001': ['S2'] }, '前提：已有人工草稿')

  // 父组件重新加载结构：身份对象新引用、字段值完全相同
  vm.structureIdentity = { jobId: 'pj-1', attemptNo: 1, manifestSha256: 'sha-1' }
  await tick()
  assert.deepStrictEqual(vm.currentManualDrafts(), { 'CMP-REQ-0001': ['S2'] },
    '同一结果重载须保留人工草稿')
  assert.deepStrictEqual(vm.selectedSectionIds, ['S2'], '编辑器选择也须保留')

  // 反向对照：真正换版（字段不同）→ 草稿作废
  vm.structureIdentity = { jobId: 'pj-2', attemptNo: 1, manifestSha256: 'sha-2' }
  await tick()
  assert.deepStrictEqual(vm.currentManualDrafts(), {}, '真换版须作废人工草稿')
})


// ---------------------------------------------------------------- r21 反例

test('r21-P1-a 正常挂载即自动初始化：目录请求会发出且 AI 入口可用', async function () {
  // 记录目录请求次数（真实 bootstrap 由 immediate watcher 触发，不手工调用）
  let catalogCalls = 0
  let valuesCalls = 0
  cmpApi.getRequirementCatalog = function () {
    catalogCalls++
    return Promise.resolve({
      ok: true,
      data: Object.assign({}, CATALOG, { catalogValidation: null })
    })
  }
  cmpApi.getRequirementValues = function () {
    valuesCalls++
    return Promise.resolve({ ok: true, data: minimalOverview() })
  }
  try {
    const vm = makePanel()
    await tick()
    await tick()
    assert.strictEqual(catalogCalls, 1, '首次挂载须自动请求目录（实际 ' + catalogCalls + ' 次）')
    assert.ok(valuesCalls >= 1, '首次挂载须自动请求概览')
    assert.ok(vm.catalog, '目录须已加载（AI 填充按钮的出现条件）')
    assert.strictEqual(vm.canStartAiFill, true, 'AI 填充入口须可用')
  } finally {
    cmpApi.getRequirementCatalog = function () { return Promise.resolve({ ok: false }) }
    cmpApi.getRequirementValues = function () { return overviewImpl() }
  }
})

test('r21-P1-b 同一实例换文档：清理旧结果并重新初始化（目录重载）', async function () {
  let catalogCalls = 0
  cmpApi.getRequirementCatalog = function () {
    catalogCalls++
    return Promise.resolve({ ok: true, data: Object.assign({}, CATALOG, { catalogValidation: null }) })
  }
  cmpApi.getRequirementValues = function () { return Promise.resolve({ ok: true, data: minimalOverview() }) }
  try {
    const vm = makePanel()
    await tick()
    await tick()
    const first = catalogCalls
    assert.ok(first >= 1, '首次挂载已加载目录')
    // 制造一些状态，再换文档
    vm.aiFillPreview = { entries: [] }
    vm.aiFillGroups = [{ groupId: 'CMP-G01', labelZh: 'A.1', items: [] }]
    vm.aiFillNotice = '旧提示'
    vm.documentId = 'D-OTHER'
    await tick()
    await tick()
    assert.ok(catalogCalls > first, '换文档须重新请求目录（bootstrap）')
    assert.strictEqual(vm.aiFillPreview, null, '换文档须清空旧 AI 结果')
    assert.deepStrictEqual(vm.aiFillGroups, [])
    assert.strictEqual(vm.aiFillNotice, '')
  } finally {
    cmpApi.getRequirementCatalog = function () { return Promise.resolve({ ok: false }) }
    cmpApi.getRequirementValues = function () { return overviewImpl() }
  }
})

test('r21-P2 重跑失败保留上一批草稿与操作入口，仅提示失败', async function () {
  overviewImpl = function () { return Promise.resolve({ ok: false }) }
  calls.aiFill = 0
  let round = 0
  aiFillImpl = function () {
    round += 1
    if (round === 2) {
      // 第二次：后端失败
      return Promise.resolve({ ok: false, error: { kind: 'UPSTREAM', message: 'AI 不可用' } })
    }
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'MANUAL_REQUIRED', 'AI_FILLED']) })
  }
  const vm = makePanel()
  vm.overview = minimalOverview()
  vm.selectedPropertyId = ''
  vm.resetAiFillDraftScope()
  await vm.startAiFill()
  const firstGroups = JSON.stringify(vm.aiFillGroups)
  const firstApplied = JSON.stringify(vm.aiFillApplied)
  assert.ok(vm.aiFillPreview, '前提：第一批结果已生成')
  assert.ok(vm.findAiFillItem('CMP-REQ-0003'), '前提：0003 可点开')

  // 重跑失败
  await vm.startAiFill()
  assert.strictEqual(vm.aiFillNoticeType, 'warning', '须提示本次失败')
  assert.ok(vm.aiFillPreview, '上一批结果须保留')
  assert.strictEqual(JSON.stringify(vm.aiFillGroups), firstGroups, '结果行须保留（54→不应为 0）')
  assert.strictEqual(JSON.stringify(vm.aiFillApplied), firstApplied, '草稿须保留')
  assert.ok(vm.findAiFillItem('CMP-REQ-0003'), '未保存草稿仍可从 AI 区打开')

  // 再成功一次 → 正常更新
  aiFillImpl = function () {
    return Promise.resolve({ ok: true, data: previewBody(['AI_FILLED', 'AI_FILLED', 'SAVED']) })
  }
  await vm.startAiFill()
  assert.strictEqual(vm.aiFillNoticeType, 'success')
  assert.ok(vm.aiFillPreview)
})

// ---------------------------------------------------------------- 输出
// 用例必须**逐个 await** 执行后再汇总：此前顶层同步打印汇总，早于异步用例完成，
// 曾出现"全部 PASS 却报 0 passed"（同类坑：async 测试未 await）。
;(async function () {
  for (const c of queue) {
    try {
      await c.fn()
      passed++
      console.log('PASS ' + c.name)
    } catch (e) {
      failures++
      console.error('FAIL ' + c.name + ': ' + e.message)
    }
  }
  console.log('---')
  console.log(passed + ' passed, ' + failures + ' failed')
  if (failures > 0) process.exitCode = 1
})()
