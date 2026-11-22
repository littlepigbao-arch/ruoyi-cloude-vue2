<template>
  <section v-if="enabled || recoveryAvailable || syncRequired" class="agent-task">
    <div class="agent-controls">
      <el-switch v-model="useAgent" active-text="计划执行" :disabled="busy || !(controlledWritesEnabled || snapshotWritesEnabled)" @change="$emit('mode', $event)" />
      <span v-if="controlledWritesEnabled">AI 写入须明确授权目标范围；读取展示无需写入授权。可用操作以服务端能力校验为准。</span>
      <el-checkbox v-if="controlledWritesEnabled && !busy" v-model="allowOverwrite">允许覆盖授权区域已有内容</el-checkbox>
    </div>
    <div v-if="resultSheetWritesEnabled" class="result-sheet-authorization">
      <el-checkbox v-model="resultNewSheet" :disabled="busy || operating">允许新建并填充指定 Sheet</el-checkbox>
      <template v-if="resultNewSheet">
        <el-input v-model="resultSheetName" size="mini" placeholder="新 Sheet 名称" :disabled="busy || operating" />
        <div class="result-sheet-dimension"><span>含表头行数</span><el-input-number v-model="resultSheetRows" size="mini" :min="1" :max="100" :disabled="busy || operating" /></div>
        <div class="result-sheet-dimension"><span>列数</span><el-input-number v-model="resultSheetColumns" size="mini" :min="1" :max="100" :disabled="busy || operating" /></div>
        <p>先选中当前锚点 Sheet 的完整有限范围。新表尺寸必须精确匹配结果；一次新建并填充，保留原 Sheet。</p>
      </template>
    </div>
    <div v-if="resultWritesEnabled && !useAgent" class="result-selection">
      <el-button size="mini" :disabled="busy || operating || loadingResults" @click="loadResultArtifacts">选择分析结果</el-button>
      <template v-if="resultPickerOpen">
        <p>仅显示当前版本最近 30 项中可写回的只读任务结果。{{ resultNewSheet ? '新建模式需授权锚点整表，并填写精确尺寸。' : '先切换到另一个 Sheet，选中与结果同样大小的区域（含表头）。' }}</p>
        <el-select v-model="selectedResultRef" placeholder="选择已完成任务的结果" :disabled="busy || operating || loadingResults">
          <el-option v-for="item in resultArtifacts" :key="item.selection.resultRef" :value="item.selection.resultRef"
            :label="item.goal + ' · ' + item.rowCount + '行 × ' + item.columnCount + '列 · ' + item.selection.resultRef.slice(0, 8)" />
        </el-select>
        <p v-if="selectedArtifact">列：{{ selectedArtifact.columns.join('、') }}（共 {{ selectedArtifact.rowCount }} 行，含表头）</p>
        <p v-else-if="!loadingResults && !resultArtifacts.length">当前没有可用结果；请先完成只读分析，修改工作簿后需重新分析。</p>
        <el-button size="mini" type="primary" :disabled="!selectedArtifact || busy || operating || loadingResults" @click="startSelectedResult">{{ resultNewSheet ? '新建 Sheet 并写入所选结果' : '将所选结果写入当前选区' }}</el-button>
        <el-button size="mini" :disabled="!selectedArtifact || busy || operating || loadingResults || resultPreviewLoading" @click="openResultArtifactPreview">预览前 {{ resultPreviewRowLimit }} 行</el-button>
      </template>
    </div>
    <div v-if="enabled" class="readonly-result-preview">
      <el-button size="mini" :disabled="busy || operating || previewLoadingResults" @click="loadPreviewResultArtifacts">预览分析结果（只读）</el-button>
      <template v-if="previewPickerOpen">
        <p>只读预览，不代表可写回。仅显示当前版本最近 30 项已完成只读任务的结果；本页仅支持分块（chunked）存储制品。</p>
        <el-select v-model="previewSelectedRef" placeholder="选择要预览的分析结果" :disabled="busy || operating || previewLoadingResults">
          <el-option v-for="item in previewResultArtifacts" :key="item.selection.resultRef" :value="item.selection.resultRef"
            :label="item.goal + ' · ' + item.rowCount + '行 × ' + item.columnCount + '列 · ' + item.selection.resultRef.slice(0, 8)" />
        </el-select>
        <p v-if="previewSelectedArtifact">列：{{ previewSelectedArtifact.columns.join('、') }}（共 {{ previewSelectedArtifact.rowCount }} 行，含表头）</p>
        <p v-else-if="!previewLoadingResults && !previewResultArtifacts.length">当前没有可预览结果；请先完成只读分析，修改工作簿后需重新分析。</p>
        <el-alert v-if="previewExcludedInline > 0" :title="previewInlineNotice" type="info" :closable="false" />
        <el-button size="mini" type="primary" :disabled="!previewSelectedArtifact || previewLoadingResults || resultPreviewLoading" @click="openPreviewResultArtifact">预览前 {{ resultPreviewRowLimit }} 行</el-button>
      </template>
    </div>
    <div v-if="resultPreviewOpen" class="result-artifact-preview">
      <p v-if="resultPreviewLoading">正在按 C1 分页有界预取制品内容（一次一页，至多前 {{ resultPreviewRowLimit }} 行）…</p>
      <el-alert v-if="resultPreviewError" :title="resultPreviewError" type="warning" :closable="false" />
      <template v-else-if="resultPreviewRows.length">
        <p>制品 {{ resultPreviewRef.slice(0, 8) }} · 共 {{ resultPreviewMeta && resultPreviewMeta.rowCount != null ? resultPreviewMeta.rowCount : '未知' }} 行 · 已按页预取 {{ resultPreviewRows.length }} 行<span v-if="resultPreviewRows.length > resultPreviewDisplayRows.length || resultPreviewColumns.length > resultPreviewDisplayColumns.length">（仅展示前 {{ resultPreviewDisplayRows.length }} 行、{{ resultPreviewDisplayColumns.length }} 列）</span></p>
        <div v-if="resultPreviewColumns.length" class="result-preview-grid"><table><tr><th v-for="column in resultPreviewDisplayColumns" :key="column">{{ column }}</th></tr><tr v-for="(row, rowIndex) in resultPreviewDisplayRows" :key="rowIndex"><td v-for="column in resultPreviewDisplayColumns" :key="column">{{ resultArtifactCellText(row[column]) }}</td></tr></table></div>
        <p v-else>制品行结构无法推断列名，仅提供下载，不做表格展示。</p>
        <el-button v-if="resultPreviewHasMore" size="mini" :disabled="resultPreviewLoading" @click="loadMoreResultArtifactPreview">{{ resultPreviewMoreLabel }}</el-button>
      <el-alert v-if="resultPreviewCapped" title="已达预览上限（累计行数上限），后续行不再加载；这是有界预取的内存保护，不代表制品内容到此为止" type="info" :closable="false" />
      </template>
      <p v-else-if="!resultPreviewLoading && !resultPreviewError">制品暂无数据行。</p>
    </div>
    <template v-if="run && run.runId">
      <strong>{{ run.goal }}</strong>
      <p v-if="run.kind === 'CONTROLLED_WRITE'">普通 AI 受控写入：{{ statusLabel }}</p>
      <p v-else>状态：{{ statusLabel }} · 计划 {{ run.planVersion || 0 }} · 模型调用 {{ run.modelCalls || 0 }} · {{ run.tokens || 0 }} tokens</p>
      <ol v-if="run.plan">
        <li v-for="step in run.plan.steps" :key="step.stepId">{{ label(step.status) }} {{ step.objective }}</li>
      </ol>
      <p v-if="run.plan && run.plan.changeReason">计划说明：{{ run.plan.changeReason }}</p>
      <p v-if="run.message">{{ run.message }}</p>
      <p v-if="run.plan && !run.plan.steps.some(step => ['apply_actions', 'write_result'].includes(step.tool))">只读任务，未修改工作簿内容。</p>
      <p v-else>草稿：{{ run.persistenceStatus === 'SAVED' ? '已保存' : '尚未确认保存' }}；正式版本请在版本管理中主动提交。</p>
      <p v-if="run.completedSteps && run.completedSteps.length">已有 {{ run.completedSteps.length }} 个步骤生效或验证通过，停止任务不会撤销已保存结果。</p>
      <div v-if="run.status === 'COMPLETED' && run.plan && run.plan.steps.some(step => step.tool === 'read_display')" class="plan-read-results">
        <strong>读取结果（任务读取时的数据）</strong>
        <p v-if="readDisplayLoading">正在载入结果…</p>
        <p v-if="readDisplayError">{{ readDisplayError }} <el-button size="mini" @click="loadReadDisplayResults">重试读取</el-button></p>
        <div v-for="item in readDisplayResults" :key="item.stepId"><p>{{ item.objective }}</p><read-display-result :result="item.result" /></div>
      </div>
      <el-alert v-if="error" :title="error" type="warning" :closable="false" />
      <div v-if="run.question || run.status === 'WAITING_USER'">
        <p>{{ run.question }}</p>
        <el-input v-model="answer" type="textarea" placeholder="补充字段映射或业务口径" />
        <el-button size="mini" :disabled="!answer.trim() || operating" @click="sendAnswer">提交补充条件</el-button>
      </div>
      <el-button v-if="busy" size="mini" :disabled="operating" @click="stop">停止任务</el-button>
      <el-button v-if="syncRequired || ['PAUSED', 'CANCELLING'].includes(run.status)" size="mini" :disabled="operating" @click="recover">载入服务器草稿并核实停止</el-button>
      <el-button size="mini" type="text" @click="details = !details">{{ details ? '收起' : '查看' }}执行记录</el-button>
      <ul v-if="details"><li v-for="event in events" :key="event.sequence">{{ event.sequence }}. {{ event.message }}</li></ul>
    </template>
    <el-alert v-else-if="error" :title="error" type="warning" :closable="false" />
    <el-button v-if="syncRequired && !run" size="mini" :disabled="operating" @click="attach">重新核实工作区</el-button>
  </section>
</template>

<script>
import { agentCapabilities, agentRequest, activeAgent, getAgent } from '@/api/ai/agent'
import { getArtifact, getArtifactChunks } from '@/api/ai/dataset'
import { createOperationId } from '../change-capture'
import ReadDisplayResult from './ReadDisplayResult.vue'
import { classifyAiActions, submitControlledCall, createOrResolveControlledRun, resolveControlledCreation } from '../controlled-write-executor'
const TERMINAL = ['COMPLETED', 'CANCELLED', 'FAILED']
// C4 切片 4：结果制品有限预取。预览行数上界 N=50 行：初始预取走 C1 keyset 分页（服务端 CHUNK_ROWS=5000 行/页、
// 一次一页），累计达 N 即停、nextCursor=null 提前收尾，绝不一次拉全量；"加载更多"一次点击恰续取一页（每页仍有界）。
const RESULT_ARTIFACT_PREVIEW_ROWS = 50
// 元数据容量门（C1 数据面预算同口径）：AgentTools.MAX_CELLS=200000（20 万格），cells=rows×cols≥rows，
// 故 row_count 超 20 万不可能出自 C1 数据面；byte_size 上界按同规模产物取 1GB 观测上界（20 万格×保守 5KB/格）。
// 超门或状态不可读 → 结构化提示，绝不发 chunks 请求。
const RESULT_ARTIFACT_PREVIEW_MAX_ROW_COUNT = 200000
const RESULT_ARTIFACT_PREVIEW_MAX_BYTES = 1024 * 1024 * 1024
// C1 统一状态门可读态：ACTIVE 之外 PINNED 亦为可读态（pin 语义 ACTIVE→PINNED，固定即跳过 TTL）；
// EXPIRED/INVALIDATED/未知态一律拒绝预取。只读表格渲染上界防 DOM 过载（数据仍按页有界累计）。
const RESULT_ARTIFACT_PREVIEW_READABLE_STATUS = ['ACTIVE', 'PINNED']
const RESULT_ARTIFACT_PREVIEW_DISPLAY_ROWS = 200
// F2（终审 P2）：块内未消费部分的保留上限。服务端单块可达数千行，若只取 50 行就前进游标会漏行；
// 因此保留块内剩余行（连续分页），同时用该上限约束累计内存（超出即停止加载并明示）。
const RESULT_ARTIFACT_PREVIEW_MAX_ROWS = 500
const RESULT_ARTIFACT_PREVIEW_DISPLAY_COLUMNS = 16
export default {
  name: 'AgentTaskPanel',
  components: { ReadDisplayResult },
  props: { workbookId: { type: [Number, String], default: null }, workspace: { type: Object, required: true } },
  data: () => ({ enabled: false, recoveryAvailable: false, snapshotWritesEnabled: false, controlledWritesEnabled: false, ordinaryWritesEnabled: false, resultWritesEnabled: false,
    readDisplayEnabled: false, readDisplayResults: [], readDisplayLoading: false, readDisplayError: '', readDisplayRunId: null,
    resultSheetWritesEnabled: false, resultNewSheet: false, resultSheetName: '', resultSheetRows: 3, resultSheetColumns: 2,
    resultArtifacts: [], selectedResultRef: '', resultPickerOpen: false, loadingResults: false, resultListEpoch: 0, controlledActions: [], syncRequired: false, generation: 0,
    // C4-A 只读预览独立状态：数据源为新端点 read-only-results，仅受 enabled 门禁；
    // 与写回状态（resultArtifacts/selectedResultRef/selectedArtifact）互不赋值，预览项不产生写回授权。
    previewResultArtifacts: [], previewSelectedRef: '', previewPickerOpen: false, previewLoadingResults: false, previewListEpoch: 0, previewExcludedInline: 0, previewTotalCandidates: 0,
    resultPreviewOpen: false, resultPreviewLoading: false, resultPreviewError: '', resultPreviewRef: '', resultPreviewMeta: null, resultPreviewColumns: [], resultPreviewRows: [], resultPreviewCursor: null, resultPreviewHasMore: false, resultPreviewEpoch: 0, resultPreviewPending: [], resultPreviewCapped: false,
    useAgent: false, allowOverwrite: false, run: null, events: [], error: '', answer: '', details: false,
    timer: null, heartbeatTimer: null, polling: false, operating: false, responseEpoch: 0, responseSequence: 0, acceptedStateSequence: 0,
    clientId: createOperationId(), pendingRequest: null, pendingKind: null, creationUncertain: false }),
  computed: { activeRun() { return !!(this.run && this.run.runId && !TERMINAL.includes(this.run.status)) },
    busy() { return this.activeRun || this.syncRequired }, statusLabel() { return this.label(this.run.status) },
    selectedArtifact() { return this.resultArtifacts.find(item => item.selection.resultRef === this.selectedResultRef) },
    previewSelectedArtifact() { return this.previewResultArtifacts.find(item => item.selection.resultRef === this.previewSelectedRef) },
    previewInlineNotice() { return this.previewExcludedInline > 0 ? '另有 ' + this.previewExcludedInline + ' 个结果因 inline 存储本页不支持预览' : '' },
    resultPreviewRowLimit() { return RESULT_ARTIFACT_PREVIEW_ROWS },
    resultPreviewMoreLabel() { return this.resultPreviewHasMore && this.resultPreviewMeta ? '已加载前 ' + this.resultPreviewRows.length + ' 行（制品共 ' + (this.resultPreviewMeta.rowCount == null ? '未知' : this.resultPreviewMeta.rowCount) + ' 行），加载更多仅按页续取' : '' },
    resultPreviewDisplayRows() { return this.resultPreviewRows.slice(0, RESULT_ARTIFACT_PREVIEW_DISPLAY_ROWS) },
    resultPreviewDisplayColumns() { return this.resultPreviewColumns.slice(0, RESULT_ARTIFACT_PREVIEW_DISPLAY_COLUMNS) } },
  watch: {
    workbookId() { this.resultNewSheet = false; this.resultSheetName = ''; this.attach() },
    busy(value) { this.$emit('busy', value); if (value) this.workspace.lock(true) }
  },
  async mounted() {
    try { const c = await agentCapabilities(); this.enabled = c.enabled; this.recoveryAvailable = c.recoveryAvailable;
      this.readDisplayEnabled = c.readDisplayEnabled === true;
      this.snapshotWritesEnabled = c.snapshotWritesEnabled === true;
      this.controlledWritesEnabled = c.controlledWritesEnabled === true;
      this.ordinaryWritesEnabled = c.ordinaryAiControlledEnabled === true;
      this.resultWritesEnabled = c.resultWritesEnabled === true;
      this.resultSheetWritesEnabled = c.resultSheetWritesEnabled === true;
      this.controlledActions = Array.isArray(c.controlledActions) ? c.controlledActions.filter(type => typeof type === 'string') : [];
      if (this.workbookId) await this.attach() } catch (e) { this.error = '智能体服务暂不可用：' + e.message; if (this.workbookId) await this.attach() }
  },
  beforeDestroy() { this.generation++; this.beginStateChange() },
  methods: {
    beginStateChange() {
      clearTimeout(this.timer); clearInterval(this.heartbeatTimer)
      this.responseEpoch++
      this.readDisplayResults = []; this.readDisplayRunId = null; this.readDisplayLoading = false; this.readDisplayError = ''
      // C4 切片 4：会话切换/组件销毁同步中止结果制品预取（在途响应由 currentTicket 守卫丢弃）。
      this.resultPreviewEpoch++; this.resultPreviewOpen = false; this.resultPreviewLoading = false; this.resultPreviewError = ''
      this.resultPreviewRef = ''; this.resultPreviewMeta = null; this.resultPreviewColumns = []; this.resultPreviewRows = []; this.resultPreviewCursor = null; this.resultPreviewHasMore = false
    },
    stateTicket(runId = null) {
      return { generation: this.generation, epoch: this.responseEpoch, workbookId: this.workbookId, runId, sequence: ++this.responseSequence }
    },
    currentTicket(ticket) {
      return ticket.generation === this.generation && ticket.epoch === this.responseEpoch && String(ticket.workbookId) === String(this.workbookId) &&
        (!ticket.runId || (this.run && this.run.runId === ticket.runId))
    },
    acceptRun(run, ticket, allowNew = false) {
      if (!this.currentTicket(ticket) || !run || !run.runId || (!allowNew && run.runId !== ticket.runId)) return false
      if (run.workbookId != null && String(run.workbookId) !== String(this.workbookId)) throw new Error('RESULT_UNKNOWN: 任务工作簿身份不符，保持保护')
      if (this.run && this.run.runId === run.runId) {
        const current = this.run.version, incoming = run.version
        if (Number.isSafeInteger(current) && !Number.isSafeInteger(incoming)) throw new Error('RESULT_UNKNOWN: 任务状态版本缺失，保持保护')
        if (Number.isSafeInteger(current) && Number.isSafeInteger(incoming)) {
          if (incoming < current) return false
          if (incoming === current && ticket.sequence < this.acceptedStateSequence) return false
          if (incoming === current && !this.activeRun && !this.syncRequired && !allowNew) return false
        } else if (ticket.sequence < this.acceptedStateSequence) return false
      }
      // Server version wins over request order. Sequence only breaks equal/unversioned ties.
      this.run = run; this.acceptedStateSequence = Math.max(this.acceptedStateSequence, ticket.sequence)
      return true
    },
    async refreshRun(ticket) {
      if (!this.currentTicket(ticket)) return false
      const read = this.stateTicket(ticket.runId)
      const fresh = await getAgent(ticket.runId)
      if (!this.currentTicket(read)) return false
      if (!fresh || fresh.runId !== ticket.runId || (Number.isSafeInteger(this.run.version) && (!Number.isSafeInteger(fresh.version) || fresh.version < this.run.version))) throw new Error('RESULT_UNKNOWN: 任务核实查询为空、身份不符或已过期，保持保护')
      this.acceptRun(fresh, read)
      return true
    },
    async reconcileStateError(ticket, error) {
      if (!this.currentTicket(ticket)) return
      this.error = error.message; this.syncRequired = true; this.workspace.lock(true)
      try {
        // A lost mutation response may have committed. Query facts; never repeat the mutation.
        if (!await this.refreshRun(ticket)) return
        if (this.activeRun) this.schedule(); else await this.synchronize(ticket.generation)
      } catch (queryError) { if (this.currentTicket(ticket)) this.error += '；状态核实未完成：' + queryError.message }
    },
    rememberCreation(kind) {
      const record = { kind, request: this.pendingRequest }
      sessionStorage.setItem('agentReport:create:' + this.pendingRequest.workbookId, JSON.stringify(record))
      this.pendingKind = kind; this.creationUncertain = true; this.syncRequired = true
    },
    clearCreation() {
      if (this.pendingRequest && typeof sessionStorage.removeItem === 'function') sessionStorage.removeItem('agentReport:create:' + this.pendingRequest.workbookId)
      this.creationUncertain = false; this.pendingKind = null
    },
    restoreCreation() {
      if (this.pendingRequest && String(this.pendingRequest.workbookId) !== String(this.workbookId)) { this.pendingRequest = null; this.pendingKind = null; this.creationUncertain = false }
      if (typeof sessionStorage.getItem !== 'function') return
      const stored = sessionStorage.getItem('agentReport:create:' + this.workbookId)
      if (stored) { const record = JSON.parse(stored); if (!record.request || String(record.request.workbookId) !== String(this.workbookId) || !['PLAN_AGENT', 'CONTROLLED_WRITE'].includes(record.kind)) throw new Error('创建核实记录无效，保持保护'); this.pendingRequest = record.request; this.pendingKind = record.kind; this.creationUncertain = true }
    },
    label(s) { return ({ QUEUED: '排队', PLANNING: '制定计划', EXECUTING: '执行中', REPLANNING: '修订计划', VERIFYING: '验证', WAITING_USER: '等待补充', PAUSED: '暂停', CANCELLING: '核实停止', CANCELLED: '已停止', COMPLETED: '完成', FAILED: '失败', PENDING: '待执行', RUNNING: '执行中', SUCCEEDED: '已验证', SUPERSEDED: '被新计划替代' })[s] || s },
    async attach() {
      this.beginStateChange()
      const generation = ++this.generation
      const ticket = this.stateTicket()
      this.run = null; this.events = []; this.error = ''
      this.resultListEpoch++; this.resultArtifacts = []; this.selectedResultRef = ''; this.resultPickerOpen = false; this.loadingResults = false
      this.previewListEpoch++; this.previewResultArtifacts = []; this.previewSelectedRef = ''; this.previewPickerOpen = false; this.previewLoadingResults = false; this.previewExcludedInline = 0; this.previewTotalCandidates = 0
      if (!this.workbookId) return
      const id = this.workbookId
      this.syncRequired = true; this.workspace.lock(true)
      try {
        this.restoreCreation()
        if (!this.enabled && !this.recoveryAvailable && !this.creationUncertain) {
          this.syncRequired = false; this.workspace.lock(false); this.$emit('busy', false); return
        }
        const run = this.creationUncertain && this.pendingRequest
          ? await resolveControlledCreation(this.pendingKind, this.pendingRequest, agentRequest)
          : await activeAgent(id)
        if (!this.currentTicket(ticket) || String(id) !== String(this.workbookId)) return
        if (this.creationUncertain && this.pendingRequest && String(this.pendingRequest.workbookId) === String(id) && run.requestId !== this.pendingRequest.requestId) throw new Error('RESULT_UNKNOWN: 创建请求尚未核实，保持保护，请勿重新提交')
        if (this.creationUncertain) this.clearCreation()
        if (run.runId) this.acceptRun(run, ticket, true)
        else this.run = null
        if (this.activeRun) { this.useAgent = this.run.kind !== 'CONTROLLED_WRITE'; this.$emit('mode', this.useAgent); this.schedule() }
        else if (this.run) { await this.synchronize(generation); await this.loadReadDisplayResults() }
        else { this.syncRequired = false; this.workspace.lock(false); this.$emit('busy', false) }
      } catch (e) { if (this.currentTicket(ticket)) this.error = e.message }
    },
    async synchronize(generation = this.generation) {
      const ticket = this.stateTicket(this.run && this.run.runId)
      if (generation !== this.generation) throw new Error('页面已切换，保持保护状态')
      this.syncRequired = true; this.workspace.lock(true)
      if (this.creationUncertain) throw new Error('RESULT_UNKNOWN: 原创建请求尚未核实，不能解锁')
      const current = () => this.currentTicket(ticket)
      if (!(this.workspace.syncControlled && this.run && await this.workspace.syncControlled(this.run, current))) {
        if (!current()) throw new Error('任务核实操作已切换，保持保护状态')
        await this.workspace.reload(current)
      }
      if (!current()) throw new Error('任务或页面已切换，保持保护状态')
      this.syncRequired = false
      if (!this.activeRun) { this.workspace.lock(false); this.$emit('busy', false) }
    },
    async start(goal, conversationId) {
      if (this.creationUncertain) throw new Error('RESULT_UNKNOWN: 请先核实原创建请求')
      if (!this.enabled || !this.controlledWritesEnabled || this.busy || this.operating) throw new Error('智能体写入入口未开启，可核实或取消已有任务')
      this.beginStateChange()
      const ticket = this.stateTicket()
      const generation = this.generation
      this.operating = true; this.error = ''; this.workspace.lock(true)
      let attempted = false
      try {
        const readSelection = this.workspace.captureReadSelection ? this.workspace.captureReadSelection() : null
        const state = await this.workspace.prepare()
        if (!this.currentTicket(ticket)) throw new Error('工作区已切换')
        this.pendingRequest = { requestId: createOperationId(), goal, conversationId, workbookId: this.workbookId,
          branchId: state.branchId, expectedRevision: state.revision, allowOverwrite: this.allowOverwrite,
          writeScopes: state.writeScopes, activeSheetId: state.activeSheetId, loadedRevision: state.loadedRevision,
          expectedDraftVersion: state.draftVersion, expectedBranchVersion: state.branchVersion }
        if (readSelection) this.pendingRequest.readSelection = readSelection
        if (this.resultNewSheet) this.pendingRequest.resultSheetAuthorization = this.captureResultSheetAuthorization(state.activeSheetId)
        this.rememberCreation('PLAN_AGENT'); attempted = true
        const created = await createOrResolveControlledRun('PLAN_AGENT', this.pendingRequest, agentRequest)
        if (!this.acceptRun(created, ticket, true)) throw new Error('工作区已切换，原创建结果需核实')
        this.clearCreation(); this.events = []; this.schedule()
      } catch (e) {
        if (this.currentTicket(ticket)) {
          this.error = e.message
          if (attempted && (e.creationUncertain || !e.definitive)) { this.creationUncertain = true; this.syncRequired = true; this.run = null }
          else if (attempted) { this.clearCreation(); this.operating = false; await this.attach() }
          else this.workspace.lock(false)
        }
        throw e
      } finally { if (this.currentTicket(ticket)) this.operating = false }
    },
    captureOrdinaryAuthorization() {
      const authorization = { workspace: this.workspace.captureAuthorization(), allowOverwrite: this.allowOverwrite }
      if (this.resultNewSheet) authorization.resultSheetAuthorization = this.captureResultSheetAuthorization(authorization.workspace.activeSheetId)
      return authorization
    },
    captureResultSheetAuthorization(anchorSheetId) {
      if (!this.resultSheetWritesEnabled || !this.resultSheetName.trim() || !Number.isInteger(this.resultSheetRows) || !Number.isInteger(this.resultSheetColumns) || this.resultSheetRows * this.resultSheetColumns > 1000) throw new Error('请明确新 Sheet 名称及有限结果尺寸')
      return { anchorSheetId, newSheetName: this.resultSheetName, rowCount: this.resultSheetRows, columnCount: this.resultSheetColumns }
    },
    async loadResultArtifacts() {
      if (!this.resultWritesEnabled || this.busy || this.operating || this.loadingResults) return
      const ticket = this.stateTicket(), epoch = ++this.resultListEpoch
      this.loadingResults = true; this.error = ''; this.selectedResultRef = ''; this.resultArtifacts = []; this.resultPickerOpen = true
      try {
        const items = await agentRequest('/workspace/' + encodeURIComponent(this.workbookId) + '/result-artifacts', null, 'get')
        if (this.currentTicket(ticket) && epoch === this.resultListEpoch) this.resultArtifacts = items
      } catch (e) { if (this.currentTicket(ticket) && epoch === this.resultListEpoch) this.error = e.message }
      finally { if (this.currentTicket(ticket) && epoch === this.resultListEpoch) this.loadingResults = false }
    },
    // C4-A 只读预览列表：独立端点 read-only-results，仅要求 enabled（服务端仅受总开关门禁），
    // 与写回列表 loadResultArtifacts 完全独立，两套状态互不赋值。
    async loadPreviewResultArtifacts() {
      if (!this.enabled || this.busy || this.operating || this.previewLoadingResults) return
      const ticket = this.stateTicket(), epoch = ++this.previewListEpoch
      this.previewLoadingResults = true; this.error = ''; this.previewSelectedRef = ''; this.previewResultArtifacts = []; this.previewPickerOpen = true; this.previewExcludedInline = 0; this.previewTotalCandidates = 0
      try {
        const response = await agentRequest('/workspace/' + encodeURIComponent(this.workbookId) + '/read-only-results', null, 'get')
        if (this.currentTicket(ticket) && epoch === this.previewListEpoch) {
          this.previewResultArtifacts = Array.isArray(response && response.items) ? response.items : []
          this.previewExcludedInline = response && response.excluded ? Number(response.excluded.inline) || 0 : 0
          this.previewTotalCandidates = response && response.excluded ? Number(response.excluded.totalCandidates) || 0 : 0
        }
      } catch (e) { if (this.currentTicket(ticket) && epoch === this.previewListEpoch) this.error = e.message }
      finally { if (this.currentTicket(ticket) && epoch === this.previewListEpoch) this.previewLoadingResults = false }
    },
    resultArtifactCellText(value) { return value == null ? '' : String(value) },
    resultArtifactColumns(rows) {
      for (const row of rows) if (row && typeof row === 'object' && !Array.isArray(row)) return Object.keys(row)
      return []
    },
    resultArtifactPreviewGate(meta) {
      if (!meta || typeof meta !== 'object') return 'RESULT_ARTIFACT_META_INVALID: 制品元数据缺失或非法，已停止预取（未发起 chunks 请求）'
      if (!RESULT_ARTIFACT_PREVIEW_READABLE_STATUS.includes(String(meta.status))) return 'RESULT_ARTIFACT_NOT_ACTIVE: 制品状态 ' + (meta.status == null || meta.status === '' ? '未知' : meta.status) + ' 不可预览（仅 ACTIVE/PINNED 可读，与 C1 统一状态门同口径），未发起 chunks 请求'
      // F3（终审 P2）：按真实存储类型分流。C1 的小型数据集可存为 inline，chunks 接口会拒绝
      // （ARTIFACT_NOT_CHUNKED）。此处先判类型，绝不盲目请求 chunks；不支持的形态明确说明限制。
      const storageKind = String((meta.storageKind !== undefined && meta.storageKind !== null) ? meta.storageKind : (meta.storage_kind !== undefined && meta.storage_kind !== null ? meta.storage_kind : '')).toLowerCase()
      if (storageKind && storageKind !== 'chunked') return 'ARTIFACT_NOT_CHUNKED: 该制品为 ' + storageKind + ' 存储，本页仅支持分块（chunked）制品的有限预取，已停止（未发起 chunks 请求）'
      const rowCount = Number(meta.rowCount), byteSize = Number(meta.byteSize)
      if (meta.rowCount != null && (!Number.isFinite(rowCount) || rowCount > RESULT_ARTIFACT_PREVIEW_MAX_ROW_COUNT)) return 'RESULT_ARTIFACT_BUDGET_EXCEEDED: 制品行数 ' + meta.rowCount + ' 超出 C1 数据面预算上界 ' + RESULT_ARTIFACT_PREVIEW_MAX_ROW_COUNT + '（20 万格口径），未发起 chunks 请求'
      if (meta.byteSize != null && (!Number.isFinite(byteSize) || byteSize > RESULT_ARTIFACT_PREVIEW_MAX_BYTES)) return 'RESULT_ARTIFACT_BUDGET_EXCEEDED: 制品字节大小 ' + meta.byteSize + ' 超出预取容量上界 ' + RESULT_ARTIFACT_PREVIEW_MAX_BYTES + ' 字节，未发起 chunks 请求'
      return null
    },
    async openResultArtifactPreview() {
      if (this.resultPreviewLoading) return
      const entry = this.selectedArtifact
      if (!entry || !entry.selection || !entry.selection.resultRef) { this.resultPreviewOpen = true; this.resultPreviewError = 'RESULT_ARTIFACT_PREVIEW_EMPTY: 请先在列表中选择要预览的分析结果'; return }
      await this.prefetchResultArtifactPreview(entry)
    },
    // C4-A 只读预览入口：预览项来自只读列表（previewSelectedArtifact），与写回选择完全无关；
    // 复用同一条有界预取核心（50 首屏、累计 500、epoch/ticket 迟到隔离、chunked 门禁），不产生任何写回状态。
    // 入参归一：模板 @click 会传入事件对象，仅当入参是真实列表条目（含 selection.resultRef）时直接采用。
    async openPreviewResultArtifact(entry) {
      if (this.resultPreviewLoading) return
      const target = entry && entry.selection && entry.selection.resultRef ? entry : this.previewSelectedArtifact
      if (!target || !target.selection || !target.selection.resultRef) { this.resultPreviewOpen = true; this.resultPreviewError = 'RESULT_ARTIFACT_PREVIEW_EMPTY: 请先选择要预览的分析结果'; return }
      await this.prefetchResultArtifactPreview(target)
    },
    // 有界预取核心（写回入口与只读预览入口共用；C4 切片 4 原逻辑原样，仅提取复用）：
    // 元数据门 → keyset 逐页（一次一页）→ 累计 50 停、块内余量保留、迟到响应按 epoch/ticket 丢弃。
    async prefetchResultArtifactPreview(entry) {
      const ticket = this.stateTicket()
      const epoch = ++this.resultPreviewEpoch
      const resultRef = String(entry.selection.resultRef)
      this.resultPreviewOpen = true; this.resultPreviewLoading = true; this.resultPreviewError = ''
      this.resultPreviewRef = resultRef; this.resultPreviewMeta = null; this.resultPreviewColumns = []; this.resultPreviewRows = []
      this.resultPreviewCursor = null; this.resultPreviewHasMore = false
      try {
        // 先读元数据做容量/状态判定：超 C1 预算口径或不可读态直接结构化提示，绝不发 chunks 请求。
        const metaData = await getArtifact(resultRef)
        if (!this.currentTicket(ticket) || epoch !== this.resultPreviewEpoch) return
        const refused = this.resultArtifactPreviewGate(metaData)
        if (refused) { this.resultPreviewError = refused; return }
        this.resultPreviewMeta = metaData
        let cursor = null
        // 有限预取主循环：keyset 逐页（一次一页），累计达 N 即停；每轮必增行或抛错，调用次数天然有界。
        while (this.resultPreviewRows.length < RESULT_ARTIFACT_PREVIEW_ROWS) {
          const chunk = await getArtifactChunks(resultRef, cursor)
          if (!this.currentTicket(ticket) || epoch !== this.resultPreviewEpoch) return
          const rows = chunk && Array.isArray(chunk.rows) ? chunk.rows : null
          if (!rows) throw new Error('ARTIFACT_CHUNK_PAGE_INVALID: chunk 页缺少 rows 数组，预取中止')
          if (!rows.length && chunk.nextCursor !== null && chunk.nextCursor !== undefined) throw new Error('ARTIFACT_CHUNK_PAGE_INVALID: chunk 页 0 行却声称仍有后续页，预取中止')
          const need = RESULT_ARTIFACT_PREVIEW_ROWS - this.resultPreviewRows.length
          const take = rows.slice(0, need)
          if (take.length && !this.resultPreviewColumns.length) this.resultPreviewColumns = this.resultArtifactColumns(take)
          this.resultPreviewRows = this.resultPreviewRows.concat(take)
          cursor = chunk.nextCursor === undefined ? null : chunk.nextCursor
          // F2：块内未消费部分必须保留，否则"加载更多"会跳到下一块而漏掉本块剩余行。
          const remainder = rows.slice(take.length)
          if (remainder.length) {
            const room = Math.max(0, RESULT_ARTIFACT_PREVIEW_MAX_ROWS - this.resultPreviewRows.length)
            this.resultPreviewPending = remainder.slice(0, room)
            this.resultPreviewCapped = remainder.length > room
            // 注意：绝不丢弃 nextCursor——剩余行消费完后仍需按该游标继续取下一块，否则会丢块。
          } else {
            this.resultPreviewPending = []
          }
          // 已到最后一页（nextCursor=null）或已达首屏上限即停，不再发多余请求。
          if (cursor === null || this.resultPreviewRows.length >= RESULT_ARTIFACT_PREVIEW_ROWS) break
        }
        this.resultPreviewCursor = cursor
        this.resultPreviewHasMore = this.resultPreviewPending.length > 0 || cursor !== null
      } catch (e) {
        if (this.currentTicket(ticket) && epoch === this.resultPreviewEpoch) this.resultPreviewError = e && e.message ? e.message : String(e)
      } finally {
        if (this.currentTicket(ticket) && epoch === this.resultPreviewEpoch) this.resultPreviewLoading = false
      }
    },
    async loadMoreResultArtifactPreview() {
      if (this.resultPreviewLoading || !this.resultPreviewHasMore || !this.resultPreviewRef) return
      const ticket = this.stateTicket()
      const epoch = ++this.resultPreviewEpoch
      this.resultPreviewLoading = true; this.resultPreviewError = ''
      try {
        // F2：先消费上一块里未展示的剩余行（连续分页，不漏行）。
        if (this.resultPreviewPending.length) {
          const take = this.resultPreviewPending.slice(0, RESULT_ARTIFACT_PREVIEW_ROWS)
          this.resultPreviewPending = this.resultPreviewPending.slice(take.length)
          this.resultPreviewRows = this.resultPreviewRows.concat(take)
          this.resultPreviewHasMore = this.resultPreviewPending.length > 0 || this.resultPreviewCursor !== null
          if (this.resultPreviewRows.length >= RESULT_ARTIFACT_PREVIEW_MAX_ROWS) {
            this.resultPreviewHasMore = false
            this.resultPreviewCapped = true
          }
          return
        }
        if (this.resultPreviewRows.length >= RESULT_ARTIFACT_PREVIEW_MAX_ROWS) {
          this.resultPreviewHasMore = false
          this.resultPreviewCapped = true
          return
        }
        // "加载更多"仅按页续取：一次点击恰取一页（服务端 chunk 有界），绝不一次拉全量。
        const chunk = await getArtifactChunks(this.resultPreviewRef, this.resultPreviewCursor)
        if (!this.currentTicket(ticket) || epoch !== this.resultPreviewEpoch) return
        const rows = chunk && Array.isArray(chunk.rows) ? chunk.rows : null
        if (!rows) throw new Error('ARTIFACT_CHUNK_PAGE_INVALID: chunk 页缺少 rows 数组，续取中止')
        if (!rows.length && chunk.nextCursor !== null && chunk.nextCursor !== undefined) throw new Error('ARTIFACT_CHUNK_PAGE_INVALID: chunk 页 0 行却声称仍有后续页，续取中止')
        if (!this.resultPreviewColumns.length && rows.length) this.resultPreviewColumns = this.resultArtifactColumns(rows)
        const needMore = RESULT_ARTIFACT_PREVIEW_ROWS
        const take = rows.slice(0, needMore)
        this.resultPreviewRows = this.resultPreviewRows.concat(take)
        const remainder = rows.slice(take.length)
        this.resultPreviewCursor = chunk.nextCursor === undefined ? null : chunk.nextCursor
        if (remainder.length) {
          const room = Math.max(0, RESULT_ARTIFACT_PREVIEW_MAX_ROWS - this.resultPreviewRows.length)
          this.resultPreviewPending = remainder.slice(0, room)
          this.resultPreviewCapped = remainder.length > room
        } else {
          this.resultPreviewPending = []
        }
        this.resultPreviewHasMore = this.resultPreviewPending.length > 0 || this.resultPreviewCursor !== null
        if (this.resultPreviewRows.length >= RESULT_ARTIFACT_PREVIEW_MAX_ROWS) {
          this.resultPreviewHasMore = false
          this.resultPreviewCapped = true
        }
      } catch (e) {
        if (this.currentTicket(ticket) && epoch === this.resultPreviewEpoch) this.resultPreviewError = e && e.message ? e.message : String(e)
      } finally {
        if (this.currentTicket(ticket) && epoch === this.resultPreviewEpoch) this.resultPreviewLoading = false
      }
    },
    async startSelectedResult() {
      try {
        if (!this.selectedArtifact) throw new Error('请先选择分析结果')
        const selection = JSON.parse(JSON.stringify(this.selectedArtifact.selection))
        const authorization = this.captureOrdinaryAuthorization()
        await this.startActions(null, null, authorization, createOperationId(), '将分析结果写入授权选区', selection)
      } catch (e) { this.error = e.message }
    },
    async startActions(actions, conversationId, authorization, requestId, goal, resultArtifact = null) {
      if (this.creationUncertain) throw new Error('RESULT_UNKNOWN: 请先核实原创建请求')
      if ((resultArtifact ? !this.resultWritesEnabled : classifyAiActions(actions, this.controlledActions) !== 'controlled-values') || !this.controlledWritesEnabled || !this.ordinaryWritesEnabled || this.busy || this.operating) throw new Error('CONTROLLED_DISABLED: 当前不能开始普通 AI 受控写入')
      this.beginStateChange()
      const ticket = this.stateTicket()
      const generation = this.generation
      this.operating = true; this.error = ''; this.workspace.lock(true)
      let attempted = false
      try {
        if (!authorization || !authorization.workspace) throw new Error('缺少发送时的写入授权')
        if (authorization.resultSheetAuthorization && !resultArtifact) throw new Error('新建结果模式需要选择真实分析结果，或使用计划执行')
        const state = await this.workspace.prepare(authorization.workspace)
        if (!this.currentTicket(ticket)) throw new Error('工作区已切换')
        this.pendingRequest = { entryPoint: 'ordinary-ai', requestId, goal, workbookId: this.workbookId, branchId: state.branchId,
          loadedRevision: state.loadedRevision, expectedDraftVersion: state.draftVersion, expectedBranchVersion: state.branchVersion,
          activeSheetId: state.activeSheetId, writeScopes: state.writeScopes, overwrite: authorization.allowOverwrite ? 'confirmed' : 'empty-only' }
        if (resultArtifact) {
          if (!Array.isArray(state.writeScopes) || state.writeScopes.length !== 1) throw new Error('结果写回需要一个明确目标选区')
          this.pendingRequest.resultArtifact = resultArtifact
          if (authorization.resultSheetAuthorization) {
            this.pendingRequest.resultSheetAuthorization = authorization.resultSheetAuthorization
            this.pendingRequest.overwrite = 'confirmed'
          } else this.pendingRequest.resultTarget = { sheetId: state.writeScopes[0].sheetId, range: state.writeScopes[0].range }
        } else this.pendingRequest.actions = actions
        if (conversationId) this.pendingRequest.conversationId = conversationId
        this.rememberCreation('CONTROLLED_WRITE'); attempted = true
        const created = await createOrResolveControlledRun('CONTROLLED_WRITE', this.pendingRequest, agentRequest)
        if (!this.acceptRun(created, ticket, true)) throw new Error('工作区已切换，创建结果需核实')
        this.clearCreation()
        this.syncRequired = true; this.events = []; this.schedule()
        return this.run
      } catch (e) {
        if (this.currentTicket(ticket)) {
          this.error = e.message
          if (attempted && (e.creationUncertain || !e.definitive)) { this.creationUncertain = true; this.syncRequired = true; this.run = null; this.error += '；创建结果需核实，保持保护，请勿重新提交'; }
          else if (attempted) { this.clearCreation(); this.operating = false; this.syncRequired = true; await this.attach() }
          else this.workspace.lock(false)
        }
        throw e
      } finally { if (this.currentTicket(ticket)) this.operating = false }
    },
    async loadReadDisplayResults() {
      if (!this.run || this.run.status !== 'COMPLETED' ||
          !(this.run.plan && this.run.plan.steps.some(step => step.tool === 'read_display')) ||
          this.readDisplayRunId === this.run.runId || this.readDisplayLoading) return
      const ticket = this.stateTicket(this.run.runId)
      this.readDisplayLoading = true; this.readDisplayError = ''
      try {
        const response = await agentRequest('/runs/' + ticket.runId + '/read-display-results', null, 'get')
        if (!this.currentTicket(ticket)) return
        if (!response || response.runId !== ticket.runId || String(response.workbookId) !== String(ticket.workbookId) || !Array.isArray(response.items)) throw new Error('读取结果身份不符，请重新查看')
        this.readDisplayResults = response.items; this.readDisplayRunId = ticket.runId
      } catch (e) { if (this.currentTicket(ticket)) this.readDisplayError = '读取结果暂不可用：' + e.message }
      finally { if (this.currentTicket(ticket)) this.readDisplayLoading = false }
    },
    publishOrdinary(error) {
      if (this.run && this.run.entryPoint === 'ordinary-ai') this.$emit('ordinary-result', { run: this.run, error: error && error.message })
    },
    schedule() {
      clearTimeout(this.timer); clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = setInterval(() => {
        if (this.activeRun && !['PAUSED', 'CANCELLING'].includes(this.run.status)) {
          const ticket = this.stateTicket(this.run.runId)
          agentRequest('/runs/' + this.run.runId + '/lease-heartbeat', { fencingToken: this.run.fencingToken }).catch(e => { if (this.currentTicket(ticket)) this.error = e.message })
        }
      }, 20000)
      this.timer = setTimeout(this.poll, 500)
    },
    async poll() {
      if (this.operating || !this.run || !this.run.runId) return
      if (this.polling) {
        // An old context may still own the in-flight HTTP request. Keep the current task observable.
        if (this.activeRun) { clearTimeout(this.timer); this.timer = setTimeout(this.poll, 500) }
        return
      }
      this.polling = true
      const id = this.run.runId
      const generation = this.generation
      const ticket = this.stateTicket(id)
      try {
        const latest = await getAgent(id)
        if (!this.acceptRun(latest, ticket)) return
        this.syncRequired = true
        const after = this.events.length ? this.events[this.events.length - 1].sequence : 0
        const events = await agentRequest('/runs/' + id + '/events?after=' + after, null, 'get')
        if (!this.currentTicket(ticket)) return
        this.events = this.events.concat(events).slice(-200)
        if (this.run.status === 'EXECUTING' && this.run.call && this.run.call.transportVersion === 2 && this.run.call.status === 'PENDING') {
          const call = await agentRequest('/runs/' + id + '/controlled-claims', { clientId: this.clientId, fencingToken: this.run.fencingToken })
          if (!this.currentTicket(ticket)) throw new Error('页面或核实操作已切换，不执行旧调用')
          if (call.claimToken && call.actions) {
            const acknowledged = await submitControlledCall(this.workspace, call, id, agentRequest,
              () => this.currentTicket(ticket))
            if (!this.acceptRun(acknowledged, ticket)) return
            if (this.run.lastControlledResult && this.run.lastControlledResult.callId === call.callId && this.run.lastControlledResult.persistenceStatus === 'SAVED') await this.workspace.acceptControlled(this.run.lastControlledResult)
          }
        }
        if (this.snapshotWritesEnabled && this.run.status === 'EXECUTING' && this.run.call && this.run.call.status === 'PENDING') {
          const call = await agentRequest('/runs/' + id + '/tool-claims', { clientId: this.clientId, fencingToken: this.run.fencingToken })
          if (call.callId) {
            let receipt = { callId: call.callId, claimToken: call.claimToken, argsHash: call.argsHash, fencingToken: call.fencingToken, ok: false }
            try { receipt.snapshot = await this.workspace.apply(call.snapshot); receipt.ok = true; receipt.calculationVerified = true } catch (e) { this.error = e.message }
            // Only retry the identical receipt, never the browser operation.
            let result
            try { result = await agentRequest('/runs/' + id + '/tool-results', receipt) }
            catch (e) { if (!this.currentTicket(ticket)) return; result = await agentRequest('/runs/' + id + '/tool-results', receipt) }
            if (!this.acceptRun(result, ticket)) return
            if (receipt.ok) await this.workspace.saved()
          }
        }
        if (!this.activeRun) { clearInterval(this.heartbeatTimer); await this.synchronize(generation); await this.loadReadDisplayResults() }
        this.publishOrdinary()
      } catch (e) { if (this.currentTicket(ticket)) { if (e.run) this.acceptRun(e.run, ticket); this.error = e.message; this.publishOrdinary(e) } }
      finally { this.polling = false; if (this.currentTicket(ticket) && this.activeRun && !this.operating) this.timer = setTimeout(this.poll, 2000) }
    },
    async stop() { if (this.operating) return; this.beginStateChange(); const ticket = this.stateTicket(this.run.runId); this.operating = true; this.syncRequired = true; this.workspace.lock(true); const generation = this.generation;
      try { const run = await agentRequest('/runs/' + this.run.runId + '/cancel', {});
        if (!this.currentTicket(ticket)) return; this.acceptRun(run, ticket);
        if (!await this.refreshRun(ticket)) return;
        if (!this.activeRun) await this.synchronize(generation); else this.schedule()
      } catch (e) { await this.reconcileStateError(ticket, e) } finally { if (this.currentTicket(ticket)) this.operating = false } },
    async recover() {
      if (this.creationUncertain) { await this.attach(); return }
      if (this.operating) return
      this.beginStateChange()
      const ticket = this.stateTicket(this.run.runId)
      this.operating = true
      const generation = this.generation
      try {
        if (!this.activeRun) { await this.synchronize(generation); return }
        const id = this.run.runId
        const cancelled = await agentRequest('/runs/' + id + '/cancel', {})
        if (!this.currentTicket(ticket)) return
        this.acceptRun(cancelled, ticket)
        if (!await this.refreshRun(ticket)) return
        if (!this.activeRun) { await this.synchronize(generation); return }
        const state = await this.workspace.reload(() => this.currentTicket(ticket))
        if (!this.currentTicket(ticket)) return
        const resolved = await agentRequest('/runs/' + id + '/resume', { reloadedServerDraft: true, expectedRevision: state.revision })
        if (!this.currentTicket(ticket)) return
        this.acceptRun(resolved, ticket)
        if (!await this.refreshRun(ticket)) return
        this.error = ''; if (this.activeRun) this.schedule(); else await this.synchronize(generation)
      } catch (e) { await this.reconcileStateError(ticket, e) } finally { if (this.currentTicket(ticket)) this.operating = false }
    },
    async sendAnswer() {
      if (this.operating) return
      this.beginStateChange()
      const ticket = this.stateTicket(this.run.runId)
      this.operating = true
      try { const run = await agentRequest('/runs/' + ticket.runId + '/answers', { answer: this.answer }); if (!this.currentTicket(ticket)) return; this.acceptRun(run, ticket); if (!await this.refreshRun(ticket)) return; this.answer = ''; this.error = ''; if (this.activeRun) this.schedule(); else await this.synchronize(ticket.generation) }
      catch (e) { await this.reconcileStateError(ticket, e) } finally { if (this.currentTicket(ticket)) this.operating = false }
    }
  }
}
</script>

<style scoped>
.agent-task { padding: 12px; margin: 8px 0; border: 1px solid #c7d9ef; border-radius: 6px; font-size: 12px; line-height: 1.7; background: #f6f9fe; }
.agent-controls { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
.agent-task ol, .agent-task ul { padding-left: 20px; }
.result-sheet-dimension { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.result-sheet-dimension > span { width: 72px; }
.result-artifact-preview { margin-top: 8px; min-width: 0; }
.result-artifact-preview p { margin: 4px 0; }
.result-preview-grid { max-width: 100%; overflow: auto; }
.result-preview-grid table { border-collapse: collapse; }
.result-preview-grid th, .result-preview-grid td { border: 1px solid #dce4ee; padding: 3px 6px; white-space: pre-wrap; min-width: 32px; }
</style>
