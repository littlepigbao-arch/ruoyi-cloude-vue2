<template>
  <div v-if="visible" class="ai-chat-wrapper" :class="wrapperClasses">
    <!-- 收起态：悬浮圆按钮 -->
    <button
      v-if="collapsed"
      ref="fab"
      type="button"
      class="ai-fab"
      :class="{ 'ai-fab--docked': docked, 'ai-fab--busy': agentBusy || agentLocked || loading }"
      :style="docked ? null : fabStyle"
      @click="expand"
      aria-label="展开 AI 助手"
      title="展开 AI 助手"
    >
      <i class="el-icon-chat-dot-round"></i>
      <span v-if="agentBusy || agentLocked || loading" class="ai-fab__pulse" />
    </button>

    <!-- 展开态：完整面板（默认右侧停靠分栏，支持宽/窄及悬浮拖拽） -->
    <div
      v-show="!collapsed"
      ref="panel"
      class="ai-panel"
      :class="panelClasses"
      :style="docked ? null : panelStyle"
    >
      <!-- 标题栏（悬浮模式下可拖拽） -->
      <div class="ai-panel__header" :class="{ 'ai-panel__header--draggable': !docked }" @mousedown="onHeaderMouseDown">
        <div class="ai-panel__brand">
          <span class="ai-panel__logo" :class="{ 'ai-panel__logo--task': agentMode }">
            <i :class="agentMode ? 'el-icon-cpu' : 'el-icon-magic-stick'"></i>
          </span>
          <span class="ai-panel__title">AI 助手</span>
          <span v-if="agentBusy || agentLocked || loading" class="ai-panel__live-dot" title="处理中" />
          <span class="ai-panel__source" v-if="lastSource">{{ lastSourceLabel }}</span>
        </div>
        <div class="ai-panel__actions" @mousedown.stop>
          <el-tooltip content="本地模式：纯前端解析，无需后端" placement="bottom">
            <el-switch
              :value="useMock"
              @change="onMockChange"
              active-text="本地"
              inactive-text=""
              :width="44"
            />
          </el-tooltip>
          <el-tooltip :content="wide ? '切换标准宽度' : '切换宽屏视图'" placement="bottom">
            <el-button
              type="text"
              :icon="wide ? 'el-icon-c-scale-to-original' : 'el-icon-full-screen'"
              class="ai-panel__btn"
              :aria-label="wide ? '切换标准宽度' : '切换宽屏视图'"
              @click="toggleWide"
            />
          </el-tooltip>
          <el-tooltip :content="docked ? '切换为悬浮窗' : '停靠到右侧栏'" placement="bottom">
            <el-button
              type="text"
              :icon="docked ? 'el-icon-copy-document' : 'el-icon-s-fold'"
              class="ai-panel__btn"
              :aria-label="docked ? '切换为悬浮窗' : '停靠到右侧栏'"
              @click="toggleDock"
            />
          </el-tooltip>
          <el-tooltip content="清空对话" placement="bottom">
            <el-button
              type="text"
              icon="el-icon-delete"
              class="ai-panel__btn"
              aria-label="清空对话"
              @click="clearMessages"
            />
          </el-tooltip>
          <el-tooltip content="收起" placement="bottom">
            <el-button
              type="text"
              icon="el-icon-minus"
              class="ai-panel__btn"
              aria-label="收起 AI 助手"
              @click="collapse"
            />
          </el-tooltip>
          <el-tooltip content="关闭" placement="bottom">
            <el-button
              type="text"
              icon="el-icon-close"
              class="ai-panel__btn"
              aria-label="关闭 AI 助手"
              @click="close"
            />
          </el-tooltip>
        </div>
      </div>

      <!-- 固定模式切换条（不随内容滚动） -->
      <div class="ai-mode-bar">
        <div class="ai-mode-segmented">
          <button
            type="button"
            class="ai-mode-tab"
            :class="{ 'ai-mode-tab--active': !agentMode }"
            :aria-pressed="agentMode ? 'false' : 'true'"
            :disabled="modeSwitchDisabled"
            @click="switchMode(false)"
          >
            <i class="el-icon-chat-dot-round"></i>
            <span>对话模式</span>
          </button>
          <button
            type="button"
            class="ai-mode-tab ai-mode-tab--task"
            :class="{ 'ai-mode-tab--active': agentMode }"
            :aria-pressed="agentMode ? 'true' : 'false'"
            :disabled="modeSwitchDisabled || !agentCanPlan"
            @click="switchMode(true)"
          >
            <i class="el-icon-s-operation"></i>
            <span>任务模式</span>
            <span v-if="agentBusy" class="ai-mode-tab__dot" />
          </button>
        </div>
        <span class="ai-mode-hint">
          {{ agentMode ? '多步规划 · 计划执行 · 受控写回' : '快速问答 · 单轮指令 · 只读查询' }}
        </span>
      </div>

      <!-- 主内容区 -->
      <div ref="body" class="ai-panel__body" :class="{ 'ai-panel__body--task': agentMode }">
        <agent-task-panel
          ref="agent"
          :workbook-id="workbookId"
          :workspace="agentWorkspace"
          :embedded-mode="true"
          :view-mode="agentMode ? 'task' : 'chat'"
          @mode="agentMode = $event"
          @busy="agentBusy = $event"
          @capabilities="onAgentCapabilities"
          @ordinary-result="onOrdinaryResult"
          @batch-close-guard="batchCloseGuard = $event"
        />

        <div v-if="messages.length === 0 && !agentMode" class="ai-empty">
          <div class="ai-empty__icon">
            <i class="el-icon-chat-line-square"></i>
          </div>
          <p class="ai-empty__title">输入中文指令操纵或查询表格</p>
          <p class="ai-empty__sub">支持单元格修改、格式调整、公式求和与只读数据检索</p>
          <div class="ai-empty__chips">
            <button
              v-for="q in quickCommands"
              :key="q"
              type="button"
              class="ai-empty__chip"
              :disabled="!workbook || readOnly || agentLocked"
              @click="sendQuick(q)"
            >{{ q }}</button>
          </div>
        </div>

        <div v-if="messages.length === 0 && agentMode" class="ai-empty ai-empty--task">
          <div class="ai-empty__icon ai-empty__icon--task">
            <i class="el-icon-cpu"></i>
          </div>
          <p class="ai-empty__title">描述分析或批量处理目标</p>
          <p class="ai-empty__sub">Agent 将自动拆解步骤、查询验证并受控落盘，关键操作需人工确认</p>
          <div class="ai-empty__chips">
            <button
              v-for="q in taskQuickCommands"
              :key="q"
              type="button"
              class="ai-empty__chip ai-empty__chip--task"
              :disabled="!workbook || readOnly || agentLocked"
              @click="sendQuick(q)"
            >{{ q }}</button>
          </div>
        </div>

        <div v-if="messages.length > 0" class="ai-messages-list">
          <div
            v-for="(msg, i) in messages"
            :key="i"
            class="ai-msg"
            :class="msg.role === 'user' ? 'ai-msg--user' : 'ai-msg--ai'"
          >
            <div class="ai-msg__bubble" :class="{ 'ai-msg__bubble--error': msg.error }">
              <pre class="ai-msg__content">{{ msg.content }}</pre>
            </div>
            <!-- AI 消息的操作日志卡片 -->
            <div
              v-if="msg.role === 'assistant' && msg.execResults && msg.execResults.length"
              class="exec-card"
            >
              <div class="exec-card__summary">
                <span>共 {{ msg.execResults.length }} 条操作</span>
                <span class="exec-ok">成功 {{ msg.summary.ok }}</span>
                <span class="exec-fail" v-if="msg.summary.failed">失败 {{ msg.summary.failed }}</span>
                <span v-if="msg.notes && msg.notes.length" class="exec-notes">（{{ msg.notes.join('；') }}）</span>
              </div>
              <div
                v-for="(r, ri) in msg.execResults"
                :key="ri"
                class="exec-item"
              >
                <div class="exec-item__head">
                  <i
                    :class="r.ok ? 'el-icon-success' : 'el-icon-error'"
                    :style="{ color: r.ok ? '#16a34a' : '#dc2626' }"
                  ></i>
                  <span class="exec-type">{{ r.type }}</span>
                  <span class="exec-range" v-if="r.range">{{ r.range }}</span>
                  <span class="exec-error" v-if="!r.ok">：{{ r.error }}</span>
                  <span class="exec-note" v-if="r.note">（{{ r.note }}）</span>
                </div>
                <read-display-result v-if="r.result" :result="r.result" />
              </div>
            </div>
            <!-- 阶段 2B：普通聊天只读查询结果（后端 ChatResponse.queryResult，旧响应无此字段） -->
            <div
              v-if="msg.role === 'assistant' && msg.queryResult"
              class="query-card"
            >
              <div class="query-card__summary">
                <span class="query-card__title">只读查询</span>
                <span class="query-card__page">{{ msg.queryResult.pageLabel }}</span>
                <span v-if="!msg.queryResult.complete" class="query-card__warn">查询未完成：{{ msg.queryResult.reason }}</span>
                <span v-else-if="msg.queryResult.matched === 0" class="query-card__ok">没有命中记录</span>
              </div>
              <p class="query-card__source">
                来源版本 {{ msg.queryResult.revisionShort || '未知' }}
                <span v-if="msg.queryResult.versionMatch === false" class="query-card__warn">
                  （基于服务器版本；页面加载版本 {{ msg.queryResult.clientRevisionShort || '未知' }} 可能已过期）
                </span>
                <span v-else-if="msg.queryResult.truncated" class="query-card__warn">（来源快照被裁剪，无法保证全量）</span>
              </p>
              <div v-if="msg.queryResult.hits.length" class="query-card__table-wrap">
                <table class="query-card__table">
                  <thead>
                    <tr><th>Sheet</th><th>地址</th><th>命中值</th><th>所需列值</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="(hit, hi) in msg.queryResult.hits" :key="hi">
                      <td>{{ hit.sheetName || hit.sheetId }}</td>
                      <td class="mono">{{ hit.address }}</td>
                      <td>{{ hit.matchedValue }}</td>
                      <td>
                        <span v-for="(cell, ci) in hit.values" :key="ci" class="query-card__cell">{{ cell.label }}={{ cell.value }}</span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <!-- 阶段 2B 复审 P2：服务端分页续查（仅 complete 且仍有下一页时出现） -->
              <div v-if="msg.queryResult.complete && msg.queryResult.hasMore" class="query-card__more">
                <el-button
                  type="text"
                  size="mini"
                  class="query-card__more-btn"
                  :loading="msg.queryLoading === true"
                  :disabled="msg.queryLoading === true || msg.queryStale === true || readOnly"
                  @click="loadMoreQuery(msg)"
                >加载更多（剩余 {{ msg.queryResult.remaining }} 条）</el-button>
                <span v-if="msg.queryLoadError" class="query-card__warn">{{ msg.queryLoadError }}</span>
              </div>
            </div>
          </div>
        </div>

        <div v-if="loading" class="ai-loading">
          <i class="el-icon-loading"></i>
          <span>{{ agentMode ? '正在启动任务规划' : 'AI 思考中' }}{{ execProgress ? ' (' + execProgress + ')' : '' }}...</span>
        </div>
      </div>

      <!-- 输入区 -->
      <div class="ai-panel__footer" :class="{ 'ai-panel__footer--task': agentMode }">
        <div class="ai-composer">
          <el-input
            v-model="input"
            type="textarea"
            :rows="2"
            resize="none"
            :placeholder="composerPlaceholder"
            :disabled="!workbook || loading || readOnly || agentLocked"
            @keydown.native.ctrl.enter="send"
            @keydown.native.meta.enter="send"
          />
          <div class="ai-panel__send-row">
            <div class="ai-panel__quicks">
              <el-button
                v-for="q in activeQuickCommands"
                :key="q"
                type="text"
                size="mini"
                class="ai-quick-btn"
                :disabled="readOnly || !workbook || agentLocked"
                @click="sendQuick(q)"
              >{{ q }}</el-button>
            </div>
            <el-button
              type="primary"
              size="mini"
              :class="{ 'ai-send-btn--task': agentMode }"
              icon="el-icon-s-promotion"
              :loading="loading"
              :disabled="!workbook || !input.trim() || readOnly || agentLocked"
              @click="send"
            >{{ agentMode ? '启动任务' : '发送' }}</el-button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { sendChat, getHistory, queryChatPage } from '@/api/ai/chat'
import { collectContext } from '../univer-context'
import { executeActions } from '../univer-action-executor'
import { createOperationId } from '../change-capture'
import { classifyAiActions } from '../controlled-write-executor'
import ReadDisplayResult from './ReadDisplayResult.vue'
import AgentTaskPanel from './AgentTaskPanel.vue'
import { buildChatQueryFields, buildQueryResultView, appendQueryPage, classifyQueryPageError } from '../agent-query-view'

const QUICK_COMMANDS = [
  '把A1改成100',
  '清空B2:D10',
  '合并A1:C1',
  'B2:B5求和填到D1',
  '撤销'
]

const TASK_QUICK_COMMANDS = [
  '统计各分类汇总并生成新表',
  '检查表格空值与异常行',
  '按月份汇总金额并写入结果表'
]

const STORAGE_POS = 'aiPanel.pos'
const STORAGE_COLLAPSED = 'aiPanel.collapsed'
const STORAGE_DOCKED = 'aiPanel.docked'
const STORAGE_WIDE = 'aiPanel.wide'
const STORAGE_CONVERSATION = 'aiPanel.conversationId'

export default {
  name: 'AiChatPanel',
  components: { ReadDisplayResult, AgentTaskPanel },
  props: {
    univerAPI: { type: Object, default: null },
    workbook: { type: Object, default: null },
    workbookId: { type: [Number, String], default: null },
    agentWorkspace: { type: Object, required: true },
    agentLocked: { type: Boolean, default: false },
    readOnly: { type: Boolean, default: false },
    visible: { type: Boolean, default: true },
    useMock: { type: Boolean, default: false },
    allowMockFallback: { type: Boolean, default: true },
    largeDataMode: { type: Boolean, default: false },
    workbookStats: { type: Object, default: () => ({}) }
  },
  data() {
    return {
      collapsed: false,
      docked: true,
      wide: false,
      agentMode: false,
      agentBusy: false,
      agentCanPlan: false,
      // C5-D3 复审二轮 P2：批次专属关闭护栏信号（AgentTaskPanel 经 batch-close-guard 事件同步）。
      // 仅批次计划存在且相位未收敛（registering/…/cancelling/VERIFY_REQUIRED/failed/未知）时为 true；
      // completed/cancelled 收敛终态与无批次计划（普通 Agent 路径）恒为 false。close() 依据本信号
      // 拒绝关闭——agentLocked 是共享工作区锁（普通受控任务运行期同样为 true），不再作为关闭依据。
      batchCloseGuard: false,
      panelPos: { x: 80, y: 120 },
      messages: [],
      conversationId: null,
      input: '',
      loading: false,
      execProgress: '',
      dragging: false,
      dragStart: null,
      lastSource: null,
      quickCommands: QUICK_COMMANDS,
      taskQuickCommands: TASK_QUICK_COMMANDS
    }
  },
  computed: {
    currentUserId() {
      return this.$store && this.$store.getters && this.$store.getters.id
    },
    wrapperClasses() {
      if (this.collapsed) return 'ai-chat-wrapper--collapsed'
      if (this.docked) return ['ai-chat-wrapper--docked', { 'ai-chat-wrapper--wide': this.wide }]
      return 'ai-chat-wrapper--floating'
    },
    panelClasses() {
      return {
        'ai-panel--docked': this.docked,
        'ai-panel--floating': !this.docked,
        'ai-panel--wide': this.wide,
        'ai-panel--task': this.agentMode
      }
    },
    modeSwitchDisabled() {
      return this.agentBusy || this.loading
    },
    activeQuickCommands() {
      return this.agentMode ? this.taskQuickCommands : this.quickCommands
    },
    composerPlaceholder() {
      if (this.readOnly) return '历史版本为只读预览'
      if (!this.workbook) return '表格引擎尚未就绪'
      if (this.agentMode) return '描述多步任务目标，Ctrl+Enter 启动规划执行'
      return '输入指令，Ctrl+Enter 发送'
    },
    panelStyle() {
      return {
        transform: 'translate3d(' + this.panelPos.x + 'px, ' + this.panelPos.y + 'px, 0)'
      }
    },
    fabStyle() {
      return {
        transform: 'translate3d(' + this.panelPos.x + 'px, ' + this.panelPos.y + 'px, 0)'
      }
    },
    lastSourceLabel() {
      if (!this.lastSource) return ''
      if (this.lastSource === 'mock') return '本地模式'
      if (this.lastSource === 'mock-fallback') return '兜底模式'
      return ''
    }
  },
  watch: {
    messages: {
      handler() {
        this.$nextTick(this.scrollToBottom)
      },
      deep: true
    },
    loading() {
      this.$nextTick(this.scrollToBottom)
    },
    visible(value) {
      if (value) this.$nextTick(this.onViewportResize)
    },
    workbookId(newId, oldId) {
      if (String(newId) === String(oldId)) return
      this.switchConversationContext()
    },
    currentUserId(newId, oldId) {
      if (String(newId) === String(oldId)) return
      this.switchConversationContext()
    }
  },
  mounted() {
    this.restoreState()
    window.addEventListener('resize', this.onViewportResize)
    this.$nextTick(this.onViewportResize)
    this.loadHistory()
  },
  beforeDestroy() {
    window.removeEventListener('resize', this.onViewportResize)
    this.unbindDrag()
  },
  created() {},
  methods: {
    switchConversationContext() {
      this.messages = []
      this.conversationId = null
      this.restoreConversation()
      this.loadHistory()
    },
    // ============ 状态控制 ============
    onAgentCapabilities(caps) {
      if (caps && typeof caps === 'object') {
        this.agentCanPlan = !!(caps.controlledWritesEnabled || caps.snapshotWritesEnabled)
      }
    },
    switchMode(nextMode) {
      const target = !!nextMode
      if (this.modeSwitchDisabled || this.agentMode === target || (target && !this.agentCanPlan)) return
      const agent = this.$refs.agent
      if (agent && typeof agent.setAgentMode === 'function') {
        agent.setAgentMode(target)
      } else {
        this.agentMode = target
      }
    },
    toggleDock() {
      this.docked = !this.docked
      this.$nextTick(this.onViewportResize)
      this.persistState()
      this.$emit('layout-change')
    },
    toggleWide() {
      this.wide = !this.wide
      this.$nextTick(this.onViewportResize)
      this.persistState()
      this.$emit('layout-change')
    },
    collapse() {
      this.collapsed = true
      this.$nextTick(this.onViewportResize)
      this.persistState()
      this.$emit('layout-change')
    },
    expand() {
      this.collapsed = false
      this.$nextTick(this.onViewportResize)
      this.persistState()
      this.$emit('layout-change')
    },
    close() {
      // C5-D3 复审二轮 P1：批次执行/待核实期间拒绝关闭面板——根 v-if="visible" 卸载会销毁
      // AgentTaskPanel（beforeDestroy: generation++ / responseEpoch++），协调器票据失效并清空计划
      // 状态，用户将同时失去取消与人工核实入口。文案风格与既有 clearMessages 的拒绝先例一致。
      // C5-D3 复审二轮 P2 整改：护栏依据由 agentLocked（共享工作区锁，普通受控任务运行期同样为
      // true）改为批次专属信号 batchCloseGuard（AgentTaskPanel 经 batch-close-guard 事件同步）。
      // 批次守护期 = batchRunning（准备/登记/执行，含 prepare 等待且计划状态未写入的窗口）
      // ∪ 非终态相位 ∪ cancelled 但仍有待核实事实（服务端可能仍 CANCELLING）；
      // completed 或已核实收敛的 cancelled 放行。普通 Agent 运行期关闭恢复既有放行行为
      // （销毁运行视图、服务端继续、可重开）——回归测试
      // c5-d3-review2-close-guard-regression.cjs G1/G2/N/P1-A/P1-B/P1-C。
      if (this.batchCloseGuard) { this.$message.warning('批量写入执行中或待核实，不能关闭面板'); return }
      this.$emit('update:visible', false)
      this.$emit('layout-change')
    },
    onMockChange(v) {
      this.$emit('update:useMock', v)
    },
    clearMessages() {
      if (this.agentLocked) return this.$message.warning('请先停止或完成当前任务，再开始新会话')
      this.messages = []
      this.conversationId = null
      this.lastSource = null
      const key = this.conversationStorageKey()
      if (key) {
        try { localStorage.removeItem(key) } catch (e) { /* ignore */ }
      }
    },

    // ============ 拖拽 ============
    keepFloatingInViewport(position) {
      if (this.docked || !this.visible) return
      const element = this.collapsed ? this.$refs.fab : this.$refs.panel
      if (!element) return
      const viewport = document.documentElement
      const maxX = Math.max(0, (viewport.clientWidth || window.innerWidth) - element.offsetWidth)
      const maxY = Math.max(0, (viewport.clientHeight || window.innerHeight) - element.offsetHeight)
      this.panelPos = {
        x: Math.max(0, Math.min(maxX, position.x)),
        y: Math.max(0, Math.min(maxY, position.y))
      }
    },
    onViewportResize() {
      this.keepFloatingInViewport(this.panelPos)
    },
    onHeaderMouseDown(e) {
      if (this.collapsed || this.docked || e.button !== 0) return
      // 点击按钮区域不拖拽（按钮已 stop，这里再兜底）
      if (e.target.closest('.ai-panel__actions')) return
      this.dragging = true
      this.dragStart = {
        mx: e.clientX,
        my: e.clientY,
        x: this.panelPos.x,
        y: this.panelPos.y,
        userSelect: document.body.style.userSelect
      }
      document.addEventListener('mousemove', this.onDragMove)
      document.addEventListener('mouseup', this.onDragEnd)
      document.body.style.userSelect = 'none'
    },
    onDragMove(e) {
      if (!this.dragging) return
      const dx = e.clientX - this.dragStart.mx
      const dy = e.clientY - this.dragStart.my
      this.keepFloatingInViewport({ x: this.dragStart.x + dx, y: this.dragStart.y + dy })
    },
    onDragEnd() {
      if (!this.dragging) return
      this.unbindDrag()
      this.persistState()
    },
    unbindDrag() {
      document.removeEventListener('mousemove', this.onDragMove)
      document.removeEventListener('mouseup', this.onDragEnd)
      if (this.dragStart) document.body.style.userSelect = this.dragStart.userSelect
      this.dragging = false
      this.dragStart = null
    },

    // ============ 持久化 ============
    persistState() {
      try {
        localStorage.setItem(STORAGE_POS, JSON.stringify(this.panelPos))
        localStorage.setItem(STORAGE_COLLAPSED, this.collapsed ? '1' : '0')
        localStorage.setItem(STORAGE_DOCKED, this.docked ? '1' : '0')
        localStorage.setItem(STORAGE_WIDE, this.wide ? '1' : '0')
      } catch (e) {
        // ignore
      }
    },
    restoreState() {
      try {
        const pos = localStorage.getItem(STORAGE_POS)
        if (pos) {
          const p = JSON.parse(pos)
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) this.panelPos = p
        }
        this.collapsed = localStorage.getItem(STORAGE_COLLAPSED) === '1'
        const savedDocked = localStorage.getItem(STORAGE_DOCKED)
        if (savedDocked === '0' || savedDocked === '1') this.docked = savedDocked === '1'
        this.wide = localStorage.getItem(STORAGE_WIDE) === '1'
      } catch (e) {
        // ignore
      }
      this.restoreConversation()
    },
    conversationStorageKey() {
      const userId = this.currentUserId
      return !userId || this.workbookId === null || this.workbookId === undefined
        ? null
        : STORAGE_CONVERSATION + '.' + String(userId) + '.' + String(this.workbookId)
    },
    restoreConversation() {
      const key = this.conversationStorageKey()
      if (!key) return
      try { this.conversationId = localStorage.getItem(key) || null } catch (e) { /* ignore */ }
    },

    // ============ 发送 ============
    /** 阶段 2B：可选透传当前分支与已加载草稿版本；取不到就不传，不编造。 */
    chatQueryFields() {
      const workspace = this.agentWorkspace || {}
      let identity = null
      let loadedRevision = null
      try { identity = typeof workspace.getIdentity === 'function' ? workspace.getIdentity() : null } catch (e) { identity = null }
      try { loadedRevision = typeof workspace.getLoadedRevision === 'function' ? workspace.getLoadedRevision() : null } catch (e) { loadedRevision = null }
      return buildChatQueryFields({ branchId: identity && identity.branchId, loadedRevision })
    },
    sendQuick(text) {
      this.input = text
      this.send()
    },
    async send() {
      const userText = (this.input || '').trim()
      if (!userText || this.loading || !this.workbook || this.readOnly || this.agentLocked) return
      this.lastSource = null
      if (this.agentMode) {
        this.input = ''
        this.messages.push({ role: 'user', content: userText })
        this.loading = true
        try { await this.$refs.agent.start(userText, this.conversationId) }
        catch (e) { this.messages.push({ role: 'assistant', content: e.message, error: true }) }
        finally { this.loading = false }
        return
      }
      const workbook = this.workbook
      const workbookId = this.workbookId
      this.input = ''
      this.messages.push({ role: 'user', content: userText })
      this.loading = true
      this.execProgress = ''
      try {
        const context = collectContext(workbook, {
          largeDataMode: this.largeDataMode,
          sheetStats: (this.workbookStats && this.workbookStats.sheets) || {}
        })
        if (context) context.workbookId = workbookId
        const operationId = createOperationId()
        const authorization = this.agentWorkspace.captureWorkbookAuthorization && this.$refs.agent && this.$refs.agent.captureWorkbookWriteAuthorization ? this.$refs.agent.captureWorkbookWriteAuthorization() : null
        const queryFields = this.chatQueryFields()
        const resp = await sendChat(
          {
            message: userText,
            conversationId: this.conversationId,
            context: context,
            clientMeta: { locale: 'zh-CN', univerVersion: '0.25.1', controlledWriteTransport: 2 },
            ...queryFields
          },
          { useMock: this.useMock, allowMockFallback: this.allowMockFallback }
        )
        // 远端响应回来前可能已切换文档，不能把旧计划应用到新工作簿。
        if (this.workbook !== workbook || String(this.workbookId) !== String(workbookId)) return
        if (resp && resp.source) this.lastSource = resp.source
        if (resp && resp.data && resp.data.conversationId) {
          this.conversationId = resp.data.conversationId
          const key = this.conversationStorageKey()
          if (key) {
            try { localStorage.setItem(key, this.conversationId) } catch (e) { /* ignore */ }
          }
        }
        const actions = (resp && resp.data && resp.data.actions) || []
        // 阶段 2B：后端 queryResult 为可选字段（NON_NULL）；旧响应为 undefined，视图为 null。
        const queryResult = buildQueryResultView(resp && resp.data && resp.data.queryResult)
        const mode = classifyAiActions(actions, this.$refs.agent && this.$refs.agent.controlledActions)
        if (mode === 'controlled-values') {
          const conversation = resp.source ? null : this.conversationId
          const run = await this.$refs.agent.startActions(actions, conversation, authorization, operationId, userText)
          if (this.workbook !== workbook || String(this.workbookId) !== String(workbookId)) return
          this.messages.push({ role: 'assistant', content: '正在受控执行，结果与草稿保存完成后会在此回复。',
            controlledRunId: run.runId, proposedReply: (resp.data && resp.data.reply) || '', controlledStatus: run.status,
            queryResult })
          return
        }
        // Only the explicitly classified read/display group reaches the legacy local dispatcher.
        let exec
        this.$emit('execution-state', true)
        try {
          exec = executeActions(this.univerAPI, this.workbook, actions, {
            continueOnError: false,
            onProgress: (i, total) => {
              this.execProgress = i + 1 + '/' + total
            }
          })
        } finally {
          this.$emit('execution-state', false)
        }
        this.messages.push({
          role: 'assistant',
          content: (resp && resp.data && resp.data.reply) || '(无回复)',
          execResults: exec.results,
          summary: exec.summary,
          notes: exec.notes,
          queryResult
        })
        // Read/display never emits a mutation or schedules Working State autosave.
      } catch (e) {
        this.messages.push({
          role: 'assistant',
          content: '执行失败：' + (e && e.message ? e.message : String(e)),
          error: true
        })
      } finally {
        this.loading = false
        this.execProgress = ''
      }
    },

    /**
     * 阶段 2B 复审 P2：查询卡片「加载更多」。
     * 状态机：仅在 `complete && hasMore` 时可加载；加载中禁止并发重复点击；成功按
     * sheetId+address 去重追加并刷新 returned/remaining/hasMore/nextCursor；来源 revision 变化
     * 或 409 + QUERY_CURSOR_STALE/INVALID → stale（显示「查询来源或条件已变化，请重新提问」并禁用
     * 按钮，绝不合并两个版本的数据）；其它错误（如 409 非法 spec）只显示明确错误、不追加、保留按钮。
     * 旧响应没有 queryResult 时模板不会渲染本入口，行为完全不变。
     */
    async loadMoreQuery(message) {
      const view = message && message.queryResult
      if (!view || view.complete !== true || view.hasMore !== true) return
      if (message.queryLoading === true || message.queryStale === true) return
      if (this.readOnly) return
      if (this.workbookId === null || this.workbookId === undefined || this.workbookId === '') {
        this.$set(message, 'queryLoadError', '缺少工作簿标识，无法继续加载')
        return
      }
      if (!view.nextCursor || !view.query || typeof view.query !== 'object') {
        this.$set(message, 'queryLoadError', '查询条件不可用，请重新提问')
        return
      }
      const workbook = this.workbook
      const workbookId = this.workbookId
      const spec = Object.assign({}, view.query, { cursor: view.nextCursor })
      this.$set(message, 'queryLoading', true)
      this.$set(message, 'queryLoadError', '')
      try {
        const page = await queryChatPage({ workbookId, spec })
        // 远端响应回来前可能已切换文档：旧文档的查询结果不能追加到新视图。
        if (this.workbook !== workbook || String(this.workbookId) !== String(workbookId)) return
        const merged = appendQueryPage(view, page)
        if (merged.stale) {
          this.$set(message, 'queryStale', true)
          this.$set(message, 'queryLoadError', '查询来源或条件已变化，请重新提问')
          return
        }
        if (!merged.applied || !merged.view) {
          this.$set(message, 'queryLoadError', '查询接口返回异常：结果无法追加')
          return
        }
        message.queryResult = merged.view
      } catch (error) {
        const info = classifyQueryPageError(error)
        if (info.stale) {
          this.$set(message, 'queryStale', true)
          this.$set(message, 'queryLoadError', '查询来源或条件已变化，请重新提问')
        } else {
          this.$set(message, 'queryLoadError', '加载更多失败：' + (info.message || '未知错误'))
        }
      } finally {
        this.$set(message, 'queryLoading', false)
      }
    },

    onOrdinaryResult({ run, error }) {
      const message = this.messages.find(m => m.controlledRunId === run.runId)
      if (!message) return
      message.controlledStatus = run.status
      if (!error && run.status === 'COMPLETED' && run.lastControlledResult && run.lastControlledResult.persistenceStatus === 'SAVED') {
        message.content = (message.proposedReply ? message.proposedReply + '\n' : '') + '已回读验证并保存草稿；正式版本请主动提交。'
        const actions = run.lastControlledResult.actions || []
        this.$set(message, 'execResults', actions.map(a => ({ type: a.type, range: a.target && a.target.range, ok: true })))
        this.$set(message, 'summary', { ok: actions.length, failed: 0, skipped: 0 })
        this.$set(message, 'notes', [])
        this.$set(message, 'error', false)
      } else if (error || ['PAUSED', 'CANCELLING', 'FAILED', 'CANCELLED'].includes(run.status)) {
        message.content = run.status === 'CANCELLED' ? '任务已停止，已保存的结果保留。' : (error || run.message || '执行结果尚未核实') + '；未报告完成，请核实或取消。'
        this.$set(message, 'error', true)
      }
    },

    // ============ 历史记录 ============
    async loadHistory() {
      if (!this.conversationId) return
      const conversationId = this.conversationId
      try {
        const data = await getHistory(conversationId)
        if (this.conversationId !== conversationId) return
        if (data && data.code === 200 && Array.isArray(data.data) && data.data.length > 0) {
          // 只回显 role + content，不重放 actions（历史操作已执行过）
          this.messages = data.data.map((m) => ({
            role: m.role,
            content: m.content || ''
          }))
          this.$nextTick(this.scrollToBottom)
        }
      } catch (e) {
        // 后端未就绪或网络异常时静默忽略，不打扰用户
      }
    },

    // ============ 工具 ============
    scrollToBottom() {
      const body = this.$refs.body
      if (body) body.scrollTop = body.scrollHeight
    }
  }
}

</script>

<style lang="scss" scoped>
.ai-chat-wrapper {
  z-index: 2000;
  pointer-events: none;

  &--docked {
    position: relative;
    z-index: 20;
    width: 420px;
    max-width: 42%;
    height: 100%;
    flex-shrink: 0;
    pointer-events: auto;
    transition: width 0.18s ease;
  }

  &--wide {
    width: 560px;
  }

  &--floating {
    position: fixed;
    top: 0;
    left: 0;
  }

  &--collapsed {
    position: fixed;
    right: 24px;
    bottom: 24px;
    width: 0;
    height: 0;
  }
}

@media (max-width: 1024px) {
  .ai-chat-wrapper--docked {
    position: fixed;
    z-index: 2000;
    right: 12px;
    bottom: 12px;
    width: 420px;
    height: 640px;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
  }

  .ai-chat-wrapper--docked.ai-chat-wrapper--wide {
    width: 560px;
  }
}

.ai-fab,
.ai-panel {
  pointer-events: auto;
}

.ai-fab {
  position: fixed;
  top: 0;
  left: 0;
  width: 52px;
  height: 52px;
  padding: 0;
  border: 0;
  border-radius: 26px;
  background: linear-gradient(135deg, #2563eb, #4f46e5);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 23px;
  cursor: pointer;
  box-shadow: 0 10px 24px rgba(37, 99, 235, 0.36);
  transition: transform 0.16s ease, box-shadow 0.16s ease;

  &--docked {
    top: auto;
    left: auto;
    right: 24px;
    bottom: 48px;
  }

  &:hover {
    box-shadow: 0 12px 28px rgba(79, 70, 229, 0.44);
    filter: brightness(1.04);
  }

  &__pulse {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #34d399;
    border: 2px solid #ffffff;
  }
}

.ai-panel {
  background: #ffffff;
  border: 1px solid #e5e7eb;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;

  &--docked {
    width: 100%;
    height: 100%;
    border-radius: 10px;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
  }

  &--floating {
    position: fixed;
    top: 0;
    left: 0;
    width: 440px;
    height: 640px;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
    border-radius: 12px;
    box-shadow: 0 18px 44px rgba(15, 23, 42, 0.22);

    &.ai-panel--wide {
      width: 560px;
    }
  }
}

.ai-panel__header {
  background: #ffffff;
  color: #111827;
  border-bottom: 1px solid #f1f5f9;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  user-select: none;
  flex-shrink: 0;

  &--draggable {
    cursor: move;
  }
}

.ai-panel__brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.ai-panel__logo {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: #eff6ff;
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  flex-shrink: 0;

  &--task {
    background: #eef2ff;
    color: #4f46e5;
  }
}

.ai-panel__title {
  font-weight: 600;
  font-size: 13.5px;
  color: #111827;
  white-space: nowrap;
}

.ai-panel__live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2);
}

.ai-panel__source {
  font-size: 11px;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  padding: 0 7px;
  line-height: 18px;
  border-radius: 999px;
  white-space: nowrap;
}

.ai-panel__actions {
  display: flex;
  align-items: center;
  gap: 2px;
  cursor: default;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
}

.ai-panel__btn {
  color: #6b7280 !important;
  padding: 5px !important;
  border-radius: 6px;

  &:hover {
    color: #111827 !important;
    background: #f3f4f6 !important;
  }
}

::v-deep .ai-panel__actions .el-switch__label {
  color: #6b7280;
  font-size: 11px;
}

::v-deep .ai-panel__actions .el-switch__label.is-active {
  color: #2563eb;
}

.ai-mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  background: #f8fafc;
  border-bottom: 1px solid #e5e7eb;
  flex-shrink: 0;
}

.ai-mode-segmented {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: #e5e7eb;
  gap: 2px;
}

.ai-mode-tab {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: #4b5563;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: all 0.15s ease;

  &:hover:not(:disabled) {
    color: #111827;
  }

  &:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  &--active {
    background: #ffffff;
    color: #2563eb;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
  }

  &--task.ai-mode-tab--active {
    color: #4f46e5;
  }

  &__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #4f46e5;
  }
}

.ai-mode-hint {
  font-size: 11px;
  color: #6b7280;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-panel__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  background: #f8fafc;

  &--task {
    background: #f5f7fb;
  }
}

.ai-empty {
  text-align: center;
  color: #6b7280;
  padding: 28px 12px;

  &__icon {
    width: 44px;
    height: 44px;
    margin: 0 auto 10px;
    border-radius: 12px;
    background: #eff6ff;
    color: #2563eb;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 22px;

    &--task {
      background: #eef2ff;
      color: #4f46e5;
    }
  }

  &__title {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 600;
    color: #1f2937;
  }

  &__sub {
    margin: 0 0 14px;
    font-size: 12px;
    color: #6b7280;
    line-height: 1.5;
  }

  &__chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }

  &__chip {
    appearance: none;
    border: 1px solid #dbeafe;
    background: #ffffff;
    color: #1d4ed8;
    border-radius: 999px;
    padding: 5px 11px;
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s ease;

    &:hover:not(:disabled) {
      background: #eff6ff;
      border-color: #93c5fd;
    }

    &:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    &--task {
      border-color: #c7d2fe;
      color: #4338ca;

      &:hover:not(:disabled) {
        background: #eef2ff;
        border-color: #a5b4fc;
      }
    }
  }
}

.ai-messages-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-msg {
  display: flex;
  flex-direction: column;
}

.ai-msg--user {
  align-items: flex-end;
}

.ai-msg--ai {
  align-items: flex-start;
}

.ai-msg__bubble {
  max-width: 90%;
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.55;
  word-break: break-word;
}

.ai-msg--user .ai-msg__bubble {
  background: linear-gradient(135deg, #2563eb, #3b82f6);
  color: #ffffff;
  border-bottom-right-radius: 3px;
  box-shadow: 0 1px 3px rgba(37, 99, 235, 0.25);
}

.ai-msg--ai .ai-msg__bubble {
  background: #ffffff;
  color: #1f2937;
  border: 1px solid #e5e7eb;
  border-bottom-left-radius: 3px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.ai-msg__bubble--error {
  background: #fef2f2 !important;
  color: #b91c1c !important;
  border-color: #fecaca !important;
}

.ai-msg__content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  font-size: inherit;
}

.exec-card {
  margin-top: 6px;
  width: 100%;
  max-width: 100%;
  background: #ffffff;
  border: 1px solid #dbeafe;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
  box-sizing: border-box;
}

.exec-card__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: #4b5563;
  margin-bottom: 6px;
  font-weight: 500;
}

.exec-ok {
  color: #16a34a;
}

.exec-fail {
  color: #dc2626;
}

.exec-notes {
  color: #d97706;
  font-weight: 400;
}

.exec-item {
  padding: 4px 0;
  border-top: 1px dashed #f1f5f9;
  color: #4b5563;

  &__head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
  }
}

.exec-type {
  font-weight: 600;
  color: #111827;
}

.exec-range {
  padding: 0 5px;
  border-radius: 4px;
  background: #eff6ff;
  color: #1d4ed8;
  font-family: Consolas, Monaco, monospace;
  font-size: 11px;
}

.exec-error {
  color: #dc2626;
}

.exec-note {
  color: #d97706;
}

.ai-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: #4f46e5;
  font-size: 12px;
  padding: 10px;
}

.ai-panel__footer {
  border-top: 1px solid #e5e7eb;
  padding: 10px;
  background: #ffffff;
  flex-shrink: 0;

  &--task {
    background: #fafbff;
  }
}

.ai-composer {
  border: 1px solid #d1d5db;
  border-radius: 10px;
  padding: 6px 8px;
  background: #ffffff;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;

  &:focus-within {
    border-color: #3b82f6;
    box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
  }

  ::v-deep .el-textarea__inner {
    border: none;
    padding: 2px 4px;
    box-shadow: none;
    background: transparent;
    font-size: 13px;
    line-height: 1.5;
  }
}

.ai-panel__send-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid #f3f4f6;
  gap: 8px;
}

.ai-panel__quicks {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
}

.ai-quick-btn {
  font-size: 11px !important;
  padding: 2px 6px !important;
  color: #2563eb !important;

  &.el-button {
    margin-left: 0;
    max-width: 100%;
    white-space: normal;
    text-align: left;
    overflow-wrap: anywhere;
  }
}

.ai-send-btn--task {
  background: #4f46e5 !important;
  border-color: #4f46e5 !important;

  &:hover {
    background: #4338ca !important;
    border-color: #4338ca !important;
  }
}

/* 阶段 2B：只读查询结果卡片 */
.query-card {
  margin-top: 6px;
  width: 100%;
  max-width: 100%;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
  color: #4b5563;
  box-sizing: border-box;
}

.query-card__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.query-card__title {
  font-weight: 600;
  color: #111827;
}

.query-card__page {
  font-size: 11px;
  color: #4b5563;
}

.query-card__warn {
  color: #d97706;
}

.query-card__ok {
  color: #16a34a;
}

.query-card__source {
  margin: 2px 0 6px;
  color: #6b7280;
  font-size: 11px;
  word-break: break-all;
}

.query-card__table-wrap {
  max-width: 100%;
  max-height: 220px;
  overflow: auto;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
}

.query-card__table {
  width: 100%;
  border-collapse: collapse;

  th,
  td {
    border-bottom: 1px solid #f1f5f9;
    border-right: 1px solid #f1f5f9;
    padding: 4px 6px;
    font-size: 11px;
    color: #1f2937;
    text-align: left;
    white-space: nowrap;
  }

  th {
    position: sticky;
    top: 0;
    background: #f8fafc;
    color: #6b7280;
    font-weight: 600;
  }

  tr:nth-child(even) td {
    background: #fcfcfd;
  }
}

.mono {
  font-family: Consolas, Monaco, monospace;
}

.query-card__cell {
  display: inline-block;
  margin-right: 6px;
  padding: 0 4px;
  border-radius: 3px;
  background: #f3f4f6;
}

.query-card__more {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.query-card__more-btn {
  padding: 0 !important;
  font-size: 12px !important;
  color: #2563eb !important;
}
</style>
