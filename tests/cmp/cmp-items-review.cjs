// 复核 .cir1 前端三项反例回归（P1-4 / P2-2 / P2-3 前端部分）。
// 纯逻辑驱动：真实 errors.js、真实 SFC 源码结构断言；不伪称浏览器渲染测试。
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const errors = require(path.resolve(__dirname, '../../src/api/cmp/errors'))

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

const PANEL = fs.readFileSync(
  path.resolve(__dirname, '../../src/views/cmp/components/RequirementPanel.vue'), 'utf8')
const VALUE_VIEW = fs.readFileSync(
  path.resolve(__dirname, '../../src/views/cmp/components/ValueItemsView.vue'), 'utf8')
const DETAIL = fs.readFileSync(
  path.resolve(__dirname, '../../src/views/cmp/detail.vue'), 'utf8')

;(async () => {
  // ---------------- P2-2：真实 409 形状必须解析出机器业务码

  await test('P2-2 real 409 message-prefixed code classified', async () => {
    const r = errors.classifyHttp({
      httpStatus: 409,
      businessCode: '409',
      message: 'RESULT_VERSION_CONFLICT: result changed'
    })
    assert.strictEqual(r.code, 'RESULT_VERSION_CONFLICT',
      '真实控制器响应形状必须带出机器码，否则版本冲突锁不触发')
  })

  await test('P2-2 numeric businessCode is not mistaken for machine code', async () => {
    const r = errors.classifyHttp({ httpStatus: 409, businessCode: '409', message: '冲突' })
    assert.strictEqual(r.code, 'CONFLICT', '纯数字码应回退为通用冲突')
  })

  await test('P2-2 legacy explicit businessCode still works', async () => {
    const r = errors.classifyHttp({
      httpStatus: 409, businessCode: 'RESULT_INTEGRITY', message: 'x'
    })
    assert.strictEqual(r.code, 'RESULT_INTEGRITY')
  })

  await test('P2-2 panel locks on RESULT_VERSION_CONFLICT', async () => {
    assert.ok(/res\.code === 'RESULT_VERSION_CONFLICT'/.test(PANEL),
      '面板必须以机器码触发版本冲突锁')
    assert.ok(/versionConflict = true/.test(PANEL))
    assert.ok(/this\.\$emit\('reload-structure'/.test(PANEL),
      '版本冲突后必须要求父页重载')
  })

  // ---------------- P1-4：切换条目后加载状态必须复位

  await test('P1-4 selectItem resets transient flags', async () => {
    assert.ok(/resetTransientState \(\)/.test(PANEL), '必须存在统一复位方法')
    assert.ok(/this\.previewInFlight = false/.test(PANEL))
    assert.ok(/this\.saveInFlight = false/.test(PANEL))
    assert.ok(/this\.historyLoading = false/.test(PANEL))
  })

  await test('P1-4 reset is called on item switch', async () => {
    const idx = PANEL.indexOf('selectItem (item)')
    assert.ok(idx > 0)
    const body = PANEL.slice(idx, idx + 900)
    assert.ok(/this\.resetTransientState\(\)/.test(body),
      'selectItem 必须复位状态，否则换条目后永久停留在“请求中”')
  })

  // ---------------- P2-3：预览图按身份取 + 来源回查事件

  await test('P2-3 preview images use identity-bound asset API', async () => {
    // TASK-CMP-READ-PERFORMANCE-04 §6.2：资产读取改为经**共享队列**发起，
    // 因此"必须用 getResultAsset 且带身份"的保护改为检查装配点：
    //   1) 面板的 loader 由 createCmpLoader 构造（其中 getResultAsset 按身份调用）；
    //   2) 预览/弹窗取图都必须以 ASSET_KIND.RESULT_IDENTITY 入队（键含完整身份）。
    // 行为验证见 cmp-asset-wiring.cjs「三条路径各自携带正确的身份参数」。
    assert.ok(/createCmpLoader\(cmpApi/.test(PANEL),
      '面板必须以生产 request 的 loader 构造共享队列')
    assert.ok(/ASSET_KIND\.RESULT_IDENTITY/.test(PANEL),
      '预览图片必须按结果身份入队，不得用最新资产')
    assert.ok(!/cmpApi\.getAsset\(this\.documentId, assetId\)/.test(PANEL),
      '不得残留按最新资产读取预览图的旧路径')
  })

  await test('P2-3 preview without identity refuses to load images', async () => {
    assert.ok(/预览缺少结果身份/.test(PANEL),
      '无身份时必须明确拒绝加载，而不是退回最新资产')
  })

  await test('P2-3 value view emits locate-source with page', async () => {
    assert.ok(/emits: \['locate-source'\]/.test(VALUE_VIEW))
    assert.ok(/\$emit\('locate-source',\s*\{ page: item\.page/.test(VALUE_VIEW),
      '必须携带页码交给父页打开原 PDF')
  })

  await test('P2-3 panel forwards locate-source to detail', async () => {
    assert.ok(/onLocateSource \(locator\)/.test(PANEL))
    assert.ok(/emits: \['reload-structure', 'locate-source'\]/.test(PANEL))
    assert.ok(/@locate-source="onPanelLocateSource"/.test(DETAIL),
      '详情页必须监听并打开原 PDF')
    assert.ok(/onPanelLocateSource \(locator\)/.test(DETAIL))
  })

  console.log(JSON.stringify({ passed, failures, realBrowser: false, realDatabase: false }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
