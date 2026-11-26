// CI10 真实浏览器实测发现的三个 UI 缺陷回归（2026-11-18）。
// 全部来自真实浏览器操作：条目选中后整卡不渲染 / 预览保存按钮永久禁用 / 保存超时误报。
// 纯逻辑驱动：真实执行当前 SFC 的 data/computed/methods + 真实 requirements.js。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const COMP_DIR = path.resolve(ROOT, 'src/views/cmp/components')
const PANEL = fs.readFileSync(path.resolve(COMP_DIR, 'RequirementPanel.vue'), 'utf8')
const REQUEST = fs.readFileSync(path.resolve(ROOT, 'src/api/cmp/request.js'), 'utf8')
const requirements = require(path.resolve(ROOT, 'src/api/cmp/requirements'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

// ---------------- 执行当前 SFC（剥 import → require 变换）
const cmpApi = { handlers: {} }
function wrapApi (name) {
  return function () {
    const h = cmpApi.handlers[name]
    const args = Array.prototype.slice.call(arguments)
    if (!h) return Promise.resolve({ ok: false, kind: 'NO_HANDLER', message: name })
    return h.apply(null, args)
  }
}
;['getRequirementCatalog', 'getRequirementValues', 'listPropertyValues', 'getPropertyValue',
  'getPropertyValueAsset', 'savePropertyValues', 'previewPropertyValues', 'getResultAsset'
].forEach(k => { cmpApi[k] = wrapApi(k) })

function loadPanelOptions () {
  const src = PANEL.slice(PANEL.indexOf('<script>') + 8, PANEL.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stubRequire = (spec) => {
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/requirements') return requirements
    if (spec === '@/api/cmp/payload') return require(path.resolve(ROOT, 'src/api/cmp/payload'))
    if (spec === './flightGuard') return require(path.resolve(COMP_DIR, 'flightGuard'))
    if (spec === './ValueItemsView') return {}
    if (spec === './ContentTransferDialog') return {}
    if (spec === '@/api/cmp/sectionProjection') return require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
    if (spec === '@/api/cmp/contentUsage') return require(path.resolve(ROOT, 'src/api/cmp/contentUsage'))
    if (spec === '@/api/cmp/aiFill') return require(path.resolve(ROOT, 'src/api/cmp/aiFill'))
    if (spec === '@/api/cmp/errors') return require(path.resolve(ROOT, 'src/api/cmp/errors'))
    if (spec === '@/api/cmp/jobStatus') return require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    if (spec === '@/api/cmp/assetQueue') return require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stubRequire)
  return m.exports
}

const opts = loadPanelOptions()

function makeInstance (over) {
  const inst = Object.assign({}, opts.data(), opts.methods, over || {})
  inst.documentId = 'DOC-CI10'
  inst.structureIdentity = { jobId: 'pj-x', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
  inst.$set = function (o, k, v) { o[k] = v }
  inst.$emit = function () {}
  inst.$nextTick = function (fn) { fn() }
  inst.$refs = {}
  // 计算属性互相引用（selectedItem → groupsView）在 Vue 里是自动的；
  // 这里用 getter 模拟，保证读到的永远是当前 data。
  Object.keys(opts.computed || {}).forEach(function (name) {
    Object.defineProperty(inst, name, {
      configurable: true,
      get: function () { return opts.computed[name].call(inst) }
    })
  })
  return inst
}

/** 按需求值计算属性（模拟 Vue：每次读取都基于当前 data）。 */
function compute (inst, name) {
  return opts.computed[name].call(inst)
}

/** 后端真实形状：概览条目只有 state，没有 stateMeta（CmpRequirementOverviewService）。 */
function backendOverview () {
  return {
    documentId: 'DOC-CI10',
    totalCount: 54,
    savedCount: 0,
    resultIdentity: { jobId: 'pj-x', attemptNo: 1, manifestSha256: 'a'.repeat(64) },
    groups: [{
      groupId: 'CMP-G04',
      sourceCode: 'A.4',
      labelZh: '构型标识',
      itemCount: 2,
      items: [
        { propertyId: 'CMP-REQ-0010', groupId: 'CMP-G04', sortOrder: 10, labelZh: '产品标识号编号规则', labelEn: 'Product ID rule', sourceMarked: true, sourceRecordNos: [10], state: 'EMPTY' },
        { propertyId: 'CMP-REQ-0011', groupId: 'CMP-G04', sortOrder: 11, labelZh: '互换性分类', labelEn: 'Interchangeability', sourceMarked: true, sourceRecordNos: [11], state: 'SAVED' }
      ]
    }]
  }
}

;(async () => {
  // ---------------- 缺陷 A：selectedItem 必须与列表同源（含 stateMeta）
  await test('CI10-A selectedItem carries stateMeta even though backend omits it', async function () {
    const inst = makeInstance()
    inst.overview = backendOverview()
    inst.selectedPropertyId = 'CMP-REQ-0010'
    const item = compute(inst, 'selectedItem')
    assert.ok(item, 'selectedItem must resolve for a real backend item')
    assert.ok(item.stateMeta, 'selectedItem 必须带 stateMeta（否则模板 selectedItem.stateMeta.type 崩溃）')
    assert.ok(item.stateMeta.type, 'stateMeta.type 不能为空（el-tag 需要）')
    assert.ok(item.stateMeta.label, 'stateMeta.label 不能为空')
  })

  await test('CI10-A template no longer dereferences raw stateMeta', async function () {
    // 只检查 <template> 段（源码注释里的历史说明不算模板代码）
    const template = PANEL.slice(0, PANEL.indexOf('<script>'))
    assert.ok(!/selectedItem\.stateMeta\.type/.test(template),
      '模板不得直接取 selectedItem.stateMeta.type')
    assert.ok(!/:type="it\.stateMeta\.type"/.test(template),
      '模板不得直接取 it.stateMeta.type')
    assert.ok(/stateMetaOf\(/.test(template), '必须经 stateMetaOf 防御性读取')
  })

  await test('CI10-A stateMetaOf falls back when stateMeta missing', async function () {
    const inst = makeInstance()
    const meta = inst.stateMetaOf({ state: 'EMPTY' })
    assert.ok(meta && meta.type && meta.label, '缺 stateMeta 时必须回退而不是返回 undefined')
    assert.strictEqual(meta.label, 'EMPTY', '回退标签应反映原始 state')
    const real = inst.stateMetaOf({ state: 'SAVED', stateMeta: requirements.stateMeta('SAVED') })
    assert.strictEqual(real.label, requirements.stateMeta('SAVED').label, '有 stateMeta 时按原样使用')
  })

  // ---------------- 缺陷 B（UX-IMPORT-02 §8.4 改写：内嵌树 → 穿梭弹窗）
  // 原断言"el-tree @check 同步 selectedSectionIds"针对已移除的内嵌树；
  // 现由弹窗提交 sectionIds，面板侧不再有 $refs 依赖。保留其**本质**：
  // 勾选结果必须走响应式状态、预览可用性随之变化。
  await test('CI10-B checkedSectionIds reads reactive state, not $refs', async function () {
    const inst = makeInstance()
    inst.overview = backendOverview()
    inst.selectedPropertyId = 'CMP-REQ-0010'
    assert.deepStrictEqual(inst.selectedSectionIds, [], '初始应无勾选')
    assert.strictEqual(compute(inst, 'canPreview'), false, '未勾选时不可预览')
    inst.selectedSectionIds = ['S025']
    assert.strictEqual(compute(inst, 'checkedSectionIds').length, 1, '计算属性必须反映勾选')
    // V1.1：旧逐条入口只读——即使有勾选，预览/保存也不可用（写入已迁移到工作台大类）
    assert.strictEqual(compute(inst, 'legacyEntryReadOnly'), true, '旧入口必须标记为只读')
    assert.strictEqual(compute(inst, 'canPreview'), false, 'V1.1：旧入口停止写入，预览/保存不可用')
  })

  await test('CI10-B section picker moved to transfer dialog', async function () {
    const template = PANEL.slice(0, PANEL.indexOf('<script>'))
    assert.ok(/<content-transfer-dialog/.test(template), '章节选择必须由穿梭弹窗承担')
    assert.ok(!/<el-tree[\s\S]{0,400}?@check=/.test(template), '内嵌可选树已移除')
    // 草稿合并必须是响应式的（弹窗提交 sectionIds 的来源）
    assert.ok(/draftBlockCount\s*\(\)/.test(PANEL), '草稿块数应为计算属性')
    assert.ok(/draftSections: \[\]/.test(PANEL), '草稿必须是响应式 data')
  })

  // ---------------- 缺陷 C：保存/预览超时必须覆盖全量核验耗时
  await test('CI10-C save and preview use extended timeout', async function () {
    assert.ok(/RESULT_VERIFY_TIMEOUT_MS\s*=\s*120000/.test(REQUEST),
      '必须定义覆盖全量核验的 120s 超时')
    const save = REQUEST.slice(REQUEST.indexOf('export function savePropertyValues'))
    assert.ok(/timeout:\s*RESULT_VERIFY_TIMEOUT_MS/.test(save.slice(0, 400)),
      'savePropertyValues 必须使用扩展超时')
    const prev = REQUEST.slice(REQUEST.indexOf('export function previewPropertyValues'))
    assert.ok(/timeout:\s*RESULT_VERIFY_TIMEOUT_MS/.test(prev.slice(0, 400)),
      'previewPropertyValues 必须使用扩展超时')
  })

  console.log('---')
  console.log('passed=' + passed + ' failures=' + failures)
  process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) {
  console.error('FATAL ' + (e && e.stack))
  process.exit(1)
})
