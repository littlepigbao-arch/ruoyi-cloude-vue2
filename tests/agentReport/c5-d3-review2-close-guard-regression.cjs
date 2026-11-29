'use strict'
// C5-D3 复审二轮 P1 整改回归（失败先行；复审反例即测试用例）。
// 红线史实（复审 P1 原文）：抬升面板后「关闭」也可点击——批次执行期间点击「关闭」，visible 变 false，
//   任务子组件被销毁（AiChatPanel 根 v-if="visible" → AgentTaskPanel beforeDestroy: generation++ /
//   beginStateChange: responseEpoch++ → 协调器票据失效并清空计划状态）——用户在批次派发期间同时失去
//   取消和人工核实入口。
// 整改（P1）：AiChatPanel.close() 增加防护——agentLocked（工作区锁覆盖批次执行与待核实期间）时拒绝关闭
//   并给出警示（文案风格与既有 clearMessages 的拒绝先例一致），不改 visible。
// 整改（复审二轮 P2）：P1 防护误覆盖普通 Agent 路径——agentLocked 是共享工作区锁，普通受控任务运行期
//   同样为 true，导致无批次计划时 close 也被拒（DOM 反例）。P2 整改：护栏限定为批次专属信号
//   batchCloseGuard（AgentTaskPanel 计算：仅 batchRunState 存在且相位 ∉ {completed, cancelled} 时为
//   true；completed/cancelled 收敛终态与无计划 → false），经 batch-close-guard 事件同步给
//   AiChatPanel.close()；普通 Agent 运行期关闭恢复既有放行行为（销毁运行视图、服务端继续、可重开）。
// 覆盖（新，DOM 级，复审方法论：真实 AiChatPanel 模板 + 最小 DOM 垫片，同 c5-d3-review2-fix-regression.cjs）：
//   G1  [DOM] 批次执行态（agentLocked=true，batchRunState.phase=registered → batchCloseGuard=true）
//       点击「关闭」（真实 DOM click，el-icon-close 头部按钮）→
//       断言：visible 未变（update:visible 未发出、面板未销毁）、计划身份与协调器票据 intact
//       （generation/responseEpoch/协调器引用/计划状态对象逐一比对）、随后点击「停止派发并取消计划」
//       按钮仍触发协调器 requestCancel 恰一次
//   G2  [DOM] 干净完成态（agentLocked=false，phase=completed → batchCloseGuard=false，P2-05 连续计划流
//       语义）点击「关闭」→ 既有行为回归正例：update:visible(false) 发出、面板 v-if 卸载、
//       AgentTaskPanel 真实 beforeDestroy 销毁链如实执行（generation++ / 协调器票据失效）——
//       这正是防护必须存在的原因
//   N   [DOM] 复审二轮 P2 反例：普通 Agent 受控任务运行期（agentLocked=true、无 batchRunState →
//       batchCloseGuard=false）点击「关闭」→ 既有放行行为回归：update:visible(false) 照常发出、
//       面板销毁链照常（generation++/responseEpoch++），不弹「批量写入执行中或待核实」警示。
//       （RED 史实：P1 防护按 agentLocked 拒绝，本用例断言 update:visible=[false] 失败。）
// UX 变化登记（供 Reviewer 裁决）：P2 撤销 P1 对普通 agent 关闭路径的收紧——普通 agent 运行期间关闭
//   面板恢复原行为（销毁运行视图、服务端继续运行、可重开）；批次执行/待核实期间仍拒绝关闭。
// 整改（复审 P1「护栏漏掉两个时点」）：batchCloseGuard 由「仅 batchRunState 相位 ∉ {completed, cancelled}」
//   改为批次守护期判定（batchRunning 覆盖 prepare 等待期；cancelled 但仍有待核实事实时继续保护）。
// 覆盖（新，DOM 级）：
//   P1-A [DOM] 登记前准备草稿：batchRunning=true、batchRunState=null（workspace.prepare 尚未返回）→
//       点击「关闭」→ 拒绝（visible 不变、update:visible 零发出、面板不销毁、票据 intact）
//   P1-B [DOM] 取消后仍待核实：batchRunState.phase='cancelled' 且存在待核实 Sheet（batchRecoveryAvailable
//       =true，服务端计划可能仍 CANCELLING）→ 点击「关闭」→ 拒绝，人工核实入口仍渲染可用
//   P1-C [DOM] 核实收敛后放行：phase='cancelled' 但无待核实 Sheet（sheets=[]）/ phase='completed' →
//       点击「关闭」→ 既有放行行为回归（update:visible(false)、面板卸载、销毁链如实执行）
// 整改（复审 P1「已收敛的取消仍被判为待核实」）：D1 的 CANCELLED 响应仍保留已创建 Sheet 的 effectId、
//   已保存批数与未开始 Sheet——旧判定把「有 effectId 且未全部保存」当作待核实，即使服务端已确认取消、
//   工作区锁已释放，点击「关闭」仍被拒绝（P1-C 的 sheets=[] 未覆盖真实响应）。整改：引入 cancelConverged
//   （= batchRunState.planStatus === 'CANCELLED'，服务端已确认收敛；planStatus 缺失视为未收敛，保护优先），
//   cancelled 分支改为 !cancelConverged；cancelConverged 下 batchRecoveryAvailable=false（已保存部分作为
//   既成事实保留，不提供核实入口）。不得凭 sheets 形状推断收敛。
// 覆盖（新，DOM 级，D1 实际投影形状）：
//   P1-D [DOM] 服务端已确认取消（phase='cancelled'、planStatus='CANCELLED'）且 sheets 保留
//       effectId/部分保存/NOT_STARTED → 点击「关闭」→ 放行（update:visible(false)、面板卸载），
//       batchRecoveryAvailable=false，无核实入口，已保存部分仍如实展示
//       （RED 史实：旧判定 batchRecoveryAvailable=true → batchCloseGuard=true → 关闭被拒、入口误显示）
//   P1-E [DOM] 同上投影但 planStatus='CANCELLING'（服务端仍在收口）→ 拒绝关闭 + 核实入口可用
// 无 jsdom/无浏览器/无后端/无网络。既有测试零改动零失败。
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const dir = path.join(root, 'src/views/application/agentReport')

// ---------- 极简 DOM 垫片（复审者已验证覆盖 v-if/关闭点击路径，与 c5-d3-review2-fix-regression.cjs 同源） ----------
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
  // 与浏览器一致：disabled 表单控件不派发 click。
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
global.document = shimDocument
global.window = {
  navigator: { userAgent: 'c5-d3-review2-close-guard-dom-shim (compatible; msie 9.0)' },
  document: shimDocument,
  setTimeout, clearTimeout, setInterval, clearInterval,
  getComputedStyle: () => ({ transitionDuration: '0s', transitionDelay: '0s', animationDuration: '0s', animationDelay: '0s', transitionProperty: 'all', animationName: 'none', getPropertyValue: () => '0s' }),
  addEventListener() {}, removeEventListener() {}
}
try { global.navigator = global.window.navigator } catch (e) { /* Node ≥21 的 global.navigator 只读 */ }
const Vue = require(path.join(root, 'node_modules/vue/dist/vue.common.dev.js'))
Vue.config.productionTip = false

// ---------- Element 组件垫片（按钮渲染 icon 文本以定位「关闭」等图标按钮；其余与既有文件同源） ----------
const ElButtonStub = {
  props: ['disabled', 'loading', 'type', 'size', 'icon', 'plain'],
  template: '<button type="button" :disabled="disabled || loading" @click="handleClick"><span v-if="icon" class="shim-btn-icon">{{ icon }}</span><slot></slot></button>',
  methods: { handleClick(e) { this.$emit('click', e) } }
}
const ElTooltipStub = { props: ['content', 'placement'], template: '<div class="shim-el-tooltip"><slot></slot></div>' }
const genericStub = name => ({ props: ['value', 'visible', 'disabled', 'loading'], template: '<div class="shim-' + name + '"><slot></slot></div>' })
for (const name of ['el-alert', 'el-col', 'el-form', 'el-form-item', 'el-input', 'el-input-number', 'el-option',
  'el-progress', 'el-radio', 'el-row', 'el-select', 'el-switch', 'el-checkbox', 'el-table', 'el-table-column', 'el-tag', 'el-upload']) {
  Vue.component(name, genericStub(name))
}
Vue.component('el-button', ElButtonStub)
Vue.component('el-tooltip', ElTooltipStub)

// $message 垫片：真实应用由 Element UI 注册到 Vue 原型（AiChatPanel.clearMessages 已有同款依赖）。
const messageCalls = []
Vue.prototype.$message = {
  warning: m => messageCalls.push(['warning', String(m)]),
  error: m => messageCalls.push(['error', String(m)]),
  success: m => messageCalls.push(['success', String(m)])
}

let failures = 0, passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.stack) }
}

// ---------- 模块装载器（与 c5-d3-review2-fix-regression.cjs 同源） ----------
let agentApi = {}, datasetApi = {}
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
    setInterval: (fn, delay) => 1, clearInterval: () => {},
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
function agentJsRequire(name) {
  if (name === '@/utils/auth') return { getToken: () => 'token-x' }
  return { create: () => ({ request: async () => { throw Object.assign(new Error('no http handler'), { isAxiosError: true }) } }) }
}

const chatFile = path.join(dir, 'components/AiChatPanel.vue')
const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const chatSource = fs.readFileSync(chatFile, 'utf8')
const panelSource = fs.readFileSync(panelFile, 'utf8')
const vueTemplate = src => src.slice(src.indexOf('<template>') + '<template>'.length, src.lastIndexOf('</template>'))

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }
const nextFrameTick = async () => { await Vue.nextTick(); await Vue.nextTick(); await flush(); await new Promise(resolve => setTimeout(resolve, 30)); await flush() }

function workspaceStub() {
  const calls = { applyControlled: [], reload: [], lock: [], probe: [], prepare: [] }
  const ws = {
    calls,
    lock: v => calls.lock.push(v),
    captureAuthorization: () => ({ identity: { workbookId: 10, branchId: 100 }, loadedRevision: 'hash-base',
      draftVersion: 3, branchVersion: 12, fingerprint: 'fp', activeSheetId: 'sheet-0',
      writeScopes: [{ sheetId: 'sheet-0', range: 'A1:B2' }] })
  }
  return ws
}

// AgentTaskPanel 组件选项：真实模板 + 垫片 ReadDisplayResult；mounted 中性化（能力探测不参与本用例），
// beforeDestroy 保留真实实现——销毁链（generation++ / beginStateChange → responseEpoch++ / 票据失效）必须真实。
function agentPanelOpts() {
  const comp = load(panelFile).default
  return Object.assign({}, comp, {
    template: vueTemplate(panelSource),
    components: Object.assign({}, comp.components, { ReadDisplayResult: { template: '<div class="shim-rdr"></div>' } }),
    mounted() {}
  })
}

// DOM 级挂载助手：父组件以 index.vue 真实绑定同款（:agent-locked + :visible.sync）挂载真实 AiChatPanel。
function chatHarness({ agentLocked = false, batchState = null, batchRunning = null } = {}) {
  const comp = load(chatFile).default
  const chatOpts = Object.assign({}, comp, {
    template: vueTemplate(chatSource),
    components: Object.assign({}, comp.components, {
      ReadDisplayResult: { template: '<div class="shim-rdr"></div>' },
      AgentTaskPanel: agentPanelOpts()
    }),
    mounted() {}, beforeDestroy() {}
  })
  const ws = workspaceStub()
  const cancelCalls = []
  const emitted = []
  const parent = new Vue({
    components: { AiChatPanel: chatOpts },
    data: () => ({ vis: true, locked: agentLocked, ws }),
    template: '<ai-chat-panel ref="chat" :agent-locked="locked" :visible.sync="vis" :workbook-id="10" :agent-workspace="ws" />'
  })
  parent.$mount()
  const chat = parent.$refs.chat
  chat.$on('update:visible', v => emitted.push(v))
  const agent = chat.$refs.agent
  assert.ok(agent, 'AiChatPanel 真实模板必须渲染出 AgentTaskPanel 子组件（ref="agent"）')
  // 批次执行态注入（与 c5-d3-review2-fix-regression.cjs E2 同款形状）：enabled 打开使任务区渲染。
  // batchRunning 可显式覆盖：登记前准备草稿时 batchRunning=true 而 batchRunState 仍为 null
  // （confirmBatchPlan 在 workspace.prepare() 之前就置 batchRunning）。
  Object.assign(agent, Object.assign({
    enabled: true, controlledWritesEnabled: true, ordinaryWritesEnabled: true, syncRequired: false,
    batchRunning: batchRunning === null ? !!batchState : batchRunning,
    batchCoordinator: batchState ? { requestCancel: async () => { cancelCalls.push('cancel') } } : null,
    batchRunState: batchState
  }, batchState ? {} : {}))
  return { parent, chat, agent, ws, cancelCalls, emitted }
}

const collectShim = (el, pred, out = []) => { if (pred(el)) out.push(el); for (const c of el.childNodes || []) collectShim(c, pred, out); return out }
const findShim = (el, cls) => collectShim(el, n => n.nodeType === 1 && n.classList && n.classList.contains(cls))[0] || null
const buttons = el => collectShim(el, n => n.nodeType === 1 && n.tagName === 'button')
const closeButton = el => buttons(el).find(b => (b.textContent || '') === 'el-icon-close')
const cancelButton = el => buttons(el).find(b => (b.textContent || '').indexOf('停止派发并取消计划') >= 0)
const recoveryButton = el => buttons(el).find(b => (b.textContent || '').indexOf('核实批次落盘结果') >= 0)

;(async () => {
  // ================= G1：批次执行期关闭必须被拒绝（P1 复审反例） =================
  await test('G1 [DOM] 批次执行期（agentLocked=true）点击「关闭」→ 拒绝：visible 不变、面板未销毁、计划身份与协调器票据 intact，随后取消按钮仍触发 requestCancel 恰一次', async () => {
    messageCalls.length = 0
    const batchState = { phase: 'registered', planId: 'plan-close-1', workbookId: 10, branchId: 100, overwrite: 'confirmed',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', rowCount: 2, columnCount: 2, status: 'EXECUTING',
        persistedCount: 1, totalBatches: 2, runId: 'run-close-1', effectId: 'effect-0' }],
      persistedCount: 1, totalBatches: 2, message: '执行中' }
    const { parent, chat, agent, cancelCalls, emitted } = chatHarness({ agentLocked: true, batchState })
    await nextFrameTick()
    assert.strictEqual(chat.agentLocked, true, 'agentLocked 必须已传入面板（index.vue :agent-locked 同链路）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '初始面板渲染（v-if=true）')
    assert.ok(cancelButton(parent.$el), '批次执行期取消按钮已渲染（E2 既有入口）')
    const before = { generation: agent.generation, epoch: agent.responseEpoch,
      coordinator: agent.batchCoordinator, state: agent.batchRunState, planId: agent.batchRunState.planId }
    const closeBtn = closeButton(parent.$el)
    assert.ok(closeBtn, '头部「关闭」按钮（el-icon-close）必须存在且可点击')
    const dispatched = closeBtn.dispatchEvent('click')
    assert.strictEqual(dispatched, true, '真实 DOM click 必须可派发（复审：抬升后关闭可点击）')
    await nextFrameTick()
    // 关键断言一：visible 未变（面板未销毁）——RED 时此处失败并如实展示销毁链证据。
    assert.strictEqual(parent.vis, true,
      '点击「关闭」后 visible 不得改变（批次执行期必须拒绝关闭、面板不得销毁）；实际 vis=' + parent.vis +
      '，AgentTaskPanel 已销毁=' + agent._isDestroyed +
      '，generation=' + agent.generation + '（前值 ' + before.generation + '）' +
      '，responseEpoch=' + agent.responseEpoch + '（前值 ' + before.epoch + '）' +
      '，batchCoordinator 已清空=' + (agent.batchCoordinator === null))
    assert.deepStrictEqual(emitted, [], '不得发出 update:visible（关闭被拒绝）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '面板容器（ai-chat-wrapper）仍在 DOM（v-if 未卸载）')
    // 关键断言二：计划身份与协调器票据 intact。
    assert.strictEqual(chat.$refs.agent, agent, 'AgentTaskPanel 子组件未销毁（同一实例）')
    assert.strictEqual(agent.generation, before.generation, '计划身份票据 generation 未变（销毁链未被触发）')
    assert.strictEqual(agent.responseEpoch, before.epoch, '协调器票据 responseEpoch 未变（销毁链未被触发）')
    assert.strictEqual(agent.batchCoordinator, before.coordinator, '协调器引用保持（未清空）')
    assert.strictEqual(agent.batchRunState, before.state, '计划状态对象保持（未被 beginStateChange 复位）')
    assert.strictEqual(agent.batchRunState.planId, before.planId, '计划身份 planId 保持')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning' && m[1] === '批量写入执行中或待核实，不能关闭面板'), true,
      '必须给出与既有拒绝风格一致的警示，实际: ' + JSON.stringify(messageCalls))
    // 关键断言三：取消入口仍可达——随后点击「停止派发并取消计划」仍触发协调器 requestCancel 恰一次。
    const cancelBtn = cancelButton(parent.$el)
    assert.ok(cancelBtn, '拒绝关闭后取消按钮必须仍渲染')
    assert.ok(!cancelBtn.attrs.disabled, '取消按钮必须可用（:disabled="!batchCoordinator" 未被触发）')
    const cancelDispatched = cancelBtn.dispatchEvent('click')
    assert.strictEqual(cancelDispatched, true, '取消按钮真实 DOM click 必须可派发')
    await flush()
    assert.strictEqual(cancelCalls.length, 1, '用户点击路径必须触发协调器 requestCancel 恰一次，实际: ' + cancelCalls.length)
    assert.strictEqual(agent.batchRunState.phase, 'registered', '取消请求不得擅自改写计划相位')
    assert.ok(!agent.workspace.calls.lock.includes(false), '取消请求不释放保护（工作区锁保持）')
  })

  // ================= G2：干净完成态关闭仍放行（既有行为回归正例 + 销毁链史实登记） =================
  await test('G2 [DOM] 干净完成态（agentLocked=false，phase=completed）点击「关闭」→ 既有行为回归：update:visible(false) 发出、面板 v-if 卸载、AgentTaskPanel 真实销毁链如实执行（generation++/票据失效——防护必须存在的原因）', async () => {
    messageCalls.length = 0
    const completedState = { phase: 'completed', planId: 'plan-close-2', workbookId: 10, branchId: 100,
      message: '全部 Sheet 已保存并核实：2/2 批',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', status: 'COMPLETED', persistedCount: 2, totalBatches: 2, runId: 'run-close-2', effectId: 'effect-0' }],
      persistedCount: 2, totalBatches: 2 }
    // batchRunning 显式 false：真实收尾顺序为 batchRunning=false → phase=completed（confirmBatchPlan），
    // 稳态不存在「已完成但仍运行」。P1 守护期把 batchRunning 作为首要信号（失败安全：宁拦不放），
    // 故本夹具按真实终态给定该输入；本用例断言与场景不变。
    const { parent, chat, agent, emitted } = chatHarness({ agentLocked: false, batchState: completedState, batchRunning: false })
    await nextFrameTick()
    assert.strictEqual(chat.agentLocked, false, '干净完成态锁已释放（P2-05：终态后 agentLocked=false）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '初始面板渲染')
    const before = { generation: agent.generation, coordinator: agent.batchCoordinator }
    const closeBtn = closeButton(parent.$el)
    assert.ok(closeBtn, '头部「关闭」按钮存在')
    const dispatched = closeBtn.dispatchEvent('click')
    assert.strictEqual(dispatched, true, '真实 DOM click 可派发')
    await nextFrameTick()
    assert.deepStrictEqual(emitted, [false], '必须发出恰一次 update:visible(false)（既有行为回归）')
    assert.strictEqual(parent.vis, false, '父组件 .sync 接收 false（aiPanelVisible 同链路）')
    assert.ok(!findShim(parent.$el, 'ai-chat-wrapper'), '面板容器已从 DOM 卸载（根 v-if）')
    assert.strictEqual(agent._isDestroyed, true, 'AgentTaskPanel 子组件被销毁（既有行为：销毁运行视图）')
    assert.strictEqual(agent.generation, before.generation + 1, '真实 beforeDestroy 执行：generation++（销毁链史实）')
    assert.strictEqual(agent.batchCoordinator, null, '销毁链清空协调器引用（票据失效）——防护必须存在的原因')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning'), false, '干净完成态关闭不得弹警示')
  })

  // ================= N：普通 Agent 运行期关闭仍放行（复审二轮 P2 反例——失败先行回归正例） =================
  await test('N [DOM] 普通 Agent 受控任务运行期（agentLocked=true、无 batchRunState → batchCloseGuard=false）点击「关闭」→ 既有放行行为回归：update:visible(false) 照常发出、面板 v-if 卸载、AgentTaskPanel 真实销毁链如实执行（generation++/responseEpoch++），不弹「批量写入执行中或待核实」警示', async () => {
    messageCalls.length = 0
    const { parent, chat, agent, emitted } = chatHarness({ agentLocked: true, batchState: null })
    await nextFrameTick()
    assert.strictEqual(chat.agentLocked, true, '普通受控任务运行期共享工作区锁 agentLocked=true（复审 P2 反例前置事实）')
    assert.strictEqual(agent.batchRunState, null, '无批次计划（batchRunState=null）——普通 Agent 路径，护栏不得覆盖')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '初始面板渲染（v-if=true）')
    const before = { generation: agent.generation, epoch: agent.responseEpoch }
    const closeBtn = closeButton(parent.$el)
    assert.ok(closeBtn, '头部「关闭」按钮（el-icon-close）必须存在且可点击')
    const dispatched = closeBtn.dispatchEvent('click')
    assert.strictEqual(dispatched, true, '真实 DOM click 必须可派发')
    await nextFrameTick()
    // 复审二轮 P2 反例断言（RED 史实：P1 防护按 agentLocked 拒绝 → emitted=[]，此处失败并展示证据）。
    // GREEN（P2 整改后）：关闭照常放行——update:visible(false) 发出、面板销毁链如实执行。
    assert.deepStrictEqual(emitted, [false],
      '普通 Agent 运行期关闭必须照常发出恰一次 update:visible(false)（既有行为回归）；实际 emitted=' +
      JSON.stringify(emitted) + '，vis=' + parent.vis + '，警示=' + JSON.stringify(messageCalls))
    assert.strictEqual(parent.vis, false, '父组件 .sync 接收 false（aiPanelVisible 同链路）')
    assert.ok(!findShim(parent.$el, 'ai-chat-wrapper'), '面板容器已从 DOM 卸载（根 v-if）')
    assert.strictEqual(agent._isDestroyed, true, 'AgentTaskPanel 子组件被销毁（既有行为：销毁运行视图，服务端继续、可重开）')
    assert.strictEqual(agent.generation, before.generation + 1, '真实 beforeDestroy 执行：generation++（销毁链史实）')
    assert.strictEqual(agent.responseEpoch, before.epoch + 1, '真实 beforeDestroy 执行：beginStateChange → responseEpoch++（票据失效）')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning' && m[1] === '批量写入执行中或待核实，不能关闭面板'), false,
      '普通 Agent 运行期关闭不得弹「批量写入执行中或待核实」警示，实际: ' + JSON.stringify(messageCalls))
  })

  // ================= P1-A：登记前准备草稿（守卫必须覆盖 prepare 等待期） =================
  await test('P1-A [DOM] 登记前准备草稿（batchRunning=true、workspace.prepare() 尚未返回 → batchRunState=null）点击「关闭」→ 拒绝：visible 不变、update:visible 零发出、面板不销毁、票据 intact', async () => {
    messageCalls.length = 0
    const { parent, chat, agent, emitted } = chatHarness({ agentLocked: true, batchState: null, batchRunning: true })
    await nextFrameTick()
    // 复审 P1 反例前置事实：confirmBatchPlan 在 workspace.prepare() 之前就置 batchRunning=true，
    // 而 registering 计划状态要等 prepare 返回后才写入 → 该窗口 batchRunState 仍为 null。
    assert.strictEqual(agent.batchRunning, true, '准备期 batchRunning=true（prepare 之前置位）')
    assert.strictEqual(agent.batchRunState, null, '准备期 batchRunState 仍为空（复审 P1 漏判时点一）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '初始面板渲染（v-if=true）')
    const before = { generation: agent.generation, epoch: agent.responseEpoch }
    const closeBtn = closeButton(parent.$el)
    assert.ok(closeBtn, '头部「关闭」按钮（el-icon-close）必须存在且可点击')
    assert.strictEqual(closeBtn.dispatchEvent('click'), true, '真实 DOM click 必须可派发')
    await nextFrameTick()
    assert.strictEqual(parent.vis, true,
      '准备期点击「关闭」不得改变 visible（批次票据必须保持有效）；实际 vis=' + parent.vis +
      '，AgentTaskPanel 已销毁=' + agent._isDestroyed + '，generation=' + agent.generation + '（前值 ' + before.generation + '）')
    assert.deepStrictEqual(emitted, [], '不得发出 update:visible（关闭被拒绝）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '面板容器（ai-chat-wrapper）仍在 DOM（v-if 未卸载）')
    assert.strictEqual(chat.$refs.agent, agent, 'AgentTaskPanel 子组件未销毁（同一实例）')
    assert.strictEqual(agent.generation, before.generation, '计划身份票据 generation 未变（销毁链未被触发）')
    assert.strictEqual(agent.responseEpoch, before.epoch, '协调器票据 responseEpoch 未变（销毁链未被触发）')
    assert.strictEqual(agent.batchCloseGuard, true,
      '守护期判定必须覆盖准备期：batchRunning 本身即护栏，不得依赖 batchRunState 是否存在；实际 batchCloseGuard=' + agent.batchCloseGuard)
    assert.strictEqual(chat.batchCloseGuard, true,
      'batchRunning 变化必须经 batch-close-guard 事件同步到 AiChatPanel（否则 close() 仍放行）；实际=' + chat.batchCloseGuard)
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning' && m[1] === '批量写入执行中或待核实，不能关闭面板'), true,
      '必须给出与既有拒绝风格一致的警示，实际: ' + JSON.stringify(messageCalls))
  })

  // ================= P1-B：取消后仍待核实（cancelled ≠ 服务端已收敛） =================
  await test('P1-B [DOM] 取消后仍待核实（phase=cancelled 但服务端计划仍 CANCELLING、存在待核实 Sheet → batchRecoveryAvailable=true）点击「关闭」→ 拒绝，人工核实入口仍渲染可用', async () => {
    messageCalls.length = 0
    const cancelledAwaitingVerify = { phase: 'cancelled', planId: 'plan-cancel-1', planStatus: 'CANCELLING',
      workbookId: 10, branchId: 100, message: '已请求取消；服务端计划仍为 CANCELLING，等待核实落盘结果',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', status: 'EXECUTING', persistedCount: 1, totalBatches: 2,
        runId: 'run-cancel-1', effectId: 'effect-0' }],
      persistedCount: 1, totalBatches: 2 }
    const { parent, chat, agent, emitted } = chatHarness({ agentLocked: true, batchState: cancelledAwaitingVerify, batchRunning: false })
    await nextFrameTick()
    assert.strictEqual(agent.batchRunning, false, '协调器已收尾（batchRunning=false），仅相位为 cancelled')
    assert.strictEqual(agent.batchRecoveryAvailable, true,
      '存在 effect 身份且未全部保存的 Sheet → 有待核实事实（BatchRecoveryAvailable 入口必须提供）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '初始面板渲染（v-if=true）')
    assert.ok(recoveryButton(parent.$el), '人工核实入口（核实批次落盘结果）必须已渲染')
    const before = { generation: agent.generation, epoch: agent.responseEpoch, state: agent.batchRunState, planId: agent.batchRunState.planId }
    const closeBtn = closeButton(parent.$el)
    assert.ok(closeBtn, '头部「关闭」按钮存在且可点击')
    assert.strictEqual(closeBtn.dispatchEvent('click'), true, '真实 DOM click 可派发')
    await nextFrameTick()
    assert.strictEqual(parent.vis, true,
      '待核实期点击「关闭」不得改变 visible（否则丢失计划状态与人工核实入口）；实际 vis=' + parent.vis +
      '，已销毁=' + agent._isDestroyed)
    assert.deepStrictEqual(emitted, [], '不得发出 update:visible（关闭被拒绝）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '面板容器仍在 DOM（v-if 未卸载）')
    assert.strictEqual(chat.$refs.agent, agent, 'AgentTaskPanel 子组件未销毁（同一实例）')
    assert.strictEqual(agent.batchCloseGuard, true,
      'cancelled 但仍有待核实事实时必须继续保护（服务端可能仍 CANCELLING）；实际 batchCloseGuard=' + agent.batchCloseGuard)
    assert.strictEqual(chat.batchCloseGuard, true, 'batchRecoveryAvailable 相关变化必须经 batch-close-guard 事件同步；实际=' + chat.batchCloseGuard)
    assert.strictEqual(agent.batchRunState, before.state, '计划状态对象保持（未被 beginStateChange 复位）')
    assert.strictEqual(agent.batchRunState.planId, before.planId, '计划身份 planId 保持（服务端 CANCELLING 计划可继续核实）')
    assert.strictEqual(agent.generation, before.generation, 'generation 未变')
    assert.strictEqual(agent.responseEpoch, before.epoch, 'responseEpoch 未变')
    const recoveryBtn = recoveryButton(parent.$el)
    assert.ok(recoveryBtn, '拒绝关闭后人工核实入口必须仍渲染')
    assert.ok(!recoveryBtn.attrs.disabled, '人工核实入口必须可用（:disabled="operating || batchRunning" 未触发）')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning' && m[1] === '批量写入执行中或待核实，不能关闭面板'), true,
      '必须给出同款警示，实际: ' + JSON.stringify(messageCalls))
  })

  // ================= P1-D：服务端已确认取消（CANCELLED）保留部分已保存 Sheet → 放行 =================
  // D1 实际投影形状（后端 BatchWriteService.projectPlan）：已创建 Sheet 保留 effectId 与 persistedCount
  // （可 < totalBatches，status=CANCELLED）；未开始 Sheet 为 status='NOT_STARTED'、persistedCount=0、无 effectId。
  const d1CancelledSheets = () => ([
    { sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:D20', rowCount: 20, columnCount: 4, totalBatches: 4,
      status: 'CANCELLED', persistedCount: 3, runId: 'run-cancel-d1', effectId: 'e1' },
    { sheetIndex: 1, sheetId: 'sheet-1', range: 'A1:D20', rowCount: 20, columnCount: 4, totalBatches: 4,
      status: 'NOT_STARTED', persistedCount: 0 }
  ])
  await test('P1-D [DOM] 服务端已确认取消收敛（phase=cancelled、planStatus=CANCELLED）且响应保留 effectId/部分保存/NOT_STARTED 的 Sheet → 点击「关闭」→ 放行（update:visible(false)、面板卸载），batchRecoveryAvailable=false、无核实入口', async () => {
    messageCalls.length = 0
    const convergedCancelledWithPartial = { phase: 'cancelled', planId: 'plan-cancel-d1', planStatus: 'CANCELLED',
      workbookId: 10, branchId: 100, message: '批次计划已取消并确认收敛（已保存部分批次作为事实保留）',
      sheets: d1CancelledSheets(), persistedCount: 3, totalBatches: 8 }
    const { parent, chat, agent, emitted } = chatHarness({ agentLocked: false, batchState: convergedCancelledWithPartial, batchRunning: false })
    await nextFrameTick()
    assert.strictEqual(agent.cancelConverged, true, 'planStatus=CANCELLED → 服务端已确认取消收敛')
    // RED 史实：旧判定把「有 effectId 且未全部保存」当作待核实 → batchRecoveryAvailable=true，此处失败。
    assert.strictEqual(agent.batchRecoveryAvailable, false,
      '已确认取消（CANCELLED）无需人工核实入口；已保存部分作为既成事实保留。实际=' + agent.batchRecoveryAvailable)
    assert.strictEqual(agent.batchCloseGuard, false,
      '已确认取消收敛 → 守护期结束（放行）；不得因 sheets 仍有 effectId/部分保存而拒关。实际=' + agent.batchCloseGuard)
    assert.strictEqual(chat.batchCloseGuard, false, 'cancelConverged 变化必须经 batch-close-guard 事件同步到 AiChatPanel')
    // 已保存部分与未开始 Sheet 作为事实保留展示（不因放行而丢弃 D1 投影）。
    const panelText = parent.$el.textContent || ''
    assert.ok(panelText.indexOf('已保存 3/4') >= 0, '已保存批次事实必须如实展示（已保存 3/4）；实际面板文本: ' + panelText)
    assert.ok(panelText.indexOf('未开始') >= 0, '未开始 Sheet（NOT_STARTED）必须如实展示')
    assert.ok(!recoveryButton(parent.$el), '人工核实入口不得渲染（服务端已确认取消收敛）')
    const closeBtn = closeButton(parent.$el)
    assert.ok(closeBtn, '头部「关闭」按钮存在且可点击')
    assert.strictEqual(closeBtn.dispatchEvent('click'), true, '真实 DOM click 可派发')
    await nextFrameTick()
    assert.deepStrictEqual(emitted, [false], '必须发出恰一次 update:visible(false)（已确认取消放行）')
    assert.strictEqual(parent.vis, false, '父组件 .sync 接收 false')
    assert.ok(!findShim(parent.$el, 'ai-chat-wrapper'), '面板容器已从 DOM 卸载（根 v-if）')
    assert.strictEqual(agent._isDestroyed, true, 'AgentTaskPanel 子组件被销毁（既有行为）')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning'), false, '已确认取消放行不得弹「待核实」警示')
  })

  // ================= P1-E：服务端仍在 CANCELLING（未收敛）→ 继续保护 =================
  await test('P1-E [DOM] 同一 D1 投影形状但 planStatus=CANCELLING（服务端仍在核实收口）→ 点击「关闭」拒绝，人工核实入口仍渲染可用', async () => {
    messageCalls.length = 0
    const cancellingWithPartial = { phase: 'cancelled', planId: 'plan-cancel-d2', planStatus: 'CANCELLING',
      workbookId: 10, branchId: 100, message: '已请求取消；服务端计划仍为 CANCELLING，等待核实落盘结果',
      sheets: d1CancelledSheets(), persistedCount: 3, totalBatches: 8 }
    const { parent, chat, agent, emitted } = chatHarness({ agentLocked: true, batchState: cancellingWithPartial, batchRunning: false })
    await nextFrameTick()
    assert.strictEqual(agent.cancelConverged, false, 'planStatus=CANCELLING → 未收敛（不得凭 sheets 形状推断）')
    assert.strictEqual(agent.batchRecoveryAvailable, true, '存在 effectId 且未全部保存 → 需人工核实入口')
    assert.strictEqual(agent.batchCloseGuard, true, 'CANCELLING 未收敛 → 继续保护（拒绝关闭）')
    assert.strictEqual(chat.batchCloseGuard, true, '保护信号必须同步到 AiChatPanel')
    assert.ok(recoveryButton(parent.$el), '人工核实入口必须已渲染')
    assert.strictEqual(closeButton(parent.$el).dispatchEvent('click'), true, '真实 DOM click 可派发')
    await nextFrameTick()
    assert.strictEqual(parent.vis, true, '未收敛期点击「关闭」不得改变 visible；实际 vis=' + parent.vis)
    assert.deepStrictEqual(emitted, [], '不得发出 update:visible（关闭被拒绝）')
    assert.ok(findShim(parent.$el, 'ai-chat-wrapper'), '面板容器仍在 DOM（v-if 未卸载）')
    assert.strictEqual(chat.$refs.agent, agent, 'AgentTaskPanel 子组件未销毁（同一实例）')
    assert.strictEqual(agent._isDestroyed, false, '组件未销毁')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning' && m[1] === '批量写入执行中或待核实，不能关闭面板'), true,
      '必须给出同款警示，实际: ' + JSON.stringify(messageCalls))
  })

  // ================= P1-C：核实收敛后放行（守护期不得无限扩大） =================
  await test('P1-C [DOM] 核实收敛后放行：phase=cancelled 且无待核实 Sheet（sheets=[]）与 phase=completed 两例点击「关闭」→ 既有放行行为回归（update:visible(false)、面板卸载、销毁链如实执行）', async () => {
    // 例一：cancelled 已收敛（无待核实事实 → batchRecoveryAvailable=false）。
    messageCalls.length = 0
    const convergedCancelled = { phase: 'cancelled', planId: 'plan-cancel-2', planStatus: 'CANCELLED',
      workbookId: 10, branchId: 100, message: '批次计划已取消并完成落盘核实', sheets: [], persistedCount: 1, totalBatches: 2 }
    const first = chatHarness({ agentLocked: false, batchState: convergedCancelled, batchRunning: false })
    await nextFrameTick()
    assert.strictEqual(first.agent.batchRunning, false, '取消已收敛（batchRunning=false）')
    assert.strictEqual(first.agent.batchRecoveryAvailable, false, '无待核实 Sheet → 人工核实入口不再提供（收敛结果已放行）')
    assert.strictEqual(first.agent.batchCloseGuard, false, 'cancelled 且无待核实事实 → 守护期结束（放行）')
    assert.strictEqual(first.chat.batchCloseGuard, false, '放行信号必须同步到 AiChatPanel（否则误拦）')
    assert.ok(closeButton(first.parent.$el), '头部「关闭」按钮存在')
    assert.strictEqual(closeButton(first.parent.$el).dispatchEvent('click'), true, '真实 DOM click 可派发')
    await nextFrameTick()
    assert.deepStrictEqual(first.emitted, [false], '必须发出恰一次 update:visible(false)（收敛后放行）')
    assert.strictEqual(first.parent.vis, false, '父组件 .sync 接收 false')
    assert.ok(!findShim(first.parent.$el, 'ai-chat-wrapper'), '面板容器已从 DOM 卸载（根 v-if）')
    assert.strictEqual(first.agent._isDestroyed, true, 'AgentTaskPanel 子组件被销毁（既有行为）')
    assert.strictEqual(first.agent.generation, 1, '真实 beforeDestroy 执行：generation++')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning'), false, '收敛后放行不得弹警示')

    // 例二：completed 终态（P2-05 连续计划流语义，与 G2 同源但此处校验 batchCloseGuard 为 false）。
    messageCalls.length = 0
    const completed = { phase: 'completed', planId: 'plan-close-3', workbookId: 10, branchId: 100,
      message: '全部 Sheet 已保存并核实：2/2 批',
      sheets: [{ sheetIndex: 0, sheetId: 'sheet-0', range: 'A1:B2', status: 'COMPLETED', persistedCount: 2, totalBatches: 2, runId: 'run-close-3', effectId: 'effect-0' }],
      persistedCount: 2, totalBatches: 2 }
    const second = chatHarness({ agentLocked: false, batchState: completed, batchRunning: false })
    await nextFrameTick()
    assert.strictEqual(second.agent.batchCloseGuard, false, 'completed 终态 → 守护期结束（放行）')
    assert.strictEqual(second.chat.batchCloseGuard, false, '放行信号必须同步到 AiChatPanel')
    assert.ok(closeButton(second.parent.$el), '头部「关闭」按钮存在')
    assert.strictEqual(closeButton(second.parent.$el).dispatchEvent('click'), true, '真实 DOM click 可派发')
    await nextFrameTick()
    assert.deepStrictEqual(second.emitted, [false], 'completed 终态关闭必须发出恰一次 update:visible(false)')
    assert.strictEqual(second.parent.vis, false, '父组件 .sync 接收 false')
    assert.strictEqual(second.agent._isDestroyed, true, 'AgentTaskPanel 子组件被销毁（既有行为）')
    assert.strictEqual(messageCalls.some(m => m[0] === 'warning'), false, 'completed 终态放行不得弹警示')
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C5_D3_REVIEW2_CLOSE_GUARD_DOM_SHIM_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
