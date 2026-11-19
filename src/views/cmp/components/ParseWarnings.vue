<template>
  <el-card shadow="never" class="cmp-card">
    <div slot="header" class="cmp-card-header">
      <span>解析提示 {{ total }} 条</span>
      <span class="cmp-muted cmp-warn-summary">{{ summaryText }}</span>
    </div>

    <!-- 关键失败与未知：始终醒目显示，不并入折叠明细 -->
    <el-alert
      v-for="(k, ki) in criticalList"
      :key="'crit' + ki"
      :title="k.title"
      :description="k.description"
      type="error"
      :closable="false"
      show-icon
      class="cmp-inline-alert"
    />

    <div v-if="total === 0" class="cmp-muted">无解析提示</div>

    <template v-else>
      <div class="cmp-warn-toolbar">
        <el-radio-group v-model="scope" size="mini">
          <el-radio-button label="all">全部</el-radio-button>
          <el-radio-button label="doc">文档级</el-radio-button>
          <el-radio-button label="section">章节级</el-radio-button>
        </el-radio-group>
        <el-select v-model="codeFilter" size="mini" clearable placeholder="按类型筛选" class="cmp-warn-code">
          <el-option v-for="c in codeOptions" :key="c" :label="c" :value="c" />
        </el-select>
        <el-button type="text" size="mini" @click="expanded = !expanded">
          {{ expanded ? '收起明细' : '展开明细' }}
        </el-button>
      </div>

      <div
        v-show="expanded"
        ref="detailBox"
        class="cmp-warn-detail"
        tabindex="0"
        role="region"
        aria-label="解析提示明细"
      >
        <div v-for="(g, gi) in groupedRows" :key="'g' + gi" class="cmp-warn-group">
          <div class="cmp-warn-group-head">
            <el-tag size="mini" :type="severityType(g.severity)">{{ g.code }}</el-tag>
            <span v-if="g.count > 1" class="cmp-warn-count">×{{ g.count }}</span>
            <span class="cmp-warn-msg">{{ g.message }}</span>
            <span v-if="g.page != null" class="cmp-muted">第 {{ g.page }} 页</span>
            <span v-if="g.sectionId" class="cmp-muted">{{ g.sectionId }}</span>
            <el-button
              v-if="g.page != null && locate"
              type="text"
              size="mini"
              @click="$emit('locate', { page: g.page, sectionId: g.sectionId || null, blockId: null })"
            >定位原文</el-button>
          </div>
        </div>
      </div>
    </template>
  </el-card>
</template>

<script>
// 解析提示聚合（TASK-CMP-UX-IMPORT-02 §4.3）。
//
// 规则：
//  - 同一 code + sectionId + page + message 聚合，展示出现次数，保留总数；
//  - 可筛选文档级/章节级、按类型；
//  - 明细限高可滚动（240px），键盘可聚焦；
//  - 关键失败/结果未知**不进折叠区**，始终醒目；
//  - 未识别 code 保留；字符串型（章节）与对象型（文档）告警都要能渲染，不显示 undefined；
//  - 不按"看起来不重要"批量清空，也不把有错误的标成成功。
/** 关键严重度判定：这些不是"普通提示"，必须始终可见。 */
function severityOf (code) {
  const critical = [
    'RESULT_INTEGRITY', 'RESULT_UNAVAILABLE', 'RESULT_NOT_READY',
    'PARSE_FAILED', 'RESULT_PUBLISH_FAILED', 'ASSET_MISSING', 'SUBMIT_UNKNOWN'
  ]
  if (critical.indexOf(code) >= 0) return 'critical'
  const warn = ['TABLE_REVIEW_REQUIRED', 'AMBIGUOUS_IMAGE', 'MISSING_PARENT', 'DUPLICATE_HEADING', 'TOC_SKIPPED']
  if (warn.indexOf(code) >= 0) return 'warn'
  return 'info'
}

export default {
  name: 'CmpParseWarnings',
  props: {
    // 原始 warnings 数组，元素可能是对象（文档级）或字符串（章节级）
    warnings: { type: Array, default: function () { return [] } },
    // 章节内告警：{ [sectionId]: [字符串或对象] }
    sectionWarnings: { type: Object, default: null },
    // 是否提供"定位原文"能力
    locate: { type: Boolean, default: false }
  },
  data () {
    return {
      scope: 'all',
      codeFilter: '',
      expanded: false
    }
  },
  computed: {
    /** 归一化：字符串型与对象型统一成 {code, message, sectionId, page, raw}。 */
    normalized () {
      const out = []
      const push = function (w, defaultSection) {
        if (w == null) return
        if (typeof w === 'string') {
          // 章节级告警常为纯字符串：不编造 code，保留原文
          out.push({ code: 'SECTION_WARNING', message: w, sectionId: defaultSection || null, page: null, severity: 'info', source: defaultSection ? 'section' : 'doc' })
          return
        }
        if (typeof w !== 'object') {
          out.push({ code: 'UNKNOWN_WARNING', message: String(w), sectionId: defaultSection || null, page: null, severity: 'info', source: defaultSection ? 'section' : 'doc' })
          return
        }
        const code = typeof w.code === 'string' && w.code ? w.code : 'UNKNOWN_WARNING'
        const rawMsg = w.message != null ? w.message : (w.msg != null ? w.msg : '')
        out.push({
          code: code,
          message: rawMsg === '' ? '（无描述）' : String(rawMsg),
          sectionId: w.sectionId || defaultSection || null,
          page: (typeof w.page === 'number' && isFinite(w.page)) ? w.page : null,
          severity: severityOf(code),
          source: (w.sectionId || defaultSection) ? 'section' : 'doc'
        })
      }
      ;(this.warnings || []).forEach(function (w) { push(w, null) })
      const sw = this.sectionWarnings || {}
      Object.keys(sw).forEach(function (sid) {
        ;(sw[sid] || []).forEach(function (w) { push(w, sid) })
      })
      return out
    },
    criticalList () {
      // 关键项：结果完整性/失败/未知等操作级错误，不进折叠明细
      return this.normalized.filter(function (w) { return w.severity === 'critical' })
    },
    normalRows () {
      return this.normalized.filter(function (w) { return w.severity !== 'critical' })
    },
    codeOptions () {
      const seen = {}
      const out = []
      this.normalRows.forEach(function (w) {
        if (!seen[w.code]) { seen[w.code] = true; out.push(w.code) }
      })
      return out.sort()
    },
    groupedRows () {
      const rows = this.normalRows.filter(function (w) {
        if (this.scope === 'doc' && w.source !== 'doc') return false
        if (this.scope === 'section' && w.source !== 'section') return false
        if (this.codeFilter && w.code !== this.codeFilter) return false
        return true
      }, this)
      const map = Object.create(null)
      const order = []
      rows.forEach(function (w) {
        const key = [w.code, w.sectionId || '', w.page == null ? '' : w.page, w.message].join('\u0001')
        if (!map[key]) {
          map[key] = { code: w.code, message: w.message, sectionId: w.sectionId, page: w.page, severity: w.severity, count: 0 }
          order.push(key)
        }
        map[key].count++
      })
      return order.map(function (k) { return map[k] })
    },
    total () {
      return this.normalized.length
    },
    summaryText () {
      if (this.total === 0) return ''
      const byCode = Object.create(null)
      this.normalized.forEach(function (w) { byCode[w.code] = (byCode[w.code] || 0) + 1 })
      return Object.keys(byCode).map(function (c) { return c + ' ' + byCode[c] }).join(' ｜ ')
    }
  },
  methods: {
    severityType (sev) {
      return sev === 'critical' ? 'danger' : (sev === 'warn' ? 'warning' : 'info')
    }
  }
}
</script>

<style scoped>
.cmp-warn-summary { font-size: 12px; }
.cmp-warn-toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap; }
.cmp-warn-code { width: 200px; }
.cmp-warn-detail { max-height: 240px; overflow-y: auto; border: 1px solid #ebeef5; border-radius: 4px; padding: 6px 8px; }
.cmp-warn-detail:focus { outline: 2px solid #409eff; outline-offset: 1px; }
.cmp-warn-group { padding: 3px 0; border-bottom: 1px dashed #f2f2f2; }
.cmp-warn-group:last-child { border-bottom: none; }
.cmp-warn-group-head { display: flex; align-items: center; gap: 8px; font-size: 12px; flex-wrap: wrap; }
.cmp-warn-count { color: #e6a23c; font-weight: 600; }
.cmp-warn-msg { flex: 1 1 auto; min-width: 0; }
</style>
