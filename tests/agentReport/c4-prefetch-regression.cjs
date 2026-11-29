'use strict'
// C4 前端收口·切片 4 回归：结果制品有限预取（失败先行）。
// 红线史实：AgentTaskPanel.vue 的结果制品列表（GET /ai/agent/workspace/{id}/result-artifacts）只有
// 写回下拉与整表写回入口，制品内容零展示、零预取；C1 已交付 keyset 分页只读客户端
// src/api/ai/dataset.js（getArtifact 元数据 + getArtifactChunks 单块分页，nextCursor=null 即最后一页，
// 注释明令"一次一页、禁止一次拉全量"），但全仓无任何调用点（Explore 核验）——大结果制品内容对用户不可见。
// 复用 b10-read-display 的 .vue 装载模式（真实 Vue 实例装载 data/methods/computed，可 $destroy），
// '@/api/ai/agent' 与 '@/api/ai/dataset' 均为可控桩（agentApi/datasetApi）。
// 覆盖：
//   反例1（红）结果制品列表必须有"预览前 N 行"入口并消费 getArtifactChunks（现状无入口应 FAIL）
//   反例2（红）大制品（row_count=100000）预取的 chunks 调用次数有界（≤ceil(N/页大小)）、除首次外
//              必带游标（绝不出现无 cursor 的重复全量拉取）、行数上限生效（现状应 FAIL）
//   反例3（红）制品 status 非 ACTIVE（EXPIRED/INVALIDATED）→ 结构化提示且绝不发 chunks 请求（现状应 FAIL）
//   正例4 nextCursor=null 提前收尾（恰好 1 次调用即完成）；"加载更多"按页续取且每页有界（一次点击恰一页）
//   正例5 高精度字符串值原样显示（绝不物化 Number）；组件销毁中止在途拉取（迟到响应全部丢弃）
//   正例6 chunks 失败错误结构化展示不吞（code/definitive/消息原文）；byte_size 超容量门不发 chunks 请求
// 边界（实施方案 C4 切片 4）：只动前端；index.vue read-display 域冻结零改动；dataset.js 只消费不修改；
// 验收红线"预览/结果工作簿不得保存成整本源"——本切片只读展示，无任何写路径。无真实浏览器/无后端/无网络。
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

// ---------- .vue 装载（b10-read-display 模式 + '@/api/ai/agent' 与 '@/api/ai/dataset' 可控桩） ----------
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
      // 桩经 Proxy 转发到当前变量：模块装载早于各测试 resetApi() 的重赋值（b10-read-display 同款）。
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
const component = load(path.join(dir, 'components/AgentTaskPanel.vue')).default

function panel() {
  const p = new Vue({
    data: () => ({ ...component.data(), workbookId: 1, workspace: { lock() {}, prepare: async () => ({}), reload: async () => ({}), syncControlled: null, captureReadSelection: null } }),
    methods: component.methods, computed: component.computed, beforeDestroy: component.beforeDestroy
  })
  Object.assign(p, { enabled: true, controlledWritesEnabled: true, resultWritesEnabled: true, useAgent: false, run: null })
  return p
}
// 结果制品列表条目（服务端 result-artifacts 契约形态：goal/rowCount/columnCount/selection.resultRef）
function item(ref, rowCount) { return { goal: '只读分析 ' + ref, rowCount, columnCount: 3, selection: { resultRef: ref } } }
// C1 chunk 页契约（ArtifactService.readChunkPage）：{ chunkIndex, rows: [按列名为键的行对象], nextCursor: long|null }
function page(rows, nextCursor, chunkIndex) { return { chunkIndex: chunkIndex == null ? 0 : chunkIndex, rows, nextCursor: nextCursor === undefined ? null : nextCursor } }
const meta = over => Object.assign({ id: 'art-1', runId: 'run-1', sourceRevision: 'rev-1', storageKind: 'chunked', status: 'ACTIVE', chunkCount: 20, rowCount: 100, byteSize: 4096, contentHash: 'hash', expiresAt: null }, over)
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)) }
let chunkCalls = []
function resetApi() {
  chunkCalls = []
  agentApi = { agentCapabilities: () => Promise.resolve({}), agentRequest: () => Promise.resolve({}), activeAgent: () => Promise.resolve({}), getAgent: () => Promise.resolve({}) }
  datasetApi = {
    getArtifact: () => Promise.resolve(meta({ id: 'art-1' })),
    getArtifactChunks: (id, cursor) => { chunkCalls.push({ id, cursor }); return Promise.resolve(page(rowsOf(0, 30), null, 0)) }
  }
}
// N=50（结果制品预取行数上界）；页大小 30 的 mock 页 → 有界调用数 ceil(50/30)=2
const N = 50
function rowsOf(from, count, value) { const out = []; for (let i = 0; i < count; i++) out.push({ 地区: 'r' + (from + i), 金额: value == null ? String(from + i) : value }); return out }

;(async () => {
  // ================= 反例1（红）：预取入口与 getArtifactChunks 消费 =================
  await test('反例1(红) 结果制品列表必须有"预览前 N 行"入口并消费 getArtifactChunks（现状无入口应 FAIL）', async () => {
    resetApi()
    const p = panel()
    p.resultArtifacts = [item('art-1', 100)]
    p.selectedResultRef = 'art-1'
    assert.strictEqual(typeof p.openResultArtifactPreview, 'function',
      '结果制品条目处必须存在"预览前 N 行"入口方法（现状无任何预取入口，应 FAIL）')
    await p.openResultArtifactPreview()
    assert.ok(chunkCalls.length > 0,
      '点击预览必须消费 C1 keyset 分页客户端 getArtifactChunks（现状全仓无调用点，应 FAIL）')
    assert.strictEqual(chunkCalls[0].cursor, null, '首次分页调用无 cursor（首页）')
    assert.ok(p.resultPreviewRows.length > 0, '预览必须装载制品行数据（现状零展示，应 FAIL）')
  })

  // ================= 反例2（红）：大制品预取有界，绝不重复全量拉取 =================
  await test('反例2(红) 大制品 row_count=100000: chunks 调用有界(≤ceil(50/30)=2)且除首次外必带 cursor, 行数上限生效', async () => {
    resetApi()
    const p = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-big', rowCount: 100000, chunkCount: 20 }))
    let seq = 0
    datasetApi.getArtifactChunks = (id, cursor) => {
      chunkCalls.push({ id, cursor })
      const index = seq++
      return Promise.resolve(page(rowsOf(index * 30, 30), index < 19 ? 'cursor-' + (index + 1) : null, index))
    }
    p.resultArtifacts = [item('art-big', 100000)]
    p.selectedResultRef = 'art-big'
    await p.openResultArtifactPreview()
    assert.ok(chunkCalls.length > 0 && chunkCalls.length <= 2,
      '预取 50 行、页大小 30 时 chunks 调用必须有界 ceil(50/30)=2 次，实际 ' + chunkCalls.length + ' 次（现状无预取/若全量拉取则远超，应 FAIL）')
    const nullCursorCalls = chunkCalls.filter(call => call.cursor === null || call.cursor === undefined)
    assert.strictEqual(nullCursorCalls.length, 1,
      '绝不出现无 cursor 的重复全量拉取：无 cursor 调用只能有首次 1 次，实际 ' + nullCursorCalls.length + ' 次（应 FAIL）')
    for (let i = 1; i < chunkCalls.length; i++) {
      assert.strictEqual(chunkCalls[i].cursor, 'cursor-' + i, '第 ' + (i + 1) + ' 次调用必须回传上一页 nextCursor（keyset 逐页）')
    }
    assert.strictEqual(p.resultPreviewRows.length, N,
      '行数上限必须生效：累计预取恰为 N=' + N + ' 行（现状无预取，应 FAIL），实际 ' + p.resultPreviewRows.length)
    assert.strictEqual(p.resultPreviewHasMore, true, '到达 N 行仍有 nextCursor 时必须可按页续取')
    assert.ok(/已加载前 50 行（制品共 100000 行），加载更多仅按页续取/.test(String(p.resultPreviewMoreLabel)),
      '续取提示必须注明"已加载前 N 行（制品共 X 行），加载更多仅按页续取"，实际: ' + JSON.stringify(p.resultPreviewMoreLabel))
  })

  // ================= 反例3（红）：status 非 ACTIVE → 不发 chunks 请求且结构化提示 =================
  await test('反例3(红) 制品 status 非 ACTIVE(EXPIRED/INVALIDATED): 不发 chunks 请求且结构化提示', async () => {
    for (const status of ['EXPIRED', 'INVALIDATED']) {
      resetApi()
      const p = panel()
      datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-dead', status }))
      p.resultArtifacts = [item('art-dead', 100)]
      p.selectedResultRef = 'art-dead'
      await p.openResultArtifactPreview()
      assert.deepStrictEqual(chunkCalls, [],
        'status=' + status + ' 时必须在元数据门拦截、绝不发 chunks 请求（现状无元数据门，应 FAIL）')
      const shown = String(p.resultPreviewError)
      assert.ok(new RegExp('RESULT_ARTIFACT_NOT_ACTIVE').test(shown) && shown.includes(status),
        '必须结构化展示状态门拒绝（错误码 + 状态原文），实际: ' + JSON.stringify(shown))
      assert.strictEqual(p.resultPreviewRows.length, 0, '状态不可读时不得装载任何行')
    }
  })

  // ================= 正例4：nextCursor=null 提前收尾；加载更多按页续取且每页有界 =================
  await test('正例4 nextCursor=null 提前收尾(恰 1 次调用)；加载更多一次点击恰取一页且带 cursor', async () => {
    resetApi()
    const p = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-small', rowCount: 20, chunkCount: 1 }))
    datasetApi.getArtifactChunks = (id, cursor) => {
      chunkCalls.push({ id, cursor })
      return Promise.resolve(page(rowsOf(0, 20), null, 0)) // 单页 20 行即最后一页
    }
    p.resultArtifacts = [item('art-small', 20)]
    p.selectedResultRef = 'art-small'
    await p.openResultArtifactPreview()
    assert.deepStrictEqual(chunkCalls.map(call => call.cursor), [null], 'nextCursor=null 必须提前收尾：仅首页 1 次调用')
    assert.strictEqual(p.resultPreviewRows.length, 20, '全部 20 行装载')
    assert.strictEqual(p.resultPreviewHasMore, false, '最后一页不再提供续取')
    assert.deepStrictEqual(p.resultPreviewColumns, ['地区', '金额'], '列名由 chunk 首页行对象键推断（C1 agent_dataset 行形态）')

    resetApi()
    const q = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-mid', rowCount: 90, chunkCount: 3 }))
    let seq = 0
    datasetApi.getArtifactChunks = (id, cursor) => {
      chunkCalls.push({ id, cursor })
      const index = seq++
      return Promise.resolve(page(rowsOf(index * 30, 30), index < 2 ? 'kc-' + (index + 1) : null, index))
    }
    q.resultArtifacts = [item('art-mid', 90)]
    q.selectedResultRef = 'art-mid'
    await q.openResultArtifactPreview()
    assert.strictEqual(chunkCalls.length, 2, '初始预取有界 2 页')
    assert.strictEqual(q.resultPreviewRows.length, N, '初始预取上限 50 行')
    // F2 修正后的连续分页语义：第 2 页 30 行只消费了 20 行，剩余 10 行必须留待下次"加载更多"，
    // 而不是跳到 kc-2（旧实现会漏掉 r50–r59，正是终审反例）。
    assert.strictEqual(q.resultPreviewPending.length, 10, '块内未消费剩余行必须保留')
    const afterPrefetch = chunkCalls.length
    await q.loadMoreResultArtifactPreview()
    assert.strictEqual(chunkCalls.length, afterPrefetch, '先消费块内剩余行，不得再发起请求')
    assert.strictEqual(q.resultPreviewRows.length, N + 10, '续取先补上被保留的 10 行（连续，无跳行）')
    await q.loadMoreResultArtifactPreview()
    assert.strictEqual(chunkCalls.length, afterPrefetch + 1, '剩余行取尽后才按 cursor 取下一块')
    assert.strictEqual(chunkCalls[chunkCalls.length - 1].cursor, 'kc-2', '续取必须携带上一页 nextCursor')
    assert.strictEqual(q.resultPreviewRows.length, 90, '最终累计 90 行（30+20+10+30）')
    assert.strictEqual(q.resultPreviewHasMore, false, '制品取尽后不再续取')
  })

  // ================= 正例5：高精度字符串原样显示；组件销毁中止在途拉取 =================
  await test('正例5 高精度字符串值原样显示(不物化 Number)；组件销毁中止在途拉取并丢弃迟到响应', async () => {
    resetApi()
    const p = panel()
    const precise = '12345678901234567890.123456789'
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-precise', rowCount: 2, chunkCount: 1 }))
    datasetApi.getArtifactChunks = () => { chunkCalls.push({}); return Promise.resolve(page([{ 地区: '华东', 金额: precise }, { 地区: '华北', 金额: '0.1000000000000000055511151231257827' }], null, 0)) }
    p.resultArtifacts = [item('art-precise', 2)]
    p.selectedResultRef = 'art-precise'
    await p.openResultArtifactPreview()
    const cell = p.resultPreviewRows[0]['金额']
    assert.strictEqual(typeof cell, 'string', '高精度值必须保持字符串形态（F2 契约同口径，绝不物化 Number）')
    assert.strictEqual(p.resultArtifactCellText(cell), precise, '展示文本必须与原文全等（' + precise + '），实际: ' + JSON.stringify(p.resultArtifactCellText(cell)))
    assert.notStrictEqual(typeof p.resultPreviewRows[1]['金额'], 'number', '高精度小数字符串不得被转成 Number')

    resetApi()
    const q = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-hang', rowCount: 100, chunkCount: 1 }))
    const pending = deferred()
    datasetApi.getArtifactChunks = () => { chunkCalls.push({}); return pending.promise }
    q.resultArtifacts = [item('art-hang', 100)]
    q.selectedResultRef = 'art-hang'
    const job = q.openResultArtifactPreview()
    await flush()
    assert.strictEqual(chunkCalls.length, 1, '元数据门通过后发起首页 chunks 请求')
    q.$destroy()
    pending.resolve(page(rowsOf(0, 30), 'kc-1', 0))
    await flush(); await job
    assert.strictEqual(q.resultPreviewRows.length, 0, '组件销毁后在途响应必须整体丢弃（中止拉取语义），实际 ' + q.resultPreviewRows.length)
    assert.strictEqual(q.resultPreviewHasMore, false, '销毁后不得保留续取游标')
    assert.strictEqual(q.resultPreviewLoading, false, '销毁后装载状态复位')
  })

  // ================= 正例6：错误结构化展示不吞；byte_size 容量门不发 chunks 请求 =================
  await test('正例6 chunks 失败错误结构化展示不吞(code/definitive/原文)；byte_size 超容量门同样拦截', async () => {
    resetApi()
    const p = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-err', rowCount: 100, chunkCount: 1 }))
    datasetApi.getArtifactChunks = () => { chunkCalls.push({}); return Promise.reject(Object.assign(new Error('ARTIFACT_CHUNK_HASH_MISMATCH: 块哈希不符'), { code: 409, definitive: true })) }
    p.resultArtifacts = [item('art-err', 100)]
    p.selectedResultRef = 'art-err'
    await p.openResultArtifactPreview()
    const shown = String(p.resultPreviewError)
    assert.ok(shown.includes('ARTIFACT_CHUNK_HASH_MISMATCH') && shown.includes('块哈希不符'),
      'chunks 失败必须结构化展示错误原文（码 + 消息），绝不吞错，实际: ' + JSON.stringify(shown))
    assert.strictEqual(p.resultPreviewLoading, false, '失败后装载状态复位')
    assert.strictEqual(p.resultPreviewRows.length, 0, '失败不装载行')

    resetApi()
    const q = panel()
    datasetApi.getArtifact = () => Promise.resolve(meta({ id: 'art-fat', rowCount: 100, byteSize: 2 * 1024 * 1024 * 1024 }))
    q.resultArtifacts = [item('art-fat', 100)]
    q.selectedResultRef = 'art-fat'
    await q.openResultArtifactPreview()
    assert.deepStrictEqual(chunkCalls, [], 'byte_size 超容量门必须拦截，绝不发 chunks 请求')
    assert.ok(String(q.resultPreviewError).includes('RESULT_ARTIFACT_BUDGET_EXCEEDED'),
      '容量门拒绝必须结构化展示（错误码），实际: ' + JSON.stringify(q.resultPreviewError))
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C4_RESULT_ARTIFACT_PREFETCH_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
