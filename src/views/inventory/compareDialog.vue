<template>
  <el-dialog
    :visible="visible"
    title="清册差异比对"
    width="820px"
    top="6vh"
    append-to-body
    :close-on-click-modal="false"
    :before-close="requestClose"
  >
    <el-form ref="form" :model="session" label-width="92px" :disabled="locked" class="compare-form">
      <el-form-item label="清册类型" prop="type" :rules="typeRules">
        <el-radio-group v-model="session.type" @change="onInputChanged">
          <el-radio v-for="item in TYPES" :key="item.value" :label="item.value">{{ item.label }}</el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="上一版清册" prop="previous" :rules="previousRules">
        <file-picker
          v-model="session.previous"
          role="上一版清册"
          kind="compare-previous"
          :limit="LIMITS.comparisonFile"
          @change="onInputChanged"
        />
      </el-form-item>

      <el-form-item label="本次清册" prop="current" :rules="currentRules">
        <file-picker
          v-model="session.current"
          role="本次清册"
          kind="compare-current"
          :limit="LIMITS.comparisonFile"
          @change="onInputChanged"
        />
      </el-form-item>
    </el-form>

    <el-alert v-if="sameNameNotice" class="block" type="info" :closable="false" show-icon :title="sameNameNotice" />

    <div class="toolbar">
      <el-button size="small" @click="$emit('switch', 'generate')">返回生成清册</el-button>
      <el-button v-if="session.lost && !inProgress && session.comparisonId" size="small" @click="resume">继续查询</el-button>
      <el-button type="primary" size="small" :loading="session.submitting" :disabled="locked" @click="onSubmit">
        {{ startLabel }}
      </el-button>
      <el-button v-if="session.status === 'succeeded'" size="small" type="success" plain @click="onDownload">下载比对报告</el-button>
    </div>

    <el-alert v-if="session.submitError" class="block" type="error" :closable="false" show-icon :title="session.submitError" />
    <el-alert
      v-if="session.lost"
      class="block"
      type="warning"
      :closable="false"
      show-icon
      title="状态查询暂时失败，任务仍在处理；可稍后继续查询原任务。"
    />

    <div v-if="session.comparisonId" class="result">
      <div class="result-head">
        <span class="label">任务状态</span>
        <el-tag size="small" :type="statusType(session.status)">{{ statusText(session.status) }}</el-tag>
        <span v-if="session.phase" class="phase">{{ session.phase }}</span>
        <!-- 服务端认定的清册类型：与所选类型对照，避免类型选错却看不出来 -->
        <el-tag v-if="session.typeLabel" size="small" type="info">清册类型 {{ session.typeLabel }}</el-tag>
        <span class="id" :title="session.comparisonId">任务标识 {{ session.comparisonId }}</span>
      </div>

      <template v-if="session.status === 'succeeded' && session.counts">
        <!-- 差异卡文案随类型变化；零组件另有第 4 张“数量变化”卡（quantity 不参与无差异判定） -->
        <div class="counts" :class="{ 'counts-four': showQuantity }">
          <div class="count">
            <span class="number">{{ session.counts.difference || 0 }}</span>
            <span class="caption">{{ differenceCaption }}</span>
          </div>
          <div class="count">
            <span class="number">{{ session.counts.only_previous || 0 }}</span>
            <span class="caption">仅上一版存在</span>
          </div>
          <div class="count">
            <span class="number">{{ session.counts.only_current || 0 }}</span>
            <span class="caption">仅本次存在</span>
          </div>
          <div v-if="showQuantity" class="count">
            <span class="number">{{ session.counts.quantity || 0 }}</span>
            <span class="caption">数量变化</span>
          </div>
        </div>
        <el-alert v-if="noDifference" class="block" type="success" :closable="false" show-icon title="无差异" />
        <div v-if="session.notes.length" class="notes">
          <span class="label">复核提示</span>
          <ul>
            <li v-for="(note, index) in session.notes" :key="index">{{ note }}</li>
          </ul>
        </div>
        <div v-if="session.reportName" class="report">报告：{{ session.reportName }}</div>
      </template>

      <el-alert
        v-if="session.status === 'failed' && session.error"
        class="block"
        type="error"
        :closable="false"
        show-icon
        :title="errorText(session.error)"
        :description="failedHint"
      />
      <div v-if="session.status === 'failed'" class="retry-tip">可在上方更换文件后重新提交。</div>
    </div>

    <div v-if="download && session.status === 'succeeded'" class="download-ready">
      已生成文件：{{ download.name }}
      <a :href="download.url" :download="download.name">若未自动保存，请点击这里</a>
    </div>

    <div slot="footer">
      <el-button size="small" @click="requestClose">关闭</el-button>
    </div>
  </el-dialog>
</template>

<script>
// 清册差异比对窗口：接入 8848 比对链路（multipart 提交、幂等键、三项计数、报告下载）。
// 幂等键在页面会话里：窗口切走/关闭重开后，同一组文件重试仍是原请求；
// 终态后再点“重新比对”是对同一组文件发起新一轮，必须换新键（否则服务端返回旧任务）。
import FilePicker from './components/FilePicker'
import api from '@/api/inventory/inventoryClient'
import { checkFile, errorText, FAILED_STAGE, statusText, statusType } from '@/api/inventory/statusText'

const LIMITS = { comparisonFile: 64 * 1024 * 1024 }

// 清册类型：后端已开放四种（设计模块 / 机载设备 / 机载软件 / 零组件），value 即 comparison_type
const COMPARISON_TYPES = [
  { value: 'module', label: '设计模块（附件 1）' },
  { value: 'device', label: '机载设备（附件 2）' },
  { value: 'software', label: '机载软件（附件 3）' },
  { value: 'component', label: '零组件（附件 4）' }
]

// 差异卡文案：设计模块含换号，设备/软件只统计换版，
// 零组件的 difference = 换版 + 数量变化 + 双变化行，纯数量变化时也会非零
const DIFFERENCE_CAPTION = {
  module: '换版或换号',
  device: '换版',
  software: '换版',
  component: '换版或数量变化'
}

export default {
  name: 'InventoryCompareDialog',
  components: { FilePicker },
  props: {
    visible: { type: Boolean, default: false },
    // 页面级会话（文件、任务 ID、计数、幂等键），窗口关闭后仍保留
    session: { type: Object, required: true }
  },
  data () {
    return {
      LIMITS,
      TYPES: COMPARISON_TYPES,
      download: null,
      submittingFlag: false,
      // 页面卸载后不再处理请求结果。窗口隐藏时仍保留提交返回的任务 ID。
      alive: true
    }
  },
  computed: {
    inProgress () {
      return ['queued', 'running'].includes(this.session.status)
    },
    isFinal () {
      return ['succeeded', 'failed'].includes(this.session.status)
    },
    // 提交中与任务进行中锁定类型和文件；失败或完成后可修改文件重新提交
    locked () {
      return this.session.submitting || this.inProgress
    },
    // 已结束时按钮为“重新比对”；文件未变时也一样（提交会以新任务重新比较这对文件）
    startLabel () {
      return this.isFinal ? '重新比对' : '开始比对'
    },
    noDifference () {
      const counts = this.session.counts || {}
      return !counts.difference && !counts.only_previous && !counts.only_current
    },
    // 服务端回了 type 用服务端的，未回时退回所选类型（老响应没有 type 字段）
    effectiveType () {
      return this.session.actualType || this.session.type
    },
    differenceCaption () {
      return DIFFERENCE_CAPTION[this.effectiveType] || '换版或换号'
    },
    // 零组件才有数量比较：额外显示第 4 张“数量变化”卡
    showQuantity () {
      return this.effectiveType === 'component'
    },
    failedHint () {
      const stage = (this.session.error || {}).stage
      return FAILED_STAGE[stage] || ''
    },
    sameNameNotice () {
      const { previous, current } = this.session
      if (!previous || !current) return ''
      // 允许同一份内容（结果为无差异），仅提示避免选错
      return previous.name === current.name && previous.size === current.size
        ? '上一版与本次选择了同名同大小的文件，请确认没有选错；确属同一版本时结果应为无差异。'
        : ''
    }
  },
  watch: {
    visible: {
      immediate: true,
      handler (visible) {
        if (!visible) {
          this.stopPolling()
        } else if (this.inProgress && !this.session.submitting) {
          this.startPolling()
        }
      }
    }
  },
  beforeDestroy () {
    this.alive = false
    this.stopPolling()
  },
  methods: {
    statusText,
    statusType,
    errorText,
    // ---------------------------------------------------------------- 校验
    validate () {
      return this.$refs.form.validate().then(() => true, () => false)
    },
    onInputChanged () {
      if (this.$refs.form) this.$refs.form.clearValidate()
    },
    // ---------------------------------------------------------------- 提交
    async onSubmit () {
      // 加锁要在任何 await 之前：连点产生的第二次提交在第一次仍在进行时直接返回
      if (this.session.submitting || this.submittingFlag) return
      this.submittingFlag = true
      this.session.submitting = true
      try {
        if (!(await this.validate())) return
        await this.submit()
      } finally {
        this.submittingFlag = false
        this.session.submitting = false
      }
    },
    async submit () {
      const { type, previous, current } = this.session
      this.session.submitError = null
      this.stopPolling()
      this.download = null // 上一轮的报告不再对应当前任务
      // 已明确结束（成功/失败）后再提交，是对这组文件发起新一轮：换新键，否则会拿回原来的任务
      if (this.isFinal) {
        this.session.idempotency.renew()
        Object.assign(this.session, {
          comparisonId: null,
          status: '',
          phase: '',
          actualType: '',
          typeLabel: '',
          counts: null,
          notes: [],
          reportName: '',
          error: null,
          lost: false
        })
      }
      // 同一类型、同一对文件的重试复用原键：超时/断网后再次点击仍只创建一个任务
      const key = this.session.idempotency.keyFor([type, previous, current])
      try {
        const result = await api.submitComparison(type, previous, current, key)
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
      if (result.unknownOutcome) {
        // 请求可能已到达服务端：沿用原键重试只会拿回同一任务
        this.session.submitError = result.message + '；请再次点击“开始比对”，将复用原请求，不会重复创建任务'
      } else {
        // 409（同键另一组文件）、422 校验等：明确没有创建任务，换新键
        this.session.idempotency.renew()
      }
    },
    // ---------------------------------------------------------------- 下载
    async onDownload () {
      const result = await api.downloadComparison(this.session.comparisonId)
      if (!this.alive) return
      if (!result.ok) {
        if (result.httpStatus === 409) {
          this.startPolling() // 服务端状态与本页不一致：重新查询
        } else {
          this.$message.error(result.message || '下载比对报告失败')
        }
        return
      }
      this.download = this.saveBlob(result.data, this.session.reportName || result.filename || '清册差异比较报告.xlsx')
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
        comparisonId: state.comparison_id,
        status: state.status || this.session.status,
        phase: state.phase || '',
        // 服务端认定的类型与中文名（提交响应与每次轮询都带；老响应没有时保留上一次的值）
        actualType: state.type || this.session.actualType,
        typeLabel: state.type_label || this.session.typeLabel,
        counts: state.counts || this.session.counts,
        notes: state.notes || [],
        reportName: state.report_name || '',
        error: state.error || null,
        lost: false
      })
    },
    startPolling () {
      this.stopPolling()
      if (!this.alive || !this.visible || !this.session.comparisonId) return
      this.pollFailures = 0
      this.tick(this.pollRun)
    },
    resume () {
      this.session.lost = false
      this.startPolling()
    },
    stopPolling () {
      this.pollRun = (this.pollRun || 0) + 1
      if (this.pollTimer) {
        clearTimeout(this.pollTimer)
        this.pollTimer = null
      }
    },
    schedulePolling (ms, run) {
      this.pollTimer = setTimeout(() => {
        if (!this.isCurrentPoll(run)) return
        this.pollTimer = null
        this.tick(run)
      }, ms)
    },
    isCurrentPoll (run) {
      return this.alive && this.visible && this.pollRun === run
    },
    async tick (run) {
      if (!this.isCurrentPoll(run)) return
      try {
        const result = await api.getComparison(this.session.comparisonId)
        if (!this.isCurrentPoll(run)) return
        if (!result.ok) {
          this.session.lost = true
          this.pollFailures += 1
          if (result.httpStatus === 404 || result.httpStatus === 422) {
            this.stopPolling()
            this.session.submitError = '比较任务不存在，请重新比对'
          } else {
            // 查询失败（断网、5xx）退避重试：不清除任务、不停止轮询
            this.schedulePolling(Math.min(2000 * Math.pow(2, this.pollFailures - 1), 15000), run)
          }
          return
        }
        this.pollFailures = 0
        const state = result.data
        this.applyState(state)
        const status = state.status || ''
        if (status === 'queued' || status === 'running') this.schedulePolling(2000, run)
        else {
          this.stopPolling()
          if (status === 'succeeded') this.$message.success('比对完成')
        }
      } catch (error) {
        if (!this.isCurrentPoll(run)) return
        this.session.lost = true
        this.pollFailures += 1
        this.schedulePolling(Math.min(2000 * Math.pow(2, this.pollFailures - 1), 15000), run)
      }
    },
    // ---------------------------------------------------------------- 窗口
    requestClose () {
      // 由父页面确认后改变 visible。取消关闭时继续显示窗口和查询任务。
      this.$emit('update:visible', false)
    }
  }
}
</script>

<style scoped>
.compare-form {
  margin-top: 4px;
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
.counts {
  display: grid;
  display: -ms-grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin: 14px 0;
}
/* 零组件：4 张卡先按 2x2 排，窗口够宽再排成 4 列，避免窄窗口挤成一列溢出 */
.counts-four {
  grid-template-columns: repeat(2, 1fr);
}
@media (min-width: 720px) {
  .counts-four {
    grid-template-columns: repeat(4, 1fr);
  }
}
.count {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 12px 0;
  border: 1px solid #ebeef5;
  border-radius: 6px;
  background: #f5f7fa;
}
.count .number {
  font-size: 26px;
  font-weight: 600;
  color: #409eff;
}
.count .caption {
  color: #606266;
  font-size: 13px;
}
.notes {
  margin-top: 8px;
  color: #606266;
}
.notes ul {
  margin: 6px 0 0;
  padding-left: 20px;
  max-height: 150px;
  overflow: auto;
}
.report,
.retry-tip {
  margin-top: 8px;
  color: #909399;
  font-size: 12px;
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
