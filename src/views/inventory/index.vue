<template>
  <div class="app-container">
    <!-- 承载页面的操作区：唯一的「单机清册」入口。两个窗口互斥，同一时刻只显示一个；
         表单、文件、任务 ID 与幂等键保存在页面会话里，关闭后同页重开可恢复 -->
    <el-card shadow="never" class="inventory-card">
      <div slot="header" class="inventory-card-header">
        <span>单机清册</span>
      </div>
      <div class="inventory-toolbar">
        <span class="hint">
          从生成窗口提交归档参数生成清册 ZIP；从比对窗口选择类型，上传两份同类型成品（附件 1～4）生成差异比较报告。
        </span>
        <el-button type="primary" size="small" :disabled="false" @click="openEntry">单机清册</el-button>
      </div>
    </el-card>

    <generate-dialog
      :visible="entryVisible && dialog === 'generate'"
      :session="generate"
      @update:visible="value => !value && close()"
      @switch="switchTo"
    />
    <compare-dialog
      :visible="entryVisible && dialog === 'compare'"
      :session="compare"
      @update:visible="value => !value && close()"
      @switch="switchTo"
    />
  </div>
</template>

<script>
// 清册工作台（sys_menu 菜单页，component: inventory/index）。
// 两个窗口的会话各存一份：任务进行中关闭窗口会确认一次，任务 ID 保留，重开后继续查询原任务。
import GenerateDialog from './generateDialog'
import CompareDialog from './compareDialog'
import { createKeyStore } from '@/api/inventory/idempotency'

function newGenerateSession () {
  return {
    form: {
      query_model: 'C919-700',
      file_no: '',
      version: '',
      msn: '',
      eff: '',
      include_disposal: false,
      config_as_of: '',
      software_no_device_count: ''
    },
    // 提交那一刻的参数：任务在跑时表单被锁定，界面与任务参数保持一致
    snapshot: null,
    reference: null,
    jobId: null,
    status: '',
    phase: '',
    pages: {},
    issues: [],
    rows: null,
    error: null,
    submitting: false,
    lost: false,
    submitError: null,
    idempotency: createKeyStore()
  }
}

function newCompareSession () {
  return {
    type: 'module',
    // 服务端认定的类型与中文名（状态响应的 type / type_label）：结果区按它显示。
    // 必须在建会话时声明，Vue 2 才能对后写入的值做响应式更新（直接用 Object.assign 新增属性不会触发视图）
    actualType: '',
    typeLabel: '',
    previous: null,
    current: null,
    comparisonId: null,
    status: '',
    phase: '',
    counts: null,
    notes: [],
    reportName: '',
    error: null,
    submitting: false,
    lost: false,
    submitError: null,
    idempotency: createKeyStore()
  }
}

export default {
  name: 'InventoryWorkbench',
  components: { GenerateDialog, CompareDialog },
  data () {
    return {
      entryVisible: false,
      // 当前显示的窗口；重开入口时回到上次所在的窗口
      dialog: 'generate',
      lastDialog: 'generate',
      generate: newGenerateSession(),
      compare: newCompareSession()
    }
  },
  methods: {
    openEntry () {
      this.dialog = this.lastDialog
      this.entryVisible = true
    },
    switchTo (name) {
      if (name === this.dialog) return
      // 隐藏的窗口停止轮询（组件 beforeDestroy）；任务在 8848 后台继续，任务 ID 保留，切回按原 ID 继续
      this.dialog = name
      this.lastDialog = name
    },
    working (name) {
      const session = name === 'generate' ? this.generate : this.compare
      if (name === 'generate') {
        return session.submitting || ['queued', 'running', 'waiting'].includes(session.status)
      }
      return session.submitting || ['queued', 'running'].includes(session.status)
    },
    async close () {
      // 有进行中的任务时确认一次，避免误关；即使关闭，任务仍在后台继续
      if (this.working(this.dialog)) {
        try {
          await this.$confirm('任务仍在后台处理，关闭窗口后可在同一页面重新打开继续查看。', '关闭窗口', {
            type: 'warning',
            confirmButtonText: '关闭',
            cancelButtonText: '继续查看'
          })
        } catch (e) {
          return
        }
      }
      this.entryVisible = false
    }
  }
}
</script>

<style scoped>
.inventory-card-header {
  font-weight: 600;
}
.inventory-toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
}
.hint {
  color: #909399;
  font-size: 13px;
  flex: 1;
}
</style>
