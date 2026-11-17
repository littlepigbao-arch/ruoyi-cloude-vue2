<template>
  <div>
    <div v-for="(item, ii) in items" :key="'vi' + ii" class="cmp-value-item">
      <div class="cmp-block-meta">
        <el-tag size="mini" :type="blockTypeTag(item.type)">{{ blockTypeLabel(item.type) }}</el-tag>
        <span class="cmp-source-chip">section: {{ item.sectionId }}</span>
        <span class="cmp-source-chip">block: {{ item.blockId }}</span>
        <span class="cmp-source-chip">page: {{ item.page }}</span>
        <!-- 复核 P2-3：保存值/预览都必须能回到不可变原 PDF 的对应页码 -->
        <el-button
          v-if="item.page"
          type="text"
          size="mini"
          @click="$emit('locate-source', { page: item.page, blockId: item.blockId, sectionId: item.sectionId })"
        >查看原文第 {{ item.page }} 页</el-button>
      </div>
      <p v-if="item.type === 'text'" class="cmp-text">{{ item.text }}</p>
      <el-table
        v-else-if="item.type === 'table'"
        :data="tableRows(item.rows)"
        size="mini"
        border
        class="cmp-table"
      >
        <el-table-column v-for="ci in tableColCount(item.rows)" :key="ci" :label="'列' + ci">
          <template slot-scope="scope">{{ scope.row[ci - 1] }}</template>
        </el-table-column>
      </el-table>
      <div v-else-if="item.type === 'image'" class="cmp-image">
        <img v-if="imageUrl(item.assetId)" :src="imageUrl(item.assetId)" alt="属性图片" />
        <span v-else class="cmp-vi-muted">图片不可回查或加载中…</span>
      </div>
    </div>
  </div>
</template>

<script>
// 属性值条目渲染（只读）：正文/表格行/图片 + sectionId/blockId/page 定位 chips。
// 预览与历史版本共用；图片 URL 由调用方按各自契约加载后传入
// （预览 = getResultAsset 按预览身份、历史 = getPropertyValueAsset 按保存版本），
// 本组件不发起任何网络请求；来源回查通过 locate-source 事件交由父页处理。
export default {
  name: 'CmpValueItemsView',
  // locate-source：把来源定位（页码/块/章节）交给父页打开原 PDF，本组件不自行加载
  emits: ['locate-source'],
  props: {
    items: { type: Array, default: function () { return [] } },
    imageUrls: { type: Object, default: function () { return {} } }
  },
  methods: {
    blockTypeLabel (type) {
      return { text: '正文', table: '表格', image: '图片' }[type] || type
    },
    blockTypeTag (type) {
      return { text: 'info', table: 'primary', image: 'success' }[type] || 'info'
    },
    tableRows (rows) {
      return Array.isArray(rows) ? rows : []
    },
    tableColCount (rows) {
      if (!Array.isArray(rows)) return 0
      let max = 0
      for (const r of rows) {
        if (Array.isArray(r) && r.length > max) max = r.length
      }
      return max
    },
    imageUrl (assetId) {
      return (assetId && this.imageUrls[assetId]) || ''
    }
  }
}
</script>

<style scoped>
.cmp-block-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
.cmp-source-chip { font-size: 12px; color: #606266; background: #f4f4f5; border-radius: 3px; padding: 1px 6px; }
.cmp-text { margin: 4px 0; white-space: pre-wrap; }
.cmp-table { margin-top: 4px; }
.cmp-image img { max-width: 100%; border: 1px solid #ebeef5; }
.cmp-vi-muted { color: #909399; font-size: 12px; }
.cmp-value-item { border-bottom: 1px dashed #ebeef5; padding: 6px 0; }
</style>
