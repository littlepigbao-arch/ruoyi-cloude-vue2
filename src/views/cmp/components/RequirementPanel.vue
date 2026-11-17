<template>
  <div class="cmp-req-panel">
    <!-- 正式目录：9 分类 54 条目 + 填充进度 -->
    <el-card shadow="never" class="cmp-card">
      <div slot="header" class="cmp-card-header">
        <span>要求条目（正式目录）</span>
        <el-tag v-if="catalog" size="mini" type="info">{{ catalog.catalogVersion }}</el-tag>
      </div>
      <div v-loading="catalogLoading">
        <el-alert
          v-if="catalogError"
          :title="catalogError"
          type="error"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <template v-else-if="catalog">
          <div class="cmp-req-summary cmp-muted">
            {{ catalog.groupCount }} 类 {{ catalog.itemCount }} 项｜原表星号 {{ catalog.sourceMarkedCount }} 处｜来源 {{ catalog.source.file }}（{{ catalog.source.format }}）
          </div>
          <el-alert
            v-if="catalogInvalidReason"
            :title="'正式目录校验未通过：' + catalogInvalidReason + '（已阻止正式写入）'"
            type="error"
            :closable="false"
            show-icon
            class="cmp-inline-alert"
          />
          <!-- 填充进度（不是合格率）：只有 state==='SAVED' 计入分子 -->
          <div class="cmp-progress-line">
            <span class="cmp-progress-label">{{ progressInfo.label }}</span>
            <span class="cmp-muted">（填充进度，不是合格率）</span>
            <span v-if="progressInfo.stale > 0" class="cmp-muted">｜来源版本待核对 {{ progressInfo.stale }}</span>
          </div>
          <el-alert
            v-if="overviewError"
            :title="overviewError"
            type="error"
            :closable="false"
            show-icon
            class="cmp-inline-alert"
          />
          <div v-else v-loading="overviewLoading" class="cmp-req-groups">
            <div v-for="g in groupsView" :key="g.groupId" class="cmp-req-group">
              <div class="cmp-req-group-title">{{ g.sourceCode }} {{ g.labelZh }}</div>
              <!-- A.7（CMP-G08）原表未列具体条目：不进 54 项分母，不伪造条目 -->
              <div v-if="g.empty" class="cmp-req-empty">原表未列具体条目</div>
              <div
                v-for="it in g.items"
                :key="it.propertyId"
                class="cmp-req-item"
                :class="{ 'is-active': it.propertyId === selectedPropertyId }"
                @click="selectItem(it)"
              >
                <div class="cmp-req-item-head">
                  <el-tag size="mini" :type="it.stateMeta.type">{{ it.stateMeta.label }}</el-tag>
                  <span v-if="it.sourceMarked" class="cmp-req-star" title="原表星号标记">★</span>
                  <span class="cmp-req-label">{{ it.labelZh }}</span>
                  <el-button
                    type="text"
                    size="mini"
                    class="cmp-req-en-btn"
                    @click.stop="toggleEn(it.propertyId)"
                  >{{ expandedEn[it.propertyId] ? '收起英文' : 'EN' }}</el-button>
                </div>
                <div v-if="expandedEn[it.propertyId]" class="cmp-req-label-en">{{ it.labelEn }}</div>
                <div v-if="hasHistoryOnly(it)" class="cmp-req-history-note cmp-muted">
                  存在历史版本（未计入已保存）
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </el-card>

    <!-- 选中条目的填充编辑器 -->
    <el-card v-if="selectedItem" shadow="never" class="cmp-card">
      <div slot="header" class="cmp-card-header">
        <span>填充：{{ selectedItem.labelZh }}</span>
        <el-tag size="mini" :type="selectedItem.stateMeta.type">{{ selectedItem.stateMeta.label }}</el-tag>
      </div>
      <el-alert
        v-if="!structureIdentity"
        title="等待解析结构加载后才能预览/保存（需要浏览结构时的结果身份）"
        type="info"
        :closable="false"
        show-icon
        class="cmp-inline-alert"
      />
      <el-alert
        v-else-if="staleWarning"
        title="当前结果版本与浏览结构时不一致，保存可能触发版本冲突；最终以服务端校验为准"
        type="warning"
        :closable="false"
        show-icon
        class="cmp-inline-alert"
      />
      <el-alert v-if="versionConflict" type="error" :closable="false" show-icon class="cmp-inline-alert">
        <template slot="title">
          <span>{{ conflictMessage }}</span>
          <el-button size="mini" type="primary" style="margin-left: 8px" @click="confirmReload">重新加载</el-button>
        </template>
      </el-alert>
      <div class="cmp-field">
        <div class="cmp-field-label">选择章节（可多选；父子章节独立勾选，不级联）</div>
        <el-tree
          ref="checkTree"
          :data="sectionTree"
          node-key="id"
          show-checkbox
          check-strictly
          default-expand-all
          :props="{ label: 'label', children: 'children' }"
        />
        <el-checkbox v-model="includeDescendants" class="cmp-field-checkbox">含子章节</el-checkbox>
      </div>
      <div class="cmp-actions">
        <el-button size="small" type="primary" :disabled="!canPreview" @click="previewValues">预览填充值</el-button>
        <el-button size="small" type="success" :disabled="!canPreview" @click="saveValues">保存</el-button>
      </div>
      <el-alert v-if="panelError" :title="panelError" type="error" :closable="false" show-icon class="cmp-inline-alert" />
      <el-alert v-if="saveNotice" :title="saveNotice" type="success" :closable="false" show-icon class="cmp-inline-alert" />

      <div v-if="previewView" class="cmp-value-view">
        <div class="cmp-field-label">预览（只读，itemCount={{ previewView.itemCount }}）</div>
        <value-items-view :items="previewView.items" :image-urls="previewAssetUrls"
                         @locate-source="onLocateSource" />
      </div>
    </el-card>

    <!-- 选中条目的历史版本 -->
    <el-card v-if="selectedItem" shadow="never" class="cmp-card">
      <div slot="header" class="cmp-card-header">
        <span>历史版本：{{ selectedItem.labelZh }}</span>
        <el-button size="mini" :disabled="historyLoading" @click="loadHistory">刷新</el-button>
      </div>
      <div v-loading="historyLoading">
        <el-alert
          v-if="historyError"
          :title="historyError"
          type="error"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <div v-else-if="!history.length" class="cmp-muted">该条目暂无历史版本</div>
        <div v-for="h in history" :key="h.valueId" class="cmp-saved-item">
          <div class="cmp-block-meta">
            <span class="cmp-job-meta">versionNo: {{ h.versionNo }}</span>
            <span class="cmp-job-meta">{{ formatTime(h.createdAt) }}</span>
            <span v-if="h.schemaVersion" class="cmp-job-meta">{{ h.schemaVersion }}</span>
            <el-tag v-if="h.legacy" size="mini" type="warning">v1 兼容</el-tag>
            <el-button type="text" size="mini" :disabled="historyViewLoading" @click="showHistoryVersion(h)">查看</el-button>
          </div>
        </div>
      </div>
      <div v-if="historyView" class="cmp-value-view">
        <div class="cmp-field-label">版本 {{ historyView.versionNo }} 存储值（只读，按保存版本定位）</div>
        <el-alert
          v-if="historyView.legacy"
          title="历史 v1 版本：按持久化行内容只读展示，不回查最新结果"
          type="warning"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <el-alert
          v-if="historyView.sourceAvailable === false"
          title="该版本来源不可回查（源清单不可用）"
          type="warning"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <!-- 复核 .cir2 P2-2：来源对象读取/核验失败明确提示，不遮掩 -->
        <el-alert
          v-if="historySourceError"
          :title="historySourceError"
          type="error"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <value-items-view :items="historyView.items" :image-urls="historyAssetUrls" 
                         @locate-source="onLocateSource" />
      </div>
    </el-card>
  </div>
</template>

<script>
import cmpApi from '@/api/cmp/request'
import {
  progress,
  willConflictOnSave,
  groupItems,
  hasHistoryOnly,
  validateCatalog
} from '@/api/cmp/requirements'
import { buildRequirementPayload } from '@/api/cmp/payload'
import { createFlightGuard } from './flightGuard'
import ValueItemsView from './ValueItemsView'

// 正式 54 条目面板（TASK-CMP-ITEMS-01，契约 CONTRACT.md §6/§7）。
// 目录单一来源：GET /v1/requirement-catalog；状态概览：GET /v1/documents/{id}/requirement-values。
// 预览/保存只带 {propertyId, sectionIds, includeDescendants, resultIdentity}（payload.js 强制）。
export default {
  name: 'CmpRequirementPanel',
  // reload-structure：保存遇版本冲突后要求父页重载
  // locate-source：保存值/预览的来源回查，由父页打开不可变原 PDF 对应页码
  emits: ['reload-structure', 'locate-source'],
  components: { ValueItemsView },
  props: {
    documentId: { type: String, required: true },
    sectionTree: { type: Array, default: function () { return [] } },
    // 浏览结构时捕获的结果身份（detail.vue 用 identityFromStructure 从 structure 响应提取）
    structureIdentity: { type: Object, default: null }
  },
  data () {
    return {
      // 会话级在途守卫：目录/概览
      sessionFlight: createFlightGuard(),
      // 条目级在途守卫：历史/版本回查/预览/保存/资产；切换条目时 cancelAll
      itemFlight: createFlightGuard(),
      catalog: null,
      catalogLoading: false,
      catalogError: '',
      overview: null,
      overviewLoading: false,
      overviewError: '',
      selectedPropertyId: '',
      expandedEn: {},
      includeDescendants: false,
      previewView: null,
      previewInFlight: false,
      previewAssetUrls: {},
      previewIdentity: null,
      saveNotice: '',
      saveInFlight: false,
      panelError: '',
      versionConflict: false,
      conflictMessage: '',
      history: [],
      historyLoading: false,
      historyError: '',
      historyView: null,
      historyViewLoading: false,
      // 复核 .cir2 P1-1：历史视图独立代次——同一条目内切换版本时 itemFlight 不换代
      // （begin 不取消旧 token），必须用 historyEpoch 使旧版本在途 JSON/图片响应失效
      historyEpoch: 0,
      // 复核 .cir2 P2-2：来源对象读取失败时明确记录，不用加载中状态永久遮掩
      historySourceError: '',
      historyAssetUrls: {}
    }
  },
  computed: {
    catalogValidation () {
      return this.catalog ? validateCatalog(this.catalog) : null
    },
    catalogInvalidReason () {
      const v = this.catalogValidation
      return v && !v.ok ? v.reason : ''
    },
    progressInfo () {
      return progress(this.overview)
    },
    groupsView () {
      return groupItems(this.overview)
    },
    selectedItem () {
      if (!this.selectedPropertyId || !this.overview) return null
      const groups = this.overview.groups || []
      for (let i = 0; i < groups.length; i++) {
        const items = groups[i].items || []
        for (let j = 0; j < items.length; j++) {
          if (items[j].propertyId === this.selectedPropertyId) return items[j]
        }
      }
      return null
    },
    checkedSectionIds () {
      if (!this.$refs.checkTree) return []
      return this.$refs.checkTree.getCheckedKeys()
    },
    canPreview () {
      return !!this.selectedItem &&
        this.checkedSectionIds.length > 0 &&
        !this.catalogInvalidReason &&
        !this.versionConflict &&
        !!this.structureIdentity &&
        !this.previewInFlight &&
        !this.saveInFlight
    },
    // 本地预判（最终以服务端 409 为准）：浏览身份 vs 概览携带的当前身份
    staleWarning () {
      return willConflictOnSave(this.structureIdentity, this.overview && this.overview.resultIdentity)
    }
  },
  watch: {
    documentId: {
      immediate: true,
      handler () { this.bootstrap() }
    },
    structureIdentity () {
      // 结构（重）加载后：清除版本冲突锁，刷新概览
      this.versionConflict = false
      this.conflictMessage = ''
      this.loadOverview()
    }
  },
  beforeDestroy () {
    this.itemFlight.cancelAll()
    this.sessionFlight.cancelAll()
    this.revokePanelObjectUrls()
  },
  methods: {
    hasHistoryOnly,
    formatTime (value) {
      if (!value) return '-'
      const d = new Date(value)
      if (isNaN(d.getTime())) return String(value)
      return d.toLocaleString()
    },
    bootstrap () {
      this.sessionFlight.cancelAll()
      this.itemFlight.cancelAll()
      this.historyEpoch += 1
      this.revokePanelObjectUrls()
      this.catalog = null
      this.overview = null
      this.catalogError = ''
      this.overviewError = ''
      this.selectedPropertyId = ''
      this.previewView = null
      this.historyView = null
      this.loadCatalog()
      this.loadOverview()
    },
    async loadCatalog () {
      const token = this.sessionFlight.begin()
      this.catalogLoading = true
      try {
        const res = await cmpApi.getRequirementCatalog()
        if (!this.sessionFlight.isCurrent(token)) return
        if (res.ok) {
          this.catalog = res.data || null
          this.catalogError = ''
        } else {
          this.catalogError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        if (this.sessionFlight.isCurrent(token)) this.catalogError = '目录加载异常：' + e.message
      } finally {
        this.sessionFlight.end(token)
        if (this.sessionFlight.isCurrent(token)) this.catalogLoading = false
      }
    },
    async loadOverview () {
      if (!this.documentId) return
      const token = this.sessionFlight.begin()
      this.overviewLoading = true
      try {
        const res = await cmpApi.getRequirementValues(this.documentId)
        if (!this.sessionFlight.isCurrent(token)) return
        if (res.ok) {
          this.overview = res.data || null
          this.overviewError = ''
        } else {
          this.overviewError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        if (this.sessionFlight.isCurrent(token)) this.overviewError = '概览加载异常：' + e.message
      } finally {
        this.sessionFlight.end(token)
        if (this.sessionFlight.isCurrent(token)) this.overviewLoading = false
      }
    },
    toggleEn (propertyId) {
      this.$set(this.expandedEn, propertyId, !this.expandedEn[propertyId])
    },
    /**
     * 复位当前条目的瞬时加载/错误状态（复核 P1-4）。
     * 切换条目、重新加载、销毁时都必须调用，保证新条目从可用状态开始。
     */
    /** 复核 P2-3：把来源定位转发给父页（详情页负责打开不可变原 PDF 对应页码）。 */
    onLocateSource (locator) {
      if (!locator || !locator.page) return
      this.$emit('locate-source', locator)
    },
    resetTransientState () {
      // 只复位**加载/错误**状态；版本冲突锁（versionConflict）另由重载流程解除
      this.previewInFlight = false
      this.saveInFlight = false
      this.historyLoading = false
      this.historyViewLoading = false
      this.previewView = null
      this.historyView = null
      this.historyError = ''
      this.historySourceError = ''
      this.panelError = ''
    },
    selectItem (item) {
      if (!item || item.propertyId === this.selectedPropertyId) return
      // 契约 §7：切换条目时取消在途响应并释放旧 object URL（无跨条目泄漏）
      this.itemFlight.cancelAll()
      // 复核 .cir2 P1-1：换代使旧条目在途历史 JSON/图片响应全部失效
      this.historyEpoch += 1
      // 复核 P1-4：取消后必须显式复位"请求中"标志。旧请求的 finally 只在 token
      // 仍有效时才复位，切换后 token 已失效 → 标志永久停留，新条目无法继续操作。
      this.resetTransientState()
      this.revokePanelObjectUrls()
      this.selectedPropertyId = item.propertyId
      this.includeDescendants = false
      this.previewView = null
      this.saveNotice = ''
      this.panelError = ''
      this.historyView = null
      this.historyError = ''
      this.$nextTick(() => {
        if (this.$refs.checkTree) this.$refs.checkTree.setCheckedKeys([])
      })
      this.loadHistory()
    },
    buildFormalPayload () {
      return buildRequirementPayload({
        propertyId: this.selectedItem.propertyId,
        sectionIds: this.checkedSectionIds,
        includeDescendants: this.includeDescendants,
        resultIdentity: this.structureIdentity
      })
    },
    handleWriteError (res) {
      if (res && res.code === 'RESULT_VERSION_CONFLICT') {
        // 契约 §4/§7：不静默换新内容，要求用户确认重新加载
        this.versionConflict = true
        this.conflictMessage = (res && res.message) ? res.message : '结果版本已变化，请重新加载'
      } else {
        this.panelError = '[' + res.kind + '] ' + res.message
      }
    },
    async previewValues () {
      if (!this.canPreview) return
      const token = this.itemFlight.begin()
      this.previewInFlight = true
      this.panelError = ''
      try {
        const res = await cmpApi.previewPropertyValues(this.documentId, this.buildFormalPayload())
        if (!this.itemFlight.isCurrent(token)) return
        if (res.ok) {
          const value = (res.data && res.data.value) || { items: [] }
          const items = Array.isArray(value.items) ? value.items : []
          this.previewView = {
            items: items,
            itemCount: (res.data && typeof res.data.itemCount === 'number') ? res.data.itemCount : items.length,
            // 复核 P1-2(3)：预览图片必须与预览正文同版本，记录本次装配身份
            resultIdentity: (res.data && res.data.resultIdentity) || null
          }
          this.previewIdentity = this.previewView.resultIdentity
          this.loadPreviewImages(items)
        } else {
          this.handleWriteError(res)
        }
      } catch (e) {
        if (this.itemFlight.isCurrent(token)) this.panelError = '预览异常：' + e.message
      } finally {
        this.itemFlight.end(token)
        if (this.itemFlight.isCurrent(token)) this.previewInFlight = false
      }
    },
    async saveValues () {
      if (!this.canPreview) return
      const token = this.itemFlight.begin()
      this.saveInFlight = true
      this.panelError = ''
      this.saveNotice = ''
      try {
        const res = await cmpApi.savePropertyValues(this.documentId, this.buildFormalPayload())
        if (!this.itemFlight.isCurrent(token)) return
        if (res.ok) {
          const versionNo = res.data && res.data.versionNo
          const sha = res.data && res.data.valueSha256
          this.saveNotice = '已保存 versionNo=' + (versionNo != null ? versionNo : '-') +
            (sha ? '，valueSha256=' + sha : '')
          // 契约 §7：保存后刷新概览与该条目历史
          await this.loadOverview()
          await this.loadHistory()
        } else {
          this.handleWriteError(res)
        }
      } catch (e) {
        if (this.itemFlight.isCurrent(token)) this.panelError = '保存异常：' + e.message
      } finally {
        this.itemFlight.end(token)
        if (this.itemFlight.isCurrent(token)) this.saveInFlight = false
      }
    },
    confirmReload () {
      // 用户确认重新加载：交回父页重载结构（structureIdentity 变更会触发 watcher 解锁）
      this.$emit('reload-structure')
    },
    async loadHistory () {
      if (!this.selectedItem) return
      const token = this.itemFlight.begin()
      this.historyLoading = true
      this.historyError = ''
      try {
        const res = await cmpApi.listPropertyValues(this.documentId, {
          businessObjectId: this.documentId,
          propertyId: this.selectedItem.propertyId
        })
        if (!this.itemFlight.isCurrent(token)) return
        if (res.ok) {
          const list = Array.isArray(res.data) ? res.data : []
          this.history = list.map(function (h) {
            return Object.assign({}, h, { valueId: h.valueId || h.id })
          })
        } else {
          this.historyError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        if (this.itemFlight.isCurrent(token)) this.historyError = '历史加载异常：' + e.message
      } finally {
        this.itemFlight.end(token)
        if (this.itemFlight.isCurrent(token)) this.historyLoading = false
      }
    },
    async showHistoryVersion (h) {
      const valueId = h.valueId || h.id
      if (!valueId) {
        this.historyError = '历史记录缺少 valueId，无法精确回查'
        return
      }
      // 复核 .cir2 P1-1：进入新历史版本即换代，旧版本在途 JSON/图片响应全部作废。
      // itemFlight.begin() 不换代（同条目内旧 token 仍 isCurrent），不能依赖它区分版本。
      this.historyEpoch += 1
      const epoch = this.historyEpoch
      const token = this.itemFlight.begin()
      this.historyViewLoading = true
      this.historySourceError = ''
      try {
        // 精确版本回查（契约 §6）：按 valueId 读取该保存行，绝不降级取最新
        const res = await cmpApi.getPropertyValue(this.documentId, valueId)
        // 响应落地前核对代次：已有更新的版本在途/落地时，本响应过期丢弃
        if (!this.itemFlight.isCurrent(token)) return
        if (epoch !== this.historyEpoch) return
        if (res.ok) {
          const view = res.data || {}
          const value = view.value || { items: [] }
          const items = Array.isArray(value.items) ? value.items : []
          // 新视图替换前释放旧历史图片 URL
          this.revokeHistoryObjectUrls()
          this.historyView = {
            valueId: view.valueId || valueId,
            versionNo: view.versionNo != null ? view.versionNo : h.versionNo,
            schemaVersion: view.schemaVersion || h.schemaVersion || '',
            legacy: view.legacy === true,
            sourceAvailable: view.sourceAvailable !== false,
            items: items
          }
          this.loadHistoryImages(this.historyView)
        } else {
          this.historyError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        if (epoch === this.historyEpoch && this.itemFlight.isCurrent(token)) {
          this.historyError = '版本回查异常：' + e.message
        }
      } finally {
        this.itemFlight.end(token)
        // 只有仍是当前代次才允许复位"请求中"标志，避免旧响应复位新版本的标志
        if (epoch === this.historyEpoch && this.itemFlight.isCurrent(token)) {
          this.historyViewLoading = false
        }
      }
    },
    loadPreviewImages (items) {
      // 复核 P1-2(3)：图片必须按**预览装配时的结果身份**读取，不能取最新资产——
      // 否则预览正文来自旧版本而图片来自新版本，画面与内容不一致。
      this.revokePreviewObjectUrls()
      const identity = this.previewIdentity
      if (!identity || !identity.jobId || !identity.manifestSha256) {
        // 无身份则明确不加载图片，不退回最新资产
        this.panelError = '预览缺少结果身份，已跳过图片加载；请刷新后重试'
        return
      }
      for (const item of (items || [])) {
        if (item.type === 'image' && item.assetId) this.ensurePreviewImage(item.assetId, identity)
      }
    },
    ensurePreviewImage (assetId, identity) {
      if (!assetId || this.previewAssetUrls[assetId]) return
      const token = this.itemFlight.begin()
      cmpApi.getResultAsset(this.documentId, assetId, identity).then((res) => {
        if (!this.itemFlight.isCurrent(token)) return
        if (res.ok && res.data && typeof URL !== 'undefined') {
          this.$set(this.previewAssetUrls, assetId, URL.createObjectURL(res.data))
        }
      }).finally(() => {
        this.itemFlight.end(token)
      })
    },
    loadHistoryImages (view) {
      // 历史图片按保存版本定位（契约 §6/§7）：getPropertyValueAsset(valueId, assetId)，
      // 绝不用最新 getAsset 顶替
      if (!view.sourceAvailable) return
      this.historySourceError = ''
      const epoch = this.historyEpoch
      for (const item of (view.items || [])) {
        if (item.type === 'image' && item.assetId) {
          this.ensureHistoryImage(view.valueId, item.assetId, epoch)
        }
      }
    },
    ensureHistoryImage (valueId, assetId, epoch) {
      if (!valueId || !assetId || this.historyAssetUrls[assetId]) return
      const token = this.itemFlight.begin()
      cmpApi.getPropertyValueAsset(this.documentId, valueId, assetId).then((res) => {
        // 复核 .cir2 P1-1：落地前核对代次与当前视图身份——旧版本晚到的响应
        // 不得写入新版本视图，也不得创建 object URL（防串图，同时防泄漏）
        if (epoch !== this.historyEpoch) return
        if (!this.historyView || this.historyView.valueId !== valueId) return
        if (!this.itemFlight.isCurrent(token)) return
        if (res.ok && res.data && typeof URL !== 'undefined') {
          this.$set(this.historyAssetUrls, assetId, URL.createObjectURL(res.data))
        } else if (!res.ok) {
          // 复核 .cir2 P2-2：来源对象读取失败明确记录为不可回查/核验失败，
          // 不用加载中状态永久遮掩
          this.historySourceError = '[' + res.kind + '] 来源对象读取失败：' +
            '该版本来源不可回查或核验未通过（' + res.message + '）'
        }
      }).finally(() => {
        this.itemFlight.end(token)
      })
    },
    revokePreviewObjectUrls () {
      if (typeof URL === 'undefined') return
      const keys = Object.keys(this.previewAssetUrls)
      for (const k of keys) {
        const u = this.previewAssetUrls[k]
        if (u) URL.revokeObjectURL(u)
      }
      this.previewAssetUrls = {}
    },
    revokeHistoryObjectUrls () {
      if (typeof URL === 'undefined') return
      const keys = Object.keys(this.historyAssetUrls)
      for (const k of keys) {
        const u = this.historyAssetUrls[k]
        if (u) URL.revokeObjectURL(u)
      }
      this.historyAssetUrls = {}
    },
    revokePanelObjectUrls () {
      this.revokePreviewObjectUrls()
      this.revokeHistoryObjectUrls()
    }
  }
}
</script>

<style scoped>
.cmp-card { margin-bottom: 12px; }
.cmp-card-header { display: flex; justify-content: space-between; align-items: center; }
.cmp-inline-alert { margin-top: 8px; }
.cmp-muted { color: #909399; font-size: 12px; }
.cmp-job-meta { color: #909399; font-size: 12px; }
.cmp-req-summary { margin-bottom: 8px; }
.cmp-progress-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
.cmp-progress-label { font-weight: 600; }
.cmp-req-groups { max-height: 420px; overflow-y: auto; }
.cmp-req-group { margin-bottom: 8px; }
.cmp-req-group-title { font-weight: 600; font-size: 13px; padding: 4px 0; }
.cmp-req-empty { color: #909399; font-size: 12px; padding: 2px 0 2px 12px; }
.cmp-req-item { padding: 4px 6px; border-radius: 4px; cursor: pointer; }
.cmp-req-item:hover { background: #f5f7fa; }
.cmp-req-item.is-active { background: #ecf5ff; }
.cmp-req-item-head { display: flex; align-items: center; gap: 6px; }
.cmp-req-star { color: #e6a23c; }
.cmp-req-label { flex: 1 1 auto; min-width: 0; font-size: 13px; }
.cmp-req-label-en { font-size: 12px; color: #606266; padding-left: 4px; }
.cmp-req-history-note { padding-left: 4px; }
.cmp-field { margin-bottom: 12px; }
.cmp-field-label { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
.cmp-field-checkbox { margin-top: 4px; }
.cmp-actions { margin-bottom: 12px; }
.cmp-value-view { border-top: 1px dashed #ebeef5; margin-top: 12px; padding-top: 8px; }
.cmp-block-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
.cmp-source-chip { font-size: 12px; color: #606266; background: #f4f4f5; border-radius: 3px; padding: 1px 6px; }
.cmp-saved-item { padding: 4px 0; border-bottom: 1px dashed #ebeef5; }
</style>
