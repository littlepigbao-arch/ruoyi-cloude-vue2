<template>
  <el-dialog
    :visible.sync="localVisible"
    width="1080px"
    top="4vh"
    :close-on-click-modal="false"
    :before-close="handleBeforeClose"
    custom-class="cmp-transfer-dialog"
  >
    <div slot="title" class="cmp-transfer-title">
      <span class="cmp-transfer-title-main">选择文档内容</span>
      <span class="cmp-transfer-title-meta cmp-muted">
        {{ documentId }} ｜ 条目：{{ propertyLabel }} ｜ 结果版本：{{ identityLabel }}
      </span>
    </div>

    <el-alert
      v-if="!usageUsable"
      type="warning"
      :closable="false"
      show-icon
      class="cmp-inline-alert"
      title="占用状态无法核对（可能存在损坏的历史值），请刷新或联系管理员；暂不能新增内容"
    />

    <div class="cmp-transfer-body">
      <!-- 左：正文层级树 -->
      <div class="cmp-transfer-pane">
        <div class="cmp-transfer-pane-head">
          <span>可选章节</span>
          <el-input
            v-model="filterText"
            size="mini"
            placeholder="搜索章节"
            clearable
            class="cmp-transfer-search"
          />
        </div>
        <el-checkbox v-model="includeDescendants" size="mini" class="cmp-transfer-desc">
          加入时包含子章节（显式开启，默认不级联）
        </el-checkbox>
        <p v-if="pickedOwners.length" class="cmp-muted">
          所选内容已被使用：{{ pickedOwners.join('、') }}
        </p>
        <el-tree
          ref="pickTree"
          :data="treeData"
          node-key="id"
          :filter-node-method="filterNode"
          :props="{ label: 'label', children: 'children' }"
          default-expand-all
          class="cmp-transfer-tree"
          @node-click="onNodeClick"
        >
          <span slot-scope="{ data }" class="cmp-transfer-node">
            <span class="cmp-transfer-node-label">{{ data.label }}</span>
            <el-tag v-if="data.usageState === 'used'" size="mini" type="info">已使用</el-tag>
            <el-tag v-else-if="data.usageState === 'partial'" size="mini" type="warning">部分占用</el-tag>
            <el-tag v-else-if="data.usageState === 'empty'" size="mini" type="info">无直属内容</el-tag>
            <el-tag v-else-if="data.usageState === 'picked'" size="mini" type="success">已选</el-tag>
            <span class="cmp-transfer-node-count cmp-muted">{{ data.blockCount }} 块</span>
          </span>
        </el-tree>
      </div>

      <!-- 中：操作 -->
      <div class="cmp-transfer-ops">
        <el-button
          size="small"
          type="primary"
          icon="el-icon-arrow-right"
          :disabled="!canAdd"
          @click="addSelected"
        >加入</el-button>
        <el-button
          size="small"
          icon="el-icon-arrow-left"
          :disabled="draft.length === 0"
          @click="removeCurrent"
        >移回</el-button>
        <el-button size="small" :disabled="draft.length === 0" @click="clearDraft">清空</el-button>
      </div>

      <!-- 右：本次已选 -->
      <div class="cmp-transfer-pane">
        <div class="cmp-transfer-pane-head">
          <span>本次已选（{{ draft.length }} 章节 / {{ merged.blockIds.length }} 块）</span>
        </div>
        <el-table
          :data="draftRows"
          size="mini"
          height="360"
          highlight-current-row
          @current-change="onDraftRowChange"
        >
          <el-table-column prop="label" label="章节" min-width="150" />
          <el-table-column prop="pageLabel" label="页码" width="80" />
          <el-table-column prop="blockCount" label="有效块" width="70" />
          <el-table-column label="" width="52">
            <template slot-scope="scope">
              <el-button type="text" size="mini" @click.stop="removeRow(scope.row)">移回</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="draftWarnings.length" class="cmp-transfer-warn">
          <el-alert
            v-for="(w, wi) in draftWarnings"
            :key="'w' + wi"
            :title="w"
            type="warning"
            :closable="false"
            show-icon
          />
        </div>
      </div>
    </div>

    <!-- 预览只读 -->
    <div v-if="previewItems.length" class="cmp-transfer-preview">
      <div class="cmp-field-label">预览（只读，{{ previewItems.length }} 项）</div>
      <value-items-view :items="previewItems" :image-urls="previewAssets" />
    </div>

    <el-alert
      v-if="errorText"
      :title="errorText"
      type="error"
      :closable="false"
      show-icon
      class="cmp-inline-alert"
    />

    <span slot="footer" class="cmp-transfer-footer">
      <el-button size="small" @click="handleCancel">取消</el-button>
      <el-button
        size="small"
        :disabled="draft.length === 0 || saving"
        :loading="previewing"
        @click="doPreview"
      >预览</el-button>
      <el-button
        size="small"
        type="primary"
        :disabled="draft.length === 0 || saving || unsettled"
        :loading="saving"
        @click="doSave"
      >保存填入</el-button>
    </span>
  </el-dialog>
</template>

<script>
import {
  buildUsageIndex,
  isUsageUsable,
  isBlockUsed,
  sectionUsageState,
  canAddSection,
  mergeSectionBlocks,
  draftConflicts,
  parseConflictBlocks
} from '@/api/cmp/contentUsage'
import ValueItemsView from './ValueItemsView'
import { projectSectionTree, resolveSectionSelection } from '@/api/cmp/sectionProjection'

// 穿梭选择弹窗（TASK-CMP-UX-IMPORT-02 §5.1）。
// 设计要点：
//  - 左侧树按占用状态标记（可用/已选/已使用/部分占用/无直属内容）；
//  - 含已占用块的章节**整体**不可加入（不在服务端悄悄过滤，避免预览与保存不一致）；
//  - 右侧按文档顺序展示，不按点击顺序；
//  - 草稿只在弹窗内存，关闭/取消只释放草稿，不创建占用、不生成版本；
//  - 保存请求一旦发出，关闭弹窗**不能**清除未结算状态（由父组件持有守卫）。
export default {
  name: 'CmpContentTransferDialog',
  components: { ValueItemsView },
  props: {
    visible: { type: Boolean, default: false },
    documentId: { type: String, required: true },
    propertyId: { type: String, default: '' },
    propertyLabel: { type: String, default: '' },
    propertyLabels: { type: Object, default: () => ({}) },
    sectionTree: { type: Array, default: function () { return [] } },
    contentUsage: { type: Object, default: null },
    resultIdentity: { type: Object, default: null },
    // 保存/预览由父组件执行，保持与既有服务端身份校验一致
    previewHandler: { type: Function, required: true },
    saveHandler: { type: Function, required: true },
    // 父组件持有的"未结算保存"保护：为真时禁止再次提交
    unsettled: { type: Boolean, default: false },
    // 按结果身份读取预览图（父组件提供，避免弹窗直接依赖全局 api）
    getPreviewAsset: { type: Function, required: true },
    // r17：父组件已有的章节选择（AI 草稿 / 人工草稿 / 编辑器选择）
    initialSections: { type: Array, default: function () { return [] } }
  },
  data () {
    return {
      localVisible: this.visible,
      filterText: '',
      includeDescendants: false,
      draft: [],
      currentDraftRow: null,
      // 复核 .cux2 P1-2：**响应式**持有左侧树当前选中节点。
      // 原实现用 this._pickedRaw 私有字段，计算属性无法追踪，首次求值为 false 后被缓存，
      // 点击节点不会触发重算 → "加入"按钮永远禁用。此类字段必须是正常 data。
      pickedNode: null,
      // 草稿创建时的上下文签名（复核 .cux4 R4-1）
      draftContextSignature: '',
      previewItems: [],
      previewAssets: {},
      previewIdentity: null,
      previewEpoch: 0,
      previewImageErrors: [],
      previewing: false,
      saving: false,
      errorText: ''
    }
  },
  computed: {
    /**
     * 草稿/预览所属上下文签名（复核 .cux4 R4-1）。
     * 任一字段变化（换文档/换条目/换结果版本）都必须使旧草稿与在途预览失效。
     */
    contextSignature () {
      const id = this.resultIdentity || {}
      return [
        this.documentId || '',
        this.propertyId || '',
        id.jobId || '',
        id.attemptNo == null ? '' : id.attemptNo,
        (id.manifestSha256 || '').toLowerCase(),
        id.cmpJobId || ''
      ].join('|')
    },
    usageIndex () {
      return buildUsageIndex(this.contentUsage)
    },
    usageUsable () {
      return isUsageUsable(this.contentUsage)
    },
    usageTruncated () {
      return !!(this.contentUsage && this.contentUsage.truncated === true)
    },
    identityLabel () {
      const id = this.resultIdentity || {}
      if (!id.jobId) return '（无结果身份）'
      return id.jobId + '#a' + id.attemptNo
    },
    /** 左侧树：附加占用状态与块数。 */
    treeData () {
      const self = this
      const draftIds = {}
      self.draft.forEach(function (d) { draftIds[d.id] = true })
      // 复核 .cux3 P1-1：经唯一适配入口，兼容 detail.vue 把元信息放在 raw 的形态
      const projected = projectSectionTree(typeof this.sectionTree === 'function'
        ? this.sectionTree() : this.sectionTree)
      const decorate = function (nodes) {
        return (nodes || []).map(function (n) {
          const blocks = n.directBlockIds || []
          let state = sectionUsageState(blocks, self.usageIndex)
          if (n.explicitMissing) state = 'unverifiable'
          else if (state === 'available' && draftIds[n.id]) state = 'picked'
          return Object.assign({}, n, {
            blockCount: blocks.length,
            usageState: state,
            children: decorate(n.children)
          })
        })
      }
      return decorate(projected)
    },
    /** 当前选中节点在**含/不含子章节**下的有效块集合（§5.1 / .cux3 P2-2）。 */
    pickedEffective () {
      if (!this.pickedNode) return null
      return resolveSectionSelection(this.treeData, [this.pickedNode.id], this.includeDescendants)
    },
    pickedOwners () {
      const owners = new Set()
      for (const id of this.pickedEffective ? this.pickedEffective.blockIds : []) {
        const usage = this.usageIndex[id]
        if (!usage) continue
        for (const pid of usage.propertyIds) owners.add(pid)
      }
      return Array.from(owners, pid => {
        const title = this.propertyLabels[pid]
        return title ? title + ' [' + pid + ']' : pid
      })
    },
    canAdd () {
      const node = this.pickedNode
      if (!node || !this.usageUsable) return false
      if (node.usageState === 'unverifiable') return false
      // 含子章节时按展开后的**有效块集合**判定占用，不能只看直属块
      const eff = this.pickedEffective
      if (!eff || eff.blockIds.length === 0) return false
      for (let i = 0; i < eff.blockIds.length; i++) {
        if (isBlockUsed(this.usageIndex, eff.blockIds[i])) return false
      }
      return true
    },
    /** 右侧行：按文档顺序（order）排列，附带页码与有效块数。 */
    draftRows () {
      // 复核 .cux4 R4-3：块数必须与**提交内容**使用同一有效集合。
      // 原实现调用 mergeSectionBlocks（按 sectionId 建键）而 draft 的键是 id，
      // 导致右侧每行块数恒为 0；且它只看直属块，含子章节时又被误判为内容重叠。
      const merged = this.merged
      return this.draft.slice().sort(function (a, b) {
        return (a.order || 0) - (b.order || 0)
      }).map(function (d) {
        // 该行自身贡献的块（含子章节时为其展开后的去重块）
        const own = merged.byRow[d.id] || []
        return {
          id: d.id,
          label: d.label,
          pageLabel: d.pageStart ? ('第 ' + d.pageStart + ' 页') : '-',
          blockCount: own.length,
          includeDescendants: d.includeDescendants === true,
          order: d.order
        }
      })
    },
    merged () {
      // 复核 .cux3 P2-2：右侧块数与提交内容必须用**同一有效块集合**
      //（每行按加入时的 includeDescendants 展开）
      const selected = []
      const seenRelated = Object.create(null)
      const self = this
      this.draft.forEach(function (d) {
        // 顶层按行自身开关展开；已展开过的父章节不重复计入其子章节
        if (!seenRelated[d.id]) {
          seenRelated[d.id] = true
          selected.push(d)
        }
      })
      const all = []
      const bySection = Object.create(null)
      // 复核 .cux4 R4-3：另记**每个草稿行**（键=d.id）实际贡献的块，
      // 与逐章节的 bySection 分开——右侧每行计数与提交内容必须同源。
      const byRow = Object.create(null)
      const seenBlocks = Object.create(null)
      const ordered = selected.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
      ordered.forEach(function (d) {
        const eff = resolveSectionSelection(self.treeData, [d.id], d.includeDescendants === true)
        const rowOwn = []
        Object.keys(eff.bySection).forEach(function (sid) {
          if (!bySection[sid]) bySection[sid] = []
          eff.bySection[sid].forEach(function (b) {
            if (seenBlocks[b]) return
            seenBlocks[b] = true
            all.push(b)
            bySection[sid].push(b)
            rowOwn.push(b)
          })
        })
        byRow[d.id] = rowOwn
      })
      return { blockIds: all, bySection: bySection, byRow: byRow }
    },
    draftWarnings () {
      const out = []
      // 复核 .cux4 R4-3：只在**真正共享块**时提示。
      // 口径：各草稿行独立解析（不共享 seenBlocks）得到的总块数 > 合并去重后块数，
      // 才说明不同行之间存在重叠。父子展开是**同一行内**的预期行为，不算重叠。
      const self = this
      let independentTotal = 0
      this.draft.forEach(function (d) {
        const eff = resolveSectionSelection(self.treeData, [d.id], d.includeDescendants === true)
        independentTotal += eff.blockIds.length
      })
      if (independentTotal > this.merged.blockIds.length) {
        out.push('所选章节之间存在共享内容块，已按 blockId 合并（保存后不会重复）')
      }
      return out
    }
  },
  beforeDestroy () {
    // 销毁时使在途预览响应失效并释放 blob
    this.previewEpoch += 1
    this.revokePreviewUrls()
  },
  watch: {
    visible (v) {
      const wasVisible = this.localVisible
      this.localVisible = v
      // 复核 .cux4 R4-1：父组件通过 prop 关闭同样必须清理草稿与在途预览，
      // 不能只在 handleBeforeClose（用户点取消/关闭）路径清理。
      if (wasVisible && !v) {
        this.invalidateDraft('close')
      }
      if (v) {
        this.errorText = ''
        this.assertContext()
        this.seedDraftFromParent()
      }
    },
    /**
     * 复核 .cux4 R4-1：草稿与预览绑定 **documentId + propertyId + 完整结果身份**。
     * 切条目、切结果版本或换文档时，旧草稿必须失效——否则旧选择会被映射到新内容
     * （章节 id 可能在新版本里指向不同块），且服务端身份校验无法识别。
     */
    contextSignature () {
      this.invalidateDraft('context')
    },
    filterText (v) {
      if (this.$refs.pickTree) this.$refs.pickTree.filter(v)
    }
  },
  methods: {
    /**
     * 作废草稿与在途预览（复核 .cux4 R4-1）。
     *
     * @param reason 'close'（弹窗关闭/取消）或 'context'（换文档/条目/结果版本）
     *
     * 注意：**不得**触碰父组件的 submitUnsettled/savePending——已发出的保存不是取消。
     * 本方法只处理本地草稿与预览生命周期。
     */
    findTreeNode (sid, nodes) {
      const list = nodes || this.treeData || []
      for (let i = 0; i < list.length; i++) {
        const n = list[i]
        if (n.id === sid) return n
        const hit = this.findTreeNode(sid, n.children)
        if (hit) return hit
      }
      return null
    },
    /**
     * r17：用父组件的选择回灌初始草稿（打开弹窗时调用）；只接受属于当前章节树的 id。
     */
    seedDraftFromParent () {
      const wanted = Array.isArray(this.initialSections) ? this.initialSections : []
      if (wanted.length === 0) return
      const rows = []
      const seen = Object.create(null)
      const self = this
      wanted.forEach(function (sid) {
        if (seen[sid]) return
        const node = self.findTreeNode(sid)
        if (!node) return
        seen[sid] = true
        rows.push({
          id: sid,
          label: node.label || node.title || sid,
          order: typeof node.order === 'number' ? node.order : 0,
          includeDescendants: false
        })
      })
      if (rows.length === 0) return
      this.draft = rows
      this.draftContextSignature = this.contextSignature
    },
    invalidateDraft (reason) {
      this.previewEpoch += 1
      this.revokePreviewUrls()
      this.draft = []
      this.currentDraftRow = null
      this.pickedNode = null
      this.previewItems = []
      this.previewIdentity = null
      this.errorText = reason === 'context'
        ? '条目或结果版本已变化，已清空本次选择，请重新选择内容'
        : ''
    },
    /** 确保草稿上下文与当前签名一致（打开前兜底校验）。 */
    assertContext () {
      if (this.draft.length === 0) return true
      if (this.draftContextSignature !== this.contextSignature) {
        this.invalidateDraft('context')
        return false
      }
      return true
    },
    filterNode (value, data) {
      if (!value) return true
      return (data.label || '').indexOf(value) !== -1
    },
    onNodeClick (data) {
      this.pickedNode = data
      this.currentDraftRow = null
    },
    onDraftRowChange (row) {
      this.currentDraftRow = row
      this.pickedNode = null
    },
    /** 加入：含已占用块整体拒绝；已在草稿中不重复加入。 */
    addSelected () {
      const node = this.pickedNode
      if (!node) return
      if (!this.usageUsable) {
        this.errorText = this.usageTruncated
          ? '已用内容过多（超过统计上限），无法核对剩余可用，暂不能新增'
          : '占用状态无法核对，暂不能新增内容'
        return
      }
      if (node.usageState === 'unverifiable') {
        this.errorText = '「' + node.label + '」的章节信息不完整，无法判断可用性'
        return
      }
      // 复核 .cux3 P2-2：按**含/不含子章节**后的有效块集合判定，而不是只看直属块
      const eff = this.pickedEffective
      if (!eff || eff.blockIds.length === 0) {
        this.errorText = '「' + node.label + '」在' +
          (this.includeDescendants ? '含子章节' : '仅直属内容') + '下没有可填内容'
        return
      }
      const conflicts = draftConflicts(eff.blockIds, this.merged.blockIds, this.usageIndex)
      if (conflicts.withExisting.length > 0) {
        this.errorText = '「' + node.label + '」含已被使用的内容块（' +
          conflicts.withExisting.join(', ') + '），整节不可加入，请改选可用子章节'
        return
      }
      const exists = this.draft.some(function (d) { return d.id === node.id })
      if (exists) {
        this.errorText = '「' + node.label + '」已在右侧已选项中'
        return
      }
      if (conflicts.overlap.length > 0) {
        this.errorText = '与已选章节存在共享内容块（' + conflicts.overlap.join(', ') +
          '），已按 blockId 合并，不会重复保存'
      } else {
        this.errorText = ''
      }
      if (this.draft.length === 0) {
        // 首个条目加入时锁定上下文签名（复核 .cux4 R4-1）
        this.draftContextSignature = this.contextSignature
      }
      this.draft = this.draft.concat([{
        id: node.id,
        label: node.label,
        pageStart: node.pageStart,
        order: node.order,
        directBlockIds: (node.directBlockIds || []).slice(),
        includeDescendants: this.includeDescendants === true
      }])
      this.pickedNode = null
    },
    removeCurrent () {
      if (this.currentDraftRow) {
        this.removeRow(this.currentDraftRow)
        return
      }
      if (this.draft.length > 0) this.removeRow(this.draftRows[this.draft.length - 1])
    },
    removeRow (row) {
      if (!row) return
      this.draft = this.draft.filter(function (d) { return d.id !== row.id })
      this.currentDraftRow = null
      this.errorText = ''
    },
    clearDraft () {
      this.draft = []
      this.currentDraftRow = null
      this.previewItems = []
      this.errorText = ''
    },
    /** 预览（只读）：沿用父组件的服务端装配与身份校验。 */
    async doPreview () {
      if (this.draft.length === 0 || this.previewing || this.saving) return
      this.previewing = true
      this.errorText = ''
      this.previewEpoch += 1
      const epoch = this.previewEpoch
      try {
        const res = await this.previewHandler(this.buildPayload())
        if (epoch !== this.previewEpoch) return
        if (!res || !res.ok) {
          // 预览失败只提示预览失败，绝不建立"保存未知"
          this.errorText = '预览失败：' + ((res && res.message) || '无法读取结果')
          this.previewItems = []
          return
        }
        const value = (res.data && res.data.value) || { items: [] }
        const items = Array.isArray(value.items) ? value.items : []
        this.previewItems = items
        // 复核 .cux3 P2-1：图片必须按**本次预览的结果身份**加载，否则永远没有 URL。
        // 身份来自预览响应；缺失时明确提示，不退回"最新资产"。
        const identity = (res.data && res.data.resultIdentity) || null
        this.previewIdentity = identity
        this.loadPreviewImages(items, identity, epoch)
      } finally {
        this.previewing = false
      }
    },
    /** 按预览身份加载图片（同版本资产接口），并管理 object URL 释放。 */
    loadPreviewImages (items, identity, epoch) {
      const self = this
      this.revokePreviewUrls()
      if (!identity || !identity.jobId) {
        if ((items || []).some(function (i) { return i.type === 'image' })) {
          this.errorText = '预览缺少结果身份，已跳过图片加载（不退回最新资产）'
        }
        return
      }
      ;(items || []).forEach(function (item) {
        if (item.type !== 'image' || !item.assetId) return
        self.ensurePreviewImage(item.assetId, identity, epoch)
      })
    },
    ensurePreviewImage (assetId, identity, epoch) {
      if (!assetId || this.previewAssets[assetId]) return
      const self = this
      this.getPreviewAsset(assetId, identity).then(function (res) {
        // 过期响应（再次预览/关闭）丢弃，且不创建 URL
        if (epoch !== self.previewEpoch) return
        if (!res || !res.ok || !res.data) {
          self.previewImageErrors = self.previewImageErrors.concat([
            '图片 ' + assetId + ' 不可回查或加载失败' + (res && res.message ? ('：' + res.message) : '')
          ])
          return
        }
        if (typeof URL === 'undefined') return
        self.$set(self.previewAssets, assetId, URL.createObjectURL(res.data))
      })
    },
    revokePreviewUrls () {
      if (typeof URL === 'undefined') return
      const self = this
      Object.keys(this.previewAssets).forEach(function (k) {
        const u = self.previewAssets[k]
        if (u) URL.revokeObjectURL(u)
      })
      this.previewAssets = {}
      this.previewImageErrors = []
    },
    /** 保存填入：只有确定成功才显示已填入。 */
    async doSave () {
      if (this.draft.length === 0 || this.saving || this.unsettled) return
      this.saving = true
      this.errorText = ''
      try {
        const res = await this.saveHandler(this.buildPayload())
        if (res && res.ok) {
          this.$emit('saved', res.data)
          // 已保存：清空草稿，父组件负责刷新概览/历史与占用
          this.clearDraft()
          this.localVisible = false
          this.$emit('update:visible', false)
          return
        }
        if (res && res.code === 'CONTENT_ALREADY_ASSIGNED') {
          const conflicts = parseConflictBlocks(res)
          const ids = conflicts.map(function (c) { return c.blockId })
          this.errorText = '部分内容已被其他条目使用（' + (ids.join(', ') || '未知块') +
            '），已刷新可选状态，请调整草稿后重试'
          this.$emit('conflict', conflicts)
          return
        }
        // 其余错误交由父组件统一处理（版本冲突/未知提交等语义在父组件）
        this.$emit('save-error', res)
      } finally {
        this.saving = false
      }
    },
    buildPayload () {
      // 复核 .cux4 R4-1：上下文已变则拒绝提交旧草稿（不得把旧选择映射到新内容）
      if (this.draft.length > 0 && this.draftContextSignature !== this.contextSignature) {
        this.invalidateDraft('context')
        return { propertyId: this.propertyId, sectionIds: [], includeDescendants: false, resultIdentity: this.resultIdentity }
      }
      return {
        propertyId: this.propertyId,
        sectionIds: this.mergedSectionIds(),
        // 已在 mergedSectionIds 完成展开，此处不再让服务端二次展开（避免父子重复）
        includeDescendants: false,
        resultIdentity: this.resultIdentity
      }
    },
    /**
     * 提交单位仍是章节；按文档顺序提交。
     * 复核 .cux3 P2-2：开启"含子章节"的行必须提交**展开后的**章节集合，
     * 并与预览/占用/右侧块数使用同一有效集合。
     */
    mergedSectionIds () {
      const self = this
      const ordered = this.draft.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
      const out = []
      const seen = Object.create(null)
      ordered.forEach(function (d) {
        const eff = resolveSectionSelection(self.treeData, [d.id], d.includeDescendants === true)
        eff.sectionIds.forEach(function (sid) {
          if (!seen[sid]) { seen[sid] = true; out.push(sid) }
        })
      })
      return out
    },
    handleBeforeClose (done) {
      // 关闭只释放草稿，不创建占用、不生成版本；并释放预览 object URL。
      // 复核 .cux4 R4-1：此处与 prop 关闭（visible 变 false）走**同一条**作废路径。
      this.invalidateDraft('close')
      this.localVisible = false
      this.$emit('update:visible', false)
      if (typeof done === 'function') done()
    },
    handleCancel () {
      this.handleBeforeClose()
    }
  }
}
</script>

<style scoped>
.cmp-transfer-title-main { font-weight: 600; font-size: 15px; }
.cmp-transfer-title-meta { margin-left: 10px; }
.cmp-transfer-body { display: flex; gap: 12px; align-items: stretch; }
.cmp-transfer-pane { flex: 1 1 0; min-width: 0; border: 1px solid #ebeef5; border-radius: 4px; padding: 8px; }
.cmp-transfer-pane-head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; font-size: 13px; margin-bottom: 6px; }
.cmp-transfer-search { width: 160px; }
.cmp-transfer-desc { margin-bottom: 6px; }
.cmp-transfer-tree { max-height: 300px; overflow-y: auto; }
.cmp-transfer-node { display: flex; align-items: center; gap: 6px; }
.cmp-transfer-node-label { flex: 1 1 auto; min-width: 0; }
.cmp-transfer-node-count { font-size: 12px; }
.cmp-transfer-ops { flex: 0 0 96px; display: flex; flex-direction: column; justify-content: center; gap: 8px; }
.cmp-transfer-warn { margin-top: 6px; }
.cmp-transfer-preview { margin-top: 10px; border-top: 1px dashed #ebeef5; padding-top: 8px; max-height: 260px; overflow-y: auto; }
</style>
