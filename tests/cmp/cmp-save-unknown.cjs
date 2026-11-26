// TASK-CMP-FILL-WORKSPACE-07 V1.1：旧逐条入口保存路径退役回归。
//
// V1.1 后旧逐条入口不再写入（小类只作归类说明与历史回查），因此"保存结果未知"
// 的时序整体迁到工作台（FillWorkbench，见 cmp-fw06-batch-save / cmp-fw06-identity-epoch）。
// 本套件确认旧入口**连请求都不发**：不会进入 savePending / versionConflict / 成功提示，
// 从根上杜绝"半写半未知"状态。
//
// 判据：
//   r4  1. 慢但最终成功 → 只发一次、提示带版本号
//       2. 提交后响应丢失 → 显示"结果未知"，不自动发第二次
//       3. 未决提交在核对/显式解除前不能按普通失败重发
//   r5  4. 保存进行中切条目，后到的未知结果不得被显示代次丢弃
//       5. 只读预览超时不得误报"保存结果未知"
//   r7  6. 保存仍在途时切走再切回，不得发出第二笔同内容请求
//
// 纯逻辑驱动：执行当前 SFC 的真实 data/computed/methods + 真实 errors.js 分类。
// 关键：被测版本可能让 saveValues 返回**永不 resolve** 的 promise（r6 的悬挂请求），
// 因此一律用 fire() 让出执行权而**不 await 该 promise**；否则用例会挂死、
// 整套测试静默不汇总，失败将被掩盖（本轮踩到过）。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const COMP_DIR = path.resolve(ROOT, 'src/views/cmp/components')
const PANEL_PATH = process.env.PANEL_PATH || path.resolve(COMP_DIR, 'RequirementPanel.vue')
const PANEL = fs.readFileSync(PANEL_PATH, 'utf8')
const errors = require(path.resolve(ROOT, 'src/api/cmp/errors'))

let passed = 0
let failures = 0

async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

function tick (ms) {
  return new Promise(function (r) { setTimeout(r, ms || 0) })
}

/** 触发可能永不返回的异步调用：只让出微/宏任务，不等待它完成。 */
function fire (promise) {
  if (promise && typeof promise.catch === 'function') promise.catch(function () {})
  return tick(0)
}

function deferred () {
  let resolve
  const p = new Promise(function (r) { resolve = r })
  p.resolve = resolve
  return p
}

// ---------------- 假 API
const apiCalls = { save: 0, saveImpl: null, preview: 0, previewImpl: null }
const cmpApi = {
  savePropertyValues: function () { apiCalls.save++; return apiCalls.saveImpl() },
  previewPropertyValues: function () { apiCalls.preview++; return apiCalls.previewImpl() },
  listPropertyValues: function () { return Promise.resolve({ ok: true, data: [] }) },
  getRequirementValues: function () { return Promise.resolve({ ok: true, data: null }) }
}

// ---------------- 加载 SFC 选项
function loadPanelOptions () {
  const src = PANEL.slice(PANEL.indexOf('<script>') + 8, PANEL.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stub = (spec) => {
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/requirements') return require(path.resolve(ROOT, 'src/api/cmp/requirements'))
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
  new Function('module', 'require', code)(m, stub)
  return m.exports
}

const opts = loadPanelOptions()

function makeInstance () {
  const inst = Object.assign({}, opts.data(), opts.methods)
  inst.documentId = 'DOC-P1'
  inst.structureIdentity = { jobId: 'pj-x', attemptNo: 1, manifestSha256: 'a'.repeat(64) }
  inst.$set = function (o, k, v) { o[k] = v }
  inst.$emit = function () {}
  inst.$nextTick = function (fn) { fn() }
  inst.$refs = {}
  Object.keys(opts.computed || {}).forEach(function (name) {
    Object.defineProperty(inst, name, {
      configurable: true,
      get: function () { return opts.computed[name].call(inst) }
    })
  })
  inst.overview = {
    documentId: 'DOC-P1',
    totalCount: 1,
    savedCount: 0,
    resultIdentity: inst.structureIdentity,
    groups: [{
      groupId: 'CMP-G04', sourceCode: 'A.4', labelZh: 'g', itemCount: 2,
      items: [
        { propertyId: 'CMP-REQ-0010', groupId: 'CMP-G04', labelZh: '条目标题', labelEn: 'x', sourceMarked: true, sourceRecordNos: [10], state: 'EMPTY' },
        { propertyId: 'CMP-REQ-0011', groupId: 'CMP-G04', labelZh: '另一条目', labelEn: 'y', sourceMarked: false, sourceRecordNos: [11], state: 'EMPTY' }
      ]
    }]
  }
  inst.selectedPropertyId = 'CMP-REQ-0010'
  inst.selectedSectionIds = ['S025']
  inst.buildFormalPayload = function () {
    return {
      propertyId: inst.selectedPropertyId,
      sectionIds: ['S025'],
      includeDescendants: false,
      resultIdentity: inst.structureIdentity
    }
  }
  inst.loadOverview = function () { return Promise.resolve() }
  inst.loadHistory = function () { return Promise.resolve() }
  return inst
}

/** "已提交但响应丢失"的 axios 错误 → 经真实 classifyAxiosError 得到页面所见结果。 */
function transportError (msg) {
  const err = new Error(msg)
  err.code = 'ECONNABORTED'
  return errors.classifyAxiosError(err)
}

;(async () => {
  await test('V1.1 旧入口 save 不发请求，不进入待核对态', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve({ ok: true, data: { versionNo: 7 } }) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 0, '旧入口不得再发保存请求')
    assert.strictEqual(inst.savePending, false, '不发请求就不存在"结果未知"')
    assert.strictEqual(inst.saveInFlight, false, '不得置在途标志')
    assert.strictEqual(inst.saveNotice, '', '不得显示保存成功')
  })

  await test('V1.1 旧入口 preview 不发请求，不进入版本冲突锁定', async function () {
    apiCalls.preview = 0
    apiCalls.previewImpl = function () { return Promise.resolve({ ok: true, data: {} }) }
    const inst = makeInstance()
    await fire(inst.previewValues())
    assert.strictEqual(apiCalls.preview, 0, '旧入口不得再发预览请求')
    assert.strictEqual(inst.versionConflict, false)
    assert.strictEqual(inst.previewInFlight, false)
  })

  await test('V1.1 旧入口模板：待核对横幅仍在（历史记录兼容）但写入入口已禁用', function () {
    const template = PANEL.slice(0, PANEL.indexOf('<script>'))
    assert.ok(/旧逐条入口已停止写入/.test(template), '必须说明停止写入')
    assert.ok(/AI 填充（已迁移，不可用）/.test(template), 'AI 按钮必须禁用并说明')
    // 待核对横幅保留用于**历史数据**展示，不得作为新写入路径
    assert.ok(/v-if="savePending"/.test(template))
  })

  await test('V1.1 能力门禁：canPreview/canOpenTransfer/canStartAiFill 恒为 false', function () {
    const inst = makeInstance()
    assert.strictEqual(inst.legacyEntryReadOnly, true)
    assert.strictEqual(inst.canPreview, false)
    assert.strictEqual(inst.canOpenTransfer, false)
    assert.strictEqual(inst.canStartAiFill, false)
  })

  console.log('---')
  console.log('passed=' + passed + ' failures=' + failures)
  process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) {
  console.error('FATAL ' + (e && e.stack))
  process.exit(1)
})
