<template>
  <el-dialog
    :visible="visible"
    title="生成清册"
    width="720px"
    top="6vh"
    append-to-body
    :close-on-click-modal="false"
    @close="onClose"
  >
    <div class="switch-line">
      <el-button type="text" class="primary-link" @click="$emit('switch', 'compare')">清册差异比对</el-button>
    </div>

    <el-form ref="form" :model="session.form" label-width="118px" :disabled="locked">
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="查询型号" prop="query_model" :rules="requiredText('查询型号')">
            <el-input v-model="session.form.query_model" maxlength="64" placeholder="如 C919-700" clearable />
          </el-form-item>
        </el-col>
      </el-row>
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="文件号" prop="file_no" :rules="requiredText('文件号')">
            <el-input v-model="session.form.file_no" maxlength="64" placeholder="如 E-C971JB118" clearable />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="版本号" prop="version" :rules="requiredText('版本号')">
            <el-input v-model="session.form.version" maxlength="64" placeholder="如 A" clearable />
          </el-form-item>
        </el-col>
      </el-row>
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="归档架次" prop="msn" :rules="msnRules">
            <el-input v-model="session.form.msn" maxlength="8" placeholder="如 MSN00060 或 00060" clearable />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="有效性" prop="eff" :rules="effRules">
            <!-- 按文本输入、按文本提交，保留前导零（00055） -->
            <el-input v-model="session.form.eff" maxlength="5" placeholder="如 00055，默认取架次数字" clearable />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item label="更改处置">
        <el-checkbox v-model="session.form.include_disposal">生成更改处置清册</el-checkbox>
        <span class="tip">当前环境未配置处置报表接口时，服务会返回可读原因</span>
      </el-form-item>
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="构型基准日">
            <el-date-picker
              v-model="session.form.config_as_of"
              type="date"
              value-format="yyyy-MM-dd"
              placeholder="服务端启用 Word 正文时必填"
              style="width: 100%"
            />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="无设备软件数" prop="software_no_device_count" :rules="countRules">
            <!-- 不用 el-input-number：number 类型会把空值变成 0，误传为“无设备软件数 0” -->
            <el-input
              v-model="session.form.software_no_device_count"
              maxlength="6"
              placeholder="非负整数，启用 Word 正文时必填"
              clearable
              style="width: 100%"
            />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item label="参考软件清册">
        <file-picker
          v-model="session.reference"
          role="参考软件清册"
          kind="generate-reference"
          :limit="LIMITS.referenceFile"
          :disabled="locked"
        />
      </el-form-item>
    </el-form>

    <el-alert v-if="referenceError" class="block" type="error" :closable="false" show-icon :title="referenceError" />

    <div class="toolbar">
      <el-button type="primary" size="small" :loading="session.submitting" :disabled="locked" @click="onSubmit">
        {{ isFinal ? '重新生成' : '提交' }}
      </el-button>
      <el-button v-if="session.status === 'waiting'" size="small" type="warning" @click="onContinue">确认并继续</el-button>
      <el-button v-if="session.lost && !inProgress && session.jobId" size="small" @click="resume">继续查询</el-button>
      <el-button v-if="session.status === 'succeeded'" size="small" type="success" plain @click="onDownload">下载 ZIP</el-button>
    </div>

    <el-alert v-if="session.submitError" class="block" type="error" :closable="false" show-icon :title="session.submitError" />
    <el-alert
      v-if="session.lost"
      class="block"
      type="warning"
      :closable="false"
      show-icon
      title="状态查询暂时失败，任务仍在后台运行；可稍后继续查询原任务。"
    />

    <div v-if="session.jobId" class="result">
      <div class="result-head">
        <span class="label">任务状态</span>
        <el-tag size="small" :type="statusType(session.status)">{{ statusText(session.status) }}</el-tag>
        <span v-if="session.phase" class="phase">{{ session.phase }}</span>
        <span class="id" :title="session.jobId">任务标识 {{ session.jobId }}</span>
      </div>

      <div v-if="pageRows.length" class="pages">
        <span v-for="item in pageRows" :key="item.role" class="page">
          {{ roleText(item.role) }}：{{ item.pages }} 页 / {{ item.rows }} 行
        </span>
      </div>

      <template v-if="session.status === 'waiting'">
        <el-alert
          class="block"
          type="warning"
          :closable="false"
          show-icon
          title="报表中有需要人工确认的检查项，确认后继续生成。"
        />
        <el-table :data="session.issues" size="mini" border class="block">
          <el-table-column label="检查项" prop="title" min-width="140" />
          <el-table-column label="文件" width="110">
            <template slot-scope="scope">{{ roleText(scope.row.role) }}</template>
          </el-table-column>
          <el-table-column label="数量" prop="count" width="80" align="center" />
        </el-table>
      </template>

      <template v-if="session.status === 'succeeded'">
        <el-alert class="block" type="success" :closable="false" show-icon title="清册已生成，可下载 ZIP。" />
        <div v-if="session.rows" class="rows">
          <span v-for="(count, role) in session.rows" :key="role" class="page">{{ roleText(role) }} {{ count }} 行</span>
        </div>
      </template>

      <el-alert
        v-if="session.status === 'failed' && session.error"
        class="block"
        type="error"
        :closable="false"
        show-icon
        :title="errorText(session.error)"
      />
    </div>

    <div v-if="download && session.status === 'succeeded'" class="download-ready">
      已生成文件：{{ download.name }}
      <a :href="download.url" :download="download.name">若未自动保存，请点击这里</a>
    </div>

    <div slot="footer">
      <el-button size="small" @click="$emit('update:visible', false)">关闭</el-button>
    </div>
  </el-dialog>
</template>

<script>
// 生成清册窗口：接入 8848 生成链路（提交、轮询、待确认继续、ZIP 下载）。
// 幂等键与轮询控制在页面会话（session）里：窗口切走/关闭重开后，同一组参数重试仍是原请求。
import FilePicker from './components/FilePicker'
import api from '@/api/inventory/inventoryClient'
import { createUploadCache } from '@/api/inventory/idempotency'
import { checkFile, errorText, roleText, statusText, statusType } from '@/api/inventory/statusText'

const LIMITS = { referenceFile: 32 * 1024 * 1024 }

// 与服务端 clean_request 一致：这些字符不能出现在归档文件名中
const INVALID_CHARS = /[<>:"/\\|?*]/

function defaultForm () {
  return {
    file_no: '',
    version: '',
    msn: '',
    eff: '',
    include_disposal: false,
    config_as_of: '',
    software_no_device_count: ''
  }
}

export default {
  name: 'InventoryGenerateDialog',
  components: { FilePicker },
  props: {
    visible: { type: Boolean, default: false },
    // 页面级会话（表单、文件、任务 ID、幂等键），窗口关闭后仍保留
    session: { type: Object, required: true }
  },
  data () {
    return {
      LIMITS,
      download: null,
      submittingFlag: false,
      // 窗口是否仍显示着：卸载/关闭后，在途请求的结果一律不再生效
      alive: true
    }
  },
  computed: {
    inProgress () {
      return ['queued', 'running', 'waiting'].includes(this.session.status)
    },
    isFinal () {
      return ['succeeded', 'failed'].includes(this.session.status)
    },
    // 提交中与任务进行中锁定表单：提交用的参数和签名在点击时固定，界面不能与任务不一致
    locked () {
      return this.session.submitting || this.inProgress
    },
    // 参考软件清册：扩展名、空文件与 32 MiB 上限在提交前校验
    referenceError () {
      return this.session.reference
        ? checkFile(this.session.reference, LIMITS.referenceFile, '参考软件清册')
        : ''
    },
    pageRows () {
      const pages = this.session.pages || {}
      return Object.keys(pages)
        .filter(role => pages[role] && (pages[role].pages || pages[role].rows))
        .map(role => ({ role, pages: pages[role].pages || 0, rows: pages[role].rows || 0 }))
    }
  },
  created () {
    this.uploadOnce = createUploadCache(file => api.uploadReference(file))
    this.pollTimer = null
    this.pollFailures = 0
  },
  beforeDestroy () {
    // 切到另一个窗口或关闭：之后不再应用任何异步结果，轮询一并停止
    this.alive = false
    this.stopPolling()
  },
  methods: {
    statusText,
    statusType,
    roleText,
    errorText,
    // ---------------------------------------------------------------- 校验
    requiredText (label) {
      const invalid = INVALID_CHARS
      return [{
        validator: (rule, value, callback) => {
          const t = (value || '').trim()
          if (!t) return callback(new Error('请填写' + label))
          if (t.length > 64) return callback(new Error(label + '不超过 64 个字符'))
          if (invalid.test(t) || t === '.' || t === '..') {
            return callback(new Error(label + '不能包含 < > : " / \\ | ? * 等字符'))
          }
          callback()
        },
        trigger: ['blur', 'change']
      }]
    },
    validate () {
      return this.$refs.form.validate().then(() => true, () => false)
    },
    // 表单参数（eff 保持文本）；参考软件清册的 file_id 由提交流程补为 previous_software_id
    buildPayload () {
      const form = this.session.form
      const payload = {
        query_model: form.query_model.trim(),
        file_no: form.file_no.trim(),
        version: form.version.trim(),
        msn: form.msn.trim(),
        include_disposal: !!form.include_disposal
      }
      if (form.eff) payload.eff = String(form.eff).trim()
      if (form.config_as_of) payload.config_as_of = form.config_as_of
      // 未填时不传；填写时须为非负整数（0 是有效值）
      if (String(form.software_no_device_count == null ? '' : form.software_no_device_count).trim() !== '') {
        payload.software_no_device_count = Number(String(form.software_no_device_count).trim())
      }
      return payload
    },
    // 已结束的任务再点“重新生成”是一轮新请求（否则会拿回原来的失败/已完成任务）
    renewForNewRound () {
      if (!this.isFinal) return
      this.session.idempotency.renew()
      Object.assign(this.session, {
        jobId: null, status: '', phase: '', pages: {}, issues: [], rows: null, error: null, lost: false
      })
    },
    /** 结果未知的错误（超时、断网、网关 5xx）：服务端可能已创建任务，重试必须用原键。 */
    unknownOutcome (error) {
      return !!(error && (error.unknownOutcome || error.kind === 'NETWORK' || error.kind === 'SERVER'))
    },
    // ---------------------------------------------------------------- 提交
    async onSubmit () {
      // 加锁要在任何 await 之前：连点产生的第二次提交在第一次仍在进行时直接返回
      if (this.session.submitting || this.submittingFlag) return
      this.submittingFlag = true
      this.session.submitting = true
      try {
        if (this.referenceError) {
          this.session.submitError = this.referenceError
          return
        }
        if (!(await this.validate())) return
        await this.submit()
      } finally {
        this.submittingFlag = false
        this.session.submitting = false
      }
    },
    async submit () {
      const reference = this.session.reference
      this.session.submitError = null
      this.stopPolling()
      this.download = null // 上一轮的结果文件不再对应当前任务
      this.renewForNewRound()
      // 参数与文件在任何异步操作前固定：之后界面上的改动不影响本次请求
      const payload = this.buildPayload()
      const key = this.session.idempotency.keyFor([payload, reference])
      try {
        // 同一文件的 file_id 只上传一次（超时重试仍带同一个），更换文件才重新上传
        let referenceId = null
        if (reference) {
          const uploaded = await this.uploadOnce(reference)
          if (!this.alive || !uploaded.ok) {
            // 上传失败：明确未创建任务，换新键
            if (this.alive) this.session.submitError = uploaded.message || '参考软件清册上传失败'
            this.session.idempotency.renew()
            return
          }
          referenceId = uploaded.data.file_id
        }
        if (!this.alive) return
        const request = referenceId ? Object.assign({}, payload, { previous_software_id: referenceId }) : payload
        const result = await api.submitJob(request, key)
        if (!this.alive) return
        if (!result.ok) {
          this.handleSubmitError(result)
          return
        }
        this.applyState(result.data)
        this.startPolling()
      } catch (error) {
        this.session.submitError = (error && error.message) || '提交失败'
        this.session.idempotency.renew()
      }
    },
    handleSubmitError (result) {
      this.session.submitError = result.message || '提交失败'
      if (this.unknownOutcome(result)) {
        // 请求可能已到达服务端：沿用原键重试只会拿回同一任务
        this.session.submitError = result.message + '；请再次点击“提交”，将复用原请求，不会重复创建任务'
      } else {
        // 明确未创建（校验失败等）：换新键，下次提交作为新一轮
        this.session.idempotency.renew()
      }
    },
    async onContinue () {
      const result = await api.continueJob(this.session.jobId)
      if (!this.alive) return
      if (!result.ok) return // 错误由窗口内联显示；保留待确认状态，可再次点击
      this.applyState(result.data)
      this.session.lost = false
      this.startPolling()
    },
    // ---------------------------------------------------------------- 下载
    async onDownload () {
      const result = await api.downloadJob(this.session.jobId)
      if (!this.alive) return
      if (!result.ok) {
        if (result.httpStatus === 409) this.startPolling() // 服务端状态与本页不一致：重新查询
        return
      }
      this.download = this.saveBlob(result.data, result.filename || '单机清册.zip')
    },
    saveBlob (blob, filename) {
      if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return null
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename || 'download'
      link.rel = 'noopener'
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      return { name: filename || 'download', url }
    },
    // ---------------------------------------------------------------- 轮询
    applyState (state) {
      Object.assign(this.session, {
        jobId: state.job_id || this.session.jobId,
        status: state.status || this.session.status,
        phase: state.phase || '',
        pages: state.pages || {},
        issues: state.issues || [],
        rows: state.rows || null,
        error: state.error || null,
        lost: false
      })
    },
    startPolling () {
      this.stopPolling()
      this.pollFailures = 0
      this.tick()
    },
    resume () {
      this.session.lost = false
      this.startPolling()
    },
    stopPolling () {
      if (this.pollTimer) {
        clearTimeout(this.pollTimer)
        this.pollTimer = null
      }
    },
    schedulePolling (ms) {
      this.stopPolling()
      this.pollTimer = setTimeout(() => {
        this.pollTimer = null
        this.tick()
      }, ms)
    },
    async tick () {
      if (!this.alive || !this.session.jobId) return
      try {
        const result = await api.getJob(this.session.jobId)
        if (!this.alive) return
        if (!result.ok) {
          this.session.lost = true
          this.pollFailures += 1
          if (result.httpStatus === 404 || result.httpStatus === 422) {
            this.stopPolling()
            this.session.submitError = '任务不存在，请重新提交'
          } else {
            // 查询失败（断网、5xx）退避重试：不清除任务、不停止轮询
            this.schedulePolling(Math.min(2000 * Math.pow(2, this.pollFailures - 1), 15000))
          }
          return
        }
        this.pollFailures = 0
        const state = result.data
        this.applyState(state)
        const status = state.status || ''
        if (status === 'queued') this.schedulePolling(2000)
        else if (status === 'running') this.schedulePolling(2000)
        else if (status === 'waiting') this.schedulePolling(5000)
        else {
          this.stopPolling()
          if (status === 'succeeded') this.$message.success('清册生成完成')
        }
      } catch (error) {
        if (!this.alive) return
        this.session.lost = true
        this.pollFailures += 1
        this.schedulePolling(Math.min(2000 * Math.pow(2, this.pollFailures - 1), 15000))
      }
    },
    // ---------------------------------------------------------------- 窗口
    onClose () {
      // 关闭窗口停止前端轮询；任务在后台继续，任务 ID 保留（重开时按原任务继续查询）
      this.stopPolling()
    }
  }
}
</script>

<style scoped>
.switch-line {
  margin-bottom: 12px;
}
.primary-link {
  padding: 0;
}
.tip {
  margin-left: 10px;
  color: #909399;
  font-size: 12px;
}
.toolbar {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 4px;
}
.block {
  margin-top: 12px;
}
.result {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid #ebeef5;
}
.result-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.label {
  color: #606266;
}
.phase {
  color: #409eff;
}
.id {
  margin-left: auto;
  color: #909399;
  font-size: 12px;
}
.pages,
.rows {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-top: 10px;
  color: #606266;
  font-size: 13px;
}
.download-ready {
  margin-top: 10px;
  font-size: 12px;
  color: #909399;
}
.download-ready a {
  margin-left: 6px;
  color: #409eff;
}
</style>
