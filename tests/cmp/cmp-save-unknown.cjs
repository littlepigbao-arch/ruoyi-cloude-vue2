// 复核 .cir5 / .cir7 回归：保存"提交结果未知"必须进入待核对态，且未结算的提交
// 不论用户怎样切条目都不能被遗忘或绕过。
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
  // ============ r4-1
  await test('P1 slow-but-successful save commits exactly once', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve({ ok: true, data: { versionNo: 7, valueSha256: 'f'.repeat(64) } }) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1, '正常成功只能发一次保存请求')
    assert.ok(/已保存 versionNo=7/.test(inst.saveNotice), '成功提示应带版本号')
    assert.strictEqual(inst.savePending, false, '成功不应进入待核对态')
    assert.strictEqual(inst.saveInFlight, false, '成功应恢复按钮')
  })

  // ============ r4-2
  await test('P1 response lost after commit enters pending state, no auto retry', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve(transportError('timeout of 120000ms exceeded')) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1, '不得自动重发第二次请求')
    assert.strictEqual(inst.savePending, true, '必须进入"保存结果未知"待核对态')
    assert.strictEqual(inst.panelError, '', '不得按普通网络错误提示（会诱导用户重试）')
    assert.strictEqual(inst.saveNotice, '', '不得显示保存成功')
  })

  await test('P1 unknown state is rendered as its own banner', async function () {
    const template = PANEL.slice(0, PANEL.indexOf('<script>'))
    assert.ok(/v-if="savePending"/.test(template), '模板必须渲染待核对提示')
    assert.ok(/保存结果未知/.test(template), '提示文案必须明确"结果未知"')
    assert.ok(/核对/.test(template), '提示必须引导用户核对历史')
    assert.ok(/allowResubmit/.test(template), '必须提供显式解除入口')
  })

  // ============ r4-3
  await test('P1 pending commit blocks immediate resubmit', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve(transportError('timeout of 120000ms exceeded')) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1)
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1, '待核对态下再次点击不得发出请求')
    assert.strictEqual(inst.canPreview, false, '按钮必须为禁用状态')
  })

  await test('P1 pending survives item switch (cannot be bypassed by switching)', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve(transportError('timeout of 120000ms exceeded')) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    inst.selectItem({ propertyId: 'CMP-REQ-0011' })
    assert.strictEqual(inst.savePending, true, '切条目不得清除待核对态')
    inst.selectedSectionIds = ['S025']
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1, '切条目后仍不得重发')
  })

  await test('P1 explicit acknowledge re-enables saving', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve(transportError('timeout of 120000ms exceeded')) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    inst.allowResubmit()
    assert.strictEqual(inst.savePending, false, '显式解除后回到可保存')
    assert.strictEqual(inst.canPreview, true, '解除后按钮可用')
    apiCalls.saveImpl = function () { return Promise.resolve({ ok: true, data: { versionNo: 8 } }) }
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 2, '解除后允许再次提交')
    assert.ok(/已保存 versionNo=8/.test(inst.saveNotice))
  })

  await test('P1 refresh history for pending does not clear pending', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve(transportError('timeout')) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    inst.refreshHistoryForPending()
    assert.strictEqual(inst.savePending, true, '只读刷新历史不得自动解除待核对')
  })

  // ============ 明确拒绝不误判
  await test('P1 definite rejections are NOT treated as unknown', async function () {
    const inst = makeInstance()
    const definitelyRejected = [
      errors.classifyHttp({ httpStatus: 422, businessCode: 'EMPTY_VALUE', message: 'EMPTY_VALUE: 空值' }),
      errors.classifyHttp({ httpStatus: 400, businessCode: 'VALIDATION', message: 'bad' }),
      errors.classifyHttp({ httpStatus: 409, businessCode: 'RESULT_VERSION_CONFLICT', message: 'RESULT_VERSION_CONFLICT: x' }),
      errors.classifyHttp({ httpStatus: 404, businessCode: 'DOCUMENT_NOT_FOUND', message: 'nf' })
    ]
    definitelyRejected.forEach(function (res) {
      assert.strictEqual(inst.isUnknownSubmitResult(res), false,
        res.httpStatus + ' 明确拒绝不得视为"提交结果未知"')
    })
    assert.strictEqual(inst.isUnknownSubmitResult(errors.classifyHttp({ httpStatus: 0, message: 'x' })), true)
    assert.strictEqual(inst.isUnknownSubmitResult(errors.classifyHttp({ httpStatus: 504, message: 'x' })), true)
    assert.strictEqual(inst.isUnknownSubmitResult(errors.classifyHttp({ httpStatus: 502, message: 'x' })), true)
  })

  await test('P1 definite rejection keeps plain error and re-enables button', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () {
      return Promise.resolve(errors.classifyHttp({ httpStatus: 422, businessCode: 'EMPTY_VALUE', message: 'EMPTY_VALUE: 空' }))
    }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(inst.savePending, false, '明确拒绝不进入待核对态')
    assert.ok(/EMPTY_VALUE/.test(inst.panelError), '应显示明确错误')
    assert.strictEqual(inst.canPreview, true, '明确失败后可修正重试')
  })

  // ============ r5：保存进行中切条目
  await test('P1 in-flight save + switch + timeout still establishes pending', async function () {
    apiCalls.save = 0
    const d = deferred()
    apiCalls.saveImpl = function () { return d }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1)
    inst.selectItem({ propertyId: 'CMP-REQ-0011' })
    d.resolve(transportError('timeout of 120000ms exceeded'))
    await tick(10)
    assert.strictEqual(inst.savePending, true, '在途时切条目不得吞掉未知结果')
    assert.strictEqual(inst.savePendingPropertyId, 'CMP-REQ-0010', '待核对必须记录归属条目')
  })

  await test('P1 resubmit after switch-back is still blocked', async function () {
    apiCalls.save = 0
    const d = deferred()
    apiCalls.saveImpl = function () { return d }
    const inst = makeInstance()
    await fire(inst.saveValues())
    inst.selectItem({ propertyId: 'CMP-REQ-0011' })
    d.resolve(transportError('timeout of 120000ms exceeded'))
    await tick(10)
    inst.selectItem({ propertyId: 'CMP-REQ-0010' })
    inst.selectedSectionIds = ['S025']
    assert.strictEqual(inst.canPreview, false, '切回后仍须禁用')
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1, '切回后不得重复提交')
  })

  await test('P1 in-flight save + switch + definite success is not reported as unknown', async function () {
    apiCalls.save = 0
    const d = deferred()
    apiCalls.saveImpl = function () { return d }
    const inst = makeInstance()
    await fire(inst.saveValues())
    inst.selectItem({ propertyId: 'CMP-REQ-0011' })
    d.resolve({ ok: true, data: { versionNo: 9, valueSha256: 'a'.repeat(64) } })
    await tick(10)
    assert.strictEqual(inst.savePending, false, '确定成功不得进入未知态')
    assert.ok(/versionNo=9/.test(inst.saveNotice), '应告知上一条目保存成功')
    assert.strictEqual(inst.selectedPropertyId, 'CMP-REQ-0011', '当前条目不变')
  })

  // ============ r7：保存仍在途时切走再切回
  await test('P1 unsettled save survives switch-away-and-back (r7 反例)', async function () {
    apiCalls.save = 0
    const d = deferred()
    apiCalls.saveImpl = function () { return d }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1)

    inst.selectItem({ propertyId: 'CMP-REQ-0011' })   // 切走
    inst.selectItem({ propertyId: 'CMP-REQ-0010' })   // 切回
    inst.selectedSectionIds = ['S025']

    // 首笔仍未结算：连点两次都不得发出第二笔同内容请求
    await fire(inst.saveValues())
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 1, 'r7 反例：未结算前不得发出第二笔同内容请求')
    assert.strictEqual(inst.canPreview, false, '切回后按钮必须禁用')

    d.resolve(transportError('timeout of 120000ms exceeded'))
    await tick(10)
    assert.strictEqual(inst.savePending, true, '未知结果转待核对态')
    assert.strictEqual(inst.canPreview, false, '待核对态仍禁用')
  })

  await test('P1 unsettle guard is released only after settle', async function () {
    apiCalls.save = 0
    const d = deferred()
    apiCalls.saveImpl = function () { return d }
    const inst = makeInstance()
    await fire(inst.saveValues())
    inst.selectItem({ propertyId: 'CMP-REQ-0011' })
    inst.selectItem({ propertyId: 'CMP-REQ-0010' })
    inst.selectedSectionIds = ['S025']
    d.resolve({ ok: true, data: { versionNo: 4 } })
    await tick(10)
    assert.strictEqual(inst.canPreview, true, '成功结算后恢复可保存')
    apiCalls.saveImpl = function () { return Promise.resolve({ ok: true, data: { versionNo: 5 } }) }
    await fire(inst.saveValues())
    assert.strictEqual(apiCalls.save, 2, '结算后允许后续提交')
  })

  // ============ r5 P2-1：只读预览
  await test('P2-1 preview timeout is NOT a save-unknown state', async function () {
    apiCalls.preview = 0
    apiCalls.save = 0
    apiCalls.previewImpl = function () { return Promise.resolve(transportError('timeout of 120000ms exceeded')) }
    const inst = makeInstance()
    await fire(inst.previewValues())
    assert.strictEqual(apiCalls.preview, 1)
    assert.strictEqual(apiCalls.save, 0, '预览不得发保存请求')
    assert.strictEqual(inst.savePending, false, '只读预览超时不得建立"保存结果未知"')
    assert.ok(/预览失败/.test(inst.panelError), '应按预览失败提示')
    assert.ok(!/已保存|历史版本/.test(inst.panelError), '不得谎称可能已落库')
    assert.strictEqual(inst.canPreview, true, '允许再次预览')
  })

  await test('P2-1 preview 502 is NOT save-unknown either', async function () {
    apiCalls.preview = 0
    apiCalls.previewImpl = function () { return Promise.resolve(errors.classifyHttp({ httpStatus: 502, message: 'bad gateway' })) }
    const inst = makeInstance()
    await fire(inst.previewValues())
    assert.strictEqual(inst.savePending, false, '502 预览同样不得进入保存未知态')
    assert.ok(/预览失败/.test(inst.panelError))
    assert.strictEqual(inst.canPreview, true, '仍可再次预览')
  })

  await test('P2-1 save timeout still enters pending (contrast)', async function () {
    apiCalls.save = 0
    apiCalls.saveImpl = function () { return Promise.resolve(transportError('timeout of 120000ms exceeded')) }
    const inst = makeInstance()
    await fire(inst.saveValues())
    assert.strictEqual(inst.savePending, true, '保存超时仍必须进入未知态（正例对照）')
    assert.strictEqual(inst.canPreview, false)
  })

  await test('P2-1 preview version conflict still locks', async function () {
    apiCalls.previewImpl = function () {
      return Promise.resolve(errors.classifyHttp({ httpStatus: 409, businessCode: 'RESULT_VERSION_CONFLICT', message: 'RESULT_VERSION_CONFLICT: x' }))
    }
    const inst = makeInstance()
    await fire(inst.previewValues())
    assert.strictEqual(inst.versionConflict, true, '预览遇版本冲突仍须锁定并要求重载')
    assert.strictEqual(inst.savePending, false, '但不是"保存未知"')
  })

  console.log('---')
  console.log('passed=' + passed + ' failures=' + failures)
  process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) {
  console.error('FATAL ' + (e && e.stack))
  process.exit(1)
})
