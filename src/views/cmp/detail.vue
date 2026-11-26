<template>
  <div class="cmp-detail" v-loading="pageLoading">
    <el-alert
      title="开发代理模式：正式网关未验证"
      type="warning"
      :closable="false"
      show-icon
      class="cmp-banner"
    />
    <div class="cmp-detail-body">
      <!-- 左侧：文档信息 + 解析状态 + 结果浏览 -->
      <div class="cmp-main">
        <el-card shadow="never" class="cmp-card">
          <div slot="header" class="cmp-card-header">
            <span>文档信息</span>
          </div>
          <el-descriptions v-if="document" :column="2" border size="small">
            <el-descriptions-item label="名称">{{ document.displayName || '-' }}</el-descriptions-item>
            <el-descriptions-item label="documentId">{{ document.documentId }}</el-descriptions-item>
            <el-descriptions-item label="sourceKey">{{ document.sourceObjectKey }}</el-descriptions-item>
            <el-descriptions-item label="大小">{{ formatBytes(document.sizeBytes) }}</el-descriptions-item>
            <el-descriptions-item label="sha256" :span="2">{{ document.sha256 }}</el-descriptions-item>
          </el-descriptions>
          <el-alert v-else-if="documentError" :title="documentError" type="error" :closable="false" show-icon />
        </el-card>

        <el-card shadow="never" class="cmp-card">
          <div slot="header" class="cmp-card-header">
            <span>解析任务</span>
            <div>
              <el-button
                type="primary"
                size="mini"
                :disabled="!canStart"
                @click="startParse"
              >{{ canRetryParse ? '重新解析' : '开始解析' }}</el-button>
              <el-button
                type="warning"
                size="mini"
                :disabled="!canCancelJob"
                @click="cancelParse"
              >取消</el-button>
              <el-button size="mini" :disabled="jobActionInFlight" @click="refreshJob">刷新状态</el-button>
              <el-button
                v-if="latestJob && latestJob.nativeState === 'SUCCEEDED'"
                size="mini"
                :disabled="verifyInFlight"
                @click="reverify"
              >{{ verifyInFlight ? '核对中…' : '重新核对' }}</el-button>
            </div>
          </div>
          <div v-if="latestJob" class="cmp-job-line">
            <el-tag :type="jobTagType" size="small">{{ jobLabel }}</el-tag>
            <span class="cmp-job-meta">cmpJobId: {{ latestJob.cmpJobId }}</span>
            <span v-if="latestJob.pythonJobId" class="cmp-job-meta">pythonJobId: {{ latestJob.pythonJobId }}</span>
            <span v-if="pollState === 'max-polls'" class="cmp-job-meta">轮询已达上限（200 次），请手动刷新</span>
          </div>
          <div v-else class="cmp-job-line cmp-muted">尚未发起解析任务</div>
          <div v-if="jobNotice" class="cmp-job-line cmp-muted">{{ jobNotice }}</div>
          <el-alert
            v-if="latestJob && latestJob.syncState === 'UNKNOWN'"
            title="同步状态待核对：上游调用超时或失败，不代表任务失败；可点击“刷新状态”复核"
            type="warning"
            :closable="false"
            show-icon
            class="cmp-inline-alert"
          />
          <el-alert
            v-if="latestJob && latestJob.nativeState === 'FAILED' && latestJob.errorMessage"
            :title="'任务失败：' + latestJob.errorMessage"
            type="error"
            :closable="false"
            show-icon
            class="cmp-inline-alert"
          />
          <!-- 结果核验状态单独一行：解析完成 ≠ 结果可用（§3.1 第三类事实） -->
          <div v-if="verificationLabel" class="cmp-job-line">
            <el-tag size="mini" :type="verificationLabel.type">{{ verificationLabel.text }}</el-tag>
            <span v-if="verificationLabel.reason" class="cmp-job-meta cmp-wrap">{{ verificationLabel.reason }}</span>
            <span v-if="verifyInFlight" class="cmp-job-meta">正在对整份结果做完整核验…</span>
          </div>
          <el-alert v-if="jobError" :title="jobError" type="warning" :closable="false" show-icon class="cmp-inline-alert" />
        </el-card>

        <el-card shadow="never" class="cmp-card">
          <div slot="header" class="cmp-card-header">
            <span>解析结果</span>
            <div>
              <!-- TASK-CMP-FILL-WORKSPACE-07 FW05：整体填充工作台入口（刷新后仍可用，数据来自服务端回读） -->
              <el-button size="mini" :disabled="!resultAvailableNow" @click="fillWorkbenchVisible = true">整体填充结果</el-button>
              <el-button
                size="mini"
                type="primary"
                plain
                :loading="fillAiRunning"
                :disabled="!resultAvailableNow || fillAiRunning"
                @click="startWorkbenchAiFill"
              >AI 填充（工作台）</el-button>
              <el-button v-if="resultAvailableNow" size="mini" :disabled="structureLoading" @click="loadStructure">重新加载</el-button>
            </div>
          </div>

          <template v-if="resultAvailableNow">
            <el-alert v-if="structureLoadError" :title="structureLoadError" type="error" :closable="false" show-icon class="cmp-inline-alert" />
            <div v-loading="structureLoading" class="cmp-structure">
              <div class="cmp-outline" role="region" aria-label="章节目录" tabindex="0">
                <el-tree
                  ref="outlineTree"
                  :data="sectionTree"
                  node-key="id"
                  :props="{ label: 'label', children: 'children' }"
                  default-expand-all
                  highlight-current
                  :expand-on-click-node="false"
                  @node-click="onSectionClick"
                />
              </div>
              <div ref="resultBlocks" class="cmp-blocks" role="region" aria-label="解析正文" tabindex="0">
                <template v-if="currentSection">
                  <div class="cmp-section-title">{{ currentSectionLabel }}</div>
                  <el-alert
                    v-for="(w, wi) in currentSectionWarnings"
                    :key="'sw' + wi"
                    :title="'章节警告：' + (w.code || '') + ' ' + (w.message || '')"
                    type="warning"
                    :closable="false"
                    show-icon
                    class="cmp-inline-alert"
                  />
                  <div v-for="block in currentBlocks" :key="block.blockId" class="cmp-block">
                    <div class="cmp-block-meta">
                      <el-tag size="mini" :type="blockTypeTag(block.type)">{{ blockTypeLabel(block.type) }}</el-tag>
                      <span class="cmp-job-meta">blockId: {{ block.blockId }}</span>
                      <span class="cmp-job-meta">第 {{ block.page }} 页</span>
                      <el-tag v-if="block.extractionStatus && block.extractionStatus !== 'SUCCESS'" size="mini" :type="extractionTagType(block.extractionStatus)">{{ block.extractionStatus }}</el-tag>
                      <el-button type="text" size="mini" @click="viewSourcePage(block.page)">查看原文第 {{ block.page }} 页</el-button>
                    </div>
                    <p v-if="block.type === 'text'" class="cmp-text">{{ block.text }}</p>
                    <el-table
                      v-else-if="block.type === 'table'"
                      :data="tableRows(block.rows)"
                      size="mini"
                      border
                      class="cmp-table"
                    >
                      <el-table-column
                        v-for="ci in tableColCount(block.rows)"
                        :key="ci"
                        :label="'列' + ci"
                      >
                        <template slot-scope="scope">{{ scope.row[ci - 1] }}</template>
                      </el-table-column>
                    </el-table>
                    <div v-else-if="block.type === 'image'" class="cmp-image">
                      <img v-if="assetUrl(block.assetId)" :src="assetUrl(block.assetId)" alt="解析图片" />
                      <!-- R1-5 [P2]：消费队列状态——失败/超时/身份不匹配如实呈现，不再伪装"加载中" -->
                      <div v-else-if="assetStateOf(block.assetId).state !== 'QUEUED' && assetStateOf(block.assetId).state !== 'LOADING'"
                           class="cmp-asset-error">
                        <span>{{ assetStateText(block.assetId) }}</span>
                        <el-button v-if="assetStateOf(block.assetId).state === 'TIMEOUT' || assetStateOf(block.assetId).state === 'READ_FAILED' || assetStateOf(block.assetId).state === 'NOT_FOUND'"
                                   type="text" size="mini" @click="retryAsset(block.assetId)">重试</el-button>
                      </div>
                      <span v-else class="cmp-muted">图片加载中…</span>
                    </div>
                  </div>
                </template>
                <div v-else class="cmp-muted">点击左侧章节查看正文块</div>
              </div>
            </div>
            <!-- TASK-CMP-UX-IMPORT-02 §4.3：警告改为聚合折叠，不再逐条撑满页面 -->
            <parse-warnings
              :warnings="documentWarnings"
              :section-warnings="sectionWarningsMap"
              :locate="true"
              @locate="onWarnLocate"
            />
          </template>
          <el-alert
            v-else-if="resultGateReason"
            :title="resultGateReason.message"
            :type="resultGateReason.code === 'RESULT_INTEGRITY' ? 'error' : 'info'"
            :closable="false"
            show-icon
          />
          <div v-else class="cmp-muted">结果区仅在解析完成且校验通过后展示。</div>
        </el-card>
      </div>

      <!-- 右侧：要求条目面板（TASK-CMP-ITEMS-01 正式 54 条目目录，替换原演示属性面板） -->
      <div class="cmp-side">
        <!-- 结果核验结论变化（含换 attempt/manifest）→ 面板按新身份重建：
             概览/历史/预览身份全部随上下文失效，旧结论不落新身份（§5.2） -->
        <requirement-panel
          :key="panelKey"
          :asset-queue="assetQueue"
          :document-id="documentId"
          :section-tree="sectionTree"
          :structure-identity="resultIdentity"
          :verification-state="verification ? verification.state : null"
          :result-loading="verifyInFlight"
          @reload-structure="loadStructure"
          @locate-source="onPanelLocateSource"
        />
      </div>
    </div>

    <el-dialog
      :visible="!!sourceUrl"
      :title="sourcePage ? `原件回查（第 ${sourcePage} 页）` : '原件回查'"
      class="cmp-source-dialog"
      fullscreen
      append-to-body
      @close="closeSourceViewer"
    >
      <iframe v-if="sourceUrl" :src="sourceUrl" class="cmp-source-frame" title="原件回查" />
    </el-dialog>

    <el-alert
      v-if="fillAiNotice"
      :title="fillAiNotice"
      type="warning"
      :closable="true"
      show-icon
      class="cmp-inline-alert"
      @close="fillAiNotice = ''"
    />

    <!-- 整体填充工作台（TASK-CMP-FILL-WORKSPACE-07 FW05/FW06） -->
    <fill-workbench
      ref="fillWorkbench"
      :visible.sync="fillWorkbenchVisible"
      :document-id="documentId"
      :blocks="blocks"
      :asset-queue="assetQueue"
      :ai-draft="fillAiDraft"
      @locate-source="onPanelLocateSource"
    />
  </div>
</template>

<script>
import cmpApi from '@/api/cmp/request'
import { jobDisplay, shouldPoll, canStartParse, canCancel, resultGate, truncateSha, formatBytes } from '@/api/cmp/state'
import { createPollingController } from '@/api/cmp/polling'
import {
  resultIdentityOf, identityKey, verificationOutcome, verificationProjection, sameVerificationIdentity
} from '@/api/cmp/jobStatus'
import { createGate } from '@/api/cmp/flightCoalesce'
import { createAssetQueue, createCmpLoader, ASSET_KIND } from '@/api/cmp/assetQueue'
import { createIdempotencyKeySession } from '@/api/cmp/payload'
import { appendPageFragment } from '@/api/cmp/range'
import { identityFromStructure } from '@/api/cmp/requirements'
import { projectSectionTree, resolveSectionSelection } from '@/api/cmp/sectionProjection'
import { buildPreviewPayload, validatePreviewResponse } from '@/api/cmp/aiFill'
import { sameFillIdentity } from '@/api/cmp/fillWorkspace'
import { readFailureLabel } from '@/api/cmp/errors'
import RequirementPanel from './components/RequirementPanel'
import ParseWarnings from './components/ParseWarnings'
import FillWorkbench from './components/FillWorkbench'

export default {
  name: 'CmpDocumentDetail',
  components: { RequirementPanel, ParseWarnings, FillWorkbench },
  data() {
    return {
      documentId: this.$route.params.documentId,
      document: null,
      documentError: '',
      pageLoading: false,
      latestJob: null,
      // 结果核验结论（§3.3）：绑定完整身份，换代即失效
      verification: null,
      verifyInFlight: false,
      // 完整核验并发上限 1（详情页同时只有一个身份在核验）
      verifyGate: createGate(1),
      verifyToken: 0,
      jobActionInFlight: false,
      jobError: '',
      pollState: '',
      pollController: null,
      idemSession: null,
      jobNotice: '',
      // 结构/结果
      structure: null,
      documentWarnings: [],
      structureLoading: false,
      structureLoadError: '',
      structureLoadErrorKind: '',
      currentSectionId: null,
      // 浏览结构时的结果身份（契约 §4：预览/保存原样带回，缺失则由服务端拒绝）
      resultIdentity: null,
      // AI 填充（工作台模式）：sourceCoverage=true 的预览结果，交给工作台转成未保存草稿
      fillAiRunning: false,
      fillAiDraft: null,
      fillAiNotice: '',
      // TASK-CMP-READ-PERFORMANCE-04 §6.2：**页面级共享资产队列**。
      // 详情、条目面板、穿梭弹窗共用这一个实例 → 三类资产合计实际在途 ≤ 2。
      assetQueue: null,
      // RP15 P1：sectionId -> 该章节发出的资产请求句柄（切章撤销排队项用）
      sectionAssetHandles: {},
      assetStates: {},
      // R1-3 [P1]：页面销毁与资产上下文世代——写回前核对，过期响应不得创建 blob
      destroyed: false,
      assetEpoch: 0,
      // 原件回查
      sourceUrl: '',
      sourcePage: 0,
      sourceObjectUrl: '',
      assetUrls: {},
      // 整体填充工作台入口（FW05）
      fillWorkbenchVisible: false
    }
  },
  computed: {
    jobLabel() {
      return jobDisplay(this.latestJob).label
    },
    jobTagType() {
      return jobDisplay(this.latestJob).type
    },
    canStart() {
      return canStartParse(this.latestJob, this.jobActionInFlight)
    },
    canRetryParse() {
      const job = this.latestJob
      return !!job && job.syncState === 'SYNCED' &&
        (job.nativeState === 'FAILED' || job.nativeState === 'CANCELLED')
    },
    canCancelJob() {
      return canCancel(this.latestJob, this.jobActionInFlight)
    },
    /** 结果区门控：**只采信本页对当前身份的完整核验结论**（AVAILABLE）。 */
    resultAvailableNow() {
      return !!(this.verification && this.verification.state === 'AVAILABLE' &&
        this.verificationStillValid)
    },
    /** 当前核验结论是否仍属于当前任务身份（换代/attempt 变化即失效）。 */
    verificationStillValid() {
      if (!this.verification || !this.latestJob) return false
      return this.verification.key === identityKey(resultIdentityOf(this.latestJob))
    },
    /** 面板上下文键：任务身份 + 核验结论变化都会改变它。 */
    panelKey() {
      if (!this.latestJob) return 'none'
      const id = resultIdentityOf(this.latestJob)
      const k = identityKey(id) || 'no-identity'
      const v = this.verification && this.verification.key === k ? this.verification.state : 'NONE'
      return k + '#' + v
    },
    verificationLabel() {
      if (!this.latestJob) return null
      if (!this.verificationStillValid) {
        if (this.verifyInFlight) return verificationProjection({ state: 'VERIFYING' })
        return verificationProjection(null)
      }
      return verificationProjection(this.verification)
    },
    resultGateReason() {
      // 结果区只在**当前身份完整核验通过**时展示；其余情况给出如实原因
      if (this.resultAvailableNow) return null
      if (this.verifyInFlight) return { code: 'RESULT_NOT_READY', message: '正在核验结果，请稍候' }
      if (this.structureLoadErrorKind) {
        return resultGate(this.latestJob, { ok: false, code: this.structureLoadErrorKind }).reason
      }
      if (this.latestJob && this.latestJob.syncState === 'UNKNOWN') {
        return { code: 'RESULT_NOT_READY', message: '同步状态待核对（不代表任务失败），请刷新状态后重试' }
      }
      if (this.verificationStillValid && this.verification) {
        const v = this.verification
        if (v.state === 'REJECTED') return { code: 'RESULT_INTEGRITY', message: v.detail || '结果完整性校验未通过' }
        if (v.state === 'UNKNOWN') return { code: 'RESULT_VERIFY_UNKNOWN', message: '结果核验未完成或失败：' + (v.detail || '请点击“重新核对”') }
      }
      return resultGate(this.latestJob, null).reason
    },
    sections() {
      return (this.structure && this.structure.sections) || []
    },
    blocks() {
      return (this.structure && this.structure.blocks) || []
    },
    sectionTree() {
      const byParent = new Map()
      for (const s of this.sections) {
        const pid = s.parentId || null
        if (!byParent.has(pid)) byParent.set(pid, [])
        byParent.get(pid).push({
          id: s.sectionId,
          raw: s,
          label: (s.number ? s.number + ' ' : '') + (s.title || s.sectionId),
          children: []
        })
      }
      const attach = (nodes) => {
        for (const n of nodes) {
          n.children = attach(byParent.get(n.id) || [])
        }
        return nodes
      }
      return attach(byParent.get(null) || [])
    },
    currentSection() {
      return this.sections.find(s => s.sectionId === this.currentSectionId) || null
    },
    currentSectionLabel() {
      const s = this.currentSection
      if (!s) return ''
      return (s.number ? s.number + ' ' : '') + (s.title || s.sectionId)
    },
    currentSectionWarnings() {
      return (this.currentSection && this.currentSection.warnings) || []
    },
    /**
     * TASK-CMP-UX-IMPORT-02 §4.3：全文档章节告警按 sectionId 汇总，
     * 供 ParseWarnings 与文档级告警统一聚合（字符串型/对象型均可）。
     */
    sectionWarningsMap () {
      const map = {}
      const walk = function (nodes) {
        (nodes || []).forEach(function (n) {
          if (Array.isArray(n.warnings) && n.warnings.length > 0) {
            map[n.id] = n.warnings.slice()
          }
          if (Array.isArray(n.children)) walk(n.children)
        })
      }
      walk(this.sectionTree)
      return map
    },
    currentBlocks() {
      const s = this.currentSection
      if (!s) return []
      const byId = new Map(this.blocks.map(b => [b.blockId, b]))
      const list = []
      const selection = resolveSectionSelection(projectSectionTree(this.sectionTree), [s.sectionId], true)
      for (const bid of selection.blockIds) {
        const b = byId.get(bid)
        if (b) list.push(b)
      }
      list.sort((a, b) => (a.order || 0) - (b.order || 0))
      return list
    },
  },
  watch: {
    resultAvailableNow(available) {
      if (available && !this.structure) this.loadStructure()
    },
    // RP15：选章节才加载该章节图片（按需）；未选章节时不发任何资产请求。
    // 切章时要**先撤销旧章节尚未发出的排队项**：否则它们会在槽位释放时抢在
    // 当前章节的图片之前发出（复核 .crp11 P1）。
    currentSectionId(now, before) {
      const resultBlocks = this.$refs.resultBlocks
      if (resultBlocks) resultBlocks.scrollTop = 0
      this.revokeSectionAssets(before)
      this.ensureSectionImages()
    }
  },
  created() {
    // 共享资产队列：loader 只在**取得槽位后**才发起请求，排队项不启动网络超时
    this.assetQueue = createAssetQueue({
      limit: 2,
      timeoutMs: 120000,
      loader: createCmpLoader(cmpApi, 120000)
    })
    this.unsubscribeAssetQueue = this.assetQueue.subscribe((s) => {
      this.assetQueueStats = s
    })
    this.idemSession = createIdempotencyKeySession()
    this.pollController = createPollingController({
      fetchJob: (id) => this.fetchJobById(id),
      isHidden: () => typeof document !== 'undefined' && !!document.hidden,
      onUpdate: (job) => { this.onJobUpdated(job) },
      onError: (e) => { this.jobError = '轮询失败：' + (e && e.message ? e.message : String(e)) },
      onStop: (reason) => { this.pollState = reason }
    })
    if (typeof document !== 'undefined' && document.addEventListener) {
      this._onVisibility = () => {
        if (!document.hidden) this.pollController.notifyVisible()
      }
      document.addEventListener('visibilitychange', this._onVisibility)
    }
    this.loadDocument()
  },
  // FW06：切文档/离开页面前，工作台有未保存草稿必须显式处理
  beforeRouteLeave(to, from, next) {
    const wb = this.$refs.fillWorkbench
    if (wb && wb.hasUnsavedDrafts && typeof this.$confirm === 'function') {
      this.$confirm('整体填充结果有未保存的修改，离开后丢失。确定离开？', '未保存修改', { type: 'warning' })
        .then(() => next())
        .catch(() => next(false))
      return
    }
    next()
  },
  beforeDestroy() {
    if (this._onVisibility && typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', this._onVisibility)
    }
    if (this.pollController) this.pollController.destroy()
    this.verifyToken += 1
    // 撤销尚未发出的资产请求；已发出的保持名额直到真实结算
    if (this.assetQueue) this.assetQueue.invalidatePending()
    if (this.unsubscribeAssetQueue) this.unsubscribeAssetQueue()
    // R1-3 [P1]：销毁必须在**已发出请求的回调写回之前**生效——
    // epoch/destroyed 双核对让旧响应不能创建 blob。
    this.destroyed = true
    this.assetEpoch += 1
    this.revokeObjectUrls()
  },
  methods: {
    /**
     * AI 填充（工作台模式，FW07/AC15）：
     *  1) 以 sourceCoverage=true 调 AI 预览——服务端才把 9 个大类也当目标、允许同原文多目标；
     *  2) 响应身份必须与发起时一致（迟到/换代响应丢弃）；
     *  3) 成功后自动打开双树工作台，把 AI_FILLED 建议转成**未保存草稿**（人工确认后才保存）。
     */
    async startWorkbenchAiFill () {
      if (!this.resultAvailableNow || this.fillAiRunning) return
      const docAtSend = this.documentId
      const identityAtSend = this.resultIdentity
      this.fillAiRunning = true
      this.fillAiNotice = ''
      try {
        const catRes = await cmpApi.getRequirementCatalog()
        if (docAtSend !== this.documentId) return          // 迟到响应：不写任何状态
        if (!catRes || !catRes.ok) {
          this.fillAiNotice = '[' + readFailureLabel(catRes) + '] 目录加载失败，AI 填充未发起'
          return
        }
        const catalogVersion = (catRes.data && catRes.data.catalogVersion) || ''
        const payload = buildPreviewPayload({
          catalogVersion: catalogVersion,
          resultIdentity: identityAtSend,
          sourceCoverage: true
        })
        const res = await cmpApi.previewAiFill(docAtSend, payload)
        if (docAtSend !== this.documentId) return
        if (!res || !res.ok) {
          this.fillAiNotice = '[' + readFailureLabel(res) + '] AI 填充未生成（人工入口不受影响）'
          return
        }
        const check = validatePreviewResponse(res.data)
        if (!check.ok) {
          this.fillAiNotice = 'AI 填充结果不可用：' + check.reason
          return
        }
        // 任务/核验状态核对（复核 BLOCKED 第四轮）：
        //   新一轮解析已启动但结构尚未换版时，resultIdentity 仍是上一版，
        //   只比身份会漏判。落地必须同时确认：本页对**当前任务**仍有 AVAILABLE 核验结论。
        if (!this.resultAvailableNow || !this.verificationStillValid) {
          this.fillAiNotice = '解析任务或核验状态已变化，本次 AI 建议已丢弃（请刷新后重试）'
          return
        }
        const respIdentity = res.data && res.data.resultIdentity
        // 三重核对（复核 BLOCKED 第 1 条）：
        //   ① 响应身份 == 发起时身份（服务端没有拿旧结果回话）；
        //   ② **当前**身份仍 == 发起时身份（请求期间同文档换了版——只比 ① 会漏掉这种）；
        //   ③ 响应身份 == 当前身份（同一件事的另一种说法，防实现漂移）。
        // 任一不成立都不写入、不打开工作台：旧版草稿套到新结果上会把内容配错。
        const nowIdentity = this.resultIdentity
        if (!respIdentity || !identityAtSend ||
            !sameFillIdentity(respIdentity, identityAtSend) ||
            !nowIdentity || !sameFillIdentity(nowIdentity, identityAtSend) ||
            !sameFillIdentity(respIdentity, nowIdentity)) {
          this.fillAiNotice = 'AI 填充期间结果版本已变化，本次建议已丢弃（请刷新后重试）'
          return
        }
        this.fillAiDraft = res.data
        this.fillWorkbenchVisible = true
      } catch (e) {
        if (docAtSend === this.documentId) {
          this.fillAiNotice = 'AI 填充失败：' + ((e && e.message) || '未知错误')
        }
      } finally {
        if (docAtSend === this.documentId) this.fillAiRunning = false
      }
    },

    truncateSha,
    formatBytes,
    async loadDocument() {
      this.pageLoading = true
      this.documentError = ''
      try {
        const res = await cmpApi.getDocument(this.documentId)
        if (res.ok) {
          this.document = res.data.document || null
          this.latestJob = res.data.latestJob || null
          // 保存当前任务的键，身份未确认时用它恢复；终态重跑由 startParse 换键。
          if (this.latestJob && this.latestJob.idempotencyKey) {
            this.idemSession.adopt(this.latestJob.idempotencyKey)
          }
          if (this.latestJob && shouldPoll(this.latestJob)) {
            this.pollController.start(this.latestJob.cmpJobId)
          } else if (this.latestJob && this.latestJob.nativeState === 'SUCCEEDED') {
            // 打开已是终态的任务：不轮询，但必须对当前身份做一次有界完整核验，
            // 不能沿用文档接口摘要里的 resultAvailable 当作核验结论（§3.3）。
            this.ensureVerified()
          }
          // 概览由面板按身份自行加载（见 panelKey），父页不重复发起同内容请求
        } else {
          this.documentError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.documentError = '文档加载异常：' + e.message
      } finally {
        this.pageLoading = false
      }
    },
    /**
     * 轮询/刷新只走**轻量状态**（view=status）：不触发整份资产核验。
     * 失败时抛错交给轮询控制器计数（有界），不在此处改写任务结论。
     */
    async fetchJobById(cmpJobId) {
      const res = await cmpApi.getParseJob(cmpJobId, { view: 'status' })
      if (!res.ok) {
        const label = res.diagnosis || res.kind || 'UNKNOWN'
        const err = new Error('[' + label + '] ' + (res.message || '状态查询失败'))
        err.cmpResult = res
        throw err
      }
      return res.data
    },
    /** onUpdate：状态落地后，若到达 SUCCEEDED 则调度一次有界完整核验。 */
    onJobUpdated(job) {
      if (!job) return
      // 任务身份变化（新 cmpJobId）→ 旧核验结论立即失效，不等待下一次核验
      if (this.latestJob && this.latestJob.cmpJobId && job.cmpJobId &&
          this.latestJob.cmpJobId !== job.cmpJobId) {
        this.invalidateVerification('任务已换代')
      }
      this.latestJob = job
      if (job.nativeState === 'SUCCEEDED') this.ensureVerified()
      // 概览由面板按身份自行加载（见 panelKey），父页不重复发起同内容请求
    },
    /** 核验失效：作废当前结论并使在途核验响应不再落地。 */
    invalidateVerification(reason) {
      this.verifyToken += 1
      this.verification = null
      this.verifyInFlight = false
      this.jobNotice = reason ? ('结果核验已失效：' + reason) : ''
    },
    /**
     * 对**当前身份**做一次有界完整核验（view=full，120s 档）。
     * 同一身份已有结论或正在核验 → 不重复发起；结论（含失败/未知）落地后不后台重做，
     * 需要重来只能手动"重新核对"（§3.3）。
     */
    ensureVerified(force) {
      const job = this.latestJob
      if (!job || !job.cmpJobId) return Promise.resolve(null)
      const id = resultIdentityOf(job)
      const key = identityKey(id)
      if (!key) return Promise.resolve(null)
      if (!force && this.verification && this.verification.key === key) {
        return Promise.resolve(this.verification)
      }
      if (this.verifyInFlight) return Promise.resolve(null)
      const self = this
      const token = ++this.verifyToken
      this.verifyInFlight = true
      this.verifyGate.withSlot(function () {
        return cmpApi.getParseJob(job.cmpJobId, { view: 'full', identity: id }).then(function (res) {
          return self.applyVerification(token, key, res)
        }, function (e) {
          return self.applyVerification(token, key, {
            ok: false, kind: 'EXCEPTION', message: e && e.message ? e.message : String(e)
          })
        })
      }).then(function () {
        return null
      }, function () {
        return null
      })
      return Promise.resolve(null)
    },
    /** 写回核验结论：token 与身份双重核对，旧响应一律丢弃。 */
    applyVerification(token, key, res) {
      if (token !== this.verifyToken) return null
      this.verifyInFlight = false
      const current = this.latestJob ? identityKey(resultIdentityOf(this.latestJob)) : null
      if (current !== key) return null
      const outcome = verificationOutcome(res)
      this.verification = {
        key: key,
        state: outcome.state,
        detail: outcome.detail,
        code: outcome.code,
        at: Date.now()
      }
      if (outcome.state === 'AVAILABLE') {
        this.loadStructure()
      } else if (outcome.state === 'REJECTED') {
        this.structureLoadError = outcome.detail || '结果完整性校验未通过'
        this.structureLoadErrorKind = outcome.code || 'RESULT_INTEGRITY'
      }
      return outcome
    },
    /** 只读"重新核对"：仅对原任务再做一次完整核验，不创建/上传/保存。 */
    async reverify() {
      if (!this.latestJob || !this.latestJob.cmpJobId) {
        await this.loadDocument()
        return
      }
      this.verifyToken += 1
      this.verification = null
      await this.ensureVerified(true)
    },
    // R2-1：任务身份未确认（syncState=UNKNOWN 且没有 pythonJobId）时，
    // "开始解析"实际是**用原键核对**，不是新建任务。
    needsIdentityRecovery() {
      return !!(this.latestJob && this.latestJob.syncState === 'UNKNOWN'
        && !this.latestJob.pythonJobId)
    },
    async startParse() {
      if (!canStartParse(this.latestJob, this.jobActionInFlight)) return
      this.jobActionInFlight = true
      this.jobError = ''
      const recovering = this.needsIdentityRecovery()
      try {
        if (this.canRetryParse && this.idemSession.peek() === this.latestJob.idempotencyKey) {
          // 已确认终态才发起新任务。若新提交超时，旧任务仍显示失败，
          // 但本会话已换过键，下一次点击继续用上次新提交的键核对。
          this.idemSession = createIdempotencyKeySession()
        }
        // 身份未确认时同一调用即"用原键核对"（键已在 loadDocument 中 adopt），
        // 不会产生新记录；成功后 latestJob 会带上 pythonJobId 并转 SYNCED。
        const res = await cmpApi.createParseJob(this.documentId, this.idemSession.getKey())
        if (res.ok) {
          this.latestJob = res.data
          this.pollState = ''
          this.jobNotice = recovering
            ? (res.data.pythonJobId ? '已核对并恢复原任务身份' : '核对未完成，任务仍待核对')
            : ''
          // 新任务/新身份：旧核验结论不得沿用
          this.invalidateVerification('')
          this.onJobUpdated(res.data)
          if (shouldPoll(res.data)) this.pollController.start(res.data.cmpJobId)
        } else {
          this.jobError = '[' + (res.diagnosis || res.kind) + '] ' + res.message
        }
      } catch (e) {
        this.jobError = '发起解析异常：' + e.message
      } finally {
        this.jobActionInFlight = false
      }
    },
    async cancelParse() {
      if (!this.latestJob || !this.latestJob.cmpJobId) return
      this.jobActionInFlight = true
      this.jobError = ''
      try {
        const res = await cmpApi.cancelParseJob(this.latestJob.cmpJobId)
        if (res.ok) {
          this.invalidateVerification('任务状态已变化')
          this.latestJob = res.data
        } else {
          this.jobError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.jobError = '取消异常：' + e.message
      } finally {
        this.jobActionInFlight = false
      }
    },
    async refreshJob() {
      // 刷新按钮：只读同一 job（GET），绝不创建新任务。
      // 先轻量状态，再按最新状态决定是否需要一次完整核验。
      if (this.latestJob && this.latestJob.cmpJobId) {
        try {
          await this.pollController.refresh(this.latestJob.cmpJobId)
        } catch (e) {
          this.jobError = '刷新失败：' + e.message
        }
      } else {
        await this.loadDocument()
      }
    },
    async loadStructure() {
      if (!this.resultAvailableNow) return
      this.structureLoading = true
      this.structureLoadError = ''
      this.structureLoadErrorKind = ''
      try {
        const res = await cmpApi.getStructure(this.documentId)
        if (res.ok) {
          this.structure = res.data.structure || null
          this.documentWarnings = (res.data && res.data.warnings) || []
          // 契约 §4：捕获浏览结构时的结果身份，预览/保存由 RequirementPanel 原样带回
          const prevIdentity = this.resultIdentity
          this.resultIdentity = identityFromStructure(res.data)
          // R2-2 [P1]：身份变化时清理旧版本 assetUrls/assetStates——否则同 assetId
          // 的旧 URL 留下，ensureAsset 因"已有 URL"不发新请求，新版本图片无法加载。
          // 同身份重复加载不清空（避免无意义地清掉正确图片）。
          if (!prevIdentity || !sameVerificationIdentity(prevIdentity, this.resultIdentity)) {
            Object.keys(this.assetUrls).forEach((k) => {
              if (typeof URL !== 'undefined' && this.assetUrls[k]) URL.revokeObjectURL(this.assetUrls[k])
            })
            this.assetUrls = {}
            this.assetStates = {}
            // R2-2 [P1]：清掉旧 URL 后**重新拉取当前章节图片**——否则 ensureAsset 因
            // "已有 URL"的缓存判断跳过，旧 blob:PRIOR-RESULT 会一直显示（复核反例）。
            this.ensureSectionImages()
          }
          // R1-3 [P1]：结果身份推进 = 资产上下文换代——撤销排队项并使旧写回失效
          this.assetEpoch += 1
          this.assetQueue.invalidatePending()
          this.ensureSectionImages()
        } else {
          // 诊断标签区分"超时/连接不可达/上游 5xx"，不把网络问题写成解析失败
          this.structureLoadError = '[' + (res.diagnosis || res.kind) + '] ' + res.message
          this.structureLoadErrorKind = res.code
          // 只有明确完整性错误才降级为确证拒绝；网络/超时保持"未知"，可重试
          const v = verificationOutcome(res)
          if (v.state === 'REJECTED') {
            this.verification = {
              key: this.latestJob ? identityKey(resultIdentityOf(this.latestJob)) : null,
              state: 'REJECTED', detail: v.detail, code: v.code, at: Date.now()
            }
          }
        }
      } catch (e) {
        this.structureLoadError = '结构加载异常：' + e.message
      } finally {
        this.structureLoading = false
      }
    },
    onSectionClick(node) {
      this.currentSectionId = node.id
    },
    blockTypeLabel(type) {
      return { text: '正文', table: '表格', image: '图片' }[type] || type
    },
    blockTypeTag(type) {
      return { text: 'info', table: 'primary', image: 'success' }[type] || 'info'
    },
    extractionTagType(status) {
      return { PARTIAL: 'warning', REVIEW_REQUIRED: 'danger' }[status] || 'info'
    },
    tableRows(rows) {
      return Array.isArray(rows) ? rows : []
    },
    tableColCount(rows) {
      if (!Array.isArray(rows)) return 0
      let max = 0
      for (const r of rows) {
        if (Array.isArray(r) && r.length > max) max = r.length
      }
      return max
    },
    assetUrl(assetId) {
      return this.assetUrls[assetId] || ''
    },
    /** R1-5 [P2]：读取队列状态（默认排队中）。 */
    assetStateOf(assetId) {
      return this.assetStates[assetId] || { state: 'QUEUED', detail: '' }
    },
    assetStateText(assetId) {
      const st = this.assetStateOf(assetId)
      const text = { QUEUED: '排队中', LOADING: '加载中', TIMEOUT: '加载超时', NOT_FOUND: '对象不可定位', READ_FAILED: '读取失败', IDENTITY_MISMATCH: '身份不匹配', CANCELLED: '已取消' }[st.state] || st.state
      return st.detail ? text + '：' + st.detail : text
    },
    /** 只读重试入口：清除 URL/状态后重新入队，不自动循环。 */
    retryAsset(assetId) {
      if (this.assetUrls[assetId]) {
        if (typeof URL !== 'undefined') URL.revokeObjectURL(this.assetUrls[assetId])
        this.$set(this.assetUrls, assetId, '')
      }
      this.$delete(this.assetStates, assetId)
      this.ensureAsset(assetId)
    },
    /**
     * RP15 P1：撤销某个章节专用的、尚未发出的资产排队项。
     * 已发出的请求保留槽位直到真实结算；其他消费者（条目面板/穿梭框）的排队项不动。
     */
    revokeSectionAssets(sectionId) {
      if (!sectionId || !this.assetQueue || !this.sectionAssetHandles) return 0
      var handles = this.sectionAssetHandles[sectionId] || []
      var n = this.assetQueue.revokePending(handles)
      delete this.sectionAssetHandles[sectionId]
      return n
    },
    ensureAsset(assetId) {
      if (!assetId || this.assetUrls[assetId]) return
      // R1-3 [P1]：正式结果有可信 identity 时**必须**按完整身份读取、去重和缓存，
      // 不再退化为仅 documentId+assetId（否则同文档换版会命中旧图片）。
      const id = this.resultIdentity || null
      const kind = id ? ASSET_KIND.RESULT_IDENTITY : ASSET_KIND.PLAIN
      const params = { documentId: this.documentId, assetId: assetId }
      const req = this.assetQueue.request(kind, params, id)
      // RP15 P1：按当前章节登记句柄，切章时只撤销本章节的排队项
      if (this.currentSectionId) {
        if (!this.sectionAssetHandles) this.$set(this, 'sectionAssetHandles', {})
        var bucket = this.sectionAssetHandles[this.currentSectionId]
        if (!bucket) { bucket = []; this.$set(this.sectionAssetHandles, this.currentSectionId, bucket) }
        bucket.push(req)
      }
      const epoch = this.assetEpoch
      const capturedIdentity = id ? JSON.parse(JSON.stringify(id)) : null
      this.$set(this.assetStates, assetId, req.state())
      // RP15 P1（.crp13）：**本次订阅**是否已退出（切章撤销了它自己的需求）。
      // 消费者仍可能在物理请求里被复用（切回原章节时同键共享），所以句柄的 cancel 标记
      // 才是"本次订阅是否还有效"的判据——只看页面/身份/代次不足以排除已退出的订阅。
      const consumerExited = function () {
        return !!(req.consumer && req.consumer.cancelled)
      }
      req.promise.then((blob) => {
        // R1-3：写回前核对——销毁/换代后过期响应不得创建 blob、不得写入 assetUrls
        if (this.destroyed) return
        if (this.assetEpoch !== epoch) return
        // 已退出的订阅不得写回、不得创建 blob（否则切回会重复创建 URL、清理漏释放）
        if (consumerExited()) return
        if (this.resultIdentity !== null && capturedIdentity !== null
            && !sameVerificationIdentity(capturedIdentity, this.resultIdentity)) return
        if (blob && typeof URL !== 'undefined') {
          // 同一 assetId 已有 URL 时先释放旧的，避免两个 URL 只清一个
          const prev = this.assetUrls[assetId]
          if (prev && typeof URL !== 'undefined') URL.revokeObjectURL(prev)
          this.$set(this.assetUrls, assetId, URL.createObjectURL(blob))
          this.$set(this.assetStates, assetId, req.state())
        }
      }).catch(() => {
        if (this.destroyed || this.assetEpoch !== epoch) return
        if (consumerExited()) return
        this.$set(this.assetStates, assetId, req.state())
      })
    },
    /**
     * RP15：**只**拉取当前章节的图片（按需加载）。
     *
     * 原实现遍历全文 blocks，在结构加载完成时就把所有章节的图片全部取回，
     * 用户未点开任何章节也会产生资产请求（与"按需图片"要求不符）。
     * 现在只取 currentSection 的图片；切换章节时由 watch(currentSectionId) 触发。
     */
    ensureSectionImages() {
      for (const b of this.currentBlocks) {
        if (b.type === 'image' && b.assetId) this.ensureAsset(b.assetId)
      }
    },
    /** 复核 P2-3：面板来源回查 → 打开不可变原 PDF 对应页码（复用既有实现）。 */
    /** 警告明细"定位原文"：与条目面板的来源回查共用同一源页打开逻辑。 */
    onWarnLocate (locator) {
      this.onPanelLocateSource(locator)
    },
    onPanelLocateSource (locator) {
      if (!locator || !locator.page) return
      this.viewSourcePage(locator.page)
    },
    async viewSourcePage(page) {
      if (!page) return
      const res = await cmpApi.getSource(this.documentId)
      if (!res.ok) {
        this.jobError = '原件加载失败：' + res.message
        return
      }
      if (this.sourceObjectUrl) URL.revokeObjectURL(this.sourceObjectUrl)
      this.sourceObjectUrl = URL.createObjectURL(res.data)
      this.sourcePage = page
      // blob URL + #page=N，浏览器内建 PDF 阅读器按页打开
      this.sourceUrl = appendPageFragment(this.sourceObjectUrl, page)
    },
    closeSourceViewer() {
      this.sourceUrl = ''
      this.sourcePage = 0
    },
    revokeObjectUrls() {
      if (this.sourceObjectUrl && typeof URL !== 'undefined') URL.revokeObjectURL(this.sourceObjectUrl)
      for (const id of Object.keys(this.assetUrls)) {
        const url = this.assetUrls[id]
        if (url && typeof URL !== 'undefined') URL.revokeObjectURL(url)
      }
      this.assetUrls = {}
    }
  }
}
</script>

<style scoped>
.cmp-detail { padding: 16px; }
.cmp-banner { margin-bottom: 12px; }
.cmp-detail-body { display: flex; gap: 12px; align-items: flex-start; }
.cmp-main { flex: 1 1 auto; min-width: 0; }
.cmp-side { flex: 0 0 420px; width: 420px; }
.cmp-card { margin-bottom: 12px; }
.cmp-card-header { display: flex; justify-content: space-between; align-items: center; }
.cmp-job-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cmp-job-meta { color: #909399; font-size: 12px; }
.cmp-muted { color: #909399; font-size: 12px; }
.cmp-inline-alert { margin-top: 8px; }
.cmp-structure { display: flex; gap: 12px; min-height: 240px; }
.cmp-outline, .cmp-blocks {
  min-width: 0;
  max-height: 55vh;
  max-height: clamp(240px, 55vh, 640px);
  overflow: auto;
}
.cmp-outline { flex: 0 0 34%; max-width: 300px; border-right: 1px solid #ebeef5; padding-right: 8px; }
.cmp-blocks { flex: 1 1 0; }
.cmp-section-title { font-weight: 600; margin-bottom: 8px; overflow-wrap: anywhere; }
.cmp-block { border: 1px solid #ebeef5; border-radius: 4px; padding: 8px; margin-bottom: 8px; }
.cmp-block-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
.cmp-text { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.cmp-table { margin-top: 4px; }
.cmp-image img { max-width: 100%; border: 1px solid #ebeef5; }
.cmp-source-dialog ::v-deep .el-dialog.is-fullscreen {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.cmp-source-dialog ::v-deep .el-dialog__body {
  flex: 1;
  display: flex;
  min-height: 0;
  padding: 0;
}
.cmp-source-frame {
  flex: 1;
  min-width: 0;
  border: 0;
}
.cmp-field { margin-bottom: 12px; }
.cmp-field-label { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
.cmp-field-checkbox { margin-top: 4px; }
.cmp-actions { margin-bottom: 12px; }
.cmp-value-view { border-top: 1px dashed #ebeef5; margin-top: 12px; padding-top: 8px; }
.cmp-value-item { border-bottom: 1px dashed #ebeef5; padding: 6px 0; }
.cmp-source-chip { font-size: 12px; color: #606266; background: #f4f4f5; border-radius: 3px; padding: 1px 6px; }
.cmp-saved-item { padding: 4px 0; border-bottom: 1px dashed #ebeef5; }
@media (max-width: 1200px) {
  .cmp-detail-body { display: block; }
  .cmp-side { width: auto; }
}
@media (max-width: 640px) {
  .cmp-structure { flex-direction: column; }
  .cmp-outline {
    flex: none;
    max-width: none;
    max-height: 30vh;
    border-right: 0;
    border-bottom: 1px solid #ebeef5;
    padding: 0 0 8px;
  }
  .cmp-blocks { flex: auto; }
}
</style>
