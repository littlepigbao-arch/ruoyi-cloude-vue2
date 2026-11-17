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
              >开始解析</el-button>
              <el-button
                type="warning"
                size="mini"
                :disabled="!canCancelJob"
                @click="cancelParse"
              >取消</el-button>
              <el-button size="mini" :disabled="jobActionInFlight" @click="refreshJob">刷新状态</el-button>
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
          <el-alert v-if="jobError" :title="jobError" type="error" :closable="false" show-icon class="cmp-inline-alert" />
        </el-card>

        <el-card shadow="never" class="cmp-card">
          <div slot="header" class="cmp-card-header">
            <span>解析结果</span>
            <el-button v-if="resultAvailableNow" size="mini" :disabled="structureLoading" @click="loadStructure">重新加载</el-button>
          </div>

          <template v-if="resultAvailableNow">
            <el-alert v-if="structureLoadError" :title="structureLoadError" type="error" :closable="false" show-icon class="cmp-inline-alert" />
            <div v-loading="structureLoading" class="cmp-structure">
              <div class="cmp-outline">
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
              <div class="cmp-blocks">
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
                      <span v-else class="cmp-muted">图片加载中…</span>
                    </div>
                  </div>
                </template>
                <div v-else class="cmp-muted">点击左侧章节查看正文块</div>
              </div>
            </div>
            <el-alert
              v-for="(w, wi) in documentWarnings"
              :key="'dw' + wi"
              :title="'文档警告：' + (w.code || '') + ' ' + (w.message || '')"
              type="warning"
              :closable="false"
              show-icon
              class="cmp-inline-alert"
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

        <el-card v-if="sourceUrl" shadow="never" class="cmp-card">
          <div slot="header" class="cmp-card-header">
            <span>原件回查（第 {{ sourcePage }} 页）</span>
            <el-button type="text" size="mini" @click="closeSourceViewer">关闭</el-button>
          </div>
          <iframe :src="sourceUrl" class="cmp-source-frame" title="原件回查" />
        </el-card>
      </div>

      <!-- 右侧：属性面板（交付 B） -->
      <div class="cmp-side">
        <el-card shadow="never" class="cmp-card">
          <div slot="header" class="cmp-card-header">
            <span>属性填充</span>
            <el-tag size="mini" type="warning">演示绑定（未接入业务对象）</el-tag>
          </div>
          <div class="cmp-field">
            <div class="cmp-field-label">属性定义</div>
            <el-select v-model="selectedPropertyId" size="small" placeholder="选择演示属性定义" style="width: 100%">
              <el-option
                v-for="def in propertyDefinitions"
                :key="def.propertyId"
                :label="def.label + '（' + def.propertyId + ' / ' + def.businessObjectId + '）'"
                :value="def.propertyId"
              />
            </el-select>
          </div>
          <div class="cmp-field">
            <div class="cmp-field-label">选择章节</div>
            <el-tree
              ref="checkTree"
              :data="sectionTree"
              node-key="id"
              show-checkbox
              default-expand-all
              :props="{ label: 'label', children: 'children' }"
            />
            <el-checkbox v-model="includeDescendants" class="cmp-field-checkbox">含子章节</el-checkbox>
          </div>
          <div class="cmp-actions">
            <el-button size="small" type="primary" :disabled="!canPreview" @click="previewValues">预览填充值</el-button>
            <el-button size="small" type="success" :disabled="!canPreview" @click="saveValues">保存</el-button>
          </div>
          <el-alert v-if="propertyError" :title="propertyError" type="error" :closable="false" show-icon class="cmp-inline-alert" />
          <el-alert
            v-if="saveResult"
            type="success"
            :closable="false"
            show-icon
            class="cmp-inline-alert"
            :title="'已保存 versionNo=' + saveResult.versionNo + '，valueSha256=' + (saveResult.valueSha256 || '-')"
          />

          <div v-if="previewValue" class="cmp-value-view">
            <div class="cmp-field-label">预览（只读，itemCount={{ previewValue.itemCount }}）</div>
            <div v-for="(item, ii) in previewValue.items" :key="'pv' + ii" class="cmp-value-item">
              <div class="cmp-block-meta">
                <el-tag size="mini" :type="blockTypeTag(item.type)">{{ blockTypeLabel(item.type) }}</el-tag>
                <span class="cmp-source-chip">section: {{ item.sectionId }}</span>
                <span class="cmp-source-chip">block: {{ item.blockId }}</span>
                <span class="cmp-source-chip">page: {{ item.page }}</span>
              </div>
              <p v-if="item.type === 'text'" class="cmp-text">{{ item.text }}</p>
              <el-table
                v-else-if="item.type === 'table'"
                :data="tableRows(item.rows)"
                size="mini"
                border
                class="cmp-table"
              >
                <el-table-column v-for="ci in tableColCount(item.rows)" :key="ci" :label="'列' + ci">
                  <template slot-scope="scope">{{ scope.row[ci - 1] }}</template>
                </el-table-column>
              </el-table>
              <div v-else-if="item.type === 'image'" class="cmp-image">
                <img v-if="assetUrl(item.assetId)" :src="assetUrl(item.assetId)" alt="属性图片" />
                <span v-else class="cmp-muted">图片加载中…</span>
              </div>
            </div>
          </div>

          <div class="cmp-field">
            <div class="cmp-field-label">已保存版本</div>
            <el-button size="mini" :disabled="!selectedDefinition" @click="loadSavedValues">刷新列表</el-button>
            <div v-for="sv in savedValues" :key="sv.id" class="cmp-saved-item">
              <div class="cmp-block-meta">
                <span class="cmp-job-meta">versionNo: {{ sv.versionNo }}</span>
                <span class="cmp-job-meta">{{ formatTime(sv.createdAt) }}</span>
                <span class="cmp-job-meta">sha256: {{ truncateSha(sv.valueSha256) }}</span>
                <el-button type="text" size="mini" @click="showSavedValue(sv)">查看</el-button>
              </div>
            </div>
          </div>

          <div v-if="savedValueView" class="cmp-value-view">
            <div class="cmp-field-label">版本 {{ savedValueView.versionNo }} 存储值（只读，重开一致性核验）</div>
            <div v-for="(item, ii) in savedValueView.items" :key="'sv' + ii" class="cmp-value-item">
              <div class="cmp-block-meta">
                <el-tag size="mini" :type="blockTypeTag(item.type)">{{ blockTypeLabel(item.type) }}</el-tag>
                <span class="cmp-source-chip">section: {{ item.sectionId }}</span>
                <span class="cmp-source-chip">block: {{ item.blockId }}</span>
                <span class="cmp-source-chip">page: {{ item.page }}</span>
                <el-button type="text" size="mini" @click="viewSourcePage(item.page)">查看原文第 {{ item.page }} 页</el-button>
              </div>
              <p v-if="item.type === 'text'" class="cmp-text">{{ item.text }}</p>
              <el-table
                v-else-if="item.type === 'table'"
                :data="tableRows(item.rows)"
                size="mini"
                border
                class="cmp-table"
              >
                <el-table-column v-for="ci in tableColCount(item.rows)" :key="ci" :label="'列' + ci">
                  <template slot-scope="scope">{{ scope.row[ci - 1] }}</template>
                </el-table-column>
              </el-table>
              <div v-else-if="item.type === 'image'" class="cmp-image">
                <img v-if="assetUrl(item.assetId)" :src="assetUrl(item.assetId)" alt="属性图片" />
              </div>
            </div>
          </div>
        </el-card>
      </div>
    </div>
  </div>
</template>

<script>
import cmpApi from '@/api/cmp/request'
import { jobDisplay, shouldPoll, canStartParse, canCancel, resultGate, truncateSha, formatBytes } from '@/api/cmp/state'
import { createPollingController } from '@/api/cmp/polling'
import { buildPropertyPayload, createIdempotencyKeySession } from '@/api/cmp/payload'
import { appendPageFragment } from '@/api/cmp/range'
import { DEMO_BINDING, propertyDefinitions } from './propertyDefinitions'

export default {
  name: 'CmpDocumentDetail',
  data() {
    return {
      documentId: this.$route.params.documentId,
      document: null,
      documentError: '',
      pageLoading: false,
      latestJob: null,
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
      // 原件回查
      sourceUrl: '',
      sourcePage: 0,
      sourceObjectUrl: '',
      assetUrls: {},
      // 属性面板
      DEMO_BINDING: DEMO_BINDING,
      propertyDefinitions: propertyDefinitions,
      selectedPropertyId: '',
      includeDescendants: false,
      propertyError: '',
      propertyInFlight: false,
      previewValue: null,
      saveResult: null,
      savedValues: [],
      savedValueView: null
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
    canCancelJob() {
      return canCancel(this.latestJob, this.jobActionInFlight)
    },
    resultAvailableNow() {
      return !!(this.latestJob && this.latestJob.resultAvailable === true)
    },
    resultGateReason() {
      // resultAvailable !== true 时，依据 API 错误码渲染诚实文案
      if (this.resultAvailableNow) return null
      if (this.structureLoadErrorKind) {
        return resultGate(this.latestJob, { ok: false, code: this.structureLoadErrorKind }).reason
      }
      if (this.latestJob && this.latestJob.syncState === 'UNKNOWN') {
        return { code: 'RESULT_NOT_READY', message: '同步状态待核对（不代表任务失败），请刷新状态后重试' }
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
    currentBlocks() {
      const s = this.currentSection
      if (!s) return []
      const byId = new Map(this.blocks.map(b => [b.blockId, b]))
      const list = []
      for (const bid of (s.directBlockIds || [])) {
        const b = byId.get(bid)
        if (b) list.push(b)
      }
      list.sort((a, b) => (a.order || 0) - (b.order || 0))
      return list
    },
    selectedDefinition() {
      return this.propertyDefinitions.find(d => d.propertyId === this.selectedPropertyId) || null
    },
    checkedSectionIds() {
      if (!this.$refs.checkTree) return []
      return this.$refs.checkTree.getCheckedKeys()
    },
    canPreview() {
      return !!this.selectedDefinition && this.checkedSectionIds.length > 0 && !this.propertyInFlight
    }
  },
  watch: {
    resultAvailableNow(available) {
      if (available && !this.structure) this.loadStructure()
    }
  },
  created() {
    this.idemSession = createIdempotencyKeySession()
    this.pollController = createPollingController({
      fetchJob: (id) => this.fetchJobById(id),
      isHidden: () => typeof document !== 'undefined' && !!document.hidden,
      onUpdate: (job) => { this.latestJob = job },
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
  beforeDestroy() {
    if (this._onVisibility && typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', this._onVisibility)
    }
    if (this.pollController) this.pollController.destroy()
    this.revokeObjectUrls()
  },
  methods: {
    truncateSha,
    formatBytes,
    formatTime(value) {
      if (!value) return '-'
      const d = new Date(value)
      if (isNaN(d.getTime())) return String(value)
      return d.toLocaleString()
    },
    async loadDocument() {
      this.pageLoading = true
      this.documentError = ''
      try {
        const res = await cmpApi.getDocument(this.documentId)
        if (res.ok) {
          this.document = res.data.document || null
          this.latestJob = res.data.latestJob || null
          // R2-1：已有任务时复用服务端保存的幂等键，后续"开始解析/核对"沿用同一键，
          // 使服务端能走同键同体恢复（补回 pythonJobId），而不是新建第二条记录。
          if (this.latestJob && this.latestJob.idempotencyKey) {
            this.idemSession.adopt(this.latestJob.idempotencyKey)
          }
          if (this.latestJob && shouldPoll(this.latestJob)) {
            this.pollController.start(this.latestJob.cmpJobId)
          }
        } else {
          this.documentError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.documentError = '文档加载异常：' + e.message
      } finally {
        this.pageLoading = false
      }
    },
    async fetchJobById(cmpJobId) {
      const res = await cmpApi.getParseJob(cmpJobId)
      if (!res.ok) throw new Error(res.message)
      return res.data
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
        // 身份未确认时同一调用即"用原键核对"（键已在 loadDocument 中 adopt），
        // 不会产生新记录；成功后 latestJob 会带上 pythonJobId 并转 SYNCED。
        const res = await cmpApi.createParseJob(this.documentId, this.idemSession.getKey())
        if (res.ok) {
          this.latestJob = res.data
          this.pollState = ''
          this.jobNotice = recovering
            ? (res.data.pythonJobId ? '已核对并恢复原任务身份' : '核对未完成，任务仍待核对')
            : ''
          if (shouldPoll(res.data)) this.pollController.start(res.data.cmpJobId)
        } else {
          this.jobError = '[' + res.kind + '] ' + res.message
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
      // 刷新按钮：只读同一 job（GET），绝不创建新任务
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
          this.ensureSectionImages()
        } else {
          this.structureLoadError = '[' + res.kind + '] ' + res.message
          this.structureLoadErrorKind = res.code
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
    ensureAsset(assetId) {
      if (!assetId || this.assetUrls[assetId]) return
      this.$set(this.assetUrls, assetId, '')
      cmpApi.getAsset(this.documentId, assetId).then((res) => {
        if (res.ok && res.data) {
          const url = URL.createObjectURL(res.data)
          this.$set(this.assetUrls, assetId, url)
        }
      })
    },
    ensureSectionImages() {
      for (const b of this.blocks) {
        if (b.type === 'image' && b.assetId) this.ensureAsset(b.assetId)
      }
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
    buildPayload() {
      return buildPropertyPayload({
        propertyId: this.selectedDefinition.propertyId,
        businessObjectId: this.selectedDefinition.businessObjectId,
        sectionIds: this.checkedSectionIds,
        includeDescendants: this.includeDescendants
      })
    },
    async previewValues() {
      if (!this.canPreview) return
      this.propertyInFlight = true
      this.propertyError = ''
      try {
        const res = await cmpApi.previewPropertyValues(this.documentId, this.buildPayload())
        if (res.ok) {
          this.previewValue = res.data.value || { items: [] }
          this.previewValue.itemCount = res.data.itemCount
          this.ensureValueImages(this.previewValue.items)
        } else {
          this.propertyError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.propertyError = '预览异常：' + e.message
      } finally {
        this.propertyInFlight = false
      }
    },
    async saveValues() {
      if (!this.canPreview) return
      this.propertyInFlight = true
      this.propertyError = ''
      try {
        const res = await cmpApi.savePropertyValues(this.documentId, this.buildPayload())
        if (res.ok) {
          this.saveResult = res.data
          await this.loadSavedValues()
        } else {
          this.propertyError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.propertyError = '保存异常：' + e.message
      } finally {
        this.propertyInFlight = false
      }
    },
    async loadSavedValues() {
      if (!this.selectedDefinition) return
      const res = await cmpApi.listPropertyValues(this.documentId, {
        businessObjectId: this.selectedDefinition.businessObjectId,
        propertyId: this.selectedDefinition.propertyId
      })
      if (res.ok) {
        this.savedValues = Array.isArray(res.data) ? res.data : []
      } else {
        this.propertyError = '[' + res.kind + '] ' + res.message
      }
    },
    showSavedValue(saved) {
      const value = saved.value || { items: [] }
      this.savedValueView = {
        versionNo: saved.versionNo,
        items: Array.isArray(value.items) ? value.items : []
      }
      this.ensureValueImages(this.savedValueView.items)
    },
    ensureValueImages(items) {
      for (const item of (items || [])) {
        if (item.type === 'image' && item.assetId) this.ensureAsset(item.assetId)
      }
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
.cmp-outline { flex: 0 0 300px; border-right: 1px solid #ebeef5; padding-right: 8px; }
.cmp-blocks { flex: 1 1 auto; min-width: 0; }
.cmp-section-title { font-weight: 600; margin-bottom: 8px; }
.cmp-block { border: 1px solid #ebeef5; border-radius: 4px; padding: 8px; margin-bottom: 8px; }
.cmp-block-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
.cmp-text { margin: 4px 0; white-space: pre-wrap; }
.cmp-table { margin-top: 4px; }
.cmp-image img { max-width: 100%; border: 1px solid #ebeef5; }
.cmp-source-frame { width: 100%; height: 480px; border: none; }
.cmp-field { margin-bottom: 12px; }
.cmp-field-label { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
.cmp-field-checkbox { margin-top: 4px; }
.cmp-actions { margin-bottom: 12px; }
.cmp-value-view { border-top: 1px dashed #ebeef5; margin-top: 12px; padding-top: 8px; }
.cmp-value-item { border-bottom: 1px dashed #ebeef5; padding: 6px 0; }
.cmp-source-chip { font-size: 12px; color: #606266; background: #f4f4f5; border-radius: 3px; padding: 1px 6px; }
.cmp-saved-item { padding: 4px 0; border-bottom: 1px dashed #ebeef5; }
</style>
