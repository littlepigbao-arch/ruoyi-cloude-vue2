<template>
  <section
    v-if="enabled || recoveryAvailable || syncRequired"
    v-show="taskMode || hasWorkbenchControls || hasActiveHarnessContent"
    class="agent-task"
    :class="{ 'agent-task--embedded': embeddedMode }"
  >
    <!-- 顶部控制与工具工作台胶囊栏 -->
    <div v-if="!embeddedMode || hasWorkbenchControls" class="agent-controls">
      <div v-if="!embeddedMode || controlledWritesEnabled" class="agent-controls__top">
        <el-switch
          v-if="!embeddedMode"
          v-model="useAgent"
          active-text="计划执行"
          :disabled="busy || !(controlledWritesEnabled || snapshotWritesEnabled)"
          @change="$emit('mode', $event)"
        />
        <span v-if="controlledWritesEnabled" class="agent-controls__hint">
          <i class="el-icon-info"></i>
          {{ askBeforeOverwrite ? '分组汇总覆盖已有内容前会单独询问，其他写入按勾选的权限执行。' : 'AI 可修改当前工作簿中的现有工作表；已有内容覆盖仍需允许。' }}
        </span>
      </div>

      <div class="agent-controls__bar">
        <el-checkbox
          v-if="controlledWritesEnabled && !busy"
          v-model="allowOverwrite"
          class="agent-controls__overwrite"
        >允许覆盖授权区域已有内容</el-checkbox>

        <div class="harness-tool-tabs">
          <button
            v-if="resultSheetWritesEnabled"
            type="button"
            class="harness-tool-chip"
            :class="{ 'harness-tool-chip--active': showSheetTool }"
            @click="toggleToolTab('sheet')"
          >
            <i class="el-icon-document-add"></i>
            <span>新建 Sheet</span>
            <i :class="showSheetTool ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" class="harness-tool-chip__arrow"></i>
          </button>
          <button
            v-if="enabled"
            type="button"
            class="harness-tool-chip"
            :class="{ 'harness-tool-chip--active': showArtifactsTool }"
            @click="toggleToolTab('artifacts')"
          >
            <i class="el-icon-tickets"></i>
            <span>分析结果</span>
            <i :class="showArtifactsTool ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" class="harness-tool-chip__arrow"></i>
          </button>
          <button
            v-if="workbookId && (taskMode || batchCloseGuard)"
            type="button"
            class="harness-tool-chip"
            :class="{ 'harness-tool-chip--active': showBatchTool }"
            @click="toggleToolTab('batch')"
          >
            <i class="el-icon-files"></i>
            <span>批量写入</span>
            <i :class="showBatchTool ? 'el-icon-arrow-up' : 'el-icon-arrow-down'" class="harness-tool-chip__arrow"></i>
          </button>
        </div>
      </div>
    </div>

    <!-- 工具抽屉 1：新建并填充结果 Sheet 授权 -->
    <div v-if="resultSheetWritesEnabled" v-show="showSheetTool" class="result-sheet-authorization harness-drawer">
      <div class="harness-drawer__title">新建 Sheet 写入授权</div>
      <el-checkbox v-model="resultNewSheet" :disabled="busy || operating">允许新建并填充指定 Sheet</el-checkbox>
      <template v-if="resultNewSheet">
        <div class="harness-drawer__fields">
          <el-input v-model="resultSheetName" size="mini" placeholder="新 Sheet 名称" :disabled="busy || operating" />
          <div class="result-sheet-dimension"><span>含表头行数</span><el-input-number v-model="resultSheetRows" size="mini" :min="1" :max="100" :disabled="busy || operating" /></div>
          <div class="result-sheet-dimension"><span>列数</span><el-input-number v-model="resultSheetColumns" size="mini" :min="1" :max="100" :disabled="busy || operating" /></div>
        </div>
        <p class="harness-drawer__note">先选中当前锚点 Sheet 的完整有限范围。新表尺寸必须精确匹配结果；一次新建并填充，保留原 Sheet。</p>
      </template>
    </div>

    <!-- 工具抽屉 2：分析结果写回与只读预览（外层 v-show 折叠收纳，内层严格保留两个顺序锚点区块） -->
    <div v-show="showArtifactsTool" class="harness-tool-group">
      <div v-if="resultWritesEnabled && !useAgent" class="result-selection">
        <div class="harness-section-row">
          <span class="harness-section-label">写回结果</span>
          <el-button size="mini" :disabled="busy || operating || loadingResults" @click="loadResultArtifacts">选择分析结果</el-button>
        </div>
        <template v-if="resultPickerOpen">
          <p class="harness-drawer__note">仅显示当前版本最近 30 项中可写回的只读任务结果。{{ resultNewSheet ? '新建模式需授权锚点整表，并填写精确尺寸。' : '先切换到另一个 Sheet，选中与结果同样大小的区域（含表头）。' }}</p>
          <el-select v-model="selectedResultRef" size="mini" class="harness-select-full" placeholder="选择已完成任务的结果" :disabled="busy || operating || loadingResults">
            <el-option v-for="item in resultArtifacts" :key="item.selection.resultRef" :value="item.selection.resultRef"
              :label="item.goal + ' · ' + item.rowCount + '行 × ' + item.columnCount + '列 · ' + item.selection.resultRef.slice(0, 8)" />
          </el-select>
          <p v-if="selectedArtifact" class="harness-meta-line">列：{{ selectedArtifact.columns.join('、') }}（共 {{ selectedArtifact.rowCount }} 行，含表头）</p>
          <p v-else-if="!loadingResults && !resultArtifacts.length" class="harness-drawer__note">当前没有可用结果；请先完成只读分析，修改工作簿后需重新分析。</p>
          <div class="harness-btn-row">
            <el-button size="mini" type="primary" :disabled="!selectedArtifact || busy || operating || loadingResults" @click="startSelectedResult">{{ resultNewSheet ? '新建 Sheet 并写入所选结果' : '将所选结果写入当前选区' }}</el-button>
            <el-button size="mini" :disabled="!selectedArtifact || busy || operating || loadingResults || resultPreviewLoading" @click="openResultArtifactPreview">预览前 {{ resultPreviewRowLimit }} 行</el-button>
          </div>
        </template>
      </div>

      <div v-if="enabled" class="readonly-result-preview">
        <div class="harness-section-row">
          <span class="harness-section-label">只读制品</span>
          <el-button size="mini" :disabled="busy || operating || previewLoadingResults" @click="loadPreviewResultArtifacts">预览分析结果（只读）</el-button>
        </div>
        <template v-if="previewPickerOpen">
          <p class="harness-drawer__note">只读预览，不代表可写回。仅显示当前版本最近 30 项已完成只读任务的结果；本页仅支持分块（chunked）存储制品。</p>
          <el-select v-model="previewSelectedRef" size="mini" class="harness-select-full" placeholder="选择要预览的分析结果" :disabled="busy || operating || previewLoadingResults">
            <el-option v-for="item in previewResultArtifacts" :key="item.selection.resultRef" :value="item.selection.resultRef"
              :label="item.goal + ' · ' + item.rowCount + '行 × ' + item.columnCount + '列 · ' + item.selection.resultRef.slice(0, 8)" />
          </el-select>
          <p v-if="previewSelectedArtifact" class="harness-meta-line">列：{{ previewSelectedArtifact.columns.join('、') }}（共 {{ previewSelectedArtifact.rowCount }} 行，含表头）</p>
          <p v-else-if="!previewLoadingResults && !previewResultArtifacts.length" class="harness-drawer__note">当前没有可预览结果；请先完成只读分析，修改工作簿后需重新分析。</p>
          <el-alert v-if="previewExcludedInline > 0" :title="previewInlineNotice" type="info" :closable="false" />
          <div class="harness-btn-row">
            <el-button size="mini" type="primary" :disabled="!previewSelectedArtifact || previewLoadingResults || resultPreviewLoading" @click="openPreviewResultArtifact">预览前 {{ resultPreviewRowLimit }} 行</el-button>
          </div>
        </template>
      </div>
    </div>

    <!-- 独立制品预览卡片（打开即直接显示） -->
    <div v-if="resultPreviewOpen" class="result-artifact-preview harness-card">
      <div class="harness-card__header">
        <span class="harness-card__title">制品只读预览</span>
        <span class="harness-badge harness-badge--muted">{{ resultPreviewRef.slice(0, 8) }}</span>
      </div>
      <p v-if="resultPreviewLoading" class="harness-drawer__note">正在按 C1 分页有界预取制品内容（一次一页，至多前 {{ resultPreviewRowLimit }} 行）…</p>
      <el-alert v-if="resultPreviewError" :title="resultPreviewError" type="warning" :closable="false" />
      <template v-else-if="resultPreviewRows.length">
        <p class="harness-meta-line">制品 {{ resultPreviewRef.slice(0, 8) }} · 共 {{ resultPreviewMeta && resultPreviewMeta.rowCount != null ? resultPreviewMeta.rowCount : '未知' }} 行 · 已按页预取 {{ resultPreviewRows.length }} 行<span v-if="resultPreviewRows.length > resultPreviewDisplayRows.length || resultPreviewColumns.length > resultPreviewDisplayColumns.length">（仅展示前 {{ resultPreviewDisplayRows.length }} 行、{{ resultPreviewDisplayColumns.length }} 列）</span></p>
        <div v-if="resultPreviewColumns.length" class="result-preview-grid"><table><tr><th v-for="column in resultPreviewDisplayColumns" :key="column">{{ column }}</th></tr><tr v-for="(row, rowIndex) in resultPreviewDisplayRows" :key="rowIndex"><td v-for="column in resultPreviewDisplayColumns" :key="column">{{ resultArtifactCellText(row[column]) }}</td></tr></table></div>
        <p v-else class="harness-drawer__note">制品行结构无法推断列名，仅提供下载，不做表格展示。</p>
        <el-button v-if="resultPreviewHasMore" size="mini" :disabled="resultPreviewLoading" @click="loadMoreResultArtifactPreview">{{ resultPreviewMoreLabel }}</el-button>
        <el-alert v-if="resultPreviewCapped" title="已达预览上限（累计行数上限），后续行不再加载；这是有界预取的内存保护，不代表制品内容到此为止" type="info" :closable="false" />
      </template>
      <p v-else-if="!resultPreviewLoading && !resultPreviewError" class="harness-drawer__note">制品暂无数据行。</p>
    </div>

    <!-- 工具抽屉 3：批次写入提案与历史批次计划（紧随工具栏下方就近展开） -->
    <div v-show="showBatchTool" class="harness-tool-group">
      <div v-if="taskMode && enabled && controlledWritesEnabled && workbookId" class="batch-plan-entry">
        <div class="harness-section-row">
          <span class="harness-section-label">批次写入</span>
          <el-button size="mini" :disabled="busy || operating || batchRunning" @click="openBatchProposalEntry">提案批量写入</el-button>
        </div>
        <template v-if="batchEntryOpen">
          <p class="harness-drawer__note">数据来源为「预览分析结果（只读）」列表当前选中的分析结果（C1 制品值经分块接口读取全部行）；为每个"结果→目标"对指定目标 Sheet 与起始格。</p>
          <p v-if="previewSelectedArtifact" class="harness-meta-line">结果：{{ previewSelectedArtifact.goal }} · {{ previewSelectedArtifact.rowCount }} 行 × {{ previewSelectedArtifact.columnCount }} 列 · 制品 {{ String(previewSelectedArtifact.selection.resultRef).slice(0, 8) }}</p>
          <p v-else class="harness-drawer__note">请先在上方「预览分析结果（只读）」列表选择要提案的分析结果。</p>
          <el-alert v-if="batchEntryError" :title="batchEntryError" type="warning" :closable="false" />
          <ol class="batch-plan-sheets">
            <li v-for="(pair, index) in batchEntryPairs" :key="'batch-entry-' + index" class="batch-pair-item">
              <div class="batch-pair-row">
                <span class="batch-pair-label">目标 Sheet</span>
                <el-select v-model="pair.sheetId" size="mini" :disabled="batchEntryBuilding" placeholder="选择目标 Sheet">
                  <el-option v-for="sheet in batchEntrySheetOptions" :key="sheet.sheetId" :value="sheet.sheetId" :label="sheet.name + '（' + sheet.sheetId + '）'" />
                </el-select>
              </div>
              <div class="batch-pair-row">
                <span class="batch-pair-label">起始行</span>
                <el-input-number v-model="pair.startRow" size="mini" :min="0" :disabled="batchEntryBuilding" />
                <span class="batch-pair-label">起始列</span>
                <el-input-number v-model="pair.startColumn" size="mini" :min="0" :disabled="batchEntryBuilding" />
                <el-button v-if="batchEntryPairs.length > 1" size="mini" type="text" :disabled="batchEntryBuilding" @click="removeBatchProposalTarget(index)">移除</el-button>
              </div>
            </li>
          </ol>
          <div class="harness-btn-row">
            <el-button size="mini" :disabled="batchEntryBuilding || !batchEntrySheetOptions.length" @click="addBatchProposalTarget">添加目标</el-button>
          </div>
          <div class="batch-policy-row">
            <span>统一覆盖政策：</span>
            <el-radio v-model="batchEntryOverwrite" label="empty-only" :disabled="batchEntryBuilding">empty-only（仅写入空白单元格）</el-radio>
            <el-radio v-model="batchEntryOverwrite" label="confirmed" :disabled="batchEntryBuilding">confirmed（允许覆盖目标内已有内容）</el-radio>
          </div>
          <div class="harness-btn-row">
            <el-button size="mini" type="primary" :disabled="!previewSelectedArtifact || batchEntryBuilding || busy || operating || batchRunning" @click="buildBatchProposal">构建提案预览</el-button>
            <el-button size="mini" type="text" :disabled="batchEntryBuilding" @click="closeBatchProposalEntry">放弃提案</el-button>
          </div>
          <template v-if="batchEntryPreview">
            <p class="harness-meta-line">已读取全部 {{ batchEntryPreview.rowCount }} 行组装（不做客户端截断；超限由服务端拒绝并透传消息）。</p>
            <ol class="batch-plan-sheets">
              <li v-for="item in batchEntryPreview.sheets" :key="'batch-entry-pv-' + item.sheetId + ':' + item.startRow + ':' + item.startColumn">
                Sheet（{{ item.sheetId }}）· 范围 {{ item.range }} · {{ item.rowCount }} 行 × {{ item.columnCount }} 列 = {{ item.totalCells }} 格 · 预计 {{ item.batchCount }} 批<span v-if="item.rejectRows.length" class="plan-query-warn"> · 第 {{ item.rejectRows.join('、') }} 行值含 &lt;/&gt;，将被网关拒绝</span>
              </li>
            </ol>
            <p class="harness-drawer__note">共 {{ batchEntryPreview.sheets.length }} 对目标 · 合计 {{ batchEntryPreview.totalCells }} 格 · 总批数预估 {{ batchEntryPreview.totalBatches }}。预算前置提示：请求体 ≤ 4 MiB、≤ 64 批、≤ 20 万格（以服务端为准，超限将被拒绝并透传消息）。</p>
            <el-button size="mini" type="primary" :disabled="busy || operating || batchRunning" @click="confirmBatchProposalEntry">确认并生成批量写入计划</el-button>
          </template>
        </template>
      </div>

      <div v-if="workbookId" class="batch-plan-discovery">
        <div class="harness-section-row">
          <span class="harness-section-label">批次恢复</span>
          <el-button size="mini" :disabled="operating || batchRunning || batchPlansLoading" @click="loadBatchPlans(1)">查找当前分支最近批次计划</el-button>
        </div>
        <p v-if="batchPlansError" class="plan-query-warn">{{ batchPlansError }}</p>
        <ol v-if="batchPlans.length" class="batch-discovery-list">
          <li v-for="plan in batchPlans" :key="plan.planId" class="batch-discovery-item">
            <div class="batch-discovery-item__head">
              <strong>{{ batchPlanLifecycleLabel(plan.status) }}</strong>
              <span>{{ plan.sheets.length }} 张表 · {{ plan.overwrite === 'confirmed' ? '允许覆盖原目标' : '仅写空白目标' }} · 已保存 {{ plan.persistedCount }}/{{ plan.totalBatches }} 批</span>
            </div>
            <small class="mono">计划编号：{{ plan.planId }}</small>
            <p v-for="sheet in plan.sheets" :key="sheet.sheetIndex" class="harness-meta-line">{{ sheet.sheetId }} · {{ sheet.range }}</p>
            <el-button size="mini" :disabled="operating || batchRunning" @click="inspectRecoveredBatchPlan(plan.planId)">人工核实此计划</el-button>
          </li>
        </ol>
        <div v-if="batchPlansTotal" class="harness-btn-row">
          <span>第 {{ batchPlansPage }} 页 · 共 {{ batchPlansTotal }} 份计划</span>
          <el-button size="mini" :disabled="operating || batchRunning || batchPlansLoading || batchPlansPage <= 1" @click="loadBatchPlans(batchPlansPage - 1)">上一页</el-button>
          <el-button size="mini" :disabled="operating || batchRunning || batchPlansLoading || batchPlansPage * 20 >= batchPlansTotal" @click="loadBatchPlans(batchPlansPage + 1)">下一页</el-button>
        </div>
        <p v-if="batchResumeReady" class="harness-note-box">原计划已核实。继续只执行未保存批次；已保存部分保留，不重新登记。当前本地编辑须先处理并重新打开服务器草稿。</p>
        <div class="harness-btn-row">
          <el-button v-if="batchResumeReady" size="mini" type="warning" :disabled="operating || batchRunning || !enabled || !controlledWritesEnabled" @click="resumeRecoveredBatchPlan">确认继续剩余批次</el-button>
          <el-button v-if="batchRecoveryBoundPlanId && batchRecoveryBoundPlanId === batchSelectedPlanId && batchRunState && !batchRunning" size="mini" :disabled="operating || batchAdoptBusy" @click="stopRecoveredBatchPlan">停止此计划并核实</el-button>
        </div>
      </div>
    </div>

    <!-- Agent Harness 运行态主卡 -->
    <div v-if="showRunCard" class="harness-run-card">
      <div class="harness-run-head">
        <div class="harness-run-head__top">
          <span class="harness-status-badge" :class="'harness-status-badge--' + statusTone(run.status)">
            <span v-if="activeRun && run.status !== 'WAITING_USER' && !overwriteRequest" class="harness-pulse-dot" />
            {{ statusLabel }}
          </span>
          <div v-if="!overwriteRequest" class="harness-run-head__actions">
            <el-button v-if="busy" size="mini" type="danger" plain :disabled="operating" @click="stop">停止任务</el-button>
            <el-button v-if="syncRequired || ['PAUSED', 'CANCELLING'].includes(run.status)" size="mini" type="warning" plain :disabled="operating" @click="recover">载入服务器草稿并核实停止</el-button>
          </div>
        </div>
        <strong class="harness-run-goal">{{ run.goal }}</strong>
      </div>

      <div class="harness-telemetry">
        <p v-if="run.kind === 'CONTROLLED_WRITE'" class="harness-telemetry__line">普通 AI 受控写入：{{ statusLabel }}</p>
        <template v-else>
          <p class="harness-telemetry__line">状态：{{ statusLabel }} · 计划 {{ run.planVersion || 0 }} · 模型调用 {{ run.modelCalls || 0 }} · {{ run.tokens || 0 }} tokens</p>
          <div v-if="planStepStats.total > 0" class="harness-progress-row">
            <div class="harness-progress-track">
              <div
                class="harness-progress-fill"
                :class="{ 'harness-progress-fill--error': run.status === 'FAILED', 'harness-progress-fill--done': run.status === 'COMPLETED' }"
                :style="{ width: planStepStats.percent + '%' }"
              />
            </div>
            <span class="harness-progress-text">{{ planStepStats.done }}/{{ planStepStats.total }} 步</span>
          </div>
        </template>
      </div>

      <!-- 可视化步骤时间线 -->
      <ol v-if="run.plan" class="harness-stepper">
        <li
          v-for="(step, idx) in displaySteps"
          :key="step.stepId"
          class="harness-step"
          :class="'harness-step--' + statusTone(step.status)"
        >
          <span class="harness-step__marker">
            <i v-if="step.status === 'SUCCEEDED'" class="el-icon-check"></i>
            <i v-else-if="step.status === 'RUNNING'" class="el-icon-loading"></i>
            <i v-else-if="step.status === 'FAILED'" class="el-icon-close"></i>
            <span v-else>{{ idx + 1 }}</span>
          </span>
          <div class="harness-step__body">
            <div class="harness-step__text">{{ label(step.status) }} {{ step.objective }}</div>
            <div class="harness-step__meta">
              <span v-if="step.tool" class="harness-tool-pill">{{ stepToolLabel(step.tool) }}</span>
              <span class="harness-step-state">{{ label(step.status) }}</span>
            </div>
          </div>
        </li>
      </ol>

      <!-- 阶段 2B：query_rows 只读查询结果（复用后端 querySummary 字段，不展开整表） -->
      <div v-if="queryRowsResults.length" class="plan-query-results">
        <div class="harness-subcard-title">查询结果（只读）</div>
        <div v-for="item in queryRowsResults" :key="'query-' + item.stepId" class="plan-query-item">
          <p class="plan-query-head">
            {{ item.objective }}：{{ item.pageLabel }}
            <span v-if="!item.complete" class="plan-query-warn">· 查询未完成：{{ item.reason }}</span>
          </p>
          <p v-if="item.revisionShort" class="plan-query-source">来源版本 {{ item.revisionShort }}</p>
          <div v-if="item.hits.length" class="plan-query-table-wrap">
            <table class="plan-query-table">
              <thead>
                <tr><th>Sheet</th><th>地址</th><th>命中值</th><th>所需列值</th></tr>
              </thead>
              <tbody>
                <tr v-for="(hit, hi) in item.hits" :key="hi">
                  <td>{{ hit.sheetName || hit.sheetId }}</td>
                  <td class="mono">{{ hit.address }}</td>
                  <td>{{ hit.matchedValue }}</td>
                  <td><span v-for="(cell, ci) in hit.values" :key="ci" class="plan-query-cell">{{ cell.label }}={{ cell.value }}</span></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else-if="!item.complete" class="plan-query-warn">查询未完成，未返回命中记录。</p>
          <p v-if="item.truncated" class="harness-drawer__note">仅展示前 {{ item.hits.length }} 条命中，完整结果见任务制品。</p>
        </div>
      </div>

      <p v-if="run.plan && run.plan.changeReason" class="harness-note-box">计划说明：{{ run.plan.changeReason }}</p>
      <p v-if="run.message && !overwriteRequest" class="harness-note-box">{{ run.message }}</p>

      <!-- 持久化与安全提示底条 -->
      <div class="harness-safety-bar">
        <p v-if="run.plan && !run.plan.steps.some(step => ['apply_actions', 'write_result'].includes(step.tool))">
          <i class="el-icon-view"></i> 只读任务，未修改工作簿内容。
        </p>
        <p v-else>
          <i class="el-icon-document-checked"></i> 草稿：{{ run.persistenceStatus === 'SAVED' ? '已保存' : '尚未确认保存' }}；正式版本请在版本管理中主动提交。
        </p>
        <p v-if="run.completedSteps && run.completedSteps.length">
          <i class="el-icon-finished"></i> 已有 {{ run.completedSteps.length }} 个步骤生效或验证通过。<span v-if="activeRun">停止任务不会撤销已保存结果。</span>
        </p>
      </div>

      <!-- 读取展示结果 -->
      <div v-if="run.status === 'COMPLETED' && run.plan && run.plan.steps.some(step => step.tool === 'read_display')" class="plan-read-results">
        <div class="harness-subcard-title">读取结果（任务读取时的数据）</div>
        <p v-if="readDisplayLoading" class="harness-drawer__note">正在载入结果…</p>
        <p v-if="readDisplayError" class="plan-query-warn">{{ readDisplayError }} <el-button size="mini" @click="loadReadDisplayResults">重试读取</el-button></p>
        <div v-for="item in readDisplayResults" :key="item.stepId" class="plan-read-item">
          <p class="plan-read-item__title">{{ item.objective }}</p>
          <read-display-result :result="item.result" />
        </div>
      </div>

      <p v-if="activeRun && (pollDelayed || heartbeatDelayed)" class="harness-note-box">
        {{ pollDelayed ? '正在等待服务器返回任务进度，请勿重复提交。' : '任务续租响应较慢，正在重试。' }}
      </p>
      <el-alert v-if="error" :title="error" type="warning" :closable="false" />

      <!-- 人工介入确认卡片（HITL） -->
      <div v-if="overwriteRequest" class="harness-hitl" role="group" aria-label="确认覆盖">
        <div class="harness-hitl__header">
          <i class="el-icon-warning-outline"></i>
          <span>是否覆盖已有内容？</span>
        </div>
        <p class="harness-hitl__question">
          <strong>{{ overwriteRequest.sheetName }}!{{ overwriteRequest.range }}</strong>
          中有 {{ overwriteRequest.occupiedCount }} 个单元格已有内容。同意后将写入该区域并继续本次任务。
        </p>
        <div class="harness-hitl__actions">
          <el-button size="mini" :disabled="operating" @click="stop">取消并停止</el-button>
          <el-button size="mini" type="warning" :disabled="operating" @click="confirmOverwrite">同意并覆盖</el-button>
        </div>
      </div>
      <div v-else-if="activeRun && (run.question || run.status === 'WAITING_USER')" class="harness-hitl">
        <div class="harness-hitl__header">
          <i class="el-icon-question"></i>
          <span>需要补充条件后继续</span>
        </div>
        <p class="harness-hitl__question">{{ run.question }}</p>
        <el-input v-model="answer" type="textarea" :rows="2" placeholder="补充字段映射或业务口径" />
        <div class="harness-hitl__actions">
          <el-button size="mini" type="warning" :disabled="!answer.trim() || operating" @click="sendAnswer">提交补充条件</el-button>
        </div>
      </div>

      <!-- 可折叠执行轨迹 -->
      <div class="harness-trace-bar">
        <el-button size="mini" type="text" icon="el-icon-notebook-2" @click="toggleDetails">
          {{ details ? '收起' : '查看' }}执行记录{{ events.length ? '（' + events.length + '）' : '' }}
        </el-button>
      </div>
      <div v-if="details" class="harness-trace-panel">
        <div v-if="eventsLoading" class="harness-trace-state">
          <i class="el-icon-loading"></i> 正在加载执行记录…
        </div>
        <div v-else-if="eventsError" class="harness-trace-state harness-trace-state--error">
          <span>{{ eventsError }}</span>
          <el-button size="mini" type="text" @click="loadRunEvents">重试</el-button>
        </div>
        <div v-else-if="!events.length" class="harness-trace-state">
          暂无执行记录
        </div>
        <ul v-else class="harness-trace-list">
          <li v-for="event in events" :key="event.sequence">
            <span class="harness-trace-seq">#{{ event.sequence }}</span>
            <span class="harness-trace-msg">{{ event.message }}</span>
          </li>
        </ul>
      </div>
    </div>
    <el-alert v-else-if="error && !(run && run.runId)" :title="error" type="warning" :closable="false" />

    <div v-if="syncRequired && !run" class="harness-sync-bar">
      <el-button size="mini" type="warning" :disabled="operating" @click="attach">重新核实工作区</el-button>
    </div>

    <!-- 批次写入计划确认卡（冻结提案即刻展示） -->
    <div v-if="taskMode && batchProposal && !batchRunActive" class="batch-plan-confirmation">
      <div class="harness-card__header">
        <strong>批量写入计划确认（多 Sheet 一次确认整份计划）</strong>
      </div>
      <p class="harness-meta-line">工作簿 {{ batchProposal.workbookId }} · 分支 {{ batchProposal.identityBranchId }} · 统一覆盖政策：{{ batchProposal.overwrite === 'confirmed' ? 'confirmed（允许覆盖目标内已有内容）' : 'empty-only（仅写入空白单元格）' }}；运行中不逐 Sheet、逐批重复确认，所有 Sheet 共用本次选定的覆盖政策。</p>
      <ol class="batch-plan-sheets">
        <li v-for="sheet in batchProposal.sheets" :key="sheet.sheetId + ':' + sheet.sheetIndex">Sheet {{ sheet.sheetIndex }}（{{ sheet.sheetId }}）· 范围 {{ sheet.range }} · {{ sheet.rowCount }} 行 × {{ sheet.columnCount }} 列 = {{ sheet.rowCount * sheet.columnCount }} 格 · 预计 {{ sheet.batchCount }} 批</li>
      </ol>
      <p class="harness-meta-line">共 {{ batchProposal.sheets.length }} 张 Sheet · 合计 {{ batchProposal.totalCells }} 格 · 总批数预算 {{ batchProposal.totalBatches }}（以服务端登记后的真实批次清单为准）。</p>
      <el-alert title="失败可能已有部分批次保存、不会自动回滚；已保存部分可核对。新增目标、扩大范围、改值或改政策必须重新确认。" type="warning" :closable="false" />
      <div class="harness-btn-row">
        <el-button size="mini" type="primary" :disabled="busy || operating || batchRunning" @click="confirmBatchPlan">确认并分批执行整份计划</el-button>
        <el-button size="mini" :disabled="batchRunning" @click="closeBatchProposal">放弃本次确认</el-button>
      </div>
    </div>

    <!-- 批次写入执行与核实进度卡（服务端真实进度驱动） -->
    <div v-if="batchRunState" class="batch-plan-progress">
      <!-- C5-D3 复审 P1：取消文案须与服务端收敛事实一致——CANCELLED（cancelConverged）不再声称「保护保持」；
           CANCELLING / planStatus 缺失仍为「取消中（保护保持）」。
           C5-D3 复审三轮 P1：取消收敛后本地接纳完成（cancelLocallyAdopted）才显示「已取消（本地已同步）」；
           收敛但本地尚未接纳（保护保持、采纳编排未成功）显示「已取消（本地同步中）」。 -->
      <div class="harness-card__header">
        <strong>批次计划 {{ batchRunState.planId || '登记中' }} · {{ batchRunState.phase === 'completed' ? '完成' : batchRunState.phase === 'cancelled' ? (cancelLocallyAdopted ? '已取消（本地已同步）' : cancelConverged ? '已取消（本地同步中）' : '取消中（保护保持）') : batchRunState.phase === 'failed' ? '已停止（保持保护）' : '执行中' }}</strong>
      </div>
      <p class="harness-meta-line">已保存批次 {{ batchRunState.persistedCount }}/{{ batchRunState.totalBatches }}（服务端真实进度，非定时增长）。</p>
      <el-progress :percentage="batchProgressPercent" :stroke-width="8" :status="batchRunState.phase === 'completed' ? 'success' : (batchRunState.phase === 'failed' ? 'exception' : undefined)" />
      <ol class="batch-plan-sheets">
        <li v-for="sheet in batchRunState.sheets" :key="'run-' + sheet.sheetIndex">Sheet {{ sheet.sheetIndex }}（{{ sheet.sheetId }}）· {{ batchSheetStatusLabel(sheet.status) }} · 已保存 {{ sheet.persistedCount }}/{{ sheet.totalBatches }}<span v-if="sheet.range"> · 范围 {{ sheet.range }}</span></li>
      </ol>
      <p v-if="batchRunState.message" class="harness-note-box">{{ batchRunState.message }}</p>
      <el-alert v-if="batchError" :title="batchError" type="error" :closable="false" />
      <div class="harness-btn-row">
        <el-button v-if="batchRunning" size="mini" type="danger" plain :disabled="!batchCoordinator" @click="cancelBatchRun">停止派发并取消计划</el-button>
        <el-button v-if="batchRecoveryAvailable" size="mini" type="warning" :disabled="operating || batchRunning" :loading="batchRecoveryBusy" @click="verifyBatchRecovery">核实批次落盘结果（人工触发）</el-button>
      </div>
    </div>
  </section>
</template>

<script>
import { agentCapabilities, agentRequest, activeAgent, getAgent, agentWorkspace, getBatchPlan, listBatchPlans, cancelBatchPlan, getEffectBatches } from '@/api/ai/agent'
import { getArtifact, getArtifactChunks } from '@/api/ai/dataset'
import { createOperationId } from '../change-capture'
import ReadDisplayResult from './ReadDisplayResult.vue'
import { classifyAiActions, submitControlledCall, createOrResolveControlledRun, resolveControlledCreation } from '../controlled-write-executor'
import { buildQueryRowsView } from '../agent-query-view'
const TERMINAL = ['COMPLETED', 'CANCELLED', 'FAILED']
function isNetworkDelay(error) {
  return error && !error.response && !error.run && ['ECONNABORTED', 'ETIMEDOUT', 'ERR_NETWORK'].includes(error.code)
}
// C5-D2 复审 P2-05：批次计划运行的终态相位（与协调器 run() 三种收尾一一对应：completed=全部 Sheet
// 收敛核实、cancelled=取消收敛停止、failed=停止并保持保护）。终态后 batchRunState 作为服务端事实
// 继续展示，但不再阻塞下一份提案的确认区（同一工作区连续两份计划可进入确认）；其余相位
// （registering/…/cancelling/heartbeat-degraded/未知）一律视为运行活跃——确认区保持隐藏，
// CANCELLING（取消未收敛）绝不放行新确认，不破坏保护。
const BATCH_TERMINAL_PHASES = ['completed', 'cancelled', 'failed']
// C5-D2 批次计划确认界面的范围标签（仅展示；与服务端 cellName 同口径的 0 基行列 → A1）。
function a1Cell(row, column) {
  let name = '', c = column
  do { name = String.fromCharCode(65 + c % 26) + name; c = Math.floor(c / 26) - 1 } while (c >= 0)
  return name + (row + 1)
}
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
  props: {
    workbookId: { type: [Number, String], default: null },
    workspace: { type: Object, required: true },
    embeddedMode: { type: Boolean, default: false },
    viewMode: { type: String, default: 'task' }
  },
  data: () => ({ enabled: false, recoveryAvailable: false, snapshotWritesEnabled: false, controlledWritesEnabled: false, ordinaryWritesEnabled: false, resultWritesEnabled: false,
    readDisplayEnabled: false, readDisplayResults: [], readDisplayLoading: false, readDisplayError: '', readDisplayRunId: null,
    resultSheetWritesEnabled: false, resultNewSheet: false, resultSheetName: '', resultSheetRows: 3, resultSheetColumns: 2,
    resultArtifacts: [], selectedResultRef: '', resultPickerOpen: false, loadingResults: false, resultListEpoch: 0, controlledActions: [], syncRequired: false, generation: 0,
    // C4-A 只读预览独立状态：数据源为新端点 read-only-results，仅受 enabled 门禁；
    // 与写回状态（resultArtifacts/selectedResultRef/selectedArtifact）互不赋值，预览项不产生写回授权。
    previewResultArtifacts: [], previewSelectedRef: '', previewPickerOpen: false, previewLoadingResults: false, previewListEpoch: 0, previewExcludedInline: 0, previewTotalCandidates: 0,
    resultPreviewOpen: false, resultPreviewLoading: false, resultPreviewError: '', resultPreviewRef: '', resultPreviewMeta: null, resultPreviewColumns: [], resultPreviewRows: [], resultPreviewCursor: null, resultPreviewHasMore: false, resultPreviewEpoch: 0, resultPreviewPending: [], resultPreviewCapped: false,
    useAgent: false, allowOverwrite: false, run: null, events: [], eventsLoading: false, eventsError: '', error: '', answer: '', details: false,
    timer: null, heartbeatTimer: null, polling: false, operating: false, responseEpoch: 0, responseSequence: 0, acceptedStateSequence: 0,
    heartbeatInFlight: null, heartbeatDelayed: false, pollDelayed: false,
    clientId: createOperationId(), pendingRequest: null, pendingKind: null, creationUncertain: false,
    // C5-D2 批次计划：一次确认提案（冻结）与执行期事实状态。进度只由服务端事实事件驱动（persistedCount/total），
    // 无定时器假增长；心跳由协调器内部负责。
    batchProposal: null, batchProposalOpen: false, batchRunning: false, batchCoordinator: null, batchRunState: null, batchError: '', batchRecoveryBusy: false,
    batchPlans: [], batchPlansTotal: 0, batchPlansPage: 1, batchPlansLoading: false, batchPlansError: '', batchDiscoveryEpoch: 0, batchSelectedPlanId: null, batchResumeReady: null,
    batchRecoveryOperation: null, batchRecoveryBoundPlanId: null,
    // C5-D3 复审三轮 P1（取消接纳）：batchAdoptBusy=采纳编排进行中（重入闸）；batchCancelAdopted=已接纳
    //（幂等锚——接纳成功后重复投影/重复触发不再编排，直到 beginStateChange 复位或新计划确认）
    batchAdoptBusy: false, batchCancelAdopted: false,
    // C5-D2 复审 P1-1 提案入口构建状态：数据来源=只读分析结果列表当前选中项（previewSelectedArtifact），
    // 目标 Sheet 清单来自工作区快照；与写回状态互不赋值，预览选中项仅作为提案数据源、不构成写回授权。
    batchEntryOpen: false, batchEntryPairs: [], batchEntryOverwrite: 'empty-only', batchEntrySheetOptions: [],
    batchEntryBuilding: false, batchEntryPreview: null, batchEntryError: '', batchEntryEpoch: 0,
    activeToolTab: '' }),
  computed: { activeRun() { return !!(this.run && this.run.runId && !TERMINAL.includes(this.run.status)) },
    batchRecoveryIdentityKey() {
      const id = this.workspace && typeof this.workspace.getIdentity === 'function' ? this.workspace.getIdentity() : { workbookId: this.workbookId }
      return JSON.stringify({ workbookId: id.workbookId, branchId: id.branchId, generation: id.generation })
    },
    busy() { return this.activeRun || this.syncRequired },
    askBeforeOverwrite() { return this.embeddedMode ? this.viewMode === 'task' : this.useAgent },
    overwriteRequest() {
      const run = this.run
      if (!run || !['WAITING_USER', 'PAUSED'].includes(run.status)) return null
      const request = run.overwriteRequest
      if (!request || !request.token || !request.sheetName || !request.range || !(request.occupiedCount > 0)) return null
      return request
    },
    statusLabel() { return this.overwriteRequest ? '等待确认覆盖' : this.label(this.run.status) },
    displaySteps() {
      const run = this.run
      if (!run || !run.plan || !Array.isArray(run.plan.steps)) return []
      if (!['FAILED', 'CANCELLED'].includes(run.status)) return run.plan.steps
      // 受控调用终止时，服务端可能仍保留上一次的步骤快照。只调整时间线，不改执行记录。
      return run.plan.steps.map((step, index) => {
        if (step.status === 'PENDING') return { ...step, status: 'NOT_EXECUTED' }
        if (step.status !== 'RUNNING') return step
        const call = run.call
        const neverClaimed = index === run.stepIndex && call && call.status === 'CANCELLED' && call.resolution === 'never-claimed'
        return { ...step, status: neverClaimed ? 'NOT_EXECUTED' : 'UNCONFIRMED' }
      })
    },
    // 阶段 2B：只读 query_rows 步骤结果（服务端 outputs[stepId].dataSummary 为有界 querySummary）。
    queryRowsResults() {
      const run = this.run
      if (!run || !run.plan || !Array.isArray(run.plan.steps)) return []
      const outputs = run.outputs && typeof run.outputs === 'object' ? run.outputs : {}
      return run.plan.steps
        .filter(step => step && step.tool === 'query_rows' && step.status === 'SUCCEEDED')
        .map(step => {
          const output = outputs[step.stepId]
          const view = buildQueryRowsView(output && output.dataSummary)
          return view ? Object.assign({ stepId: step.stepId, objective: step.objective || '' }, view) : null
        })
        .filter(Boolean)
    },
    selectedArtifact() { return this.resultArtifacts.find(item => item.selection.resultRef === this.selectedResultRef) },
    previewSelectedArtifact() { return this.previewResultArtifacts.find(item => item.selection.resultRef === this.previewSelectedRef) },
    previewInlineNotice() { return this.previewExcludedInline > 0 ? '另有 ' + this.previewExcludedInline + ' 个结果因 inline 存储本页不支持预览' : '' },
    resultPreviewRowLimit() { return RESULT_ARTIFACT_PREVIEW_ROWS },
    resultPreviewMoreLabel() { return this.resultPreviewHasMore && this.resultPreviewMeta ? '已加载前 ' + this.resultPreviewRows.length + ' 行（制品共 ' + (this.resultPreviewMeta.rowCount == null ? '未知' : this.resultPreviewMeta.rowCount) + ' 行），加载更多仅按页续取' : '' },
    resultPreviewDisplayRows() { return this.resultPreviewRows.slice(0, RESULT_ARTIFACT_PREVIEW_DISPLAY_ROWS) },
    resultPreviewDisplayColumns() { return this.resultPreviewColumns.slice(0, RESULT_ARTIFACT_PREVIEW_DISPLAY_COLUMNS) },
    // C5-D2 复审 P2-05：批次运行活跃态（非终态）。终态后 batchRunState 保留展示但不再阻塞确认区；
    // 未知相位按活跃处理（保护优先）。
    batchRunActive() { return !!this.batchRunState && !BATCH_TERMINAL_PHASES.includes(this.batchRunState.phase) },
    // C5-D3 复审 P1（取消收敛区分）：planStatus 来自服务端计划投影（applyBatchEvent 写入）。
    // CANCELLED = 服务端已确认取消收敛（BatchWriteService.projectPlan：计划原为 CANCELLING 且最后一个
    // 子 run 也是 CANCELLED）；CANCELLING = 服务端仍在核实收口（保护保持）。
    // planStatus 缺失/未知一律视为未收敛（保护优先）——不得仅凭 sheets 形状推断收敛：D1 的 CANCELLED
    // 响应仍保留已创建 Sheet 的 effectId、已保存批数与 NOT_STARTED 的未开始 Sheet。
    cancelConverged() { return !!this.batchRunState && this.batchRunState.planStatus === 'CANCELLED' },
    // C5-D3 复审三轮 P1（取消终态本地接纳）：服务端确认取消收敛（cancelConverged）不等于本地已接纳——
    // 接纳 = 采纳编排成功（服务器草稿同步 + 检查点版本核对 + 保护释放，编排本体在产品页
    // workspace.adoptCancelledBatchPlan）。本地尚未接纳时 syncRequired 仍 true；接纳成功（保护释放）后本
    // 计算属性才成立，驱动「已取消（本地已同步）」文案。
    cancelLocallyAdopted() { return this.cancelConverged && !this.syncRequired },
    // 取消采纳待办（自动触发条件，watch 过渡到 true 时执行一次采纳编排）：服务端已确认取消收敛、本地尚未
    // 接纳（syncRequired 保持 + 未标记已接纳）、批次收尾已完成（batchRunning=false——收尾前触发改写
    // batchRunState 会与协调器事实事件竞争）。人工重试走 verifyBatchRecovery 路由，不依赖本条件。
    cancelAdoptionPending() {
      const state = this.batchRunState
      return !!state && !!state.planId && state.phase === 'cancelled' && this.cancelConverged &&
        !this.batchCancelAdopted && this.syncRequired === true && this.batchRunning === false
    },
    // C5-D3 复审 P1「护栏漏掉两个时点」整改：批次关闭护栏改为「批次守护期」判定，覆盖批次准备、执行与
    // 待核实全程；收敛结果放行，普通 Agent（无任何批次信号）保持放行。agentLocked 是共享工作区锁
    // （普通受控任务运行期同样为 true），不得作为关闭面板依据。经 batch-close-guard 事件同步给
    // AiChatPanel.close()；batchRunning / batchRunState / batchRecoveryAvailable / cancelConverged 任一变化
    // 都必须重新发射（见 watch），否则 AiChatPanel 会持旧值误放行或误拦。
    batchCloseGuard() {
      // 时点一：批次准备/登记/执行中。confirmBatchPlan 在 workspace.prepare() 之前就置 batchRunning=true，
      // 而 registering 计划状态要等 prepare 返回后才写入——该窗口 batchRunState 仍为空。仅凭相位判定会
      // 漏判，关闭面板将销毁 AgentTaskPanel（generation++/responseEpoch++，协调器票据失效、计划无从追回）。
      if (this.batchRunning) return true
      const state = this.batchRunState
      if (!state) return false
      // 时点二之放行面：completed 表示计划全部保存并核实完毕 → 放行（P2-05 连续计划流：同一工作区可再确认）。
      if (state.phase === 'completed') return false
      // 时点二：取消后仍待核实。cancelled ≠ 服务端已收敛——协调器 run() 的 catch 终态会发 cancelled，
      // 而服务端计划可能仍停在 CANCELLING（等待 reconcile 收敛）。服务端计划投影为 CANCELLED
      // （cancelConverged，已确认收敛）也必须等本地接纳齐备（复审三轮 P1：服务器草稿同步 + 检查点版本
      // 核对 + 保护释放——syncRequired 释放且标记已接纳）才放行；CANCELLING / planStatus 缺失 / 已收敛但
      // 本地未接纳（保护优先）继续拒绝关闭——此时已保存部分仍需核实入口。
      // 注意：不得凭「存在带 effectId 的 Sheet 未全部保存」推断未收敛——服务端 CANCELLED 投影同样保留
      // 已创建 Sheet 的 effectId 与部分保存计数（D1 实际响应形状），收敛判定只认 planStatus。
      if (state.phase === 'cancelled') return !this.cancelConverged || (this.syncRequired && !this.batchCancelAdopted)
      // 其余非终态相位（registering/confirming/executing/cancelling/VERIFY_REQUIRED/failed）继续保护：
      // failed 是「已停止但保护未释放」，人工核实通过前不得关闭；未枚举相位按既有保护优先约定处理。
      return true
    },
    // C5-D3：人工核实入口可见性——批次计划停止（failed/cancelled）且已登记（planId）、存在待核实 Sheet
    // （有 effect 身份且未全部保存）时提供入口；核实编排由产品页 workspace.reconcileBatchPlanFacts 承担。
    // C5-D3 复审 P1：全部 Sheet 本地已 COMPLETED 但计划级收敛未确认（终态收敛失败后，如最终计划查询失败）
    // 同样提供入口——产品页编排据此进入计划级重查模式（重查计划及最终检查点），重查成功前保护保持、
    // 入口可重试；计划已完成（phase=completed）不提供入口。
    batchRecoveryAvailable() {
      const state = this.batchRunState
      if (!state || !state.planId || this.batchRunning) return false
      // C5-D3 复审三轮 P1（取消接纳）：服务端已确认取消收敛（planStatus=CANCELLED）且本地已完成接纳
      //（保护释放）→ 无需核实入口；已保存的部分批次作为既成事实保留展示。收敛但本地尚未接纳（采纳编排
      // 未成功，syncRequired 保护仍在）→ 保留核实入口（verifyBatchRecovery 路由到取消采纳编排，可人工重试）。
      if (state.phase === 'cancelled' && this.cancelConverged) return this.syncRequired === true && !this.batchCancelAdopted
      if (state.phase !== 'failed' && state.phase !== 'cancelled') return false
      const sheets = state.sheets || []
      if (sheets.some(sheet => sheet && sheet.effectId && !(sheet.totalBatches > 0 && sheet.status === 'COMPLETED' && sheet.persistedCount === sheet.totalBatches))) return true
      return sheets.length > 0 && sheets.every(sheet => sheet && sheet.totalBatches > 0 && sheet.status === 'COMPLETED' && sheet.persistedCount === sheet.totalBatches)
    },
    planStepStats() {
      const steps = this.run && this.run.plan && Array.isArray(this.run.plan.steps) ? this.run.plan.steps : []
      const total = steps.length
      if (!total) return { total: 0, done: 0, percent: 0 }
      const done = steps.filter(step => step && step.status === 'SUCCEEDED').length
      return { total, done, percent: Math.round((done * 100) / total) }
    },
    batchProgressPercent() {
      const state = this.batchRunState
      if (!state || !state.totalBatches) return 0
      return Math.min(100, Math.max(0, Math.round((Number(state.persistedCount || 0) * 100) / Number(state.totalBatches))))
    },
    showSheetTool() {
      return this.activeToolTab === 'sheet'
    },
    showArtifactsTool() {
      return this.activeToolTab === 'artifacts'
    },
    showBatchTool() {
      return this.activeToolTab === 'batch' && (this.taskMode || this.batchCloseGuard)
    },
    taskMode() {
      return !this.embeddedMode || this.viewMode === 'task'
    },
    showRunCard() {
      return !!(this.run && this.run.runId && (this.taskMode || this.run.kind === 'CONTROLLED_WRITE' || this.busy))
    },
    hasWorkbenchControls() {
      return this.enabled || this.controlledWritesEnabled || this.resultSheetWritesEnabled || !!this.workbookId
    },
    hasActiveHarnessContent() {
      return this.showRunCard || !!this.batchRunState || this.syncRequired || !!this.error || this.resultPreviewOpen || this.showSheetTool || this.showArtifactsTool
    } },
  watch: {
    batchRecoveryIdentityKey() { this.resetRecoveryIdentity() },
    workbookId() { this.resultNewSheet = false; this.resultSheetName = ''; this.attach() },
    busy(value) { this.$emit('busy', value); if (value) this.workspace.lock(true) },
    resultNewSheet(value) { if (value && this.activeToolTab !== 'sheet') this.activeToolTab = 'sheet' },
    resultPickerOpen(value) { if (value && this.activeToolTab !== 'artifacts') this.activeToolTab = 'artifacts' },
    previewPickerOpen(value) { if (value && this.activeToolTab !== 'artifacts') this.activeToolTab = 'artifacts' },
    batchEntryOpen(value) { if (value && this.activeToolTab !== 'batch') this.activeToolTab = 'batch' },
    batchResumeReady(value) { if (value && this.activeToolTab !== 'batch') this.activeToolTab = 'batch' },
    // C5-D3 复审二轮 P2：batchCloseGuard 事件化同步——deep 覆盖 applyBatchEvent 对 batchRunState 的
    // 原地改写（planId/相位/逐 Sheet 进度）；batchRunState 各赋值点另有显式发射兜底，事件驱动路径不遗漏。
    // C5-D3 复审 P1：护栏新增 batchRunning（准备期无 batchRunState）与 batchRecoveryAvailable（cancelled
    // 是否有待核实事实）两个输入，必须同样事件化——否则输入变化而 batchRunState 未变时 AiChatPanel 持
    // 旧值：准备期漏拦（batchRunning true 但未发射）、核实收敛后误拦（已放行但未发射 false）。
    batchRunState: {
      handler() { this.$emit('batch-close-guard', this.batchCloseGuard) },
      deep: true
    },
    batchRunning() { this.$emit('batch-close-guard', this.batchCloseGuard) },
    batchRecoveryAvailable() { this.$emit('batch-close-guard', this.batchCloseGuard) },
    // C5-D3 复审 P1（取消收敛）：cancelConverged 是 batchCloseGuard 的独立输入（cancelled 分支由
    // batchRecoveryAvailable 改为 !cancelConverged）。applyBatchEvent 原地写 planStatus 时 deep watch 已
    // 覆盖；此处再显式监听，保证取消收敛的判定变化一定送达 AiChatPanel.close()（如 planStatus 由
    // CANCELLING → CANCELLED 收敛瞬间放行），不依赖 batchRunState 引用是否变化。
    cancelConverged() { this.$emit('batch-close-guard', this.batchCloseGuard) },
    // C5-D3 复审三轮 P1（取消接纳自动触发）：服务端确认取消收敛且本地尚未接纳的待办成立（batchRunning
    // 收尾完成后的过渡，或经核实的 planStatus=CANCELLED 到达）→ 自动执行一次采纳编排（幂等闸在
    // adoptCancelledBatchPlan 内：进行中/已接纳直接短路；失败保持待办由核实入口人工重试，watch 不重放）。
    cancelAdoptionPending(value) { if (value) this.adoptCancelledBatchPlan() }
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
      this.$emit('capabilities', { enabled: this.enabled, controlledWritesEnabled: this.controlledWritesEnabled, snapshotWritesEnabled: this.snapshotWritesEnabled })
      if (this.workbookId) await this.attach() } catch (e) { this.error = '智能体服务暂不可用：' + e.message; if (this.workbookId) await this.attach() }
  },
  beforeDestroy() { this.generation++; this.beginStateChange() },
  methods: {
    setAgentMode(next) {
      const target = !!next
      if (this.busy || (target && !(this.controlledWritesEnabled || this.snapshotWritesEnabled))) return
      this.useAgent = target
      this.$emit('mode', target)
    },
    toggleToolTab(tab) {
      this.activeToolTab = this.activeToolTab === tab ? '' : tab
    },
    toggleDetails() {
      this.details = !this.details
      if (this.details && this.run && this.run.runId && !this.events.length && !this.eventsLoading) {
        this.loadRunEvents()
      }
    },
    async loadRunEvents() {
      const id = this.run && this.run.runId
      if (!id || this.eventsLoading) return
      const generation = this.generation
      this.eventsLoading = true
      this.eventsError = ''
      try {
        const list = await agentRequest('/runs/' + id + '/events?after=0', null, 'get')
        if (generation !== this.generation || !this.run || this.run.runId !== id) return
        if (Array.isArray(list)) {
          const seen = new Set(this.events.map(item => item && item.sequence))
          const merged = this.events.slice()
          for (const item of list) {
            if (item && !seen.has(item.sequence)) {
              seen.add(item.sequence)
              merged.push(item)
            }
          }
          merged.sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0))
          this.events = merged.slice(-200)
        }
      } catch (e) {
        if (generation === this.generation && this.run && this.run.runId === id) {
          this.eventsError = isNetworkDelay(e) ? '执行记录加载超时，请重试。' : (e && e.message) || '执行记录加载失败'
        }
      } finally {
        if (generation === this.generation && (!this.run || this.run.runId === id)) {
          this.eventsLoading = false
        }
      }
    },
    stepToolLabel(tool) {
      return ({
        query_rows: '数据查询',
        read_display: '读取展示',
        apply_actions: '受控写入',
        write_result: '结果写回',
        analyze: '数据分析'
      })[tool] || tool
    },
    statusTone(status) {
      if (['COMPLETED', 'SUCCEEDED'].includes(status)) return 'success'
      if (['FAILED', 'CANCELLED'].includes(status)) return 'danger'
      if (['WAITING_USER', 'PAUSED', 'CANCELLING'].includes(status)) return 'waiting'
      if (['QUEUED', 'PLANNING', 'EXECUTING', 'REPLANNING', 'VERIFYING', 'RUNNING'].includes(status)) return 'running'
      return 'muted'
    },
    hasRecoveryReplaceConsent(approval) {
      return !!approval && approval.planId === this.batchRecoveryBoundPlanId && approval.identity === this.batchRecoveryIdentityKey &&
        !!approval.fingerprint && this.workspace.captureBatchRecoveryState().fingerprint === approval.fingerprint
    },
    async refreshRecoveredFacts() {
      const ticket = this.batchDiscoveryTicket(this.batchRecoveryBoundPlanId)
      this.operating = true
      try {
        const plan = await getBatchPlan(ticket.planId)
        if (!this.currentBatchDiscovery(ticket)) return
        const identity = this.workspace.getIdentity()
        if (plan.planId !== ticket.planId || String(plan.workbookId) !== String(identity.workbookId) || String(plan.branchId) !== String(identity.branchId)) throw new Error('核实计划身份不符')
        let unresolved = false
        for (const s of plan.sheets) if (s.effectId) {
          const effect = await getEffectBatches(s.effectId)
          if (!this.currentBatchDiscovery(ticket)) return
          if (effect.runId !== s.runId || effect.effectId !== s.effectId || String(effect.workbookId) !== String(identity.workbookId) || String(effect.branchId) !== String(identity.branchId)) throw new Error('核实 effect 身份不符')
          unresolved = unresolved || effect.batches.some(b => ['UNKNOWN', 'DISPATCHED'].includes(b.status))
        }
        this.batchRunState = { ...plan, planStatus: plan.status, phase: ['CANCELLED', 'CANCELLING'].includes(plan.status) ? 'cancelled' : 'failed',
          message: '已读取服务器事实（' + plan.persistedCount + '/' + plan.totalBatches + ' 批）' + (unresolved ? '，仍有待核实或在途批次' : '') + '；本地未保存编辑保留，暂不载入服务器草稿' }
        this.batchError = '请先保留编辑并重新打开服务器草稿，再继续或接纳；不会自动保存或丢弃'
      } catch (e) { if (this.currentBatchDiscovery(ticket)) this.batchError = e.message }
      finally { if (this.currentBatchDiscovery(ticket)) this.operating = false }
    },
    batchPlanLifecycleLabel(status) {
      return ({ ACTIVE: '未完成', VERIFY_REQUIRED: '待核实', CANCELLING: '停止中', CANCELLED: '已停止', COMPLETED: '已完成', FAILED: '已失败', EXPIRED: '已过期' })[status] || '状态待核实'
    },
    resetBatchDiscovery() {
      this.batchDiscoveryEpoch++; this.batchPlans = []; this.batchPlansTotal = 0; this.batchPlansPage = 1
      this.batchPlansLoading = false; this.batchPlansError = ''; this.batchSelectedPlanId = null; this.batchResumeReady = null
      this.batchRecoveryOperation = null
      this.batchRecoveryBoundPlanId = null
    },
    resetRecoveryIdentity() {
      const old = this.batchRecoveryOperation
      const ownsOld = old && old.identity !== this.batchRecoveryIdentityKey && (!this.batchCoordinator || this.batchCoordinator === old.coordinator)
      this.resetBatchDiscovery()
      if (ownsOld) {
        // Initialize a new branch's local view; never release workspace locks or touch a newer coordinator.
        this.operating = false; this.batchRunning = false; this.batchCoordinator = null; this.batchRecoveryBusy = false
        this.batchAdoptBusy = false; this.batchCancelAdopted = false; this.batchRunState = null; this.batchError = ''
      }
    },
    batchDiscoveryTicket(planId = null) {
      return { ...this.stateTicket(), discovery: this.batchDiscoveryEpoch, identity: this.batchRecoveryIdentityKey, planId }
    },
    currentBatchDiscovery(ticket) {
      return this.currentTicket(ticket) && ticket.discovery === this.batchDiscoveryEpoch && ticket.identity === this.batchRecoveryIdentityKey &&
        (!ticket.planId || ticket.planId === this.batchSelectedPlanId)
    },
    async loadBatchPlans(page = 1) {
      if (this.operating || this.batchRunning) return
      this.batchDiscoveryEpoch++
      const ticket = this.batchDiscoveryTicket()
      this.batchPlansLoading = true; this.batchPlansError = ''; this.batchResumeReady = null
      try {
        const id = this.workspace.getIdentity()
        if (String(id.workbookId) !== String(this.workbookId) || !id.branchId) throw new Error('工作簿或分支身份不可用')
        const result = await listBatchPlans(id.workbookId, id.branchId, page, 20)
        if (!this.currentBatchDiscovery(ticket)) return
        if (!result || result.page !== page || !Array.isArray(result.items) || !Number.isInteger(result.total) || result.total < 0) throw new Error('计划列表响应无效')
        this.batchPlans = result.items; this.batchPlansTotal = result.total; this.batchPlansPage = page
      } catch (e) { if (this.currentBatchDiscovery(ticket)) this.batchPlansError = e.message }
      finally { if (this.currentBatchDiscovery(ticket)) this.batchPlansLoading = false }
    },
    async inspectRecoveredBatchPlan(planId) {
      if (this.operating || this.batchRunning || this.batchAdoptBusy) return
      this.batchSelectedPlanId = planId; this.batchResumeReady = null
      let ticket = this.batchDiscoveryTicket(planId)
      this.operating = true; this.batchPlansError = ''
      this.batchRecoveryOperation = { identity: ticket.identity, planId }
      try {
        const plan = await getBatchPlan(planId)
        if (!this.currentBatchDiscovery(ticket)) return
        const identity = this.workspace.getIdentity()
        if (plan.planId !== planId || String(plan.workbookId) !== String(identity.workbookId) || String(plan.branchId) !== String(identity.branchId)) throw new Error('计划工作区身份不符')
        if (this.activeRun && (this.run.kind !== 'BATCH_WRITE' || !plan.sheets.some(s => s.runId === this.run.runId))) throw new Error('另一个任务正在运行，不能接管此计划')
        if (this.syncRequired && this.batchRunState && this.batchRunState.planId && this.batchRunState.planId !== planId) throw new Error('请先核实当前保护中的计划')
        this.batchRecoveryBoundPlanId = planId
        ticket = this.batchDiscoveryTicket(planId)
        // Hand off only this plan's BATCH_WRITE poller. Its outstanding responses become stale.
        if (this.run && this.run.kind === 'BATCH_WRITE' && plan.sheets.some(s => s.runId === this.run.runId)) {
          clearTimeout(this.timer); clearInterval(this.heartbeatTimer); this.run = null; this.responseEpoch++
          ticket = this.batchDiscoveryTicket(planId)
        }
        this.workspace.lock(true); this.syncRequired = true; this.batchError = ''
        this.batchCancelAdopted = false
        this.batchRunState = { ...plan, planStatus: plan.status, phase: 'failed', message: '人工核实原计划中，未领取或执行任何批次' }
        this.$emit('batch-close-guard', this.batchCloseGuard)
        if (['COMPLETED', 'CANCELLED', 'CANCELLING'].includes(plan.status)) {
          if (plan.status !== 'COMPLETED') this.batchRunState.phase = 'cancelled'
          this.operating = false
          await this.verifyBatchRecovery()
          return
        }
        const { inspectStoredBatchPlan } = require('../batch-plan-recovery')
        const checked = await inspectStoredBatchPlan({ planId, identity, reconcile: true, isCurrent: () => this.currentBatchDiscovery(ticket) })
        if (!this.currentBatchDiscovery(ticket)) return
        this.batchResumeReady = checked
        this.batchRunState = { ...checked.plan, planStatus: checked.plan.status, phase: 'failed', message: '已核实剩余批次；等待明确确认继续，不自动续派' }
      } catch (e) { if (this.currentBatchDiscovery(ticket)) { this.batchError = e.message; this.batchPlansError = e.message } }
      finally { if (this.currentBatchDiscovery(ticket)) { this.operating = false; this.$emit('batch-close-guard', this.batchCloseGuard) } }
    },
    async resumeRecoveredBatchPlan() {
      const ready = this.batchResumeReady
      if (!ready || this.operating || this.batchRunning || this.batchAdoptBusy || !this.enabled || !this.controlledWritesEnabled) return
      const ticket = this.batchDiscoveryTicket(ready.plan.planId)
      this.operating = true
      this.batchRecoveryOperation = { identity: ticket.identity, planId: ready.plan.planId }
      try {
        const local = this.workspace.captureBatchRecoveryState()
        if (!local || local.clean !== true) throw new Error('本地有未保存变化，请先保留编辑并重新打开服务器草稿，再核实此计划；不会自动保存或丢弃')
        await this.$confirm('继续原计划剩余 ' + (ready.plan.totalBatches - ready.plan.persistedCount) + ' 批？已保存批次不会重做；将载入服务器检查点草稿，当前未保存的修改将被替换。', '确认继续剩余批次', { confirmButtonText: '继续剩余批次', cancelButtonText: '暂不继续', type: 'warning' })
        if (!this.currentBatchDiscovery(ticket)) return
        this.batchResumeReady = null; this.batchRunning = true; this.syncRequired = true; this.workspace.lock(true)
        this.batchCancelAdopted = false
        this.batchRunState = { ...ready.plan, planStatus: ready.plan.status, phase: 'resuming', message: '正在继续原计划剩余批次…' }
        this.$emit('batch-close-guard', this.batchCloseGuard)
        const { createBatchRecoveryCoordinator } = require('../batch-write-executor')
        const start = report => {
          const coordinator = createBatchRecoveryCoordinator({ planId: ready.plan.planId, identity: local.identity, verifiedKey: ready.key, workspace: this.workspace,
            isCurrent: () => this.currentBatchDiscovery(ticket), onEvent: event => {
              if (!this.currentBatchDiscovery(ticket)) return
              this.applyBatchEvent(ticket, event)
              if (report && (event.plan || event.progress || event.phase === 'failed' || event.phase === 'cancelled')) report(this.batchPersistFact(event))
            } })
          this.batchCoordinator = coordinator
          this.batchRecoveryOperation.coordinator = coordinator
          return coordinator.run()
        }
        const result = await this.workspace.runBatchPersistTask({ title: '正在继续原批次计划…' }, start)
        if (!this.currentBatchDiscovery(ticket)) return
        this.batchRunState = { ...result.plan, planStatus: result.plan.status, phase: 'completed', message: '原计划剩余批次已保存并核实' }
        this.syncRequired = false; this.workspace.lock(false); this.$emit('busy', false)
      } catch (e) { if (this.currentBatchDiscovery(ticket) && e !== 'cancel' && e !== 'close') this.batchError = e.message || String(e) }
      finally { if (this.currentBatchDiscovery(ticket)) { this.batchRunning = false; this.batchCoordinator = null; this.operating = false; this.$emit('batch-close-guard', this.batchCloseGuard) } }
    },
    async stopRecoveredBatchPlan() {
      const planId = this.batchSelectedPlanId
      if (!planId || planId !== this.batchRecoveryBoundPlanId || !this.batchRunState || this.batchRunState.planId !== planId || this.operating || this.batchRunning || this.batchAdoptBusy) return
      const ticket = this.batchDiscoveryTicket(planId)
      this.operating = true; this.batchResumeReady = null
      this.batchRecoveryOperation = { identity: ticket.identity, planId }
      try {
        await this.$confirm('停止此计划？已保存部分保留；取消收敛后将核实并载入服务器草稿，当前未保存的修改将被替换。请先保留需要的编辑。', '停止原计划', { type: 'warning' })
        if (!this.currentBatchDiscovery(ticket)) return
        const approval = { planId, identity: ticket.identity, fingerprint: this.workspace.captureBatchRecoveryState().fingerprint }
        const plan = await cancelBatchPlan(planId)
        if (!this.currentBatchDiscovery(ticket)) return
        const identity = this.workspace.getIdentity()
        if (!plan || plan.planId !== planId || String(plan.workbookId) !== String(identity.workbookId) || String(plan.branchId) !== String(identity.branchId)) throw new Error('取消响应计划身份不符，保持保护')
        this.batchCancelAdopted = false; this.workspace.lock(true); this.syncRequired = true
        this.batchRunState = { ...plan, planStatus: plan.status, phase: plan.status === 'COMPLETED' ? 'failed' : 'cancelled', message: '停止请求已提交，核实原计划保存事实' }
        this.operating = false
        await this.verifyBatchRecovery(approval)
      } catch (e) { if (this.currentBatchDiscovery(ticket) && e !== 'cancel' && e !== 'close') this.batchError = e.message || String(e) }
      finally { if (this.currentBatchDiscovery(ticket)) { this.operating = false; this.$emit('batch-close-guard', this.batchCloseGuard) } }
    },
    beginStateChange() {
      clearTimeout(this.timer); clearInterval(this.heartbeatTimer)
      this.heartbeatInFlight = null
      this.heartbeatDelayed = false
      this.pollDelayed = false
      this.responseEpoch++
      this.resetBatchDiscovery()
      this.readDisplayResults = []; this.readDisplayRunId = null; this.readDisplayLoading = false; this.readDisplayError = ''
      // C4 切片 4：会话切换/组件销毁同步中止结果制品预取（在途响应由 currentTicket 守卫丢弃）。
      this.resultPreviewEpoch++; this.resultPreviewOpen = false; this.resultPreviewLoading = false; this.resultPreviewError = ''
      this.resultPreviewRef = ''; this.resultPreviewMeta = null; this.resultPreviewColumns = []; this.resultPreviewRows = []; this.resultPreviewCursor = null; this.resultPreviewHasMore = false
      // C5-D2：会话/工作簿切换时批次提案与执行期展示一并复位；在途协调器由 epoch 守卫自停（不回填、不误释放新上下文）。
      this.batchProposal = null; this.batchProposalOpen = false; this.batchRunning = false; this.batchCoordinator = null; this.batchRunState = null; this.batchError = ''; this.batchRecoveryBusy = false
      // C5-D3 复审三轮 P1：取消接纳状态一并复位（采纳闸与已接纳锚随会话/工作簿/新计划生命周期重置）
      this.batchAdoptBusy = false; this.batchCancelAdopted = false
      // C5-D3 复审二轮 P2：批次计划复位（会话/工作簿切换、销毁）→ 批次关闭护栏解除，显式发射 false。
      this.$emit('batch-close-guard', this.batchCloseGuard)
      this.batchEntryEpoch++; this.batchEntryOpen = false; this.batchEntryPairs = []; this.batchEntrySheetOptions = []; this.batchEntryPreview = null; this.batchEntryBuilding = false; this.batchEntryError = ''
    },
    stateTicket(runId = null) {
      return { generation: this.generation, epoch: this.responseEpoch, workbookId: this.workbookId, runId, sequence: ++this.responseSequence,
        ...(this.batchRecoveryBoundPlanId ? { recoveryIdentity: this.batchRecoveryIdentityKey, recoveryPlanId: this.batchRecoveryBoundPlanId } : {}) }
    },
    currentTicket(ticket) {
      return ticket.generation === this.generation && ticket.epoch === this.responseEpoch && String(ticket.workbookId) === String(this.workbookId) &&
        (!ticket.recoveryPlanId || (ticket.recoveryPlanId === this.batchRecoveryBoundPlanId && ticket.recoveryIdentity === this.batchRecoveryIdentityKey)) &&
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
    label(s) { return ({ QUEUED: '排队', PLANNING: '制定计划', EXECUTING: '执行中', REPLANNING: '修订计划', VERIFYING: '验证', WAITING_USER: '等待补充', PAUSED: '暂停', CANCELLING: '核实停止', CANCELLED: '已停止', COMPLETED: '完成', FAILED: '失败', PENDING: '待执行', RUNNING: '执行中', SUCCEEDED: '已验证', SUPERSEDED: '被新计划替代', NOT_EXECUTED: '未执行', UNCONFIRMED: '结果未确认' })[s] || s },
    async attach() {
      this.beginStateChange()
      const generation = ++this.generation
      const ticket = this.stateTicket()
      this.run = null; this.events = []; this.eventsLoading = false; this.eventsError = ''; this.error = ''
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
      if (this.embeddedMode && this.viewMode !== 'task') throw new Error('请切换到任务模式后提交任务')
      if (this.creationUncertain) throw new Error('RESULT_UNKNOWN: 请先核实原创建请求')
      if (!this.enabled || !this.controlledWritesEnabled || this.busy || this.operating) throw new Error('智能体写入入口未开启，可核实或取消已有任务')
      this.beginStateChange()
      const ticket = this.stateTicket()
      const generation = this.generation
      this.operating = true; this.error = ''; this.workspace.lock(true)
      let attempted = false
      try {
        const readSelection = this.workspace.captureReadSelection ? this.workspace.captureReadSelection() : null
        // 首次异步（prepare）前冻结工作簿级授权；不依赖选区，也不在保存/模型响应后重新扩大。
        const workbookAuthorization = this.workspace.captureWorkbookAuthorization ? this.workspace.captureWorkbookAuthorization() : null
        const state = await this.workspace.prepare(workbookAuthorization)
        if (!this.currentTicket(ticket)) throw new Error('工作区已切换')
        this.pendingRequest = { requestId: createOperationId(), goal, conversationId, workbookId: this.workbookId,
          branchId: state.branchId, expectedRevision: state.revision, allowOverwrite: this.allowOverwrite,
          writeScopes: state.writeScopes, activeSheetId: state.activeSheetId, loadedRevision: state.loadedRevision,
          expectedDraftVersion: state.draftVersion, expectedBranchVersion: state.branchVersion }
        if (state.scopeMode) this.pendingRequest.scopeMode = state.scopeMode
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
    /** 普通 AI 聊天发送前冻结的工作簿级授权（区别于 B9 结果写回的选区授权）。 */
    captureWorkbookWriteAuthorization() {
      return { workspace: this.workspace.captureWorkbookAuthorization(), allowOverwrite: this.allowOverwrite }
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
        if (state.scopeMode) this.pendingRequest.scopeMode = state.scopeMode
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
    // ================= C5-D2 复审 P1-1：提案批量写入入口（任务书 §11 冻结设计） =================
    /** 打开提案构建：目标 Sheet 清单来自工作区快照（既有 workspace 端点，只读）。
     *  每对默认同名 Sheet（结果元数据带来源 Sheet 名时优先），否则回退首个 Sheet；A1 起始。 */
    async openBatchProposalEntry() {
      if (this.embeddedMode && this.viewMode !== 'task') return
      if (this.busy || this.operating || this.batchRunning) { this.batchEntryError = '已有任务或批次计划正在进行，不能新建批量写入提案'; return }
      const ticket = this.stateTicket()
      this.batchEntryOpen = true; this.batchEntryError = ''; this.batchEntryPreview = null; this.batchEntryPairs = []; this.batchEntrySheetOptions = []
      try {
        const state = await agentWorkspace(this.workbookId)
        if (!this.currentTicket(ticket)) return
        const snapshot = state && state.snapshot
        const sheets = snapshot && snapshot.sheets && typeof snapshot.sheets === 'object' ? snapshot.sheets : {}
        const order = Array.isArray(snapshot.sheetOrder) && snapshot.sheetOrder.length ? snapshot.sheetOrder : Object.keys(sheets)
        this.batchEntrySheetOptions = order.filter(id => sheets[id]).map(id => ({ sheetId: id, name: (sheets[id] && sheets[id].name) || id }))
        if (!this.batchEntrySheetOptions.length) { this.batchEntryError = '工作簿快照缺少 Sheet 清单，无法指定目标 Sheet'; return }
        this.addBatchProposalTarget()
      } catch (e) { if (this.currentTicket(ticket)) this.batchEntryError = '目标 Sheet 清单读取失败：' + (e && e.message ? e.message : e) }
    },
    /** 默认目标 Sheet：优先与结果来源同名（selection.sheetName/sourceSheetName），否则首个 Sheet。 */
    defaultBatchTargetSheetId() {
      const entry = this.previewSelectedArtifact
      const sourceName = (entry && entry.selection && (entry.selection.sheetName || entry.selection.sourceSheetName)) || ''
      const match = sourceName ? this.batchEntrySheetOptions.find(sheet => sheet.name === sourceName) : null
      return (match || this.batchEntrySheetOptions[0] || {}).sheetId || ''
    },
    /** 添加目标（1-N 对）：默认取未被占用的目标（同名优先，其次按清单顺序），避免重复 Sheet 提案被拒。 */
    addBatchProposalTarget() {
      if (!this.batchEntrySheetOptions.length) { this.batchEntryError = '目标 Sheet 清单尚未加载'; return }
      const used = new Set(this.batchEntryPairs.map(pair => pair.sheetId))
      const sameName = this.defaultBatchTargetSheetId()
      const free = this.batchEntrySheetOptions.find(sheet => !used.has(sheet.sheetId))
      const fallback = sameName && !used.has(sameName) ? sameName : ((free || this.batchEntrySheetOptions[0]).sheetId)
      this.batchEntryPairs.push({ sheetId: fallback, startRow: 0, startColumn: 0 })
    },
    removeBatchProposalTarget(index) {
      if (this.batchEntryPairs.length <= 1) return
      this.batchEntryPairs.splice(index, 1)
    },
    closeBatchProposalEntry() {
      if (this.batchEntryBuilding) return
      this.batchEntryOpen = false; this.batchEntryPreview = null; this.batchEntryPairs = []; this.batchEntryError = ''
    },
    /** 提案构建：getArtifactChunks 连续分页读取全部行（一次一页、游标回传、绝不客户端截断——超限由服务端
     *  拒绝并透传消息）；行对象按列名组转矩形标量数组；值含 < / > 的行如实标注"将被网关拒绝"（D1 契约，不改写）。 */
    async buildBatchProposal() {
      const entry = this.previewSelectedArtifact
      if (!entry || !entry.selection || !entry.selection.resultRef) { this.batchEntryError = '请先在「预览分析结果（只读）」列表选择要提案的分析结果'; return }
      if (!this.batchEntryPairs.length || this.batchEntryPairs.some(pair => !pair || !String(pair.sheetId || '').trim())) { this.batchEntryError = '每对目标必须指定目标 Sheet'; return }
      const ticket = this.stateTicket()
      const epoch = ++this.batchEntryEpoch
      const resultRef = String(entry.selection.resultRef)
      this.batchEntryBuilding = true; this.batchEntryError = ''; this.batchEntryPreview = null
      try {
        const rows = []
        let cursor = null
        for (;;) {
          const chunk = await getArtifactChunks(resultRef, cursor)
          if (!this.currentTicket(ticket) || epoch !== this.batchEntryEpoch) return
          const pageRows = chunk && Array.isArray(chunk.rows) ? chunk.rows : null
          if (!pageRows) throw new Error('ARTIFACT_CHUNK_PAGE_INVALID: chunk 页缺少 rows 数组，提案构建中止')
          if (!pageRows.length && chunk.nextCursor !== null && chunk.nextCursor !== undefined) throw new Error('ARTIFACT_CHUNK_PAGE_INVALID: chunk 页 0 行却声称仍有后续页，提案构建中止')
          rows.push(...pageRows)
          cursor = chunk.nextCursor === undefined ? null : chunk.nextCursor
          if (cursor === null) break
        }
        if (!rows.length) throw new Error('BATCH_PLAN_INVALID: 所选结果没有数据行，无法构建批量写入提案')
        const columns = this.resultArtifactColumns(rows)
        if (!columns.length) throw new Error('BATCH_PLAN_INVALID: 结果行结构无法推断列名，无法组装矩形值')
        const values = rows.map(row => columns.map(column => {
          const cell = row && typeof row === 'object' && !Array.isArray(row) ? row[column] : null
          return cell === undefined ? null : cell
        }))
        const rejectRows = []
        values.forEach((row, index) => {
          if (row.some(cell => typeof cell === 'string' && (cell.indexOf('<') >= 0 || cell.indexOf('>') >= 0))) rejectRows.push(index + 1)
        })
        const seen = new Set()
        const sheets = []
        let totalCells = 0, totalBatches = 0
        for (const pair of this.batchEntryPairs) {
          const sheetId = String(pair.sheetId || '').trim()
          if (seen.has(sheetId)) throw new Error('BATCH_PLAN_INVALID: 目标 Sheet 重复（' + sheetId + '），每对目标必须指向不同 Sheet')
          seen.add(sheetId)
          const startRow = Number(pair.startRow), startColumn = Number(pair.startColumn)
          if (!Number.isSafeInteger(startRow) || startRow < 0 || !Number.isSafeInteger(startColumn) || startColumn < 0) throw new Error('BATCH_WRITE_INVALID: 每对目标的起始行/列必须是非负整数')
          const height = values.length, width = columns.length
          const batchCount = Math.ceil(height / Math.max(1, Math.floor(1000 / width)))
          totalCells += height * width
          totalBatches += batchCount
          sheets.push({ sheetId, startRow, startColumn, values, rowCount: height, columnCount: width, batchCount,
            totalCells: height * width, range: a1Cell(startRow, startColumn) + ':' + a1Cell(startRow + height - 1, startColumn + width - 1), rejectRows })
        }
        this.batchEntryPreview = { resultRef, rowCount: values.length, sheets, totalCells, totalBatches }
      } catch (e) {
        if (this.currentTicket(ticket) && epoch === this.batchEntryEpoch) this.batchEntryError = e && e.message ? e.message : String(e)
      } finally {
        if (this.currentTicket(ticket) && epoch === this.batchEntryEpoch) this.batchEntryBuilding = false
      }
    },
    /** 确认入口：把已构建预览按既有 proposeBatchPlan 冻结为提案（复用既有批次确认面板与执行路径）。 */
    confirmBatchProposalEntry() {
      if (!this.batchEntryPreview) { this.batchEntryError = '请先构建提案预览再确认'; return }
      if (this.busy || this.operating || this.batchRunning) { this.batchEntryError = '已有任务或批次计划正在进行'; return }
      const sheets = this.batchEntryPreview.sheets.map(item => ({ sheetId: item.sheetId, startRow: item.startRow, startColumn: item.startColumn, values: item.values }))
      let proposal
      try { proposal = this.proposeBatchPlan(sheets, this.batchEntryOverwrite) } catch (e) { this.batchEntryError = e.message; return }
      this.batchEntryOpen = false; this.batchEntryPreview = null; this.batchEntryPairs = []; this.batchEntryError = ''
      return proposal
    },
    // ================= C5-D2 批次计划：一次确认 + 逐 Sheet 状态 + 真实批次进度 =================
    batchSheetStatusLabel(status) {
      return ({ NOT_STARTED: '未开始', EXECUTING: '执行中', COMPLETED: '已完成', FAILED: '失败',
        VERIFY_REQUIRED: '待核实', CANCELLING: '核实停止', CANCELLED: '已停止',
        STOPPED_UNSAVED: '已停止（存在未落盘批次，不自动续派）' })[status] || status
    },
    /** 冻结提案入口：sheets = [{sheetId, startRow, startColumn, values:二维标量数组}]，overwrite ∈ {empty-only, confirmed}。
     *  提案时深冻结 requestId/范围/值/统一覆盖政策；确认后登记请求只来自该冻结提案 + prepare() 基线。 */
    proposeBatchPlan(sheets, overwrite) {
      if (this.busy || this.operating || this.batchRunning) throw new Error('已有任务或批次计划正在进行，不能新建批量写入计划')
      if (!this.enabled || !this.controlledWritesEnabled) throw new Error('批量写入入口未开启')
      if (overwrite !== 'empty-only' && overwrite !== 'confirmed') throw new Error('覆盖政策必须是 empty-only 或 confirmed（B1 语义）')
      if (!Array.isArray(sheets) || sheets.length < 1 || sheets.length > 30) throw new Error('BATCH_PLAN_INVALID: 仅支持 1-30 张 Sheet')
      const identity = typeof this.workspace.captureAuthorization === 'function' ? this.workspace.captureAuthorization() : null
      const identityBranchId = identity && identity.identity ? identity.identity.branchId : null
      const seen = new Set()
      const frozen = []
      let totalBatches = 0, totalCells = 0
      for (const sheet of sheets) {
        if (!sheet || typeof sheet.sheetId !== 'string' || !sheet.sheetId.trim() || seen.has(sheet.sheetId)) throw new Error('BATCH_PLAN_INVALID: Sheet 重复或无效')
        seen.add(sheet.sheetId)
        if (!Number.isSafeInteger(sheet.startRow) || sheet.startRow < 0 || !Number.isSafeInteger(sheet.startColumn) || sheet.startColumn < 0) throw new Error('BATCH_WRITE_INVALID: startRow/startColumn 必须是非负整数')
        const values = sheet.values
        if (!Array.isArray(values) || !values.length || !Array.isArray(values[0]) || !values[0].length) throw new Error('BATCH_PLAN_INVALID: 矩形无效（缺少行/列数据）')
        const width = values[0].length
        if (width > 1000) throw new Error('WRITE_BUDGET_EXCEEDED: 矩形宽度超出 1000 列每批预算')
        for (const row of values) {
          if (!Array.isArray(row) || row.length !== width) throw new Error('BATCH_PLAN_INVALID: 行宽不一致')
          for (const cell of row) {
            if (!(cell === null || ['string', 'boolean'].includes(typeof cell) || (typeof cell === 'number' && Number.isFinite(cell)))) throw new Error('BATCH_PLAN_INVALID: 仅接受普通标量值（字符串/数字/布尔/null）')
            if (typeof cell === 'string' && cell.trim().startsWith('=')) throw new Error('BATCH_PLAN_INVALID: 公式写入未开放')
          }
        }
        const rowCount = values.length
        const batchCount = Math.ceil(rowCount / Math.max(1, Math.floor(1000 / width))) // 与服务器切批同口径的预估
        totalBatches += batchCount
        totalCells += rowCount * width
        frozen.push({ sheetId: sheet.sheetId, startRow: sheet.startRow, startColumn: sheet.startColumn,
          values: JSON.parse(JSON.stringify(values)), rowCount, columnCount: width, batchCount,
          range: a1Cell(sheet.startRow, sheet.startColumn) + ':' + a1Cell(sheet.startRow + rowCount - 1, sheet.startColumn + width - 1) })
      }
      this.batchProposal = { requestId: createOperationId(), workbookId: this.workbookId, identityBranchId, overwrite, sheets: frozen, totalBatches, totalCells }
      this.batchProposalOpen = true
      return this.batchProposal
    },
    closeBatchProposal() {
      if (this.batchRunning) throw new Error('批次计划执行中，请先停止派发')
      this.batchProposal = null; this.batchProposalOpen = false
    },
    /** 确认即执行：捕获授权 → prepare 基线 → 冻结登记请求 → 协调器 run。进度/逐 Sheet 状态只由服务端事实事件更新。 */
    async confirmBatchPlan() {
      if (this.embeddedMode && this.viewMode !== 'task') return
      const proposal = this.batchProposal
      if (!proposal) { this.batchError = '请先创建批量写入计划提案'; return }
      if (this.creationUncertain) { this.batchError = 'RESULT_UNKNOWN: 请先核实原创建请求'; return }
      if (this.busy || this.operating || this.batchRunning) { this.batchError = '已有任务或批次计划正在进行'; return }
      this.beginStateChange()
      const ticket = this.stateTicket()
      const identityTicket = { generation: this.generation, epoch: this.responseEpoch, workbookId: this.workbookId }
      this.operating = true; this.batchError = ''; this.workspace.lock(true); this.syncRequired = true; this.batchRunning = true
      // C5-D3 复审 P1：准备期（workspace.prepare() 等待窗口）batchRunning 已 true 而 batchRunState 仍为空。
      // 同步发射守护信号，不等 watcher 微任务，避免关闭点击抢在事件同步之前被放行。
      this.$emit('batch-close-guard', this.batchCloseGuard)
      try {
        const authorization = typeof this.workspace.captureAuthorization === 'function' ? this.workspace.captureAuthorization() : null
        if (!authorization || !authorization.identity || String(authorization.identity.workbookId) !== String(this.workbookId)) throw new Error('WRITE_VERSION_CONFLICT: 工作区身份与当前页面不符，请重新确认批次计划')
        // 批量写入的授权边界就是已确认的各 Sheet 矩形（服务端由登记 Sheet 派生 scopes；登记白名单不携带 writeScopes）
        authorization.writeScopes = proposal.sheets.map(sheet => ({ sheetId: sheet.sheetId, range: sheet.range }))
        const state = await this.workspace.prepare(authorization)
        if (!this.currentTicket(ticket)) throw new Error('工作区已切换，保持保护')
        if (String(state.branchId) !== String(proposal.identityBranchId)) throw new Error('WRITE_VERSION_CONFLICT: 分支已变化，请重新确认批次计划')
        const request = { transportVersion: 2, requestId: proposal.requestId, workbookId: this.workbookId, branchId: state.branchId,
          expectedDraftVersion: state.draftVersion, expectedBranchVersion: state.branchVersion, loadedRevision: state.loadedRevision,
          overwrite: proposal.overwrite,
          sheets: proposal.sheets.map(sheet => ({ sheetId: sheet.sheetId, startRow: sheet.startRow, startColumn: sheet.startColumn, values: sheet.values })) }
        this.batchRunState = { phase: 'registering', planId: null, planStatus: null, message: '正在登记批次计划…',
          workbookId: this.workbookId, branchId: state.branchId, overwrite: proposal.overwrite,
          sheets: proposal.sheets.map((sheet, index) => ({ sheetIndex: index, sheetId: sheet.sheetId, range: sheet.range,
            rowCount: sheet.rowCount, columnCount: sheet.columnCount, status: 'NOT_STARTED', persistedCount: 0, totalBatches: sheet.batchCount, runId: null, effectId: null })),
          persistedCount: 0, totalBatches: proposal.totalBatches }
        // C5-D3 复审二轮 P2：批次计划进入登记相位 → 批次关闭护栏生效，显式发射 true。
        this.$emit('batch-close-guard', this.batchCloseGuard)
        // 惰性装载批次协调器（独立模块；仅确认执行时加载，不影响既有只读/写回路径的装载面）。
        // C5-D3：协调器事实事件 → 面板批次事实区（applyBatchEvent，既有）+ 产品级进度事实上报
        // （经 workspace.runBatchPersistTask 的 reportFact 通道）。仅上报携带服务端投影（plan/progress）
        // 或失败/取消收尾（且计划已登记）的事件；登记中不上报客户端估算值。
        const { createBatchPlanCoordinator } = require('../batch-write-executor')
        const startCoordinator = report => {
          const coordinator = createBatchPlanCoordinator({ request, workspace: this.workspace,
            isCurrent: () => this.currentTicket(identityTicket),
            onEvent: event => {
              this.applyBatchEvent(ticket, event)
              const state = this.batchRunState
              if (report && (event.plan || event.progress || ((event.phase === 'failed' || event.phase === 'cancelled') && state && state.planId))) report(this.batchPersistFact(event))
            }, api: {} })
          this.batchCoordinator = coordinator
          return coordinator.run()
        }
        // C5-D3：批次执行纳入产品级 persistBusy/进度遮罩（runPersistTask 双收敛既有实现，不新建并行机制）；
        // 工作区未提供该能力（旧沙盒/兜底）时按 D2 原语义直接运行，保护与事实区语义不变。
        const result = typeof this.workspace.runBatchPersistTask === 'function'
          ? await this.workspace.runBatchPersistTask({ title: '正在执行批量写入计划…' }, startCoordinator)
          : await startCoordinator(null)
        if (!this.currentTicket(ticket)) return
        this.batchRunning = false; this.batchCoordinator = null
        this.syncRequired = false
        this.workspace.lock(false); this.$emit('busy', false)
        this.batchProposal = null; this.batchProposalOpen = false
        this.batchRunState = Object.assign({}, this.batchRunState, { phase: 'completed',
          message: '全部 Sheet 已保存并核实：' + (result.plan ? result.plan.persistedCount + '/' + result.plan.totalBatches + ' 批' : this.batchRunState.message) })
        // C5-D3 复审二轮 P2：批次计划干净收敛（completed 终态）→ 批次关闭护栏解除，显式发射 false。
        this.$emit('batch-close-guard', this.batchCloseGuard)
      } catch (e) {
        // 失效工作区防护（D2 复审 P1-2）：清理协调器引用前先校验票据——迟到的旧任务完成/失败
        // 不得清掉当前任务的协调器引用、运行态与 operating（batchRunState 等按 epoch/identity 条件清理）。
        if (this.currentTicket(ticket)) {
          this.batchRunning = false; this.batchCoordinator = null
          // 服务端/结构化消息逐字透传，不做客户端改写；保护保持（syncRequired 不释放）
          this.batchError = e.message
        }
      } finally { if (this.currentTicket(ticket)) this.operating = false }
    },
    /** C5-D3：协调器事件 → 产品级进度事实（来源=batchRunState 中已合并的服务端投影；不含客户端估算）。 */
    batchPersistFact(event) {
      const state = this.batchRunState || {}
      return {
        phase: event.phase || state.phase || '',
        planId: state.planId || null,
        totalBatches: state.totalBatches,
        persistedCount: state.persistedCount,
        actualProgress: event.progress && event.progress.actualProgress !== undefined && event.progress.actualProgress !== null ? event.progress.actualProgress : null,
        sheets: Array.isArray(state.sheets) ? state.sheets.map(sheet => Object.assign({}, sheet)) : [],
        message: event.message !== undefined ? event.message : ''
      }
    },
    /** 协调器事实事件 → 展示状态（服务端计划投影为事实源；切换工作簿后旧事件一律丢弃）。 */
    applyBatchEvent(ticket, event) {
      if (!this.currentTicket(ticket) || !this.batchRunState) return
      const view = this.batchRunState
      if (event.plan && Array.isArray(event.plan.sheets)) {
        view.planId = event.plan.planId || view.planId
        view.totalBatches = event.plan.totalBatches
        view.persistedCount = event.plan.persistedCount
        view.sheets = event.plan.sheets.map(sheet => Object.assign({}, sheet))
        view.planStatus = event.plan.status
      }
      if (event.progress && event.sheetIndex != null) {
        const sheet = view.sheets[event.sheetIndex]
        if (sheet) {
          if (!sheet.runId && event.progress.runId) { sheet.runId = event.progress.runId; sheet.effectId = event.progress.effectId }
          sheet.persistedCount = event.progress.persistedCount
          if (event.phase === 'sheet-completed') sheet.status = 'COMPLETED'
          else if (sheet.status === 'NOT_STARTED') sheet.status = 'EXECUTING'
        }
        view.persistedCount = view.sheets.reduce((sum, sheet) => sum + (sheet.persistedCount || 0), 0)
      }
      if (event.message !== undefined) view.message = event.message
      // C5-D4 P1（取消竞态第二形态，wb10 实测 114-b12-second-variant）：终态相位一旦写入
      //（completed/cancelled/failed，与 BATCH_TERMINAL_PHASES 一致），后续非终态相位事件
      //（registering/confirming/executing/sheet-start/cancelling/heartbeat-degraded 等）不得降级覆盖
      // phase——wb10 实测时序：run 终态（cancelled）先收尾（batchError 置位、batchRunning=false），
      // 取消 POST 响应后到，迟到的 'cancelling' 事件曾把终态拉回非终态 → 取消采纳 watcher（要求
      // phase==='cancelled'）与核实入口 batchRecoveryAvailable（要求 phase ∈ {failed,cancelled}）同时
      // 失效、batchCloseGuard 锁死，工作区无 UI 收口路径。复审裁决依据：以核实后的服务端终态选择恢复
      // 路径——相位保持既有终态；非终态事件中的事实字段（sheets/persistedCount/planStatus/message）仍按
      // 现口径并入上方分支（取消响应 CANCELLED 投影到达即 cancelConverged 生效，采纳 watcher /
      // 核实路由自然可达）。幂等锚兼容：新计划确认经 beginStateChange 置空 batchRunState、
      // confirmBatchPlan 重建（phase 重新从 registering 起步）后本判定按新对象计算，复位路径不受影响；
      // 终态→终态（重复 CANCELLED 投影、核实归一）与非终态→任意保持现行为。
      const viewTerminal = BATCH_TERMINAL_PHASES.includes(view.phase)
      if (event.phase && (!viewTerminal || BATCH_TERMINAL_PHASES.includes(event.phase))) view.phase = event.phase
    },
    async cancelBatchRun() {
      const coordinator = this.batchCoordinator
      if (!coordinator) return
      try { await coordinator.requestCancel() } catch (e) { if (this.batchRunState) this.batchError = '取消请求提交失败：' + e.message + '；保护保持' }
    },
    /**
     * C5-D3 人工核实入口（不自动循环）：核实编排与保护语义在产品页 workspace.reconcileBatchPlanFacts
     * （reconcile 分类 / 计划级收敛核查 / reload+版本核对 / 保护释放）。面板仅提供入口、保持运行期保护
     * （lock+syncRequired）并按核实结论更新事实区；失败与未接纳一律保持保护并如实透传消息。
     * C5-D3 复审 P2：核实结论同步计划相位与汇总计数——接纳且全 Sheet 收敛 → completed；未接纳/未收敛
     * → 相位保持既有终态，计数按服务端事实更新（面板不得停留在旧 failed 相位与旧计数）。
     */
    async verifyBatchRecovery(approval = null) {
      if (this.operating || this.batchRunning) return
      if (this.batchRecoveryBoundPlanId && !this.hasRecoveryReplaceConsent(approval) && this.workspace.captureBatchRecoveryState().clean !== true) {
        return this.refreshRecoveredFacts()
      }
      const state = this.batchRunState
      if (!state || !state.planId || typeof (this.workspace && this.workspace.reconcileBatchPlanFacts) !== 'function') {
        this.batchError = '批次核实入口不可用（缺少产品页核实编排能力或计划身份），保护保持'
        return
      }
      // C5-D3 复审三轮 P1（取消接纳人工重试）：服务端已确认取消收敛但本地尚未接纳 → 计划级核实编排
      // （reconcileBatchPlanFacts 要求计划 COMPLETED 终态）对取消计划不适用，人工重试改走取消采纳编排
      //（草稿同步 + 检查点版本核对 + 保护释放）；进行中/已接纳由编排幂等闸短路。
      if (state.phase === 'cancelled' && this.cancelConverged && this.syncRequired &&
        typeof (this.workspace && this.workspace.adoptCancelledBatchPlan) === 'function') {
        this.batchRecoveryBusy = true
        try { await this.adoptCancelledBatchPlan(approval) } finally { this.batchRecoveryBusy = false }
        return
      }
      const ticket = this.stateTicket()
      this.operating = true
      this.batchRecoveryBusy = true
      this.workspace.lock(true)
      this.syncRequired = true
      try {
        const outcome = await this.workspace.reconcileBatchPlanFacts({ planId: state.planId, sheets: (state.sheets || []).map(sheet => Object.assign({}, sheet)),
          ...(this.batchRecoveryBoundPlanId ? { canAdopt: () => this.currentTicket(ticket) && (this.workspace.captureBatchRecoveryState().clean === true || this.hasRecoveryReplaceConsent(approval)) } : {}) })
        if (!this.currentTicket(ticket)) return
        if (outcome && Array.isArray(outcome.sheets)) {
          const sheets = outcome.sheets
          // C5-D3 复审 P2：核实结论必须同步计划相位与汇总计数——逐 Sheet 事实更新后面板不得再停留在
          // 旧 failed 相位与旧计数。接纳且全 Sheet 收敛 → phase='completed'；未接纳/未收敛 → 相位保持
          // 既有终态（failed/cancelled，如实"已停止（保持保护）"），计数按服务端事实如实更新。
          const persistedCount = sheets.reduce((sum, sheet) => sum + ((sheet && sheet.persistedCount) || 0), 0)
          const totalBatches = sheets.reduce((sum, sheet) => sum + ((sheet && sheet.totalBatches) || 0), 0)
          const allComplete = sheets.length > 0 && sheets.every(sheet => sheet && sheet.totalBatches > 0 && sheet.status === 'COMPLETED' && sheet.persistedCount === sheet.totalBatches)
          this.batchRunState = Object.assign({}, this.batchRunState, { sheets, message: outcome.message || '', persistedCount, totalBatches,
            phase: outcome.accepted === true && allComplete ? 'completed' : this.batchRunState.phase })
          // C5-D3 复审二轮 P2：核实结论同步相位后护栏信号显式发射——completed → false；failed/cancelled
          // 保持 true（保护未释放，核实未通过前不得关闭面板）。
          this.$emit('batch-close-guard', this.batchCloseGuard)
        }
        if (outcome && outcome.accepted === true) {
          this.batchError = ''
          this.syncRequired = false
          this.workspace.lock(false)
          this.$emit('busy', false)
        } else {
          this.batchError = (outcome && outcome.message) || '核实未收敛，保护保持'
          // C5-D3 复审三轮 P1（取消收敛经核实到达）：取消相位且本次核实未接纳时，向服务端复核计划权威
          // 终态——人工核实（reconcile 结算在途批次）可能已使服务端计划收敛为 CANCELLED（取消计划无
          // COMPLETED 计划级核查路径，此处是取消收敛事实的唯一核实到达通道）；写入 planStatus 使
          // cancelConverged/cancelAdoptionPending 生效。查询失败不覆盖本次核实结论（保护保持、入口保留，可重试）。
          // C5-D3 复审四轮 P1（以核实后的服务端终态选择恢复路径）：终态复核不再限于 cancelled 相位——
          // failed 相位（取消竞态后协调器收到 UNKNOWN 响应以 failed 收尾）同样复核；确认 CANCELLED 时
          // 同步将本地相位归一为 cancelled（failed 来自 UNKNOWN 收尾、非服务端事实，以核实后的服务端
          // 权威终态为准），取消采纳编排路由 / cancelAdoptionPending 自动 watcher（幂等锚
          // batchCancelAdopted 保留防重入）与 batchCloseGuard 即随 cancelled 既有语义同轨生效——护栏在
          // 接纳成功前保持、接纳成功后放行。服务端非 CANCELLED（PAUSED/EXECUTING/CANCELLING 等）时
          // 相位保持既有终态：核实结论如实展示、保护保持、核实入口保留。
          if (state.phase === 'cancelled' || state.phase === 'failed') {
            try {
              const final = await getBatchPlan(state.planId)
              if (this.currentTicket(ticket) && final && final.planId === state.planId &&
                String(final.workbookId) === String(this.workbookId) && final.status && this.batchRunState) {
                if (this.batchRunState.planStatus !== final.status ||
                  (final.status === 'CANCELLED' && this.batchRunState.phase !== 'cancelled')) {
                  this.batchRunState = Object.assign({}, this.batchRunState, { planStatus: final.status,
                    phase: final.status === 'CANCELLED' ? 'cancelled' : this.batchRunState.phase })
                }
                // 复核确认服务端 CANCELLED 且本地尚未接纳 → 路由到取消采纳编排：与 cancelled 既有分支
                // 完全相同的内部路径 this.adoptCancelledBatchPlan()（batchRecoveryBusy 已随本次核实流程
                // 持有至 finally；编排内 batchAdoptBusy/batchCancelAdopted 幂等闸防重入，自动 watcher
                // 并发触发被同一闸短路，编排本体 index.vue 不变）。
                if (final.status === 'CANCELLED' && !this.batchCancelAdopted &&
                  typeof (this.workspace && this.workspace.adoptCancelledBatchPlan) === 'function') {
                  await this.adoptCancelledBatchPlan(approval)
                  return
                }
              }
            } catch (planError) { /* 计划终态复核失败：不覆盖核实结论，保护保持 */ }
          }
        }
      } catch (e) {
        if (this.currentTicket(ticket)) this.batchError = '核实失败：' + (e && e.message ? e.message : e) + '；保护保持'
      } finally {
        this.batchRecoveryBusy = false
        if (this.currentTicket(ticket)) this.operating = false
      }
    },
    /**
     * C5-D3 复审三轮 P1（取消终态本地接纳，自动触发与人工重试共用入口）：服务端计划投影确认取消收敛
     * （cancelConverged）且本地尚未接纳（syncRequired 保持、未标记已接纳）时，执行一次取消采纳编排——
     * 编排本体在产品页 workspace.adoptCancelledBatchPlan（服务器草稿同步 → 最后完成 Sheet 检查点版本核对
     * → 保护释放，复用 reconcileBatchPlanFacts 全 PERSISTED 分支既有接纳机制）。
     * 幂等：进行中（batchAdoptBusy）或已接纳（batchCancelAdopted）直接短路；重复投影/重复触发不重复编排。
     * 触发：watch(cancelAdoptionPending) 过渡到 true 自动一次；失败保持待办、关闭护栏继续阻塞、核实入口
     * 保留（可人工重试），watch 不重放。成功前 batchCloseGuard=true（护栏由计算属性随 syncRequired 变化）。
     */
    async adoptCancelledBatchPlan(approval = null) {
      const state = this.batchRunState
      if (!state || !state.planId || this.batchRunning || this.batchAdoptBusy || this.batchCancelAdopted) return
      if (!(state.phase === 'cancelled' && this.cancelConverged && this.syncRequired)) return
      if (this.batchRecoveryBoundPlanId && !this.hasRecoveryReplaceConsent(approval) && this.workspace.captureBatchRecoveryState().clean !== true) {
        this.batchError = '本地有未保存变化，请先保留编辑并重新打开服务器草稿；取消事实保留，暂不载入服务器草稿'
        return
      }
      if (!this.workspace || typeof this.workspace.adoptCancelledBatchPlan !== 'function') {
        this.batchError = '取消接纳编排不可用（缺少产品页采纳能力），保护保持，可通过核实入口重试'
        return
      }
      const ticket = this.stateTicket()
      this.batchAdoptBusy = true
      this.operating = true
      this.workspace.lock(true)
      this.syncRequired = true
      try {
        const outcome = await this.workspace.adoptCancelledBatchPlan({ planId: state.planId, sheets: (state.sheets || []).map(sheet => Object.assign({}, sheet)),
          ...(this.batchRecoveryBoundPlanId ? { canAdopt: () => this.currentTicket(ticket) && (this.workspace.captureBatchRecoveryState().clean === true || this.hasRecoveryReplaceConsent(approval)) } : {}) })
        if (!this.currentTicket(ticket)) return
        if (outcome && Array.isArray(outcome.sheets)) {
          const sheets = outcome.sheets
          const persistedCount = sheets.reduce((sum, sheet) => sum + ((sheet && sheet.persistedCount) || 0), 0)
          const totalBatches = sheets.reduce((sum, sheet) => sum + ((sheet && sheet.totalBatches) || 0), 0)
          this.batchRunState = Object.assign({}, this.batchRunState, { sheets, persistedCount, totalBatches,
            message: outcome.message || this.batchRunState.message })
        }
        if (outcome && outcome.accepted === true) {
          this.batchError = ''
          this.batchCancelAdopted = true
          this.syncRequired = false
          this.workspace.lock(false)
          this.$emit('busy', false)
        } else {
          this.batchError = (outcome && outcome.message) || '取消接纳未完成，保护保持'
        }
      } catch (e) {
        if (this.currentTicket(ticket)) this.batchError = '取消接纳失败：' + (e && e.message ? e.message : e) + '；保护保持，可通过核实入口重试'
      } finally {
        if (this.currentTicket(ticket)) { this.batchAdoptBusy = false; this.operating = false; this.$emit('batch-close-guard', this.batchCloseGuard) }
      }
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
    async renewLease() {
      if (!this.activeRun || ['PAUSED', 'CANCELLING'].includes(this.run.status)) return
      if (this.heartbeatInFlight && this.currentTicket(this.heartbeatInFlight)) return
      const ticket = this.stateTicket(this.run.runId)
      this.heartbeatInFlight = ticket
      try {
        await agentRequest('/runs/' + ticket.runId + '/lease-heartbeat', { fencingToken: this.run.fencingToken, lightweight: true })
        if (this.currentTicket(ticket)) this.heartbeatDelayed = false
      } catch (e) {
        if (!this.currentTicket(ticket) || !this.activeRun) return
        this.heartbeatDelayed = isNetworkDelay(e)
        if (!this.heartbeatDelayed) this.error = e.message
      } finally {
        if (this.heartbeatInFlight === ticket) this.heartbeatInFlight = null
      }
    },
    schedule() {
      clearTimeout(this.timer); clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = setInterval(this.renewLease, 20000)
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
      let readingProgress = true
      const delayed = setTimeout(() => {
        if (this.currentTicket(ticket) && readingProgress) this.pollDelayed = true
      }, 60000)
      try {
        const latest = await getAgent(id)
        if (!this.acceptRun(latest, ticket)) return
        this.syncRequired = true
        if (this.activeRun) {
          const after = this.events.length ? this.events[this.events.length - 1].sequence : 0
          const events = await agentRequest('/runs/' + id + '/events?after=' + after, null, 'get')
          if (!this.currentTicket(ticket)) return
          this.events = this.events.concat(events).slice(-200)
        } else {
          // Trace retrieval is independent of draft synchronization and must not block unlocking.
          this.loadRunEvents()
        }
        readingProgress = false
        this.pollDelayed = false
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
      } catch (e) {
        if (!this.currentTicket(ticket)) return
        this.pollDelayed = readingProgress && this.activeRun && isNetworkDelay(e)
        if (this.pollDelayed) return
        if (e.run) this.acceptRun(e.run, ticket)
        this.error = e.message
        this.publishOrdinary(e)
      } finally {
        clearTimeout(delayed)
        this.polling = false
        if (this.currentTicket(ticket) && this.activeRun && !this.operating) this.timer = setTimeout(this.poll, 2000)
      }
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
    async confirmOverwrite() {
      if (this.operating || !this.overwriteRequest) return
      const { token } = this.overwriteRequest
      this.beginStateChange()
      const ticket = this.stateTicket(this.run.runId)
      this.operating = true
      this.syncRequired = true
      this.workspace.lock(true)
      try {
        const run = await agentRequest('/runs/' + ticket.runId + '/confirm-overwrite', { token })
        if (!this.currentTicket(ticket)) return
        if (!this.acceptRun(run, ticket)) throw new Error('覆盖确认状态已变化，请核实任务进度')
        this.error = ''
        if (this.activeRun) this.schedule()
        else await this.synchronize(ticket.generation)
      } catch (e) {
        await this.reconcileStateError(ticket, e)
      } finally {
        if (this.currentTicket(ticket)) this.operating = false
      }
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

<style lang="scss" scoped>
.agent-task {
  padding: 12px;
  margin: 0 0 12px;
  border: 1px solid #dbe4f3;
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.6;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

.agent-task--embedded {
  border-color: #e0e7ff;
  background: #ffffff;
}

.agent-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid #f1f5f9;
}

.agent-controls__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.agent-controls__hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #6b7280;

  i {
    color: #4f46e5;
  }
}

.agent-controls__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.agent-controls__overwrite {
  margin-right: 0;
}

.harness-tool-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.harness-tool-chip {
  appearance: none;
  outline: none;
  border: 1px solid #e5e7eb;
  background: #f8fafc;
  color: #4b5563;
  border-radius: 999px;
  padding: 4px 11px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: all 0.15s ease;

  &:hover {
    border-color: #c7d2fe;
    color: #4338ca;
    background: #eef2ff;
  }

  &:focus-visible {
    box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.22);
    border-color: #6366f1;
  }

  &--active {
    border-color: #4f46e5;
    background: #4f46e5;
    color: #ffffff;
  }

  &__arrow {
    font-size: 10px;
    opacity: 0.85;
  }
}

.harness-drawer,
.harness-tool-group,
.harness-card {
  margin-bottom: 10px;
  padding: 10px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  background: #f8fafc;
}

.harness-tool-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.harness-drawer__title,
.harness-card__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-weight: 600;
  color: #111827;
}

.harness-drawer__fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0;
}

.harness-drawer__note,
.harness-meta-line {
  margin: 4px 0;
  color: #6b7280;
  font-size: 11.5px;
  line-height: 1.5;
}

.harness-meta-line {
  color: #374151;
}

.harness-section-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.harness-section-label {
  font-weight: 600;
  color: #374151;
  font-size: 12px;
}

.harness-select-full {
  width: 100%;
  margin: 6px 0;
}

.harness-btn-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 6px;

  ::v-deep .el-button + .el-button {
    margin-left: 0;
  }
}

.result-selection,
.readonly-result-preview,
.batch-plan-entry,
.batch-plan-discovery {
  padding: 8px 10px;
  border-radius: 7px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
}

.result-sheet-dimension {
  display: flex;
  align-items: center;
  gap: 8px;
}

.result-sheet-dimension > span {
  width: 72px;
  color: #4b5563;
}

.result-artifact-preview {
  margin-top: 8px;
  min-width: 0;
}

.result-preview-grid {
  max-width: 100%;
  max-height: 220px;
  overflow: auto;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  background: #ffffff;
}

.result-preview-grid table {
  border-collapse: collapse;
  width: 100%;
}

.result-preview-grid th,
.result-preview-grid td {
  border-bottom: 1px solid #f1f5f9;
  border-right: 1px solid #f1f5f9;
  padding: 4px 7px;
  font-size: 11px;
  white-space: pre-wrap;
  min-width: 36px;
  text-align: left;
}

.result-preview-grid th {
  background: #f8fafc;
  color: #4b5563;
  font-weight: 600;
}

.harness-run-card {
  padding: 12px;
  border: 1px solid #e0e7ff;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 2px 6px rgba(79, 70, 229, 0.06);
  margin-bottom: 10px;
}

.harness-run-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.harness-run-head__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}

.harness-run-head__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;

  ::v-deep .el-button + .el-button {
    margin-left: 0;
  }
}

.harness-run-goal {
  display: block;
  width: 100%;
  font-size: 13px;
  line-height: 1.5;
  color: #111827;
  word-break: break-word;
}

.harness-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
  flex-shrink: 0;

  &--running {
    background: #eef2ff;
    color: #4338ca;
  }

  &--waiting {
    background: #fef3c7;
    color: #b45309;
  }

  &--success {
    background: #dcfce7;
    color: #15803d;
  }

  &--danger {
    background: #fee2e2;
    color: #b91c1c;
  }

  &--muted {
    background: #f3f4f6;
    color: #4b5563;
  }
}

.harness-pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  animation: harness-pulse 1.4s infinite ease-in-out;
}

@keyframes harness-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.harness-telemetry {
  margin: 8px 0 10px;
  padding: 7px 10px;
  border-radius: 7px;
  background: #f8fafc;
  border: 1px solid #f1f5f9;
}

.harness-telemetry__line {
  margin: 0;
  font-size: 11.5px;
  color: #4b5563;
}

.harness-progress-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.harness-progress-track {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: #e5e7eb;
  overflow: hidden;
}

.harness-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: #4f46e5;
  transition: width 0.2s ease;

  &--done {
    background: #10b981;
  }

  &--error {
    background: #ef4444;
  }
}

.harness-progress-text {
  font-size: 11px;
  font-weight: 600;
  color: #4b5563;
  white-space: nowrap;
}

.harness-stepper {
  list-style: none;
  padding: 0;
  margin: 8px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.harness-step {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid #e5e7eb;
  background: #f9fafb;

  &--running {
    border-color: #c7d2fe;
    background: #eef2ff;
  }

  &--success {
    border-color: #bbf7d0;
    background: #f0fdf4;
  }

  &--danger {
    border-color: #fecaca;
    background: #fef2f2;
  }

  &--waiting {
    border-color: #fde68a;
    background: #fffbeb;
  }
}

.harness-step__marker {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #e5e7eb;
  color: #374151;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.harness-step--running .harness-step__marker {
  background: #4f46e5;
  color: #ffffff;
}

.harness-step--success .harness-step__marker {
  background: #16a34a;
  color: #ffffff;
}

.harness-step--danger .harness-step__marker {
  background: #dc2626;
  color: #ffffff;
}

.harness-step--waiting .harness-step__marker {
  background: #d97706;
  color: #ffffff;
}

.harness-step__body {
  flex: 1;
  min-width: 0;
}

.harness-step__text {
  color: #1f2937;
  font-weight: 500;
  line-height: 1.45;
  word-break: break-word;
}

.harness-step__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
}

.harness-tool-pill {
  padding: 0 6px;
  border-radius: 4px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  color: #4b5563;
  font-size: 10.5px;
}

.harness-step-state {
  font-size: 11px;
  color: #6b7280;
}

.harness-subcard-title {
  font-weight: 600;
  color: #111827;
  margin-bottom: 4px;
}

.harness-note-box {
  margin: 6px 0;
  padding: 6px 9px;
  border-radius: 6px;
  background: #f8fafc;
  color: #374151;
  border-left: 3px solid #cbd5e1;
}

.harness-safety-bar {
  margin: 8px 0;
  padding: 7px 10px;
  border-radius: 7px;
  background: #f8fafc;
  border: 1px solid #e5e7eb;
  color: #4b5563;
  font-size: 11.5px;

  p {
    margin: 2px 0;
    display: flex;
    align-items: flex-start;
    gap: 5px;
  }

  i {
    margin-top: 3px;
    color: #4f46e5;
  }
}

.harness-hitl {
  margin: 10px 0;
  padding: 10px;
  border-radius: 8px;
  background: #fffbeb;
  border: 1px solid #fde68a;

  &__header {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    color: #92400e;
    margin-bottom: 4px;
  }

  &__question {
    margin: 4px 0 8px;
    color: #78350f;
  }

  &__actions {
    margin-top: 8px;
    display: flex;
    justify-content: flex-end;
  }
}

.harness-trace-bar {
  margin-top: 4px;
}

.harness-trace-panel {
  margin-top: 4px;
  border-radius: 8px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  overflow: hidden;
}

.harness-trace-state {
  padding: 10px 12px;
  font-size: 11.5px;
  color: #64748b;
  display: flex;
  align-items: center;
  gap: 6px;

  &--error {
    color: #b45309;
    background: #fffbeb;
    justify-content: space-between;
  }
}

.harness-trace-list {
  list-style: none;
  padding: 8px 10px;
  margin: 0;
  max-height: 180px;
  overflow-y: auto;
  color: #334155;
  font-family: Consolas, Monaco, monospace;
  font-size: 11px;
  line-height: 1.55;

  li {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 3px 0;
    border-bottom: 1px dashed #e2e8f0;

    &:last-child {
      border-bottom: none;
    }
  }
}

.harness-trace-seq {
  padding: 0 5px;
  border-radius: 4px;
  background: #e0e7ff;
  color: #4338ca;
  font-weight: 600;
  flex-shrink: 0;
}

.harness-trace-msg {
  word-break: break-word;
}

.harness-sync-bar {
  margin: 6px 0;
}

.batch-plan-confirmation,
.batch-plan-progress {
  margin-top: 8px;
  padding: 10px;
  border: 1px solid #f3d9a4;
  border-radius: 9px;
  background: #fffdf6;
}

.batch-plan-sheets {
  padding-left: 18px;
  margin: 6px 0;
}

.batch-pair-item {
  margin-bottom: 6px;
}

.batch-pair-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.batch-pair-label {
  color: #4b5563;
  font-size: 11px;
}

.batch-policy-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 6px 0;
}

.batch-discovery-list {
  padding-left: 16px;
  margin: 8px 0;
}

.batch-discovery-item {
  margin-bottom: 8px;
  padding-bottom: 8px;
  border-bottom: 1px dashed #e5e7eb;

  &__head {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
}

.plan-query-results,
.plan-read-results {
  margin-top: 8px;
  padding: 9px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  background: #f8fafc;
}

.plan-read-item {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed #e5e7eb;

  &__title {
    margin: 0 0 4px;
    font-weight: 500;
    color: #1f2937;
  }
}

.plan-query-item {
  margin-top: 6px;
}

.plan-query-head {
  margin: 3px 0;
  color: #1f2937;
}

.plan-query-source {
  color: #6b7280;
  font-size: 11px;
  word-break: break-all;
  margin: 2px 0 4px;
}

.plan-query-warn {
  color: #d97706;
}

.plan-query-table-wrap {
  max-width: 100%;
  max-height: 200px;
  overflow: auto;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  background: #ffffff;
}

.plan-query-table {
  width: 100%;
  border-collapse: collapse;
}

.plan-query-table th,
.plan-query-table td {
  border-bottom: 1px solid #f1f5f9;
  border-right: 1px solid #f1f5f9;
  padding: 3px 6px;
  font-size: 11px;
  text-align: left;
  white-space: nowrap;
}

.plan-query-table th {
  background: #f8fafc;
  color: #6b7280;
  font-weight: 600;
}

.plan-query-cell {
  display: inline-block;
  margin-right: 6px;
  padding: 0 4px;
  border-radius: 3px;
  background: #f3f4f6;
}

.mono {
  font-family: Consolas, Monaco, monospace;
}
</style>
