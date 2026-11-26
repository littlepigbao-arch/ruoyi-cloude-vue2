<template>
  <el-dialog
    :visible="visible"
    @update:visible="$emit('update:visible', $event)"
    title="整体填充结果"
    fullscreen
    append-to-body
    :close-on-click-modal="false"
    custom-class="fw-dialog"
    :before-close="handleClose"
  >
    <div v-loading="loading" class="fw-workbench">
      <el-alert
        v-if="error"
        :title="error"
        type="error"
        :closable="false"
        show-icon
        class="fw-inline-alert"
      />
      <el-alert
        v-if="identityNotice"
        :title="identityNotice"
        type="warning"
        :closable="false"
        show-icon
        class="fw-inline-alert"
      />
      <!-- AI 建议载入结果（FW07/AC15）：草稿态，需人工确认后保存 -->
      <el-alert
        v-if="aiNotice"
        :title="aiNotice"
        :type="aiDraftDiscarded ? 'warning' : 'info'"
        :closable="true"
        show-icon
        class="fw-inline-alert"
        @close="aiNotice = ''"
      />
      <template v-if="workspace">
        <!-- 顶部主进度：saved 权威口径（契约 §2.5：判定依据只能是 saved） -->
        <div class="fw-summary">
          <span class="fw-summary-item">总块数 <b>{{ savedCoverage.totalBlocks }}</b></span>
          <span class="fw-summary-item">已关联 <b>{{ savedCoverage.linkedBlocks }}</b></span>
          <span class="fw-summary-item">未关联 <b>{{ savedCoverage.unlinkedBlocks }}</b></span>
          <span class="fw-summary-item">共享块 <b>{{ savedCoverage.sharedBlocks }}</b></span>
          <span class="fw-summary-item">未归属 <b>{{ savedCoverage.unassignedBlocks }}</b></span>
          <el-tag v-if="hasUnsavedDrafts" size="mini" type="warning">有未保存草稿</el-tag>
          <span class="fw-summary-actions">
            <el-button size="mini" :disabled="loading" @click="loadWorkspace">刷新</el-button>
            <el-button
              size="mini"
              type="primary"
              :disabled="!canSave"
              @click="openSavePreview"
            >保存本次填充</el-button>
          </span>
        </div>
        <div v-if="hasUnsavedDrafts" class="fw-draft-line cmp-muted">
          草稿口径（未保存）：已关联 {{ draftCoverage.linkedBlocks }}｜未关联 {{ draftCoverage.unlinkedBlocks }}｜共享 {{ draftCoverage.sharedBlocks }}——判定以服务端回执与回读为准
        </div>
        <el-alert
          v-if="savedCoverage.unassignedBlocks > 0"
          :title="'未归属块 ' + savedCoverage.unassignedBlocks + ' 个：该类内容需人工处理，不计入可配对原文'"
          type="warning"
          :closable="false"
          show-icon
          class="fw-inline-alert"
        />
        <el-alert
          v-if="savedCoverage.verifiable === false || savedCoverage.truncated === true"
          title="覆盖统计不可核验或已截断：仅展示，禁止据此做保存判定"
          type="error"
          :closable="false"
          show-icon
          class="fw-inline-alert"
        />

        <div class="fw-body">
          <!-- 左：原文树（筛选 全部/未关联/部分关联/共享） -->
          <div class="fw-pane fw-left">
            <div class="fw-pane-title">原文结构</div>
            <el-radio-group v-model="filterMode" size="mini" class="fw-filter">
              <el-radio-button label="all">全部</el-radio-button>
              <el-radio-button label="unlinked">未关联</el-radio-button>
              <el-radio-button label="partial">部分关联</el-radio-button>
              <el-radio-button label="shared">共享</el-radio-button>
            </el-radio-group>
            <el-tree
              :data="filteredSourceTree"
              node-key="sectionId"
              :props="{ label: 'label', children: 'children' }"
              default-expand-all
              highlight-current
              :expand-on-click-node="false"
              class="fw-tree"
              @node-click="onSourceClick"
            >
              <span slot-scope="{ data }" class="fw-tree-node">
                <span class="fw-node-label">{{ data.label }}</span>
                <el-tag size="mini" :type="linkStateMeta(data.linkState).type">{{ linkStateMeta(data.linkState).label }}</el-tag>
              </span>
            </el-tree>
          </div>

          <!-- 中：原文预览（无需先选目标） + 关联操作 -->
          <div class="fw-pane fw-middle">
            <div class="fw-pane-title">原文预览{{ selectedSourceLabel ? '：' + selectedSourceLabel : '' }}</div>
            <div v-if="!selectedSource" class="cmp-muted">点击左侧章节预览该子树内容（无需先选目标）</div>
            <template v-else>
              <div class="fw-preview">
                <div v-if="!previewItems.length" class="cmp-muted">该子树暂无可展示内容</div>
                <fw-block-list
                  :items="previewItems"
                  :image-urls="previewAssetUrls"
                  @locate-source="onLocateSource"
                />
              </div>
              <div class="fw-link-bar">
                <el-checkbox v-model="includeDescendants">包含子章节</el-checkbox>
                <el-button
                  size="mini"
                  type="primary"
                  :disabled="!selectedPropertyId"
                  @click="addAssociation"
                >关联到「{{ selectedTargetLabel }}」</el-button>
              </div>
            </template>
          </div>

          <!-- 右：正式目录树（V1.1：仅 9 个大类可填充；小类为归类说明） -->
          <div class="fw-pane fw-right">
            <div class="fw-pane-title">正式目录（仅大类可填充；小类为归类说明）</div>
            <el-alert
              v-if="classificationNotice"
              :title="classificationNotice"
              type="info"
              :closable="false"
              show-icon
              class="fw-inline-alert"
            />
            <el-tree
              :data="formalTreeView"
              node-key="propertyId"
              :props="{ label: 'labelZh', children: 'children' }"
              default-expand-all
              highlight-current
              :expand-on-click-node="false"
              class="fw-tree"
              @node-click="onTargetClick"
            >
              <span slot-scope="{ data }" class="fw-tree-node">
                <el-tag size="mini" :type="targetStateMetaOf(data).type">{{ targetStateMetaOf(data).label }}</el-tag>
                <span class="fw-node-label">{{ data.labelZh }}</span>
                <span v-if="!data.fillable" class="cmp-muted">（归类说明，不可填充）</span>
              </span>
            </el-tree>

            <div v-if="selectedTarget" class="fw-target-detail">
              <div class="fw-pane-title">目标内容：{{ selectedTarget.labelZh }}</div>
              <div v-if="currentSelection.sectionIds.length" class="fw-chips">
                <span class="cmp-muted">已关联章节：</span>
                <el-tag
                  v-for="sid in currentSelection.sectionIds"
                  :key="sid"
                  size="mini"
                  closable
                  class="fw-chip"
                  @close="removeSection(selectedPropertyId, sid)"
                >{{ sid }}</el-tag>
              </div>
              <div v-else class="cmp-muted">尚未关联章节</div>
              <div v-loading="targetContentLoading" class="fw-target-content">
                <el-alert
                  v-if="targetContentError"
                  :title="targetContentError"
                  type="warning"
                  :closable="false"
                  show-icon
                  class="fw-inline-alert"
                />
                <template v-if="targetContent">
                  <div class="cmp-muted fw-merge-line">
                    直接 {{ targetContent.directCount }}｜下属 {{ targetContent.descendantCount }}｜合并 {{ targetContent.mergedCount }}（同块只出现一次）
                  </div>
                  <fw-block-list
                    :items="targetContentItems"
                    :image-urls="targetAssetUrls"
                    @locate-source="onLocateSource"
                  />
                </template>
              </div>
              <div class="fw-clear-bar">
                <el-input
                  v-model="clearReason"
                  size="mini"
                  placeholder="清除原因（可选）"
                  class="fw-clear-reason"
                />
                <el-button
                  size="mini"
                  type="danger"
                  :disabled="!canClearSelected"
                  @click="markClearSelected"
                >清除关联</el-button>
              </div>
            </div>
          </div>
        </div>

        <!-- 保存确认（内联）：先列出待保存目标与共享情况 -->
        <div v-if="savePreviewVisible" class="fw-save-panel">
          <div class="fw-pane-title">待保存目标（{{ savePreviewTargets.length }} 项）</div>
          <div v-for="t in savePreviewTargets" :key="'svp' + t.propertyId" class="fw-save-item">
            <el-tag size="mini" :type="t.action === 'CLEAR' ? 'danger' : 'primary'">{{ t.action }}</el-tag>
            <span>{{ targetLabelOf(t.propertyId) }}</span>
            <span v-if="t.action === 'SET'" class="cmp-muted">
              {{ t.sectionIds.length }} 章节｜期望版本 {{ t.expectedVersion === null ? '（无）' : t.expectedVersion }}
              <template v-if="t.sharedReferences">｜含共享块（已声明 sharedReferences）</template>
            </span>
            <span v-else class="cmp-muted">清除关联<template v-if="t.reason">（{{ t.reason }}）</template></span>
          </div>
          <div class="fw-save-actions">
            <el-button size="small" @click="savePreviewVisible = false">取消</el-button>
            <el-button size="small" type="primary" :loading="saveInFlight" @click="confirmSave">确认保存</el-button>
          </div>
        </div>

        <!-- 保存回执（内联）：逐项 SAVED/UNCHANGED/CONFLICT/FAILED/UNKNOWN -->
        <div v-if="saveResultVisible" class="fw-save-panel">
          <div class="fw-pane-title">保存回执（operationId: {{ saveOperationId }}）</div>
          <div v-if="saveSummary" class="cmp-muted fw-summary-line">
            已保存 {{ saveSummary.SAVED }}｜未变更 {{ saveSummary.UNCHANGED }}｜冲突 {{ saveSummary.CONFLICT }}｜失败 {{ saveSummary.FAILED }}｜待核对 {{ saveSummary.UNKNOWN }}
          </div>
          <el-alert
            v-if="saveAborted"
            :title="'部分目标未执行（结果身份变化）：' + saveAborted"
            type="warning"
            :closable="false"
            show-icon
            class="fw-inline-alert"
          />
          <el-alert
            v-if="saveUnknown"
            title="结果待核对：保存请求已发出但未收到确定回执。可用同一操作号重发（服务端幂等），或查询已存回执。"
            type="warning"
            :closable="false"
            show-icon
            class="fw-inline-alert"
          />
          <div v-for="it in saveItems" :key="'svr' + it.propertyId" class="fw-save-item">
            <el-tag size="mini" :type="itemStatusMetaOf(it.status).type">{{ itemStatusMetaOf(it.status).label }}</el-tag>
            <span>{{ targetLabelOf(it.propertyId) }}</span>
            <span class="cmp-muted">{{ describeItem(it) }}</span>
          </div>
          <div class="fw-save-actions">
            <template v-if="saveUnknown">
              <el-button size="mini" :loading="saveInFlight" @click="confirmSave">同一操作号重发</el-button>
              <el-button size="mini" :loading="operationQuerying" @click="querySaveOperation">查询已存回执</el-button>
            </template>
            <el-button size="mini" @click="saveResultVisible = false">关闭</el-button>
          </div>
        </div>
        <el-alert
          v-if="saveError"
          :title="saveError"
          type="error"
          :closable="false"
          show-icon
          class="fw-inline-alert"
        />
      </template>
      <div v-else-if="!loading && !error" class="cmp-muted">尚未加载整体填充结果</div>
    </div>
  </el-dialog>
</template>

<script>
import cmpApi from '@/api/cmp/request'
import { createAssetQueue, createCmpLoader, ASSET_KIND } from '@/api/cmp/assetQueue'
import { readFailureLabel } from '@/api/cmp/errors'
import FwBlockList from './FwBlockList'
import {
  VALID_BLOCK_TYPES,
  buildSourceIndex,
  buildTargetIndex,
  expandSectionScope,
  computeCoverage,
  sectionLinkState,
  filterSourceTree,
  associationsFromWorkspace,
  targetStateOf,
  targetStateMeta,
  isFillableTarget,
  classificationOf,
  diffSaveTargets,
  sharedByTargetFromCoverage,
  buildSaveRequest,
  createOperationIdSession,
  validateWorkspace,
  validateSaveResponse,
  summarizeItems,
  describeSaveItem,
  itemStatusMeta,
  sameFillIdentity,
  workspaceKey,
  mergeTargetContentItems
} from '@/api/cmp/fillWorkspace'

// 整体填充工作台（TASK-CMP-FILL-WORKSPACE-07 FW05/FW06）。
//
// 口径纪律：
//   - 顶部主进度用服务端 saved 覆盖（权威）；本地只算"草稿口径"覆盖用于筛选与共享声明；
//   - 保存成功的依据只能是 §5 回执的 SAVED/UNCHANGED + fill-workspace 回读（AC17）；
//   - 所有迟到响应按 epoch + 文档 + 结果身份三重核对，旧身份响应不得写入新文档。
const LINK_STATE_META = Object.freeze({
  empty: { key: 'empty', label: '无内容', type: 'info' },
  unlinked: { key: 'unlinked', label: '未关联', type: 'info' },
  partial: { key: 'partial', label: '部分关联', type: 'warning' },
  shared: { key: 'shared', label: '共享', type: 'success' },
  linked: { key: 'linked', label: '已关联', type: 'success' }
})

export default {
  name: 'FillWorkbench',
  emits: ['update:visible', 'locate-source'],
  components: { FwBlockList },
  props: {
    visible: { type: Boolean, default: false },
    documentId: { type: String, required: true },
    // 已核验结构的 blocks（草稿口径覆盖 + 原文预览的块来源）
    blocks: { type: Array, default: function () { return [] } },
    // 页面级共享资产队列（detail.vue 创建）；不传时自建
    assetQueue: { type: Object, default: null },
    /**
     * AI 配对建议（FW07）：detail.vue 以 sourceCoverage=true 调 AI 填充后的预览响应。
     * 工作台把它转成**未保存草稿**（touched=true），必须人工确认后才会写入正式值；
     * 身份与当前结果不一致时整份丢弃并提示，绝不写入。
     */
    aiDraft: { type: Object, default: null }
  },
  data () {
    return {
      loading: false,
      error: '',
      identityNotice: '',
      workspace: null,
      // 单调递增代次：每次整体加载 / 销毁 / 换文档都 +1，迟到响应据此丢弃
      epoch: 0,
      destroyed: false,
      // 左树
      filterMode: 'all',
      selectedSectionId: '',
      // 右树
      selectedPropertyId: '',
      // 点到小类时显示的归类说明（小类不可填充）
      classificationNotice: '',
      includeDescendants: true,
      clearReason: '',
      // 草稿 {pid: {sectionIds, includeDescendants, cleared, touched, reason}}
      localAssoc: {},
      // AI 建议载入提示 + 已消费标记（避免回读/重载时重复套用同一份建议）
      aiNotice: '',
      aiDraftAppliedKey: '',
      aiDraftDiscarded: '',
      // 保存成功后回读时仍需保留的未决草稿（CONFLICT/FAILED）
      draftsToRestore: null,
      // 原文预览
      previewItems: [],
      previewAssetUrls: {},
      // 目标汇总内容
      targetContent: null,
      targetContentLoading: false,
      targetContentError: '',
      targetAssetUrls: {},
      // 保存
      savePreviewVisible: false,
      savePreviewTargets: [],
      savePreviewKey: '',
      saveInFlight: false,
      saveSeq: 0,
      saveError: '',
      saveItems: [],
      saveSummary: null,
      saveAborted: null,
      saveResultVisible: false,
      saveOperationId: '',
      saveUnknown: false,
      operationQuerying: false,
      // 同一笔操作（双击/重试/响应丢失重发）复用同一 operationId；结算后 complete() 换新
      operationSession: createOperationIdSession(),
      ownQueue: null
    }
  },
  computed: {
    queue () {
      return this.assetQueue || this.ownQueue
    },
    sourceIndex () {
      return buildSourceIndex(this.workspace ? this.workspace.sourceTree : [])
    },
    targetIndex () {
      return buildTargetIndex(this.workspace ? this.workspace.formalTree : [])
    },
    savedAssoc () {
      return this.workspace ? associationsFromWorkspace(this.workspace) : {}
    },
    savedCoverage () {
      const cov = this.workspace && this.workspace.coverage
      return cov || {
        totalBlocks: 0, linkedBlocks: 0, unlinkedBlocks: 0, sharedBlocks: 0,
        unassignedBlocks: 0, unassignedBlockIds: [], unlinkedBlockIds: [],
        owners: {}, verifiable: false, truncated: false
      }
    },
    /** 草稿关联集合：保存值打底，被触碰的草稿覆盖（待清除 → 无关联）。 */
    draftAssociations () {
      if (!this.workspace) return []
      const saved = this.savedAssoc
      const local = this.localAssoc
      const out = []
      const flat = this.workspace.formalTree || []
      const walk = function (nodes) {
        ;(nodes || []).forEach(function (n) {
          if (!n || !n.propertyId) return
          // V1.1：只有大类参与覆盖/共享计算；小类历史值不进入当前归属
          if (!isFillableTarget(n)) return
          const loc = local[n.propertyId]
          if (loc && loc.touched === true) {
            if (loc.cleared !== true && (loc.sectionIds || []).length > 0) {
              out.push({
                propertyId: n.propertyId,
                targetKind: n.targetKind || null,
                labelZh: n.labelZh || '',
                sourceCode: n.sourceCode === undefined ? null : n.sourceCode,
                sectionIds: loc.sectionIds,
                includeDescendants: loc.includeDescendants === true
              })
            }
          } else {
            const sav = saved[n.propertyId]
            if (sav && sav.cleared !== true && sav.sectionIds.length > 0) {
              out.push({
                propertyId: n.propertyId,
                targetKind: n.targetKind || null,
                labelZh: n.labelZh || '',
                sourceCode: sav.sourceCode,
                sectionIds: sav.sectionIds,
                includeDescendants: sav.includeDescendants === true
              })
            }
          }
          walk(n.children)
        })
      }
      walk(flat)
      return out
    },
    /** 本地草稿口径覆盖（与 saved 同形；仅用于筛选/共享声明，不作保存判定）。 */
    draftCoverage () {
      return computeCoverage({
        sourceTree: this.workspace ? this.workspace.sourceTree : [],
        blocks: this.blocks || [],
        associations: this.draftAssociations
      })
    },
    filteredSourceTree () {
      const cov = this.draftCoverage
      const idx = this.sourceIndex
      const self = this
      const filtered = filterSourceTree(
        this.workspace ? this.workspace.sourceTree : [],
        this.filterMode,
        function (node) { return sectionLinkState(node.sectionId, cov, idx) }
      )
      const decorate = function (nodes) {
        return (nodes || []).map(function (n) {
          return Object.assign({}, n, {
            label: self.sourceNodeLabel(n),
            linkState: sectionLinkState(n.sectionId, cov, idx),
            children: decorate(n.children)
          })
        })
      }
      return decorate(filtered)
    },
    formalTreeView () {
      const saved = this.savedAssoc
      const local = this.localAssoc
      const decorate = function (nodes, parent) {
        return (nodes || []).map(function (n) {
          if (!n || !n.propertyId) return null
          const fillable = isFillableTarget(n)
          return Object.assign({}, n, {
            fillable: fillable,
            stateKey: targetStateOf(n, local[n.propertyId], saved[n.propertyId]),
            classification: classificationOf(n),
            parentGroupLabel: parent ? (parent.labelZh || '') : '',
            children: decorate(n.children, n)
          })
        }).filter(Boolean)
      }
      return decorate(this.workspace ? this.workspace.formalTree : [], null)
    },
    selectedSource () {
      return this.sourceIndex.byId[this.selectedSectionId] || null
    },
    selectedSourceLabel () {
      return this.selectedSource ? this.sourceNodeLabel(this.selectedSource) : ''
    },
    selectedTarget () {
      return this.targetIndex[this.selectedPropertyId] || null
    },
    selectedTargetLabel () {
      return this.selectedTarget ? (this.selectedTarget.labelZh || this.selectedPropertyId) : '（先在右侧选目标）'
    },
    /** 当前目标的"有效选择"：草稿优先，其次保存值。 */
    currentSelection () {
      const pid = this.selectedPropertyId
      if (!pid) return { sectionIds: [], cleared: false }
      const loc = this.localAssoc[pid]
      if (loc && loc.touched === true) {
        return { sectionIds: loc.cleared === true ? [] : (loc.sectionIds || []), cleared: loc.cleared === true }
      }
      const sav = this.savedAssoc[pid]
      if (sav && sav.cleared !== true) return { sectionIds: sav.sectionIds, cleared: false }
      return { sectionIds: [], cleared: false }
    },
    targetContentItems () {
      return (this.targetContent && this.targetContent.items) || []
    },
    /** 待保存差异（含共享声明依据）。 */
    pendingSaveTargets () {
      if (!this.workspace) return []
      return diffSaveTargets(this.localAssoc, this.savedAssoc, {
        sharedByTarget: sharedByTargetFromCoverage(this.draftCoverage)
      })
    },
    hasUnsavedDrafts () {
      return this.pendingSaveTargets.length > 0
    },
    currentKey () {
      return this.workspace ? workspaceKey(this.documentId, this.workspace.resultIdentity) : ''
    },
    saveBlockedReason () {
      if (!this.workspace) return '整体结果尚未加载'
      const cov = this.savedCoverage
      if (cov.verifiable === false || cov.truncated === true) {
        return '覆盖统计不可核验或已截断，禁止据此做保存判定'
      }
      if (!this.workspace.resultIdentity || !this.workspace.resultIdentity.jobId) {
        return '缺少结果身份，无法保存'
      }
      return ''
    },
    canSave () {
      return !this.saveBlockedReason && !this.saveInFlight && this.hasUnsavedDrafts
    },
    canClearSelected () {
      const pid = this.selectedPropertyId
      if (!pid) return false
      // V1.1：只有大类可清除（小类不是写入目标）
      if (!isFillableTarget(this.targetIndex[pid])) return false
      const sav = this.savedAssoc[pid]
      const loc = this.localAssoc[this.selectedPropertyId]
      // 有保存值可清除，或有草稿可撤销
      return !!((sav && sav.versionNo !== null && sav.versionNo !== undefined && sav.cleared !== true) ||
        (loc && loc.touched === true))
    }
  },
  watch: {
    visible (v) {
      if (v) this.loadWorkspace()
    },
    aiDraft () {
      // 建议可能先于工作台数据到达：真正套用发生在 workspace 就绪后
      this.consumeAiDraftIfPending()
    },
    documentId (next, prev) {
      if (next === prev) return
      // 切文档：旧身份一切作废（草稿/选择/预览/在途响应）
      this.epoch += 1
      this.workspace = null
      this.localAssoc = {}
      this.draftsToRestore = null
      this.savePreviewVisible = false
      this.saveResultVisible = false
      this.saveUnknown = false
      this.saveError = ''
      this.resetSelections()
      if (this.visible) this.loadWorkspace()
    }
  },
  created () {
    if (!this.assetQueue) {
      this.ownQueue = createAssetQueue({
        limit: 2,
        timeoutMs: 120000,
        loader: createCmpLoader(cmpApi, 120000)
      })
    }
  },
  beforeDestroy () {
    this.destroyed = true
    this.epoch += 1
    if (this.ownQueue) this.ownQueue.invalidatePending()
    this.revokeUrls('previewAssetUrls')
    this.revokeUrls('targetAssetUrls')
  },
  methods: {
    /**
     * 把 AI 建议套用为**未保存草稿**（FW07/AC15）。
     *
     * 规则：
     *  - 只取 state=AI_FILLED 且带非空 sectionIds 的条目；MANUAL_REQUIRED/已保存/人工草稿不覆盖；
     *  - 建议自身的结果身份必须与当前工作台结果一致，否则整份丢弃并提示（不写任何草稿）；
     *  - 同一份建议只套用一次（按 requestId + 身份键），保存回读/重载不会重复覆盖人工修改。
     */
    consumeAiDraftIfPending () {
      const draft = this.aiDraft
      if (!draft || !this.workspace) return
      const identity = this.workspace.resultIdentity
      const draftIdentity = draft.resultIdentity || null
      const key = (draft.requestId || 'no-request') + '|' + workspaceKey(this.documentId, identity)
      if (key === this.aiDraftAppliedKey) return
      if (draftIdentity && identity && !sameFillIdentity(draftIdentity, identity)) {
        this.aiDraftAppliedKey = key
        this.aiDraftDiscarded = 'AI 建议来自另一版本的结果，已丢弃（请重新执行 AI 填充）'
        this.aiNotice = this.aiDraftDiscarded
        return
      }
      const entries = Array.isArray(draft.entries) ? draft.entries : []
      const index = this.targetIndex || buildTargetIndex((this.workspace && this.workspace.formalTree) || [])
      let applied = 0
      let skipped = 0
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]
        if (!e || e.state !== 'AI_FILLED') continue
        const sectionIds = Array.isArray(e.sectionIds) ? e.sectionIds.filter(Boolean) : []
        if (sectionIds.length === 0) continue
        // V1.1：AI 建议只能落到大类；小类 ID 一律跳过（服务端已拒绝，这里再守一道）
        if (!isFillableTarget(index[e.propertyId])) {
          skipped++
          continue
        }
        const saved = this.savedAssoc[e.propertyId]
        if (saved && saved.versionNo !== null && saved.versionNo !== undefined && saved.cleared !== true) {
          skipped++          // 已有正式值：AI 建议不覆盖已保存内容（保护优先）
          continue
        }
        const existing = this.localAssoc[e.propertyId]
        if (existing && existing.touched === true && existing.sectionIds && existing.sectionIds.length > 0) {
          skipped++          // 人工已调整：不覆盖人工修改
          continue
        }
        this.$set(this.localAssoc, e.propertyId, {
          sectionIds: sectionIds.slice(),
          includeDescendants: e.includeDescendants === false ? false : true,
          cleared: false,
          touched: true
        })
        applied += 1
      }
      this.aiDraftAppliedKey = key
      const rejected = Array.isArray(draft.rejections) ? draft.rejections.length : 0
      this.aiNotice = applied > 0
        ? ('AI 建议已载入草稿 ' + applied + ' 条' +
           (skipped ? ('，跳过 ' + skipped + ' 条（已有正式值或人工已修改）') : '') +
           (rejected ? ('，AI 层拒绝 ' + rejected + ' 条') : '') +
           '——均为未保存状态，需确认后点「保存本次填充」')
        : ('本次 AI 未产生可套用建议' + (rejected ? ('（AI 层拒绝 ' + rejected + ' 条）') : ''))
    },

    // ---------------- 加载 ----------------
    async loadWorkspace () {
      if (!this.documentId) return
      const epoch = ++this.epoch
      const docAtSend = this.documentId
      this.loading = true
      this.error = ''
      try {
        const res = await cmpApi.getFillWorkspace(docAtSend)
        if (this.destroyed || epoch !== this.epoch || docAtSend !== this.documentId) return
        if (!res || !res.ok) {
          this.error = '[' + readFailureLabel(res) + '] ' + ((res && res.message) || '整体填充结果加载失败')
          return
        }
        const check = validateWorkspace(res.data)
        if (!check.ok) {
          this.error = '整体填充结果不可用：' + check.reason
          return
        }
        const prevIdentity = this.workspace && this.workspace.resultIdentity
        const sameIdentity = !!(prevIdentity && sameFillIdentity(prevIdentity, res.data.resultIdentity))
        if (prevIdentity && !sameIdentity) {
          // 结果身份换代：旧草稿在新结果里可能指向别的内容，一律作废
          this.localAssoc = {}
          this.identityNotice = '结果身份已变化，未保存草稿已作废'
          this.resetSelections()
        } else if (this.draftsToRestore) {
          // 保存回读后：仅恢复未决草稿（CONFLICT/FAILED），已结算草稿随之消失
          this.localAssoc = this.draftsToRestore
        }
        this.draftsToRestore = null
        this.workspace = res.data
        this.consumeAiDraftIfPending()
        // 选择仍然有效时刷新其内容展示；失效则清空
        if (this.selectedSectionId && !this.sourceIndex.byId[this.selectedSectionId]) {
          this.selectedSectionId = ''
          this.previewItems = []
          this.revokeUrls('previewAssetUrls')
        } else if (this.selectedSectionId) {
          this.renderSourcePreview()
        }
        if (this.selectedPropertyId && !this.targetIndex[this.selectedPropertyId]) {
          this.selectedPropertyId = ''
          this.targetContent = null
          this.revokeUrls('targetAssetUrls')
        } else if (this.selectedPropertyId) {
          this.loadTargetContent()
        }
      } catch (e) {
        if (!this.destroyed && epoch === this.epoch && docAtSend === this.documentId) {
          this.error = '整体填充结果加载异常：' + (e && e.message ? e.message : String(e))
        }
      } finally {
        if (epoch === this.epoch) this.loading = false
      }
    },
    resetSelections () {
      this.selectedSectionId = ''
      this.selectedPropertyId = ''
      this.classificationNotice = ''
      this.previewItems = []
      this.targetContent = null
      this.targetContentError = ''
      this.clearReason = ''
      this.revokeUrls('previewAssetUrls')
      this.revokeUrls('targetAssetUrls')
    },
    // ---------------- 左树 / 原文预览 ----------------
    sourceNodeLabel (node) {
      if (!node) return ''
      const num = node.number ? node.number + ' ' : ''
      return num + (node.title || node.sectionId || '')
    },
    linkStateMeta (state) {
      return LINK_STATE_META[state] || LINK_STATE_META.empty
    },
    onSourceClick (node) {
      if (!node || !node.sectionId) return
      this.selectedSectionId = node.sectionId
      this.renderSourcePreview()
    },
    /** 点左树节点即预览该子树内容（无需先选目标）；切换时释放旧 object URL。 */
    renderSourcePreview () {
      this.revokeUrls('previewAssetUrls')
      const scope = expandSectionScope(this.sourceIndex, this.selectedSectionId, true)
      const inScope = Object.create(null)
      scope.forEach(function (s) { inScope[s] = true })
      const picked = []
      ;(this.blocks || []).forEach(function (b) {
        if (!b || !VALID_BLOCK_TYPES[b.type]) return
        if (!inScope[b.sectionId]) return
        picked.push(b)
      })
      picked.sort(function (a, b) {
        return (typeof a.order === 'number' ? a.order : 0) - (typeof b.order === 'number' ? b.order : 0)
      })
      this.previewItems = picked.map(function (b) {
        return {
          blockId: b.blockId, sectionId: b.sectionId, type: b.type,
          text: b.text, rows: b.rows, assetId: b.assetId, page: b.page
        }
      })
      const epoch = this.epoch
      const identity = this.workspace && this.workspace.resultIdentity
      const self = this
      picked.forEach(function (b) {
        if (b.type === 'image' && b.assetId) self.ensureImage('previewAssetUrls', b.assetId, identity, epoch)
      })
    },
    // ---------------- 右树 / 目标内容 ----------------
    targetStateMetaOf (node) {
      return targetStateMeta(node && node.stateKey)
    },
    onTargetClick (node) {
      if (!node || !node.propertyId) return
      // 以目录索引中的权威节点判定可写性（el-tree 透传的是装饰副本，可能缺字段）
      const canonical = this.targetIndex[node.propertyId] || node
      // V1.1：小类只展示归类说明与历史回查，不能选作填充目标
      if (!isFillableTarget(canonical)) {
        this.classificationNotice = '小类「' + (node.labelZh || node.propertyId) +
          '」属于大类「' + (node.parentGroupLabel || node.groupId || '未知') +
          '」，仅作归类说明与历史回查，不能作为填充目标'
        this.selectedPropertyId = ''
        this.targetContent = null
        this.targetContentError = ''
        return
      }
      this.classificationNotice = ''
      this.selectedPropertyId = node.propertyId
      this.clearReason = ''
      this.loadTargetContent()
    },
    /** 点右树 → 显示对应原文（大类 = 直接 + 下属叶子汇总，同块只出现一次）。 */
    async loadTargetContent () {
      const pid = this.selectedPropertyId
      if (!pid) return
      const epoch = this.epoch
      this.revokeUrls('targetAssetUrls')
      this.targetContent = null
      this.targetContentError = ''
      this.targetContentLoading = true
      try {
        const res = await cmpApi.getFillTargetContent(this.documentId, pid)
        if (this.destroyed || epoch !== this.epoch || pid !== this.selectedPropertyId) return
        if (!res || !res.ok) {
          this.targetContentError = '[' + readFailureLabel(res) + '] ' + ((res && res.message) || '目标内容加载失败')
          return
        }
        const data = res.data || {}
        const items = mergeTargetContentItems(data.items)
        this.targetContent = {
          directCount: data.directCount === undefined ? 0 : data.directCount,
          descendantCount: data.descendantCount === undefined ? 0 : data.descendantCount,
          mergedCount: data.mergedCount === undefined ? items.length : data.mergedCount,
          items: items
        }
        const identity = this.workspace && this.workspace.resultIdentity
        const self = this
        items.forEach(function (it) {
          if (it.type === 'image' && it.assetId) self.ensureImage('targetAssetUrls', it.assetId, identity, epoch)
        })
      } catch (e) {
        if (!this.destroyed && epoch === this.epoch && pid === this.selectedPropertyId) {
          this.targetContentError = '目标内容加载异常：' + (e && e.message ? e.message : String(e))
        }
      } finally {
        if (epoch === this.epoch && pid === this.selectedPropertyId) this.targetContentLoading = false
      }
    },
    // ---------------- 关联建立 / 移除 / 清除 ----------------
    addAssociation () {
      const pid = this.selectedPropertyId
      const sid = this.selectedSectionId
      if (!pid || !sid) return
      // V1.1：只有大类可建关联（小类在 onTargetClick 已被挡下，这里再守一道）
      if (!isFillableTarget(this.targetIndex[pid])) {
        this.notify('warning', '小类只作归类说明，不能建立填充关联')
        return
      }
      const cur = this.currentSelection
      const sectionIds = cur.sectionIds.indexOf(sid) >= 0
        ? cur.sectionIds.slice()
        : cur.sectionIds.concat([sid])
      this.$set(this.localAssoc, pid, {
        sectionIds: sectionIds,
        includeDescendants: this.includeDescendants === true,
        cleared: false,
        touched: true
      })
      this.notify('success', '已建立草稿关联（未保存，判定以服务端回执为准）')
    },
    removeSection (pid, sid) {
      const loc = this.localAssoc[pid]
      const base = (loc && loc.touched === true) ? loc : this.savedAssoc[pid]
      const cur = (base && base.cleared !== true && Array.isArray(base.sectionIds)) ? base.sectionIds : []
      const next = cur.filter(function (s) { return s !== sid })
      const sav = this.savedAssoc[pid]
      if (next.length === 0) {
        if (sav && sav.versionNo !== null && sav.versionNo !== undefined && sav.cleared !== true) {
          // 全部移除且已有保存值 = 待清除（保存时提交 CLEAR）
          this.$set(this.localAssoc, pid, {
            sectionIds: [], includeDescendants: false, cleared: true, touched: true,
            reason: typeof this.clearReason === 'string' ? this.clearReason : ''
          })
          this.notify('warning', '已全部移除：保存时该目标将按「已清除」提交')
        } else {
          // 从未保存：撤销草稿即回到未关联
          this.$delete(this.localAssoc, pid)
        }
        return
      }
      this.$set(this.localAssoc, pid, {
        sectionIds: next,
        includeDescendants: base ? base.includeDescendants === true : true,
        cleared: false,
        touched: true
      })
    },
    markClearSelected () {
      const pid = this.selectedPropertyId
      if (!pid) return
      const sav = this.savedAssoc[pid]
      if (!sav || sav.versionNo === null || sav.versionNo === undefined || sav.cleared === true) {
        // 无保存值：清除 = 撤销本地草稿
        this.$delete(this.localAssoc, pid)
        return
      }
      this.$set(this.localAssoc, pid, {
        sectionIds: [],
        includeDescendants: false,
        cleared: true,
        touched: true,
        reason: typeof this.clearReason === 'string' ? this.clearReason : ''
      })
      this.notify('warning', '已标记待清除（未保存）')
    },
    // ---------------- 整体保存（FW06） ----------------
    targetLabelOf (pid) {
      const node = this.targetIndex[pid]
      return node ? (node.labelZh || pid) : pid
    },
    openSavePreview () {
      if (this.saveBlockedReason) {
        this.saveError = this.saveBlockedReason
        return
      }
      const targets = this.pendingSaveTargets
      if (!targets.length) {
        this.notify('info', '没有待保存的修改')
        return
      }
      this.saveError = ''
      this.savePreviewTargets = targets
      this.savePreviewKey = this.currentKey
      this.savePreviewVisible = true
      this.saveResultVisible = false
    },
    /**
     * 确认保存：双击拦截；operationId 由会话供给——
     * 同一笔操作（双击/重试/响应丢失重发）复用同一 ID，拿到确定回执后 complete() 换新。
     */
    async confirmSave () {
      if (this.saveInFlight) return
      if (!this.workspace || !this.workspace.resultIdentity) {
        this.saveError = '缺少结果身份，无法保存'
        return
      }
      if (this.savePreviewKey && this.currentKey && this.savePreviewKey !== this.currentKey) {
        this.saveError = '整体结果已刷新，请重新打开保存确认'
        this.savePreviewVisible = false
        return
      }
      let payload
      try {
        payload = buildSaveRequest({
          operationId: this.operationSession.getKey(),
          resultIdentity: this.workspace.resultIdentity,
          targets: this.savePreviewTargets
        })
      } catch (e) {
        this.saveError = '保存请求装配失败：' + (e && e.message ? e.message : String(e))
        return
      }
      const seq = ++this.saveSeq
      const epoch = this.epoch
      const docId = this.documentId
      const sentIdentity = payload.resultIdentity
      const sentOperationId = payload.operationId
      this.saveOperationId = sentOperationId
      this.saveInFlight = true
      this.saveError = ''
      this.saveUnknown = false
      try {
        const res = await cmpApi.saveFillWorkspace(docId, payload)
        if (this.destroyed || epoch !== this.epoch || docId !== this.documentId) return
        if (!res || !res.ok) {
          // 网络错误/超时：结果待核对——同一 operationId 可重发或查询回执
          this.saveUnknown = true
          this.saveItems = []
          this.saveSummary = null
          this.saveError = '[' + readFailureLabel(res) + '] ' + ((res && res.message) || '保存结果未知')
          this.saveResultVisible = true
          return
        }
        const check = validateSaveResponse(res.data)
        if (!check.ok) {
          this.saveUnknown = true
          this.saveError = '保存回执不可用：' + check.reason
          this.saveResultVisible = true
          return
        }
        if (res.data.operationId !== sentOperationId) {
          this.saveUnknown = true
          this.saveError = '保存回执 operationId 与本次操作不符，按待核对处理'
          this.saveResultVisible = true
          return
        }
        if (!sameFillIdentity(res.data.resultIdentity, sentIdentity)) {
          this.saveUnknown = true
          this.saveError = '保存回执结果身份与本次提交不符，按待核对处理'
          this.saveResultVisible = true
          return
        }
        // 确定回执：逐项展示（不得把"请求已发出"显示为"已保存"）
        this.saveItems = res.data.items
        this.saveSummary = res.data.summary || summarizeItems(res.data.items)
        this.saveAborted = res.data.aborted || null
        this.saveResultVisible = true
        this.savePreviewVisible = false
        this.operationSession.complete()
        this.settleDrafts(res.data.items)
        // AC17：保存成功后回读整体结果，后续 expectedVersion 以回读 versionNo 为准
        await this.loadWorkspace()
      } catch (e) {
        if (this.destroyed || epoch !== this.epoch || docId !== this.documentId) return
        this.saveUnknown = true
        this.saveError = '保存请求异常：' + (e && e.message ? e.message : String(e))
        this.saveResultVisible = true
      } finally {
        if (seq === this.saveSeq) this.saveInFlight = false
      }
    },
    /** 已结算（SAVED/UNCHANGED）的草稿清除；未决（CONFLICT/FAILED/UNKNOWN）保留待调整。 */
    settleDrafts (items) {
      const keep = {}
      ;(items || []).forEach((it) => {
        if (!it || !it.propertyId) return
        if (it.status === 'CONFLICT' || it.status === 'FAILED' || it.status === 'UNKNOWN') {
          const loc = this.localAssoc[it.propertyId]
          if (loc && loc.touched === true) keep[it.propertyId] = loc
        }
      })
      this.draftsToRestore = keep
    },
    /** 响应丢失后核对：查询已存回执（契约 §5.3）。 */
    async querySaveOperation () {
      if (!this.saveOperationId || this.operationQuerying) return
      const epoch = this.epoch
      const docId = this.documentId
      this.operationQuerying = true
      try {
        const res = await cmpApi.getFillOperation(docId, this.saveOperationId)
        if (this.destroyed || epoch !== this.epoch || docId !== this.documentId) return
        if (!res || !res.ok) {
          this.saveError = '[' + readFailureLabel(res) + '] ' + ((res && res.message) || '回执查询失败')
          return
        }
        const check = validateSaveResponse(res.data)
        if (!check.ok) {
          this.saveError = '已存回执不可用：' + check.reason
          return
        }
        this.saveItems = res.data.items
        this.saveSummary = res.data.summary || summarizeItems(res.data.items)
        this.saveAborted = res.data.aborted || null
        this.saveUnknown = false
        this.saveError = ''
        this.operationSession.complete()
        this.settleDrafts(res.data.items)
        await this.loadWorkspace()
      } catch (e) {
        if (!this.destroyed && epoch === this.epoch && docId === this.documentId) {
          this.saveError = '回执查询异常：' + (e && e.message ? e.message : String(e))
        }
      } finally {
        this.operationQuerying = false
      }
    },
    itemStatusMetaOf (status) {
      return itemStatusMeta(status)
    },
    describeItem (item) {
      return describeSaveItem(item)
    },
    // ---------------- 图片资产（结果身份受控 + 共享队列） ----------------
    ensureImage (bucket, assetId, identity, epoch) {
      if (!assetId || !identity) return
      const urls = this[bucket]
      if (!urls || urls[assetId]) return
      const queue = this.queue
      if (!queue) return
      const req = queue.request(ASSET_KIND.RESULT_IDENTITY,
        { documentId: this.documentId, assetId: assetId }, identity)
      const self = this
      req.promise.then(function (blob) {
        // 写回三重核对：销毁/换代、文档、桶未换代（切换释放后旧响应不得写入）
        if (self.destroyed || epoch !== self.epoch) return
        if (self[bucket] !== urls) return
        if (!blob || typeof URL === 'undefined') return
        self.$set(urls, assetId, URL.createObjectURL(blob))
      }).catch(function () {
        // 加载失败不阻断文本预览；状态由队列记录
      })
    },
    revokeUrls (bucket) {
      const urls = this[bucket] || {}
      if (typeof URL !== 'undefined') {
        Object.keys(urls).forEach(function (k) {
          if (urls[k]) URL.revokeObjectURL(urls[k])
        })
      }
      this[bucket] = {}
    },
    // ---------------- 关闭 / 其他 ----------------
    handleClose (done) {
      const finish = function () {
        if (typeof done === 'function') done()
      }
      if (!this.hasUnsavedDrafts) {
        finish()
        return
      }
      // 关窗：未保存修改必须显式处理
      if (typeof this.$confirm === 'function') {
        this.$confirm('有未保存的填充修改，关闭后将丢失。确定关闭？', '未保存修改', { type: 'warning' })
          .then(finish)
          .catch(function () {})
      } else {
        finish()
      }
    },
    onLocateSource (locator) {
      if (!locator || !locator.page) return
      this.$emit('locate-source', locator)
    },
    notify (type, text) {
      const m = this.$message
      if (m && typeof m[type] === 'function') m[type](text)
    }
  }
}
</script>

<style scoped>
.fw-workbench { display: flex; flex-direction: column; gap: 8px; }
.fw-inline-alert { margin-top: 4px; }
.fw-summary { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.fw-summary-item b { font-size: 15px; }
.fw-summary-actions { margin-left: auto; display: flex; gap: 6px; }
.fw-draft-line { font-size: 12px; }
.fw-body { display: flex; gap: 12px; align-items: stretch; min-height: 320px; }
.fw-pane { border: 1px solid #ebeef5; border-radius: 4px; padding: 8px; min-width: 0; }
.fw-left { flex: 0 0 26%; max-width: 26%; overflow: auto; max-height: 62vh; }
.fw-middle { flex: 1 1 40%; overflow: auto; max-height: 62vh; display: flex; flex-direction: column; }
.fw-right { flex: 0 0 30%; max-width: 30%; overflow: auto; max-height: 62vh; }
.fw-pane-title { font-weight: 600; font-size: 13px; margin-bottom: 6px; }
.fw-filter { margin-bottom: 6px; }
.fw-tree-node { display: inline-flex; align-items: center; gap: 6px; }
.fw-node-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
.fw-preview { flex: 1 1 auto; overflow: auto; }
.fw-link-bar { display: flex; align-items: center; gap: 10px; padding-top: 8px; border-top: 1px dashed #ebeef5; }
.fw-chips { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-bottom: 6px; }
.fw-chip { margin-right: 2px; }
.fw-target-detail { margin-top: 8px; border-top: 1px dashed #ebeef5; padding-top: 8px; }
.fw-target-content { max-height: 30vh; overflow: auto; }
.fw-merge-line { margin: 4px 0; }
.fw-clear-bar { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.fw-clear-reason { max-width: 220px; }
.fw-save-panel { border: 1px solid #ebeef5; border-radius: 4px; padding: 8px; }
.fw-save-item { display: flex; align-items: center; gap: 8px; padding: 4px 0; border-bottom: 1px dashed #ebeef5; flex-wrap: wrap; }
.fw-save-actions { margin-top: 8px; display: flex; gap: 8px; }
.fw-summary-line { margin-bottom: 6px; }
.cmp-muted { color: #909399; font-size: 12px; }
</style>
