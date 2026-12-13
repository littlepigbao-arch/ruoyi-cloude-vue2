'use strict'
// C4 final-review regression (offline, page-method level): F1–F4.
// Each case reproduces a reviewer counter-example against the CURRENT page/panel logic:
//   F1 (P1) runPersistTask used Promise.all, so a failing progress query rejected the task and
//           released persistBusy while the executor was still running (EXECUTOR_RUNNING=true,
//           PERSIST_BUSY=false). Required: guard stays held until the executor settles.
//   F2 (P2) prefetch kept only the first 50 rows of a 5000-row chunk but advanced to the NEXT
//           cursor, so "load more" jumped to r5000 and dropped r50–r4999. Required: keep the
//           unconsumed remainder (bounded) or an equivalent continuous pagination.
//   F3 (P2) preview ignored storageKind and always requested chunks; inline artifacts are refused
//           by the chunks endpoint (ARTIFACT_NOT_CHUNKED). Required: handle by real storage type.
//   F4 (P2) unknown-batch detection checked journal==='UNKNOWN', but the backend reports
//           status='UNKNOWN' with journal='CHECKPOINT_SAVED' → zero reconcile calls. Required:
//           trigger on the real status contract, keep journal for checkpoint display.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const PAGE = path.join(root, 'src/views/application/agentReport/index.vue')
const PANEL = path.join(root, 'src/views/application/agentReport/components/AgentTaskPanel.vue')

let passed = 0, failed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failed++; console.error('FAIL ' + name + ': ' + e.message) }
}
const tick = (n = 6) => new Promise(resolve => { let i = 0; const step = () => (++i >= n ? resolve() : setTimeout(step, 0)); step() })

const importApi = {}, workbookApi = {}, datasetApi = {}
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
    process: { env: {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn) => { const id = setTimeout(fn, 0); return id }, clearTimeout: id => clearTimeout(id),
    setInterval: () => 0, clearInterval() {},
    require: name => {
      if (name === '@/api/ai/agent') return new Proxy({}, { get: (_, k) => importApi[k] })
      if (name === '@/api/ai/workbook') return new Proxy({}, { get: (_, k) => workbookApi[k] })
      if (name === '@/api/ai/dataset') return new Proxy({}, { get: (_, k) => datasetApi[k] })
      if (name === '@/utils/auth') return { getToken: () => 'c4-review-stub' }
      if (name.startsWith('.')) {
        const target = path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.js'))
        return load(target)
      }
      return {}
    }
  }, { filename: file })
  cache.set(file, module.exports)
  return module.exports
}
function pageOf(file) {
  const c = load(file).default
  const p = c.data()
  for (const [k, v] of Object.entries(c.methods || {})) p[k] = v.bind(p)
  // computed 允许被测试覆盖（否则 selectedArtifact 之类只读计算属性无法设置）
  for (const [k, v] of Object.entries(c.computed || {})) {
    Object.defineProperty(p, k, {
      get() { return this['__override_' + k] !== undefined ? this['__override_' + k] : v.call(this) },
      set(val) { this['__override_' + k] = val },
      configurable: true
    })
  }
  p.$message = { warning() {}, success() {}, error() {}, info() {} }
  p.$modal = { msgError() {}, msgWarning() {}, msgSuccess() {} }
  p.$nextTick = () => Promise.resolve()
  p.$refs = {}
  return p
}
function pageIndex() {
  const p = pageOf(PAGE)
  // 2026-12-11 自动保存默认改为关闭：本 spec 以既有“开启态”页面为基线，显式开启以保留原前提。
  p.autoSaveEnabled = true
  p.persistBusy = false
  p.persistProgress = 0
  p.persistTitle = ''
  p.persistNote = ''
  p.autosaveTimer = null
  p.nextUiFrame = () => Promise.resolve()
  p.cancelExcelImport = () => {}
  // sameWorkspace 逐字段等值比较：页面字段必须与 identity 一致，否则 tracker 会立刻按"工作区已失效"返回
  p.currentDocumentId = 1
  p.currentBranchId = 2
  p.workspaceGeneration = 1
  p.workspaceIdentity = () => ({ workbookId: 1, branchId: 2, generation: 1 })
  p.updatePersistProgress = (pct, title) => { if (title !== undefined) p.persistTitle = title }
  p.waitBatchProgressPoll = () => Promise.resolve()
  return p
}
function pagePanel() {
  const p = pageOf(PANEL)
  p.beginStateChange = () => {}
  p.stateTicket = () => 1
  p.currentTicket = () => true
  return p
}

;(async () => {
  // ================= F1 (P1): progress-query failure must not release the guard =================
  await test('F1 counter-example: progress query fails while executor still runs → persistBusy must stay held', async () => {
    const p = pageIndex()
    let releaseExecutor = null
    const executorGate = new Promise(resolve => { releaseExecutor = resolve })
    let executorStarted = false
    importApi.getEffectBatches = async () => { throw new Error('transport unavailable') }
    importApi.reconcileEffect = async () => ({})
    // 立即挂接拒绝处理：否则 Node 会把未处理的 rejection 当致命错误终止进程
    const task = p.runPersistTask({ title: '保存', effectId: 'eff-1' }, () => { executorStarted = true; return executorGate })
      .then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    await tick(10)
    assert.strictEqual(executorStarted, true, '执行器应已启动')
    // 复现要点：现实现把释放放在 350ms 的 setTimeout 里，必须越过该窗口再断言
    await new Promise(resolve => setTimeout(resolve, 450))
    assert.strictEqual(p.persistBusy, true, '执行器未收敛时 persistBusy 必须保持 true（不得因查询失败在 350ms 后释放保护）')
    const second = await p.runPersistTask({ title: '另一次保存' }, () => Promise.resolve()).then(() => 'accepted', e => 'rejected')
    assert.strictEqual(second, 'rejected', '保护未释放前，第二次保存必须被拒绝')
    releaseExecutor('done')
    await task
    await tick(4)
    assert.strictEqual(p.persistBusy, false, '执行器收敛后必须释放保护')
  })

  // ================= F4 (P2): real UNKNOWN status must trigger reconcile =================
  await test('F4 counter-example: status=UNKNOWN + journal=CHECKPOINT_SAVED must trigger reconcile (real backend shape)', async () => {
    const p = pageIndex()
    let reconcileCalls = 0
    importApi.getEffectBatches = async () => ({
      batches: [{ batchId: 'b0', batchIndex: 0, status: 'UNKNOWN', journal: 'CHECKPOINT_SAVED', journalText: '检查点已保存' }],
      effectStatus: 'SUCCEEDED', actualProgress: 60, totalBatches: 1, persistedCount: 0
    })
    importApi.reconcileEffect = async () => {
      reconcileCalls++
      return { batches: [{ batchId: 'b0', batchIndex: 0, status: 'PERSISTED', journal: 'BATCH_PERSISTED' }], effectStatus: 'SUCCEEDED', actualProgress: 100, totalBatches: 1, persistedCount: 1 }
    }
    await p.trackEffectBatchProgress('eff-9', p.workspaceIdentity(), () => false)
    assert.strictEqual(reconcileCalls, 1, '真实 UNKNOWN 形态必须触发一次 reconcileEffect，实际: ' + reconcileCalls)
  })

  // ================= F2 (P2): prefetch must not skip the rest of a large chunk =================
  await test('F2 counter-example: 5000-row chunk → load more continues at r50 (never jumps to r5000)', async () => {
    const p = pagePanel()
    const chunkRows = Array.from({ length: 5000 }, (_, i) => ({ id: 'r' + i }))
    const calls = []
    datasetApi.getArtifact = async () => ({ status: 'ACTIVE', rowCount: 5000, byteSize: 4096, storageKind: 'chunked' })
    datasetApi.getArtifactChunks = async (id, cursor) => {
      calls.push(cursor === undefined ? null : cursor)
      if (cursor === null || cursor === undefined) return { rows: chunkRows, nextCursor: 'c1' }
      return { rows: [], nextCursor: null }
    }
    p.resultArtifacts = [{ selection: { resultRef: 'art-1' }, columns: ['id'], rowCount: 5000 }]
    p.selectedResultRef = 'art-1'
    await p.openResultArtifactPreview()
    assert.strictEqual(p.resultPreviewRows.length, 50, '首屏必须只取 50 行')
    await p.loadMoreResultArtifactPreview()
    const rows = p.resultPreviewRows
    assert.ok(rows.length > 50, '加载更多必须追加行')
    assert.strictEqual(rows[50].id, 'r50', '第 51 行必须是 r50（连续分页），实际: ' + (rows[50] && rows[50].id))
    assert.ok(!rows.slice(50).some(r => r.id === 'r5000'), '不得跳过 r50–r4999 直接取 r5000')
  })

  // ================= F3 (P2): inline artifacts must not be sent to the chunks endpoint =================
  await test('F3 counter-example: inline artifact must not call chunks; limitation must be explicit', async () => {
    const p = pagePanel()
    let chunkCalls = 0
    datasetApi.getArtifact = async () => ({ status: 'ACTIVE', rowCount: 10, byteSize: 128, storageKind: 'inline' })
    datasetApi.getArtifactChunks = async () => { chunkCalls++; throw new Error('ARTIFACT_NOT_CHUNKED: 仅分块制品支持逐块读取') }
    p.resultArtifacts = [{ selection: { resultRef: 'art-inline' }, columns: ['id'], rowCount: 10 }]
    p.selectedResultRef = 'art-inline'
    await p.openResultArtifactPreview()
    assert.strictEqual(chunkCalls, 0, 'inline 制品不得请求 chunks 接口')
    assert.ok(/inline/i.test(String(p.resultPreviewError)), '必须明确说明 inline 存储不支持分块预览，实际: ' + p.resultPreviewError)
  })

  console.log(JSON.stringify({ passed, failed, scope: 'OFFLINE_PAGE_METHOD_C4_REVIEW_F1_F4' }))
  process.exitCode = failed ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
