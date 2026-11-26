<template>
  <div class="fw-block-list">
    <div v-if="!items.length" class="fw-muted">（无可展示内容）</div>
    <div v-for="(item, ii) in items" :key="'fwb' + ii" class="fw-block-item">
      <!-- 共享块必须注明全部来源（契约 §4.2：同块只出现一次并注明全部来源） -->
      <div v-if="item.owners && item.owners.length" class="fw-block-owners">
        <span class="fw-muted">来源：</span>
        <el-tag
          v-for="o in item.owners"
          :key="o.propertyId"
          size="mini"
          :type="o.targetKind === 'GROUP' ? 'primary' : 'info'"
          class="fw-owner-tag"
        >{{ o.labelZh || o.propertyId }}</el-tag>
        <el-tag v-if="item.direct === true" size="mini" type="success">直接关联</el-tag>
        <el-tag v-else-if="item.direct === false" size="mini" type="info">下属内容</el-tag>
      </div>
      <value-items-view :items="[item]" :image-urls="imageUrls" @locate-source="onLocate" />
    </div>
  </div>
</template>

<script>
import ValueItemsView from './ValueItemsView'

// 工作台内容块列表（FW05）：逐块渲染正文/表格/图片与全部来源。
// 块渲染复用 ValueItemsView（与预览/历史同一渲染口径）；本组件不发起任何网络请求，
// 图片 URL 由父组件按结果身份加载后经 imageUrls 传入；来源回查向上转发。
export default {
  name: 'FwBlockList',
  emits: ['locate-source'],
  components: { ValueItemsView },
  props: {
    items: { type: Array, default: function () { return [] } },
    imageUrls: { type: Object, default: function () { return {} } }
  },
  methods: {
    onLocate (locator) {
      this.$emit('locate-source', locator)
    }
  }
}
</script>

<style scoped>
.fw-block-item { padding: 6px 0; border-bottom: 1px dashed #ebeef5; }
.fw-block-owners { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-bottom: 2px; }
.fw-owner-tag { margin-right: 2px; }
.fw-muted { color: #909399; font-size: 12px; }
</style>
