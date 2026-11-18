<template>
  <div class="cmp-workbench">
    <el-alert
      title="开发代理模式：正式网关未验证"
      type="warning"
      :closable="false"
      show-icon
      class="cmp-banner"
    />

    <el-card shadow="never" class="cmp-upload-card">
      <div slot="header" class="cmp-card-header">
        <span>上传 PDF 文档</span>
      </div>
      <el-upload
        ref="upload"
        :auto-upload="false"
        :multiple="false"
        :show-file-list="false"
        accept=".pdf"
        :on-change="onFileChange"
        :http-request="doUpload"
      >
        <el-button slot="trigger" size="small" type="primary" plain>选择 PDF</el-button>
        <div slot="tip" class="el-upload__tip">
          仅支持 .pdf，单文件不超过 {{ maxUploadMb }}MB。选定后立即进入列表并自动上传、自动发起解析。
        </div>
      </el-upload>
      <el-alert v-if="uploadError" :title="uploadError" type="error" :closable="false" show-icon class="cmp-inline-error" />
    </el-card>

    <el-card shadow="never">
      <div slot="header" class="cmp-card-header">
        <span>文档列表</span>
        <el-button size="mini" :disabled="loading" @click="manualRefresh">刷新</el-button>
      </div>
      <el-alert v-if="listError" :title="listError" type="error" :closable="false" show-icon class="cmp-inline-error" />
      <el-table v-loading="loading" :data="rowList" size="small" border>
        <el-table-column label="名称" prop="displayName" min-width="160" show-overflow-tooltip>
          <template slot-scope="scope">{{ scope.row.displayName || scope.row.fileName }}</template>
        </el-table-column>
        <!-- TASK-CMP-STATUS-QUERY-03 §4：上传列只读**上传事实**，解析列只读**解析事实**，
             两列互不兜底；上传完成与解析失败/核验未知可以同时出现 -->
        <el-table-column label="上传" width="130">
          <template slot-scope="scope">
            <el-progress
              v-if="uploadOf(scope.row).fact === 'UPLOADING'"
              :percentage="scope.row.uploadPercent"
              :indeterminate="scope.row.uploadIndeterminate"
              :show-text="!scope.row.uploadIndeterminate"
              :stroke-width="10"
            />
            <span v-else class="cmp-upload-fact" :class="uploadClassOf(scope.row)">
              {{ uploadOf(scope.row).text }}
            </span>
            <div v-if="uploadOf(scope.row).note" class="cmp-row-note">{{ uploadOf(scope.row).note }}</div>
          </template>
        </el-table-column>
        <el-table-column label="解析状态" min-width="200">
          <template slot-scope="scope">
            <el-tag size="mini" :type="parseOf(scope.row).type">{{ parseOf(scope.row).text }}</el-tag>
            <!-- 解析完成但结果核验结论不是"可用"时必须单独标出（不冒认完成） -->
            <!-- 模板层安全兜底：即便投影缺字段也不得抛错（未核验是正常生产输入）。
                 用 v-if 包住单元格内容，让整段在异常状态下也能渲染。 -->
            <div
              v-if="isSucceededRow(scope.row) && verificationOf(scope.row).state !== 'AVAILABLE'"
              class="cmp-row-verify"
              :class="verifyClassOf(scope.row)"
            >
              {{ verificationOf(scope.row).text }}
            </div>
            <!-- 复核 .cux2 P2-1：失败/未知原因必须可见；长文本换行，不撑破窄列 -->
            <div v-if="parseOf(scope.row).reason" class="cmp-row-error cmp-wrap">{{ parseOf(scope.row).reason }}</div>
          </template>
        </el-table-column>
        <el-table-column label="documentId" prop="documentId" min-width="180" show-overflow-tooltip />
        <el-table-column label="大小" width="100">
          <template slot-scope="scope">{{ formatBytes(scope.row.sizeBytes) }}</template>
        </el-table-column>
        <el-table-column label="sha256" min-width="160">
          <template slot-scope="scope">{{ truncateSha(scope.row.sha256) }}</template>
        </el-table-column>
        <el-table-column label="上传时间" width="170">
          <template slot-scope="scope">{{ formatTime(scope.row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template slot-scope="scope">
            <el-tag v-if="scope.row.uploadStatus === 'STORED'" type="success" size="mini">已存储</el-tag>
            <el-tag v-else-if="scope.row.uploadStatus === 'FAILED'" type="danger" size="mini">失败</el-tag>
            <el-tag v-else type="info" size="mini">{{ scope.row.uploadStatus || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="130" fixed="right">
          <template slot-scope="scope">
            <el-button type="text" size="mini" @click="openDetail(scope.row.documentId)">打开详情</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        class="cmp-pagination"
        background
        layout="total, prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="pageNum"
        @current-change="onPageChange"
      />
    </el-card>
  </div>
</template>

<script>
import cmpApi from '@/api/cmp/request'
import { truncateSha, formatBytes } from '@/api/cmp/state'
import * as queue from '@/api/cmp/importQueue'
import {
  uploadProjection,
  resultIdentityOf, identityKey, identityOfResponse, verificationOutcome, verificationProjection
} from '@/api/cmp/jobStatus'
import { createGate } from '@/api/cmp/flightCoalesce'

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
// 复核 .cux2 P2-2：任务书 §6.1 要求首期上传并发上限 1
const MAX_CONCURRENT_UPLOADS = 1

// 工作台：导入即入列 + 自动解析（TASK-CMP-UX-IMPORT-02 §6）。
// 关键约束：
//  - 选定合法文件后**立即**建立本地临时行（不等网络）；
//  - 上传与解析**两段进度分开**，不把上传 100% 顺延成解析完成；
//  - 上传成功自动创建一次解析任务（幂等键按 documentId 复用，失败不换键）；
//  - 轮询有界、退避、不重叠、离页停止；只读查询不创建任务。
export default {
  name: 'CmpWorkbench',
  data () {
    return {
      documents: [],
      localRows: [],
      // 复核 .cux2 P1-3B：纯服务器行的**响应式状态表**（按 documentId）。
      // 轮询写回必须落在表中的同一对象，否则下次计算 rowList 会回到旧值。
      rowStates: {},
      // 上传队列（复核 .cux2 P2-2：并发上限 1）
      uploadQueue: [],
      activeUploads: 0,
      total: 0,
      pageNum: 1,
      pageSize: 20,
      loading: false,
      listError: '',
      listStale: false,
      uploadError: '',
      idempotencyKeys: {},
      pollTimer: null,
      polling: false,
      // 轮询额度**按任务归属**（documentId|cmpJobId）：同一页面里新导入的任务
      // 不得继承无关旧任务已耗尽的次数（§5.2），旧任务也不能靠自动重置获得无限额度。
      pollAttempts: {},
      // 核验在途登记（key → Promise）：同一身份只允许一个在途/排队核验，
      // 避免慢核验跨多轮状态轮询被重复入队（§5.2 / §3.3）
      verifyInFlight: {},
      // 核验身份世代：身份推进或结论作废时 +1；旧在途应答据此丢弃（迟到不得恢复旧结论）
      verifyEpoch: {},

      // 排队中的核验（key → gate 槽位 Promise）：身份作废时据此撤销排队，立即让位
      verifyPending: {},
      pollAttempt: 0,
      // 轮询公平性：每轮从这里开始取批（轮转），避免固定前 N 条长期占据名额
      pollRotation: 0,
      destroyed: false,
      // 完整核验并发上限 1（§5.2）：同一时刻只对一个任务做整份结果核验
      verifyGate: createGate(1)
    }
  },
  computed: {
    maxUploadMb () {
      return Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)
    },
    /** 本地活动行（无 documentId）+ 服务器行（按 documentId 合并，不产生第二行）。 */
    rowList () {
      return queue.mergeRows(this.localRows, this.documents, this.rowStates)
    }
  },
  created () {
    this.loadDocuments()
  },
  beforeDestroy () {
    // 离页停止本地轮询：只停本地定时器，**不**取消真实任务、不杀共享服务
    this.destroyed = true
    this.stopPolling()
  },
  methods: {
    truncateSha,
    formatBytes,
    /** 上传列投影：只读上传事实（不看 nativeState/syncState）。 */
    uploadOf (row) {
      return uploadProjection(row, row && row.__localRow)
    },
    /** 解析列投影：只读解析事实；上传类阶段显示"未提交解析"，不复用上传文案。 */
    parseOf (row) {
      // jobDisplayOf 只读行本身的解析字段；上传类阶段（本地行 stage）需按本地行阶段判定，
      // 因此本地行存在时就地换成它的阶段，其余字段仍用显示行（含轮询写入的状态）。
      const local = row && row.__localRow
      const base = local ? Object.assign({}, row, { stage: local.stage }) : row
      return queue.jobDisplayOf(base, this.currentVerification(row))
    },
    /**
     * 当前身份下的核验结论：结论记录的身份键必须与行当前身份完全一致，
     * 否则视为未核验（同任务换代/attempt 或 manifest 变化即失效）。
     */
    currentVerification (row) {
      if (!row || !row.verificationState) return null
      const id = resultIdentityOf(row)
      if (row.verificationKey !== identityKey(id)) return null
      return { state: row.verificationState, detail: row.verificationDetail, code: row.verificationCode }
    },
    verificationOf (row) {
      return verificationProjection(this.currentVerification(row))
    },
    /** 安全的小写 class：任何缺失/非字符串都退化为 not_verified，渲染永不抛错。 */
    verifyClassOf (row) {
      const st = this.verificationOf(row).state
      return 'is-' + String(st || 'NOT_VERIFIED').toLowerCase()
    },
    uploadClassOf (row) {
      const fact = this.uploadOf(row).fact
      return 'is-' + String(fact || 'NONE').toLowerCase()
    },
    isSucceededRow (row) {
      return !!(row && row.nativeState === 'SUCCEEDED')
    },
    /** 解析列是否与上传列分离的辅助：确保上传类阶段不会带出解析失败文案。 */
    isUploadStage (row) {
      const local = row && row.__localRow
      return !!(local && (local.stage === 'queued' || local.stage === 'uploading' ||
        local.stage === 'upload_processing' || local.stage === 'upload_unknown'))
    },
    async loadDocuments () {
      this.loading = true
      this.listError = ''
      try {
        const res = await cmpApi.listDocuments({ pageNum: this.pageNum, pageSize: this.pageSize })
        if (res.ok) {
          this.documents = (res.data && res.data.rows) || []
          this.listStale = false
          this.total = (res.data && res.data.total) || 0
          // 从服务器摘要恢复解析状态（刷新/返回列表后不丢）
          this.documents.forEach(function (d) { queue.restoreFromServer(d) })
          this.ensureRowStates()
          this.schedulePoll()
        } else {
          // 刷新失败**不清空**已有列表（否则用户看到"暂无数据"=0 条）：
          // 保留上次成功读取的内容并显式标注"上次成功读取"，避免伪装成当前已核对。
          const label = res.diagnosis || res.kind
          this.listError = '列表刷新失败[' + label + ']：' + (res.message || '') +
            (this.documents.length > 0 ? '（下表为上次成功读取的内容）' : '')
          this.listStale = this.documents.length > 0
        }
      } catch (e) {
        this.listError = '列表加载异常：' + e.message
      } finally {
        this.loading = false
      }
    },
    onPageChange (page) {
      this.pageNum = page
      this.loadDocuments()
    },
    /**
     * 手动刷新（§5.2）：只做只读核对——列表重读 + 对当前页已成功任务重新走一次
     * 轻量状态；**不**创建任务、不重传、不保存。与定时轮询共享同一在途键，
     * 不会与自动轮询叠加成两份同任务请求。
     */
    async manualRefresh () {
      await this.loadDocuments()
      if (this.destroyed) return
      const actives = this.rowList.filter(function (r) {
        return r.cmpJobId
      })
      for (let i = 0; i < actives.length; i++) {
        const row = queue.stateTargetOf(actives[i])
        const docId = actives[i].documentId
        const jobId = actives[i].cmpJobId
        const res = await cmpApi.getParseJob(jobId, { view: 'status' })
        if (this.destroyed) return
        if (!queue.isSameTaskTarget(this.rowList, row, docId, jobId)) continue
        if (res && res.ok && res.data) {
          // 身份事实（resultRef/attempt/manifest）随状态一起刷新：同任务新 attempt 会让
          // 旧"可用"结论失效；响应身份矛盾则整条丢弃（不写进本行）。
          if (!this.mergeIdentityFromResponse(row, res.data)) continue
          this.$set(row, 'nativeState', res.data.nativeState || row.nativeState)
          this.$set(row, 'syncState', res.data.syncState || row.syncState)
          this.$set(row, 'lastSyncedAt', res.data.lastSyncedAt || null)
          this.$set(row, 'errorText', res.data.errorMessage || '')
          if (res.data.nativeState === 'SUCCEEDED' && this.needsVerification(row)) {
            this.ensureVerified(row, docId, jobId)
          }
        } else {
          this.$set(row, 'syncState', 'UNKNOWN')
          this.$set(row, 'errorText', '状态同步失败[' + ((res && (res.diagnosis || res.kind)) || 'UNKNOWN') + ']：' +
            ((res && res.message) || ''))
        }
      }
      if (this.rowList.some(function (r) { return r.cmpJobId && queue.isActive(r) })) this.schedulePoll()
    },
    /** 选定文件：校验通过即建立本地行并自动上传；不合法则不入列、不发请求。 */
    onFileChange (file) {
      this.uploadError = ''
      const raw = file && file.raw
      const check = queue.validateFile(raw, MAX_UPLOAD_BYTES)
      if (!check.ok) {
        this.uploadError = check.reason
        return
      }
      const row = queue.createLocalRow(raw)
      row.raw = raw
      // 复核 .cux2 P2-2：选定即入列（可见排队行），由队列串行派发上传（并发上限 1）
      this.localRows = this.localRows.concat([row])
      this.enqueueUpload(row)
      this.pumpUploads()
    },
    /** 入队：新的上传任务排到队尾（并发上限 1，见 pumpUploads）。 */
    enqueueUpload (row) {
      if (!row) return
      this.uploadQueue = this.uploadQueue.concat([row.clientUploadId])
    },
    /**
     * 串行派发上传（复核 .cux2 P2-2）：同一时刻只允许 1 个上传在跑。
     * 第二、三个文件**照常入列并可见**（排队中），只是等前一个结算后再开始——
     * 不因加锁而丢失行。
     */
    pumpUploads () {
      if (this.destroyed) return
      if (this.activeUploads >= MAX_CONCURRENT_UPLOADS) return
      if (this.uploadQueue.length === 0) return
      const id = this.uploadQueue[0]
      this.uploadQueue = this.uploadQueue.slice(1)
      const self = this
      const row = this.localRows.filter(function (r) { return r.clientUploadId === id })[0]
      if (!row || !row.raw) {
        // 行已消失（如已合并）则跳过并继续推进
        this.pumpUploads()
        return
      }
      this.activeUploads += 1
      this.doUpload(row).then(function () {
        self.activeUploads -= 1
        self.pumpUploads()
      }).catch(function () {
        self.activeUploads -= 1
        self.pumpUploads()
      })
    },
    /** 上传：进度真实反映 loaded/total；成功后自动创建解析任务。 */
    async doUpload (row) {
      if (!row || !row.raw) return
      row.stage = queue.STAGE.UPLOADING
      try {
        const res = await cmpApi.uploadDocument(row.raw, row.raw.name, function (progress) {
          queue.applyUploadProgress(row, progress)
        })
        if (res && res.ok && res.data && res.data.documentId) {
          queue.applyUploaded(row, res.data)
          delete row.raw
          // 原行合并为正式行：刷新后按 documentId 合并，不产生第二行
          await this.loadDocuments()
          await this.ensureParseJob(row)
        } else if (res && res.ok) {
          queue.applyUploaded(row, {})
          row.errorText = '服务端未返回 documentId'
        } else {
          const kind = res && res.kind
          const status = res && res.httpStatus
          if (kind === 'NETWORK' || kind === 'UNKNOWN_SYNC' ||
              status === 502 || status === 503 || status === 504) {
            // 上传结果未知：不自动重发、不按同名文件冒认 documentId
            row.stage = queue.STAGE.UPLOAD_UNKNOWN
            row.errorText = '上传结果待核对（未自动重试）'
          } else {
            row.stage = queue.STAGE.FAILED
            row.errorText = '[' + kind + '] ' + (res && res.message)
          }
        }
      } catch (e) {
        row.stage = queue.STAGE.UPLOAD_UNKNOWN
        row.errorText = '上传异常，结果待核对：' + e.message
      }
    },
    /** 上传成功后自动创建一次解析任务；幂等键按 documentId 复用，失败不换键。 */
    async ensureParseJob (row) {
      if (!row || !row.documentId) return
      if (row.stage !== queue.STAGE.UPLOADED) return
      if (row.cmpJobId) return
      row.stage = queue.STAGE.CREATE_JOB
      if (!this.idempotencyKeys[row.documentId]) {
        this.idempotencyKeys[row.documentId] =
          'cmp-import-' + row.documentId + '-' + Date.now().toString(36)
      }
      const key = this.idempotencyKeys[row.documentId]
      try {
        const res = await cmpApi.createParseJob(row.documentId, key)
        if (res && res.ok && res.data) {
          row.cmpJobId = res.data.cmpJobId || null
          row.nativeState = res.data.nativeState || null
          row.syncState = res.data.syncState || null
          row.stage = queue.STAGE.JOB_SUBMITTED
          this.schedulePoll()
        } else {
          // 创建响应丢失：沿用原幂等键，不换键创建第二个任务
          row.stage = queue.STAGE.JOB_UNKNOWN
          row.errorText = '解析任务状态待核对（未换键重试）'
        }
      } catch (e) {
        row.stage = queue.STAGE.JOB_UNKNOWN
        row.errorText = '解析任务状态待核对：' + e.message
      }
    },
    /** 有界轮询：仅活动任务、退避、不重叠；离页由 beforeDestroy 停止。 */
    schedulePoll () {
      if (this.destroyed || this.pollTimer) return
      const actives = this.rowList.filter(function (r) {
        return r.cmpJobId && queue.isActive(r)
      })
      if (actives.length === 0) return
      const self = this
      const delay = queue.nextDelay(this.pollAttempt)
      this.pollTimer = setTimeout(function () { self.tickPoll() }, delay)
    },
    async tickPoll () {
      this.pollTimer = null
      if (this.destroyed) return
      // 不重叠：同一时刻只允许一轮轮询在跑（定时器被提前触发也不得并发）
      if (this.polling) return
      this.polling = true
      this.pollAttempt += 1
      const actives = this.rowList.filter(function (r) {
        return r.cmpJobId && queue.isActive(r)
      })
      // 同一轮最多查询 maxConcurrent 个，且同一任务不重复。
      // 公平性（§5.2）：按轮转起点取批，避免总是前 3 条、后面的行永远排不上。
      const unique = []
      const seen = Object.create(null)
      for (let i = 0; i < actives.length; i++) {
        const jobId = actives[i].cmpJobId
        if (seen[jobId]) continue
        seen[jobId] = true
        unique.push(actives[i])
      }
      // 每轮只为**仍有额度**的任务派发：某任务额度用尽只让它自己停，
      // 不阻塞同页其它（尤其是新导入的）活动任务。
      const eligible = []
      const self = this
      unique.forEach(function (r) {
        if (!queue.shouldStopPolling(self.pollAttempts[self.pollBudgetKey(r)] || 0)) eligible.push(r)
      })
      const batch = []
      if (eligible.length > 0) {
        const start = this.pollRotation % eligible.length
        for (let k = 0; k < eligible.length && batch.length < queue.POLL_DEFAULTS.maxConcurrent; k++) {
          batch.push(eligible[(start + k) % eligible.length])
        }
        this.pollRotation = (start + batch.length) % eligible.length
      }
      // 活动任务额度全部用尽 → 本轮不发请求，也不排下一轮（保留最后已知状态）
      if (batch.length === 0 && actives.length > 0) {
        this.polling = false
        return
      }
      for (let i = 0; i < batch.length; i++) {
        // 写回**稳定状态归属**：本地行或 rowStates 中的服务器行对象
        const row = queue.stateTargetOf(batch[i])
        // 派发即计一次额度（按任务归属）；失败同样消耗，避免持续失败时无限重试
        if (!this.consumePollBudget(batch[i])) continue
        // 复核 .cux5 R5-1：派发时捕获**归属身份**。列表刷新会原地把同一对象从 OLD
        // 切到 NEW，旧任务的迟到响应若不核对就写进新任务（把 NEW 标成"解析完成"）。
        const dispatchedDocumentId = batch[i].documentId
        const dispatchedJobId = batch[i].cmpJobId
        let res = null
        let failure = null
        try {
          // 自动轮询**只走轻量状态**（view=status）：不触发整份资产核验，10s 上限
          res = await cmpApi.getParseJob(dispatchedJobId, { view: 'status' })
        } catch (e) {
          failure = e
        }
        // 写回前重新核对：行仍存在、文档一致、任务仍是派发时那一个
        if (!queue.isSameTaskTarget(this.rowList, row, dispatchedDocumentId, dispatchedJobId)) {
          // 旧任务的迟到响应：整条丢弃（成功/失败都不得影响新任务）
          continue
        }
        // 响应若自带 cmpJobId，必须与请求一致
        if (res && res.ok && res.data && res.data.cmpJobId && res.data.cmpJobId !== dispatchedJobId) {
          continue
        }
        if (failure) {
          row.syncState = 'UNKNOWN'
          row.errorText = '状态同步失败：' + (failure.message || String(failure))
          continue
        }
        if (res && res.ok && res.data) {
          // 身份事实（resultRef/manifest/attempt）必须随状态一起更新：
          // 否则同任务新 attempt 的核验仍按旧身份判定，旧"可用"结论不会失效。
          if (!this.mergeIdentityFromResponse(row, res.data)) continue
          this.$set(row, 'nativeState', res.data.nativeState || row.nativeState)
          this.$set(row, 'syncState', res.data.syncState || row.syncState)
          this.$set(row, 'lastSyncedAt', res.data.lastSyncedAt || null)
          // 轻量投影的 resultAvailable **恒为 false 且只表示未核验**：
          // 这里绝不据此升级为"可用"，也绝不据此降级为"不可用"；核验另由 ensureVerified 做。
          if (row.resultAvailableFromSummary) row.resultAvailable = false
          row.errorText = res.data.errorMessage || ''
          if (res.data.nativeState === 'SUCCEEDED') {
            this.ensureVerified(row, dispatchedDocumentId, dispatchedJobId)
          }
        } else {
          // 复核 .cux2 P2-1：查询失败统一标记同步未知（保留最后已知状态）
          const label = (res && res.diagnosis) || (res && res.kind) || 'UNKNOWN'
          row.syncState = 'UNKNOWN'
          row.errorText = '状态同步失败[' + label + ']：' + ((res && res.message) || '')
        }
      }
      this.polling = false
      this.schedulePoll()
    },
    /**
     * 把响应里的结果身份事实**合并进行**（§3.3）。
     *
     * - 响应明确给出的字段（documentId/cmpJobId/resultRef/manifest）与行已知值**矛盾** → 返回 false，
     *   调用方必须整条丢弃（错任务/错结果的响应不得落地）；
     * - 只是**补全**未知字段（服务端刚写入 resultRef/manifest）→ 写入，返回 true；
     * - 身份变化时旧核验结论立即失效并清空（不等待下一次核验）。
     */
    mergeIdentityFromResponse (row, data) {
      if (!row || !data) return true
      const facts = identityOfResponse(data)
      if (!facts) return true
      if (facts.documentId && row.documentId && String(facts.documentId) !== String(row.documentId)) return false
      if (facts.cmpJobId && row.cmpJobId && String(facts.cmpJobId) !== String(row.cmpJobId)) return false
      const prevKey = identityKey(resultIdentityOf(row))
      // 先把所有**冲突**判完再写入：任一字段矛盾整条拒绝，绝不"写一半"。
      const known = row.resultRef || {}
      const jobIdKnown = known.jobId !== undefined && known.jobId !== null && known.jobId !== ''
      const attemptKnown = known.attemptNo !== undefined && known.attemptNo !== null
      const jobConflict = facts.jobId !== null && jobIdKnown && String(known.jobId) !== String(facts.jobId)
      // attempt 只在**同一结果 job**（或已知 job 缺失）时比较；换了 job 属于换代，不做冲突判定
      const sameResultJob = facts.jobId === null || !jobIdKnown || String(known.jobId) === String(facts.jobId)
      // attempt 由**服务端权威给出**：新 attempt 代表同一结果产出了新的版本，
      // 它必须被采纳并使旧结论失效（这正是"换代"语义），而不是当成冲突丢弃。
      // 只有 resultRef.jobId 不同（换了一个结果）才算外来响应。
      const attemptConflict = false
      // manifest 与 attempt 一样由服务端权威给出：新值代表同一任务产出了新的结果版本，
      // 必须采纳（并按下文使旧结论失效）。**不得**当作身份冲突丢弃——否则旧 AVAILABLE
      // 会一直挂在新身份上（复核 r2 R2-1）。真正的外来响应只体现在 resultRef.jobId /
      // documentId / cmpJobId 不符，这三项上面已判。 
      if (jobConflict) return false

      const nextJobId = facts.jobId !== null ? facts.jobId : (jobIdKnown ? known.jobId : null)
      // attempt：以服务端给出的新值推进（相同则保持）；manifest：以服务端给出的新值推进。
      // 二者只要与旧值不同就属于"同一任务的结果身份换代"，必须整体切换身份，
      // 不得把新 manifest 当成冲突丢弃（否则旧 AVAILABLE 会一直挂在新身份上）。
      const nextAttempt = facts.attemptNo !== null ? facts.attemptNo : (attemptKnown ? known.attemptNo : null)
      const nextManifest = facts.manifestSha256 !== null ? facts.manifestSha256 : (row.publishedManifestSha256 || null)
      if (nextJobId !== null) {
        const cur = row.resultRef || {}
        if (cur.jobId !== nextJobId || cur.attemptNo !== nextAttempt) {
          this.$set(row, 'resultRef', { jobId: nextJobId, attemptNo: nextAttempt })
        }
      }
      if (nextManifest !== null && nextManifest !== row.publishedManifestSha256) {
        this.$set(row, 'publishedManifestSha256', nextManifest)
      }
      const nextKey = identityKey(resultIdentityOf(row))
      if (prevKey && nextKey && prevKey !== nextKey) {
        // 身份换代：旧核验结论（含"可用"）与**旧在途核验及其应答**立即失效。
        // 清 verifyInFlight 不够（旧 Promise 仍会回调），必须用 verifyEpoch 作废其写回。
        queue.clearVerification(row)
        this.$set(row, 'resultAvailable', false)
        this.invalidateVerificationFor(row, nextKey, prevKey)
      }
      return true
    },
    /**
     * 使某行的在途核验应答作废（身份推进时调用）。
     * 旧请求仍在跑，但它回来时 epoch 已变，applyVerification 会整条丢弃。
     */
    invalidateVerificationFor (row, key, previousKey) {
      // 作废的是**被替换掉的那个身份**（previousKey）的核验。
      // 作废只影响"结论是否被采信"（epoch），**不影响**并发名额：
      //   - 尚未执行的排队项 → 可以撤销（还没占用任何物理资源）；
      //   - 已发出请求的活动槽位 → 必须等它真正结算才归还名额（§5.2 并发上限=1）。
      const stale = previousKey || key || identityKey(resultIdentityOf(row))
      if (stale) {
        this.verifyEpoch[stale] = (this.verifyEpoch[stale] || 0) + 1
        const pending = this.verifyPending[stale]
        const inflight = this.verifyInFlight[stale]
        // 登记继续保留到该请求真实结算（结算时会自行清理），只在"仍排队"时撤销
        if (pending && typeof pending.cancel === 'function') {
          pending.cancel()
          delete this.verifyPending[stale]
        }
        void inflight
      }
      if (key) this.verifyEpoch[key] = this.verifyEpoch[key] || 0
    },
    /** 轮询额度键：按任务归属（无任务身份时按文档）。 */
    pollBudgetKey (row) {
      if (!row) return null
      return (row.documentId || '-') + '|' + (row.cmpJobId || '-')
    },
    /** 向该任务发放一次轮询额度；返回 false 表示该任务额度已用尽。 */
    consumePollBudget (row) {
      const k = this.pollBudgetKey(row)
      if (!k) return false
      const used = this.pollAttempts[k] || 0
      if (queue.shouldStopPolling(used)) return false
      this.$set(this.pollAttempts, k, used + 1)
      return true
    },
    /** 达到 SUCCEEDED 后仍需核验的行（未核验当前身份）。 */
    needsVerification (row) {
      if (!row || !row.cmpJobId) return false
      if (row.nativeState !== 'SUCCEEDED' || row.syncState === 'UNKNOWN') return false
      const key = identityKey(resultIdentityOf(row))
      return !(row.verifiedForJobId === row.cmpJobId && row.verificationKey && row.verificationKey === key)
    },
    /**
     * 到达 SUCCEEDED 后对**当前身份**做一次有界完整核验（§3.3）。
     *
     * - 只为"当前身份尚未核验"的行调度，同一身份不重复调度；
     * - 并发上限 1（verifyGate），写回前核对行/任务身份；
     * - 结论绑定 identityKey，换代（任务/attempt/manifest）自动失效；
     * - 不在后台无限重做：得到一个结论即停，只有手动刷新/重新核对才再来一次。
     */
    ensureVerified (row, documentId, jobId) {
      if (!row || !jobId || this.destroyed) return Promise.resolve(null)
      const id = resultIdentityOf(Object.assign({}, row, {
        documentId: documentId || row.documentId,
        cmpJobId: jobId
      }))
      const key = identityKey(id)
      if (!key) return Promise.resolve(null)
      if (row.verifiedForJobId === jobId && row.verificationKey === key) {
        return Promise.resolve(null)
      }
      // **入队前**按身份去重：在途/排队中的同一身份只保留一个操作。
      // 仅靠闸门只能限制"同时执行数"，排队项仍会各自在拿到槽位后重新发请求
      //（前一请求结算离开在途表后，后排队项已无法共享）——慢核验跨多轮状态轮询就会堆积。
      if (this.verifyInFlight[key]) {
        return this.verifyInFlight[key]
      }
      const self = this
      const epoch = this.verifyEpoch[key] || 0
      // 先拿闸门（可撤销）：身份在**排队期间**被作废时，该项立即让位，不再占用唯一槽位
      // 新身份**不插队**：旧请求仍在途就老老实实排队，等它结算释放名额（并发上限 1）
      const slot = this.verifyGate.acquire()
      this.verifyPending[key] = slot
      const run = slot.then(function (releaseSlot) {
        let settled
        try {
          settled = Promise.resolve(self.runVerificationUnderSlot(row, documentId, jobId, key, id, epoch))
        } catch (e) {
          settled = Promise.resolve(null)
        }
        return settled.then(function (r) {
          releaseSlot()
          return r
        }, function (e) {
          releaseSlot()
          throw e
        })
      })
      // 结算即移除：不是结果缓存，只是"同身份在途/排队"的合并登记
      const entry = run.then(function (r) {
        if (self.verifyInFlight[key] === entry) delete self.verifyInFlight[key]
        if (self.verifyPending[key] === slot) delete self.verifyPending[key]
        return r
      }, function (e) {
        if (self.verifyInFlight[key] === entry) delete self.verifyInFlight[key]
        if (self.verifyPending[key] === slot) delete self.verifyPending[key]
        throw e
      })
      this.verifyInFlight[key] = entry
      return entry
    },
    /**
     * 取得槽位后的核验执行体。
     * 拿到槽位时再核对一次：已销毁、身份已推进（epoch 变化）、行/任务已换代、
     * 或该身份已得出结论 → 不发请求（作废的排队项不得白白消耗一次整份核验）。
     */
    runVerificationUnderSlot (row, documentId, jobId, key, id, epoch) {
      if (this.destroyed) return null
      if ((this.verifyEpoch[key] || 0) !== epoch) return null
      if (!queue.isSameTaskTarget(this.rowList, row, documentId, jobId)) return null
      if (identityKey(resultIdentityOf(row)) !== key) return null
      if (row.verifiedForJobId === jobId && row.verificationKey === key) return null
      const self = this
      return cmpApi.getParseJob(jobId, { view: 'full', identity: id }).then(function (res) {
        return self.applyVerification(row, documentId, jobId, key, res, epoch)
      }, function (e) {
        return self.applyVerification(row, documentId, jobId, key, {
          ok: false, kind: 'EXCEPTION', message: e && e.message ? e.message : String(e)
        }, epoch)
      })
    },
    /** 核验结果写回（身份核对 → 结论落地 → 失效旧结论）。 */
    applyVerification (row, documentId, jobId, initialKey, res, epoch) {
      let key = initialKey
      if (!row || this.destroyed) return null
      // 身份世代核对（最后一道闸）：身份已推进/结论已作废 → 本次应答（无论成功失败）整条丢弃。
      // 这样"旧身份的完整响应迟到"绝不会把旧 AVAILABLE 恢复回来。
      if (typeof epoch === 'number' && (this.verifyEpoch[key] || 0) !== epoch) return null
      if (!queue.isSameTaskTarget(this.rowList, row, documentId, jobId)) return null
      // 行本身仍须属于派发时的任务与身份：这是"迟到旧结论不得写进新任务"的最后一道闸。
      // （isSameTaskTarget 按显示行身份匹配；行对象可能已被原地切到新任务。）
      if (String(row.cmpJobId || '') !== String(jobId)) return null
      if (identityKey(resultIdentityOf(row)) !== key) return null
      // 响应身份核对：documentId/cmpJobId 必须与请求一致；resultRef/manifest 可为"补全"，
      // 但与已知值矛盾时整条丢弃（错任务/错结果的响应不得落地，也不能写进别的任务行）。
      if (res && res.ok && res.data) {
        if (!this.mergeIdentityFromResponse(row, res.data)) return null
        const mergedKey = identityKey(resultIdentityOf(row))
        if (mergedKey) key = mergedKey
      }
      const outcome = verificationOutcome(res)
      // R7-1 基线：这些字段必须用 $set 落地，否则 Vue2 观察不到新增字段
      this.$set(row, 'verificationKey', key)
      this.$set(row, 'verificationState', outcome.state)
      this.$set(row, 'verificationDetail', outcome.detail)
      this.$set(row, 'verificationCode', outcome.code)
      this.$set(row, 'verifiedForJobId', jobId)
      this.$set(row, 'resultAvailable', outcome.state === 'AVAILABLE')
      if (res && res.ok && res.data && res.data.nativeState) {
        this.$set(row, 'nativeState', res.data.nativeState)
        this.$set(row, 'syncState', res.data.syncState || row.syncState)
      }
      return outcome
    },
    /**
     * 为当前页的服务器行**预建响应式状态项**（复核 .cux3 P1-2A）。
     *
     * Vue 2 无法观察普通对象的后增属性，因此必须在数据装配阶段用 $set 建立，
     * 否则轮询写回的内容不会触发视图更新（界面永远停在旧状态）。
     */
    ensureRowStates () {
      const self = this
      this.documents.forEach(function (d) {
        if (!self.rowStates[d.documentId]) {
          self.$set(self.rowStates, d.documentId, {
            __serverOnly: true,
            __stateKey: d.documentId,
            documentId: d.documentId,
            displayName: d.displayName,
            sizeBytes: d.sizeBytes,
            sha256: d.sha256,
            createdAt: d.createdAt,
            uploadStatus: d.uploadStatus,
            latestJob: d.latestJob || null,
            cmpJobId: d.latestJob ? d.latestJob.cmpJobId : null,
            nativeState: d.latestJob ? d.latestJob.nativeState : null,
            syncState: d.latestJob ? d.latestJob.syncState : null,
            resultAvailable: false,
            unverifiedSummary: true,
            // 核验结论字段必须在装配阶段声明：Vue2 观察不到对象后增键
            verifiedForJobId: null,
            verificationKey: null,
            verificationState: null,
            verificationDetail: '',
            verificationCode: null,
            lastSyncedAt: null,
            stage: d.latestJob && d.latestJob.cmpJobId ? 'job_submitted' : 'uploaded',
            errorText: ''
          })
        }
      })
      this.pruneRowStates()
    },
    /** 清理已不在当前页的服务器行状态（避免状态表无限增长）。 */
    pruneRowStates () {
      const keep = Object.create(null)
      this.documents.forEach(function (d) { keep[d.documentId] = true })
      this.localRows.forEach(function (r) { if (r.documentId) keep[r.documentId] = true })
      const next = {}
      const self = this
      Object.keys(this.rowStates).forEach(function (k) {
        if (keep[k]) next[k] = self.rowStates[k]
      })
      this.rowStates = next
    },
    stopPolling () {
      if (this.pollTimer) {
        clearTimeout(this.pollTimer)
        this.pollTimer = null
      }
    },
    openDetail (documentId) {
      if (!documentId) return
      this.$router.push('/cmp/documents/' + documentId)
    },
    formatTime (value) {
      if (!value) return '-'
      const d = new Date(value)
      if (isNaN(d.getTime())) return String(value)
      return d.toLocaleString()
    }
  }
}
</script>


<style scoped>
.cmp-workbench { padding: 16px; }
.cmp-banner { margin-bottom: 12px; }
.cmp-upload-card { margin-bottom: 12px; }
.cmp-card-header { display: flex; justify-content: space-between; align-items: center; }
.cmp-progress { margin-top: 8px; max-width: 480px; }
.cmp-inline-error { margin-top: 8px; }
.cmp-inline-ok { margin-top: 8px; }
.cmp-pagination { margin-top: 12px; text-align: right; }
.cmp-row-error { color: #f56c6c; font-size: 12px; line-height: 1.3; margin-top: 2px; }
</style>
