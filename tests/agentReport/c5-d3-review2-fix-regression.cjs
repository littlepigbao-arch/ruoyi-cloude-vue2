'use strict'
// C5-D3 复审整改（3×P1 + 1×P2 + 2 收口）回归（失败先行；复审反例即测试用例）。
// 红线史实（D3 复审）：批次运行期全屏 persist-mask（z-index 4000）盖住 AI 助手面板（容器 z-index 2000），
//   取消按钮在执行期间被遮罩挡住，用户无法点击取消（既有 A6 用例直接调协调器，未覆盖用户点击路径）；
//   DISPATCHED（租约有效、服务端未隔离的在途批次）被核实编排误归为 PLANNED 并显示"未落盘"；
//   全部 Sheet 本地已 COMPLETED 但最终计划查询失败（终态收敛失败）时核实入口被隐藏、编排抛
//   BATCH_RECOVERY_INVALID，恢复被卡死；核实接纳后面板仍停留在 failed 相位与旧汇总计数；
//   回执文案"首次回执未送达"丢失"服务端可能已保存"语义；D3 冻结记录缺失（文档项，随交付补记）。
// 覆盖（新）：
//   E1  [DOM] 批次运行期间 AI 面板容器（ai-chat-panel 根，真实结构类 ai-chat-wrapper）内联 z-index 抬升到
//       遮罩（.persist-mask 样式表 z-index 4000）之上（4001），用户可点击取消；非批次持久任务窗口不抬升
//       （遮罩继续覆盖面板，编辑/保存保护不变）
//   E2  [DOM] 用户点击路径：挂载 AgentTaskPanel，对"停止派发并取消计划"按钮执行真实 DOM click
//       （dispatchEvent）→ 经 el-button 桥接触发 cancelBatchRun → 协调器 requestCancel 恰一次；
//       按钮在执行期间可用（不 disabled）；执行期间核实入口不渲染
//   E3  DISPATCHED 反例：merge 分类必须把任一 DISPATCHED 批次（无 UNKNOWN、非 complete）归为
//       VERIFY_REQUIRED（在途待核实），消息给出中性在途措辞且绝不标注"未落盘"；保护保持
//   E4a 计划级重查模式（成功）：全部 Sheet 本地 COMPLETED + 无待核实 Sheet → 编排不再抛
//       BATCH_RECOVERY_INVALID，改为核实全部 effect Sheet（取服务端事实与最终检查点）→ getBatchPlan
//       计划级收敛核查 → 既有接纳路径（reload+版本核对）释放保护
//   E4b 计划级重查模式（失败）：getBatchPlan 再失败 → 如实报错（不吞错、不假完成），保护保持，无接纳
//   E4c 面板核实入口扩展：phase=failed 且全部 Sheet 本地 COMPLETED（计划级收敛未确认）→ 入口可见；
//       重查失败后入口仍可用（可重试），保护保持
//   E5  核实接纳后同步面板：phase failed→completed、汇总计数 3/4→4/4（逐 Sheet 已全 COMPLETED），
//       保护释放；核实入口随 completed 收起
//   E6  回执文案："首次回执响应未收到（服务端可能已保存），且工作区已失效"——保留服务端可能已保存语义，
//       不再用"未送达"断言
// E1/E2 为 DOM 级测试：使用本项目自带 Vue（完整编译构建）+ 最小 DOM 垫片（无 jsdom/无浏览器），
// 真实挂载组件模板并对取消按钮派发原生 click 事件；既有"直接调协调器"用例（c5-d3 A6）保持不变。
// 无后端/无网络。
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const dir = path.join(root, 'src/views/application/agentReport')

// ---------- 极简 DOM 垫片（仅覆盖本项目模板挂载/补丁/事件所需的最小面） ----------
// Vue style 模块经 `name in document.createElement('div').style` 探测属性名（缺探测属性会得到
// undefined 键），垫片预置本项目模板用到的标准 camelCase 属性。
const SHIM_STYLE_PROPS = { display: '', zIndex: '', position: '', top: '', left: '', right: '', bottom: '', width: '', height: '', opacity: '', transform: '', visibility: '', overflow: '' }
const shimStyle = () => Object.assign({ setProperty() {}, removeProperty() {}, cssText: '' }, SHIM_STYLE_PROPS)

class ShimNode {
  constructor(nodeType, name) {
    this.nodeType = nodeType
    if (nodeType === 1) this.tagName = String(name).toLowerCase()
    if (nodeType === 3 || nodeType === 8) this.data = String(name == null ? '' : name)
    this.childNodes = []
    this.parentNode = null
    this.attrs = {}
    this.style = shimStyle()
    this._listeners = {}
    this._classes = []
  }
  get className() { return this._classes.join(' ') }
  set className(v) { this._classes = String(v || '').split(/\s+/).filter(Boolean) }
  get classList() {
    const self = this
    return {
      add(...names) { for (const n of names) if (n && !self._classes.includes(n)) self._classes.push(n) },
      remove(...names) { self._classes = self._classes.filter(c => names.indexOf(c) < 0) },
      contains(n) { return self._classes.includes(n) }
    }
  }
  get firstChild() { return this.childNodes[0] || null }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null }
  get nextSibling() {
    if (!this.parentNode) return null
    const sibs = this.parentNode.childNodes, i = sibs.indexOf(this)
    return i >= 0 && i + 1 < sibs.length ? sibs[i + 1] : null
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore(child, ref) {
    if (!ref || ref.parentNode !== this) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child)
    if (i >= 0) { this.childNodes.splice(i, 1); child.parentNode = null }
    return child
  }
  // Vue 2.6 class 模块经 setAttribute('class', cls) 写类（非 classList），此处同步 _classes/className
  setAttribute(name, value) {
    const key = String(name)
    this.attrs[key] = String(value)
    if (key === 'class') this._classes = String(value).split(/\s+/).filter(Boolean)
  }
  removeAttribute(name) {
    const key = String(name)
    delete this.attrs[key]
    if (key === 'class') this._classes = []
  }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, String(name)) ? this.attrs[String(name)] : null }
  addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn) }
  removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter(f => f !== fn) }
  // Vue 运行时编译器经隐藏 <div> 解码 HTML 实体（decoder.innerHTML = s; 读取 decoder.textContent）。
  // 垫片按最小实体表复刻该解码（无实体时原样返回），否则所有模板文本都会被解码成空串。
  set innerHTML(v) {
    const raw = String(v == null ? '' : v)
    this._innerHTML = raw
    const decoded = raw
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[n]))
    this.childNodes = []
    if (decoded) { const t = new ShimNode(3, decoded); t.parentNode = this; this.childNodes.push(t) }
  }
  get innerHTML() { return this._innerHTML || '' }
  // 与浏览器一致：disabled 表单控件不派发 click（可用于断言"危险控件确被禁用"）。
  dispatchEvent(evt) {
    const type = typeof evt === 'string' ? evt : evt.type
    if (this.attrs.disabled != null && this.attrs.disabled !== 'false') return false
    const event = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, detail: 0 }
    for (const fn of (this._listeners[type] || []).slice()) fn(event)
    return true
  }
}
Object.defineProperty(ShimNode.prototype, 'textContent', {
  get() {
    if (this.nodeType === 3) return this.data
    return this.childNodes.map(c => (c.nodeType === 3 ? c.data : c.textContent)).join('')
  },
  set(v) {
    if (this.nodeType === 3) { this.data = String(v); return }
    this.childNodes.forEach(c => { c.parentNode = null })
    this.childNodes = []
    if (v !== '' && v != null) { const t = new ShimNode(3, String(v)); t.parentNode = this; this.childNodes.push(t) }
  }
})
const shimBody = new ShimNode(1, 'body')
const shimDocument = {
  createElement: tag => new ShimNode(1, tag),
  createElementNS: () => new ShimNode(1, 'svg'),
  createTextNode: t => new ShimNode(3, t),
  createComment: t => new ShimNode(8, t),
  createDocumentFragment: () => new ShimNode(11, '#document-fragment'),
  body: shimBody,
  documentElement: new ShimNode(1, 'html'),
  addEventListener() {}, removeEventListener() {},
  activeElement: null,
  querySelector: () => null, querySelectorAll: () => []
}
// 必须在 require Vue（完整编译构建）之前挂到全局：Vue 以 inBrowser/window.navigator 探测环境。
global.document = shimDocument
// UA 带 msie 9.0：Vue 据此走 hasTransition=false 的 IE9 降级路径，<transition> 的 enter/leave
// 定时器机制整体旁路（DOM 插入/移除同步完成），测试断言与过渡回调零竞态。
global.window = {
  navigator: { userAgent: 'c5-d3-review2-dom-shim (compatible; msie 9.0)' },
  document: shimDocument,
  setTimeout, clearTimeout, setInterval, clearInterval,
  getComputedStyle: () => ({ transitionDuration: '0s', transitionDelay: '0s', animationDuration: '0s', animationDelay: '0s', transitionProperty: 'all', animationName: 'none', getPropertyValue: () => '0s' }),
  addEventListener() {}, removeEventListener() {}
}
try { global.navigator = global.window.navigator } catch (e) { /* Node ≥21 的 global.navigator 只读，Vue 只读 window.navigator */ }
// 完整构建（含模板编译器；package.json main 为 runtime-only，无编译器）。
const Vue = require(path.join(root, 'node_modules/vue/dist/vue.common.dev.js'))
Vue.config.productionTip = false

// ---------- 通用 Element 组件垫片 ----------
const ElButtonStub = {
  props: ['disabled', 'loading', 'type', 'size', 'icon', 'plain'],
  template: '<button type="button" :disabled="disabled || loading" @click="handleClick"><slot></slot></button>',
  methods: { handleClick(e) { this.$emit('click', e) } }
}
const ElDialogStub = {
  props: ['visible', 'title', 'width', 'appendToBody'],
  template: '<div class="shim-el-dialog" v-if="visible"><slot></slot><slot name="footer"></slot></div>'
}
const genericStub = name => ({ props: ['value', 'visible', 'disabled', 'loading'], template: '<div class="shim-' + name + '"><slot></slot></div>' })
for (const name of ['el-alert', 'el-col', 'el-form', 'el-form-item', 'el-input', 'el-input-number', 'el-option',
  'el-progress', 'el-radio', 'el-row', 'el-select', 'el-switch', 'el-checkbox', 'el-table', 'el-table-column', 'el-tag', 'el-upload']) {
  Vue.component(name, genericStub(name))
}
Vue.component('el-button', ElButtonStub)
Vue.component('el-dialog', ElDialogStub)
Vue.component('right-toolbar', genericStub('right-toolbar'))

let failures = 0, passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.stack) }
}

// ---------- 模块装载器（c5-d3 同款：setTimeout 丢弃回调，setInterval 记录供行为取证） ----------
let agentApi = {}, datasetApi = {}
const intervals = []
const cache = new Map()
function load(file) {
  if (cache.has(file)) return cache.get(file)
  let src = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.vue')) src = src.match(/<script>([\s\S]*?)<\/script>/)[1]
  const module = { exports: {} }
  cache.set(file, module)
  const code = babel.transformSync(src, { configFile: false, babelrc: false, plugins: [plugin] }).code
  vm.runInNewContext(code, {
    module, exports: module.exports, console, performance, Blob, process,
    sessionStorage: { setItem() {}, getItem() { return null }, removeItem() {} },
    setTimeout: () => 0, clearTimeout: () => {},
    setInterval: (fn, delay) => { intervals.push({ fn, delay }); return intervals.length },
    clearInterval: () => {},
    require: name => {
      if (name === '@/api/ai/agent') return new Proxy({}, { get: (_, k) => agentApi[k] })
      if (name === '@/api/ai/dataset') return new Proxy({}, { get: (_, k) => datasetApi[k] })
      if (name.includes('controlled-write-executor')) return { createOrResolveControlledRun: async () => ({}) }
      if (name === 'axios' || name === '@/utils/auth') return agentJsRequire(name)
      if (name.startsWith('.')) {
        const target = path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.js'))
        if (target.endsWith('.vue')) return {}
        return load(target)
      }
      return {}
    }
  }, { filename: file })
  cache.set(file, module.exports)
  return module.exports
}
let httpCalls = [], httpHandlers = []
function agentJsRequire(name) {
  if (name === '@/utils/auth') return { getToken: () => 'token-x' }
  return { create: () => ({ request: async config => {
    httpCalls.push(config)
    if (!httpHandlers.length) throw Object.assign(new Error('no http handler'), { isAxiosError: true })
    const handler = httpHandlers.shift()
    return handler(config)
  } }) }
}

const indexFile = path.join(dir, 'index.vue')
const executorFile = path.join(dir, 'batch-write-executor.js')
const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const indexSource = fs.readFileSync(indexFile, 'utf8')
const panelSource = fs.readFileSync(panelFile, 'utf8')
const vueTemplate = src => src.slice(src.indexOf('<template>') + '<template>'.length, src.lastIndexOf('</template>'))

// ---------- 夹具：后端 D1 契约真实形状（与 c5-d3 同源） ----------
const REQ_BASE = { transportVersion: 2, requestId: 'req-plan-1', workbookId: 10, branchId: 100,
  expectedDraftVersion: 3, expectedBranchVersion: 12, loadedRevision: 'hash-base', overwrite: 'confirmed' }
function sheetEntry(i, rows, cols) {
  const values = []
  for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < cols; c++) row.push('v' + i + '-' + r + '-' + c); values.push(row) }
  return { sheetId: 'sheet-' + i, startRow: i, startColumn: 0, values }
}
function planRequest(sheets) { return Object.assign({}, REQ_BASE, { sheets }) }
function progressView(runId, effectId, opts) {
  const over = opts || {}
  const total = over.totalBatches == null ? 2 : over.totalBatches
  const persisted = over.persistedCount == null ? 0 : over.persistedCount
  return { runId, effectId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, status: over.status || 'EXECUTING',
    batchContractVersion: 1, totalBatches: total, effectStatus: over.effectStatus || 'CLAIMED',
    batches: over.batches || [], persistedCount: persisted, actualProgress: total ? Math.floor(persisted * 100 / total) : 0,
    nextBatchIndex: over.nextBatchIndex == null ? persisted : over.nextBatchIndex,
    journalRule: '未物化批次仅显示检查点已保存，不渲染完成或可回滚状态',
    checkpoint: { state: 'SAVED', batchIndex: over.checkpointBatchIndex == null ? persisted - 1 : over.checkpointBatchIndex,
      savedDraftVersion: over.savedDraftVersion == null ? 3 + persisted : over.savedDraftVersion,
      contentHash: over.contentHash == null ? 'hash-' + persisted : over.contentHash } }
}
function reconcileView(runId, effectId, opts) {
  return Object.assign(progressView(runId, effectId, opts), { reconciledBy: { basis: 'server-verified-draft-hash', clientDeclarationsAccepted: false } })
}
function batchRow(index, status, journal) {
  const row = { batchId: 'batch-' + index, batchIndex: index, chunkRef: 'chunk-' + index, chunkRows: 2, verificationSpecId: 'vs-' + index, status }
  if (status === 'PERSISTED') { row.journal = 'BATCH_PERSISTED'; row.journalText = '批次已物化并核实' }
  else { row.journal = journal || 'CHECKPOINT_SAVED'; row.journalText = '检查点已保存' }
  return row
}
function workspaceStub() {
  const calls = { applyControlled: [], reload: [], lock: [], probe: [], prepare: [] }
  const reloadAccepted = []
  let accepted = { draftVersion: 3, branchVersion: 12, loadedRevision: 'hash-base' }
  const ws = {
    calls,
    lock: v => calls.lock.push(v),
    captureAuthorization: () => { calls.probe.push(1); return { identity: { workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId },
      loadedRevision: accepted.loadedRevision, draftVersion: accepted.draftVersion, branchVersion: accepted.branchVersion,
      fingerprint: 'fp', activeSheetId: 'sheet-0', writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }] } },
    prepare: async authorization => { calls.prepare.push(authorization); return { branchId: REQ_BASE.branchId, draftVersion: 3,
      branchVersion: 12, loadedRevision: 'hash-base', revision: 'rev', snapshot: {}, activeSheetId: 'sheet-0', writeScopes: authorization.writeScopes } },
    applyControlled: async manifest => { calls.applyControlled.push(manifest); return { ok: true,
      cells: (manifest.cells || []).map(c => ({ sheetId: c.sheetId, row: c.row, column: c.column, value: c.value, formula: '' })) } },
    reload: async (isCurrent, options) => { calls.reload.push({ options, isCurrentResult: typeof isCurrent === 'function' ? isCurrent() : null })
      if (reloadAccepted.length) accepted = reloadAccepted.shift()
      return { draftVersion: accepted.draftVersion, loadedRevision: accepted.loadedRevision } },
    expectAccepted(draftVersion, loadedRevision) { reloadAccepted.push({ draftVersion, loadedRevision }) },
    setAccepted(v) { accepted = Object.assign({}, accepted, v) }
  }
  return ws
}
function apiStub() {
  const calls = [], queues = {}
  for (const name of ['registerBatchPlan', 'resolveBatchPlanCreation', 'getBatchPlan', 'continueBatchPlanSheet',
    'cancelBatchPlan', 'claimBatch', 'submitBatchReceipt', 'getAgent', 'agentRequest']) queues[name] = []
  const make = name => (...args) => {
    calls.push({ method: name, args })
    const q = queues[name]
    if (!q.length) return Promise.reject(new Error('unexpected api call: ' + name))
    const next = q.shift()
    return typeof next === 'function' ? next(args) : Promise.resolve(next)
  }
  const api = { registerBatchPlan: make('registerBatchPlan'), resolveBatchPlanCreation: make('resolveBatchPlanCreation'),
    getBatchPlan: make('getBatchPlan'), continueBatchPlanSheet: make('continueBatchPlanSheet'),
    cancelBatchPlan: make('cancelBatchPlan'), claimBatch: make('claimBatch'), submitBatchReceipt: make('submitBatchReceipt'),
    getAgent: make('getAgent'), agentRequest: make('agentRequest') }
  return { api, calls, queues }
}
const unknownTransport = message => Object.assign(new Error(message || 'network unreachable'), { hasServerResponse: false, transportUnknown: true })
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }
// 渲染等待：nextTick 刷新渲染后，再用一次短宏任务泵等待 <transition> 的真实定时器回调
// （rAF 回退 setTimeout / whenTransitionEnds setTimeout(1)）全部收敛，保证断言与过渡回调无竞态。
const nextFrameTick = async () => { await Vue.nextTick(); await Vue.nextTick(); await flush(); await new Promise(resolve => setTimeout(resolve, 30)); await flush() }

function indexPage() {
  const c = load(indexFile).default
  const p = c.data()
  for (const [k, v] of Object.entries(c.methods)) p[k] = v.bind(p)
  p.errors = []
  p.$modal = { msgError: e => p.errors.push(String(e)), msgWarning() {}, msgSuccess() {} }
  p.nextUiFrame = async () => {}
  return p
}
function panel(overrides) {
  const component = load(panelFile).default
  const p = new Vue({
    data: () => ({ ...component.data(), workbookId: 10, workspace: null }),
    methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
  })
  Object.assign(p, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, resultWritesEnabled: false, useAgent: false, run: null, syncRequired: false }, overrides || {})
  const ws = workspaceStub()
  p.workspace = ws
  return { p, ws }
}

// ---------- DOM 级挂载助手（真实模板 + 最小 DOM 垫片） ----------
function indexDomPage() {
  const comp = load(indexFile).default
  const opts = Object.assign({}, comp, {
    // SFC 模板显式传入（load() 只提取 <script>）；子组件以垫片替换（AiChatPanel 垫片根节点类名
    // 与真实 .ai-chat-wrapper 对齐，承载父级 :style 绑定）
    template: vueTemplate(indexSource),
    components: Object.assign({}, comp.components, {
      AiChatPanel: { template: '<div class="ai-chat-wrapper"></div>' },
      DocumentList: { template: '<div class="shim-document-list"></div>' }
    }),
    mounted() {}, beforeDestroy() {}
  })
  const vm = new Vue(opts)
  vm.$mount()
  return vm
}
function panelDom(ws, overrides) {
  const comp = load(panelFile).default
  const opts = Object.assign({}, comp, {
    template: vueTemplate(panelSource),
    components: Object.assign({}, comp.components, { ReadDisplayResult: { template: '<div class="shim-rdr"></div>' } }),
    mounted() {}, beforeDestroy() {}
  })
  const Ctor = Vue.extend(opts)
  const vm = new Ctor({ propsData: { workbookId: 10, workspace: ws } })
  // 能力开关默认开启（与真实启用的面板一致），再叠加用例覆盖
  Object.assign(vm, { enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, syncRequired: false }, overrides || {})
  vm.$mount()
  return vm
}
const collectShim = (el, pred, out = []) => { if (pred(el)) out.push(el); for (const c of el.childNodes || []) collectShim(c, pred, out); return out }
const findShim = (el, cls) => collectShim(el, n => n.nodeType === 1 && n.classList && n.classList.contains(cls))[0] || null

// ---------- Part C 同款：index 核实编排桩 ----------
let cCalls = [], cReconcileQueue = [], cPlanQueue = [], cWorkspaceQueue = [], cApplied = []
function resetPartC() {
  cCalls = []; cReconcileQueue = []; cPlanQueue = []; cWorkspaceQueue = []; cApplied = []
  agentApi = {
    agentCapabilities: () => Promise.resolve({}),
    agentWorkspace: () => { cCalls.push(['agentWorkspace']); return Promise.resolve(cWorkspaceQueue.length ? cWorkspaceQueue.shift() : {}) },
    activeAgent: () => Promise.resolve({}),
    getAgent: () => Promise.resolve({}),
    agentRequest: () => Promise.resolve({}),
    getEffectBatches: () => Promise.resolve({}),
    reconcileEffect: (effectId, tv) => { cCalls.push(['reconcileEffect', effectId, tv]); return Promise.resolve(cReconcileQueue.shift()) },
    getBatchPlan: planId => { cCalls.push(['getBatchPlan', planId]); return Promise.resolve(cPlanQueue.length ? cPlanQueue.shift() : null) }
  }
}
function recoveryPage() {
  resetPartC()
  const p = indexPage()
  p.currentDocumentId = 10; p.currentBranchId = 100; p.workspaceGeneration = 1
  p.getSnapshot = () => ({ stub: true })
  p.applyAgentSnapshot = async snapshot => { cApplied.push(snapshot); return snapshot }
  return p
}

;(async () => {
  // ================= PART E1/E2：DOM 级用户点击路径（P1-遮罩） =================
  await test('E1 [DOM] 批次运行期间 AI 面板容器 z-index 抬升到进度遮罩之上（取消入口可点击）；非批次持久任务窗口不抬升（遮罩继续覆盖面板）', async () => {
    const vm = indexDomPage()
    assert.ok(!findShim(vm.$el, 'persist-mask'), '初始不得有进度遮罩')
    // 批次运行窗口：persistBusy（全屏遮罩）+ batchPersistActive（批次执行）
    vm.persistBusy = true
    vm.batchPersistActive = true
    await nextFrameTick()
    const mask = findShim(vm.$el, 'persist-mask')
    const wrapper = findShim(vm.$el, 'ai-chat-wrapper')
    assert.ok(mask, '批次运行期间必须渲染进度遮罩')
    assert.ok(wrapper, '必须存在 AI 助手面板容器（ai-chat-panel 根，真实结构类 ai-chat-wrapper）')
    assert.ok(/\.persist-mask\s*\{[\s\S]{0,160}?z-index:\s*4000/.test(indexSource), '遮罩样式表层级锚点（.persist-mask z-index:4000）必须保持不变')
    assert.strictEqual(String(wrapper.style.zIndex || ''), '4001',
      '批次运行期间面板容器必须抬升到遮罩之上（内联 z-index 4001），实际: ' + JSON.stringify(wrapper.style))
    assert.ok(Number(wrapper.style.zIndex) > 4000, '面板容器层级必须高于遮罩 z-index 4000，实际: ' + wrapper.style.zIndex)
    // 遮罩内批次进度事实（persistedCount/total，服务端事实通道）：执行期可见
    vm.batchPersistIdentity = vm.workspaceIdentity()
    vm.applyBatchPersistProgress({ phase: 'batch-saved', planId: 'plan-e1', totalBatches: 2, persistedCount: 1, actualProgress: 50, sheets: [{ sheetIndex: 0, status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }], message: '' })
    await nextFrameTick()
    const card = findShim(vm.$el, 'persist-card')
    assert.ok(card, '遮罩卡片存在')
    assert.ok(/已保存 1\/2 批（服务端事实）/.test(card.textContent || ''),
      '遮罩卡片必须展示批次进度事实（persistedCount/total），实际: ' + JSON.stringify(card.textContent))
    // 非批次持久任务窗口（常规保存/提交等）：遮罩继续覆盖面板，不得抬升（编辑/保存保护不变）
    vm.batchPersistActive = false
    await nextFrameTick()
    const wrapperAfter = findShim(vm.$el, 'ai-chat-wrapper')
    assert.ok(findShim(vm.$el, 'persist-mask'), '非批次持久任务期间遮罩仍在')
    assert.strictEqual(String(wrapperAfter.style.zIndex || ''), '',
      '非批次持久任务期间不得抬升面板容器（遮罩保护不变），实际: ' + JSON.stringify(wrapperAfter.style))
    assert.ok(!collectShim(vm.$el, n => n.nodeType === 1 && n.classList.contains('persist-card__hint'))
      .some(h => /^已保存 \d+\/\d+ 批（服务端事实）$/.test((h.textContent || '').trim())),
      '非批次任务窗口不再展示批次进度事实行（persistTitle 文案保留为既有行为）')
  })

  await test('E2 [DOM] 用户点击路径：批次运行期间对取消按钮执行真实 DOM click → cancelBatchRun → 协调器 requestCancel 恰一次；按钮可用且核实入口不渲染', async () => {
    const ws = workspaceStub()
    const cancelCalls = []
    const vm = panelDom(ws, {
      batchRunning: true,
      batchCoordinator: { requestCancel: async () => { cancelCalls.push('cancel') } },
      batchRunState: { phase: 'registered', planId: 'plan-e2', workbookId: 10, branchId: 100, overwrite: 'confirmed',
        sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', rowCount: 2, columnCount: 2, status: 'EXECUTING',
          persistedCount: 1, totalBatches: 2, runId: 'run-e2', effectId: 'effect-0' }],
        persistedCount: 1, totalBatches: 2, message: '执行中' }
    })
    const buttons = collectShim(vm.$el, el => el.nodeType === 1 && el.tagName === 'button')
    const cancelBtn = buttons.find(b => (b.textContent || '').indexOf('停止派发并取消计划') >= 0)
    assert.ok(cancelBtn, '批次运行期间面板必须渲染取消按钮')
    assert.ok(!cancelBtn.attrs.disabled, '批次运行期间取消按钮必须可用（不得被 busy/operating 类绑定禁用取消路径）')
    assert.ok(!buttons.find(b => (b.textContent || '').indexOf('核实批次落盘结果') >= 0), '执行期间不得提供核实入口（保护优先）')
    const dispatched = cancelBtn.dispatchEvent('click')
    assert.strictEqual(dispatched, true, '真实 DOM click 必须可派发')
    await flush()
    assert.strictEqual(cancelCalls.length, 1, '用户点击路径必须触发取消处理器（requestCancel 恰一次），实际: ' + cancelCalls.length)
    assert.strictEqual(vm.batchError, '', '取消请求提交成功不得报错')
    assert.strictEqual(vm.batchRunState.phase, 'registered', '取消请求不得擅自改写计划相位')
    assert.ok(!ws.calls.lock.includes(false), '取消请求不释放保护（保护由核实/收口流程承担）')
  })

  // ================= PART E3：DISPATCHED 分类（P1） =================
  await test('E3 DISPATCHED 在途批次（租约有效）→ VERIFY_REQUIRED（在途待核实），绝不标注"未落盘"；保护保持', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    const plan = { planId: 'plan-e3', sheets: [
      { sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
      { sheetIndex: 1, sheetId: 'sheet-1', effectId: 'effect-1', status: 'EXECUTING', persistedCount: 1, totalBatches: 2 }] }
    // 后端租约仍有效时允许核实返回 DISPATCHED（BatchWriteService 仅在租约失效/deadline 过后隔离在途批次）
    cReconcileQueue.push(reconcileView('run-e3', 'effect-1', { status: 'EXECUTING', effectStatus: 'CLAIMED', totalBatches: 2, persistedCount: 1,
      checkpointBatchIndex: 0, savedDraftVersion: 9, contentHash: 'hash-1',
      batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'DISPATCHED')] }))
    const outcome = await p.reconcileBatchPlanFacts(plan)
    assert.strictEqual(outcome.accepted, false, '在途待核实不接纳')
    assert.strictEqual(outcome.sheets[1].status, 'VERIFY_REQUIRED',
      'DISPATCHED 必须归为在途待核实（VERIFY_REQUIRED），而非 STOPPED_UNSAVED，实际: ' + outcome.sheets[1].status)
    assert.ok(/在途批次（租约有效，服务端未隔离）/.test(outcome.message),
      '必须给出在途批次中性消息（请核实或等待），实际: ' + outcome.message)
    assert.ok(outcome.message.indexOf('未落盘') < 0, '在途待核实绝不标注"未落盘"，实际: ' + outcome.message)
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-1', 2]], '只核实在途 Sheet（已 COMPLETED 的 Sheet 不重核）')
    assert.strictEqual(p.agentLocked, true, '保护保持')
    assert.strictEqual(p.agentSyncRequired, true, '核实保护保持')
    assert.strictEqual(cApplied.length, 0, '未接纳不得 reload 接纳')
  })

  // ================= PART E4：计划级重查模式（P1：最终查询失败不再卡死恢复） =================
  const recheckPlan = () => ({ planId: 'plan-e4', sheets: [
    { sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
    { sheetIndex: 1, sheetId: 'sheet-1', effectId: 'effect-1', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] })
  const completedView = (effectId, savedDraftVersion, contentHash) => reconcileView('run-e4-' + effectId, effectId,
    { status: 'COMPLETED', effectStatus: 'PERSISTED', totalBatches: 2, persistedCount: 2, checkpointBatchIndex: 1,
      savedDraftVersion, contentHash, batches: [batchRow(0, 'PERSISTED'), batchRow(1, 'PERSISTED')] })

  await test('E4a 计划级重查模式（成功）：全部 Sheet 本地 COMPLETED 且无待核实 Sheet → 不再抛 BATCH_RECOVERY_INVALID，编排核实全部 effect Sheet（最终检查点）→ getBatchPlan → reload+版本核对释放保护', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    cReconcileQueue.push(completedView('effect-0', 11, 'hash-mid'))
    cReconcileQueue.push(completedView('effect-1', 12, 'hash-final'))
    cPlanQueue.push({ planId: 'plan-e4', workbookId: 10, branchId: 100, status: 'COMPLETED', totalBatches: 4, persistedCount: 4,
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
        { sheetIndex: 1, sheetId: 'sheet-1', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] })
    cWorkspaceQueue.push({ workbookId: 10, branchId: 100, branchName: 'main', version: 5, headCommitId: 'h', workbookVersion: 1,
      workingState: null, loadedRevision: 'hash-final', draftVersion: 12, snapshot: { stub: true } })
    const outcome = await p.reconcileBatchPlanFacts(recheckPlan())
    assert.deepStrictEqual(cCalls, [['reconcileEffect', 'effect-0', 2], ['reconcileEffect', 'effect-1', 2], ['getBatchPlan', 'plan-e4'], ['agentWorkspace']],
      '计划级重查顺序：核实全部 effect Sheet（取最终检查点）→ 计划收敛核查 → 接纳 reload，实际: ' + JSON.stringify(cCalls))
    assert.strictEqual(outcome.outcome, 'PERSISTED')
    assert.strictEqual(outcome.accepted, true, '重查收敛后必须走既有接纳路径')
    assert.ok(/已按服务端核实接纳/.test(outcome.message), '接纳消息，实际: ' + outcome.message)
    assert.strictEqual(outcome.sheets[1].status, 'COMPLETED', 'Sheet 事实按服务端核实更新')
    assert.strictEqual(cApplied.length, 1, '接纳必须 reload 服务器草稿')
    assert.strictEqual(p.agentLocked, false, '接纳后释放工作区锁')
    assert.strictEqual(p.agentSyncRequired, false, '接纳后核实态释放')
    assert.strictEqual(p.draftVersion, 12, '本地基线版本必须与最终检查点一致')
    assert.strictEqual(p.loadedRevision, 'hash-final')
  })

  await test('E4b 计划级重查（失败）：getBatchPlan 再失败 → 如实报错（非 BATCH_RECOVERY_INVALID），保护保持、无接纳', async () => {
    const p = recoveryPage()
    p.agentLocked = true; p.agentSyncRequired = true
    cReconcileQueue.push(completedView('effect-0', 11, 'hash-mid'))
    cReconcileQueue.push(completedView('effect-1', 12, 'hash-final'))
    agentApi.getBatchPlan = () => { cCalls.push(['getBatchPlan', 'plan-e4']); return Promise.reject(unknownTransport('最终计划查询传输中断')) }
    await assert.rejects(() => p.reconcileBatchPlanFacts(recheckPlan()), /最终计划查询传输中断/,
      '重查失败必须如实报错（不得吞错，也不得再是 BATCH_RECOVERY_INVALID）')
    assert.ok(cCalls.some(c => c[0] === 'getBatchPlan'), '必须发起计划级重查')
    assert.strictEqual(p.agentLocked, true, '保护保持')
    assert.strictEqual(p.agentSyncRequired, true, '核实保护保持')
    assert.strictEqual(cApplied.length, 0, '重查失败不得接纳 reload')
  })

  await test('E4c 面板核实入口扩展：phase=failed 且全部 Sheet 本地 COMPLETED（计划级收敛未确认）→ 入口可见；重查失败后入口仍可用（可重试），保护保持', async () => {
    const { p, ws } = panel()
    p.batchRunState = { phase: 'failed', planId: 'plan-e4c', message: '最终计划查询失败，保持保护并核实',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
        { sheetIndex: 1, sheetId: 'sheet-1', effectId: 'effect-1', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }],
      persistedCount: 3, totalBatches: 4 }
    assert.strictEqual(p.batchRecoveryAvailable, true,
      '全部 Sheet 本地已 COMPLETED 但计划级收敛未确认（终态收敛失败）也必须提供核实入口')
    let recheckCalls = 0
    ws.reconcileBatchPlanFacts = async () => { recheckCalls++; throw new Error('最终计划查询传输中断') }
    await p.verifyBatchRecovery()
    assert.strictEqual(recheckCalls, 1, '人工触发恰一次计划级重查')
    assert.ok(/核实失败|保护保持/.test(p.batchError), '重查失败必须如实报错，实际: ' + p.batchError)
    assert.strictEqual(p.batchRecoveryAvailable, true, '重查失败后核实入口保持可用（可重试）')
    assert.strictEqual(p.syncRequired, true, '重查失败保护保持')
    assert.ok(!ws.calls.lock.includes(false), '重查失败不得释放工作区锁')
    // 重查成功后既有接纳语义不回归：accepted → 保护释放
    const { p: p2, ws: ws2 } = panel()
    p2.batchRunState = { phase: 'failed', planId: 'plan-e4c2', message: '',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }],
      persistedCount: 2, totalBatches: 2 }
    ws2.reconcileBatchPlanFacts = async () => ({ outcome: 'PERSISTED', accepted: true,
      message: '已按服务端核实接纳：全部 Sheet 已保存（2/2 批），工作区保护已释放',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }] })
    await p2.verifyBatchRecovery()
    assert.strictEqual(p2.syncRequired, false, '重查接纳后保护释放')
    assert.ok(ws2.calls.lock.includes(false), '重查接纳后释放工作区锁')
  })

  // ================= PART E5：核实接纳后同步面板相位与汇总计数（P2） =================
  await test('E5 核实接纳后同步面板：phase failed→completed、汇总计数 3/4→4/4（逐 Sheet 已全 COMPLETED），保护释放，核实入口收起', async () => {
    const { p, ws } = panel()
    p.batchRunState = { phase: 'failed', planId: 'plan-e5', message: '最终计划查询失败，保持保护并核实',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', effectId: 'effect-0', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 },
        { sheetIndex: 1, sheetId: 'sheet-1', effectId: 'effect-1', status: 'COMPLETED', persistedCount: 2, totalBatches: 2 }],
      persistedCount: 3, totalBatches: 4 }
    const acceptedSheets = p.batchRunState.sheets.map(sheet => Object.assign({}, sheet))
    ws.reconcileBatchPlanFacts = async () => ({ outcome: 'PERSISTED', accepted: true,
      message: '已按服务端核实接纳：全部 Sheet 已保存（4/4 批），工作区保护已释放', sheets: acceptedSheets })
    await p.verifyBatchRecovery()
    assert.strictEqual(p.batchRunState.phase, 'completed',
      '核实接纳（全部 Sheet COMPLETED）后计划相位必须同步为 completed，实际: ' + p.batchRunState.phase)
    assert.strictEqual(p.batchRunState.persistedCount, 4, '汇总已保存计数必须按核实结论更新（3→4），实际: ' + p.batchRunState.persistedCount)
    assert.strictEqual(p.batchRunState.totalBatches, 4, '总批数必须按核实结论更新')
    assert.ok(/已按服务端核实接纳/.test(p.batchRunState.message || ''), '结论消息必须展示')
    assert.strictEqual(p.batchError, '', '接纳后不得报错')
    assert.strictEqual(p.syncRequired, false, '保护释放')
    assert.ok(ws.calls.lock.includes(false), '接纳后释放工作区锁')
    assert.strictEqual(p.batchRecoveryAvailable, false, '计划完成后核实入口收起')
  })

  // ================= PART E6：回执文案收口（保留"服务端可能已保存"语义） =================
  await test('E6 回执重传前失效停止措辞："首次回执响应未收到（服务端可能已保存），且工作区已失效"——不再用"未送达"断言', async () => {
    const executor = load(executorFile)
    const ws = workspaceStub()
    const stub = apiStub()
    const planId = 'plan-e6'
    stub.queues.registerBatchPlan.push({ progress: progressView(planId, 'effect-0', { totalBatches: 1, persistedCount: 0, effectStatus: 'PREPARED', checkpointBatchIndex: -1, savedDraftVersion: 3, contentHash: 'hash-base' }),
      creation: { runId: planId, effectId: 'effect-0', requestId: REQ_BASE.requestId, kind: 'BATCH_WRITE', workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId },
      plan: { planId, workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, overwrite: 'confirmed', totalBatches: 1, persistedCount: 0, status: 'ACTIVE',
        sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', totalBatches: 1, persistedCount: 0, status: 'NOT_STARTED' }] } })
    stub.queues.getAgent.push({ runId: planId, kind: 'BATCH_WRITE', requestId: 'child', workbookId: REQ_BASE.workbookId, branchId: REQ_BASE.branchId, status: 'EXECUTING', version: 1, fencingToken: 7 })
    stub.queues.claimBatch.push({ batchContractVersion: 1, batchId: 'batch-0', batchIndex: 0, effectId: 'effect-0', runId: planId,
      chunkRef: 'chunk-0', chunkRows: 2, rowStart: 0, verificationSpecId: 'vs-0', paramsHash: 'ph-0', status: 'DISPATCHED', fencingToken: 7, argsHash: 'ph-0',
      manifest: { transportVersion: 2, overwrite: 'confirmed', writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }],
        actions: [{ schemaVersion: '2.0', type: 'setValues', target: { sheetId: 'sheet-0', range: 'A1:B2' }, values: [['a', 'b'], ['c', 'd']] }],
        cells: [{ sheetId: 'sheet-0', row: 0, column: 0, value: 'a', before: {} }] }, claimToken: 'token-0' })
    // 首次回执传输未知（非 definitive）且此刻工作区已失效 → 停止该失效协调器，不再重传
    let current = true
    stub.queues.submitBatchReceipt.push(() => { current = false; return Promise.reject(unknownTransport('回执传输中断')) })
    const coordinator = executor.createBatchPlanCoordinator({ request: planRequest([sheetEntry(0, 1, 1)]), workspace: ws,
      isCurrent: () => current, onEvent: () => {}, api: stub.api })
    const error = await coordinator.run().catch(e => e)
    assert.ok(error, '失效工作区下回执未送达必须停止协调器')
    assert.ok(/首次回执响应未收到（服务端可能已保存），且工作区已失效/.test(error.message),
      '必须保留"服务端可能已保存"语义，实际: ' + error.message)
    assert.ok(String(error.message).indexOf('首次回执未送达且工作区已失效') < 0,
      '不得再用"首次回执未送达"断言（服务端可能已保存），实际: ' + error.message)
    assert.ok(/工作区已失效|页面或工作簿已切换/.test(error.message), '必须如实说明失效停止语义，实际: ' + error.message)
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D3_REVIEW2_FIX_DOM_SHIM_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
