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
            <span class="cmp-muted">（小类历史值统计，不是合格率；V1.1 不计入大类当前覆盖）</span>
            <span v-if="progressInfo.stale > 0" class="cmp-muted">｜来源版本待核对 {{ progressInfo.stale }}</span>
          </div>
          <!-- AI 填充（TASK-CMP-AI-FILL-05）已于 V1.1 收敛到工作台：
               旧逐条入口不再向小类生成草稿，只保留归类说明与历史回查。 -->
          <div class="cmp-ai-fill">
            <el-alert
              title="AI 填充已迁移到「AI 填充（工作台）」：本入口只保留小类归类说明与历史回查，不再生成填充草稿或写入正式值"
              type="info"
              :closable="false"
              show-icon
              class="cmp-inline-alert"
            />
            <div class="cmp-ai-fill-bar">
              <el-button
                size="small"
                type="primary"
                :loading="aiFillInFlight"
                :disabled="!canStartAiFill"
                @click="startAiFill"
              >AI 填充（已迁移，不可用）</el-button>
              <el-radio-group
                v-if="aiFillPreview"
                v-model="aiFillFilter"
                size="mini"
                class="cmp-ai-fill-filter"
              >
                <el-radio-button label="all">全部</el-radio-button>
                <el-radio-button label="manual">仅待人工</el-radio-button>
              </el-radio-group>
              <el-button
                v-if="aiFillPreview"
                size="mini"
                type="text"
                @click="clearAiFill"
              >清除结果</el-button>
            </div>
            <el-alert
              v-if="aiFillNotice"
              :title="aiFillNotice"
              :type="aiFillNoticeType"
              :closable="false"
              show-icon
              class="cmp-inline-alert"
            />
            <template v-if="aiFillPreview">
              <div class="cmp-ai-fill-summary cmp-muted">
                AI 草稿 {{ aiFillCounts.AI_FILLED }}｜待人工 {{ aiFillCounts.MANUAL_REQUIRED }}｜已有保存 {{ aiFillCounts.SAVED }}｜人工草稿 {{ aiFillCounts.MANUAL_DRAFT }}（合计 {{ aiFillCounts.total }}）
                <span v-if="aiFillManualApplied > 0">｜已套用 {{ aiFillManualApplied }} 条 AI 草稿</span>
              </div>
              <div class="cmp-ai-fill-groups">
                <div v-for="g in aiFillGroupsView" :key="g.groupId" class="cmp-ai-fill-group">
                  <div class="cmp-req-group-title">{{ g.labelZh }}</div>
                  <div
                    v-for="it in g.items"
                    :key="it.propertyId"
                    class="cmp-ai-fill-item"
                    :class="'is-' + aiFillMetaOf(it).group"
                    @click="focusAiFillItem(it)"
                  >
                    <div class="cmp-req-item-head">
                      <el-tag size="mini" :type="aiFillMetaOf(it).type">{{ aiFillMetaOf(it).label }}</el-tag>
                      <span class="cmp-ai-fill-title">{{ it.labelZh }}</span>
                    </div>
                    <div v-if="it.sectionNumbers && it.sectionNumbers.length" class="cmp-ai-fill-src">
                      来源：{{ it.sectionNumbers.join('、') }}
                      <span v-if="it.sectionPages && it.sectionPages.length">（第 {{ it.sectionPages.join('、') }} 页）</span>
                    </div>
                    <div v-else-if="it.reasonLabel" class="cmp-ai-fill-src cmp-muted">
                      {{ it.reasonLabel }}<span v-if="it.reasonDetail">：{{ it.reasonDetail }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </div>

          <!-- 查询等待/失败必须如实说明；失败时保留**上次成功读取**的内容并标注，
               绝不清空成"0 已保存"或空目录（§4 / SQ14） -->
          <el-alert
            v-if="overviewNotice"
            :title="overviewNotice"
            :type="overviewNoticeType"
            :closable="false"
            show-icon
            class="cmp-inline-alert"
          />
          <div v-else v-loading="overviewLoading" class="cmp-req-groups">
            <div v-for="g in groupsView" :key="g.groupId" class="cmp-req-group">
              <div class="cmp-req-group-title">{{ g.labelZh }}</div>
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
                  <el-tag size="mini" :type="stateMetaOf(it).type">{{ stateMetaOf(it).label }}</el-tag>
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
        <span>归类说明：{{ selectedItem.labelZh }}</span>
        <el-tag size="mini" :type="stateMetaOf(selectedItem).type">{{ stateMetaOf(selectedItem).label }}</el-tag>
      </div>
      <div class="cmp-muted" style="margin-bottom: 8px">
        所属大类：{{ selectedItemGroupLabel }}（小类只解释该大类收录的内容，不单独作为写入目标）
      </div>
      <el-alert
        title="V1.1：旧逐条入口已停止写入。小类是所属大类的归类说明，仅用于历史回查；填充请使用「AI 填充（工作台）/ 整体填充结果」按大类保存。"
        type="info"
        :closable="false"
        show-icon
        class="cmp-inline-alert"
      />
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
      <!-- TASK-CMP-UX-IMPORT-02 §5.1：章节选择改为宽版双栏穿梭弹窗 -->
      <div class="cmp-field">
        <div class="cmp-field-label">文档内容</div>
        <div class="cmp-draft-summary">
          <span v-if="draftSections.length === 0" class="cmp-muted">尚未选择章节</span>
          <span v-else>
            已选 {{ draftSections.length }} 章节 / {{ draftBlockCount }} 块
            <span class="cmp-muted">（{{ draftSectionLabels }}）</span>
          </span>
        </div>
        <el-button size="small" type="primary" :disabled="!canOpenTransfer" @click="openTransferDialog">
          选择文档内容
        </el-button>
      </div>
      <div class="cmp-actions">
        <el-button size="small" type="primary" :disabled="!canPreview" @click="previewValues">预览填充值</el-button>
        <el-button size="small" type="success" :disabled="!canPreview" @click="saveValues">保存</el-button>
      </div>
      <content-transfer-dialog
        :visible.sync="transferVisible"
        :document-id="documentId"
        :property-id="selectedItem ? selectedItem.propertyId : ''"
        :property-label="selectedItem ? selectedItem.labelZh : ''"
        :section-tree="sectionTreeWithBlocks"
        :content-usage="contentUsage"
        :property-labels="propertyLabels"
        :result-identity="structureIdentity"
        :preview-handler="previewViaDialog"
        :get-preview-asset="getDialogPreviewAsset"
        :save-handler="saveViaDialog"
        :unsettled="submitUnsettled || savePending"
        :initial-sections="transferInitialSections"
        @saved="onDialogSaved"
        @conflict="onDialogConflict"
        @save-error="onDialogSaveError"
      />
      <el-alert v-if="panelError" :title="panelError" type="error" :closable="false" show-icon class="cmp-inline-alert" />
      <!-- 复核 .cir4 P1：保存已发出但结果未知——后端可能已提交，先核对历史，禁止盲目重发 -->
      <el-alert
        v-if="savePending"
        type="warning"
        :closable="false"
        show-icon
        class="cmp-inline-alert"
      >
        <template slot="title">
          <span>
            保存结果未知：请求已发出但未收到响应，服务端可能已保存为新的历史版本。
            请先核对下方「历史版本」，确认本次是否已落库后再决定是否重新保存。
          </span>
          <span v-if="savePendingDetail" class="cmp-muted">（{{ savePendingDetail }}）</span>
          <span v-if="savePendingPropertyId && savePendingPropertyId !== selectedPropertyId" class="cmp-muted">
            （未决提交属于条目 {{ savePendingPropertyId }}）
          </span>
          <div class="cmp-pending-actions">
            <el-button size="mini" @click="refreshHistoryForPending">刷新历史核对</el-button>
            <el-button size="mini" type="warning" @click="allowResubmit">已核对，允许再次保存</el-button>
          </div>
        </template>
      </el-alert>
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
          v-if="historyError && !history.length"
          :title="historyError"
          type="warning"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <!-- 失败时仍列出**上次成功读取**的历史（带时间标注），不伪装成"暂无"，也不清空已保存记录 -->
        <el-alert
          v-if="historyError && history.length"
          :title="historyError + '（下表为上次成功读取的历史版本' + (historyLoadedAt ? '，读取于 ' + formatTime(historyLoadedAt) : '') + '）'"
          type="warning"
          :closable="false"
          show-icon
          class="cmp-inline-alert"
        />
        <div v-if="!historyError && !history.length" class="cmp-muted">该条目暂无历史版本</div>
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
import { createAssetQueue, createCmpLoader, ASSET_KIND } from '@/api/cmp/assetQueue'
import { readFailureLabel } from '@/api/cmp/errors'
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
import ContentTransferDialog from './ContentTransferDialog'
import { projectSectionTree } from '@/api/cmp/sectionProjection'
import {
  buildUsageIndex,
  isUsageUsable,
  mergeSectionBlocks
} from '@/api/cmp/contentUsage'
import {
  buildPreviewPayload,
  validatePreviewResponse,
  groupPreview,
  summarize,
  filterGroups,
  isApplicable,
  identityKey,
  stateMeta
} from '@/api/cmp/aiFill'

// 正式 54 条目面板（TASK-CMP-ITEMS-01，契约 CONTRACT.md §6/§7）。
// 目录单一来源：GET /v1/requirement-catalog；状态概览：GET /v1/documents/{id}/requirement-values。
// 预览/保存只带 {propertyId, sectionIds, includeDescendants, resultIdentity}（payload.js 强制）。
export default {
  name: 'CmpRequirementPanel',
  // reload-structure：保存遇版本冲突后要求父页重载
  // locate-source：保存值/预览的来源回查，由父页打开不可变原 PDF 对应页码
  emits: ['reload-structure', 'locate-source'],
  components: { ValueItemsView, ContentTransferDialog },
  props: {
    documentId: { type: String, required: true },
    sectionTree: { type: Array, default: function () { return [] } },
    // 浏览结构时捕获的结果身份（detail.vue 用 identityFromStructure 从 structure 响应提取）
    structureIdentity: { type: Object, default: null },
    // 父页对当前身份的完整核验结论（AVAILABLE / REJECTED / UNKNOWN / null）：
    // 概览与预览都依赖服务端完整核验，结论已知不可用时无需再发长请求，直接如实说明。
    verificationState: { type: String, default: null },
    // 父页正在做完整核验（超时上限 120s）：面板显示"等待核验"，不用 10s 提前判失败
    resultLoading: { type: Boolean, default: false },
    // TASK-CMP-READ-PERFORMANCE-04 §6.2：**页面级共享资产队列**（详情页创建，面板与穿梭框复用）。
    // 不传时面板自建一个（保持既有单独使用场景可用）。
    assetQueue: { type: Object, default: null }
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
      // 上次成功读取概览的时间与任务身份（失败时显示"上次成功读取"而非当前已核对）
      overviewLoadedAt: null,
      overviewLoadedKey: null,
      historyLoadedAt: null,
      selectedPropertyId: '',
      // 复核 .cir2-CI10：勾选章节必须是**响应式**状态。此前 checkedSectionIds 是
      // 计算属性却读非响应式的 $refs.checkTree，Vue 不会因树勾选变化重算，
      // canPreview 恒为 false → 预览/保存按钮永远禁用。
      selectedSectionIds: [],
      // TASK-CMP-UX-IMPORT-02 §5.1：穿梭弹窗与草稿（草稿只在此暂存，不算持久占用）
      transferVisible: false,
      draftSections: [],
      // TASK-CMP-AI-FILL-05：AI 填充（只读预览 → 会话草稿；不写正式值）
      aiFillPreview: null,
      aiFillGroups: [],
      aiFillInFlight: false,
      aiFillFilter: 'all',
      aiFillNotice: '',
      aiFillNoticeType: 'info',
      // r15 P1：**单调递增请求代次**。文档/身份键可重复（A→B→A 会得到同一个键），
      // 因此不能用键判断"谁是当前请求"——只有代次相等才是当前请求。
      aiFillSeq: 0,
      aiFillActiveSeq: 0,
      // 发起时的上下文快照（文档 + 结果身份 + 目录版本），用于响应身份核对
      aiFillContext: null,
      // 已套用的 AI 草稿 {propertyId: [sectionIds]}（仅本会话展示，不写正式值）
      aiFillApplied: {},
      // r15/r16：人工编辑记录 {propertyId: [sectionIds]}——切换条目/文档后仍按条目恢复。
      // **作用域**：只对 aiFillDraftScopeKey 所代表的 (文档, 结果身份) 有效；
      // 换文档或换解析版本后整体清空（S2 在新结构里可能代表别的内容或不存在）。
      aiFillManualEdits: {},
      aiFillDraftScopeKey: '',
      // r19 P1：**编辑器当前选择属于哪个结果身份**。换版后旧选择即便 id 相同也不得提交。
      selectedSectionOwner: '',
      // r20：上一次结构身份的语义键（用于区分"真换版"与"同一结果重载"）
      lastStructureIdentityKey: undefined,
      // r19：换版时被作废的旧选择（用于识别同名旧值复活）
      staleSelection: null,
      // r19 P1：当前预览对应的选择快照（选择一变，旧预览即作废）
      previewOwner: null,
      // r16/r17：按条目记录"载入的 AI 建议" {propertyId: [sectionIds]}——
      // 单槽位会在浏览另一条时被覆盖，导致旧条目的基线错位（r17 P2）。
      aiFillLoaded: {},
      // r15 P2：未编辑的 AI 草稿来源（与人工编辑分开记录；重跑时**不**作为保护项提交）
      aiFillAutoDrafts: {},
      contentUsage: null,
      expandedEn: {},
      includeDescendants: false,
      previewView: null,
      previewInFlight: false,
      previewAssetUrls: {},
      previewIdentity: null,
      saveNotice: '',
      saveInFlight: false,
      // 复核 .cir4 P1：保存已发出但结果未知（响应丢失/网关不可确认）→ 待核对态，
      // 未解除前禁止再次提交，避免"已落库 + 用户重试"追加版本。
      savePending: false,
      savePendingDetail: '',
      // 未决提交归属的条目（切走后仍保留，供用户定位核对）
      savePendingPropertyId: '',
      // 保存提交操作序号：结算绑定操作本身，不绑定显示代次（.cir5 P1）
      submitSeq: 0,
      lastSubmitSeq: 0,
      lastSubmitResult: null,
      // 复核 .cir7 P1：**未结算的保存操作**（独立于条目显示状态）。
      // 存在即表示"有一笔保存已发出但尚未结算"，与之相关的保存入口/按钮一律禁用。
      submitUnsettled: false,
      submitUnsettledSeq: 0,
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
      // 复核 .cir2-CI10：必须与列表渲染走**同一份派生数据**（groupsView 已由
      // groupItems 附加 stateMeta）。此前直接读 overview.groups 的原始条目，
      // 缺 stateMeta → 模板 selectedItem.stateMeta.type 抛 TypeError，
      // 编辑器/历史卡片整个不渲染，用户无法填充任何条目。
      return this.findGroupedItem(this.groupsView, this.selectedPropertyId)
    },
    checkedSectionIds () {
      // 读响应式状态，不读 $refs（$refs 变化不触发计算属性重算）
      return this.selectedSectionIds
    },
    /** 草稿合并后的块数（按 blockId 去重，文档顺序）。 */
    draftBlockCount () {
      return mergeSectionBlocks(this.draftSections).blockIds.length
    },
    draftSectionLabels () {
      return this.draftSections.map(function (d) { return d.label }).join('、')
    },
    /** 占用索引（仅辅助灰显；最终以服务端锁内校验为准）。 */
    usageIndex () {
      return buildUsageIndex(this.contentUsage)
    },
    propertyLabels () {
      const labels = Object.create(null)
      for (const group of this.groupsView) {
        for (const item of group.items || []) {
          labels[item.propertyId] = item.labelZh
        }
      }
      return labels
    },
    usageUsable () {
      return isUsageUsable(this.contentUsage)
    },
    /**
     * 给弹窗的章节树补 directBlockIds（结构树本身只有 label/children）。
     * 从 sectionTree 递归携带，缺失时回退空数组。
     */
    sectionTreeWithBlocks () {
      // 复核 .cux3 P1-1：生产节点把章节元信息放在 raw，顶层无 directBlockIds。
      // 必须经**唯一适配入口**归一，不能只读顶层字段（否则真实章节全被当空）。
      return projectSectionTree(this.sectionTree)
    },
    /** 选中条目所属大类的名称（V1.1 归类说明）。 */
    selectedItemGroupLabel () {
      if (!this.selectedItem) return ''
      const gid = this.selectedItem.groupId
      const groups = (this.catalog && this.catalog.groups) || []
      for (let i = 0; i < groups.length; i++) {
        if (groups[i] && groups[i].groupId === gid) return groups[i].labelZh || gid
      }
      return gid || ''
    },
    /**
     * V1.1 §4.4：旧逐条入口只保留小类目录、归类说明与历史回查。     * 填充目标收敛到 9 个大类后，本入口停止生成填充草稿与写入正式值
     * （服务端对任何小类目标返回 FILL_TARGET_NOT_GROUP，这里同步禁用入口）。
     */
    legacyEntryReadOnly () {
      return true
    },
    canOpenTransfer () {
      return !this.legacyEntryReadOnly &&
        !!this.selectedItem && !!this.structureIdentity &&
        !this.catalogInvalidReason && !this.versionConflict
    },
    canPreview () {
      return !this.legacyEntryReadOnly &&
        !!this.selectedItem &&
        this.checkedSectionIds.length > 0 &&
        !this.catalogInvalidReason &&
        !this.versionConflict &&
        !!this.structureIdentity &&
        !this.previewInFlight &&
        !this.saveInFlight &&
        // 复核 .cir7 P1：未结算的保存操作在选择上禁止再次提交（按钮与入口双重拦截）
        !this.submitUnsettled &&
        // 复核 .cir4 P1：待核对态下不允许再提交（须先核对历史并显式解除）
        !this.savePending
    },
    // ---------------- AI 填充（TASK-CMP-AI-FILL-05） ----------------
    /** 当前会话的结果身份键（文档 + jobId/attemptNo/manifestSha256）。 */
    aiFillCurrentKey () {
      return identityKey(this.documentId, this.structureIdentity)
    },
    /** 发起条件：目录有效、有身份、未在途、未处于未结算/待核对态。 */
    canStartAiFill () {
      // V1.1：AI 填充已收敛到工作台（仅 9 个大类）；本入口不再生成小类草稿
      return !this.legacyEntryReadOnly &&
        !!this.catalog && !this.catalogInvalidReason &&
        !!this.structureIdentity && !this.aiFillInFlight &&
        !this.previewInFlight && !this.saveInFlight &&
        !this.submitUnsettled && !this.savePending &&
        !!this.catalog.catalogVersion
    },
    aiFillCounts () {
      return summarize(this.aiFillGroups)
    },
    aiFillGroupsView () {
      return filterGroups(this.aiFillGroups, this.aiFillFilter)
    },
    /**
     * r18/r19：当前结果身份的标识（= 草稿作用域键 文档|jobId|attemptNo|manifestSha256）。
     * 唯一实现点——草稿 owner、编辑器选择 owner、块归属判定都读这里。
     * （此前误放在 methods 中，被当作函数引用比较，导致版本戳形同虚设。）
     */
    aiFillSectionOwner () {
      return this.aiFillDraftScopeKey || ''
    },
    /** r20：身份对象的语义键（值相同即为同一结果，与对象引用无关）。 */
    identityKeyOf (identity) {
      return identityKey(this.documentId, identity)
    },
    /** r19：编辑器当前选择是否属于当前结果身份。 */
    editorSelectionCurrent () {
      return this.selectedSectionOwner === this.aiFillSectionOwner
    },
    /** 打开弹窗时要回灌的章节选择（编辑器当前选择 > 人工草稿 > AI 建议）。 */
    transferInitialSections () {
      const pid = this.selectedPropertyId
      if (!pid) return []
      // r19：只回灌属于当前结果身份的编辑器选择（换版后旧选择不回灌）
      if (this.selectedSectionIds.length > 0 && this.editorSelectionCurrent) {
        return this.selectedSectionIds.slice()
      }
      const rec = this.aiFillManualEdits && this.aiFillManualEdits[pid]
      if (rec && rec.owner === this.aiFillSectionOwner && rec.sectionIds.length > 0) {
        return rec.sectionIds.slice()
      }
      const loaded = this.aiFillLoaded && this.aiFillLoaded[pid]
      return loaded ? loaded.slice() : []
    },
    aiFillManualApplied () {
      return Object.keys(this.aiFillApplied || {}).length
    },

    // 本地预判（最终以服务端 409 为准）：浏览身份 vs 概览携带的当前身份
    staleWarning () {
      return willConflictOnSave(this.structureIdentity, this.overview && this.overview.resultIdentity)
    },
    // 注意：本批新增计算属性必须并回**同一个** computed 块——对象字面量重复键会静默
    // 覆盖前面的定义（曾导致 selectedItem/groupsView 等既有计算属性整体丢失）。
    /** 概览区提示：等待/失败/保留上次内容三类，互不覆盖。 */
    overviewNotice () {
      if (this.resultLoading) return '正在对整份结果做完整核验（最长约 120 秒），条目与进度随后刷新'
      if (this.verificationState === 'REJECTED') {
        return '结果确证不可用：不做条目读取；请按完整性提示核对后重新解析或重新核对'
      }
      if (this.verificationState === 'UNKNOWN') {
        return '结果核验未完成（网络/超时/查询失败），条目暂不读取；可点击“重新核对”'
      }
      if (!this.overviewError) return ''
      const when = this.overviewLoadedAt ? new Date(this.overviewLoadedAt).toLocaleString() : ''
      return this.overview
        ? (this.overviewError + '（下表为上次成功读取的内容' + (when ? '，读取于 ' + when : '') + '）')
        : this.overviewError
    },
    overviewNoticeType () {
      if (this.resultLoading) return 'info'
      if (this.verificationState === 'REJECTED') return 'error'
      if (!this.overviewError && !this.verificationState) return 'info'
      return 'warning'
    }
  },
  created () {
    // 优先复用父页共享队列（保证详情/面板/穿梭框合计并发 ≤ 2）
    this.queue = this.assetQueue || createAssetQueue({
      limit: 2,
      timeoutMs: 120000,
      loader: createCmpLoader(cmpApi, 120000)
    })
  },
  watch: {
    // r21 P1：**唯一**的 documentId 监听。此前这里与下方另有一个同名 watcher——
    // 对象字面量重复键会静默覆盖，后一个没有 immediate，导致首次挂载不加载目录、
    // 「AI 填充」按钮永不出现（Chrome 实测目录请求 0 次）。
    // 首次初始化（immediate）与换文档清理必须集中在这一个 handler 里。
    documentId: {
      immediate: true,
      handler (now, before) {
        if (before !== undefined && now !== before) {
          this.resetAiFillForDocumentSwitch()
        }
        this.bootstrap()
      }
    },
    verificationState (now, before) {
      // 父页核验结论变化（含确定可用）：按新身份重新读取概览/历史，旧结论不沿用
      if (now === before) return
      if (now === 'REJECTED' || now === 'UNKNOWN') {
        this.overviewError = ''
        return
      }
      this.loadOverview()
      this.loadHistory()
    },
    structureIdentity (next, prev) {
      // 结构（重）加载后：清除版本冲突锁，刷新概览
      this.versionConflict = false
      this.conflictMessage = ''
      // r20 P2：**只有语义变化才算换版**。父组件重新加载同一结果时会从响应新建
      // 身份对象（值相同、引用不同）——若按引用变化清空，人工草稿会被无谓丢弃。
      // 语义键内联计算（不依赖任何注入的方法，watcher 首次触发也安全）
      const keyOf = function (id) {
        if (!id) return ''
        return [
          this.documentId || '',
          id.jobId || '',
          id.attemptNo === undefined || id.attemptNo === null ? '' : String(id.attemptNo),
          id.manifestSha256 || ''
        ].join('|')
      }.bind(this)
      if (this.lastStructureIdentityKey === undefined) {
        this.lastStructureIdentityKey = keyOf(prev)
      }
      const nextKey = keyOf(next)
      const sameResult = this.lastStructureIdentityKey === nextKey
      this.lastStructureIdentityKey = nextKey
      if (!sameResult) {
        // TASK-CMP-AI-FILL-05：结果身份变化 → 旧 AI 结果整体作废
        this.aiFillPreview = null
        this.aiFillGroups = []
        this.aiFillApplied = {}
        this.aiFillNotice = ''
        // r16 P1：草稿作用域随结果身份变化——旧身份下的人工草稿一律作废
        this.resetAiFillDraftScope()
        // r19 P1：换版入口一并作废编辑器选择、预览与回灌
        this.invalidateSelectionForNewResult()
      }
      this.loadOverview()
    },
    // r16 P1：**真实修改入口**——用户在章节树上改选即记录人工编辑（不依赖点 AI 行）。
    selectedSectionIds () {
      // r19：只有"在换版之后发生的选择变化"才属于当前身份。
      // 换版入口先把 owner 置空（invalidateSelectionForNewResult）；此后任何
      // 值变化（用户改选 / 程序载入）才把它标为当前身份——避免同名旧值被认领。
      // 与"被换版作废的旧选择"完全相同 → 不认领为当前身份（同名旧值不得复活）
      const stale = this.staleSelection
      const current = Array.isArray(this.checkedSectionIds) ? this.checkedSectionIds : []
      const sameAsStale = !!stale && stale.propertyId === this.selectedPropertyId &&
        stale.sections.length === current.length &&
        stale.sections.every(function (sid, i) { return sid === current[i] })
      this.selectedSectionOwner = sameAsStale ? '' : this.aiFillSectionOwner
      // 只在"确实出现非空选择变化"时才清掉旧值标记——否则换版后的空选择
      // （watcher 第一跳）会提前把它消费掉，同名旧值随后就能复活。
      if (!sameAsStale && current.length > 0) this.staleSelection = null
      this.captureManualEditFromEditor()
      this.invalidatePreviewIfSelectionChanged()
    },
    // 切换条目：切走前把当前条目的选择落入记录（否则改选随 selectItem 复位而丢失）
    selectedPropertyId (next, prev) {
      if (prev && prev !== next) this.captureManualEditFromEditor(prev)
    },
  },
  beforeDestroy () {
    this.itemFlight.cancelAll()
    this.sessionFlight.cancelAll()
    this.revokePanelObjectUrls()
  },
  methods: {
    /** r21：换文档时的清理（由唯一 documentId watcher 在非首次时调用）。 */
    resetAiFillForDocumentSwitch () {
      // TASK-CMP-AI-FILL-05：切换文档 → 旧 AI 结果与在途标志全部作废
      // r16 P1：草稿跨文档绝不复用（章节 ID 在另一文档里无意义）
      this.resetAiFillDraftScope()
      this.invalidateSelectionForNewResult()
      this.aiFillPreview = null
      this.aiFillGroups = []
      this.aiFillApplied = {}
      this.aiFillNotice = ''
      this.aiFillInFlight = false
      this.aiFillRequestKey = ''
    },
    hasHistoryOnly,
    /** 当前身份作用域键：概览"上次成功读取"只在同一作用域内有效。 */
    identityScopeKey () {
      const id = this.structureIdentity || {}
      return [this.documentId, id.jobId || '-', id.attemptNo === undefined ? '-' : id.attemptNo,
        id.manifestSha256 || '-'].join('|')
    },
    /** 条目状态元数据；缺失时回退为中性标签，绝不让模板抛错导致整卡不渲染。 */
    stateMetaOf (item) {
      const meta = item && item.stateMeta
      if (meta && meta.type && meta.label) return meta
      return { type: 'info', label: (item && item.state) || '未知' }
    },
    /** 在已派生（含 stateMeta）的分组中定位条目；找不到返回 null。 */
    findGroupedItem (groups, propertyId) {
      if (!propertyId) return null
      for (let i = 0; i < (groups || []).length; i++) {
        const items = groups[i].items || []
        for (let j = 0; j < items.length; j++) {
          if (items[j].propertyId === propertyId) return items[j]
        }
      }
      return null
    },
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
      // 整页重载/换文档：待核对态随文档上下文一起重置
      this.savePending = false
      this.savePendingDetail = ''
      this.savePendingPropertyId = ''
      // 复核 .cir7 P1：重载会丢弃全部在途请求，此时才允许清"未结算"守卫
      this.submitUnsettled = false
      this.submitUnsettledSeq = 0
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
    /** 概览与历史在查询失败后保留上次成功内容，并显式标注"上次成功读取于 …"。 */
    async loadOverview () {
      if (!this.documentId) return
      // 当前身份已被父页确证拒绝/未知：不发长请求，直接如实说明原因
      if (this.verificationState === 'REJECTED' || this.verificationState === 'UNKNOWN') return
      const token = this.sessionFlight.begin()
      this.overviewLoading = true
      try {
        const res = await cmpApi.getRequirementValues(this.documentId)
        if (!this.sessionFlight.isCurrent(token)) return
        if (res.ok) {
          this.overview = res.data || null
          this.overviewError = ''
          this.overviewLoadedAt = Date.now()
          this.overviewLoadedKey = this.identityScopeKey()
          // r15 P2：正式概览回读后，用它合并 AI 汇总与结果行——
          // 已保存条目移入"已有保存"并移除旧 AI 草稿（AI 汇总不得比正式概览滞后）
          this.mergeOverviewIntoAiFill()
        } else {
          const label = readFailureLabel(res)
          this.overviewError = '[' + label + '] ' + res.message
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
      // 复核 .cir7 P1：saveInFlight 是**显示层**标志，切条目可以复位；
      // 但"有未结算的保存操作"另由 submitUnsettled 记录，**不得**随切条目清除。
      // 未结算前（首笔仍在途）保存入口与按钮都必须拦截，否则切走再切回可发同内容第二笔。
      this.saveInFlight = false
      // 复核 .cir4 P1：待核对态**不随切条目自动清除**——它描述的是"这次提交是否已落库"，
      // 在用户核对或显式解除前一直有效，避免绕开保护再点保存。仅在 bootstrap 重置。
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
      this.selectedSectionIds = []
      this.includeDescendants = false
      this.previewView = null
      this.saveNotice = ''
      this.panelError = ''
      this.historyView = null
      this.historyError = ''
      // §5.1：切换条目释放草稿（草稿不算持久占用），并关闭弹窗
      this.draftSections = []
      this.transferVisible = false
      this.loadHistory()
    },
    /**
     * 打开穿梭弹窗（TASK-CMP-UX-IMPORT-02 §5.1）：先刷新占用状态。
     * 草稿每次打开重置；关闭只释放草稿，不创建占用、不生成版本。
     */
    async openTransferDialog () {
      if (!this.canOpenTransfer) return
      this.panelError = ''
      this.draftSections = []
      this.transferVisible = true
      await this.loadContentUsage()
    },
    // ---------------- AI 填充（TASK-CMP-AI-FILL-05） ----------------
    /**
     * 发起 AI 填充预览（只读）：服务端建两棵树并配对，前端只展示与套用草稿。
     *
     * 防重复点击：in-flight 标志 + 按钮禁用；迟到响应守卫：发起时记录
     * (documentId, jobId, attemptNo, manifestSha256)，响应回来若会话身份已变
     * （切文档/换结果）即丢弃——绝不把旧响应写进新页面或另一文档。
     */
    async startAiFill () {
      if (!this.canStartAiFill) return
      // r15 P1：每次发起都领取新代次；只有代次仍是当前值时才允许落地
      this.aiFillSeq += 1
      const seq = this.aiFillSeq
      this.aiFillActiveSeq = seq
      const context = {
        documentId: this.documentId,
        identityKey: this.aiFillCurrentKey,
        catalogVersion: (this.catalog && this.catalog.catalogVersion) || ''
      }
      this.aiFillContext = context
      this.aiFillInFlight = true
      this.aiFillNotice = ''
      this.aiFillNoticeType = 'info'
      const isCurrent = () => seq === this.aiFillActiveSeq &&
        this.aiFillContext === context &&
        this.documentId === context.documentId &&
        this.aiFillCurrentKey === context.identityKey &&
        ((this.catalog && this.catalog.catalogVersion) || '') === context.catalogVersion
      try {
        const payload = buildPreviewPayload({
          catalogVersion: context.catalogVersion,
          resultIdentity: this.structureIdentity,
          manualDrafts: this.currentManualDrafts()
        })
        const res = await cmpApi.previewAiFill(this.documentId, payload)
        if (!isCurrent()) return          // 过期请求：不写任何状态（含在途标志）
        if (!res || !res.ok) {
          // r21 P2：重跑失败**保留上一批可用草稿与操作入口**，只提示本次失败
          this.aiFillNotice = (readFailureLabel(res && res.error) || 'AI 填充未生成') +
            (this.aiFillPreview ? '（已保留上一次的结果，可继续操作）' : '')
          this.aiFillNoticeType = 'warning'
          return
        }
        // r15 P1：响应自身的结果身份/目录版本必须与发起时一致，否则不接受
        const mismatch = this.aiFillResponseMismatch(res.data, context)
        if (mismatch) {
          // r21 P2：同失败语义——保留上一批结果
          this.aiFillNotice = 'AI 填充结果与当前页面不一致：' + mismatch +
            '（本次结果已丢弃' + (this.aiFillPreview ? '，已保留上一次的结果' : '') + '）'
          this.aiFillNoticeType = 'warning'
          return
        }
        const check = validatePreviewResponse(res.data, this.catalog && this.catalog.itemCount)
        if (!check.ok) {
          // r21 P2：结构不可用同样保留上一批
          this.aiFillNotice = 'AI 填充结果不可用：' + check.reason +
            (this.aiFillPreview ? '（已保留上一次的结果，可继续操作）' : '')
          this.aiFillNoticeType = 'warning'
          return
        }
        this.aiFillPreview = res.data
        this.aiFillGroups = groupPreview(this.catalog, res.data)
        this.applyAiFillDrafts(res.data)
        // r18 P2：重跑后编辑器须与列表一致——当前条目若展示 AI 建议，
        // 编辑器同步为该建议值（预览/保存取自编辑器，不一致会写错内容）。
        this.syncEditorToCurrentAiItem()
        const counts = summarize(this.aiFillGroups)
        this.aiFillNotice = 'AI 填充完成：草稿 ' + counts.AI_FILLED + ' 条，待人工 ' +
          counts.MANUAL_REQUIRED + ' 条（未写入正式值，保存仍需逐条确认）'
        this.aiFillNoticeType = 'success'
      } catch (e) {
        if (!isCurrent()) return
        // r21 P2：异常同样保留上一批草稿
        this.aiFillNotice = 'AI 填充本次未生成（可重试或继续人工）' +
          (this.aiFillPreview ? '；已保留上一次的结果' : '')
        this.aiFillNoticeType = 'warning'
      } finally {
        // 只有当前代次才复位在途标志（过期请求不得提前清掉新请求的标记）
        if (seq === this.aiFillActiveSeq) {
          this.aiFillInFlight = false
          this.aiFillContext = null
        }
      }
    },
    /** 响应与发起上下文不一致时返回原因（结果身份 / 目录版本）。 */
    aiFillResponseMismatch (data, context) {
      if (!data) return '响应为空'
      const rid = data.resultIdentity || {}
      const wantId = (this.structureIdentity || {})
      const gotKey = identityKey(context.documentId, {
        jobId: rid.jobId,
        attemptNo: rid.attemptNo,
        manifestSha256: rid.manifestSha256
      })
      if (gotKey !== identityKey(context.documentId, wantId)) return '结果身份不符'
      if (data.catalogVersion && data.catalogVersion !== context.catalogVersion) {
        return '目录版本不符'
      }
      return ''
    },
    /**
     * r18 P2：把编辑器同步为"当前条目在最新 AI 结果里的值"。
     * 已有真实人工修改的条目保持人工值；其余同步为 AI 建议（或清空）。
     */
    syncEditorToCurrentAiItem () {
      const pid = this.selectedPropertyId
      if (!pid) return
      const rec = this.aiFillManualEdits && this.aiFillManualEdits[pid]
      if (rec && rec.owner === this.aiFillSectionOwner && rec.sectionIds.length > 0) {
        this.selectedSectionIds = rec.sectionIds.slice()
        return
      }
      const fresh = this.findAiFillItem(pid)
      if (fresh && isApplicable(fresh)) {
        this.setAiFillLoaded(pid, fresh.sectionIds)
        this.selectedSectionIds = fresh.sectionIds.slice()
      } else {
        this.clearAiFillLoaded(pid)
        this.selectedSectionIds = []
      }
    },
    /** 在最新 AI 结果里按 propertyId 查条目。 */
    findAiFillItem (pid) {
      let hit = null
      ;(this.aiFillGroups || []).forEach(function (g) {
        (g.items || []).forEach(function (it) {
          if (it.propertyId === pid) hit = it
        })
      })
      return hit
    },
    /**
     * 用正式概览（权威回读）合并 AI 结果：SAVED/待核对的条目以概览为准，
     * 从 AI 草稿中移除，并从汇总计数里改记为"已有保存"。
     */
    mergeOverviewIntoAiFill () {
      if (!this.aiFillPreview || !this.overview) return
      const saved = {}
      ;((this.overview.groups) || []).forEach(function (g) {
        (g.items || []).forEach(function (it) {
          if (it.state === 'SAVED' || it.state === 'SOURCE_VERSION_STALE') {
            saved[it.propertyId] = it.state
          }
        })
      }, this)
      if (Object.keys(saved).length === 0) return
      const applied = {}
      Object.keys(this.aiFillApplied || {}).forEach(function (pid) {
        if (!saved[pid]) applied[pid] = this.aiFillApplied[pid].slice()
      }, this)
      this.aiFillApplied = applied
      const groups = this.aiFillGroups.map(function (g) {
        return Object.assign({}, g, {
          items: (g.items || []).map(function (it) {
            if (!saved[it.propertyId]) return it
            return Object.assign({}, it, {
              state: 'SAVED',
              stateMeta: stateMeta('SAVED'),
              reasonCode: '',
              reasonLayer: 'CMP_VERIFIED',
              reasonLabel: '',
              reasonDetail: ''
            })
          })
        })
      })
      this.aiFillGroups = groups
    },
    /** 当前会话内的人工草稿选择（保护优先：这些条目不被 AI 覆盖，由服务端判定）。 */
    currentManualDrafts () {
      // r15/r16：只有**人工编辑过**的选择才作为保护项提交：
      //   - 未编辑的 AI 草稿（含"只打开未改选"）→ 不提交，重跑时允许服务端重新匹配；
      //   - 草稿作用域必须与当前 (文档, 结果身份) 一致，跨文档/跨版本一律不提交。
      const out = {}
      if (!this.aiFillDraftInCurrentScope()) return out
      Object.keys(this.aiFillManualEdits || {}).forEach(function (pid) {
        const rec = this.aiFillManualEdits[pid]
        // r18：既有人工草稿必须**属于当前结果身份**才提交（ID 相同也不跨版本复用）
        if (!rec || rec.owner !== this.aiFillSectionOwner) return
        const secs = this.filterSectionsOfCurrentResult(rec.sectionIds)
        if (secs.length > 0) out[pid] = secs
      }, this)
      const pid = this.selectedPropertyId
      if (pid && this.checkedSectionIds.length > 0 &&
          this.selectedSectionOwner === this.aiFillSectionOwner &&
          this.isManualDeviation(pid, this.checkedSectionIds)) {
        const secs = this.filterSectionsOfCurrentResult(this.checkedSectionIds)
        if (secs.length > 0) out[pid] = secs
      }
      return out
    },
    /** 草稿作用域是否仍属当前文档与结果身份。 */
    aiFillDraftInCurrentScope () {
      return this.aiFillDraftScopeKey === this.aiFillCurrentKey
    },
    /**
     * r18：章节 ID 到"所属结果身份"的映射。S1 在新旧解析结果里可能存在但代表
     * 不同内容——仅按 ID 过滤无法识别这种换版，必须同时核对产生该草稿的身份。
     */
    /** 记录某条目"载入的 AI 建议"（基线）；人工修改判定以此为准。 */
    setAiFillLoaded (pid, sectionIds) {
      if (!pid) return
      const next = Object.assign({}, this.aiFillLoaded || {})
      next[pid] = Array.isArray(sectionIds) ? sectionIds.slice() : []
      this.aiFillLoaded = next
    },
    clearAiFillLoaded (pid) {
      const next = Object.assign({}, this.aiFillLoaded || {})
      delete next[pid]
      this.aiFillLoaded = next
    },
    /**
     * r17 P1：按**当前解析结果**过滤章节 ID——换文档/换版本后，旧 ID 绝不再进入请求。
     * （服务端会拒绝未知章节，但客户端不应先把脏数据发出去。）
     */
    filterSectionsOfCurrentResult (sectionIds) {
      const valid = {}
      ;(this.sectionTreeWithBlocks || []).forEach(function walk (n) {
        if (!n) return
        if (n && n.id) valid[n.id] = true
        ;(n.children || []).forEach(walk)
      })
      return (Array.isArray(sectionIds) ? sectionIds : []).filter(function (sid) {
        return valid[sid] === true
      })
    },
    /** 当前编辑器值是否偏离"载入的 AI 建议"（偏离 = 人工修改）。 */
    isManualDeviation (pid, sectionIds) {
      const loadedMap = this.aiFillLoaded || {}
      const b0 = loadedMap[pid]
      if (!b0) return true                    // 没有载入基线 → 视为人工选择
      const a = Array.isArray(sectionIds) ? sectionIds : []
      const b = Array.isArray(b0) ? b0 : []
      if (a.length !== b.length) return true
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return true
      }
      return false
    },
    /**
     * r16 P1：从**真实修改入口**记录人工选择（watcher 调用，不依赖点 AI 行）。
     * 只记录偏离 AI 建议的选择；与载入建议相同 → 视为"未编辑"，并撤掉旧记录。
     */
    captureManualEditFromEditor (pidArg) {
      // 只处理**当前条目**的编辑器选择。切条目时传给 watcher 的 prev 已经离开编辑器，
      // 此时 selectedSectionIds 属于新条目——绝不能拿它当 prev 的选择
      // （否则"先看 A 的 S2 再看 B 的 S1"会把 S2 记成 B 的人工草稿）。
      const pid = pidArg || this.selectedPropertyId
      if (!pid) return
      if (pid !== this.selectedPropertyId) return      // prev 条目：无当前选区可采
      // r19：选择本身必须属于当前结果身份（换版后同名旧值不得认领为人工草稿）
      if (this.selectedSectionOwner !== this.aiFillSectionOwner) return
      if (!this.aiFillDraftInCurrentScope()) return
      const secs = this.checkedSectionIds || []
      if (secs.length === 0) return                    // 清空不记为草稿
      const next = Object.assign({}, this.aiFillManualEdits || {})
      if (this.isManualDeviation(pid, secs)) {
        next[pid] = { sectionIds: secs.slice(), owner: this.aiFillSectionOwner }
      } else {
        delete next[pid]                               // 仍等于 AI 建议 → 不是人工草稿
      }
      this.aiFillManualEdits = next
    },
    /**
     * r19 P1：换结果身份/换文档时作废"与旧结果绑定的一切"——
     * 编辑器选择（含选中章节）、已展示的预览与预览资产。
     * 只动展示与选择，不触碰正式值与已保存历史。
     */
    invalidateSelectionForNewResult () {
      // r19：清空选择的同时记住"被作废的旧选择"，下一次出现**完全相同**的
      // 选择值时（例如旧值被同名 id 重新带进来）不得认领为新身份的选择。
      this.staleSelection = {
        propertyId: this.selectedPropertyId,
        sections: (this.selectedSectionIds || []).slice()
      }
      this.selectedSectionIds = []
      this.selectedSectionOwner = ''
      this.previewView = null
      this.previewOwner = null
      this.previewIdentity = null
      this.revokePanelObjectUrls()
      this.previewInFlight = false
    },
    /** r16 P1：清空草稿作用域（换文档/换结果身份时调用）。 */
    resetAiFillDraftScope () {
      this.aiFillManualEdits = {}
      this.aiFillLoaded = {}
      this.aiFillDraftScopeKey = this.aiFillCurrentKey
    },
    /**
     * 套用 AI 草稿到会话（不动正式值）。
     * 只接受 isApplicable 的条目（AI_FILLED 且有来源）；保存/人工草稿/待人工一律不套用，
     * 避免覆盖已有正式值与人工编辑。
     */
    applyAiFillDrafts (preview) {
      const entries = (preview && preview.entries) || []
      const applied = {}
      const auto = {}
      entries.forEach(function (e) {
        if (isApplicable(e)) {
          applied[e.propertyId] = e.sectionIds.slice()
          auto[e.propertyId] = e.sectionIds.slice()   // 标记"未编辑的 AI 草稿"
        }
      })
      this.aiFillApplied = applied
      this.aiFillAutoDrafts = auto
      // 人工编辑记录保留：已被用户改过的条目，其人工选择优先于新 AI 结论
      const merged = {}
      Object.keys(this.aiFillManualEdits || {}).forEach(function (pid) {
        const rec = this.aiFillManualEdits[pid]
        if (rec && Array.isArray(rec.sectionIds)) merged[pid] = rec
      }, this)
      this.aiFillManualEdits = merged
    },
    /** 点选 AI 结果条目：切到该条目并把它的 AI 草稿放进当前编辑器（仍须用户预览/保存）。 */
    focusAiFillItem (item) {
      if (!item) return
      const pid = item.propertyId
      const samePid = this.selectedPropertyId === pid
      // 记录人工选择只有**一个执行点**：selectedSectionIds / selectedPropertyId 的 watcher。
      // 此处不再重复记录（双重记录会让"入口失效应"被掩盖）。
      if (!this.aiFillDraftInCurrentScope()) this.resetAiFillDraftScope()
      if (!samePid) {
        const target = this.findGroupedItem(this.groupsView, pid)
        if (target) this.selectItem(target)
      }
      const rec = this.aiFillManualEdits && this.aiFillManualEdits[pid]
      const keep = rec && rec.owner === this.aiFillSectionOwner ? rec.sectionIds : null
      if (keep && keep.length > 0) {
        // r18：恢复人工值，但**不得**把基线改成人工值——否则 watcher 会认为
        // "等于载入建议"而把这条人工草稿撤掉（复核 P1-b）。
        this.selectedSectionIds = keep.slice()
        this.syncDraftFromSelection(pid, keep)
      } else if (isApplicable(item)) {
        // r16 P2：载入的是 **AI 建议**（不是人工草稿）——只打开未改选不进入保护项
        this.setAiFillLoaded(pid, item.sectionIds)
        this.selectedSectionIds = item.sectionIds.slice()
        this.syncDraftFromSelection(pid, item.sectionIds)
      } else if (!samePid) {
        this.clearAiFillLoaded(pid)
        this.selectedSectionIds = []
      }
    },
    /**
     * r22/T5：把"编辑器当前选中的章节"同步到草稿展示（draftSections）。
     * focusAiFillItem 只设置了 selectedSectionIds；若不回填，用户会看到
     * "尚未选择章节"却又能预览——AI 带入了什么不可见（T5 实测缺陷）。
     */
    syncDraftFromSelection (pid, sectionIds) {
      if (!pid || !Array.isArray(sectionIds) || sectionIds.length === 0) {
        this.draftSections = []
        return
      }
      const self = this
      const rows = []
      const seen = {}
      sectionIds.forEach(function (sid) {
        if (seen[sid]) return
        seen[sid] = true
        const node = self.findSectionInTree(sid)
        rows.push({
          id: sid,
          label: node ? (node.label || node.title || sid) : sid,
          order: node && typeof node.order === 'number' ? node.order : 0,
          includeDescendants: false
        })
      })
      this.draftSections = rows
    },
    /** 在当前章节树里按 sectionId 查找（用于草稿展示的标签）。 */
    findSectionInTree (sid, nodes) {
      const list = nodes || this.sectionTreeWithBlocks || []
      for (let i = 0; i < list.length; i++) {
        const n = list[i]
        if (n && n.id === sid) return n
        const hit = this.findSectionInTree(sid, n && n.children)
        if (hit) return hit
      }
      return null
    },
    /** 记录人工编辑（用于切走再回来后恢复，并作为重跑时的保护项）。 */
    setManualEdit (pid, sectionIds) {
      if (!pid) return
      if (!this.aiFillDraftInCurrentScope()) this.resetAiFillDraftScope()
      const next = Object.assign({}, this.aiFillManualEdits || {})
      if (Array.isArray(sectionIds) && sectionIds.length > 0) {
        next[pid] = { sectionIds: sectionIds.slice(), owner: this.aiFillSectionOwner }
      } else {
        delete next[pid]
      }
      this.aiFillManualEdits = next
    },
    /**
     * r17 P1：把弹窗提交的章节集合记为人工草稿（弹窗关闭后仍生效）。
     * 只记当前条目；与载入建议相同则撤销记录。
     */
    recordManualFromPayload (payload) {
      const pid = (payload && payload.propertyId) || this.selectedPropertyId
      if (!pid) return
      if (!this.aiFillDraftInCurrentScope()) return
      const secs = this.filterSectionsOfCurrentResult(payload && payload.sectionIds)
      if (secs.length === 0) return
      const next = Object.assign({}, this.aiFillManualEdits || {})
      if (this.isManualDeviation(pid, secs)) {
        next[pid] = { sectionIds: secs.slice(), owner: this.aiFillSectionOwner }
      } else {
        delete next[pid]
      }
      this.aiFillManualEdits = next
      // 编辑器同步（弹窗确认后，回查/预览以同一选择为准）
      if (this.selectedPropertyId === pid) {
        this.selectedSectionIds = secs.slice()
      }
    },
    /** AI 结果条目的展示元信息（模板不得直接解引用 it.stateMeta，CI10 约束）。 */
    aiFillMetaOf (item) {
      if (item && item.stateMeta) return item.stateMeta
      return stateMeta(item && item.state)
    },
    /** 清除 AI 结果（不触碰已保存数据与用户手动编辑的章节选择）。 */
    clearAiFill () {
      this.aiFillPreview = null
      this.aiFillGroups = []
      this.aiFillApplied = {}
      this.aiFillLoaded = {}
      this.aiFillFilter = 'all'
      this.aiFillNotice = ''
    },

    /** 拉取占用（只读接口）；失败时置为不可用，弹窗据此禁用"加入"。 */
    async loadContentUsage () {
      try {
        const res = await cmpApi.getContentUsage(this.documentId)
        this.contentUsage = res && res.ok ? res.data : { verifiable: false, blocks: [] }
      } catch (e) {
        this.contentUsage = { verifiable: false, blocks: [] }
      }
    },
    /** 弹窗内预览：沿用与服务端一致的装配与身份校验。 */
    previewViaDialog (payload) {
      // r17 P1：弹窗里选定的章节即人工草稿——与编辑器同口径记录（只记偏离 AI 建议的）。
      this.recordManualFromPayload(payload)
      return cmpApi.previewPropertyValues(this.documentId, payload)
    },
    /** 按结果身份读取预览图（.cux3 P2-1）：绝不退回最新资产。 */
    getDialogPreviewAsset (assetId, identity) {
      // TASK-CMP-READ-PERFORMANCE-04 §6.2：穿梭弹窗的预览图也走**页面共享队列**。
      // 原先这里直接调 cmpApi 并发发出，弹窗一开就与面板/详情叠加，突破合计并发 2。
      const req = this.queue.request(ASSET_KIND.RESULT_IDENTITY,
        { documentId: this.documentId, assetId: assetId }, identity)
      return req.promise.then(function (blob) { return { ok: true, data: blob } },
        function (err) { return { ok: false, code: (err && err.code) || 'READ_FAILED', message: (err && err.message) || '' } })
    },
    /**
     * 弹窗内保存：把请求交给既有的未结算/未知保护路径，
     * **不**在弹窗里另建一套判定（避免预览失败误标保存未知）。
     */
    async saveViaDialog (payload) {
      if (this.submitUnsettled || this.savePending) {
        return { ok: false, kind: 'LOCAL_GUARD', message: '上一笔保存尚未结算，请先确认结果' }
      }
      this.saveInFlight = true
      const op = {
        seq: ++this.submitSeq,
        propertyId: payload.propertyId,
        documentId: this.documentId,
        settled: false
      }
      this.lastSubmitSeq = op.seq
      this.submitUnsettled = true
      this.submitUnsettledSeq = op.seq
      let res
      try {
        res = await cmpApi.savePropertyValues(this.documentId, payload)
      } catch (e) {
        res = { ok: false, kind: 'EXCEPTION', message: '保存异常：' + e.message, httpStatus: 0 }
      }
      this.settleSubmit(op, res)
      this.saveInFlight = false
      return res
    },
    /** 保存成功：清草稿、刷新占用/概览/历史。 */
    onDialogSaved () {
      this.draftSections = []
      this.selectedSectionIds = []
      this.loadOverview()
      this.loadHistory()
      this.loadContentUsage()
    },
    /** 服务端占用冲突：刷新占用状态，保留草稿供用户调整。 */
    onDialogConflict () {
      this.panelError = '所选内容已被其他条目使用，已刷新可选状态，请调整后重试'
      this.loadContentUsage()
      this.loadOverview()
    },
    /** 其他保存错误（版本冲突/未知提交）交由既有语义处理。 */
    onDialogSaveError (res) {
      this.handleWriteError(res)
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
      } else if (this.isUnknownSubmitResult(res)) {
        // 复核 .cir4 P1：拿不到响应 ≠ 没保存。进入待核对态，禁止盲目重发。
        this.enterSaveUnknown('[' + res.kind + '] ' + res.message)
      } else {
        this.panelError = '[' + res.kind + '] ' + res.message
      }
    },
    /**
     * r19 P1：选择一旦变化，旧预览就不再代表"即将保存的内容"——必须作废。
     * 比较 (条目, 章节, 含子章节) 三元组；不同则清空预览与资产。
     */
    /** r20：当前预览上下文快照（发起请求时取一次）。 */
    previewSnapshot () {
      return {
        documentId: this.documentId,
        identityKey: this.aiFillCurrentKey,
        propertyId: this.selectedPropertyId,
        includeDescendants: this.includeDescendants === true,
        sections: (this.checkedSectionIds || []).slice()
      }
    },
    /** r20：响应到达时核对快照是否仍是当前上下文（文档/身份/条目/章节/含子章节）。 */
    previewSnapshotStillCurrent (snap) {
      if (!snap) return false
      if (this.documentId !== snap.documentId) return false
      if (this.aiFillCurrentKey !== snap.identityKey) return false
      if (this.selectedPropertyId !== snap.propertyId) return false
      if ((this.includeDescendants === true) !== snap.includeDescendants) return false
      const cur = this.checkedSectionIds || []
      if (cur.length !== snap.sections.length) return false
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] !== snap.sections[i]) return false
      }
      return true
    },
    invalidatePreviewIfSelectionChanged () {
      const owner = this.previewOwner
      if (!owner || !this.previewView) return
      const same = (owner.identityKey === undefined || owner.identityKey === this.aiFillCurrentKey) &&
        owner.propertyId === this.selectedPropertyId &&
        owner.includeDescendants === this.includeDescendants &&
        owner.sections.length === this.checkedSectionIds.length &&
        owner.sections.every(function (sid, i) { return sid === this.checkedSectionIds[i] }, this)
      if (!same) {
        this.previewView = null
        this.previewOwner = null
        this.previewIdentity = null
        this.revokePanelObjectUrls()
      }
    },
    async previewValues () {
      if (!this.canPreview) return
      const token = this.itemFlight.begin()
      this.previewInFlight = true
      this.panelError = ''
      // r20 P1：**发起时固定上下文**（文档 + 结果身份 + 条目 + 章节 + 含子章节）。
      // 迟到响应若与当前上下文不符，一律丢弃——不得把旧内容写回可见预览。
      const snapshot = this.previewSnapshot()
      try {
        const res = await cmpApi.previewPropertyValues(this.documentId, this.buildFormalPayload())
        if (!this.itemFlight.isCurrent(token)) return
        if (!this.previewSnapshotStillCurrent(snapshot)) {
          // 换版/改选/切条目后返回：丢弃正文与错误，保持当前（可能已清空的）预览
          return
        }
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
          // r19/r20：记录本次预览对应的上下文（来自发起时的快照，不读当前编辑器）
          this.previewOwner = {
            propertyId: snapshot.propertyId,
            includeDescendants: snapshot.includeDescendants,
            sections: snapshot.sections.slice(),
            identityKey: snapshot.identityKey
          }
          this.loadPreviewImages(items, snapshot)
        } else {
          this.handlePreviewError(res)
        }
      } catch (e) {
        if (this.itemFlight.isCurrent(token) && this.previewSnapshotStillCurrent(snapshot)) {
          this.panelError = '预览异常：' + e.message
        }
      } finally {
        this.itemFlight.end(token)
        if (this.itemFlight.isCurrent(token)) this.previewInFlight = false
      }
    },
    /**
     * 复核 .cir5 P2-1：预览是**只读装配**，不产生任何保存/数据库提交。
     * 因此网络失败绝不能复用 handleWriteError 的"提交结果未知"分支——那会
     * 谎称"可能已保存为新版本"并锁住按钮。这里只按"预览失败/无法读取结果"提示，
     * 允许用户直接再次预览；版本冲突仍走共享锁定（与服务端结果状态一致）。
     */
    handlePreviewError (res) {
      if (res && res.code === 'RESULT_VERSION_CONFLICT') {
        this.handleWriteError(res)
        return
      }
      this.panelError = '预览失败，无法读取结果：[' + (res.kind || 'UNKNOWN') + '] ' + (res.message || '')
    },
    async saveValues () {
      // 复核 .cir7 P1：入口必须先看"是否有未结算的保存操作"——该状态不随切条目清除，
      // 因此首笔仍在途时（哪怕已经切走再切回）都不能再发第二笔同内容请求。
      if (this.submitUnsettled || this.savePending || !this.canPreview) return
      const token = this.itemFlight.begin()
      this.saveInFlight = true
      this.panelError = ''
      this.saveNotice = ''
      // 复核 .cir5 P1：写请求一旦发出，**是否已提交不随显示条目变化而遗忘**。
      // 提交时记录本次操作上下文；响应无论多晚到达都要结算这次操作，
      // 不能因为 itemFlight 换代（切条目 cancelAll）就丢弃——读请求可以丢弃过期响应，
      // 已经发送的写请求不行，否则切回后能绕过"结果未知"保护重复提交。
      const op = {
        seq: ++this.submitSeq,
        propertyId: this.selectedItem ? this.selectedItem.propertyId : this.selectedPropertyId,
        documentId: this.documentId,
        settled: false
      }
      this.lastSubmitSeq = op.seq
      this.submitUnsettled = true
      this.submitUnsettledSeq = op.seq
      try {
        const res = await cmpApi.savePropertyValues(this.documentId, this.buildFormalPayload())
        // 先结算操作本身（与显示代次无关）
        this.settleSubmit(op, res)
      } catch (e) {
        this.settleSubmit(op, { ok: false, kind: 'EXCEPTION', message: '保存异常：' + e.message, httpStatus: 0 })
      } finally {
        this.itemFlight.end(token)
        if (this.itemFlight.isCurrent(token)) this.saveInFlight = false
      }
    },
    /**
     * 结算一次保存提交。复核 .cir5 P1：
     *  - **成功**：即便用户已切走（响应过期），也只记录"该次提交已成功"，不回写新条目正文；
     *  - **结果未知**：同样必须建立待核对保护（与当前显示哪个条目无关）；
     *  - 只有当前仍停留在提交时的条目，才更新正文/提示/刷新历史。
     */
    settleSubmit (op, res) {
      if (!op || op.settled) return
      op.settled = true
      // 复核 .cir7 P1：操作实际结算（拿到响应或异常）后才解除"未结算"守卫；
      // 若结算为"结果未知"，随后由 enterSaveUnknown 转入 savePending 继续保护。
      if (this.submitUnsettledSeq === op.seq) {
        this.submitUnsettled = false
      }
      const stillOnItem = this.selectedPropertyId === op.propertyId
      if (res && res.ok) {
        this.lastSubmitResult = {
          seq: op.seq,
          propertyId: op.propertyId,
          ok: true,
          versionNo: res.data && res.data.versionNo,
          valueSha256: res.data && res.data.valueSha256
        }
        if (stillOnItem) {
          const versionNo = res.data && res.data.versionNo
          const sha = res.data && res.data.valueSha256
          this.saveNotice = '已保存 versionNo=' + (versionNo != null ? versionNo : '-') +
            (sha ? '，valueSha256=' + sha : '')
          // 契约 §7：保存后刷新概览与该条目历史
          this.loadOverview()
          this.loadHistory()
        } else {
          // 已切走：不回写新条目正文，只刷新概览并明确告知上一条目的保存已成功
          this.loadOverview()
          this.saveNotice = '上一个条目已保存成功（versionNo=' +
            (res.data && res.data.versionNo != null ? res.data.versionNo : '-') + '）'
        }
        return
      }
      // ---- 失败分支：先判断是不是"提交结果未知"
      const versionConflict = res && res.code === 'RESULT_VERSION_CONFLICT'
      if (!versionConflict && this.isUnknownSubmitResult(res)) {
        this.enterSaveUnknown('[' + (res.kind || 'UNKNOWN') + '] ' + (res.message || ''), op)
        return
      }
      // 明确失败（含版本冲突）：只在仍停留该条目时提示
      if (stillOnItem) {
        this.handleWriteError(res)
      } else if (versionConflict) {
        // 版本冲突与条目无关，仍需锁定并要求重载
        this.handleWriteError(res)
      }
    },
    /**
     * 复核 .cir4 P1：保存请求**已发出但拿不到响应**（超时/断网/网关返回无法确认提交结果的错误）
     * 时，后端可能已经提交。此时按普通失败恢复按钮，用户会照着错误提示再点一次 → 追加新版本。
     *
     * 因此进入"保存结果未知"待核对态：禁止重复提交，明确提示去核对历史；只读刷新历史可辅助
     * 人工核对，但保存接口没有请求幂等标识，**不能把最新行自动认定为本次保存**。
     * 用户确认本次未落库后，需显式"允许再次保存"解除。
     */
    enterSaveUnknown (detail, op) {
      this.savePending = true
      this.savePendingDetail = detail || ''
      // 记录未决提交归属的条目，便于用户定位到需要核对的那一条
      this.savePendingPropertyId = (op && op.propertyId) || this.selectedPropertyId || ''
      this.panelError = ''
      this.saveNotice = ''
    },
    /** 用户已核对历史、确认本次保存未落库 → 允许重新提交。 */
    allowResubmit () {
      this.savePending = false
      this.savePendingDetail = ''
      this.panelError = ''
    },
    /** 待核对态下只读刷新历史（人工核对用，不改变 savePending）。 */
    refreshHistoryForPending () {
      this.loadHistory()
      this.loadOverview()
    },
    /**
     * 判定失败是否属于"提交结果未知"。
     * NETWORK（无响应）与 502/503/504（网关/上游，无法确认是否已提交）→ 未知；
     * 400/404/409/422 等带业务语义的拒绝 → 明确未保存，按普通错误处理。
     */
    isUnknownSubmitResult (res) {
      if (!res || res.ok) return false
      const kind = res.kind
      return kind === 'NETWORK' || kind === 'UNKNOWN_SYNC' ||
        (typeof res.httpStatus === 'number' && (res.httpStatus === 502 || res.httpStatus === 503 || res.httpStatus === 504))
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
          this.historyLoadedAt = Date.now()
        } else {
          // 失败保留上次成功的列表（模板标注"上次成功读取"），不清空为"暂无历史"
          this.historyError = '[' + readFailureLabel(res) + '] ' + res.message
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
    loadPreviewImages (items, snapshot) {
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
        if (item.type === 'image' && item.assetId) this.ensurePreviewImage(item.assetId, identity, snapshot)
      }
    },
    ensurePreviewImage (assetId, identity, snapshot) {
      if (!assetId || this.previewAssetUrls[assetId]) return
      const token = this.itemFlight.begin()
      // §6.2：按结果身份的资产走**共享队列**（键含完整身份，不同版本不串图）
      const req = this.queue.request(ASSET_KIND.RESULT_IDENTITY,
        { documentId: this.documentId, assetId: assetId }, identity)
      req.promise.then((blob) => {
        if (!this.itemFlight.isCurrent(token)) return
        // r20：图片同样按发起时的上下文核对——换版/改选后的迟到图片不得写回
        if (snapshot && !this.previewSnapshotStillCurrent(snapshot)) return
        if (blob && typeof URL !== 'undefined') {
          this.$set(this.previewAssetUrls, assetId, URL.createObjectURL(blob))
        }
      }).catch(() => { /* 状态由队列记录，页面按需展示 */ }).finally(() => {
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
      // §6.2：历史资产走**页面共享队列**（键含 valueId，不同历史版本不互相顶替）。
      // 代次/身份核对保持在**写回处**——旧版本晚到的响应仍不得写入新视图。
      const req = this.queue.request(ASSET_KIND.HISTORY_VALUE,
        { documentId: this.documentId, valueId: valueId, assetId: assetId })
      req.promise.then((blob) => {
        // 复核 .cir2 P1-1：落地前核对代次与当前视图身份
        if (epoch !== this.historyEpoch) return
        if (!this.historyView || this.historyView.valueId !== valueId) return
        if (!this.itemFlight.isCurrent(token)) return
        if (blob && typeof URL !== 'undefined') {
          this.$set(this.historyAssetUrls, assetId, URL.createObjectURL(blob))
        }
      }).catch((err) => {
        if (epoch !== this.historyEpoch) return
        if (!this.historyView || this.historyView.valueId !== valueId) return
        // 复核 .cir2 P2-2：读取失败明确记录，不用加载中状态永久遮掩
        this.historySourceError = '来源对象读取失败：该版本来源不可回查或核验未通过（' +
          ((err && err.message) || '') + '）'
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
.cmp-pending-actions { margin-top: 6px; }
.cmp-value-view { border-top: 1px dashed #ebeef5; margin-top: 12px; padding-top: 8px; }
.cmp-block-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
.cmp-source-chip { font-size: 12px; color: #606266; background: #f4f4f5; border-radius: 3px; padding: 1px 6px; }
.cmp-saved-item { padding: 4px 0; border-bottom: 1px dashed #ebeef5; }
.cmp-saved-item { padding: 4px 0; border-bottom: 1px dashed #ebeef5; }
/* AI 填充（TASK-CMP-AI-FILL-05） */
.cmp-ai-fill { margin: 8px 0 12px; padding: 8px; border: 1px solid #ebeef5; border-radius: 4px; }
.cmp-ai-fill-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cmp-ai-fill-filter { margin-left: auto; }
.cmp-ai-fill-summary { margin: 8px 0 6px; font-size: 12px; }
.cmp-ai-fill-groups { max-height: 420px; overflow-y: auto; }
.cmp-ai-fill-item { padding: 6px; border-bottom: 1px dashed #ebeef5; cursor: pointer; }
.cmp-ai-fill-item:hover { background: #f5f7fa; }
.cmp-ai-fill-item.is-manual { background: #fdf6ec; }
.cmp-ai-fill-title { margin-left: 6px; }
.cmp-ai-fill-src { font-size: 12px; color: #606266; margin-top: 2px; }
</style>
