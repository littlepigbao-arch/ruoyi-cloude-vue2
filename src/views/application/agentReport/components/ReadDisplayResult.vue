<template>
  <div class="read-display-result">
    <chart-card v-if="result.chartOption" :option="result.chartOption" height="280px" />
    <template v-else-if="grid">
      <p class="read-meta">{{ result.formulas ? '公式' : '值' }} {{ result.a1 || '' }} · {{ grid.length }} 行，{{ columnCount }} 列<span v-if="grid.length > 8 || columnCount > 16">（仅预览前 8 行、16 列）</span></p>
      <div class="read-grid"><table><tr v-for="(row, i) in grid.slice(0, 8)" :key="i"><td v-for="(cell, j) in row.slice(0, 16)" :key="j">{{ cellText(cell) }}</td></tr></table></div>
    </template>
    <template v-else-if="Object.prototype.hasOwnProperty.call(result, 'selection')">
      <div class="read-pills">
        <span class="read-pill">{{ result.capturedAtStart ? '启动时选区' : '当前选区' }}：<code>{{ result.selection && result.selection.a1 || '(无)' }}</code></span>
        <span v-if="result.activeCell" class="read-pill">活动单元格：<code>{{ result.activeCell.a1 }}</code></span>
      </div>
    </template>
    <template v-else-if="Array.isArray(result.merges)">
      <p class="read-meta">合并区域 {{ result.merges.length }} 个：{{ result.merges.slice(0, 20).map(m => m.a1 || '(无坐标)').join('、') || '(无)' }}<span v-if="result.merges.length > 20">（仅显示前 20 个）</span></p>
    </template>
    <template v-else-if="typeof result.hasFilter === 'boolean'">
      <p class="read-meta">{{ result.hasFilter ? '筛选范围：' + (result.range || '(未知)') : '未设置筛选' }}</p>
      <template v-if="result.hasFilter">
        <p class="read-meta">筛选条件 {{ (result.columns || []).length }} 列</p>
        <pre v-for="(column, i) in (result.columns || []).slice(0, 20)" :key="i" class="read-code">第 {{ column.column + 1 }} 列：{{ JSON.stringify(column.criteria) }}</pre>
        <p v-if="(result.columns || []).length > 20" class="read-meta">仅显示前 20 列条件。</p>
        <p class="read-meta">被筛选隐藏的行（共 {{ (result.filteredOutRows || []).length }} 行）：{{ (result.filteredOutRows || []).slice(0, 50).map(row => row + 1).join('、') || '(无)' }}<span v-if="(result.filteredOutRows || []).length > 50">（仅显示前 50 行）</span></p>
      </template>
    </template>
  </div>
</template>
<script>
import ChartCard from './ChartCard.vue'
export default {
  name: 'ReadDisplayResult',
  components: { ChartCard },
  props: { result: { type: Object, required: true } },
  computed: {
    grid() { return Array.isArray(this.result.values) ? this.result.values : Array.isArray(this.result.formulas) ? this.result.formulas : null },
    columnCount() { return this.grid ? this.grid.reduce((max, row) => Math.max(max, row.length), 0) : 0 }
  },
  methods: { cellText(value) { return value == null ? '' : String(value) } }
}
</script>
<style scoped>
.read-display-result { min-width: 0; width: 100%; font-size: 12px; color: #374151; }
.read-display-result p { margin: 4px 0; }
.read-meta { font-size: 11.5px; color: #4b5563; }
.read-pills { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
.read-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; background: #f3f4f6; color: #374151; font-size: 11.5px; }
.read-pill code { font-family: Consolas, Monaco, monospace; color: #1d4ed8; }
.read-grid { max-width: 100%; max-height: 220px; overflow: auto; border: 1px solid #e5e7eb; border-radius: 6px; background: #ffffff; }
.read-grid table { border-collapse: collapse; width: 100%; }
.read-grid tr:nth-child(even) td { background: #f9fafb; }
.read-grid td { border-bottom: 1px solid #f1f5f9; border-right: 1px solid #f1f5f9; padding: 4px 7px; font-size: 11px; white-space: pre-wrap; min-width: 34px; font-variant-numeric: tabular-nums; }
.read-code { margin: 4px 0; padding: 5px 8px; border-radius: 6px; background: #f8fafc; border: 1px solid #e5e7eb; font-family: Consolas, Monaco, monospace; font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
