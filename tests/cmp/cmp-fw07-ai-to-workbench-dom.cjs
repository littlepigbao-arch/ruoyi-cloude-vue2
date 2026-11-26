// FW07/AC15 真实 DOM 点击链路（复核 BLOCKED 第 1 条整改）：
//   「AI 填充（工作台）」按钮 → 真实 click 事件 → detail.vue 真实处理函数
//   → 以 sourceCoverage=true 调 AI → 自动打开双树工作台并载入 AI 建议（未保存草稿）。
//
// 与既有套件的区别：不是直接调组件方法，而是把**真实 detail.vue 的方法**挂到真实 DOM
// 按钮上，用真实 click 事件驱动（迷你 DOM shim 见 tests/cmp/support/mini-dom.cjs）。
// 同时校验 detail.vue 模板里确实存在该绑定（防"方法写了但按钮没接"）。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const miniDom = require('./support/mini-dom.cjs')
miniDom.install()
const Vue = require(path.join(ROOT, 'node_modules/vue/dist/vue.common.dev.js'))
const fw = require(path.join(ROOT, 'src/api/cmp/fillWorkspace'))
const jobStatus = require(path.join(ROOT, 'src/api/cmp/jobStatus'))

let passed = 0
let failures = 0
const unhandled = []
process.on('unhandledRejection', function (e) {
  unhandled.push(e)
  failures++
  console.error('FAIL unhandledRejection: ' + (e && e.message))
})

async function test (name, fn) {
  try {
    await fn()
    passed++
    console.log('PASS ' + name)
  } catch (e) {
    failures++
    console.error('FAIL ' + name + ': ' + (e && e.message))
  }
}

// ---------------------------------------------------------------- 加载真实 SFC 脚本
function loadSfcOptions (relPath, stubs) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8')
  const sfc = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const code = sfc.slice(sfc.indexOf('<script>') + 8, sfc.lastIndexOf('</script>')) === '' ? sfc : sfc
  const script = code.slice(code.indexOf('<script>') + 8, code.lastIndexOf('</script>'))
  const m = { exports: null }
  const req = function (spec) {
    if (Object.prototype.hasOwnProperty.call(stubs, spec)) return stubs[spec]
    // 其余按真实模块加载（新路径解析到仓库）
    return require(path.join(ROOT, spec.replace(/^@\//, 'src/')))
  }
  new Function('module', 'require', script)(m, req)
  return m.exports
}

// ---------------------------------------------------------------- API 替身
function makeApi () {
  const calls = { catalog: 0, preview: [] }
  let previewImpl = null
  return {
    calls: calls,
    setPreview: function (fn) { previewImpl = fn },
    api: {
      getRequirementCatalog: function () {
        calls.catalog++
        return Promise.resolve({ ok: true, data: { catalogVersion: 'cmp-requirements-v1' } })
      },
      previewAiFill: function (documentId, payload) {
        calls.preview.push({ documentId: documentId, payload: payload })
        return previewImpl ? previewImpl(documentId, payload) : Promise.resolve({ ok: false })
      }
    }
  }
}

/** 冲刷微任务/宏任务 + Vue 渲染队列（handler 内有两段 await）。 */
async function flush () {
  await Vue.nextTick()
  await new Promise(function (r) { setTimeout(r, 0) })
  await Vue.nextTick()
  await new Promise(function (r) { setTimeout(r, 0) })
  await Vue.nextTick()
}

const IDENTITY = { cmpJobId: 'cmpj-1', jobId: 'job-1', attemptNo: 1, manifestSha256: 'a'.repeat(64) }

function previewResponse () {
  return {
    ok: true,
    data: {
      requestId: 'af-test-1',
      catalogVersion: 'cmp-requirements-v1',
      resultIdentity: {
        jobId: IDENTITY.jobId, attemptNo: IDENTITY.attemptNo, manifestSha256: IDENTITY.manifestSha256
      },
      entries: [
        { propertyId: 'CMP-G09', state: 'AI_FILLED', sectionIds: ['S012'], sectionNumbers: ['8.1'], reasonCode: 'CLEAR_TITLE_MATCH' },
        { propertyId: 'CMP-G08', state: 'AI_FILLED', sectionIds: ['S012'], sectionNumbers: ['8.1'], reasonCode: 'CLEAR_TITLE_MATCH', includeDescendants: false },
        { propertyId: 'CMP-G07', state: 'MANUAL_REQUIRED', sectionIds: [], reasonCode: 'AMBIGUOUS_TITLE' },
        { propertyId: 'CMP-REQ-0051', state: 'AI_FILLED', sectionIds: ['S019'], sectionNumbers: ['8.2'], reasonCode: 'CLEAR_TITLE_MATCH' }
      ],
      summary: { AI_FILLED: 2, MANUAL_REQUIRED: 1, SAVED: 0, MANUAL_DRAFT: 0 },
      rejections: []
    }
  }
}

/** 用真实 detail.vue 的 data/methods 建一个最小挂载组件（真实 click → 真实处理函数）。 */
function mountAiHarness (apiStub, extraData) {
  const opts = loadSfcOptions('src/views/cmp/detail.vue', {
    '@/api/cmp/request': apiStub,
    '@/api/cmp/state': require(path.join(ROOT, 'src/api/cmp/state')),
    '@/api/cmp/polling': require(path.join(ROOT, 'src/api/cmp/polling')),
    '@/api/cmp/jobStatus': require(path.join(ROOT, 'src/api/cmp/jobStatus')),
    '@/api/cmp/flightCoalesce': require(path.join(ROOT, 'src/api/cmp/flightCoalesce')),
    '@/api/cmp/assetQueue': require(path.join(ROOT, 'src/api/cmp/assetQueue')),
    '@/api/cmp/payload': require(path.join(ROOT, 'src/api/cmp/payload')),
    '@/api/cmp/range': require(path.join(ROOT, 'src/api/cmp/range')),
    '@/api/cmp/requirements': require(path.join(ROOT, 'src/api/cmp/requirements')),
    '@/api/cmp/sectionProjection': require(path.join(ROOT, 'src/api/cmp/sectionProjection')),
    '@/api/cmp/aiFill': require(path.join(ROOT, 'src/api/cmp/aiFill')),
    '@/api/cmp/fillWorkspace': fw,
    '@/api/cmp/errors': require(path.join(ROOT, 'src/api/cmp/errors')),
    './components/RequirementPanel': {},
    './components/ParseWarnings': {},
    './components/FillWorkbench': {}
  })
  const id = 'ai-harness-' + (extraData && extraData.tag ? extraData.tag : 'a')
  const mountEl = miniDom.createMount(id)
  const Comp = Vue.extend({
    // detail.vue 的 data() 读 this.$route.params.documentId（无 vue-router 时需自备）
    beforeCreate: function () {
      Object.defineProperty(this, '$route', {
        value: { params: { documentId: extraData && extraData.documentId ? extraData.documentId : 'DOC1' } },
        configurable: true
      })
    },
    template:
      '<div>' +
      '  <button id="ai-fill-wb" :disabled="!resultAvailableNow" @click="startWorkbenchAiFill">AI 填充（工作台）</button>' +
      '  <span v-if="fillWorkbenchVisible" id="wb-open">workbench</span>' +
      '  <span v-if="fillAiNotice" id="ai-notice">{{ fillAiNotice }}</span>' +
      '</div>',
    data: function () {
      const d = opts.data.call(this)
      const docId = extraData && extraData.documentId ? extraData.documentId : 'DOC1'
      d.documentId = docId
      d.resultIdentity = IDENTITY
      // 生产形状的任务行 + 与之一致的 AVAILABLE 核验结论（resultAvailableNow 依赖两者）
      d.latestJob = {
        documentId: docId,
        cmpJobId: 'cmpj-1',
        nativeState: 'SUCCEEDED',
        resultRef: { jobId: IDENTITY.jobId, attemptNo: IDENTITY.attemptNo },
        publishedManifestSha256: IDENTITY.manifestSha256
      }
      d.verification = { state: 'AVAILABLE', key: jobStatus.identityKey(jobStatus.resultIdentityOf(d.latestJob)) }
      return d
    },
    computed: {
      // 真实计算属性：核验结论必须仍是当前任务身份的，才算"结果可用"
      resultAvailableNow: opts.computed.resultAvailableNow,
      verificationStillValid: opts.computed.verificationStillValid
    },
    methods: {
      startWorkbenchAiFill: opts.methods.startWorkbenchAiFill,
      // 真实任务换代处理：新 cmpJobId → 立即作废旧核验结论
      onJobUpdated: opts.methods.onJobUpdated,
      invalidateVerification: opts.methods.invalidateVerification,
      ensureVerified: function () {}
    }
  })
  const vm = new Comp()
  vm.$mount('#' + id)
  // Vue 挂载会**替换**目标元素：查询必须从 vm.$el（渲染根）出发
  return { vm: vm, mountEl: mountEl, root: vm.$el }
}

// ---------------------------------------------------------------- 用例

async function main () {
  // 0) 模板接线：按钮确实绑定了该方法、工作台确实接收 ai-draft（防"方法存在但没接"）
  await test('detail.vue 模板真实绑定 AI→工作台（不是只写了方法）', function () {
    const text = fs.readFileSync(path.join(ROOT, 'src/views/cmp/detail.vue'), 'utf8')
    assert.ok(/@click="startWorkbenchAiFill"/.test(text), '按钮必须通过 @click 绑定 startWorkbenchAiFill')
    assert.ok(/:ai-draft="fillAiDraft"/.test(text), '工作台必须接收 :ai-draft')
    assert.ok(/:loading="fillAiRunning"/.test(text), '按钮必须有在途状态（防重复点击）')
  })

  // 1) 真实 click → 以 sourceCoverage=true 请求 → 自动打开工作台
  await test('真实 click 触发 AI 填充：sourceCoverage=true 且自动打开工作台', async function () {
    const stub = makeApi()
    stub.setPreview(function () { return Promise.resolve(previewResponse()) })
    const h = mountAiHarness(stub.api, { tag: 'b' })
    const btn = h.root.querySelector('#ai-fill-wb')
    assert.ok(btn, '按钮必须真实存在于 DOM（本次挂载点内）')
    btn.click()                                   // ← 真实 DOM 事件
    await flush()
    assert.strictEqual(stub.calls.preview.length, 1, '应发起一次 AI 预览')
    const payload = stub.calls.preview[0].payload
    assert.strictEqual(payload.sourceCoverage, true, '必须显式传 sourceCoverage=true（工作台模式）')
    assert.strictEqual(payload.catalogVersion, 'cmp-requirements-v1')
    assert.strictEqual(payload.resultIdentity.jobId, IDENTITY.jobId)
    assert.strictEqual(h.vm.fillWorkbenchVisible, true, 'AI 填充成功后必须自动打开双树工作台')
    assert.ok(h.vm.fillAiDraft && h.vm.fillAiDraft.requestId === 'af-test-1', '必须把 AI 建议交给工作台')
    await Vue.nextTick()
    assert.ok(h.root.querySelector('#wb-open'), 'DOM 上必须出现工作台（v-if 已生效）')
  })

  // 2) 迟到响应：文档已切换 → 不得打开工作台
  await test('迟到响应（文档已切换）不得打开工作台', async function () {
    const stub = makeApi()
    let resolvePreview
    stub.setPreview(function () { return new Promise(function (r) { resolvePreview = r }) })
    const h = mountAiHarness(stub.api, { tag: 'c' })
    h.root.querySelector('#ai-fill-wb').click()
    await flush()                                 // 等目录返回、AI 请求已发出
    assert.strictEqual(typeof resolvePreview, 'function', 'AI 请求必须已发出')
    h.vm.documentId = 'DOC2'                      // 期间切了文档
    resolvePreview(previewResponse())
    await flush()
    assert.strictEqual(h.vm.fillWorkbenchVisible, false, '旧文档的响应不得打开工作台')
    assert.strictEqual(h.vm.fillAiDraft, null)
  })

  // 3) 身份换代：响应身份与发起时不一致 → 丢弃并提示
  await test('响应身份不一致必须丢弃并提示', async function () {
    const stub = makeApi()
    const bad = previewResponse()
    bad.data.resultIdentity.manifestSha256 = 'b'.repeat(64)
    stub.setPreview(function () { return Promise.resolve(bad) })
    const h = mountAiHarness(stub.api, { tag: 'd' })
    h.root.querySelector('#ai-fill-wb').click()
    await flush()
    assert.strictEqual(h.vm.fillWorkbenchVisible, false, '身份不一致不得打开工作台')
    assert.ok(/版本已变化|不一致/.test(h.vm.fillAiNotice), '必须有明确提示，实得：' + h.vm.fillAiNotice)
  })

  // 3b) **同文档换版**：请求期间结果身份被替换 → 旧响应不得打开工作台（复核 BLOCKED 第 1 条）
  await test('同文档换版：旧 AI 响应不得打开工作台', async function () {
    const stub = makeApi()
    let resolvePreview
    stub.setPreview(function () { return new Promise(function (r) { resolvePreview = r }) })
    const h = mountAiHarness(stub.api, { tag: 'd2' })
    h.root.querySelector('#ai-fill-wb').click()
    await flush()
    assert.strictEqual(typeof resolvePreview, 'function', 'AI 请求必须已发出')
    // 文档未变，但结果身份换代（重新解析/重新发布）
    h.vm.resultIdentity = {
      cmpJobId: 'cmpj-1', jobId: 'job-1', attemptNo: 2, manifestSha256: 'c'.repeat(64)
    }
    resolvePreview(previewResponse())          // 旧身份（attemptNo=1）的响应
    await flush()
    assert.strictEqual(h.vm.fillWorkbenchVisible, false, '同文档换版后旧响应不得打开工作台')
    assert.strictEqual(h.vm.fillAiDraft, null, '旧身份建议不得写入 fillAiDraft')
    assert.ok(/版本已变化/.test(h.vm.fillAiNotice), '必须明确提示，实得：' + h.vm.fillAiNotice)
  })

  // 3c) **新解析任务已启动、结构未换版**：走真实 onJobUpdated → 旧响应不得打开工作台
  //     （复核 BLOCKED 第四轮：此时 resultIdentity 仍是上一版，只比身份会漏判）
  await test('新任务 RUNNING（结构未换版）时旧 AI 响应不得打开工作台', async function () {
    const stub = makeApi()
    let resolvePreview
    stub.setPreview(function () { return new Promise(function (r) { resolvePreview = r }) })
    const h = mountAiHarness(stub.api, { tag: 'd3' })
    h.root.querySelector('#ai-fill-wb').click()
    await flush()
    assert.strictEqual(typeof resolvePreview, 'function', 'AI 请求必须已发出')
    // 真实换代路径：新的 RUNNING 任务 → 旧核验结论作废（resultIdentity 尚未换）
    h.vm.onJobUpdated({
      documentId: h.vm.documentId,
      cmpJobId: 'cmpj-2',
      nativeState: 'RUNNING'
    })
    assert.strictEqual(h.vm.resultAvailableNow, false, '新任务 RUNNING 时结果区必须关闭')
    assert.strictEqual(h.vm.resultIdentity.jobId, IDENTITY.jobId, '前提：结构身份尚未换版')
    resolvePreview(previewResponse())          // 上一版的响应
    await flush()
    assert.strictEqual(h.vm.fillWorkbenchVisible, false, '新任务已启动时旧响应不得打开工作台')
    assert.strictEqual(h.vm.fillAiDraft, null, '旧响应不得写入 fillAiDraft')
    assert.ok(/任务|核验/.test(h.vm.fillAiNotice), '必须提示任务/核验状态变化，实得：' + h.vm.fillAiNotice)
  })

  // 4) AI 不可用：保留人工入口（提示但不打开工作台，也不抛错）
  await test('AI 未生成时给出提示且不打开工作台', async function () {
    const stub = makeApi()
    stub.setPreview(function () { return Promise.resolve({ ok: false, error: { code: 'AI_FILL' } }) })
    const h = mountAiHarness(stub.api, { tag: 'e' })
    h.root.querySelector('#ai-fill-wb').click()
    await flush()
    assert.strictEqual(h.vm.fillWorkbenchVisible, false)
    assert.ok(h.vm.fillAiNotice.length > 0, '必须提示失败原因')
  })

  // 5) 工作台侧：AI 建议转成未保存草稿（不覆盖已保存值/人工修改）
  await test('工作台把 AI_FILLED 建议转成未保存草稿，跳过已保存与人工已修改', function () {
    const wbOpts = loadSfcOptions('src/views/cmp/components/FillWorkbench.vue', {
      '@/api/cmp/request': {},
      '@/api/cmp/assetQueue': require(path.join(ROOT, 'src/api/cmp/assetQueue')),
      '@/api/cmp/errors': require(path.join(ROOT, 'src/api/cmp/errors')),
      './FwBlockList': {}
    })
    const workspace = {
      resultIdentity: IDENTITY,
      formalTree: [
        { propertyId: 'CMP-G09', targetKind: 'GROUP', fillable: true, labelZh: 'A.8',
          versionNo: 2, valueId: 9, cleared: false, stale: false,
          selection: { sectionIds: ['S010'], includeDescendants: true }, children: [] },
        { propertyId: 'CMP-G08', targetKind: 'GROUP', fillable: true, labelZh: 'A.7',
          versionNo: null, valueId: null, cleared: false, stale: false, selection: null, children: [] },
        { propertyId: 'CMP-G07', targetKind: 'GROUP', fillable: true, labelZh: 'A.6',
          versionNo: null, valueId: null, cleared: false, stale: false, selection: null, children: [] }
      ]
    }
    const vm = new Vue({
      data: function () {
        const d = wbOpts.data.call()
        d.workspace = workspace
        d.aiDraft = previewResponse().data
        return d
      },
      computed: {
        savedAssoc: function () { return fw.associationsFromWorkspace(this.workspace) }
      },
      methods: { consumeAiDraftIfPending: wbOpts.methods.consumeAiDraftIfPending }
    })
    vm.consumeAiDraftIfPending()
    // 保护优先：CMP-G09 已有正式值（versionNo=2）→ AI 建议**不得**覆盖已保存内容
    assert.strictEqual(vm.localAssoc['CMP-G09'], undefined, '已保存目标不得被 AI 建议覆盖')
    // 未保存的大类 → 落成草稿
    const leaf = vm.localAssoc['CMP-G08']
    assert.ok(leaf && leaf.touched === true, '大类建议必须落成 touched 草稿')
    assert.deepStrictEqual(leaf.sectionIds, ['S012'])
    assert.strictEqual(leaf.cleared, false)
    assert.strictEqual(leaf.includeDescendants, false, '同名裁剪后的精确章节列表不得再展开后代')
    assert.strictEqual(vm.localAssoc['CMP-G07'], undefined, 'MANUAL_REQUIRED 不是建议，不得写草稿')
    // V1.1：即使 AI 给出小类 ID，也不得落成草稿（小类不是写入目标）
    assert.strictEqual(vm.localAssoc['CMP-REQ-0051'], undefined, '小类建议必须被跳过')
    assert.ok(/已载入草稿/.test(vm.aiNotice), '必须有载入提示，实得：' + vm.aiNotice)
    assert.ok(/跳过 2 条/.test(vm.aiNotice), '必须说明跳过了已保存目标，实得：' + vm.aiNotice)
    // 同一份建议重复调用不得重复覆盖（幂等）
    const snapshot = JSON.stringify(vm.localAssoc)
    vm.consumeAiDraftIfPending()
    assert.strictEqual(JSON.stringify(vm.localAssoc), snapshot, '同一份建议只能套用一次')
  })

  await test('工作台叉号同步关闭状态，并保留未保存草稿的确认拦截', async function () {
    const workbenchPath = 'src/views/cmp/components/FillWorkbench.vue'
    const workbench = loadSfcOptions(workbenchPath, {
      '@/api/cmp/request': {},
      './FwBlockList': {}
    })
    const dialogTag = fs.readFileSync(path.join(ROOT, workbenchPath), 'utf8').match(/<el-dialog\b[^>]*>/)[0]
    const addEventListener = window.addEventListener
    window.addEventListener = addEventListener || function () {}
    let dialogMethods
    try {
      const elementDialog = require('element-ui/lib/dialog')
      dialogMethods = (elementDialog.default || elementDialog).methods
    } finally {
      window.addEventListener = addEventListener
    }
    let confirmed = false
    let prompts = 0
    const vm = new Vue({
      data: function () { return { visible: true, hasUnsavedDrafts: false } },
      template: '<div><workbench :visible.sync="visible" :has-unsaved-drafts="hasUnsavedDrafts" /></div>',
      components: {
        workbench: {
          props: ['visible', 'hasUnsavedDrafts'],
          template: dialogTag + '</el-dialog>',
          methods: {
            handleClose: workbench.methods.handleClose,
            $confirm: function () {
              prompts++
              return confirmed ? Promise.resolve() : Promise.reject(new Error('cancel'))
            }
          },
          components: {
            'el-dialog': {
              props: ['visible', 'beforeClose'],
              template: '<button v-if="visible" @click="handleClose">关闭</button>',
              methods: { handleClose: dialogMethods.handleClose, hide: dialogMethods.hide }
            }
          }
        }
      }
    }).$mount()
    try {
      vm.$el.querySelector('button').click()
      await flush()
      assert.strictEqual(vm.visible, false, '叉号应把关闭状态同步给详情页')
      assert.strictEqual(prompts, 0)

      vm.visible = true
      vm.hasUnsavedDrafts = true
      await Vue.nextTick()
      vm.$el.querySelector('button').click()
      await flush()
      assert.strictEqual(vm.visible, true, '取消确认应保持工作台打开')

      confirmed = true
      vm.$el.querySelector('button').click()
      await flush()
      assert.strictEqual(vm.visible, false, '确认后应同步关闭状态')
      assert.strictEqual(prompts, 2)
    } finally {
      vm.$destroy()
    }
  })

  await new Promise(function (r) { setTimeout(r, 10) })
  if (unhandled.length) {
    failures += 0      // 已在监听器里计入
    console.error('unhandled rejections: ' + unhandled.length)
  }
  console.log('SUITE_COMPLETED cases=' + (passed + failures) + ' passed=' + passed + ' failures=' + failures +
    ' unhandled=' + unhandled.length)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(function (e) {
  console.error('SUITE_CRASHED: ' + (e && e.stack))
  process.exit(1)
})
