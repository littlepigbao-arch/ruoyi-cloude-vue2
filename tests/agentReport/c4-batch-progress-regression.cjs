'use strict'
// C4 前端收口·切片 3 回归：分段进度"真实数量非定时增长"（失败先行）。
// 红线史实：runPersistTask 用 setInterval 每 900ms 假增量（<88 时 +2/+1）并在完成时无条件置 100，
// 与服务端 C2 批次真实进度（GET /ai/agent/effects/{effectId}/batches 的 actualProgress/totalBatches/
// persistedCount/effectStatus）完全无关；批次 journal=UNKNOWN 时客户端也从未请求服务端核实。
// 复用 c4-import-routing / b10-import-ui 的 .vue 装载模式（babel 抽 <script> + vm + data()/methods 绑定），
// '@/api/ai/agent' 为可控桩（agentApi），轮询等待 waitBatchProgressPoll 由各测试重编程
// （c4-import-routing 的 waitServerImportPoll 同款模式）。新逻辑不得依赖 setInterval 返回值
//（c4-autosave-timing 沙箱 setInterval 恒返回 0），本 spec 的 interval 记录桩同时验证这一点。
// 覆盖：
//   反例1（红）runPersistTask 不得安排定时器假增量（现状 setInterval 每 900ms +2/+1 应 FAIL）
//   反例2（红）effectId 任务进度必须来自服务端 actualProgress（mock 依次 0→37→100；现状恒 99/100 应 FAIL）；
//              totalBatches/persistedCount/effectStatus 必须出现在状态消息；执行器完成后必须等批次终态
//   反例3（红）批次 journal=UNKNOWN → 必须调用 reconcileEffect(effectId, 2) 服务端核实（现状从不调用应 FAIL），
//              且绝不出现"回滚"本地判定文案
//   正例4 无 effectId 既有任务：仅"开始(5)→完成(100)"两个真实锚点，中间不显示递增数字，
//        遮罩文案注明"处理中（无批次计数）"，不轮询批次；字符串标题路径照旧（b10-draft 桩路径兼容）
//   正例5 轮询有界超时（1s × 300 次 = 5min）→ 结构化 BATCH_PROGRESS_TIMEOUT，绝不假完成置 100
// 边界（实施方案 C4 切片 3）：只动前端；后端批次派发通道（claim/receipt HTTP）缺失、C2 批次开关默认关
// 记录为依赖事实。controlled-write-executor.js / AgentTaskPanel.vue / api 既有方法 / 既有 spec 全部禁改。
// 无真实浏览器/无后端/无网络。
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert')
const root = path.resolve(__dirname, '../..')
const babel = require(path.join(root, 'node_modules/@babel/core'))
const plugin = require(path.join(root, 'node_modules/@babel/plugin-transform-modules-commonjs'))
const sourceRoot = process.env.A1_SOURCE_ROOT || root
const dir = path.join(sourceRoot, 'src/views/application/agentReport')

let failures = 0, passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) } catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.stack) }
}

// ---------- .vue 装载（c4-import-routing 模式 + '@/api/ai/agent' 可控桩） ----------
let agentApi = {}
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
    setTimeout: () => 0, clearTimeout: () => {},
    // 记录桩：反例1 行为级取证（触发 fn 观察进度是否被定时器改变）；不依赖返回值语义。
    setInterval: (fn, delay) => { intervals.push({ fn, delay }); return intervals.length },
    clearInterval: () => {},
    require: name => {
      if (name === '@/api/ai/agent') return agentApi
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
let intervals = []
function page() {
  const c = load(path.join(dir, 'index.vue')).default
  const p = c.data()
  for (const [k, v] of Object.entries(c.methods)) p[k] = v.bind(p)
  // 2026-12-11 自动保存默认改为关闭：本 spec 以既有“开启态”页面为基线，显式开启以保留原前提。
  p.autoSaveEnabled = true
  p.errors = []
  p.$modal = { msgError: e => p.errors.push(String(e)), msgWarning() {}, msgSuccess() {} }
  // 进度层先显示的 UI 帧等待桩（b10-import-ui 同款）；批次轮询等待由各测试重编程。
  p.nextUiFrame = async () => {}
  return p
}

// ---------- 可控 api 桩与批次进度视图夹具（C2 progressView 契约） ----------
let batchCalls = [], reconcileCalls = [], batchQueue = [], reconcileQueue = [], waitCalls = [], batchDefault = null
function resetApi() {
  batchCalls = []; reconcileCalls = []; batchQueue = []; reconcileQueue = []; waitCalls = []; batchDefault = null; intervals = []
  agentApi = {
    agentCapabilities: () => Promise.resolve({}),
    agentWorkspace: () => Promise.resolve({}),
    activeAgent: () => Promise.resolve({}),
    getAgent: () => Promise.resolve({}),
    agentRequest: () => Promise.resolve({}),
    getEffectBatches: effectId => {
      batchCalls.push(effectId)
      return Promise.resolve(batchQueue.length ? batchQueue.shift() : batchDefault)
    },
    reconcileEffect: (effectId, transportVersion) => {
      reconcileCalls.push([effectId, transportVersion])
      return Promise.resolve(reconcileQueue.length ? reconcileQueue.shift() : batchDefault)
    }
  }
}
// C2 progressView：顶层 runId/effectId/status/totalBatches/effectStatus/batches[]/persistedCount/
// actualProgress/nextBatchIndex/journalRule/checkpoint{state,batchIndex,...}；批次 journal 三态。
const BATCH = (index, journal) => ({
  batchId: 'b-' + index, batchIndex: index, chunkRef: 'chunk-' + index, chunkRows: 100,
  verificationSpecId: 'vs-' + index, status: journal === 'BATCH_PERSISTED' ? 'PERSISTED' : 'PENDING', journal
})
const view = over => Object.assign({
  runId: 'run-1', effectId: 'effect-x', status: 'RUNNING', totalBatches: 4, effectStatus: 'RUNNING',
  batches: [], persistedCount: 0, actualProgress: 0, nextBatchIndex: 0,
  journalRule: 'PERSISTED→BATCH_PERSISTED；未物化→CHECKPOINT_SAVED；未知态→UNKNOWN（需服务端核实）',
  checkpoint: { state: 'ACTIVE', batchIndex: 0 }
}, over)
// 轮询等待门：生产为 1s 定时，沙箱按轮放行，逐轮观察真实进度（不可一次放行到底）。
function gateWait(p) {
  const gates = []
  p.waitBatchProgressPoll = ms => { waitCalls.push(ms); return new Promise(resolve => gates.push(() => resolve())) }
  return () => { const g = gates.shift(); if (g) g() }
}
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)) }

;(async () => {
  // ================= 反例1（红）：无定时器假增量 =================
  await test('反例1(红) runPersistTask 无定时器假增量：任务安排的 interval 触发后进度不得变化、不得安排 setInterval', async () => {
    resetApi()
    const p = page()
    const task = p.runPersistTask('正在保存表格…', async () => ({ code: 200, data: {} }))
    const startAnchor = p.persistProgress
    for (const interval of intervals) interval.fn() // 现状：setInterval 每 900ms 假增量 +2/+1
    assert.strictEqual(p.persistProgress, startAnchor,
      'runPersistTask 安排的定时器不得改变进度（现状 setInterval 假增量 ' + startAnchor + '→' + p.persistProgress + '，应 FAIL）')
    assert.strictEqual(intervals.length, 0,
      'runPersistTask 不得安排 setInterval 假增量定时器，实际 ' + intervals.length + ' 个')
    await flush(); await task
    assert.strictEqual(p.persistProgress, 100, '完成真实锚点 100')
    assert.strictEqual(p.persistTitle, '保存完成', '完成锚点文案')
  })

  // ================= 反例2（红）：effectId 任务进度必须来自服务端 actualProgress =================
  await test('反例2(红) effectId 任务: progress maps actualProgress 0→37→100, 批次计数进状态消息, 完成必须等终态', async () => {
    resetApi()
    const p = page()
    const release = gateWait(p)
    batchQueue.push(view({ totalBatches: 8, persistedCount: 0, actualProgress: 0, effectStatus: 'RUNNING', batches: [BATCH(0, 'CHECKPOINT_SAVED'), BATCH(1, 'CHECKPOINT_SAVED')] }))
    batchQueue.push(view({ totalBatches: 8, persistedCount: 3, actualProgress: 37, effectStatus: 'RUNNING', checkpoint: { state: 'CHECKPOINT_SAVED', batchIndex: 2 }, batches: [BATCH(0, 'BATCH_PERSISTED'), BATCH(1, 'BATCH_PERSISTED'), BATCH(2, 'BATCH_PERSISTED'), BATCH(3, 'CHECKPOINT_SAVED')] }))
    batchQueue.push(view({ totalBatches: 8, persistedCount: 8, actualProgress: 100, effectStatus: 'SUCCEEDED', checkpoint: { state: 'COMMITTED', batchIndex: 8 }, batches: [0, 1, 2, 3, 4, 5, 6, 7].map(i => BATCH(i, 'BATCH_PERSISTED')) }))
    const settled = { done: false, error: null }
    // 调用方在任务描述对象上携带 effectId（runPersistTask 签名保持 (title, executor) 不变）
    const task = p.runPersistTask({ title: '正在应用批次结果…', effectId: 'effect-batch' }, async () => ({ code: 200, data: {} }))
    task.then(() => { settled.done = true }, e => { settled.done = true; settled.error = e })
    await flush()
    release(); await flush() // 第 1 轮：actualProgress 0
    assert.strictEqual(p.persistProgress, 0,
      '第 1 轮进度必须等于服务端 actualProgress=0，实际 ' + p.persistProgress + '（现状由 setInterval 假增量/无条件置 100 驱动，应 FAIL）')
    assert.deepStrictEqual(batchCalls, ['effect-batch'], '必须轮询 getEffectBatches(effectId)')
    assert.ok(/批次 0\/8 已物化/.test(String(p.persistTitle)), '状态消息必须展示 persistedCount/totalBatches，实际: ' + p.persistTitle)
    assert.ok(/effectStatus: RUNNING/.test(String(p.persistTitle)), '状态消息必须展示 effectStatus，实际: ' + p.persistTitle)
    release(); await flush() // 第 2 轮：actualProgress 37
    assert.strictEqual(p.persistProgress, 37,
      '第 2 轮进度必须等于服务端 actualProgress=37，实际 ' + p.persistProgress + '（现状恒 99/100，应 FAIL）')
    assert.ok(/批次 3\/8 已物化/.test(String(p.persistTitle)), '状态消息必须展示 3/8 批次计数，实际: ' + p.persistTitle)
    assert.ok(/检查点已保存/.test(String(p.persistTitle)), 'checkpoint.state=CHECKPOINT_SAVED 必须展示"检查点已保存"，实际: ' + p.persistTitle)
    assert.strictEqual(settled.done, false, '执行器已完成但批次未到终态：任务必须等待服务端终态，不得提前置 100（现状应 FAIL）')
    release(); await flush() // 第 3 轮：actualProgress 100 + SUCCEEDED 终态
    assert.strictEqual(settled.done, true, '批次到达 SUCCEEDED 终态后任务必须完成')
    assert.strictEqual(settled.error, null, '终态完成不得携带错误，实际: ' + (settled.error && settled.error.message))
    assert.strictEqual(p.persistProgress, 100, '服务端真实回执 100')
    assert.strictEqual(batchCalls.length, 3, '必须逐轮真实轮询 3 次')
    assert.deepStrictEqual(waitCalls, [1000, 1000, 1000], '轮询间隔必须 1s，实际: ' + JSON.stringify(waitCalls))
    assert.deepStrictEqual(reconcileCalls, [], '无 UNKNOWN 批次不得触发 reconcile')
  })

  // ================= 反例3（红）：journal=UNKNOWN → 服务端核实，绝不本地判定回滚 =================
  await test('反例3(红) journal=UNKNOWN: reconcileEffect(effectId, 2) called, 核实结果展示, 绝不出现"回滚"本地判定', async () => {
    resetApi()
    const p = page()
    const release = gateWait(p)
    batchQueue.push(view({ totalBatches: 4, persistedCount: 1, actualProgress: 10, effectStatus: 'RUNNING', batches: [BATCH(0, 'BATCH_PERSISTED'), BATCH(1, 'UNKNOWN'), BATCH(2, 'CHECKPOINT_SAVED')] }))
    reconcileQueue.push(view({ totalBatches: 4, persistedCount: 2, actualProgress: 60, effectStatus: 'RUNNING', checkpoint: { state: 'CHECKPOINT_SAVED', batchIndex: 2 }, batches: [BATCH(0, 'BATCH_PERSISTED'), BATCH(1, 'BATCH_PERSISTED'), BATCH(2, 'CHECKPOINT_SAVED')] }))
    batchQueue.push(view({ totalBatches: 4, persistedCount: 4, actualProgress: 100, effectStatus: 'SUCCEEDED', checkpoint: { state: 'COMMITTED', batchIndex: 4 }, batches: [0, 1, 2, 3].map(i => BATCH(i, 'BATCH_PERSISTED')) }))
    const settled = { done: false, error: null }
    const task = p.runPersistTask({ title: '正在应用批次结果…', effectId: 'effect-unknown' }, async () => ({ code: 200, data: {} }))
    task.then(() => { settled.done = true }, e => { settled.done = true; settled.error = e })
    await flush()
    release(); await flush() // 第 1 轮：发现 UNKNOWN → reconcile
    assert.deepStrictEqual(reconcileCalls, [['effect-unknown', 2]],
      '批次 journal=UNKNOWN 必须调用 reconcileEffect(effectId, 2) 请求服务端核实（现状从不调用，应 FAIL），实际: ' + JSON.stringify(reconcileCalls))
    const observed1 = String(p.persistTitle) + ' | ' + String(p.persistNote)
    assert.ok(observed1.includes('核实'), '必须展示"已请求服务端核实"提示，实际: ' + observed1)
    release(); await flush() // 第 2 轮：核实后终态
    assert.strictEqual(settled.done, true, '服务端核实后批次继续到终态，任务完成')
    assert.strictEqual(settled.error, null)
    assert.strictEqual(p.persistProgress, 100)
    assert.deepStrictEqual(reconcileCalls, [['effect-unknown', 2]], '同一 UNKNOWN 批次只核实一次，不得重复 reconcile')
    const observed = [String(p.persistTitle), String(p.persistNote)].concat(p.errors).join(' | ')
    assert.ok(!observed.includes('回滚'), '客户端绝不单方面宣布回滚（语义=需服务端核实），实际展示: ' + observed)
  })

  // ================= 正例4：无 effectId 双真实锚点 + b10 字符串路径兼容 =================
  await test('正例4 无 effectId 任务: 仅开始(5)→完成(100)真实锚点, 无中间百分比, 遮罩注明无批次计数, 不轮询', async () => {
    resetApi()
    const p = page()
    let midProgress = null, midTitle = null
    // 字符串标题路径与既有调用方/b10-draft 桩形态一致（(title, executor)，executor 收 update）
    const task = p.runPersistTask('正在保存表格…', async update => {
      update(42, '正在生成表格快照…')
      midProgress = p.persistProgress
      midTitle = p.persistTitle
      return { code: 200, data: {} }
    })
    const noteDuringTask = p.persistNote
    await flush(); await task
    assert.strictEqual(noteDuringTask, '处理中（无批次计数）', '遮罩文案必须注明"处理中（无批次计数）"，实际: ' + JSON.stringify(noteDuringTask))
    assert.strictEqual(midProgress, 5, '无 effectId 任务绝不伪造中间百分比：update(42) 不得驱动进度条（现状 42，应 FAIL），实际 ' + midProgress)
    assert.strictEqual(midTitle, '正在生成表格快照…', '阶段状态文案必须保留透传')
    assert.strictEqual(batchCalls.length, 0, '无 effectId 不得轮询批次')
    assert.strictEqual(reconcileCalls.length, 0, '无 effectId 不得触发 reconcile')
    assert.strictEqual(p.persistProgress, 100, '完成真实锚点 100')
    assert.strictEqual(p.persistTitle, '保存完成', '完成锚点文案')
    assert.strictEqual(p.persistNote, '', '完成后清空批次计数备注')
  })

  // ================= 正例5：轮询有界超时 → 结构化 BATCH_PROGRESS_TIMEOUT，不假完成 =================
  await test('正例5 轮询有界超时(1s×300=5min): structured BATCH_PROGRESS_TIMEOUT, 绝不置 100 假完成', async () => {
    resetApi()
    const p = page()
    p.waitBatchProgressPoll = ms => { waitCalls.push(ms); return Promise.resolve() } // 无门:连转 300 次
    batchDefault = view({ totalBatches: 6, persistedCount: 2, actualProgress: 33, effectStatus: 'RUNNING', batches: [BATCH(0, 'BATCH_PERSISTED'), BATCH(1, 'BATCH_PERSISTED')] })
    await assert.rejects(
      () => p.runPersistTask({ title: '正在应用批次结果…', effectId: 'effect-slow' }, async () => ({ code: 200, data: {} })),
      error => error && error.code === 'BATCH_PROGRESS_TIMEOUT',
      '有界超时必须报结构化 BATCH_PROGRESS_TIMEOUT 而非假完成（现状无条件置 100，应 FAIL）')
    assert.notStrictEqual(p.persistProgress, 100, '超时路径绝不置 100 假完成，实际 ' + p.persistProgress)
    assert.ok(String(p.persistNote).includes('BATCH_PROGRESS_TIMEOUT'), '失败备注必须携带结构化错误码，实际: ' + p.persistNote)
    assert.strictEqual(p.persistTitle, '保存失败', '超时任务必须以失败文案收尾，实际: ' + p.persistTitle)
    assert.strictEqual(batchCalls.length, 300, '轮询必须有界 300 次（5min），实际 ' + batchCalls.length)
    assert.strictEqual(waitCalls.length, 300, '等待次数必须有界 300，实际 ' + waitCalls.length)
    for (const ms of waitCalls) assert.strictEqual(ms, 1000, '轮询间隔必须 1s，实际: ' + ms)
  })

  console.log(JSON.stringify({ passed, failures, scope: 'C4_BATCH_PROGRESS_VM_SANDBOX_NO_BROWSER_NO_BACKEND_NO_NETWORK' }))
  process.exitCode = failures ? 1 : 0
})().catch(e => { console.error(e); process.exitCode = 1 })
