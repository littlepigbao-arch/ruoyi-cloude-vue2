// 复核 .cir2 r2 前端回归：P1-1 历史版本晚到串图 + P2-2 来源失败明确提示。
// 真实执行当前 RequirementPanel.vue 的 data/computed/methods（非快照副本），
// 仅用可延迟的假 cmpApi 排布网络时序；不做浏览器渲染断言。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const COMP_DIR = path.resolve(ROOT, 'src/views/cmp/components')
const PANEL = fs.readFileSync(path.resolve(COMP_DIR, 'RequirementPanel.vue'), 'utf8')

// ---------------- 假 URL（记录创建/撤销，blob URL 携带字节标签便于断言）
const createdBlobs = []
const revokedBlobs = []
global.URL = {
  createObjectURL: function (bytes) {
    const u = 'blob:' + String(bytes)
    createdBlobs.push(u)
    return u
  },
  revokeObjectURL: function (u) {
    revokedBlobs.push(u)
  }
}

// ---------------- 假 cmpApi：处理器可配置，支持延迟响应
function makeApi () {
  const handlers = {}
  const calls = []
  function wrap (name) {
    return function () {
      const args = Array.prototype.slice.call(arguments)
      calls.push([name].concat(args))
      const h = handlers[name]
      if (!h) return Promise.resolve({ ok: false, kind: 'NO_HANDLER', message: name + ' 无处理器' })
      return h.apply(null, args)
    }
  }
  const api = {
    handlers: handlers,
    calls: calls,
    getRequirementCatalog: wrap('getRequirementCatalog'),
    getRequirementValues: wrap('getRequirementValues'),
    listPropertyValues: wrap('listPropertyValues'),
    getPropertyValue: wrap('getPropertyValue'),
    getPropertyValueAsset: wrap('getPropertyValueAsset'),
    savePropertyValues: wrap('savePropertyValues'),
    previewPropertyValues: wrap('previewPropertyValues'),
    getResultAsset: wrap('getResultAsset')
  }
  return api
}

const cmpApi = makeApi()

// ---------------- 加载当前 SFC 的组件选项（剥 import、换 export default）
function loadPanelOptions () {
  const start = PANEL.indexOf('<script>') + '<script>'.length
  const src = PANEL.slice(start, PANEL.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stubRequire = function (spec) {
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/requirements') return require(path.resolve(ROOT, 'src/api/cmp/requirements'))
    if (spec === '@/api/cmp/payload') return require(path.resolve(ROOT, 'src/api/cmp/payload'))
    if (spec === './flightGuard') return require(path.resolve(COMP_DIR, 'flightGuard'))
    if (spec === './ValueItemsView') return {}
    if (spec === './ContentTransferDialog') return {}
    if (spec === '@/api/cmp/sectionProjection') return require(path.resolve(ROOT, 'src/api/cmp/sectionProjection'))
    if (spec === '@/api/cmp/assetQueue') return require(path.resolve(ROOT, 'src/api/cmp/assetQueue'))
    if (spec === '@/api/cmp/contentUsage') return require(path.resolve(ROOT, 'src/api/cmp/contentUsage'))
    if (spec === '@/api/cmp/aiFill') return require(path.resolve(ROOT, 'src/api/cmp/aiFill'))
    if (spec === '@/api/cmp/errors') return require(path.resolve(ROOT, 'src/api/cmp/errors'))
    if (spec === '@/api/cmp/jobStatus') return require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    throw new Error('测试未预期的依赖: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stubRequire)
  assert.ok(m.exports && typeof m.exports.methods === 'object', 'SFC 选项加载失败')
  return m.exports
}

const opts = loadPanelOptions()

function makeInstance (over) {
  const inst = Object.assign({}, opts.data(), opts.methods, over || {})
  inst.documentId = inst.documentId || 'DOC-R2'
  inst.$set = function (o, k, v) { o[k] = v }
  inst.$emit = function () {}
  inst.$nextTick = function (fn) { fn() }
  inst.$refs = {}
  // TASK-CMP-READ-PERFORMANCE-04 §6.2：资产读取已走共享队列，夹具必须执行真实的 created
  // 装配（否则 this.queue 不存在，历史图片不会发出请求）。
  if (typeof opts.created === 'function') opts.created.call(inst)
  return inst
}

function deferred () {
  let resolve
  const p = new Promise(function (r) { resolve = r })
  p.resolve = resolve
  return p
}

async function flush () {
  await new Promise(function (r) { setTimeout(r, 0) })
  await new Promise(function (r) { setTimeout(r, 0) })
}

function versionView (valueId, versionNo) {
  return {
    ok: true,
    data: {
      valueId: valueId,
      versionNo: versionNo,
      schemaVersion: 'cmp-property-value-2',
      legacy: false,
      sourceAvailable: true,
      value: { items: [{ type: 'image', assetId: 'IM1' }] }
    }
  }
}

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

;(async () => {
  // ---------------- P1-1 反例：版本1图片在途时切到版本2，旧图片响应不得写入新视图
  await test('P1-1 late old-version image cannot overwrite newer version view', async function () {
    const inst = makeInstance()
    const dOld = deferred()                       // V1 的图片请求保持晚到
    cmpApi.handlers.getPropertyValue = function (docId, valueId) {
      return Promise.resolve(versionView(valueId, valueId === 'V1' ? 1 : 2))
    }
    cmpApi.handlers.getPropertyValueAsset = function (docId, valueId) {
      if (valueId === 'V1') return dOld
      return Promise.resolve({ ok: true, data: 'VERSION-2' })
    }
    const h1 = { valueId: 'V1', versionNo: 1 }
    const h2 = { valueId: 'V2', versionNo: 2 }
    await inst.showHistoryVersion(h1)             // 打开版本1：JSON 已应用，IM1 在途
    assert.strictEqual(inst.historyView.valueId, 'V1')
    await inst.showHistoryVersion(h2)             // 打开版本2：JSON+图片均先到
    await flush()
    assert.strictEqual(inst.historyView.versionNo, 2, 'shownVersion 应为 2')
    assert.strictEqual(inst.historyAssetUrls.IM1, 'blob:VERSION-2', '画面应为 VERSION-2')
    createdBlobs.length = 0

    dOld.resolve({ ok: true, data: 'VERSION-1' }) // 放行版本1的旧图片响应
    await flush()
    assert.strictEqual(inst.historyView.valueId, 'V2')
    assert.strictEqual(inst.historyAssetUrls.IM1, 'blob:VERSION-2',
      '旧版本晚到图片不得覆盖新版本视图（.cir2 反例）')
    assert.ok(!createdBlobs.includes('blob:VERSION-1'),
      '过期响应不得创建 object URL（防泄漏）')
    assert.ok(revokedBlobs.includes('blob:VERSION-2') === false,
      '新版本 URL 不得被撤销')
  })

  // ---------------- P1-1 对照：晚到的旧版本 JSON 也不得覆盖新版本视图
  await test('P1-1 late old-version JSON cannot revert history view', async function () {
    const inst = makeInstance()
    const dOld = deferred()                       // V1 的 JSON 晚到
    cmpApi.handlers.getPropertyValue = function (docId, valueId) {
      if (valueId === 'V1') return dOld
      return Promise.resolve(versionView(valueId, 2))
    }
    cmpApi.handlers.getPropertyValueAsset = function (docId, valueId) {
      return Promise.resolve({ ok: true, data: 'VERSION-' + (valueId === 'V1' ? 1 : 2) })
    }
    const p1 = inst.showHistoryVersion({ valueId: 'V1', versionNo: 1 })
    await flush()
    await inst.showHistoryVersion({ valueId: 'V2', versionNo: 2 })
    assert.strictEqual(inst.historyView.versionNo, 2)
    dOld.resolve(versionView('V1', 1))
    await p1
    await flush()
    assert.strictEqual(inst.historyView.valueId, 'V2',
      '旧版本晚到 JSON 不得回退当前视图')
    assert.strictEqual(inst.historyAssetUrls.IM1, 'blob:VERSION-2')
  })

  // ---------------- P1-1 正例：两个版本仍可分别查看，互不串图
  await test('P1-1 both versions remain viewable in order', async function () {
    const inst = makeInstance()
    cmpApi.handlers.getPropertyValue = function (docId, valueId) {
      return Promise.resolve(versionView(valueId, valueId === 'V1' ? 1 : 2))
    }
    cmpApi.handlers.getPropertyValueAsset = function (docId, valueId) {
      return Promise.resolve({
        ok: true,
        data: 'VERSION-' + (valueId === 'V1' ? 1 : 2)
      })
    }
    await inst.showHistoryVersion({ valueId: 'V1', versionNo: 1 })
    // §6.2：资产经共享队列异步结算，须等待队列落地（不是同一 tick 同步完成）
    await flush()
    assert.strictEqual(inst.historyView.valueId, 'V1')
    assert.strictEqual(inst.historyAssetUrls.IM1, 'blob:VERSION-1')
    await inst.showHistoryVersion({ valueId: 'V2', versionNo: 2 })
    await flush()
    assert.strictEqual(inst.historyView.valueId, 'V2')
    assert.strictEqual(inst.historyAssetUrls.IM1, 'blob:VERSION-2')
    // 新视图替换前旧 URL 必须释放（无泄漏）
    assert.ok(revokedBlobs.includes('blob:VERSION-1'), '切换版本必须释放旧 blob URL')
  })

  // ---------------- P1-1 切条目：旧条目在途历史图片响应失效
  await test('P1-1 item switch invalidates in-flight history image', async function () {
    const inst = makeInstance()
    const d = deferred()
    createdBlobs.length = 0
    revokedBlobs.length = 0
    cmpApi.handlers.getPropertyValue = function (docId, valueId) {
      return Promise.resolve(versionView(valueId, 1))
    }
    cmpApi.handlers.getPropertyValueAsset = function () { return d }
    cmpApi.handlers.listPropertyValues = function () {
      return Promise.resolve({ ok: true, data: [] })
    }
    await inst.showHistoryVersion({ valueId: 'V1', versionNo: 1 })
    const epochBefore = inst.historyEpoch
    inst.selectItem({ propertyId: 'CMP-REQ-0002' })   // 切换条目（旧图片仍在途）
    await flush()
    assert.ok(inst.historyEpoch > epochBefore, '切换条目必须换代')
    d.resolve({ ok: true, data: 'VERSION-1' })
    await flush()
    assert.ok(!inst.historyAssetUrls.IM1, '旧条目晚到图片不得写入新条目状态')
    assert.ok(!createdBlobs.includes('blob:VERSION-1'), '不得为过期响应创建 object URL')
  })

  // ---------------- P2-2 前端：来源对象读取失败必须明确提示不可回查
  await test('P2-2 asset read failure records explicit unavailable state', async function () {
    const inst = makeInstance()
    cmpApi.handlers.getPropertyValue = function (docId, valueId) {
      return Promise.resolve(versionView(valueId, 1))
    }
    cmpApi.handlers.getPropertyValueAsset = function () {
      return Promise.resolve({ ok: false, kind: 'CONFLICT', message: 'RESULT_UNAVAILABLE: 来源对象不可读' })
    }
    await inst.showHistoryVersion({ valueId: 'V1', versionNo: 1 })
    await flush()
    assert.ok(inst.historySourceError && inst.historySourceError.indexOf('不可回查') !== -1,
      '资产读取失败必须记录明确的不可回查提示，不得静默遮掩')
    assert.ok(/v-if="historySourceError"/.test(PANEL),
      '模板必须渲染 historySourceError 告警')
    // 换版本后旧错误必须清除
    cmpApi.handlers.getPropertyValueAsset = function () {
      return Promise.resolve({ ok: true, data: 'VERSION-2' })
    }
    await inst.showHistoryVersion({ valueId: 'V2', versionNo: 2 })
    await flush()
    assert.strictEqual(inst.historySourceError, '', '新版本不得残留旧版本错误')
  })

  // ---------------- 机制锚定：代次与身份核对必须真实存在（防实现回退）
  await test('P1-1 mechanism: epoch guard present in SFC', async function () {
    assert.ok(/historyEpoch \+= 1/.test(PANEL), '进入新版本/切条目必须换代')
    assert.ok(/epoch !== this\.historyEpoch/.test(PANEL),
      '历史图片响应落地前必须核对代次')
    assert.ok(/this\.historyView\.valueId !== valueId/.test(PANEL),
      '历史图片响应落地前必须核对当前 valueId')
    assert.ok(/sourceAvailable: view\.sourceAvailable !== false/.test(PANEL),
      '来源可用状态仍须按服务端结论呈现')
  })

  console.log('---')
  console.log('passed=' + passed + ' failures=' + failures)
  process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) {
  console.error('FATAL ' + (e && e.stack))
  process.exit(1)
})
