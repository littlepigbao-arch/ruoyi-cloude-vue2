<template>
  <div class="app-container agent-report-page">
    <!-- 顶部异常与冲突横幅（仅在存在保留草稿或待核实分支时出现） -->
    <div v-if="conflictDrafts.length || (branchCheckoutUncertain && !versionDialogVisible)" class="workspace-banners">
      <div v-if="conflictDrafts.length" class="workspace-banner workspace-banner--warn">
        <span class="workspace-banner__text">
          <i class="el-icon-warning"></i>
          已保留同步前的本地编辑草稿（{{ conflictDrafts.length }} 份），可下载后进行人工合并
        </span>
        <el-button size="mini" type="warning" plain @click="downloadConflictDrafts">下载保留的编辑草稿</el-button>
      </div>
      <div v-if="branchCheckoutUncertain && !versionDialogVisible" class="workspace-banner workspace-banner--warn">
        <span class="workspace-banner__text">
          <i class="el-icon-warning-outline"></i>
          当前分支切换结果尚未核实，请先核实再继续修改
        </span>
        <el-button :disabled="persistBusy" size="mini" type="warning" @click="reconcileBranchCheckout">核实分支切换</el-button>
      </div>
    </div>

    <!-- 现代顶部工作台工具栏 -->
    <header class="workspace-header">
      <div class="workspace-header__left">
        <el-tooltip :content="sidebarCollapsed ? '展开文档列表' : '收起文档列表'" placement="bottom">
          <el-button
            size="mini"
            class="header-icon-btn"
            :icon="sidebarCollapsed ? 'el-icon-s-unfold' : 'el-icon-s-fold'"
            :aria-label="sidebarCollapsed ? '展开文档列表' : '收起文档列表'"
            @click="toggleSidebar"
          />
        </el-tooltip>

        <div class="workspace-title-group">
          <span class="workspace-doc-name" :title="currentDocumentName || '未命名工作簿'">
            {{ currentDocumentName || '未命名工作簿' }}
          </span>
          <span v-if="currentDocumentId" class="workspace-pill workspace-pill--branch" :title="'当前分支：' + (currentBranchName || 'main')">
            <i class="el-icon-share"></i>
            <span class="workspace-pill__label">{{ currentBranchName || 'main' }}</span>
          </span>
          <span v-if="pendingChanges.length" class="workspace-pill workspace-pill--dirty">
            未提交 {{ pendingChanges.length }}
          </span>
          <span v-if="historyPreview" class="workspace-pill workspace-pill--preview">
            历史只读预览
          </span>
          <el-tag v-if="largeDataMode" type="warning" size="mini" effect="dark" class="workspace-large-tag">
            大数据模式 · {{ formatLargeDataStats() }}
          </el-tag>
        </div>
      </div>

      <div class="workspace-header__right">
        <!-- 文件与数据组 -->
        <div class="toolbar-group">
          <el-button
            type="warning"
            plain
            icon="el-icon-document"
            size="mini"
            @click="createNewSheet"
          >新建表格</el-button>
          <el-upload
            class="upload-inline"
            action="#"
            :auto-upload="false"
            :show-file-list="false"
            :before-upload="beforeUpload"
            :on-change="handleFileChange"
            accept=".xlsx,.xls"
          >
            <el-button
              type="primary"
              plain
              icon="el-icon-upload2"
              size="mini"
            >导入Excel</el-button>
          </el-upload>
          <el-button
            type="success"
            plain
            icon="el-icon-download"
            size="mini"
            @click="handleExport"
            :disabled="!hasData"
          >导出Excel数据</el-button>
          <el-button plain size="mini" :disabled="!hasData" @click="handleSnapshotExport">完整备份JSON</el-button>
        </div>

        <span class="toolbar-divider" />

        <!-- 保存与版本组 -->
        <div class="toolbar-group">
          <el-button
            type="primary"
            icon="el-icon-check"
            size="mini"
            @click="saveCurrentWorkbook(true)"
            :disabled="!hasData"
          >保存</el-button>
          <el-tooltip content="开启后自动保存草稿；关闭时仅手动保存，切换工作簿或预览历史版本前需先保存" placement="bottom">
            <span class="autosave-toggle" :class="{ 'autosave-toggle--off': !autoSaveEnabled }">
              <span class="autosave-toggle__label">自动保存</span>
              <el-switch v-model="autoSaveEnabled" @change="onAutoSaveChange" />
              <span v-if="!autoSaveEnabled" class="autosave-toggle__hint">自动保存已关闭，请记得手动保存</span>
            </span>
          </el-tooltip>
          <el-button
            type="primary"
            plain
            icon="el-icon-time"
            size="mini"
            @click="openVersionDialog"
            :disabled="!currentDocumentId"
          >版本管理</el-button>
          <el-button
            type="info"
            plain
            icon="el-icon-delete"
            size="mini"
            @click="clearSheet"
            :disabled="!hasData"
          >清空数据</el-button>
        </div>

        <span class="toolbar-divider" />

        <!-- AI 助手入口（支持关闭后随时重开 / 收起展开） -->
        <el-button
          size="mini"
          class="ai-trigger-btn"
          :class="{ 'ai-trigger-btn--active': aiPanelVisible, 'ai-trigger-btn--busy': agentLocked || aiExecutionInProgress }"
          icon="el-icon-magic-stick"
          @click="openOrToggleAiPanel"
        >
          <span v-if="agentLocked || aiExecutionInProgress" class="ai-trigger-dot" />
          {{ aiPanelVisible ? 'AI 助手' : '打开 AI 助手' }}
        </el-button>
      </div>
    </header>

    <transition name="persist-fade">
      <div v-if="persistBusy" class="persist-mask" @click.stop @mousedown.stop @keydown.stop>
        <div class="persist-card">
          <i class="el-icon-loading persist-card__icon"></i>
          <div class="persist-card__title">{{ persistTitle }}</div>
          <!-- C5-D3 复审 P1：遮罩卡片同步展示批次进度事实（persistedCount/total，服务端事实通道），
               执行期间用户在遮罩旁仍可读到真实进度 -->
          <div v-if="batchPersistActive && batchPersistFact" class="persist-card__hint">{{ batchPersistFact }}</div>
          <div v-if="persistNote" class="persist-card__hint">{{ persistNote }}</div>
          <el-progress
            :percentage="persistProgress"
            :stroke-width="12"
            :show-text="true"
            status="success"
          />
          <div class="persist-card__hint">正在处理大数据，请勿关闭页面或刷新浏览器</div>
        </div>
      </div>
    </transition>

    <!-- 主工作区：左侧文档列表 + 中间 Univer 表格 + 右侧停靠 AI 面板 -->
    <div class="content-row">
      <document-list
        v-show="!sidebarCollapsed"
        :documents="documents"
        :active-id="currentDocumentId"
        @select="loadDocument"
        @delete="deleteDocument"
        @rename="openRenameDialog"
        @refresh="fetchDocuments"
        @toggle-collapse="toggleSidebar"
      />
      <div class="univer-container">
        <div ref="univerContainer" id="univer-container" class="univer-wrapper"></div>
      </div>

      <!-- AI 助手面板（默认右侧停靠分栏，支持宽窄切换、悬浮拖拽与悬浮球收起） -->
      <ai-chat-panel
        ref="aiChatPanel"
        :univerAPI="univerAPI"
        :workbook="activeWorkbook"
        :workbook-id="currentDocumentId"
        :agent-workspace="agentWorkspaceAdapter"
        :style="batchPersistPanelStyle"
        :agent-locked="agentLocked"
        :read-only="historyPreview || persistBusy"
        :visible.sync="aiPanelVisible"
        :use-mock.sync="aiUseMock"
        :allow-mock-fallback="true"
        :large-data-mode="largeDataMode"
        :workbook-stats="workbookStats"
        @executed="onAiExecuted"
        @rollback="rollbackAiOperation"
        @execution-state="aiExecutionInProgress = $event"
        @layout-change="scheduleUniverResize"
      />
    </div>

    <!-- 底部紧凑状态栏 -->
    <footer class="workspace-statusbar">
      <div class="workspace-statusbar__left" :title="statusMessage">
        <span class="status-dot" :class="{ 'status-dot--busy': persistBusy || agentLocked || aiExecutionInProgress, 'status-dot--ready': hasData && !persistBusy && !agentLocked }" />
        <span class="status-text">{{ statusMessage }}</span>
      </div>
      <div class="workspace-statusbar__right">
        <span v-if="hasData && workbookStats && workbookStats.sheetCount">
          {{ workbookStats.sheetCount }} 个工作表 · {{ workbookStats.populatedCells || 0 }} 个已填单元格
        </span>
        <span v-if="headCommitId" class="status-head">HEAD {{ String(headCommitId).slice(0, 8) }}</span>
      </div>
    </footer>

    <!-- 重命名文档对话框 -->
    <el-dialog
      title="重命名文档"
      :visible.sync="renameDialogVisible"
      width="420px"
      append-to-body
    >
      <el-form label-width="80px">
        <el-form-item label="文档名称">
          <el-input
            v-model="renameName"
            placeholder="请输入新名称"
            maxlength="100"
            show-word-limit
            @keyup.enter.native="confirmRename"
          />
        </el-form-item>
      </el-form>
      <div slot="footer">
        <el-button size="mini" @click="renameDialogVisible = false">取消</el-button>
        <el-button type="primary" size="mini" :loading="renameLoading" @click="confirmRename">确定</el-button>
      </div>
    </el-dialog>

    <el-dialog title="版本管理" :visible.sync="versionDialogVisible" width="780px" append-to-body>
      <el-alert
        :title="'当前分支：' + (currentBranchName || 'main') + ' · HEAD：' + (headCommitId || '无')"
        :description="'未提交变化：' + pendingChanges.length + ' 项'"
        type="info" :closable="false" class="mb8"
      />
      <el-form inline size="mini">
        <el-form-item v-if="branchCheckoutUncertain">
          <el-button type="warning" :disabled="persistBusy" @click="reconcileBranchCheckout">核实分支切换</el-button>
        </el-form-item>
        <el-form-item label="切换分支">
          <el-select v-model="selectedBranchId" style="width:190px" :disabled="agentLocked || agentSyncRequired || persistBusy || historyPreview" @change="checkoutSelectedBranch">
            <el-option v-for="item in branches" :key="item.branchId" :label="item.branchName" :value="item.branchId" />
          </el-select>
        </el-form-item>
        <el-form-item label="新建草稿">
          <el-input v-model="newBranchName" style="width:180px" placeholder="例如：预算调整" />
        </el-form-item>
        <el-form-item>
          <el-button @click="createDraftBranch">创建</el-button>
        </el-form-item>
        <el-form-item v-if="currentBranchName !== 'main'">
          <el-button type="success" plain @click="fastForwardCurrentBranch">安全纳入 main</el-button>
        </el-form-item>
      </el-form>
      <el-form inline size="mini">
        <el-form-item label="提交说明">
          <el-input v-model="commitMessage" style="width:360px" maxlength="500" placeholder="说明本次修改的业务目的" />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :disabled="!pendingChanges.length" :loading="commitLoading" @click="commitPendingChanges">提交</el-button>
          <el-button type="danger" plain :disabled="agentLocked || persistBusy || historyPreview || draftVersion < 0" @click="discardCurrentDraft">丢弃已保存草稿</el-button>
        </el-form-item>
      </el-form>
      <el-table :data="commitHistory" size="mini" max-height="420">
        <el-table-column prop="commitNo" label="#" width="60" />
        <el-table-column prop="commitMessage" label="说明" min-width="220" />
        <el-table-column prop="source" label="来源" width="90" />
        <el-table-column prop="authorName" label="作者" width="100" />
        <el-table-column prop="createdTime" label="时间" width="170" />
        <el-table-column label="操作" width="150">
          <template slot-scope="scope">
            <el-button type="text" size="mini" @click="previewVersion(scope.row)">预览</el-button>
            <el-button type="text" size="mini" @click="restoreToVersion(scope.row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>

    <!-- C4 只读预览（服务端导入，有界）：自有表格，无编辑器、无保存、无公式重算 -->
    <el-dialog
      title="只读预览（服务端导入）"
      :visible.sync="serverPreviewVisible"
      width="900px"
      append-to-body
    >
      <template v-if="serverPreview">
        <el-alert type="info" :closable="false" class="mb8" show-icon
          :title="'只读预览：' + serverPreview.fileName + ' · 前 ' + serverPreview.returnedRows + ' 行' +
            (serverPreview.totalRowCount ? '（源共 ' + serverPreview.totalRowCount + ' 行）' : '')">
          <div class="mono small">
            不提供编辑、保存与公式重算；未加载的行/列不在本预览内。服务端提示：{{ serverPreview.note || '—' }}
          </div>
        </el-alert>
        <div v-if="serverPreview.colTruncated" class="hint small">
          仅呈现前 {{ serverPreview.cols.length }} 列（共 {{ serverPreview.colCountTotal }} 列）
        </div>
        <el-table :data="serverPreview.rows" size="mini" border max-height="420">
          <el-table-column prop="rowIndex" label="行" width="70" align="center" />
          <el-table-column
            v-for="col in serverPreview.cols"
            :key="'c' + col"
            :label="'列 ' + col"
            min-width="120"
          >
            <template slot-scope="scope">
              <span class="mono small">{{ previewCellText(scope.row.cells[col]) }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div class="hint small">
          共 {{ serverPreview.rowCount }} 行 · {{ serverPreview.cellCount }} 个单元格（预览有界，不代表源工作簿全量）
        </div>
      </template>
      <span slot="footer">
        <el-button size="mini" @click="serverPreviewVisible = false">关闭</el-button>
      </span>
    </el-dialog>
  </div>
</template>

<script>
import {
  LocaleType,
  mergeLocales,
  createUniver,
  UniverInstanceType,
  defaultTheme
} from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN'
import { batchRecoveryClean } from './batch-plan-recovery'
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting'
import sheetsConditionalFormattingZhCN from '@univerjs/preset-sheets-conditional-formatting/locales/zh-CN'
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter'
import sheetsFilterZhCN from '@univerjs/preset-sheets-filter/locales/zh-CN'
import { UniverSheetsDrawingPreset } from '@univerjs/preset-sheets-drawing'
import sheetsDrawingZhCN from '@univerjs/preset-sheets-drawing/locales/zh-CN'

import '@univerjs/presets/lib/styles/preset-sheets-core.css'
import '@univerjs/presets/lib/styles/preset-sheets-conditional-formatting.css'
import '@univerjs/presets/lib/styles/preset-sheets-filter.css'
import '@univerjs/presets/lib/styles/preset-sheets-drawing.css'

// 注册 sheets facade mixin（FUniverSheetsMixin），让 univerAPI.getActiveWorkbook() 可用
// 关键：必须用 lib/facade.js，与 @univerjs/preset-sheets-core 内部 import 的
// "@univerjs/sheets/lib/facade" 解析到同一个文件。若误用 lib/es/facade.js，
// 会多加载一个 FRange/FWorksheet 类，导致 FRange.extend(FRangeSheetsFilterMixin)
// 扩展错类，运行时 fRange.getFilter()/createFilter() 恒为 undefined。
import '@univerjs/sheets/lib/facade.js'
// 注册 filter facade mixin（FRangeSheetsFilterMixin），让 FRange.getFilter()/createFilter() 可用
import '@univerjs/sheets-filter/lib/facade.js'

import LuckyExcel from 'luckyexcel'
import * as XLSX from 'xlsx'
import { saveAs } from 'file-saver'
import AiChatPanel from './components/AiChatPanel.vue'
import DocumentList from './components/DocumentList.vue'
import { agentWorkspace, activeAgent, getEffectBatches, reconcileEffect, getBatchPlan } from '@/api/ai/agent'
import { executeControlledWrite, sameControlledSnapshot, sameControlledFormatSnapshot, sameControlledFormatTransition, sameControlledFilterSnapshot, sameControlledFilterTransition, sameControlledFormulaSnapshot, sameControlledFormulaTransition, sameControlledMergeSnapshot, sameControlledMergeTransition, sameControlledStructureSnapshot, sameControlledStructureTransition } from './controlled-write-executor'
import { buildWorkbookScopes, validateWorkbookScopes, WORKBOOK_SCOPE_MODE } from './agent-workbook-scope'
import { markSnapshotTruncated, MANUAL_SNAPSHOT_TRUNCATION_REASON } from './agent-query-view'
import { readAutoSaveEnabled, writeAutoSaveEnabled, shouldBlockForUnsaved, UNSAVED_BLOCK_MESSAGE } from './agent-autosave-preference'
import {
  listWorkbooks, getWorkbook, saveWorkbook, deleteWorkbook, renameWorkbook,
  getVersionStatus, saveWorkingState, discardWorkingState, createCommit, listCommits, getVersionSnapshot, restoreVersion,
  listBranches, createBranch, checkoutBranch, fastForwardBranchToMain
} from '@/api/ai/workbook'
import { createOperationId, buildManualChanges, buildLightweightManualChanges } from './change-capture'
import { workingStatePayload, sameWorkspace, versionMutationBinding } from './working-state-sync'
import { exportWorkbook, exportSheet } from './excel-export'
// C4 切片 2：服务端导入链客户端（createImportJob 幂等创建 / getImportJob 轮询 / previewImport 有界预览）。
// 错误语义：code!==200 抛 Error 并挂数值 code/definitive（409 携带结构化 IMPORT_* 拒绝，msg 含 kind/limit/observed）。
import { createImportJob, getImportJob, previewImport } from '@/api/ai/import'

const LARGE_DATA_CELL_THRESHOLD = 200000
const LARGE_DATA_ROW_THRESHOLD = 20000
// 大数据模式：最后一次编辑后延迟自动保存，显式毫秒有单位配置，默认 60s，可用环境变量覆盖。
// Bug 史实：原写法 1000 * 60 * 1000 = 60,000,000ms = 1000 分钟 = 16h40m，
// 导致大数据模式（largeDataMode && !strict）的延后自动保存在会话内永不触发，属 bug 级配置错误。
// 默认 60000ms 依据：大数据量下快照与草稿 payload 组装/上传开销大，60s 防抖可合并连续编辑。
// 读取容错：vm/测试沙箱可能未注入 process，此时走 catch 交给默认值兜底；
// 浏览器构建中 DefinePlugin 会把 process.env.VUE_APP_LARGE_DATA_AUTOSAVE_DELAY_MS 替换为字面量，try/catch 不影响读取。
const LARGE_DATA_AUTOSAVE_DELAY_MS = (function readLargeDataAutosaveDelayEnv() {
  try {
    return Number(process.env.VUE_APP_LARGE_DATA_AUTOSAVE_DELAY_MS)
  } catch (e) {
    return 0
  }
})() || 60 * 1000 /* 60s */

/**
 * 复审 P3：自动保存开关的 localStorage 读取。浏览器/测试沙箱（无 window、无 localStorage、
 * 访问被策略拒绝）都必须安全降级为 null，由纯模块回退默认开启。
 */
function resolveAutoSaveStorage() {
  try {
    if (typeof window !== 'undefined' && window && window.localStorage) return window.localStorage
  } catch (e) { /* 隐私模式/策略拒绝：降级 */ }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage
  } catch (e) { /* 降级 */ }
  return null
}
// 纯导航命令不会改变工作簿数据，不能进入变更捕获和自动保存队列。
const NON_MUTATING_SHEET_COMMANDS = new Set([
  'sheet.command.move-selection',
  'sheet.command.move-selection-enter-tab',
  'sheet.command.expand-selection',
  'sheet.command.set-scroll-relative',
  'sheet.command.scroll-view',
  'sheet.command.scroll-to-cell',
  'sheet.command.scroll-view-reset',
  'sheet.command.set-worksheet-activate'
])

// C4 切片 2：上传分流与服务端导入链常量。<10MB 照旧本地解析（零改动）；≥10MB 的 .xlsx 路由到
// 服务端导入链（后端仅支持 .xlsx，SOURCE_BYTES 上限 100MB，超限在分流前即拒绝）；.xls 大文件维持拒绝。
// 预览有界：rows 固定 50（全量消费待后续批次，不得放大）；轮询 2s × 150 次 = 5min 上界，超时结构化报错。
const SERVER_IMPORT_MIN_BYTES = 10 * 1024 * 1024
const SERVER_IMPORT_MAX_BYTES = 100 * 1024 * 1024
const SERVER_IMPORT_PREVIEW_ROWS = 50
// 只读预览表格最多呈现的列数（超出仅提示，不渲染——避免把不完整预览当完整表）
const SERVER_PREVIEW_MAX_COLS = 30
const SERVER_IMPORT_POLL_INTERVAL_MS = 2000
const SERVER_IMPORT_POLL_MAX_ATTEMPTS = 150

// C4 切片 3：分段进度轮询上界（1s × 300 次 = 5min），进度只映射服务端 actualProgress，绝不定时假增长。
const BATCH_PROGRESS_POLL_INTERVAL_MS = 1000
const BATCH_PROGRESS_POLL_MAX_ATTEMPTS = 300
// effectStatus 终态以服务端为准：SUCCEEDED/FAILED 之外（含未知值）一律继续轮询，客户端不自行判定。
const BATCH_PROGRESS_TERMINAL_EFFECT_STATUS = ['SUCCEEDED', 'FAILED']

// 预算拒绝 msg 形如 "IMPORT_BUDGET_EXCEEDED: kind 上限 limit，观察值 observed"（import.js 409 封装原文）；
// 能解析出 kind/limit/observed 则结构化列出，解析不出仅原样展示，绝不吞错、不改写原文。
function parseImportBudgetRefusal(message) {
  const m = /IMPORT_BUDGET_EXCEEDED:\s*(.+?)\s*上限\s*([^\s，,]+?)\s*，\s*观察值\s*([^\s，,]+)/.exec(String(message || ''))
  return m ? { kind: m[1], limit: m[2], observed: m[3] } : null
}

export default {
  name: 'ApplicationExcel',
  components: { AiChatPanel, DocumentList },
  data() {
    return {
      showSearch: false,
      statusMessage: '请导入Excel文件或点击"新建表格"开始使用',
      // C4 只读预览（D-C4-01 范围收缩后）：服务端导入不再打开可编辑工作簿，改为自有只读表格
      // 呈现有界预览——按构造不存在编辑器，因此"不可编辑"不依赖 SDK 的只读/保护能力。
      serverPreview: null,
      serverPreviewVisible: false,
      univer: null,
      univerAPI: null,
      hasData: false,
      currentWorkbookId: null,
      // createUnit() 返回的 workbook 引用（FWorkbook），传给 AI 执行器操控
      activeWorkbook: null,
      // AI 助手面板状态
      aiPanelVisible: true,
      aiUseMock: false,
      sidebarCollapsed: false,
      // 文档列表状态
      documents: [],
      currentDocumentId: null,
      currentDocumentName: '',
      currentDocumentType: '',
      currentDocumentVersion: null,
      currentBranchId: null,
      currentBranchName: 'main',
      selectedBranchId: null,
      branches: [],
      newBranchName: '',
      branchVersion: null,
      draftVersion: -1,
      loadedRevision: null,
      loadedSnapshotFingerprint: null,
      workspaceGeneration: 0,
      branchCheckoutUncertain: false,
      excelImportGeneration: 0,
      pendingExcelImport: null,
      agentSyncRequired: false,
      conflictDrafts: [],
      agentLocked: false,
      agentApplying: false,
      controlledExecution: null,
      headCommitId: null,
      pendingChanges: [],
      pendingActions: [],
      // 载入/重载服务器草稿时原样恢复的流水基线（B14：区分“服务器草稿自带”与“载入后新增本地编辑”）
      pendingRestoredCounts: { changes: 0, actions: 0 },
      versionDialogVisible: false,
      commitHistory: [],
      commitMessage: '',
      commitLoading: false,
      aiExecutionInProgress: false,
      changeCaptureDisposables: [],
      manualCommands: [],
      manualBeforeSnapshot: null,
      manualCaptureTimer: null,
      autosaveTimer: null,
      // 复审 P3：自动保存开关（默认关闭；仅用户显式开启后才自动保存；关闭时切换/预览前有未保存修改则阻止）
      autoSaveEnabled: readAutoSaveEnabled(resolveAutoSaveStorage()),
      persistBusy: false,
      persistProgress: 0,
      persistTitle: '正在保存表格…',
      persistProgressTimer: null,
      persistNote: '',
      // C5-D3：批次计划产品级执行任务状态（persistBusy 遮罩的事实通道；进度只由服务端事实事件驱动，无定时器增长）
      batchPersistActive: false,
      batchPersistIdentity: null,
      // C5-D3 复审 P1：遮罩卡片展示的批次进度事实（persistedCount/total，来自 reportFact 服务端投影）
      batchPersistFact: '',
      suspendChangeCapture: false,
      historyPreview: false,
      largeDataMode: false,
      workbookStats: {
        sheetCount: 0,
        populatedCells: 0,
        maxUsedRows: 0,
        maxUsedColumns: 0,
        sheets: {}
      },
      // 重命名对话框状态
      renameDialogVisible: false,
      renameLoading: false,
      renameTarget: null,
      renameName: ''
    }
  },
  computed: {
    agentWorkspaceAdapter() {
      return { lock: this.lockAgentWorkspace, prepare: this.prepareAgentWorkspace, apply: this.applyAgentSnapshot,
        saved: this.refreshAgentDraft, reload: this.reloadAgentDraft, applyControlled: this.applyControlledWrite,
        acceptControlled: this.acceptControlledResult, syncControlled: this.syncControlledResult, captureAuthorization: this.captureAgentAuthorization, captureReadSelection: this.captureReadSelection, captureWorkbookAuthorization: this.captureWorkbookAuthorization,
        // C5-D3：批次计划产品级执行任务（runPersistTask 双收敛既有实现）与落盘事实核实编排（人工触发，不自动循环）
        runBatchPersistTask: this.runBatchPersistTask, reconcileBatchPlanFacts: this.reconcileBatchPlanFacts,
        // C5-D3 复审三轮 P1：取消终态本地接纳编排（服务端确认取消收敛后的草稿同步/版本核对/保护释放）
        adoptCancelledBatchPlan: this.adoptCancelledBatchPlan,
        getIdentity: this.workspaceIdentity, captureBatchRecoveryState: this.captureBatchRecoveryState,
        // 阶段 2B：普通聊天透传发送时加载的草稿版本（只读展示，不参与写入授权）。
        getLoadedRevision: () => this.loadedRevision }
    },
    /**
     * C5-D3 复审 P1：批次运行期间（batchPersistActive）把 AI 助手面板容器（ai-chat-panel 根，
     * 真实结构 .ai-chat-wrapper，样式表 z-index:2000）内联抬升到批次进度遮罩（.persist-mask
     * 样式表 z-index:4000）之上（4001），保证执行期取消入口可点击。内联样式直接压过两处样式表
     * 层级，不依赖级联顺序；遮罩仍覆盖表格区域（编辑/保存保护不变），面板内部危险控件由既有
     * busy/operating/batchRunning 绑定自行禁用，不放开任何写路径。非批次持久任务不抬升。
     */
    batchPersistPanelStyle() {
      return this.batchPersistActive ? { zIndex: 4001 } : null
    }
  },
  mounted() {
    // 复审 P3：自动保存关闭且存在未保存修改时，关闭/刷新页面必须走浏览器原生确认（不静默丢弃）。
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('beforeunload', this.onBeforeUnload)
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i)
        if (key && key.startsWith('agentReport:conflict:')) this.conflictDrafts.push(JSON.parse(sessionStorage.getItem(key)))
      }
    } catch (e) { this.statusMessage = '保留草稿读取失败，请勿关闭已有编辑页面' }
    this.$nextTick(() => {
      this.initUniver()
    })
    this.fetchDocuments()
  },
  beforeDestroy() {
    if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('beforeunload', this.onBeforeUnload)
    this.cancelExcelImport()
    clearTimeout(this.autosaveTimer)
    this.autosaveTimer = null
    clearTimeout(this.persistProgressTimer)
    this.persistProgressTimer = null
    // C5-D3：批次执行任务状态随页面销毁终止（迟到的协调器事实不再回填，B13）
    this.batchPersistActive = false
    this.batchPersistIdentity = null
    this.disposeUniver()
  },
  methods: {
    toggleSidebar() {
      this.sidebarCollapsed = !this.sidebarCollapsed
      this.scheduleUniverResize()
    },
    openOrToggleAiPanel() {
      if (!this.aiPanelVisible) {
        this.aiPanelVisible = true
        this.$nextTick(() => {
          const panel = this.$refs.aiChatPanel
          if (panel && panel.collapsed && typeof panel.expand === 'function') panel.expand()
          this.scheduleUniverResize()
        })
        return
      }
      const panel = this.$refs.aiChatPanel
      if (panel && panel.collapsed && typeof panel.expand === 'function') panel.expand()
      else if (panel && typeof panel.collapse === 'function') panel.collapse()
      this.scheduleUniverResize()
    },
    scheduleUniverResize() {
      this.$nextTick(() => {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
          try { window.dispatchEvent(new Event('resize')) } catch (e) { /* ignore */ }
        }
      })
    },
    lockAgentWorkspace(value) {
      if (!value && this.agentSyncRequired) return
      if (value) this.cancelExcelImport()
      this.agentLocked = value
      if (value) { clearTimeout(this.autosaveTimer); this.autosaveTimer = null }
    },

    // ============ 自动保存开关（复审 P3） ============
    /** 当前未保存的本地修改数：已捕获的 pendingChanges + 尚未并入的 manualCommands（2s 合并窗口内）。 */
    unsavedEditCount() {
      const pending = Array.isArray(this.pendingChanges) ? this.pendingChanges.length : 0
      const manual = Array.isArray(this.manualCommands) ? this.manualCommands.length : 0
      return pending + manual
    },
    /** 切换开关：只写偏好并清理未决 timer；关闭时提示手动保存，绝不自动保存；开启也不补存。 */
    onAutoSaveChange(enabled) {
      const next = enabled === true
      this.autoSaveEnabled = next
      writeAutoSaveEnabled(resolveAutoSaveStorage(), next)
      clearTimeout(this.autosaveTimer)
      this.autosaveTimer = null
      if (!next) {
        this.statusMessage = '已关闭自动保存，请记得手动保存'
        if (this.unsavedEditCount() > 0) this.$modal.msgWarning('已关闭自动保存，请记得手动保存')
      } else {
        this.statusMessage = '已开启自动保存'
      }
    },
    /** beforeunload：仅在“自动保存关闭且仍有未保存修改”时交给浏览器原生确认；默认开启时不介入。 */
    onBeforeUnload(event) {
      if (!shouldBlockForUnsaved({ autoSaveEnabled: this.autoSaveEnabled, pendingCount: this.unsavedEditCount() })) return undefined
      if (event) {
        event.preventDefault()
        event.returnValue = UNSAVED_BLOCK_MESSAGE
      }
      return UNSAVED_BLOCK_MESSAGE
    },
    captureReadSelection() {
      const sheet = this.univerAPI.getActiveWorkbook().getActiveSheet()
      const range = sheet.getActiveRange(), cell = sheet.getActiveCell()
      if (!range) return null
      const raw = cell && (typeof cell.getRange === 'function' ? cell.getRange() : cell._range)
      return { sheetId: sheet.getSheetId(), range: range.getA1Notation(),
        activeCell: raw ? { row: raw.startRow, column: raw.startColumn } : null }
    },
    captureAgentAuthorization() {
      const sheet = this.univerAPI.getActiveWorkbook().getActiveSheet(), selection = sheet.getActiveRange()
      return { identity: this.workspaceIdentity(), loadedRevision: this.loadedRevision, draftVersion: this.draftVersion,
        branchVersion: this.branchVersion, fingerprint: JSON.stringify(this.getSnapshot()), activeSheetId: sheet.getSheetId(),
        writeScopes: selection && typeof selection.getA1Notation === 'function' ? [{ sheetId: sheet.getSheetId(), range: selection.getA1Notation() }] : [] }
    },
    /** 普通 AI / 计划执行的工作簿级默认授权：冻结全工作簿已有 Sheet 的有限全表矩形，不发全量内容。 */
    captureWorkbookAuthorization() {
      const workbook = this.univerAPI.getActiveWorkbook()
      const sheet = workbook.getActiveSheet()
      const snapshot = this.getSnapshot()
      const writeScopes = buildWorkbookScopes(snapshot)
      return { identity: this.workspaceIdentity(), loadedRevision: this.loadedRevision, draftVersion: this.draftVersion,
        branchVersion: this.branchVersion, fingerprint: JSON.stringify(snapshot), activeSheetId: sheet.getSheetId(),
        writeScopes, scopeMode: WORKBOOK_SCOPE_MODE }
    },
    captureBatchRecoveryState() {
      // Inspection never saves a dirty draft. A user must preserve edits and reopen the server draft
      // before confirming recovery; this path does not introduce an automatic discard action.
      // B14 实测修正：服务器草稿自带的 executedChanges/draftActions（批次回执把每批 action/change 追加进
      // 草稿流水，刷新后由 applyVersionStatus 原样恢复）不是“用户本地编辑”，不应把恢复续派判成脏稿。
      // 判据（batchRecoveryClean）：内容指纹仍等于载入指纹，且两数组不超过载入时恢复的基线。
      const snapshot = this.getSnapshot()
      const fingerprint = snapshot ? JSON.stringify(snapshot) : ''
      const clean = batchRecoveryClean({ historyPreview: this.historyPreview, hasSnapshot: !!snapshot,
        loadedFingerprint: this.loadedSnapshotFingerprint, fingerprint,
        pendingChanges: this.pendingChanges.length, pendingActions: this.pendingActions.length, restored: this.pendingRestoredCounts })
      return { identity: this.workspaceIdentity(), fingerprint, clean }
    },
    async prepareAgentWorkspace(authorization) {
      if (!this.currentDocumentId || !this.currentBranchId || this.historyPreview || this.persistBusy) throw new Error('请先保存并打开可编辑的工作簿')
      if (authorization && (!sameWorkspace(this, authorization.identity) || authorization.loadedRevision !== this.loadedRevision || authorization.draftVersion !== this.draftVersion || authorization.branchVersion !== this.branchVersion || authorization.fingerprint !== JSON.stringify(this.getSnapshot()))) throw new Error('WRITE_VERSION_CONFLICT: 等待 AI 回复期间工作区已变化，请保留编辑并重新发起请求')
      this.flushManualChanges(true)
      const snapshot = this.getSnapshot()
      if (!snapshot) throw new Error('无法获取当前工作簿')
      const identity = this.workspaceIdentity()
      const response = await saveWorkingState(this.currentDocumentId, workingStatePayload(this, snapshot))
      if (!response || response.code !== 200) throw new Error((response && response.msg) || '运行前草稿保存失败')
      if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略旧保存响应')
      this.adoptSavedDraft(response.data, snapshot)
      const state = await agentWorkspace(this.currentDocumentId)
      if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略旧工作区响应')
      const captured = authorization || this.captureAgentAuthorization()
      if (captured.scopeMode === WORKBOOK_SCOPE_MODE) {
        const invalid = validateWorkbookScopes(captured.writeScopes, snapshot)
        if (invalid) throw new Error(invalid)
      } else if (!captured.writeScopes || !captured.writeScopes.length) {
        throw new Error('请先选中允许写入的目标区域')
      }
      state.activeSheetId = captured.activeSheetId
      state.writeScopes = captured.writeScopes
      if (captured.scopeMode === WORKBOOK_SCOPE_MODE) state.scopeMode = WORKBOOK_SCOPE_MODE
      return state
    },
    async applyControlledWrite(manifest) {
      const identity = this.workspaceIdentity()
      if (!this.agentLocked || String(manifest.workbookId) !== String(identity.workbookId) || String(manifest.branchId) !== String(identity.branchId) || manifest.loadedRevision !== this.loadedRevision) throw new Error('受控目标或版本已变化，保持保护')
      if (!this.loadedSnapshotFingerprint || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint) throw new Error('WRITE_VERSION_CONFLICT: 受控执行前本地工作簿已变化，请核实服务器草稿')
      if (this.controlledExecution && this.controlledExecution.callId === manifest.callId) throw new Error('同一调用不得重复执行，请核实结果')
      this.agentSyncRequired = true
      this.controlledExecution = { callId: manifest.callId, identity, fingerprint: null }
      this.agentApplying = true; this.aiExecutionInProgress = true
      try {
        const result = await executeControlledWrite(this.univerAPI, this.univerAPI.getActiveWorkbook(), manifest)
        if (!sameWorkspace(this, identity)) throw new Error('页面已切换，不能提交旧执行结果')
        this.controlledExecution.fingerprint = JSON.stringify(this.getSnapshot())
        return result
      } finally { this.agentApplying = false; this.aiExecutionInProgress = false }
    },
    async acceptControlledResult(result) {
      const executed = this.controlledExecution
      if (!result || result.validation !== 'PASSED' || result.persistenceStatus !== 'SAVED' || !executed || executed.callId !== result.callId || !sameWorkspace(this, executed.identity) || !executed.fingerprint || executed.fingerprint !== JSON.stringify(this.getSnapshot())) throw new Error('执行结果或页面已变化，必须核实服务器草稿')
      this.draftVersion = result.draftVersion; this.loadedRevision = result.loadedRevision
      this.loadedSnapshotFingerprint = executed.fingerprint
      if (result.executedChange && !this.pendingChanges.some(c => c.operationId === result.callId)) {
        this.pendingChanges.push(result.executedChange)
        this.pendingActions.push(...(result.actions || []))
      }
    },
    async syncControlledResult(run, isCurrent = () => true) {
      const identity = this.workspaceIdentity(), result = run.lastControlledResult
      if (!result) return false
      const state = await agentWorkspace(identity.workbookId)
      if (!isCurrent() || !sameWorkspace(this, identity) || String(state.branchId) !== String(identity.branchId)) throw new Error('页面或任务核实操作已切换，保持保护')
      if (state.loadedRevision !== result.loadedRevision || state.draftVersion !== result.draftVersion) return false
      const manifest = run.lastControlledManifest
      if (manifest && manifest.structurePatch) {
        if (manifest.callId !== result.callId || result.validation !== 'PASSED' || result.persistenceStatus !== 'SAVED') throw new Error('RESULT_UNKNOWN: 结构调用缺少可信保存结果')
        const patch = manifest.structurePatch
        if (this.loadedRevision === result.loadedRevision && this.draftVersion === result.draftVersion) {
          if (JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledStructureSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 结构保存后页面已变化，保持保护')
          }
          if (patch.type === 'deleteSheet' && this.getSnapshot().activeSheet === patch.sheetId) {
            const restored = await this.reloadAgentDraft(isCurrent, { skipPreserve: true })
            if (!isCurrent() || restored.loadedRevision !== result.loadedRevision || this.getSnapshot().activeSheet !== patch.fallbackSheetId || !sameControlledStructureSnapshot(this.getSnapshot(), restored.snapshot, patch)) throw new Error('RESULT_UNKNOWN: 删除后活动 Sheet 恢复失败，保持保护')
          }
          this.agentSyncRequired = false
          return true
        }
        const executed = this.controlledExecution && this.controlledExecution.callId === result.callId ? this.controlledExecution : null
        if (executed) {
          if (!sameWorkspace(this, executed.identity) || !executed.fingerprint || executed.fingerprint !== JSON.stringify(this.getSnapshot()) || !sameControlledStructureSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 结构执行与服务器草稿不一致，保持保护')
          }
        } else {
          if (manifest.loadedRevision !== this.loadedRevision || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledStructureTransition(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 结构恢复含目标外变化，保持保护')
          }
        }
        const reloaded = await this.reloadAgentDraft(isCurrent, { skipPreserve: !!executed })
        if (!isCurrent() || reloaded.loadedRevision !== result.loadedRevision || reloaded.draftVersion !== result.draftVersion || !sameControlledStructureSnapshot(this.getSnapshot(), reloaded.snapshot, patch)) {
          this.agentSyncRequired = true; this.lockAgentWorkspace(true)
          throw new Error('RESULT_UNKNOWN: 结构重载与可信草稿不一致，保持保护')
        }
        return true
      }
      if (manifest && manifest.mergePatch) {
        if (manifest.callId !== result.callId || result.validation !== 'PASSED' || result.persistenceStatus !== 'SAVED') throw new Error('RESULT_UNKNOWN: 合并调用缺少可信保存结果')
        const patch = manifest.mergePatch
        if (this.loadedRevision === result.loadedRevision && this.draftVersion === result.draftVersion) {
          if (JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledMergeSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 合并保存后页面已变化，保持保护')
          }
          this.agentSyncRequired = false
          return true
        }
        const executed = this.controlledExecution && this.controlledExecution.callId === result.callId ? this.controlledExecution : null
        if (executed) {
          if (!sameWorkspace(this, executed.identity) || !executed.fingerprint || executed.fingerprint !== JSON.stringify(this.getSnapshot()) || !sameControlledMergeSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 合并执行与服务器草稿不一致，保持保护')
          }
        } else {
          if (manifest.loadedRevision !== this.loadedRevision || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledMergeTransition(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 合并恢复含目标外变化，保持保护')
          }
        }
        const reloaded = await this.reloadAgentDraft(isCurrent, { skipPreserve: !!executed })
        if (!isCurrent() || reloaded.loadedRevision !== result.loadedRevision || reloaded.draftVersion !== result.draftVersion || !sameControlledMergeSnapshot(this.getSnapshot(), reloaded.snapshot, patch)) {
          this.agentSyncRequired = true; this.lockAgentWorkspace(true)
          throw new Error('RESULT_UNKNOWN: 合并重载与可信草稿不一致，保持保护')
        }
        return true
      }
      if (manifest && manifest.formulaPatch) {
        if (manifest.callId !== result.callId || result.validation !== 'PASSED' || result.persistenceStatus !== 'SAVED') throw new Error('RESULT_UNKNOWN: 公式调用缺少可信保存结果')
        const patch = manifest.formulaPatch
        if (this.loadedRevision === result.loadedRevision && this.draftVersion === result.draftVersion) {
          if (JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledFormulaSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 公式保存后页面已变化，保持保护')
          }
          this.agentSyncRequired = false
          return true
        }
        const executed = this.controlledExecution && this.controlledExecution.callId === result.callId ? this.controlledExecution : null
        if (executed) {
          if (!sameWorkspace(this, executed.identity) || !executed.fingerprint || executed.fingerprint !== JSON.stringify(this.getSnapshot()) || !sameControlledFormulaSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 公式执行与服务器草稿不一致，保持保护')
          }
        } else {
          if (manifest.loadedRevision !== this.loadedRevision || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledFormulaTransition(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 公式恢复含目标外变化，保持保护')
          }
        }
        const reloaded = await this.reloadAgentDraft(isCurrent, { skipPreserve: !!executed })
        if (!isCurrent() || reloaded.loadedRevision !== result.loadedRevision || reloaded.draftVersion !== result.draftVersion || !sameControlledFormulaSnapshot(this.getSnapshot(), reloaded.snapshot, patch)) {
          this.agentSyncRequired = true; this.lockAgentWorkspace(true)
          throw new Error('RESULT_UNKNOWN: 公式重载与可信草稿不一致，保持保护')
        }
        return true
      }
      if (manifest && manifest.filterPatch) {
        if (manifest.callId !== result.callId || result.validation !== 'PASSED' || result.persistenceStatus !== 'SAVED') throw new Error('RESULT_UNKNOWN: 筛选调用缺少可信保存结果')
        const patch = manifest.filterPatch
        if (this.loadedRevision === result.loadedRevision && this.draftVersion === result.draftVersion) {
          if (JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledFilterSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 筛选保存后页面已变化，保持保护')
          }
          this.agentSyncRequired = false
          return true
        }
        const executed = this.controlledExecution && this.controlledExecution.callId === result.callId ? this.controlledExecution : null
        if (executed) {
          if (!sameWorkspace(this, executed.identity) || !executed.fingerprint || executed.fingerprint !== JSON.stringify(this.getSnapshot()) || !sameControlledFilterSnapshot(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 筛选执行与服务器草稿不一致，保持保护')
          }
        } else {
          if (manifest.loadedRevision !== this.loadedRevision || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint || !sameControlledFilterTransition(this.getSnapshot(), state.snapshot, patch)) {
            this.agentSyncRequired = true; this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 筛选恢复含目标外变化，保持保护')
          }
        }
        const reloaded = await this.reloadAgentDraft(isCurrent, { skipPreserve: !!executed })
        if (!isCurrent() || reloaded.loadedRevision !== result.loadedRevision || reloaded.draftVersion !== result.draftVersion || !sameControlledFilterSnapshot(this.getSnapshot(), reloaded.snapshot, patch)) {
          this.agentSyncRequired = true; this.lockAgentWorkspace(true)
          throw new Error('RESULT_UNKNOWN: 筛选重载与可信草稿不一致，保持保护')
        }
        return true
      }
      if (manifest && manifest.patch) {
        if (manifest.callId !== result.callId || result.validation !== 'PASSED' || result.persistenceStatus !== 'SAVED') throw new Error('RESULT_UNKNOWN: 格式调用缺少可信保存结果')
        // A later poll can see the same committed call after the first authoritative reload.
        // Verify the unchanged local baseline against that same server draft before acknowledging it again.
        if (this.loadedRevision === result.loadedRevision && this.draftVersion === result.draftVersion) {
          if (JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint ||
            !sameControlledFormatSnapshot(this.getSnapshot(), state.snapshot, manifest.patch)) {
            this.agentSyncRequired = true
            this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 格式保存后页面已变化，保持保护')
          }
          this.agentSyncRequired = false
          return true
        }
        const executed = this.controlledExecution && this.controlledExecution.callId === result.callId ? this.controlledExecution : null
        if (executed) {
          if (!sameWorkspace(this, executed.identity) || !executed.fingerprint || executed.fingerprint !== JSON.stringify(this.getSnapshot())) throw new Error('RESULT_UNKNOWN: 格式执行后页面已变化，保持保护')
          if (!sameControlledFormatSnapshot(this.getSnapshot(), state.snapshot, manifest.patch)) {
            this.agentSyncRequired = true
            this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 格式执行回读与服务器草稿不一致，保留页面并核实')
          }
        } else {
          if (manifest.loadedRevision !== this.loadedRevision || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint) throw new Error('RESULT_UNKNOWN: 格式恢复基线已变化，保持保护')
          if (!sameControlledFormatTransition(this.getSnapshot(), state.snapshot, manifest.patch)) {
            this.agentSyncRequired = true
            this.lockAgentWorkspace(true)
            throw new Error('RESULT_UNKNOWN: 格式草稿含目标外变化，保留页面并核实')
          }
        }
        const reloaded = await this.reloadAgentDraft(isCurrent, { skipPreserve: !!executed })
        if (!isCurrent() || reloaded.loadedRevision !== result.loadedRevision || reloaded.draftVersion !== result.draftVersion || !sameControlledFormatSnapshot(this.getSnapshot(), reloaded.snapshot, manifest.patch)) {
          this.agentSyncRequired = true
          this.lockAgentWorkspace(true)
          throw new Error('RESULT_UNKNOWN: 格式保存后服务器草稿与页面回读不一致，保持保护')
        }
        return true
      }
      if (!this.controlledExecution || this.controlledExecution.callId !== result.callId) {
        // Other pages may apply only a proved single committed transition to an unchanged baseline.
        if (!manifest || manifest.loadedRevision !== this.loadedRevision || JSON.stringify(this.getSnapshot()) !== this.loadedSnapshotFingerprint) return false
        await this.applyControlledWrite(manifest)
      }
      if (!isCurrent()) throw new Error('任务核实操作已切换，保持保护')
      await this.acceptControlledResult(result)
      if (!isCurrent()) throw new Error('任务核实操作已切换，保持保护')
      if (!sameControlledSnapshot(this.getSnapshot(), state.snapshot)) return false
      this.applyVersionStatus({ branchId: state.branchId, branchName: state.branchName, version: state.branchVersion,
        headCommitId: state.headCommitId, workbookVersion: state.workbookVersion, workingState: state.workingState }, true)
      this.agentSyncRequired = false
      return true
    },
    async applyAgentSnapshot(snapshot) {
      if (!this.agentLocked) throw new Error('工作区未锁定，拒绝执行')
      if (!this.univer || !this.univerAPI) throw new Error('表格引擎尚未就绪，保持保护状态')
      const checkpoint = this.getSnapshot()
      this.agentApplying = true
      this.aiExecutionInProgress = true
      try {
        // A bounded proposal is produced by the server's registered tools; never execute model code.
        this.loadUniverWorkbook(JSON.parse(JSON.stringify(snapshot)))
        await this.$nextTick()
        const hasFormulas = Object.values(snapshot.sheets || {}).some(sheet => Object.values(sheet.cellData || {}).some(row => Object.values(row).some(cell => cell && cell.f)))
        if (hasFormulas) {
          const engine = this.univerAPI.getFormula && this.univerAPI.getFormula()
          if (!engine || typeof engine.onCalculationResultApplied !== 'function') throw new Error('当前表格引擎不能确认公式计算完成，任务已暂停')
          await engine.onCalculationResultApplied(15000)
        }
        const actual = this.getSnapshot()
        if (!actual) throw new Error('执行后无法回读工作簿')
        return actual
      } catch (e) {
        if (checkpoint) this.loadUniverWorkbook(checkpoint)
        throw e
      } finally { this.agentApplying = false; this.aiExecutionInProgress = false }
    },
    async refreshAgentDraft() {
      return this.reloadAgentDraft()
    },
    async reloadAgentDraft(isCurrent = () => true, options = {}) {
      const identity = this.workspaceIdentity()
      this.agentSyncRequired = true
      this.lockAgentWorkspace(true)
      const state = await agentWorkspace(this.currentDocumentId)
      if (!isCurrent() || !sameWorkspace(this, identity) || String(state.workbookId) !== String(identity.workbookId) || String(state.branchId) !== String(identity.branchId)) throw new Error('工作簿、分支或任务核实操作已变化，忽略旧同步响应')
      if (!state.loadedRevision || !Number.isInteger(state.draftVersion) || !state.snapshot) throw new Error('服务器同步版本信息不完整')
      if (options.beforeApply && !options.beforeApply()) throw new Error('核实期间本地编辑或恢复身份已变化，暂不载入服务器草稿')
      if (!options.skipPreserve) this.preserveLocalDraft()
      await this.applyAgentSnapshot(state.snapshot)
      if (!isCurrent() || !sameWorkspace(this, identity)) throw new Error('工作簿或任务核实操作已变化，保持保护状态')
      this.applyVersionStatus({ branchId: state.branchId, branchName: state.branchName, version: state.branchVersion,
        headCommitId: state.headCommitId, workbookVersion: state.workbookVersion, workingState: state.workingState }, true)
      this.draftVersion = state.draftVersion
      this.loadedRevision = state.loadedRevision
      this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
      this.agentSyncRequired = false
      return state
    },
    workspaceIdentity() {
      return { workbookId: this.currentDocumentId, branchId: this.currentBranchId, generation: this.workspaceGeneration }
    },
    adoptSavedDraft(draft, snapshot) {
      this.draftVersion = draft.version
      this.loadedRevision = draft.loadedRevision || draft.contentHash
      this.loadedSnapshotFingerprint = JSON.stringify(snapshot)
    },
    preserveLocalDraft(force = false) {
      this.flushManualChanges(true)
      const snapshot = this.getSnapshot()
      if (!snapshot || (force !== true && JSON.stringify(snapshot) === this.loadedSnapshotFingerprint)) return
      const draft = { workbookId: this.currentDocumentId, branchId: this.currentBranchId, loadedRevision: this.loadedRevision,
        expectedDraftVersion: this.draftVersion, snapshot, plannedActions: this.pendingActions, executedChanges: this.pendingChanges, savedAt: Date.now() }
      this.conflictDrafts.push(draft)
      try { sessionStorage.setItem('agentReport:conflict:' + draft.workbookId + ':' + draft.savedAt, JSON.stringify(draft)) }
      catch (e) { throw new Error('本地编辑保留空间不足，已保持原内容和保护状态；请下载保留草稿') }
    },
    downloadConflictDrafts() {
      saveAs(new Blob([JSON.stringify(this.conflictDrafts)], { type: 'application/json;charset=utf-8' }), '保留的编辑草稿.json')
    },
    /** 初始化 Univer 表格引擎 */
    initUniver() {
      try {
        const container = this.$refs.univerContainer
        if (!container) {
          this.statusMessage = '错误：无法获取容器元素'
          return
        }

        const zhCNLocales = mergeLocales(
          {},
          UniverPresetSheetsCoreZhCN.default || UniverPresetSheetsCoreZhCN,
          sheetsConditionalFormattingZhCN.default || sheetsConditionalFormattingZhCN,
          sheetsFilterZhCN.default || sheetsFilterZhCN,
          sheetsDrawingZhCN.default || sheetsDrawingZhCN
        )

        const { univer, univerAPI } = createUniver({
          locale: LocaleType.ZH_CN,
          locales: {
            [LocaleType.ZH_CN]: zhCNLocales
          },
          theme: defaultTheme,
          presets: [
            UniverSheetsCorePreset({ container: container }),
            UniverSheetsConditionalFormattingPreset(),
            UniverSheetsFilterPreset(),
            UniverSheetsDrawingPreset()
          ]
        })

        this.univer = univer
        this.univerAPI = univerAPI
        this.registerManualChangeCapture()
        this.statusMessage = 'Univer 表格引擎初始化成功，请导入Excel文件或新建表格'
      } catch (error) {
        console.error('Univer 初始化失败:', error)
        this.statusMessage = 'Univer 初始化失败: ' + (error.message || String(error))
      }
    },

    /** 销毁 Univer 实例 */
    disposeUniver() {
      this.disposeManualChangeCapture()
      if (this.univer) {
        try {
          this.univer.dispose()
        } catch (e) {
          console.warn('销毁 Univer 实例时出错:', e)
        }
        this.univer = null
        this.univerAPI = null
        this.activeWorkbook = null
      }
    },

    /** 正确销毁指定工作簿 unit（Univer 顶层无 disposeUnit，须经实例服务） */
    disposeUnitById(unitId) {
      if (!unitId || !this.univer) return false
      try {
        const instanceService = this.univer._univerInstanceService
        if (instanceService && typeof instanceService.disposeUnit === 'function') {
          return instanceService.disposeUnit(unitId)
        }
      } catch (e) {
        console.warn('销毁工作簿时出错:', e)
      }
      return false
    },

    /** 重新创建 Univer 实例 */
    recreateUniver() {
      this.disposeUniver()
      this.$nextTick(() => {
        this.initUniver()
      })
    },

    /** 监听人工顶层 Command，并在 2 秒连续输入窗口内合并为一个变更组。 */
    registerManualChangeCapture() {
      this.disposeManualChangeCapture()
      if (!this.univerAPI || !this.univerAPI.Event) return
      const before = this.univerAPI.addEvent(this.univerAPI.Event.BeforeCommandExecute, event => {
        if ((this.historyPreview || (this.agentLocked && !this.agentApplying)) && event && event.type === 0 && String(event.id || '').indexOf('sheet.') === 0) {
          event.cancel = true
          return
        }
        if (!this.shouldCaptureManualCommand(event)) return
        if (!this.largeDataMode && !this.manualCommands.length) this.manualBeforeSnapshot = this.getSnapshot()
      })
      const after = this.univerAPI.addEvent(this.univerAPI.Event.CommandExecuted, event => {
        if (!this.shouldCaptureManualCommand(event)) return
        this.manualCommands.push({ id: event.id, type: event.type, params: event.params || {} })
        clearTimeout(this.manualCaptureTimer)
        this.manualCaptureTimer = setTimeout(() => this.flushManualChanges(), 2000)
      })
      this.changeCaptureDisposables = [before, after]
    },

    shouldCaptureManualCommand(event) {
      // CommandType.COMMAND = 0；选区 OPERATION 和内部 MUTATION 不重复记录。
      const commandId = String((event && event.id) || '')
      return !!event && event.type === 0 && !NON_MUTATING_SHEET_COMMANDS.has(commandId) &&
        !this.suspendChangeCapture && !this.aiExecutionInProgress && !this.historyPreview && !this.agentLocked &&
        this.hasData && !!this.currentDocumentId && commandId.indexOf('sheet.') === 0
    },

    disposeManualChangeCapture() {
      clearTimeout(this.manualCaptureTimer)
      this.manualCaptureTimer = null
      ;(this.changeCaptureDisposables || []).forEach(item => {
        try { if (item && typeof item.dispose === 'function') item.dispose() } catch (e) { /* ignore */ }
      })
      this.changeCaptureDisposables = []
      this.manualCommands = []
      this.manualBeforeSnapshot = null
    },

    flushManualChanges(skipAutosave) {
      if (!this.manualCommands.length || this.suspendChangeCapture || this.aiExecutionInProgress) return
      const commands = this.manualCommands.slice()
      const before = this.manualBeforeSnapshot
      const after = this.largeDataMode ? null : this.getSnapshot()
      this.manualCommands = []
      this.manualBeforeSnapshot = null
      this.manualCaptureTimer = null
      const capture = this.largeDataMode
        ? buildLightweightManualChanges(commands)
        : buildManualChanges(commands, before, after)
      if (!capture.changes.length) return
      this.pendingChanges = this.pendingChanges.concat(capture.changes)
      if (!skipAutosave) this.autosaveWorkingState()
      this.statusMessage = this.autoSaveEnabled === false
        ? '已记录 ' + capture.changes.length + ' 项修改（自动保存已关闭，请手动保存）'
        : (this.largeDataMode
          ? '大数据模式：已记录修改，将在停止操作 10 分钟后合并保存'
          : '已记录 ' + capture.changes.length + ' 项人工修改（尚未提交）')
    },

    // ============ 文档持久化 ============
    /** 拉取文档列表 */
    fetchDocuments() {
      listWorkbooks().then((res) => {
        if (res && res.code === 200) {
          this.documents = res.data || []
        }
      }).catch((e) => {
        console.error('获取文档列表失败:', e)
      })
    },

    /** 获取当前表格快照 */
    getSnapshot() {
      try {
        const workbook = this.univerAPI.getActiveWorkbook()
        if (!workbook) return null
        let snapshot = null
        try {
          snapshot = workbook.save()
        } catch (e) {
          console.warn('使用 save() 获取快照失败，回退手动快照:', e)
        }
        if (!snapshot) snapshot = this.manualSnapshot()
        return snapshot
      } catch (e) {
        console.error('获取表格快照失败:', e)
        return null
      }
    },

    /** 保存当前表格到后端（showMsg 控制是否弹成功/失败提示） */
    saveCurrentWorkbook(showMsg) {
      if (this.agentLocked) return Promise.reject(new Error('请先停止或完成智能体任务'))
      if (!this.hasData || !this.univerAPI) {
        if (showMsg) this.$modal.msgWarning('没有可保存的数据')
        return Promise.resolve()
      }
      if (this.persistBusy) return Promise.resolve()
      // 已纳入版本管理的工作簿，“保存”只保存分支草稿，不生成 Commit，也不覆盖 HEAD。
      if (this.currentDocumentId) {
        this.flushManualChanges(true)
        // 复审 P3：手动“保存”是显式写操作，不受自动保存开关影响，直接走保存实现。
        return this.performAutosaveWorkingState(true).then(() => {
          this.statusMessage = '当前分支草稿已保存（尚未提交）'
          if (showMsg) this.$modal.msgSuccess('草稿保存成功')
        }).catch(e => {
          if (showMsg) this.$modal.msgError('草稿保存失败：' + (e.message || String(e)))
        })
      }
      const creationIdentity = this.workspaceIdentity(), creationFingerprint = JSON.stringify(this.getSnapshot())
      let createdDocumentId = null
      return this.runPersistTask('正在保存表格…', updateProgress => {
        if (!sameWorkspace(this, creationIdentity) || creationFingerprint !== JSON.stringify(this.getSnapshot()) || this.agentLocked || this.agentSyncRequired || this.historyPreview) throw new Error('首次保存前工作区已变化，未发送创建请求')
        updateProgress(12, '正在生成表格快照…')
        const snapshot = this.getSnapshot()
        if (!snapshot) throw new Error('获取表格快照失败')
        updateProgress(35, '正在整理大数据…')
        const payload = {
          workbookId: this.currentDocumentId || null,
          name: this.currentDocumentName || snapshot.name || '未命名文档',
          type: this.currentDocumentType || 'created',
          version: this.currentDocumentVersion,
          content: JSON.stringify(snapshot)
        }
        updateProgress(48, '正在上传表格数据…')
        return saveWorkbook(payload, percent => {
          updateProgress(48 + Math.round(percent * 0.42), percent >= 100 ? '正在等待服务器完成保存…' : '正在上传表格数据…')
        }).then(res => {
          if (!res || res.code !== 200 || !res.data) throw new Error((res && res.msg) || '保存失败')
          createdDocumentId = res.data.workbookId
          return res
        })
      }).then((res) => {
        if (!sameWorkspace(this, creationIdentity) || creationFingerprint !== JSON.stringify(this.getSnapshot()) || this.agentLocked || this.agentSyncRequired || this.historyPreview) {
          this.fetchDocuments()
          throw new Error('新文档已创建（ID ' + createdDocumentId + '），页面已变化，未应用旧保存结果；请从文件列表核实')
        }
        if (res && res.code === 200 && res.data) {
          this.currentDocumentId = res.data.workbookId
          this.currentDocumentName = res.data.name
          this.currentDocumentType = res.data.type
          this.currentDocumentVersion = res.data.version
          this.statusMessage = '已保存：' + res.data.name
          this.loadVersionStatus(false)
          if (showMsg) this.$modal.msgSuccess('保存成功')
          this.fetchDocuments()
        } else {
          throw new Error((res && res.msg) || '保存失败')
        }
      }).catch((e) => {
        console.error('保存文档失败:', e)
        if (showMsg || createdDocumentId || sameWorkspace(this, creationIdentity)) this.$modal.msgError('保存失败：' + (e && e.message ? e.message : String(e)))
      })
    },

    /** 在浏览器完成一次绘制后再执行同步快照，确保进度层先显示。 */
    nextUiFrame() {
      return new Promise(resolve => {
        this.$nextTick(() => setTimeout(resolve, 50))
      })
    },

    /**
     * C4 切片 3：进度只由真实事件驱动——服务端 actualProgress 映射、开始/完成真实锚点；
     * percentage 传 null 时仅更新状态文案（执行器中途的 stage 百分比不再驱动进度条，绝不伪造中间百分比）。
     */
    updatePersistProgress(percentage, title) {
      if (percentage !== null && percentage !== undefined && Number.isFinite(Number(percentage))) {
        this.persistProgress = Math.min(100, Math.max(0, Math.round(Number(percentage))))
      }
      if (title) this.persistTitle = title
    },

    /** 归一化任务描述：兼容既有字符串标题、携带 effectId 的描述对象与 C5-D3 批次计划任务（batch 标记，
     *  runPersistTask 签名保持 (title, executor) 不变）。 */
    persistTaskDescription(title) {
      if (title && typeof title === 'object') {
        return { title: String(title.title || title.text || ''), effectId: title.effectId === undefined || title.effectId === null ? null : String(title.effectId), batch: title.batch === true }
      }
      return { title: String(title || ''), effectId: null, batch: false }
    },

    /** 服务端批次进度视图 → 遮罩状态消息（展示 totalBatches/persistedCount/effectStatus 与检查点、核实信息）。 */
    buildBatchStatusMessage(view, extra) {
      if (!view || typeof view !== 'object') return extra || ''
      const total = Number(view.totalBatches) || 0
      const persisted = Number(view.persistedCount) || 0
      const parts = ['批次 ' + persisted + '/' + total + ' 已物化']
      const checkpointState = view.checkpoint && view.checkpoint.state
      if (checkpointState === 'CHECKPOINT_SAVED') parts.push('检查点已保存')
      else if (checkpointState === 'COMMITTED') parts.push('检查点已提交')
      parts.push('effectStatus: ' + (view.effectStatus !== undefined && view.effectStatus !== null ? view.effectStatus : 'UNKNOWN'))
      if (extra) parts.push(extra)
      return parts.join('，')
    },

    /** 轮询等待（生产 1s；测试沙箱覆写为立即放行，c4-import-routing 的 waitServerImportPoll 同款模式）。 */
    waitBatchProgressPoll(ms) {
      return new Promise(resolve => {
        this.persistProgressTimer = setTimeout(() => {
          this.persistProgressTimer = null
          resolve()
        }, ms)
      })
    },

    /**
     * C4 切片 3：有界轮询服务端批次进度（1s × 300 次 = 5min）。
     * 进度只映射服务端 actualProgress；批次 journal=UNKNOWN 仅请求服务端核实（reconcileEffect，transportVersion=2），
     * 客户端绝不单方面宣布回滚；effectStatus 到服务端终态（SUCCEEDED/FAILED）或有界超时才终结，
     * 超时报结构化 BATCH_PROGRESS_TIMEOUT，不假完成。
     * 每步（等待前后、响应后）校验工作区失效语义（sameWorkspace 口径，与既有 workspaceIdentity 字段一致），失效即停止轮询返回 null。
     */
    async trackEffectBatchProgress(effectId, startIdentity, isStopped) {
      const reconciledBatchIndexes = new Set()
      let lastView = null
      for (let attempt = 1; attempt <= BATCH_PROGRESS_POLL_MAX_ATTEMPTS; attempt++) {
        if (isStopped() || !sameWorkspace(this, startIdentity)) return null
        await this.waitBatchProgressPoll(BATCH_PROGRESS_POLL_INTERVAL_MS)
        if (isStopped() || !sameWorkspace(this, startIdentity)) return null
        const view = await getEffectBatches(effectId)
        if (isStopped() || !sameWorkspace(this, startIdentity)) return null
        lastView = view
        let extra = ''
        // F4（终审 P2）：后端真实形态是 status='UNKNOWN' + journal='CHECKPOINT_SAVED'（journal 只表达
        // "检查点已保存"的展示语义）。判定必须按 status 契约，journal 继续用于展示，不得据其推断未知态。
        const isUnknownBatch = batch => {
          if (!batch) return false
          const status = String(batch.status === undefined || batch.status === null ? '' : batch.status).toUpperCase()
          const journal = String(batch.journal === undefined || batch.journal === null ? '' : batch.journal).toUpperCase()
          return status === 'UNKNOWN' || journal === 'UNKNOWN'
        }
        const unknownBatches = ((view && view.batches) || []).filter(batch =>
          isUnknownBatch(batch) && !reconciledBatchIndexes.has(batch.batchIndex))
        if (unknownBatches.length) {
          unknownBatches.forEach(batch => reconciledBatchIndexes.add(batch.batchIndex))
          // 未知态语义=需服务端核实：只请求 reconcile 并展示核实结果，绝不本地判定回滚。
          const reconciled = await reconcileEffect(effectId, 2)
          if (isStopped() || !sameWorkspace(this, startIdentity)) return null
          lastView = reconciled || view
          extra = '检测到状态未知批次，已请求服务端核实'
        }
        this.updatePersistProgress(
          lastView ? Math.min(100, Math.max(0, Math.round(Number(lastView.actualProgress) || 0))) : null,
          this.buildBatchStatusMessage(lastView, extra))
        const effectStatus = lastView && lastView.effectStatus !== undefined && lastView.effectStatus !== null ? String(lastView.effectStatus) : ''
        if (effectStatus === 'FAILED') {
          throw Object.assign(new Error('服务端批次处理失败（effectStatus: FAILED），请核实服务器批次状态后再操作'), { code: 'BATCH_EFFECT_FAILED' })
        }
        if (BATCH_PROGRESS_TERMINAL_EFFECT_STATUS.indexOf(effectStatus) >= 0) return lastView
      }
      throw Object.assign(new Error('BATCH_PROGRESS_TIMEOUT: 批次进度在 ' +
        Math.round(BATCH_PROGRESS_POLL_INTERVAL_MS * BATCH_PROGRESS_POLL_MAX_ATTEMPTS / 1000) + ' 秒内未到服务端终态' +
        '（已轮询 ' + BATCH_PROGRESS_POLL_MAX_ATTEMPTS + ' 次，最后 effectStatus ' +
        ((lastView && lastView.effectStatus) || '未知') + '）'), { code: 'BATCH_PROGRESS_TIMEOUT' })
    },

    runPersistTask(title, executor) {
      if (this.persistBusy) return Promise.reject(new Error('已有保存或提交任务正在进行'))
      this.cancelExcelImport()
      clearTimeout(this.autosaveTimer)
      this.autosaveTimer = null
      // C4 切片 3：任务描述可携带 effectId；签名保持 (title, executor) 不变。C5-D3：批次计划任务带 batch 标记。
      const desc = this.persistTaskDescription(title)
      this.persistBusy = true
      this.persistProgress = 5
      this.persistTitle = desc.title
      this.persistNote = desc.effectId ? '' : (desc.batch ? '批次计划执行中：进度为服务端批次事实（无定时增长），登记确认前无批次计数' : '处理中（无批次计数）')
      const startIdentity = this.workspaceIdentity()
      const update = (_percentage, nextTitle) => this.updatePersistProgress(null, nextTitle)
      let stopped = false
      const stopTracking = () => { stopped = true }
      const execution = this.nextUiFrame().then(() => executor(update))
      execution.catch(stopTracking)
      const tracking = desc.effectId
        ? this.trackEffectBatchProgress(desc.effectId, startIdentity, () => stopped)
        : Promise.resolve(null)
      // F1（终审 P1）：查询失败 ≠ 执行终止。旧实现用 Promise.all，进度查询一失败就整体 reject，
      // finally 在 350ms 后释放 persistBusy，而执行器仍在跑（EXECUTOR_RUNNING=true / PERSIST_BUSY=false），
      // 期间可再发起一次保存。改为"两边都收敛后再判定"：执行器未收敛时保护必须保持。
      const settle = promise => promise.then(
        value => ({ ok: true, value }),
        error => ({ ok: false, error })
      )
      return Promise.all([settle(execution), settle(tracking)])
        .then(([execResult, trackResult]) => {
          const error = !execResult.ok ? execResult.error : (!trackResult.ok ? trackResult.error : null)
          if (error) {
            stopTracking()
            // C5-D3：批次计划任务失败/取消文案（取消以 error.cancelled 标记，保护保持语义）
            this.persistTitle = desc.batch
              ? (error && error.cancelled === true ? '批量写入已停止（保护保持）' : '批量写入失败')
              : (desc.title.indexOf('提交') >= 0
                ? '提交失败'
                : (desc.title.indexOf('打开') >= 0 || desc.title.indexOf('切换') >= 0 ? '文件打开失败' : '保存失败'))
            this.persistNote = desc.batch ? String((error && error.message) || '') : (error && error.code ? '错误码：' + error.code : '')
            throw error
          }
          // 完成真实锚点：任务真实完成（effectId 任务还须批次到达服务端终态；批次计划任务还须双收敛锚点齐备）后才置 100。
          this.persistProgress = 100
          this.persistTitle = desc.batch ? '批量写入完成'
            : (desc.title.indexOf('提交') >= 0
              ? '提交完成'
              : (desc.title.indexOf('打开') >= 0 || desc.title.indexOf('切换') >= 0 ? '文件打开完成' : '保存完成'))
          this.persistNote = ''
          return execResult.value
        })
        .finally(() => {
          stopTracking()
          clearTimeout(this.persistProgressTimer)
          this.persistProgressTimer = null
          setTimeout(() => {
            this.persistBusy = false
            this.persistProgress = 0
            this.persistNote = ''
          }, 350)
        })
    },

    // ================= C5-D3：批次计划产品级进度与恢复（事实源=协调器事件携带的服务端投影） =================

    /** 批次计划事实 → 遮罩状态文案：真实 persistedCount/totalBatches + 逐 Sheet 完成计数 + 服务端 actualProgress 事实。 */
    buildBatchPlanStatusMessage(facts, extra) {
      if (!facts || typeof facts !== 'object') return extra || ''
      const total = Number(facts.totalBatches) || 0
      const persisted = Number(facts.persistedCount) || 0
      const parts = ['已保存 ' + persisted + '/' + total + ' 批（服务端事实）']
      if (Array.isArray(facts.sheets) && facts.sheets.length) {
        const completed = facts.sheets.filter(sheet => sheet && sheet.status === 'COMPLETED').length
        parts.push('Sheet ' + completed + '/' + facts.sheets.length + ' 完成')
      }
      if (facts.actualProgress !== undefined && facts.actualProgress !== null) parts.push('服务端 actualProgress ' + facts.actualProgress + '%')
      if (extra) parts.push(extra)
      return parts.join('，')
    },

    /**
     * 批次计划事实 → 产品级进度遮罩（B13：仅当前批次任务且工作区未切换时接纳；迟到/异工作区事实一律丢弃）。
     * 进度条映射真实 persistedCount/totalBatches（逐 Sheet 已保存批数之和/整计划总批数），事件驱动、无定时器；
     * 未收敛时封顶 99——服务器 actualProgress=100 仅作为事实记录进状态文案，执行器/本地接纳未收敛
     * 绝不置 100、绝不显示成功（§5.2 双收敛锚点）。
     */
    applyBatchPersistProgress(facts) {
      if (!facts || typeof facts !== 'object') return
      if (!this.batchPersistActive || !this.batchPersistIdentity) return
      if (!sameWorkspace(this, this.batchPersistIdentity)) return
      const total = Number(facts.totalBatches), persisted = Number(facts.persistedCount)
      const counted = !!facts.planId && Number.isFinite(total) && Number.isFinite(persisted) && total > 0 && persisted >= 0
      let extra = ''
      if (counted && persisted >= total) extra = '服务端账本已全部保存，等待执行收敛核实（未收敛不显示成功）'
      else if (facts.phase === 'failed' || facts.phase === 'cancelled' || facts.phase === 'cancelling') extra = String(facts.message || '')
      // C5-D3 复审 P1：遮罩卡片同步展示批次进度事实（persistedCount/total，与状态文案同源、不含客户端估算）
      this.batchPersistFact = counted ? '已保存 ' + persisted + '/' + total + ' 批（服务端事实）' : ''
      this.updatePersistProgress(counted ? Math.min(99, Math.round(persisted * 100 / total)) : null, this.buildBatchPlanStatusMessage(facts, extra))
    },

    /**
     * C5-D3：批次计划产品级执行任务——沿用 runPersistTask 双收敛既有实现（不新建并行进度机制）：
     * persistBusy/进度遮罩/失败收敛语义全部复用；executor=协调器 run()，进度只由 reportFact 事实通道驱动
     * （无 effectId → 不启动 C4 批次轮询）。成功前独立复核双收敛锚点（执行器收敛 + 服务端计划终态 +
     * 全 Sheet 收敛齐备才置成功）。本方法不触碰 agentLocked/agentSyncRequired——保护由调用方（面板）
     * 与协调器失败语义承担，工作区切换（B13）后迟到事实由 applyBatchPersistProgress 丢弃。
     */
    runBatchPersistTask(description, runCoordinator) {
      if (this.persistBusy) return Promise.reject(new Error('已有保存或提交任务正在进行'))
      if (this.batchPersistActive) return Promise.reject(new Error('已有批次计划任务正在进行'))
      if (typeof runCoordinator !== 'function') return Promise.reject(new Error('BATCH_PLAN_INVALID: 缺少批次协调执行器'))
      this.batchPersistIdentity = this.workspaceIdentity()
      this.batchPersistActive = true
      this.batchPersistFact = ''
      return this.runPersistTask(Object.assign({ title: '正在执行批量写入计划…' }, description, { batch: true }), async () => {
        const result = await runCoordinator(facts => this.applyBatchPersistProgress(facts))
        // 双收敛锚点兜底（协调器内部已核验，此处独立复核）：执行器收敛后仍须服务端计划终态 + 全 Sheet 收敛齐备才置成功
        const plan = result && result.plan
        const converged = !!plan && plan.status === 'COMPLETED' && plan.totalBatches > 0 && plan.persistedCount === plan.totalBatches &&
          Array.isArray(plan.sheets) && plan.sheets.length > 0 &&
          plan.sheets.every(sheet => !!sheet && sheet.status === 'COMPLETED' && sheet.totalBatches > 0 && sheet.persistedCount === sheet.totalBatches) &&
          plan.sheets.reduce((sum, sheet) => sum + (sheet.persistedCount || 0), 0) === plan.persistedCount
        if (!converged) throw new Error('RESULT_UNKNOWN: 批次计划结果未满足双收敛锚点（服务端计划终态或全 Sheet 收敛缺失），不显示成功，请核实计划状态')
        return result
      }).then(res => {
        this.batchPersistActive = false
        this.batchPersistIdentity = null
        this.batchPersistFact = ''
        return res
      }, e => {
        this.batchPersistActive = false
        this.batchPersistIdentity = null
        this.batchPersistFact = ''
        throw e
      })
    },

    /**
     * C5-D3：批次计划落盘事实核实（人工触发，不自动循环）。逐个未完成 Sheet effect 调用服务端 reconcile
     * （transportVersion:2，不带任何客户端事实声明），按服务端核实结果分类：
     *  · 仍有 UNKNOWN（服务端无法核实）或 DISPATCHED（租约有效、服务端未隔离的在途批次，复审 P1）→
     *    保持保护并提示（在途批次绝不标注"未落盘"），不接纳、不续派；
     *  · 全计划已保存 → 计划级收敛核查（getBatchPlan 身份 + COMPLETED + persistedCount==totalBatches）
     *    + 本地接纳（reload 跳过脏草稿保留——唯一本地差异是已服务端保存的批次）与最后完成 Sheet
     *    检查点版本核对，齐备才释放保护并接纳；
     *  · 存在已核实未落盘批次（PLANNED）→ 如实标注未落盘（不宣称回滚、不自动续派），保护保持。
     * 复审 P1 计划级重查模式：全部 Sheet 本地已 COMPLETED（无待核实 Sheet）但计划级收敛未确认
     * （如最终计划查询失败）时，不再拒绝——核实全部 effect Sheet（重查计划及最终检查点）后走上述
     * 计划级收敛核查与接纳路径；查询再失败如实报错且核实入口保持可用（可重试）。
     * 返回 {outcome, accepted, message, sheets}（sheets=合并服务端事实后的投影，供面板事实区更新）。
     */
    async reconcileBatchPlanFacts(plan) {
      if (!plan || !plan.planId || !Array.isArray(plan.sheets) || !plan.sheets.length) throw new Error('BATCH_RECOVERY_INVALID: 缺少批次计划身份或 Sheet 清单，保持保护')
      if (this.persistBusy) throw new Error('已有保存或提交任务正在进行，请稍后再核实')
      const identity = this.workspaceIdentity()
      this.agentSyncRequired = true
      this.lockAgentWorkspace(true)
      const pending = plan.sheets.filter(sheet => sheet && sheet.effectId && !(sheet.totalBatches > 0 && sheet.status === 'COMPLETED' && sheet.persistedCount === sheet.totalBatches))
      // C5-D3 复审 P1：全部 Sheet 本地已 COMPLETED（无待核实 Sheet）但计划级收敛未确认（如最终计划查询失败）
      // 时不再抛 BATCH_RECOVERY_INVALID 卡死恢复——进入计划级重查模式：核实全部持有 effect 身份的 Sheet
      //（取服务端事实与最终检查点）→ 计划级收敛核查 → 既有接纳路径（reload+版本核对）；查询再失败如实
      // 报错且核实入口保持可用（可重试）。
      const targets = pending.length ? pending : plan.sheets.filter(sheet => sheet && sheet.effectId)
      if (!targets.length) throw new Error('BATCH_RECOVERY_INVALID: 没有待核实的批次任务（全部 Sheet 已完成或尚未创建），保护保持')
      const verified = []
      for (const sheet of targets) {
        const view = await reconcileEffect(sheet.effectId, 2)
        if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略旧核实响应，保护保持')
        if (!view || typeof view !== 'object' || String(view.effectId) !== String(sheet.effectId)) throw new Error('RESULT_UNKNOWN: 核实响应身份与待核实 Sheet 不符，保持保护并核实')
        verified.push({ sheetIndex: sheet.sheetIndex, view })
      }
      const merged = plan.sheets.map(sheet => {
        const hit = verified.find(item => item.sheetIndex === sheet.sheetIndex)
        if (!hit) return Object.assign({}, sheet)
        const view = hit.view
        const batches = Array.isArray(view.batches) ? view.batches : []
        const complete = view.status === 'COMPLETED' && view.effectStatus === 'PERSISTED' && view.totalBatches > 0 && view.persistedCount === view.totalBatches
        const hasUnknown = batches.some(batch => batch && String(batch.status).toUpperCase() === 'UNKNOWN')
        // C5-D3 复审 P1：DISPATCHED（租约有效、服务端未隔离的在途批次）≠ 未落盘——与后端 reconcileRunLocked
        // 语义一致（仅租约失效/deadline 过后才隔离在途批次），归为在途待核实（VERIFY_REQUIRED）并保持保护；
        // 只有服务端明确核实为 PLANNED（无该批保存事实）才显示未落盘（STOPPED_UNSAVED）。
        const hasDispatched = batches.some(batch => batch && String(batch.status).toUpperCase() === 'DISPATCHED')
        return Object.assign({}, sheet, { totalBatches: view.totalBatches, persistedCount: view.persistedCount,
          status: complete ? 'COMPLETED' : ((hasUnknown || hasDispatched) ? 'VERIFY_REQUIRED' : 'STOPPED_UNSAVED') })
      })
      const unresolved = merged.filter(sheet => sheet.status === 'VERIFY_REQUIRED')
      if (unresolved.length) {
        // 分原因措辞：UNKNOWN=无法核实；DISPATCHED=在途（租约有效，服务端未隔离）——均保持保护、中性
        // 表述，绝不标注"未落盘"（无核实视图的遗留 VERIFY_REQUIRED Sheet 按无法核实归类，与既有口径一致）
        const unknownSheets = [], inFlightSheets = []
        for (const sheet of unresolved) {
          const item = verified.find(v => v.sheetIndex === sheet.sheetIndex)
          const batches = item && Array.isArray(item.view.batches) ? item.view.batches : []
          const hasUnknown = batches.some(batch => batch && String(batch.status).toUpperCase() === 'UNKNOWN')
          const hasDispatched = batches.some(batch => batch && String(batch.status).toUpperCase() === 'DISPATCHED')
          if (!hasUnknown && hasDispatched) inFlightSheets.push(sheet.sheetIndex)
          else unknownSheets.push(sheet.sheetIndex)
        }
        const parts = []
        if (unknownSheets.length) parts.push('Sheet ' + unknownSheets.join('、') + ' 的批次无法由服务端草稿哈希核实（保持 UNKNOWN）')
        if (inFlightSheets.length) parts.push('Sheet ' + inFlightSheets.join('、') + ' 存在在途批次（租约有效，服务端未隔离），请核实或等待')
        return { outcome: 'UNKNOWN', accepted: false,
          message: parts.join('；') + '；已保持保护，不接纳；请稍后重试核实或停止任务', sheets: merged }
      }
      const allComplete = merged.every(sheet => sheet.totalBatches > 0 && sheet.status === 'COMPLETED' && sheet.persistedCount === sheet.totalBatches)
      if (!allComplete) {
        const unsaved = merged.filter(sheet => sheet.status === 'STOPPED_UNSAVED')
        const notCreated = merged.filter(sheet => !sheet.effectId || sheet.status === 'NOT_STARTED')
        const parts = []
        if (unsaved.length) parts.push('Sheet ' + unsaved.map(sheet => sheet.sheetIndex).join('、') + ' 存在未落盘批次（服务器无该批保存事实）')
        if (notCreated.length) parts.push('Sheet ' + notCreated.map(sheet => sheet.sheetIndex).join('、') + ' 未开始执行')
        return { outcome: 'PLANNED', accepted: false,
          message: '已核实：' + parts.join('；') + '；已保存部分保留，未落盘部分不自动续派，保护保持', sheets: merged }
      }
      // 全计划已保存：计划级收敛核查（服务端终态锚点）→ 本地接纳（版本一致性锚点）→ 齐备才释放保护
      const final = await getBatchPlan(plan.planId)
      if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略计划核实响应，保护保持')
      if (!final || final.planId !== plan.planId || String(final.workbookId) !== String(identity.workbookId) || String(final.branchId) !== String(identity.branchId)) throw new Error('RESULT_UNKNOWN: 计划核实身份不符，保持保护并核实')
      const finalSheets = Array.isArray(final.sheets) && final.sheets.length === merged.length &&
        final.sheets.every(sheet => !!sheet && sheet.status === 'COMPLETED' && sheet.totalBatches > 0 && sheet.persistedCount === sheet.totalBatches)
      if (final.status !== 'COMPLETED' || !(final.totalBatches > 0) || final.persistedCount !== final.totalBatches || !finalSheets) {
        return { outcome: 'PLANNED', accepted: false,
          message: '计划尚未收敛（status=' + (final && final.status) + '，' + (final && final.persistedCount) + '/' + (final && final.totalBatches) + ' 批），保持保护并核实；不显示成功', sheets: merged }
      }
      const last = verified.reduce((acc, item) => (!acc || item.sheetIndex > acc.sheetIndex) ? item : acc, null)
      const checkpoint = last && last.view && last.view.checkpoint
      if (!checkpoint || !Number.isInteger(checkpoint.savedDraftVersion) || typeof checkpoint.contentHash !== 'string' || !checkpoint.contentHash) {
        throw new Error('RESULT_UNKNOWN: 核实响应缺少可核对的检查点版本，保持保护并核实')
      }
      const state = await this.reloadAgentDraft(() => sameWorkspace(this, identity), { skipPreserve: true, beforeApply: plan.canAdopt })
      if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，保持保护并核实')
      if (state.draftVersion !== checkpoint.savedDraftVersion || state.loadedRevision !== checkpoint.contentHash) {
        this.agentSyncRequired = true
        this.lockAgentWorkspace(true)
        throw new Error('RESULT_UNKNOWN: 本地接纳版本与服务器检查点不一致（draft ' + state.draftVersion + '/' + checkpoint.savedDraftVersion + '），保持保护并核实')
      }
      this.agentSyncRequired = false
      this.lockAgentWorkspace(false)
      return { outcome: 'PERSISTED', accepted: true,
        message: '已按服务端核实接纳：全部 Sheet 已保存（' + final.persistedCount + '/' + final.totalBatches + ' 批），工作区保护已释放', sheets: merged }
    },

    /**
     * C5-D3 复审三轮 P1（取消终态本地接纳编排）：服务端计划投影确认取消收敛（planStatus=CANCELLED）后，
     * 本地在释放保护前必须齐备三项——服务器草稿同步、版本核对、接纳。复用 reconcileBatchPlanFacts 全
     * PERSISTED 分支的既有采纳机制（reload 跳过脏草稿保留——唯一本地差异是已服务端保存的批次；最后完成
     * Sheet 检查点 savedDraftVersion/contentHash 与 reload 后工作区核对，齐备才释放保护并接纳）。计划级
     * 收敛核查按取消语义调整：取消计划终态为 CANCELLED 而非 COMPLETED，改为独立复核计划身份与服务端
     * 权威终态仍为 CANCELLED；逐 effect 服务端核实确认无 UNKNOWN（服务端无法核实的批次）与在途
     * DISPATCHED（租约有效未隔离）——存在任一即不接纳（保护保持、核实入口保留，可人工重试）。
     * 触发时机由面板承担（cancelConverged 且本地尚未接纳时自动一次；verifyBatchRecovery 人工重试路由至此）。
     * 不 persistBusy 门禁：取消收尾后产品级任务的 350ms 尾收口（persistBusy 仍 true）期间编排即可进行，
     * 该窗口内并发保存已被 persistBusy 拒绝；并发批次任务由 batchPersistActive 拒绝。
     * 返回 {outcome, accepted, message, sheets}（sheets=合并服务端事实后的投影，供面板事实区更新）。
     */
    async adoptCancelledBatchPlan(plan) {
      if (!plan || !plan.planId || !Array.isArray(plan.sheets) || !plan.sheets.length) throw new Error('BATCH_RECOVERY_INVALID: 缺少批次计划身份或 Sheet 清单，保持保护')
      if (this.batchPersistActive) throw new Error('已有批次计划任务正在进行，请稍后再核实')
      const identity = this.workspaceIdentity()
      this.agentSyncRequired = true
      this.lockAgentWorkspace(true)
      const targets = plan.sheets.filter(sheet => sheet && sheet.effectId)
      if (!targets.length) throw new Error('BATCH_RECOVERY_INVALID: 计划投影缺少 effect 身份，无法核对服务器检查点，保持保护并核实')
      const verified = []
      for (const sheet of targets) {
        const view = await reconcileEffect(sheet.effectId, 2)
        if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略旧核实响应，保护保持')
        if (!view || typeof view !== 'object' || String(view.effectId) !== String(sheet.effectId)) throw new Error('RESULT_UNKNOWN: 核实响应身份与待核实 Sheet 不符，保持保护并核实')
        verified.push({ sheetIndex: sheet.sheetIndex, view })
      }
      // 合并服务端事实（投影形状与 reconcileBatchPlanFacts 一致；非阻断 Sheet 保留取消投影状态——
      // 已保存事实 + 未执行 Sheet 保留展示，不得清空；complete 以服务端核实为准，事实优先）
      const merged = plan.sheets.map(sheet => {
        const hit = verified.find(item => item.sheetIndex === sheet.sheetIndex)
        if (!hit) return Object.assign({}, sheet)
        const view = hit.view
        const batches = Array.isArray(view.batches) ? view.batches : []
        const complete = view.status === 'COMPLETED' && view.effectStatus === 'PERSISTED' && view.totalBatches > 0 && view.persistedCount === view.totalBatches
        const hasUnknown = batches.some(batch => batch && String(batch.status).toUpperCase() === 'UNKNOWN')
        const hasDispatched = batches.some(batch => batch && String(batch.status).toUpperCase() === 'DISPATCHED')
        return Object.assign({}, sheet, { totalBatches: view.totalBatches, persistedCount: view.persistedCount,
          status: complete ? 'COMPLETED' : ((hasUnknown || hasDispatched) ? 'VERIFY_REQUIRED' : (sheet.status || 'STOPPED_UNSAVED')) })
      })
      const unresolved = merged.filter(sheet => sheet.status === 'VERIFY_REQUIRED')
      if (unresolved.length) {
        // 与 reconcileBatchPlanFacts 同口径：UNKNOWN=无法核实；DISPATCHED=在途（租约有效，服务端未隔离）——
        // 取消不豁免在途/未知核实，保护保持、核实入口保留，绝不接纳未核实事实
        const unknownSheets = [], inFlightSheets = []
        for (const sheet of unresolved) {
          const item = verified.find(v => v.sheetIndex === sheet.sheetIndex)
          const batches = item && Array.isArray(item.view.batches) ? item.view.batches : []
          const hasUnknown = batches.some(batch => batch && String(batch.status).toUpperCase() === 'UNKNOWN')
          const hasDispatched = batches.some(batch => batch && String(batch.status).toUpperCase() === 'DISPATCHED')
          if (!hasUnknown && hasDispatched) inFlightSheets.push(sheet.sheetIndex)
          else unknownSheets.push(sheet.sheetIndex)
        }
        const parts = []
        if (unknownSheets.length) parts.push('Sheet ' + unknownSheets.join('、') + ' 的批次无法由服务端草稿哈希核实（保持 UNKNOWN）')
        if (inFlightSheets.length) parts.push('Sheet ' + inFlightSheets.join('、') + ' 存在在途批次（租约有效，服务端未隔离），请核实或等待')
        return { outcome: 'UNKNOWN', accepted: false,
          message: parts.join('；') + '；已保持保护，不接纳；请稍后重试核实', sheets: merged }
      }
      // 计划级核查（取消语义）：身份 + 服务端权威终态仍为 CANCELLED（面板 planStatus 来自取消投影事件，
      // 此处独立复核；若服务端终态已变化——如全部保存后计划实际收敛为 COMPLETED——取消接纳不适用，
      // 如实报告并保留核实入口，由既有计划级核实路径接管）
      const final = await getBatchPlan(plan.planId)
      if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略计划核实响应，保护保持')
      if (!final || final.planId !== plan.planId || String(final.workbookId) !== String(identity.workbookId) || String(final.branchId) !== String(identity.branchId)) throw new Error('RESULT_UNKNOWN: 计划核实身份不符，保持保护并核实')
      if (final.status !== 'CANCELLED') {
        return { outcome: 'NOT_CANCELLED', accepted: false,
          message: '计划服务端终态已变化（status=' + (final && final.status) + '），取消接纳不适用；已保持保护，请通过核实入口重新核实', sheets: merged }
      }
      // 最后完成 Sheet 检查点：persistedCount>0 的已核实 Sheet 中 sheetIndex 最大者（其检查点=服务器草稿
      // 当前版本）；全计划未保存任何批次时服务器草稿=计划基线，取首个 effect Sheet 的基线检查点
      // （续派 Sheet 的初始检查点继承上一 Sheet 终态，见协调器版本接续三元组）
      const persistedViews = verified.filter(item => (item.view.persistedCount || 0) > 0)
      const last = persistedViews.length
        ? persistedViews.reduce((acc, item) => (!acc || item.sheetIndex > acc.sheetIndex) ? item : acc, null)
        : verified.reduce((acc, item) => (!acc || item.sheetIndex < acc.sheetIndex) ? item : acc, null)
      const checkpoint = last && last.view && last.view.checkpoint
      if (!checkpoint || !Number.isInteger(checkpoint.savedDraftVersion) || typeof checkpoint.contentHash !== 'string' || !checkpoint.contentHash) {
        throw new Error('RESULT_UNKNOWN: 核实响应缺少可核对的检查点版本，保持保护并核实')
      }
      const state = await this.reloadAgentDraft(() => sameWorkspace(this, identity), { skipPreserve: true, beforeApply: plan.canAdopt })
      if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，保持保护并核实')
      if (state.draftVersion !== checkpoint.savedDraftVersion || state.loadedRevision !== checkpoint.contentHash) {
        this.agentSyncRequired = true
        this.lockAgentWorkspace(true)
        throw new Error('RESULT_UNKNOWN: 本地接纳版本与服务器检查点不一致（draft ' + state.draftVersion + '/' + checkpoint.savedDraftVersion + '），保持保护并核实')
      }
      this.agentSyncRequired = false
      this.lockAgentWorkspace(false)
      const persistedTotal = merged.reduce((sum, sheet) => sum + (sheet.persistedCount || 0), 0)
      return { outcome: 'CANCELLED_SYNCED', accepted: true,
        message: '已取消并完成本地接纳：已保存部分（' + persistedTotal + ' 批）保留为事实，未执行批次不再派发，工作区保护已释放', sheets: merged }
    },

    /** 打开文档 */
    loadDocument(doc) {
      if (this.agentLocked) return this.$modal.msgWarning('任务运行或待核实期间不能切换工作簿')
      if (!doc || !doc.workbookId || this.persistBusy) return
      if (String(doc.workbookId) === String(this.currentDocumentId) && !this.historyPreview) return
      // 复审 P3：自动保存关闭且有未保存修改（含 2s 合并窗口内的 manualCommands）时阻止切换；
      // 不自动保存、不静默丢弃，提示用户先手动“保存”。
      if (shouldBlockForUnsaved({ autoSaveEnabled: this.autoSaveEnabled, pendingCount: this.unsavedEditCount() })) {
        return this.$modal.msgWarning(UNSAVED_BLOCK_MESSAGE)
      }
      const targetWorkbookId = doc.workbookId
      const loadGeneration = ++this.workspaceGeneration
      this.runPersistTask('正在切换文件…', updateProgress => {
        // 切换前先收口当前编辑，避免大数据模式尚未触发的延迟保存丢失。
        this.flushManualChanges(true)
        // 复审 P3：关闭自动保存时不得在切换流程里替用户保存；若等待 UI 帧期间出现未捕获修改，停止切换。
        if (this.autoSaveEnabled === false && this.pendingChanges.length) throw new Error(UNSAVED_BLOCK_MESSAGE)
        let saveCurrent = Promise.resolve()
        if (this.currentDocumentId && this.currentBranchId && this.pendingChanges.length) {
          const previousWorkbookId = this.currentDocumentId
          updateProgress(8, '正在保存当前文件的修改…')
          const snapshot = this.getSnapshot()
          if (!snapshot) throw new Error('无法保存当前文件的修改')
          const identity = this.workspaceIdentity()
          const payload = workingStatePayload(this, snapshot)
          saveCurrent = saveWorkingState(previousWorkbookId, payload, percent => {
            updateProgress(8 + Math.round(percent * 0.2), '正在保存当前文件的修改…')
          }).then(res => {
            if (!res || res.code !== 200) throw new Error((res && res.msg) || '当前文件保存失败')
            if (!sameWorkspace(this, identity)) throw new Error('工作簿已变化，忽略旧保存响应')
            this.adoptSavedDraft(res.data, snapshot)
          })
        }
        return saveCurrent.then(() => {
          updateProgress(32, '正在下载目标文件…')
          // 文档内容和版本状态并行获取，避免串行等待。
          return Promise.all([
            getWorkbook(targetWorkbookId),
            getVersionStatus(targetWorkbookId).catch(() => null)
          ])
        }).then(results => {
          if (loadGeneration !== this.workspaceGeneration) throw new Error('文件加载已过期，忽略旧响应')
          const workbookRes = results[0]
          const statusRes = results[1]
          if (!workbookRes || workbookRes.code !== 200 || !workbookRes.data) {
            throw new Error((workbookRes && workbookRes.msg) || '加载文档失败')
          }
          const wb = workbookRes.data
          const status = statusRes && statusRes.code === 200 ? statusRes.data : null
          if (!status || !status.loadedRevision || !status.content) throw new Error('无法获取一致的文件内容与版本，请稍后重试')
          const draft = status && status.workingState
          const content = status.content
          if (!content) throw new Error('文档内容为空')
          updateProgress(55, draft && draft.content ? '正在解析未提交草稿…' : '正在解析文件数据…')
          const snapshot = JSON.parse(content)
          updateProgress(68, '正在构建大数据表格…')
          this.preserveLocalDraft()
          this.currentDocumentId = wb.workbookId
          this.currentDocumentName = wb.name
          this.currentDocumentType = wb.type
          this.currentDocumentVersion = wb.version
          this.loadUniverWorkbook(snapshot)
          this.applyVersionStatus(status, true)
          this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
          this.historyPreview = false
          updateProgress(94, '正在完成文件切换…')
          this.statusMessage = draft && draft.content
            ? '已打开并恢复未提交草稿：' + wb.name
            : '已打开：' + wb.name
          return wb
        })
      }).catch((e) => {
        console.error('加载文档失败:', e)
        this.$modal.msgError('加载文档失败：' + (e.message || String(e)))
      })
    },

    /** 删除文档 */
    deleteDocument(doc) {
      if (!doc || !doc.workbookId) return
      this.$modal.confirm('确认删除文档「' + doc.name + '」？').then(() => {
        deleteWorkbook(doc.workbookId).then((res) => {
          if (res && res.code === 200) {
            this.$modal.msgSuccess('删除成功')
            if (this.currentDocumentId === doc.workbookId) {
              this.currentDocumentId = null
              this.currentDocumentName = ''
              this.currentDocumentType = ''
          this.currentDocumentVersion = null
          this.resetVersionState()
            }
            this.fetchDocuments()
          } else {
            this.$modal.msgError((res && res.msg) || '删除失败')
          }
        }).catch((e) => {
          console.error('删除文档失败:', e)
          this.$modal.msgError('删除失败')
        })
      }).catch(() => {})
    },

    /** 打开重命名对话框 */
    openRenameDialog(doc) {
      if (!doc || !doc.workbookId) return
      this.renameTarget = doc
      this.renameName = doc.name || ''
      this.renameDialogVisible = true
    },

    /** 确认重命名 */
    confirmRename() {
      const name = (this.renameName || '').trim()
      if (!name) {
        this.$modal.msgWarning('文档名称不能为空')
        return
      }
      if (!this.renameTarget || !this.renameTarget.workbookId) {
        this.renameDialogVisible = false
        return
      }
      if (name === this.renameTarget.name) {
        this.renameDialogVisible = false
        return
      }
      this.renameLoading = true
      renameWorkbook({ workbookId: this.renameTarget.workbookId, name }).then((res) => {
        if (res && res.code === 200 && res.data) {
          this.$modal.msgSuccess('重命名成功')
          if (this.currentDocumentId === res.data.workbookId) {
            this.currentDocumentName = res.data.name
            this.statusMessage = '已重命名：' + res.data.name
          }
          this.renameDialogVisible = false
          this.fetchDocuments()
        } else {
          this.$modal.msgError((res && res.msg) || '重命名失败')
        }
      }).catch((e) => {
        console.error('重命名失败:', e)
        this.$modal.msgError('重命名失败')
      }).finally(() => {
        this.renameLoading = false
      })
    },

    /** 生成不重复的文件名（与现有列表同名则追加时间戳） */
    uniqueName(base) {
      let name = (base || '未命名文档').trim()
      if (this.documents.some((d) => d.name === name)) {
        name = name + '_' + this.formatDate(new Date())
      }
      return name
    },

    getList() {},

    /** 上传前校验 */
    beforeUpload(file) {
      if (!file || !file.name) return false
      if (this.agentSyncRequired || this.persistBusy || this.historyPreview) { this.$modal.msgWarning('请先结束保存、预览或待核实状态再导入'); return false }
      if (this.agentLocked) { this.$modal.msgWarning('请先停止或完成智能体任务'); return false }
      const isExcel =
        file.name.endsWith('.xlsx') ||
        file.name.endsWith('.xls') ||
        file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
        file.type === 'application/vnd.ms-excel'
      if (!isExcel) {
        this.$modal.msgError('只能上传 Excel 文件（.xlsx 或 .xls）')
        return false
      }
      const isLt10M = file.size / 1024 / 1024 < 10
      if (!isLt10M) {
        // C4 切片 2 分流：≥10MB 的 .xlsx 不再拒绝，放行并路由到服务端导入链；100MB 为后端
        // SOURCE_BYTES 上限，超限在分流前即拒绝；.xls 大文件维持拒绝（服务端仅支持 .xlsx）。
        if (file.size > SERVER_IMPORT_MAX_BYTES) {
          this.$modal.msgError('文件大小不能超过 100MB（服务端导入上限）')
          return false
        }
        if (this.isServerLaneFile(file)) return true
        this.$modal.msgError('大文件请另存为 .xlsx 后导入（服务端仅支持 .xlsx）')
        return false
      }
      return true
    },

    cancelExcelImport() {
      const pending = this.pendingExcelImport
      this.pendingExcelImport = null
      this.excelImportGeneration++
      if (pending && pending.reader && pending.reader.readyState === 1) pending.reader.abort()
    },

    beginExcelImport(file) {
      if (!this.beforeUpload(file)) return null
      this.cancelExcelImport()
      const context = { generation: this.excelImportGeneration, identity: this.workspaceIdentity(),
        baseline: this.excelImportBaseline(), fingerprint: JSON.stringify(this.getSnapshot()), reader: null,
        serverLane: this.isServerLaneFile(file) }
      this.pendingExcelImport = context
      this.statusMessage = '正在解析 Excel 文件...'
      return context
    },

    excelImportBaseline() {
      return JSON.stringify([this.headCommitId, this.branchVersion, this.draftVersion, this.loadedRevision])
    },

    isExcelImportCurrent(context) {
      return context && this.pendingExcelImport === context && context.generation === this.excelImportGeneration &&
        sameWorkspace(this, context.identity) && !this.agentLocked && !this.agentSyncRequired && !this.persistBusy &&
        !this.historyPreview && context.baseline === this.excelImportBaseline() &&
        context.fingerprint === JSON.stringify(this.getSnapshot())
    },

    expireExcelImport(context) {
      if (this.pendingExcelImport !== context) return
      this.cancelExcelImport()
      if (sameWorkspace(this, context.identity) && !this.agentLocked && !this.agentSyncRequired && !this.persistBusy && !this.historyPreview) {
        this.statusMessage = '导入期间工作区已变化，当前内容已保留；请重新选择文件'
        this.$modal.msgWarning(this.statusMessage)
      }
    },

    failExcelImport(context, error) {
      if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
      this.cancelExcelImport()
      this.statusMessage = '导入失败：' + (error.message || String(error))
      this.$modal.msgError(this.statusMessage)
    },

    /** 每次选择只启动本地解析，不向 upload 的占位地址提交文件。 */
    handleFileChange(file) {
      if (file && file.raw) return this.importExcelWithXLSX(file.raw)
    },

    importExcelWithXLSX(file) {
      // C4 切片 2 分流：≥10MB 的 .xlsx 交服务端导入链，本地解析通道保持零改动。
      if (this.isServerLaneFile(file)) return this.importExcelViaServer(file)
      const context = this.beginExcelImport(file)
      if (!context) return
      try {
        const reader = new FileReader()
        context.reader = reader
        reader.onload = e => {
          if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
          let snapshot
          try {
            const workbook = XLSX.read(new Uint8Array(e.target.result), { type: 'array' })
            snapshot = this.convertXlsxWorkbookToUniverData(workbook, file.name)
          } catch (error) {
            if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
            this.statusMessage = 'XLSX 解析失败，尝试备用方案...'
            this.importExcelWithLuckyExcel(file, context)
            return
          }
          this.completeExcelImport(snapshot, file, context, false)
        }
        reader.onerror = () => this.failExcelImport(context, new Error('文件读取失败'))
        reader.onabort = () => this.failExcelImport(context, new Error('文件读取已取消'))
        reader.readAsArrayBuffer(file)
      } catch (error) { this.failExcelImport(context, error) }
      return context
    },

    importExcelWithLuckyExcel(file, existingContext) {
      const context = existingContext || this.beginExcelImport(file)
      if (!context) return
      if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
      context.reader = null
      // A parser may call success/error more than once; only its first callback is eligible.
      let received = false
      try {
        LuckyExcel.transformExcelToLucky(file, result => {
          if (received) return
          received = true
          if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
          if (!result || !result.sheets || !result.sheets.length) return this.failExcelImport(context, new Error('文件中没有有效数据'))
          let snapshot
          try { snapshot = this.convertLuckyJsonToUniver(result, file.name) }
          catch (error) { this.failExcelImport(context, error); return }
          this.completeExcelImport(snapshot, file, context, true)
        }, error => {
          if (received) return
          received = true
          this.failExcelImport(context, error || new Error('备用解析失败'))
        })
      } catch (error) { if (!received) this.failExcelImport(context, error) }
      return context
    },

    completeExcelImport(snapshot, file, context, fallback) {
      if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
      try {
        // Do not enter loadUniverWorkbook's delayed engine-recreation path with stale import data.
        if (!this.univer || !this.univerAPI) throw new Error('表格引擎尚未就绪，请稍后重新导入')
        if (!snapshot || !snapshot.sheetOrder || !snapshot.sheetOrder.length) throw new Error('文件中没有有效工作表')
        this.preserveLocalDraft(true)
      } catch (error) { this.failExcelImport(context, error); return }
      this.cancelExcelImport()
      try { this.loadUniverWorkbook(snapshot) }
      catch (error) {
        this.agentSyncRequired = true
        this.lockAgentWorkspace(true)
        this.statusMessage = '导入载入失败，原页面副本已保留，请下载草稿并重新打开文档'
        this.$modal.msgError(this.statusMessage)
        return
      }
      this.currentDocumentId = null
      this.currentDocumentName = this.uniqueName(snapshot.name || file.name)
      this.currentDocumentType = 'imported'
      this.currentDocumentVersion = null
      this.resetVersionState()
      // C4 切片 2：服务端分道的结果工作簿只含前 50 行预览，状态消息必须提示有界（本地分道消息零改动）。
      this.statusMessage = context && context.serverLane
        ? '服务端导入成功（预览有界：仅前 50 行，全量消费待后续批次）'
        : (fallback ? 'Excel 文件导入成功（备用方案）' : 'Excel 文件导入成功')
      this.$modal.msgSuccess('导入成功')
      if (!this.largeDataMode) this.saveCurrentWorkbook(false)
      else if (!context || !context.serverLane) this.statusMessage = 'Excel 导入成功，已自动启用大数据模式；请点击“保存”完成首次保存'
    },

    // ================= C4 切片 2：服务端导入链（≥10MB .xlsx 分流） =================
    // 链路：createImportJob（requestId 幂等键）→ 轮询 getImportJob（2s × 150 次 = 5min 上界，
    // 每步校验 isExcelImportCurrent）→ SUCCEEDED 后 previewImport(jobId, sourceContentHash, 50)
    //（有界预览，rows 固定 50 不得放大）→ 重放预览行构建 workbook 数据 → 经现有导入结果通道
    // completeExcelImport 建新档（与本地解析同一 loadUniverWorkbook/备份/失效语义，不绕过）。
    // 结果工作簿只含预览行，绝不把整本源保存进工作簿；FAILED/预算拒绝/超时均结构化展示 msg 原文，不吞错。

    /** 服务端分道判定：≥10MB 且 .xlsx（.xls 大文件维持拒绝，服务端仅支持 .xlsx）。 */
    isServerLaneFile(file) {
      return Boolean(file) && Number(file.size) >= SERVER_IMPORT_MIN_BYTES && /\.xlsx$/i.test(String(file.name || ''))
    },

    /** requestId 幂等键：c3- 前缀 + crypto.randomUUID，非安全上下文/旧浏览器降级随机串。 */
    genRequestId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return 'c3-' + crypto.randomUUID()
      } catch (e) { /* 降级 */ }
      return 'c3-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + '-' + Math.random().toString(36).slice(2, 10)
    },

    /** 轮询等待（生产 2s；测试沙箱覆写为立即放行）。 */
    waitServerImportPoll(ms) {
      return new Promise(resolve => setTimeout(resolve, ms))
    },

    async importExcelViaServer(file) {
      const context = this.beginExcelImport(file)
      if (!context) return
      try {
        this.statusMessage = '正在创建服务端导入任务...'
        const created = await createImportJob(file, this.genRequestId())
        if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
        const jobId = created && created.jobId !== undefined && created.jobId !== null ? String(created.jobId)
          : (created && created.id !== undefined && created.id !== null ? String(created.id) : '')
        // 字段契约（同 C3 验收页）：创建/查询响应字段名 sourceContentHash，预览查询参数名 sourceHash，两者同值。
        const sourceHash = created && created.sourceContentHash !== undefined && created.sourceContentHash !== null
          ? String(created.sourceContentHash)
          : (created && created.sourceHash !== undefined && created.sourceHash !== null ? String(created.sourceHash) : '')
        if (!jobId || !sourceHash) throw new Error('服务端导入任务创建返回缺少 jobId/sourceContentHash')
        this.statusMessage = '服务端正在解析文件（任务 ' + jobId + '）...'
        const job = await this.pollServerImportJob(jobId, context)
        if (!job) return // 工作区已失效：轮询内部已 expireExcelImport，链路取消
        this.statusMessage = '正在获取服务端导入预览（前 ' + SERVER_IMPORT_PREVIEW_ROWS + ' 行）...'
        const preview = await previewImport(jobId, sourceHash, SERVER_IMPORT_PREVIEW_ROWS)
        if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
        // C4 只读预览（D-C4-01 范围收缩）：不再把预览重放成可编辑工作簿，改为自有只读表格。
        // 理由（实证见 docs/acceptance/2026-11-09-D-C4-01-Spike报告-r2.md）：
        //   · UI 栈下 cellData 的 f 不注册引擎 → 可编辑工作簿里的公式永远不重算（陈旧值）；
        //   · 无提交前否决点、stopCalculation 不能真正暂停、SDK 无只读/保护写 API；
        //   · 因此"可编辑 + 公式正确"在本批不可保障，先交付真正只读的有界预览。
        this.openServerReadOnlyPreview(preview, file, jobId)
      } catch (error) {
        this.showServerImportError(context, error)
      }
    },

    /** 轮询至 SUCCEEDED/FAILED；每步（等待前后、响应后）校验 isExcelImportCurrent，失效即取消返回 null。 */
    async pollServerImportJob(jobId, context) {
      let lastStatus = ''
      for (let attempt = 1; attempt <= SERVER_IMPORT_POLL_MAX_ATTEMPTS; attempt++) {
        if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return null }
        await this.waitServerImportPoll(SERVER_IMPORT_POLL_INTERVAL_MS)
        if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return null }
        const job = await getImportJob(jobId)
        if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return null }
        lastStatus = job && job.status !== undefined && job.status !== null ? String(job.status) : ''
        if (lastStatus === 'SUCCEEDED') return job
        if (lastStatus === 'FAILED') throw this.buildServerImportFailureError(job)
      }
      throw Object.assign(new Error('IMPORT_POLL_TIMEOUT: 服务端导入任务在 ' +
        Math.round(SERVER_IMPORT_POLL_INTERVAL_MS * SERVER_IMPORT_POLL_MAX_ATTEMPTS / 1000) + ' 秒内未完成' +
        '（已轮询 ' + SERVER_IMPORT_POLL_MAX_ATTEMPTS + ' 次，最后状态 ' + (lastStatus || '未知') + '）'), { code: 'IMPORT_POLL_TIMEOUT' })
    },

    /** FAILED 任务失败原因提取：优先取服务端返回的失败原因字段，无则给结构化兜底描述。 */
    buildServerImportFailureError(job) {
      const reason = job && typeof job === 'object'
        ? [job.failReason, job.errorMessage, job.failMessage, job.reason, job.msg, job.message]
          .find(v => v !== undefined && v !== null && String(v).length)
        : null
      return new Error(String(reason || '服务端导入任务失败（status=FAILED，未返回失败原因）'))
    },

    /**
     * 由有界预览行构建 workbook 数据（行数=预览行数，绝不按整本源建）：
     * 口径同 C3 重放——布尔 JSON true/false → SDK 1/0；t=2 且 typeof v==='string' 的保精度字面量
     * 走文本通道 t=1（数字通道会把字符串物化成 Number，29 位字面量在重放即损）；f 原样保留
     * （与本地转换器同口径，缺 = 补 =）。
     */
    // C4 只读预览：把有界预览整理成自有只读表格的数据（不建文档、不写工作簿、不注册公式）。
    // 边界（写入 UI 与状态消息）：只展示服务端返回的前 N 行；不提供编辑、保存、公式重算；
    // 超出预览范围的行/列一律不呈现，避免把不完整数据当成完整工作簿。
    // 只读预览单元格文本：字符串原样（保精度字面量逐字符可见），数字用 String() 全精度，
    // 布尔/空值明确标注——不做任何数值格式化或截断。
    previewCellText(cell) {
      if (!cell) return ''
      if (cell.f) return String(cell.f) + '  [源缓存 ' + String(cell.v) + ']'
      if (typeof cell.v === 'string') return "'" + cell.v + "'"
      if (cell.v === null || cell.v === undefined) return '(空)'
      return String(cell.v)
    },
    openServerReadOnlyPreview(preview, file, jobId) {
      const records = preview && Array.isArray(preview.rows) ? preview.rows : []
      const colSet = new Set()
      const rows = records.map(record => {
        const cells = record.cells || {}
        Object.keys(cells).forEach(k => colSet.add(Number(k)))
        return { sheetId: record.sheetId, rowIndex: record.rowIndex, cells }
      })
      const allCols = [...colSet].filter(n => Number.isFinite(n)).sort((a, b) => a - b)
      const cols = allCols.slice(0, SERVER_PREVIEW_MAX_COLS)
      const cellCount = records.reduce((n, r) => n + Object.keys(r.cells || {}).length, 0)
      this.serverPreview = {
        jobId: jobId || null,
        fileName: (file && file.name) || '导入文件',
        returnedRows: preview && preview.returnedRows !== undefined ? preview.returnedRows : rows.length,
        totalRowCount: preview && preview.totalRowCount !== undefined ? preview.totalRowCount : null,
        requestedRows: preview && preview.requestedRows !== undefined ? preview.requestedRows : SERVER_IMPORT_PREVIEW_ROWS,
        limited: preview ? preview.limited !== false : true,
        note: (preview && preview.note) || '',
        cols,
        colCountTotal: allCols.length,
        colTruncated: allCols.length > cols.length,
        rowCount: rows.length,
        cellCount,
        rows
      }
      this.serverPreviewVisible = true
      // 结果工作簿/预览不得保存成整本源：这里根本不产生工作簿，仅呈现服务端有界预览。
      this.cancelExcelImport()
      this.statusMessage = '只读预览已生成：' +
        (this.serverPreview.returnedRows || rows.length) + ' 行' +
        (this.serverPreview.totalRowCount ? '（源共 ' + this.serverPreview.totalRowCount + ' 行）' : '') +
        '，不提供编辑、保存与公式重算'
    },
    showServerImportError(context, error) {
      if (!this.isExcelImportCurrent(context)) { this.expireExcelImport(context); return }
      this.cancelExcelImport()
      this.statusMessage = '服务端导入失败：' + this.describeServerImportError(error)
      this.$modal.msgError(this.statusMessage)
    },

    describeServerImportError(error) {
      const original = String((error && (error.message || error.msg)) || error || '')
      const code = error && error.code !== undefined && error.code !== null ? String(error.code) : ''
      const parts = []
      const budget = parseImportBudgetRefusal(original)
      if (budget) parts.push('类型 ' + budget.kind + ' / 上限 ' + budget.limit + ' / 观察值 ' + budget.observed)
      else {
        const head = /^([A-Z][A-Z0-9_]{3,})\s*:/.exec(original)
        if (head) parts.push(head[1])
      }
      if (code) parts.push('code=' + code)
      parts.push('msg 原文：' + original)
      return parts.join('；')
    },

    /** 转换 LuckyExcel 数据为 Univer 数据格式 */
    convertLuckyJsonToUniver(luckyJson, fileName) {
      const sheets = {}
      const sheetOrder = []

      luckyJson.sheets.forEach((sheet, index) => {
        const sheetId = 'sheet-' + index
        sheetOrder.push(sheetId)

        const cellData = {}
        const cellSource = sheet.celldata || sheet.data || []

        if (cellSource.length > 0) {
          if (
            Array.isArray(cellSource) &&
            typeof cellSource[0] === 'object' &&
            cellSource[0].r !== undefined
          ) {
            cellSource.forEach(cell => {
              const r = cell.r
              const c = cell.c
              if (!cellData[r]) cellData[r] = {}
              const v = cell.v || {}
              const rawValue = v.v !== undefined ? v.v : ''
              cellData[r][c] = {
                v: rawValue,
                t: typeof rawValue === 'number' ? 2 : typeof rawValue === 'boolean' ? 3 : 1,
                f: v.f ? (v.f.startsWith('=') ? v.f : '=' + v.f) : undefined
              }
            })
          } else if (Array.isArray(cellSource)) {
            cellSource.forEach((row, r) => {
              if (!Array.isArray(row)) return
              row.forEach((cell, c) => {
                if (!cell) return
                if (!cellData[r]) cellData[r] = {}
                const rawValue = cell.v !== undefined ? cell.v : (cell.m || '')
                cellData[r][c] = {
                  v: rawValue,
                  t: typeof rawValue === 'number' ? 2 : typeof rawValue === 'boolean' ? 3 : 1,
                  f: cell.f ? (cell.f.startsWith('=') ? cell.f : '=' + cell.f) : undefined
                }
              })
            })
          }
        }

        const mergeData = []
        if (sheet.config && sheet.config.merge) {
          Object.keys(sheet.config.merge).forEach(key => {
            const m = sheet.config.merge[key]
            mergeData.push({
              startRow: m.r,
              endRow: m.r + m.rs - 1,
              startColumn: m.c,
              endColumn: m.c + m.cs - 1
            })
          })
        }

        sheets[sheetId] = {
          id: sheetId,
          name: sheet.name || ('Sheet' + (index + 1)),
          rowCount: sheet.rowCount || (sheet.row && sheet.row.len) || 100,
          columnCount: sheet.columnCount || (sheet.column && sheet.column.len) || 26,
          cellData: cellData,
          mergeData: mergeData
        }
      })

      return {
        id: 'workbook-' + Date.now(),
        name: fileName || '工作簿',
        sheetOrder: sheetOrder,
        sheets: sheets,
        activeSheet: sheetOrder[0]
      }
    },

    /** 转换 XLSX workbook 到 Univer 数据 */
    convertXlsxWorkbookToUniverData(workbook, fileName) {
      const sheets = {}
      const sheetOrder = []

      workbook.SheetNames.forEach((sheetName, index) => {
        const sheetId = 'sheet-' + index
        sheetOrder.push(sheetId)
        const ws = workbook.Sheets[sheetName]
        const cellData = {}
        let maxRow = 0
        let maxCol = 0

        // 只遍历真实存在的单元格，避免对大范围稀疏表逐格探测空白区域。
        Object.keys(ws).forEach(cellAddr => {
          if (cellAddr.charAt(0) === '!' || !/^[A-Z]+[1-9]\d*$/i.test(cellAddr)) return
          const cell = ws[cellAddr]
          if (!cell) return
          const pos = XLSX.utils.decode_cell(cellAddr)
          const r = pos.r
          const c = pos.c
          if (!cellData[r]) cellData[r] = {}
          const t = cell.t === 'b' ? 3 : cell.t === 'n' || cell.t === 'd' ? 2 : 1
          const errors = { 0: '#NULL!', 7: '#DIV/0!', 15: '#VALUE!', 23: '#REF!', 29: '#NAME?', 36: '#NUM!', 42: '#N/A', 43: '#GETTING_DATA' }
          cellData[r][c] = {
            v: cell.t === 'e' ? (errors[cell.v] || cell.w || '#VALUE!') : cell.v !== undefined ? cell.v : (cell.w || ''),
            t: t,
            f: cell.f ? (cell.f.startsWith('=') ? cell.f : '=' + cell.f) : undefined
          }
          if (r > maxRow) maxRow = r
          if (c > maxCol) maxCol = c
        })

        const mergeData = []
        if (ws['!merges'] && ws['!merges'].length > 0) {
          ws['!merges'].forEach(m => {
            mergeData.push({
              startRow: m.s.r,
              endRow: m.e.r,
              startColumn: m.s.c,
              endColumn: m.e.c
            })
          })
        }

        sheets[sheetId] = {
          id: sheetId,
          name: sheetName,
          rowCount: Math.max(maxRow + 50, 100),
          columnCount: Math.max(maxCol + 10, 26),
          cellData: cellData,
          mergeData: mergeData
        }
      })

      return {
        id: 'workbook-' + Date.now(),
        name: fileName || '工作簿',
        sheetOrder: sheetOrder,
        sheets: sheets,
        activeSheet: sheetOrder[0]
      }
    },

    /** 加载 Univer 工作簿数据 */
    loadUniverWorkbook(workbookData) {
      if (!this.univer || !this.univerAPI) {
        this.recreateUniver()
        const self = this
        setTimeout(() => {
          self.loadUniverWorkbook(workbookData)
        }, 500)
        return
      }

      try {
        this.suspendChangeCapture = true
        this.applyDataMode(workbookData)
        this.disposeUnitById(this.currentWorkbookId)

        const workbook = this.univer.createUnit(UniverInstanceType.UNIVER_SHEET, workbookData)
        // 优先用 facade FWorkbook（含 setValue/merge 等方法），facade 不可用时退回核心 workbook
        this.activeWorkbook = (this.univerAPI.getActiveWorkbook && this.univerAPI.getActiveWorkbook()) || workbook
        if (workbook && typeof workbook.getUnitId === 'function') {
          this.currentWorkbookId = workbook.getUnitId()
        } else if (workbookData.id) {
          this.currentWorkbookId = workbookData.id
        }
        this.hasData = true
      } catch (error) {
        console.error('创建 Univer 工作簿失败:', error)
        throw error
      } finally {
        this.$nextTick(() => { this.suspendChangeCapture = false })
      }
    },

    /** 根据实际有值的单元格自动切换大数据模式。 */
    applyDataMode(workbookData) {
      const stats = {
        sheetCount: 0,
        populatedCells: 0,
        maxUsedRows: 0,
        maxUsedColumns: 0,
        sheets: {}
      }
      const sheets = (workbookData && workbookData.sheets) || {}
      const ids = (workbookData && workbookData.sheetOrder) || Object.keys(sheets)
      ids.forEach(sheetId => {
        const sheet = sheets[sheetId] || {}
        const cellData = sheet.cellData || {}
        let populatedCells = 0
        let maxUsedRows = 0
        let maxUsedColumns = 0
        Object.keys(cellData).forEach(rowKey => {
          const row = cellData[rowKey] || {}
          const columns = Object.keys(row)
          if (!columns.length) return
          populatedCells += columns.length
          maxUsedRows = Math.max(maxUsedRows, Number(rowKey) + 1)
          columns.forEach(columnKey => {
            maxUsedColumns = Math.max(maxUsedColumns, Number(columnKey) + 1)
          })
        })
        stats.sheetCount += 1
        stats.populatedCells += populatedCells
        stats.maxUsedRows = Math.max(stats.maxUsedRows, maxUsedRows)
        stats.maxUsedColumns = Math.max(stats.maxUsedColumns, maxUsedColumns)
        stats.sheets[sheetId] = { populatedCells, maxUsedRows, maxUsedColumns }
      })
      this.workbookStats = stats
      this.largeDataMode = stats.populatedCells >= LARGE_DATA_CELL_THRESHOLD ||
        stats.maxUsedRows >= LARGE_DATA_ROW_THRESHOLD
    },

    formatLargeDataStats() {
      const stats = this.workbookStats || {}
      return Number(stats.maxUsedRows || 0).toLocaleString() + ' 行 / ' +
        Number(stats.populatedCells || 0).toLocaleString() + ' 单元格'
    },

    captureExportSnapshot() {
      if (this.persistBusy || this.agentApplying || this.aiExecutionInProgress || this.suspendChangeCapture || this.pendingExcelImport) throw new Error('请等待当前载入或写入完成后再导出')
      if (!this.hasData || !this.univerAPI) throw new Error('没有可导出的数据')
      const workbook = this.univerAPI.getActiveWorkbook()
      if (!workbook || typeof workbook.save !== 'function') throw new Error('无法获取完整工作簿快照，已停止导出')
      const snapshot = workbook.save()
      if (!snapshot || !snapshot.sheets) throw new Error('完整快照不可用，已停止导出')
      return JSON.parse(JSON.stringify(snapshot, (key, value) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('快照含非有限数字，已停止导出')
        return value
      }))
    },

    exportFileName(snapshot, suffix) {
      const name = String(this.currentDocumentName || snapshot.name || '表格导出').replace(/[\x00-\x1f<>:"/\\|?*]/g, '-').slice(0, 100)
      return name + '_' + this.formatDate(new Date()) + suffix
    },

    handleExport() {
      try {
        const snapshot = this.captureExportSnapshot(), workbook = this.convertUniverSnapshotToXlsx(snapshot)
        const data = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })
        const name = this.exportFileName(snapshot, '.xlsx')
        saveAs(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name)
        this.statusMessage = '已导出 Excel 数据与公式：' + name + '；完整样式及配置可另存 JSON 备份'
        this.$modal.msgSuccess('Excel 数据导出成功')
      } catch (error) {
        this.statusMessage = '导出失败：' + (error.message || String(error))
        this.$modal.msgError(this.statusMessage)
      }
    },

    handleSnapshotExport() {
      try {
        const snapshot = this.captureExportSnapshot(), name = this.exportFileName(snapshot, '.snapshot.json')
        saveAs(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8' }), name)
        this.statusMessage = '已下载完整快照备份：' + name
        this.$modal.msgSuccess('完整快照备份已下载')
      } catch (error) {
        this.statusMessage = '备份失败：' + (error.message || String(error))
        this.$modal.msgError(this.statusMessage)
      }
    },

    /** 手动构建快照（当 save() 失败时备用） */
    manualSnapshot() {
      try {
        const workbook = this.univerAPI.getActiveWorkbook()
        if (!workbook) return null

        const sheets = {}
        const sheetOrder = []
        const workbookSheets = workbook.getSheets()
        let activeSheet = null

        workbookSheets.forEach((sheet, index) => {
          const sheetId = 'sheet-' + index
          sheetOrder.push(sheetId)

          const cellData = {}
          // 兼容 facade（getMaxRows/getMaxColumns）与核心（getRowCount/getColumnCount）
          const rowCount = typeof sheet.getMaxRows === 'function' ? sheet.getMaxRows() : sheet.getRowCount()
          const colCount = typeof sheet.getMaxColumns === 'function' ? sheet.getMaxColumns() : sheet.getColumnCount()

          for (let r = 0; r < Math.min(rowCount, 5000); r++) {
            for (let c = 0; c < Math.min(colCount, 500); c++) {
              try {
                const range = sheet.getRange(r, c, 1, 1)
                if (!range) continue
                const value = range.getValue()
                if (value === null || value === undefined || value === '') continue
                if (!cellData[r]) cellData[r] = {}
                cellData[r][c] = {
                  v: value,
                  t: typeof value === 'number' ? 1 : 2
                }
              } catch (e) {
                // skip error cell
              }
            }
          }

          sheets[sheetId] = {
            id: sheetId,
            name: (typeof sheet.getSheetName === 'function' ? sheet.getSheetName() : sheet.getName()) || ('Sheet' + (index + 1)),
            rowCount: rowCount,
            columnCount: colCount,
            cellData: cellData
          }

          if (sheet.isActive()) {
            activeSheet = sheetId
          }
        })

        return markSnapshotTruncated({
          id: 'workbook-' + Date.now(),
          name: workbook.getName() || '工作簿',
          sheetOrder: sheetOrder,
          sheets: sheets,
          activeSheet: activeSheet || sheetOrder[0]
        }, MANUAL_SNAPSHOT_TRUNCATION_REASON)
      } catch (e) {
        console.error('手动构建快照失败:', e)
        return null
      }
    },

    convertUniverSnapshotToXlsx(snapshot) { return exportWorkbook(snapshot) },
    convertUniverSheetToXlsx(sheet) { return exportSheet(sheet) },

    /** 创建新的空白表格 */
    createNewSheet() {
      if (this.agentLocked) return this.$modal.msgWarning('请先停止或完成智能体任务')
      const workbookData = {
        id: 'workbook-' + Date.now(),
        name: '新建工作簿_' + this.formatDate(new Date()),
        sheetOrder: ['sheet-0'],
        sheets: {
          'sheet-0': {
            id: 'sheet-0',
            name: 'Sheet1',
            rowCount: 200,
            columnCount: 52,
            cellData: {
              0: {
                0: { v: '欢迎使用 Univer 表格', t: 2 },
                1: { v: '请在此处编辑或导入 Excel 文件', t: 2 }
              },
              1: {
                0: { v: '提示：', t: 2 },
                1: { v: '1. 点击左上角"导入Excel"按钮导入文件', t: 2 },
                2: { v: '2. 点击"导出Excel"按钮导出当前内容', t: 2 }
              },
              2: {
                1: { v: '3. 支持基础单元格编辑', t: 2 },
                2: { v: 10, t: 1 },
                3: { v: 20, t: 1 }
              }
            }
          }
        },
        activeSheet: 'sheet-0'
      }

      this.loadUniverWorkbook(workbookData)
      this.currentDocumentId = null
      this.currentDocumentName = workbookData.name
      this.currentDocumentType = 'created'
      this.currentDocumentVersion = null
      this.resetVersionState()
      this.statusMessage = '已创建新的空白工作簿'
      this.$modal.msgSuccess('创建成功')
      // 新建后自动保存
      this.saveCurrentWorkbook(false)
    },

    /** 清空当前数据 */
    clearSheet() {
      if (this.agentLocked) return this.$modal.msgWarning('请先停止或完成智能体任务')
      this.$modal.confirm('确认清空当前表格中的所有数据？').then(() => {
        this.disposeUnitById(this.currentWorkbookId)
        this.currentWorkbookId = null
        this.activeWorkbook = null
        this.hasData = false
        this.currentDocumentId = null
        this.currentDocumentName = ''
        this.currentDocumentType = ''
        this.currentDocumentVersion = null
        this.resetVersionState()
        this.largeDataMode = false
        this.workbookStats = { sheetCount: 0, populatedCells: 0, maxUsedRows: 0, maxUsedColumns: 0, sheets: {} }
        this.statusMessage = '数据已清空，请导入Excel文件或新建表格'
        this.$modal.msgSuccess('清空成功')
      }).catch(() => {})
    },

    /** 格式化日期 */
    formatDate(date) {
      const y = date.getFullYear()
      const m = String(date.getMonth() + 1).padStart(2, '0')
      const d = String(date.getDate()).padStart(2, '0')
      const h = String(date.getHours()).padStart(2, '0')
      const min = String(date.getMinutes()).padStart(2, '0')
      const s = String(date.getSeconds()).padStart(2, '0')
      return y + m + d + '_' + h + min + s
    },

    /** AI 执行结果回调：把执行概要刷到顶部状态条 */
    onAiExecuted(exec) {
      if (!exec || !exec.summary) return
      const s = exec.summary
      const ok = s.ok || 0
      const failed = s.failed || 0
      let msg = 'AI 执行完成：成功 ' + ok + ' 条'
      if (failed > 0) msg += '，失败 ' + failed + ' 条'
      if (exec.notes && exec.notes.length) msg += '（' + exec.notes.join('；') + '）'
      this.statusMessage = msg
      if (failed === 0 && exec.executedChanges && exec.executedChanges.length) {
        this.pendingChanges = this.pendingChanges.concat(exec.executedChanges)
        this.pendingActions = this.pendingActions.concat(exec.plannedActions || [])
        this.autosaveWorkingState()
      }
    },

    /** AI 动作组失败时恢复整本工作簿 checkpoint。 */
    rollbackAiOperation(snapshot) {
      if (!snapshot) return
      try {
        this.loadUniverWorkbook(snapshot)
      } catch (e) {
        console.error('恢复 AI 操作 checkpoint 失败:', e)
        this.$modal.msgError('动作执行失败，且自动恢复工作簿失败，请重新打开文档')
      }
    },

    resetVersionState() {
      this.branchCheckoutUncertain = false;
      this.cancelExcelImport()
      this.workspaceGeneration++
      this.loadedRevision = null
      this.loadedSnapshotFingerprint = null
      this.draftVersion = -1
      this.currentBranchId = null
      this.currentBranchName = 'main'
      this.selectedBranchId = null
      this.branches = []
      this.branchVersion = null
      this.headCommitId = null
      this.pendingChanges = []
      this.pendingActions = []
      this.pendingRestoredCounts = { changes: 0, actions: 0 }
      this.commitHistory = []
      this.historyPreview = false
    },

    /** 只应用版本元数据；工作簿内容由调用方决定何时加载。 */
    applyVersionStatus(data, contentLoaded = false) {
      if (!data) {
        this.resetVersionState()
        return null
      }
      if (!contentLoaded && this.loadedRevision) return data.workingState
      this.currentBranchId = data.branchId
      this.currentBranchName = data.branchName || 'main'
      this.selectedBranchId = data.branchId
      this.branchVersion = data.version
      this.headCommitId = data.headCommitId
      if (data.workbookVersion !== undefined) this.currentDocumentVersion = data.workbookVersion
      const draft = data.workingState
      // Metadata dialogs must not bless stale local content with a newer token.
      this.draftVersion = draft ? draft.version : -1
      this.loadedRevision = data.loadedRevision || (draft && draft.contentHash) || data.contentHash
      this.pendingChanges = []
      this.pendingActions = []
      if (draft && draft.executedChangesJson) {
        try { this.pendingChanges = JSON.parse(draft.executedChangesJson) || [] } catch (e) { /* ignore */ }
      }
      if (draft && draft.draftActionsJson) {
        try { this.pendingActions = JSON.parse(draft.draftActionsJson) || [] } catch (e) { /* ignore */ }
      }
      // 记录原样恢复的流水基线；captureBatchRecoveryState 只把超出基线的追加视为“新增本地编辑”
      this.pendingRestoredCounts = { changes: this.pendingChanges.length, actions: this.pendingActions.length }
      return draft
    },

    loadVersionStatus(restoreDraft) {
      if (!this.currentDocumentId) return Promise.resolve()
      const identity = this.workspaceIdentity()
      return getVersionStatus(this.currentDocumentId).then(res => {
        if (!sameWorkspace(this, identity)) return
        if (res && res.code === 200 && res.data) {
          // Only initial save or an actual reload can adopt fresh draft tokens.
          if (restoreDraft || !this.loadedRevision) {
            if (!res.data.content || !res.data.loadedRevision) throw new Error('服务器内容与版本不完整，不能更新页面版本')
            this.preserveLocalDraft()
            this.loadUniverWorkbook(JSON.parse(res.data.content))
            this.applyVersionStatus(res.data, true)
            this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
          }
        }
      }).catch(e => console.warn('加载版本状态失败:', e))
    },

    autosaveWorkingState(strict) {
      // 复审 P3：自动保存关闭后不排 timer、不发保存请求；strict 调用也返回 resolved，
      // 由调用方处理未保存状态（手动“保存”走 performAutosaveWorkingState(true)，不受开关影响）。
      if (this.autoSaveEnabled === false) return Promise.resolve()
      if (!this.currentDocumentId || !this.currentBranchId || !this.pendingChanges.length) return Promise.resolve()
      if (this.largeDataMode && !strict) {
        clearTimeout(this.autosaveTimer)
        this.autosaveTimer = setTimeout(() => {
          this.autosaveTimer = null
          this.performAutosaveWorkingState(false)
        }, LARGE_DATA_AUTOSAVE_DELAY_MS)
        return Promise.resolve()
      }
      clearTimeout(this.autosaveTimer)
      this.autosaveTimer = null
      return this.performAutosaveWorkingState(strict)
    },

    performAutosaveWorkingState(strict) {
      if (this.agentLocked || this.agentSyncRequired) return strict ? Promise.reject(new Error('工作区待核实，编辑已保留')) : Promise.resolve()
      if (!this.currentDocumentId || !this.currentBranchId || !this.pendingChanges.length) return Promise.resolve()
      if (this.persistBusy) return strict ? Promise.reject(new Error('已有保存或提交任务正在进行')) : Promise.resolve()
      return this.runPersistTask(strict ? '正在保存草稿…' : '正在自动保存大数据表格…', updateProgress => {
        updateProgress(12, '正在生成表格快照…')
        const snapshot = this.getSnapshot()
        if (!snapshot) throw new Error('无法获取当前工作簿快照')
        updateProgress(35, '正在整理草稿数据…')
        const identity = this.workspaceIdentity()
        const payload = workingStatePayload(this, snapshot)
        updateProgress(48, '正在上传草稿数据…')
        return saveWorkingState(this.currentDocumentId, payload, percent => {
          updateProgress(48 + Math.round(percent * 0.42), percent >= 100 ? '正在等待服务器保存草稿…' : '正在上传草稿数据…')
        }).then(res => {
          if (!res || res.code !== 200) throw new Error((res && res.msg) || '保存分支草稿失败')
          if (!sameWorkspace(this, identity)) throw new Error('工作簿已变化，忽略旧保存响应')
          this.adoptSavedDraft(res.data, snapshot)
          return res
        })
      }).then(res => {
        if (!res || res.code !== 200) throw new Error((res && res.msg) || '保存分支草稿失败')
        return res
      }).catch(e => {
        if (strict) throw e
        console.warn('自动保存版本草稿失败:', e)
      })
    },

    openVersionDialog() {
      if (this.agentLocked) return this.$modal.msgWarning('请先停止或完成智能体任务')
      if (!this.currentDocumentId) return
      // 复审 P3：自动保存关闭且有未保存修改时阻止进入历史版本流程，先手动保存。
      if (shouldBlockForUnsaved({ autoSaveEnabled: this.autoSaveEnabled, pendingCount: this.unsavedEditCount() })) {
        return this.$modal.msgWarning(UNSAVED_BLOCK_MESSAGE)
      }
      this.versionDialogVisible = true
      const identity = this.workspaceIdentity()
      return Promise.all([this.loadVersionStatus(), listCommits(identity.workbookId).then(res => {
        if (!sameWorkspace(this, identity)) return
        if (res && res.code === 200) this.commitHistory = res.data || []
      }), this.loadBranches()]).catch(e => { if (sameWorkspace(this, identity)) this.$modal.msgError('加载版本信息失败：' + (e.message || String(e))) })
    },

    loadBranches() {
      if (!this.currentDocumentId) return Promise.resolve()
      const identity = this.workspaceIdentity()
      return listBranches(identity.workbookId).then(res => {
        if (!sameWorkspace(this, identity)) return
        if (!res || res.code !== 200) throw new Error((res && res.msg) || '加载分支失败')
        this.branches = res.data || []
      })
    },

    createDraftBranch() {
      if (this.agentLocked || this.agentSyncRequired || this.persistBusy || this.historyPreview) return this.$modal.msgWarning('请先结束任务、保存或预览再创建分支')
      const identity = this.workspaceIdentity()
      const name = (this.newBranchName || '').trim()
      if (!name) return this.$modal.msgWarning('请输入草稿分支名称')
      return createBranch(identity.workbookId, {
        branchName: name,
        fromCommitId: this.headCommitId,
        operationId: createOperationId()
      }).then(res => {
        if (!sameWorkspace(this, identity)) return
        if (!res || res.code !== 200) throw new Error((res && res.msg) || '创建分支失败')
        if ((this.newBranchName || '').trim() === name) this.newBranchName = ''
        this.$modal.msgSuccess('草稿分支已创建')
        return this.loadBranches()
      }).catch(e => { if (sameWorkspace(this, identity)) this.$modal.msgError(e.message || String(e)) })
    },

    checkoutSelectedBranch(branchId) {
      const identity = this.workspaceIdentity()
      if (this.agentLocked || this.agentSyncRequired || this.persistBusy || this.historyPreview) {
        this.selectedBranchId = this.currentBranchId
        return this.$modal.msgWarning('请先结束任务、保存、预览或核实状态再切换分支')
      }
      if (!branchId || String(branchId) === String(this.currentBranchId)) return
      const target = this.branches.find(item => String(item.branchId) === String(branchId))
      if (!target || !Number.isInteger(target.version) || !Number.isInteger(target.draftVersion) || !target.loadedRevision || !Number.isInteger(this.currentDocumentVersion)) {
        this.selectedBranchId = this.currentBranchId
        return this.$modal.msgWarning('请刷新并核实源、目标分支信息后再切换')
      }
      this.flushManualChanges(true)
      const fingerprint = JSON.stringify(this.getSnapshot()), targetBinding = { targetVersion: target.version,
        targetHeadCommitId: target.headCommitId, expectedTargetDraftVersion: target.draftVersion, targetLoadedRevision: target.loadedRevision }
      let source
      try { source = versionMutationBinding(this) } catch (e) { this.selectedBranchId = this.currentBranchId; return this.$modal.msgError(e.message) }
      const workbookVersion = this.currentDocumentVersion
      let sent = false
      const verify = () => {
        if (!sameWorkspace(this, identity) || this.agentLocked || this.agentSyncRequired || this.historyPreview || fingerprint !== JSON.stringify(this.getSnapshot())) throw new Error('切换期间工作区或编辑已变化，未覆盖页面')
      }
      return this.runPersistTask('正在切换分支…', async () => {
        verify()
        if (JSON.stringify(source) !== JSON.stringify(versionMutationBinding(this)) || workbookVersion !== this.currentDocumentVersion) throw new Error('源版本已变化，未发送切换请求')
        this.preserveLocalDraft(true)
        if (this.pendingChanges.length) {
          const snapshot = this.getSnapshot(), saved = await saveWorkingState(identity.workbookId, workingStatePayload(this, snapshot))
          if (!saved || saved.code !== 200 || !saved.data) throw new Error((saved && saved.msg) || '源分支草稿保存失败')
          if (!sameWorkspace(this, identity)) throw new Error('源草稿保存响应属于旧工作区')
          this.adoptSavedDraft(saved.data, snapshot)
        }
        verify()
        sent = true
        const loaded = versionMutationBinding(this)
        const res = await checkoutBranch(identity.workbookId, branchId, { ...targetBinding, operationId: createOperationId(),
          currentBranchId: loaded.branchId, baseCommitId: loaded.baseCommitId, baseVersion: loaded.baseVersion,
          expectedDraftVersion: loaded.expectedDraftVersion, loadedRevision: loaded.loadedRevision, expectedWorkbookVersion: workbookVersion })
        if (res && res.code !== 200) throw new Error(res.msg || '分支切换被拒绝')
        if (!res || !res.data || !res.data.content || !res.data.loadedRevision || String(res.data.branchId) !== String(branchId) || !Number.isInteger(res.data.version) || !Number.isInteger(res.data.workbookVersion) || (res.data.workingState && !Number.isInteger(res.data.workingState.version))) throw new Error('分支切换响应不完整，请核实服务器')
        verify()
        if (!this.univer || !this.univerAPI) throw new Error('表格引擎尚未就绪，请核实服务器分支')
        this.loadUniverWorkbook(JSON.parse(res.data.content))
        this.applyVersionStatus(res.data, true)
        this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
        this.workspaceGeneration++
        this.statusMessage = '已切换到分支：' + res.data.branchName
        const switchedIdentity = this.workspaceIdentity()
        try { await this.loadBranches() } catch (e) { if (sameWorkspace(this, switchedIdentity)) this.$modal.msgWarning('切换成功，分支列表刷新失败，请刷新版本管理后再切换') }
        return res
      }).catch(e => {
        if (!sameWorkspace(this, identity)) return
        this.selectedBranchId = this.currentBranchId
        if (sent) {
          this.branchCheckoutUncertain = true
          this.agentSyncRequired = true
          this.lockAgentWorkspace(true)
          try { this.preserveLocalDraft(true) } catch (backupError) { this.$modal.msgError(backupError.message) }
        }
        this.$modal.msgError('切换失败：' + (e.message || String(e)))
      })
    },

    reconcileBranchCheckout() {
      if (!this.branchCheckoutUncertain || this.persistBusy) return
      const identity = this.workspaceIdentity(), fingerprint = JSON.stringify(this.getSnapshot())
      const verify = () => {
        if (!sameWorkspace(this, identity) || fingerprint !== JSON.stringify(this.getSnapshot())) throw new Error('核实期间工作区或编辑已变化，已保持原页面')
      }
      const checkRun = async () => {
        const run = await activeAgent(identity.workbookId)
        if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error('无法核实任务状态，保持保护')
        if (run.runId && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(run.status)) throw new Error('请先停止或完成当前任务，再核实分支')
      }
      return this.runPersistTask('正在核实服务器分支…', async () => {
        this.preserveLocalDraft(true)
        await checkRun()
        const response = await getVersionStatus(identity.workbookId)
        verify()
        const state = response && response.code === 200 && response.data
        if (!state || String(state.workbookId) !== String(identity.workbookId) || !state.branchId || !state.content || !state.loadedRevision || !Number.isInteger(state.version) || !Number.isInteger(state.workbookVersion) || (state.workingState && !Number.isInteger(state.workingState.version))) throw new Error('服务器分支信息不完整，保持保护')
        await checkRun()
        verify()
        if (!this.univer || !this.univerAPI) throw new Error('表格引擎尚未就绪，保持保护')
        this.loadUniverWorkbook(JSON.parse(state.content))
        this.applyVersionStatus(state, true)
        this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
        this.workspaceGeneration++
        this.branchCheckoutUncertain = false
        this.agentSyncRequired = false
        this.lockAgentWorkspace(false)
        this.statusMessage = '已核实服务器当前分支：' + state.branchName
        const reconciledIdentity = this.workspaceIdentity()
        try { await this.loadBranches() } catch (e) { if (sameWorkspace(this, reconciledIdentity)) this.$modal.msgWarning('核实成功，分支列表刷新失败，请刷新版本管理') }
        return state
      }).catch(e => { if (sameWorkspace(this, identity)) this.$modal.msgError('核实失败：' + (e.message || String(e))) })
    },

    discardCurrentDraft() {
      if (this.agentLocked || this.persistBusy || this.historyPreview) return this.$modal.msgWarning('请先结束当前任务或预览，再核实草稿')
      let binding
      try { binding = versionMutationBinding(this) } catch (e) { return this.$modal.msgError(e.message) }
      if (binding.expectedDraftVersion < 0) return this.$modal.msgWarning('当前页面没有已加载的服务器草稿')
      const identity = this.workspaceIdentity(), fingerprint = JSON.stringify(this.getSnapshot())
      return this.$confirm('将丢弃当前分支中本页面已加载的服务器草稿，正式历史保留。页面副本会先保留到可下载草稿，再载入服务器当前内容。是否继续？', '丢弃已保存草稿', {
        confirmButtonText: '确认丢弃', cancelButtonText: '取消', type: 'warning'
      }).then(() => {
        if (!sameWorkspace(this, identity) || this.agentLocked || fingerprint !== JSON.stringify(this.getSnapshot()) || JSON.stringify(binding) !== JSON.stringify(versionMutationBinding(this))) throw new Error('确认期间工作区已变化，未发送丢弃请求，请重新核实')
        return this.runPersistTask('正在丢弃已核实草稿…', async () => {
          this.preserveLocalDraft(true)
          const res = await discardWorkingState(identity.workbookId, { ...binding, confirmed: true })
          if (!res || res.code !== 200) throw new Error((res && res.msg) || '丢弃失败，本地副本已保留')
          if (!sameWorkspace(this, identity)) throw new Error('丢弃结果属于旧工作区，请核实服务器状态')
          const state = await getVersionStatus(identity.workbookId)
          if (!sameWorkspace(this, identity)) throw new Error('工作区已切换，忽略旧核实响应')
          if (!state || state.code !== 200 || !state.data || String(state.data.branchId) !== String(identity.branchId)) throw new Error('服务器分支已变化，请重新载入并核实')
          if (fingerprint !== JSON.stringify(this.getSnapshot())) { this.preserveLocalDraft(true); throw new Error('等待期间有新编辑，已保留，本次不覆盖页面') }
          this.loadUniverWorkbook(JSON.parse(state.data.content))
          this.applyVersionStatus(state.data, true)
          this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
          this.workspaceGeneration++
          return state
        })
      }).then(() => { this.$modal.msgSuccess('已丢弃指定草稿，页面副本已保留'); return this.openVersionDialog() }).catch(e => {
        if (e !== 'cancel' && e !== 'close') this.$modal.msgError(e.message || String(e))
      })
    },

    fastForwardCurrentBranch() {
      if (this.agentLocked || this.persistBusy || this.historyPreview) return this.$modal.msgWarning('请先结束任务或预览，再核实分支')
      this.flushManualChanges(true)
      if (this.pendingChanges.length) return this.$modal.msgWarning('源分支还有未提交变化，请先提交')
      const main = this.branches.find(item => item.branchName === 'main')
      if (!main || !Number.isInteger(main.draftVersion) || !main.loadedRevision) return this.$modal.msgWarning('请刷新并核实 main 分支信息后再合入')
      let source
      try { source = versionMutationBinding(this) } catch (e) { return this.$modal.msgError(e.message) }
      const identity = this.workspaceIdentity(), fingerprint = JSON.stringify(this.getSnapshot())
      const request = { operationId: createOperationId(), sourceHeadCommitId: source.baseCommitId, sourceVersion: source.baseVersion,
        mainHeadCommitId: main.headCommitId, mainVersion: main.version, expectedMainDraftVersion: main.draftVersion, mainLoadedRevision: main.loadedRevision }
      return this.$confirm('仅当 main 未分叉、源分支无未提交草稿且目标 main 无未提交变化时才会合入。任何版本变化都会停止。是否继续？', '安全纳入 main', {
        confirmButtonText: '继续', cancelButtonText: '取消', type: 'warning'
      }).then(() => {
        if (!sameWorkspace(this, identity) || this.agentLocked || fingerprint !== JSON.stringify(this.getSnapshot()) || JSON.stringify(source) !== JSON.stringify(versionMutationBinding(this))) throw new Error('确认期间工作区已变化，未发送合入请求')
        return this.runPersistTask('正在安全纳入 main…', async () => {
          const res = await fastForwardBranchToMain(identity.workbookId, identity.branchId, request)
          if (!res || res.code !== 200 || !res.data) throw new Error((res && res.msg) || '合入失败')
          if (!sameWorkspace(this, identity)) throw new Error('合入响应属于旧工作区，未覆盖当前页面')
          if (fingerprint !== JSON.stringify(this.getSnapshot())) { this.preserveLocalDraft(true); throw new Error('等待期间有新编辑，已保留，请重新核实服务器') }
          this.historyPreview = false
          this.loadUniverWorkbook(JSON.parse(res.data.content))
          this.applyVersionStatus({ ...res.data, loadedRevision: res.data.loadedRevision || res.data.contentHash, workingState: null }, true)
          this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
          this.workspaceGeneration++
          return res
        })
      }).then(() => { this.$modal.msgSuccess('源提交已安全纳入 main'); return this.openVersionDialog() }).catch(e => {
        if (e !== 'cancel' && e !== 'close') this.$modal.msgError(e.message || String(e))
      })
    },

    commitPendingChanges() {
      if (this.agentLocked) return this.$modal.msgWarning('请先停止或完成智能体任务')
      if (this.persistBusy) return
      this.flushManualChanges(true)
      const message = (this.commitMessage || '').trim()
      if (!message) {
        this.$modal.msgWarning('请输入提交说明')
        return
      }
      this.commitLoading = true
      this.runPersistTask('正在提交版本…', updateProgress => {
        updateProgress(12, '正在生成提交快照…')
        const snapshot = this.getSnapshot()
        if (!snapshot) throw new Error('无法获取当前工作簿快照')
        updateProgress(35, '正在整理版本数据…')
        const identity = this.workspaceIdentity()
        const submittedChanges = this.pendingChanges.length
        const submittedActions = this.pendingActions.length
        const payload = {
          ...versionMutationBinding(this),
          commitMessage: message,
          operationId: createOperationId(),
          content: JSON.stringify(snapshot),
          source: this.pendingChanges.some(item => item.source === 'ai') && this.pendingChanges.some(item => item.source === 'manual')
            ? 'mixed' : (this.pendingChanges.some(item => item.source === 'ai') ? 'ai' : 'manual'),
          actionSchemaVersion: '2.0',
          plannedActions: this.pendingActions,
          executedChanges: this.pendingChanges,
          diffSummary: { changeCount: this.pendingChanges.length }
        }
        updateProgress(48, '正在上传并创建版本…')
        return createCommit(this.currentDocumentId, payload, percent => {
          updateProgress(48 + Math.round(percent * 0.42), percent >= 100 ? '正在等待服务器创建版本…' : '正在上传并创建版本…')
        }).then(res => {
          if (!res || res.code !== 200) throw new Error((res && res.msg) || '提交失败')
          if (!sameWorkspace(this, identity)) throw new Error('提交响应已过期')
          this.headCommitId = res.data.commitId
          this.branchVersion = res.data.branchVersion === undefined ? payload.baseVersion + 1 : res.data.branchVersion
          this.currentDocumentVersion = res.data.workbookVersion === undefined ? this.currentDocumentVersion + 1 : res.data.workbookVersion
          this.adoptSavedDraft({ version: -1, loadedRevision: res.data.afterHash }, snapshot)
          this.pendingChanges = this.pendingChanges.slice(submittedChanges)
          this.pendingActions = this.pendingActions.slice(submittedActions)
          return res
        })
      }).then(res => {
        if (!res || res.code !== 200) throw new Error((res && res.msg) || '提交失败')
        this.$modal.msgSuccess('提交成功')
        this.commitMessage = ''
        return this.openVersionDialog()
      }).catch(e => this.$modal.msgError(e.message || String(e))).finally(() => {
        this.commitLoading = false
      })
    },

    previewVersion(row) {
      if (!row || !row.commitId) return
      // 复审 P3：自动保存关闭且有未保存修改时阻止预览历史版本（不自动保存、不静默丢弃）。
      if (shouldBlockForUnsaved({ autoSaveEnabled: this.autoSaveEnabled, pendingCount: this.unsavedEditCount() })) {
        return this.$modal.msgWarning(UNSAVED_BLOCK_MESSAGE)
      }
      const identity = this.workspaceIdentity()
      getVersionSnapshot(this.currentDocumentId, row.commitId).then(res => {
        if (!sameWorkspace(this, identity)) throw new Error('历史预览响应已过期')
        if (!res || res.code !== 200 || !res.data || !res.data.content) throw new Error((res && res.msg) || '快照不存在')
        const snapshot = JSON.parse(res.data.content)
        const saveState = this.autoSaveEnabled === false ? '当前没有未保存修改' : '当前未提交草稿已经自动保存'
        this.$confirm('历史版本将以只读预览方式加载。' + saveState + '，是否继续？', '版本预览', {
          confirmButtonText: '继续', cancelButtonText: '取消', type: 'warning'
        }).then(() => this.autosaveWorkingState(true)).then(() => {
          if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，取消历史预览')
          this.preserveLocalDraft()
          this.historyPreview = true
          this.loadUniverWorkbook(snapshot)
          this.statusMessage = '正在预览版本 #' + row.commitNo + '（请重新打开当前文档返回编辑状态）'
          this.versionDialogVisible = false
        }).catch(() => {})
      }).catch(e => this.$modal.msgError('预览失败：' + (e.message || String(e))))
    },

    restoreToVersion(row) {
      if (this.agentLocked) return this.$modal.msgWarning('工作区待核实，请先结束当前任务')
      if (!row || !row.commitId) return
      const identity = this.workspaceIdentity()
      this.flushManualChanges()
      if (this.pendingChanges.length) {
        this.$modal.msgWarning('当前分支还有未提交变化，请先提交后再恢复历史版本')
        return
      }
      this.$confirm('恢复会把整本工作簿替换为版本 #' + row.commitNo + '，并新增一条恢复提交；原历史不会删除。是否继续？', '恢复历史版本', {
        confirmButtonText: '确认恢复', cancelButtonText: '取消', type: 'warning'
      }).then(() => {
        if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，取消恢复')
        return restoreVersion(identity.workbookId, row.commitId, {
          ...versionMutationBinding(this),
          operationId: createOperationId(),
          commitMessage: '恢复到版本 #' + row.commitNo,
          actionSchemaVersion: '2.0'
        })
      }).then(res => {
        if (!sameWorkspace(this, identity)) throw new Error('历史恢复响应已过期')
        if (!res || res.code !== 200) throw new Error((res && res.msg) || '恢复失败')
        this.$modal.msgSuccess('恢复成功，已生成新的提交')
        this.versionDialogVisible = false
        return getVersionStatus(this.currentDocumentId)
      }).then(res => {
        if (res && res.code === 200 && res.data) {
          if (!sameWorkspace(this, identity)) throw new Error('工作簿已切换，忽略恢复响应')
          this.preserveLocalDraft()
          this.historyPreview = false
          this.loadUniverWorkbook(JSON.parse(res.data.content))
          this.applyVersionStatus(res.data, true)
          this.loadedSnapshotFingerprint = JSON.stringify(this.getSnapshot())
        }
      }).catch(e => {
        if (e !== 'cancel' && e !== 'close') this.$modal.msgError('恢复失败：' + (e.message || String(e)))
      })
    }
  }
}
</script>

<style lang="scss" scoped>
.agent-report-page {
  height: calc(100vh - 84px);
  min-height: 600px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  background: #f4f6f9;
  box-sizing: border-box;
}

.workspace-banners {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.workspace-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;

  &--warn {
    background: #fffbeb;
    border: 1px solid #fde68a;
    color: #92400e;
  }

  &__text {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 500;
  }
}

.workspace-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 12px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  flex-shrink: 0;

  &__left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1 1 220px;
  }

  &__right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
    max-width: 100%;
  }
}

.header-icon-btn {
  padding: 6px 8px !important;
  border-color: #e5e7eb;
  color: #4b5563;
  border-radius: 7px;

  &:hover {
    color: #2563eb;
    border-color: #bfdbfe;
    background: #eff6ff;
  }
}

.workspace-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.workspace-doc-name {
  max-width: 220px;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  color: #111827;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.workspace-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;

  &__label {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &--branch {
    min-width: 0;
    max-width: 100%;
    background: #f3f4f6;
    color: #374151;
    border: 1px solid #e5e7eb;
  }

  &--dirty {
    background: #fef3c7;
    color: #b45309;
    border: 1px solid #fde68a;
  }

  &--preview {
    background: #ede9fe;
    color: #5b21b6;
    border: 1px solid #ddd6fe;
  }
}

.workspace-large-tag {
  border-radius: 999px;
}

.toolbar-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;

  > .el-button {
    margin-left: 0;
  }
}

.upload-inline {
  display: inline-flex;
}

.toolbar-divider {
  width: 1px;
  height: 18px;
  background: #e5e7eb;
  flex-shrink: 0;
}

.ai-trigger-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 8px;
  font-weight: 500;
  border-color: #c7d2fe;
  color: #4338ca;
  background: #eef2ff;

  &:hover {
    background: #e0e7ff;
    border-color: #a5b4fc;
    color: #3730a3;
  }

  &--active {
    background: #4f46e5;
    border-color: #4f46e5;
    color: #ffffff;

    &:hover {
      background: #4338ca;
      border-color: #4338ca;
      color: #ffffff;
    }
  }
}

.ai-trigger-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 0 2px rgba(52, 211, 153, 0.3);
}

.content-row {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 10px;
  align-items: stretch;
}

.univer-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  overflow: hidden;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.univer-wrapper {
  width: 100%;
  height: 100%;
}

.workspace-statusbar {
  height: 30px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  font-size: 12px;
  color: #4b5563;
  flex-shrink: 0;

  &__left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }

  &__right {
    display: flex;
    align-items: center;
    gap: 10px;
    color: #6b7280;
    font-size: 11px;
    white-space: nowrap;
    flex-shrink: 0;
  }
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #9ca3af;
  flex-shrink: 0;

  &--ready {
    background: #10b981;
  }

  &--busy {
    background: #4f46e5;
    box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.2);
  }
}

.status-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-head {
  padding: 1px 6px;
  border-radius: 4px;
  background: #f3f4f6;
  font-family: Consolas, Monaco, monospace;
  color: #374151;
}

.persist-mask {
  position: fixed;
  inset: 0;
  z-index: 4000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.48);
  backdrop-filter: blur(3px);
  cursor: wait;
}

.persist-card {
  width: 420px;
  max-width: calc(100vw - 48px);
  padding: 28px 32px 24px;
  border-radius: 14px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.22);
  text-align: center;
}

.persist-card__icon {
  margin-bottom: 12px;
  color: #2563eb;
  font-size: 34px;
}

.persist-card__title {
  margin-bottom: 16px;
  color: #111827;
  font-size: 16px;
  font-weight: 600;
}

.persist-card__hint {
  margin-top: 12px;
  color: #6b7280;
  font-size: 12px;
  line-height: 1.5;
}

.persist-fade-enter-active,
.persist-fade-leave-active {
  transition: opacity 0.18s ease;
}

.persist-fade-enter,
.persist-fade-leave-to {
  opacity: 0;
}

.mb8 {
  margin-bottom: 8px;
}

.mono {
  font-family: Consolas, Monaco, monospace;
}

.small {
  font-size: 12px;
}

.hint {
  margin: 6px 0;
  color: #6b7280;
}

/* 复审 P3：自动保存开关（与相邻 mini 按钮同高对齐） */
.autosave-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-height: 28px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 6px;
  background: #f9fafb;
  border: 1px solid #e5e7eb;

  &--off {
    background: #fffbeb;
    border-color: #fde68a;
  }
}
.autosave-toggle__label {
  white-space: nowrap;
  color: #374151;
  font-size: 12px;
}
.autosave-toggle__hint {
  color: #b45309;
  font-size: 12px;
}

@media (max-width: 640px) {
  .agent-report-page {
    height: auto;
    min-height: calc(100vh - 84px);
    padding: 8px;
  }

  .content-row {
    flex: 1 0 auto;
    flex-direction: column;
  }

  .univer-container {
    flex: none;
    height: 55vh;
    min-height: 280px;
  }

  .toolbar-divider {
    display: none;
  }

  .workspace-statusbar {
    height: auto;
    min-height: 30px;
    flex-wrap: wrap;

    &__right {
      flex-wrap: wrap;
      white-space: normal;
    }
  }
}
</style>
