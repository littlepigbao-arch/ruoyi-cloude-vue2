'use strict'
// C4-A 前端回归：只读结果预览入口与写门禁解耦（失败先行）。
// 红线史实：AgentTaskPanel.vue 的结果预览入口位于 v-if="resultWritesEnabled && !useAgent" 块内，且数据源是
// B9 写回候选列表（GET /workspace/{id}/result-artifacts，1000 格/64KB 预算）——写门禁关闭或结果超预算时，
// 预览对用户完全不可见；12k chunked 制品（预览支持、预算拒绝）与 700×1 inline 小制品（预算允许、预览拒绝）
// 无交集。本次解耦：新只读列表端点（GET /workspace/{id}/read-only-results，仅受 ai.agent.enabled 门禁，
// 服务端零物化）+ 独立预览区块 + 双列表/双选择状态（写回继续用 resultArtifacts/selectedResultRef，互不赋值）。
// 覆盖（任务书 §4 前端 F2/F3/F4/F7/F8）：
//   F7 写门禁关闭（resultWritesEnabled=false、写回列表为空）时预览入口可见且可加载新列表
//   F8 切换预览项不改变 selectedResultRef/写回列表；切换写回项不改变预览目标（两套状态互不赋值）
//   F3 首屏 50、每次 +50、累计 500 停止并显示上限横幅
//   F4 500 上限内仅 1 次 chunks 且绝不出现 cursor=1（单块消费）
//   F2 excluded.inline>0 时提示"另有 N 个结果因 inline 存储本页不支持预览"
//   模板解耦结构断言：预览展示区不再位于写回块内；写回入口/方法保持原样
// 复用 c4-prefetch 的 .vue 装载模式（真实 Vue 实例，'@/api/ai/agent' 与 '@/api/ai/dataset' 可控桩）。
// 无真实浏览器/无后端/无网络。
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const Vue = require(path.join(root, 'node_modules/vue'))
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const dir = path.join(root, 'src/views/application/agentReport')

let failures = 0, passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.stack) }
}

// ---------- .vue 装载（c4-prefetch 同款：'@/api/ai/agent' 与 '@/api/ai/dataset' 可控桩） ----------
let agentApi = {}, datasetApi = {}
const cache = new Map()
function load(file) {
  if (cache.has(file)) return cache.get(file)
  let src = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.vue')) src = src.match(/<script>([\s\S]*?)<\/script>/)[1]
  const module = { exports: {} }
  cache.set(file, module)
  const code = babel.transformSync(src, { configFile: false, babelrc: false, plugins: [plugin] }).code
  vm.runInNewContext(code, {
    module, exports: module.exports, console, performance, Blob,
    sessionStorage: { setItem() {}, getItem() { return null }, removeItem() {} },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    require: name => {
      if (name === '@/api/ai/agent') return new Proxy({}, { get: (_, k) => agentApi[k] })
      if (name === '@/api/ai/dataset') return new Proxy({}, { get: (_, k) => datasetApi[k] })
      if (name.includes('controlled-write-executor')) return { createOrResolveControlledRun: async () => ({}) }
      if (name.startsWith('.')) {
        const target = path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.js'))
        if (target.endsWith('.vue')) return {}
        return load(target)
      }
      return {}
    }
  }, { filename: file })
  cache.set(file, module.exports)
  return module.exports
}
const panelFile = path.join(dir, 'components/AgentTaskPanel.vue')
const component = load(panelFile).default
// 根模板提取：组件内嵌套 <template v-if> 标签会截断非贪婪正则，故取首个 <template> 到最后一个 </template>。
const panelSource = fs.readFileSync(panelFile, 'utf8')
const template = panelSource.slice(panelSource.indexOf('<template>') + '<template>'.length, panelSource.lastIndexOf('</template>'))

function panel(overrides) {
  const p = new Vue({
    data: () => ({ ...component.data(), workbookId: 1, workspace: { lock() {}, prepare: async () => ({}), reload: async () => ({}), syncControlled: null, captureReadSelection: null } }),
    methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
  })
  Object.assign(p, { enabled: true, controlledWritesEnabled: true, resultWritesEnabled: true, useAgent: false, run: null }, overrides || {})
  return p
}
// 写回列表条目（result-artifacts 契约形态）与只读列表条目（read-only-results 契约形态）——字段同形，
// 但两套状态字段名不同（resultArtifacts/selectedResultRef vs previewResultArtifacts/previewSelectedRef）。
function wbItem(ref, rowCount) { return { goal: '写回候选 ' + ref, rowCount, columnCount: 2, selection: { sourceRunId: 'run-wb', resultRef: ref, sourceRevision: 'rev-wb' } } }
function roItem(ref, rowCount) { return { goal: '只读分析 ' + ref, rowCount, columnCount: 5, columns: ['序号', '名称', '数量', '金额', '备注'], selection: { sourceRunId: 'run-ro', resultRef: ref, sourceRevision: 'rev-ro' } } }
function readOnlyResponse(items, inline, total) { return { items, excluded: { inline: inline || 0, totalCandidates: total == null ? items.length : total } } }
// C1 chunk 页契约：{ chunkIndex, rows, nextCursor }
function page(rows, nextCursor, chunkIndex) { return { chunkIndex: chunkIndex == null ? 0 : chunkIndex, rows, nextCursor: nextCursor === undefined ? null : nextCursor } }
const meta = over => Object.assign({ id: 'art-1', runId: 'run-1', sourceRevision: 'rev-1', storageKind: 'chunked', status: 'ACTIVE', chunkCount: 20, rowCount: 100, byteSize: 4096, contentHash: 'hash', expiresAt: null }, over)
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)) }
let agentCalls = [], chunkCalls = []
function resetApi() {
  agentCalls = []; chunkCalls = []
  agentApi = { agentCapabilities: () => Promise.resolve({}), agentRequest: () => Promise.resolve({}), activeAgent: () => Promise.resolve({}), getAgent: () => Promise.resolve({}) }
  datasetApi = {
    getArtifact: () => Promise.resolve(meta({ id: 'art-1' })),
    getArtifactChunks: (id, cursor) => { chunkCalls.push({ id, cursor }); return Promise.resolve(page(rowsOf(0, 30), null, 0)) }
  }
}
function rowsOf(from, count, value) { const out = []; for (let i = 0; i < count; i++) out.push({ 地区: 'r' + (from + i), 金额: value == null ? String(from + i) : value }); return out }

;(async () => {
  // ================= 模板结构：预览区独立于写回块（§3.2-1） =================
  await test('模板解耦：只读预览区独立成块（仅 enabled 门禁），预览展示不在写回块内，写回入口保持原样', async () => {
    const writeBackStart = template.indexOf('<div v-if="resultWritesEnabled && !useAgent" class="result-selection">')
    const readOnlyStart = template.indexOf('<div v-if="enabled" class="readonly-result-preview">')
    assert.ok(writeBackStart >= 0, '写回块必须保留（v-if="resultWritesEnabled && !useAgent" 原样）')
    assert.ok(readOnlyStart > writeBackStart, '只读预览区必须是写回块之后的独立区块，且 v-if 不含 resultWritesEnabled')
    const writeBackBlock = template.slice(writeBackStart, readOnlyStart)
    assert.ok(!writeBackBlock.includes('resultPreviewOpen'), '预览展示区不得再位于写回块内（应移至独立共享展示区）')
    assert.ok(!writeBackBlock.includes('loadPreviewResultArtifacts'), '写回块不得承载只读预览列表入口')
    const rest = template.slice(readOnlyStart)
    assert.ok(rest.includes('loadPreviewResultArtifacts'), '只读区块必须提供 loadPreviewResultArtifacts 入口')
    assert.ok(rest.includes('openPreviewResultArtifact'), '只读区块必须提供 openPreviewResultArtifact 入口')
    assert.ok(rest.includes('只读预览，不代表可写回'), '只读预览区必须标注"只读预览，不代表可写回"')
    assert.ok(rest.includes('previewInlineNotice'), 'excluded.inline>0 的限制提示必须渲染（previewInlineNotice 绑定）')
    assert.ok(template.includes('openResultArtifactPreview'), '写回列表的既有预览入口必须保留')
    const script = panelSource.slice(panelSource.indexOf('<script>'))
    assert.ok(script.includes("/read-only-results'") || script.includes("'/workspace/' + encodeURIComponent(this.workbookId) + '/read-only-results'"), '必须调用新只读列表端点')
    assert.ok(script.includes('/result-artifacts'), '写回列表必须继续走原端点')
  })

  // ================= F7：写门禁关闭时预览可见且可加载 =================
  await test('F7 resultWritesEnabled=false 时写回列表拒绝加载，只读预览入口仍可加载新端点并预览', async () => {
    resetApi()
    const p = panel({ resultWritesEnabled: false })
    let writeBackCalls = 0, readOnlyCalls = 0
    agentApi.agentRequest = async (url) => {
      agentCalls.push(url)
      if (url.includes('/result-artifacts')) { writeBackCalls++; return [] }
      if (url.includes('/read-only-results')) { readOnlyCalls++; return readOnlyResponse([roItem('ro-12k', 12001)], 0, 1) }
      return {}
    }
    await p.loadResultArtifacts()
    assert.strictEqual(writeBackCalls, 0, '写门禁关闭时写回列表入口必须零请求（原门禁不变）')
    assert.strictEqual(p.resultArtifacts.length, 0, '写回列表为空')
    await p.loadPreviewResultArtifacts()
    assert.strictEqual(readOnlyCalls, 1, '只读预览加载必须调用新端点')
    assert.strictEqual(agentCalls[0], '/workspace/1/read-only-results', '新端点路径必须正确')
    assert.strictEqual(p.previewResultArtifacts.length, 1, '只读列表装载预览项（写门禁关闭时仍可用）')
    assert.strictEqual(p.previewPickerOpen, true, '预览选择器打开')
    await p.openPreviewResultArtifact(p.previewResultArtifacts[0])
    assert.ok(chunkCalls.length > 0, '只读预览项必须能发起有界预取')
    assert.strictEqual(p.resultPreviewRows.length, 30, '预取行数据装载')
  })

  // ================= F8：两套选择互不打穿 =================
  await test('F8 切换预览项不改变 selectedResultRef 与写回列表；切换写回项不改变预览目标', async () => {
    resetApi()
    const p = panel()
    p.resultArtifacts = [wbItem('wb-art', 4)]
    p.selectedResultRef = 'wb-art'
    agentApi.agentRequest = async () => readOnlyResponse([roItem('ro-art', 12001), roItem('ro-art-2', 800)], 3, 5)
    await p.loadPreviewResultArtifacts()
    assert.strictEqual(p.previewSelectedRef, '', '装载只读列表不得自动选中任何项')
    // 模拟真实交互：先在下拉中选择只读项（v-model previewSelectedRef），再点击预览按钮。
    p.previewSelectedRef = 'ro-art'
    await p.openPreviewResultArtifact()
    assert.strictEqual(p.selectedResultRef, 'wb-art', '选择预览项不得改变写回选择')
    assert.strictEqual(p.resultArtifacts.length, 1, '写回列表状态不变')
    assert.strictEqual(p.resultArtifacts[0].selection.resultRef, 'wb-art', '写回列表内容不变')
    assert.strictEqual(p.selectedArtifact.selection.resultRef, 'wb-art', '写回目标不变（写回授权只能由写回路径产生）')
    assert.strictEqual(p.previewSelectedRef, 'ro-art', '预览选择指向只读项')
    assert.strictEqual(p.previewSelectedArtifact.selection.resultRef, 'ro-art', '预览目标解析正确')
    assert.strictEqual(p.resultPreviewRef, 'ro-art', '预览内容目标来自预览项')
    // 反向：切换写回选择，预览目标不被改变
    p.selectedResultRef = ''
    p.selectedResultRef = 'wb-art'
    assert.strictEqual(p.previewSelectedRef, 'ro-art', '切换写回项不得改变预览目标')
    assert.strictEqual(p.resultPreviewRef, 'ro-art', '预览内容目标不变')
    assert.strictEqual(p.previewExcludedInline, 3, 'inline 计数来自 excluded')
    assert.strictEqual(p.previewTotalCandidates, 5, '候选计数来自 excluded')
  })

  // ================= F3：首屏 50、累计 500 停止并显示上限横幅 =================
  await test('F3 首屏 50、加载更多每次续页、累计 500 停止且显示上限横幅', async () => {
    resetApi()
    const p = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'ro-big', rowCount: 100000, chunkCount: 20 }))
    let seq = 0
    datasetApi.getArtifactChunks = (id, cursor) => {
      chunkCalls.push({ id, cursor })
      const index = seq++
      return Promise.resolve(page(rowsOf(index * 30, 30), index < 19 ? 'c-' + (index + 1) : null, index))
    }
    await p.openPreviewResultArtifact(roItem('ro-big', 12001))
    assert.strictEqual(p.resultPreviewRows.length, 50, '首屏恰 50 行')
    assert.strictEqual(p.resultPreviewHasMore, true, '仍有余量可续取')
    let guard = 0
    while (p.resultPreviewHasMore && guard++ < 40) await p.loadMoreResultArtifactPreview()
    // 停止语义：累计达 500 即停止加载（既有实现按页粒度停止，单页可越过 500 至多 549，行为与 c4-prefetch 一致，不改）。
    assert.ok(p.resultPreviewRows.length >= 500 && p.resultPreviewRows.length <= 549,
      '累计达 500 必须停止加载（有界页粒度 500..549），实际 ' + p.resultPreviewRows.length)
    assert.strictEqual(p.resultPreviewCapped, true, '必须置上限标记')
    assert.strictEqual(p.resultPreviewHasMore, false, '到达上限后不再提供续取')
    const after = chunkCalls.length
    await p.loadMoreResultArtifactPreview()
    assert.strictEqual(chunkCalls.length, after, '上限后加载更多不得再发请求')
    assert.ok(chunkCalls.length <= Math.ceil(500 / 30) + 1, 'chunks 调用必须有界（≤ceil(500/30)+1），实际 ' + chunkCalls.length)
  })

  // ================= F4：500 上限内仅 1 次 chunks 且无 cursor=1 =================
  await test('F4 单块消费：chunk0 足够 50 行时仅 1 次 chunks 请求且绝不出现 cursor=1 的请求', async () => {
    resetApi()
    const p = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'ro-12k', rowCount: 12000, chunkCount: 3 }))
    datasetApi.getArtifactChunks = (id, cursor) => {
      chunkCalls.push({ id, cursor })
      return Promise.resolve(page(rowsOf(0, 5000), 1, 0)) // chunk0 有 5000 行，nextCursor=1
    }
    await p.openPreviewResultArtifact(roItem('ro-12k', 12001))
    assert.strictEqual(chunkCalls.length, 1, 'chunk0 已覆盖首屏 50 行，必须仅 1 次 chunks 请求，实际 ' + chunkCalls.length)
    assert.strictEqual(chunkCalls[0].cursor, null, '首次请求无 cursor')
    assert.ok(!chunkCalls.some(call => call.cursor === 1), '500 上限内绝不出现 cursor=1 的第二块请求')
    assert.strictEqual(p.resultPreviewRows.length, 50, '仅装载 50 行')
    await p.loadMoreResultArtifactPreview()
    assert.strictEqual(chunkCalls.length, 1, '加载更多先消费块内保留行，不新增请求')
    assert.strictEqual(p.resultPreviewRows.length, 100, '续载自块内余量')
  })

  // ================= F2：inline 提示 =================
  await test('F2 excluded.inline>0 装载计数并生成限制提示文案', async () => {
    resetApi()
    const p = panel()
    agentApi.agentRequest = async () => readOnlyResponse([roItem('ro-art', 12001)], 2, 3)
    await p.loadPreviewResultArtifacts()
    assert.strictEqual(p.previewExcludedInline, 2, 'inline 排除计数必须来自响应 excluded.inline')
    assert.strictEqual(p.previewTotalCandidates, 3, '候选总数必须来自响应 excluded.totalCandidates')
    const notice = p.previewInlineNotice
    assert.ok(/另有 2 个结果因 inline 存储本页不支持预览/.test(String(notice)), '提示文案必须包含具体数字：' + JSON.stringify(notice))
    assert.ok(template.includes('previewInlineNotice'), '模板必须渲染该提示（previewInlineNotice 绑定）')
  })

  // ================= 迟到响应隔离（预览列表 epoch/generation 同款守卫） =================
  await test('列表迟到响应：工作簿/会话切换后旧响应不得回填只读列表', async () => {
    resetApi()
    const p = panel()
    let finish
    agentApi.agentRequest = () => new Promise(resolve => { finish = resolve })
    const pending = p.loadPreviewResultArtifacts()
    await flush()
    p.generation++; p.workbookId = 99
    finish(readOnlyResponse([roItem('stale', 12001)], 0, 1))
    await pending
    assert.strictEqual(p.previewResultArtifacts.length, 0, '切换后旧列表响应必须丢弃')
    assert.strictEqual(p.previewSelectedRef, '', '不得残留选择')
    assert.strictEqual(p.previewExcludedInline, 0, '迟到响应的 excluded 计数不得回填')
    // 真实流程中工作簿切换触发 attach()，由其复位 previewLoadingResults/previewPickerOpen（与写回列表同款）。
  })

  // ================= 模板 @click 事件对象入参归一 =================
  await test('openPreviewResultArtifact 收到模板 @click 事件对象时必须忽略它，预览目标来自 previewSelectedArtifact', async () => {
    resetApi()
    const p = panel()
    agentApi.agentRequest = async () => readOnlyResponse([roItem('ro-art', 12001)], 0, 1)
    await p.loadPreviewResultArtifacts()
    p.previewSelectedRef = 'ro-art'
    await p.openPreviewResultArtifact({ preventDefault() {}, stopPropagation() {} }) // 模板 @click 传入的事件对象形态
    assert.strictEqual(p.resultPreviewRef, 'ro-art', '事件对象必须被忽略，预览目标来自 previewSelectedArtifact，实际 ' + JSON.stringify(p.resultPreviewError))
    assert.strictEqual(p.resultPreviewRows.length, 30, '事件对象不得阻断预取')
    assert.strictEqual(p.selectedResultRef, '', '不得触碰写回选择状态')
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C4A_READONLY_PREVIEW_DECOUPLE_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
