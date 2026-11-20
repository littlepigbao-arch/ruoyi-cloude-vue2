<template>
  <div class="file-picker">
    <!-- 原生文件框透明覆盖在按钮上：点击区域一致，自动化/验收脚本也能直接给 input 设置文件 -->
    <span class="pick">
      <el-button size="small" :disabled="disabled">{{ value ? '替换文件' : '选择文件' }}</el-button>
      <input
        ref="input"
        type="file"
        class="native"
        :data-kind="kind"
        :aria-label="role"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        :disabled="disabled"
        @click="onPickClick"
        @change="onChange"
      >
    </span>
    <span v-if="value" class="file-name" :title="value.name">
      {{ value.name }}
      <span class="size">{{ formatSize(value.size) }}</span>
    </span>
    <span v-else class="placeholder">未选择（仅支持 .xlsx）</span>
    <el-button v-if="value" type="text" class="danger-link" :disabled="disabled" @click="clear">移除</el-button>
    <span v-if="error" class="error">{{ error }}</span>
  </div>
</template>

<script>
import { formatSize } from '@/api/inventory/statusText'

export default {
  name: 'InventoryFilePicker',
  props: {
    value: { type: Object, default: null },
    role: { type: String, default: '文件' },
    // 文件框标识：页面文件框多于一个时便于定位
    kind: { type: String, default: 'file' },
    limit: { type: Number, required: true },
    disabled: { type: Boolean, default: false }
  },
  data () {
    return { error: '' }
  },
  methods: {
    formatSize,
    onPickClick () {
      // 允许重复选择同一文件：先清空，change 才会再次触发
      if (this.$refs.input) this.$refs.input.value = ''
    },
    onChange (event) {
      const file = (event.target.files && event.target.files[0]) || null
      if (!file) return
      if (!/\.xlsx$/i.test(file.name || '')) {
        this.error = `${this.role}须为 .xlsx 成品清册`
      } else if (file.size > this.limit) {
        this.error = `${this.role}超过 ${Math.floor(this.limit / 1024 / 1024)} MiB，请换一份文件`
      } else {
        this.error = ''
      }
      this.$emit('input', file)
      this.$emit('change')
    },
    clear () {
      this.error = ''
      this.$emit('input', null)
      this.$emit('change')
    }
  }
}
</script>

<style scoped>
.file-picker {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  width: 100%;
}
.pick {
  position: relative;
  display: inline-block;
}
.native {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.native:disabled {
  cursor: not-allowed;
}
.file-name {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #606266;
}
.file-name .size {
  margin-left: 6px;
  color: #909399;
  font-size: 12px;
}
.placeholder {
  color: #c0c4cc;
  font-size: 13px;
}
.danger-link {
  color: #f56c6c;
}
.error {
  width: 100%;
  color: #f56c6c;
  font-size: 12px;
  line-height: 18px;
}
</style>
