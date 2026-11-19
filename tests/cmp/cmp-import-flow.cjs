// 工作台导入行为回归（TASK-CMP-UX-IMPORT-02 §6）。
// 真实执行当前 index.vue 的 data/computed/methods；仅用 API 替身控制时序。
// 注意：不用"立即 resolve"冒充慢请求，也不让异步用例静默通过（结束时显式 exit）。
'use strict'
const path = require('path')
const fs = require('fs')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '../..')
const SFC_PATH = path.resolve(ROOT, 'src/views/cmp/index.vue')
const SFC = fs.readFileSync(SFC_PATH, 'utf8')

let passed = 0
let failures = 0
async function test (name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

// ---------------- API 替身
const queue = require(path.resolve(ROOT, 'src/api/cmp/importQueue'))
const calls = { upload: 0, createJob: 0, list: 0, job: 0 }
let uploadImpl = null
let createJobImpl = null
let listImpl = null
let jobImpl = null
// 完整核验（view=full）可单独脚本化；未配置时回落到 jobImpl（旧夹具语义）
let verifyImpl = null

// TASK-CMP-STATUS-QUERY-03：getParseJob 现在带 {view} 选项。
// 本夹具按"同一 job 响应"配置（兼容旧用例），但**记录每次调用的 view**，
// 让"轮询是否只走轻量状态"可以直接断言，而不是靠字符串匹配源码。
const viewLog = []
const cmpApi = {
  uploadDocument: function () { calls.upload++; return uploadImpl.apply(null, arguments) },
  createParseJob: function () { calls.createJob++; return createJobImpl.apply(null, arguments) },
  listDocuments: function () { calls.list++; return listImpl.apply(null, arguments) },
  getParseJob: function (jobId, options) {
    calls.job++
    const view = (options && options.view) || 'default'
    viewLog.push(view)
    if (view === 'full') {
      // 完整核验可单独配置；未配置时按"同一 job 响应"回落（与旧用例意图一致）
      if (typeof verifyImpl === 'function') return verifyImpl.apply(null, arguments)
      return jobImpl.apply(null, arguments)
    }
    // 轻量状态：服务端恒 resultVerification=NOT_CHECKED / resultAvailable=false。
    // 夹具仍可按需给出 nativeState，但**不得**把 resultAvailable=true 透传成核验结论。
    return jobImpl.apply(null, arguments).then(function (r) {
      if (r && r.ok && r.data) {
        return { ok: true, data: Object.assign({}, r.data, { resultVerification: 'NOT_CHECKED', resultAvailable: false }) }
      }
      return r
    })
  }
}

function loadOptions () {
  const src = SFC.slice(SFC.indexOf('<script>') + 8, SFC.lastIndexOf('</script>'))
  const code = src
    .replace(/^import\s*\{([\s\S]*?)\}\s*from\s+'([^']+)'\s*;?\s*$/gm, "const {$1} = require('$2');")
    .replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, "const $1 = require('$2');")
    .replace('export default {', 'module.exports = {')
  const stub = (spec) => {
    if (spec === '@/api/cmp/request') return cmpApi
    if (spec === '@/api/cmp/state') return require(path.resolve(ROOT, 'src/api/cmp/state'))
    if (spec === '@/api/cmp/importQueue') return require(path.resolve(ROOT, 'src/api/cmp/importQueue'))
    if (spec === '@/api/cmp/jobStatus') return require(path.resolve(ROOT, 'src/api/cmp/jobStatus'))
    if (spec === '@/api/cmp/flightCoalesce') return require(path.resolve(ROOT, 'src/api/cmp/flightCoalesce'))
    throw new Error('unexpected import: ' + spec)
  }
  const m = { exports: null }
  new Function('module', 'require', code)(m, stub)
  return m.exports
}
const opts = loadOptions()

function makeVm () {
  const vm = Object.assign({}, opts.data(), opts.methods)
  vm.destroyed = false
  Object.keys(opts.computed || {}).forEach(function (n) {
    Object.defineProperty(vm, n, { configurable: true, get: function () { return opts.computed[n].call(vm) } })
  })
  vm.$router = { push: function () {} }
  // 非 Vue 环境下 $set 的等价实现（真实实例由 cmp-workbench-reactivity 覆盖）
  vm.$set = function (obj, key, val) { obj[key] = val; return val }
  return vm
}

function file (name, size) {
  return { name: name, size: size === undefined ? 1024 : size }
}

function tick (ms) { return new Promise(function (r) { setTimeout(r, ms || 0) }) }

/**
 * 等待"轮询→完整核验"链路结算。
 * 本批轮询只发轻量状态（异步），到达 SUCCEEDED 后**另起**有界完整核验（并发闸门内），
 * 两段都在 Promise 链上，tickPoll 返回时核验可能尚未落地——测试必须等到结论出现，
 * 否则会把"未结算"误读成"未核验"。
 */
async function settle (vm, tries) {
  const n = typeof tries === 'number' ? tries : 40
  for (let i = 0; i < n; i++) {
    await tick(5)
    const pending = vm.rowList.some(function (r) {
      return r.nativeState === 'SUCCEEDED' && !r.verificationState
    })
    if (!pending) return
  }
}

/** 配置完整核验（view=full）响应；未配置时回落 jobImpl。 */
function setVerify (fn) { verifyImpl = fn }

function resetApi (over) {
  calls.upload = calls.createJob = calls.list = calls.job = 0
  viewLog.length = 0
  verifyImpl = (over && over.verify) || null
  uploadImpl = (over && over.upload) || function () { return Promise.resolve({ ok: true, data: { documentId: 'DOC1', displayName: 'a.pdf', sizeBytes: 1024 } }) }
  createJobImpl = (over && over.createJob) || function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'JOB1', nativeState: 'QUEUED' } }) }
  listImpl = (over && over.list) || function () { return Promise.resolve({ ok: true, data: { rows: [], total: 0 } }) }
  jobImpl = (over && over.job) || function () { return Promise.resolve({ ok: true, data: { nativeState: 'RUNNING' } }) }
}

;(async () => {
  // ============ 选定即入列
  await test('valid file appears as a row immediately (before network completes)', async function () {
    let releaseUpload
    const pending = new Promise(function (r) { releaseUpload = r })
    resetApi({ upload: function () { return pending } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    // 不等上传结束：行必须已存在
    assert.strictEqual(vm.localRows.length, 1, '选定合法文件后应立即出现本地行')
    assert.strictEqual(vm.rowList.length, 1)
    assert.strictEqual(vm.rowList[0].stage, 'uploading', '应自动开始上传，无需再点提交')
    assert.strictEqual(calls.upload, 1, '自动上传只发一次')
    releaseUpload({ ok: true, data: { documentId: 'DOC1' } })
    await tick(10)
  })

  await test('illegal file is rejected without any request', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.docx') })
    assert.strictEqual(vm.localRows.length, 0, '非法文件不入列')
    assert.ok(/pdf/i.test(vm.uploadError), '应显示原因')
    assert.strictEqual(calls.upload, 0, '不发请求')
  })

  await test('cancel (no file) creates no row', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({})
    assert.strictEqual(vm.localRows.length, 0)
    assert.strictEqual(calls.upload, 0)
  })

  // ============ 上传成功 → 自动解析一次
  await test('upload success auto-creates exactly one parse job', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    assert.strictEqual(calls.upload, 1)
    assert.strictEqual(calls.createJob, 1, '上传成功后自动创建一次解析任务')
    assert.strictEqual(vm.localRows[0].stage, 'job_submitted')
    assert.strictEqual(vm.localRows[0].cmpJobId, 'JOB1')
  })

  await test('re-entering ensureParseJob does not create a second job', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    await vm.ensureParseJob(vm.localRows[0])
    await vm.ensureParseJob(vm.localRows[0])
    assert.strictEqual(calls.createJob, 1, '已有 cmpJobId 时不得重复创建')
  })

  await test('same document re-uses the same idempotency key', async function () {
    resetApi()
    const keys = []
    createJobImpl = function (docId, key) {
      keys.push(key)
      return Promise.resolve({ ok: true, data: { cmpJobId: 'JOB' + keys.length } })
    }
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    const first = vm.idempotencyKeys.DOC1
    vm.localRows[0].cmpJobId = null
    vm.localRows[0].stage = 'uploaded'
    await vm.ensureParseJob(vm.localRows[0])
    assert.strictEqual(vm.idempotencyKeys.DOC1, first, '幂等键必须复用，不得每次换新键')
  })

  // ============ 上传结果未知
  await test('upload response lost is marked unknown, NOT retried', async function () {
    resetApi({ upload: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'timeout', httpStatus: 0 }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    assert.strictEqual(vm.localRows[0].stage, 'upload_unknown')
    assert.strictEqual(calls.upload, 1, '不得自动重发上传')
    assert.strictEqual(calls.createJob, 0, '未确认存储不得创建解析任务')
  })

  await test('definite upload rejection is FAILED not unknown', async function () {
    resetApi({ upload: function () { return Promise.resolve({ ok: false, kind: 'VALIDATION', message: '非法', httpStatus: 422 }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    assert.strictEqual(vm.localRows[0].stage, 'failed', '明确拒绝不标记为"待核对"')
    assert.strictEqual(calls.createJob, 0)
  })

  await test('job creation response lost keeps key and does not create second job', async function () {
    resetApi({ createJob: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'timeout', httpStatus: 0 }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    assert.strictEqual(vm.localRows[0].stage, 'job_unknown')
    assert.strictEqual(calls.createJob, 1, '不换键盲目重试')
    assert.ok(vm.idempotencyKeys.DOC1, '幂等键必须保留供后续同键核对')
  })

  // ============ 两段进度
  await test('100% upload bytes is upload_processing, not complete', async function () {
    let onProg
    let release
    const pending = new Promise(function (r) { release = r })
    resetApi({ upload: function (f, n, cb) { onProg = cb; return pending } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf', 1000) })
    onProg({ loaded: 1000, total: 1000 })
    assert.strictEqual(vm.localRows[0].stage, 'upload_processing', '字节发完不等于已存储')
    assert.strictEqual(vm.uploadOf(vm.localRows[0]).text, '存储处理中', '上传列独立投影')
    // 历史旁证：导入队列自身的阶段文案（本批起上传类阶段不再借解析列展示）
    assert.strictEqual(queue.jobDisplayOf(vm.localRows[0]).text, '未提交解析')
    release({ ok: true, data: { documentId: 'DOC1' } })
    await tick(10)
  })

  await test('job stage text never fabricates a percentage', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    const d = vm.parseOf(vm.localRows[0])
    assert.ok(!/%/.test(d.text), '解析状态不得显示伪造百分比：' + d.text)
  })

  // ============ 合并与恢复
  await test('server row with same documentId merges into one row', async function () {
    resetApi({ list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', displayName: 'a.pdf' }], total: 1 } }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(40)
    assert.strictEqual(vm.rowList.length, 1, '不得出现本地行 + 服务器行两行')
    assert.strictEqual(vm.rowList[0].cmpJobId, 'JOB1', '合并后的行必须保留任务状态')
  })

  await test('active row without documentId survives a list refresh', async function () {
    let release
    const pending = new Promise(function (r) { release = r })
    resetApi({ upload: function () { return pending }, list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'OLD1' }], total: 1 } }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await vm.loadDocuments()
    assert.strictEqual(vm.rowList.length, 2, '活动行 + 服务器行都在')
    assert.ok(vm.rowList[0].clientUploadId, '活动行固定在顶部')
    assert.strictEqual(vm.rowList[1].documentId, 'OLD1')
    release({ ok: true, data: { documentId: 'DOC1' } })
    await tick(10)
  })

  await test('server summary restores job state after reload', async function () {
    resetApi({ list: function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultAvailable: true, verified: false } }], total: 1 } })
    } })
    const vm = makeVm()
    await vm.loadDocuments()
    const row = vm.rowList[0]
    assert.strictEqual(row.cmpJobId, 'J1')
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：**本批有意改变**——列表"解析完成"只表示任务终态；
    // 原 P1-3A 的实质（摘要不得带来核验结论）保留。
    assert.strictEqual(vm.parseOf(row).text, '解析完成')
    assert.strictEqual(row.verificationState || null, null, '摘要不得产生核验结论')
  })

  // ============ 轮询
  await test('polling stops on destroy and is bounded', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    vm.destroyed = true
    vm.stopPolling()
    const before = calls.job
    await tick(60)
    assert.ok(calls.job - before <= 1, '离页后不得继续轮询')
  })

  await test('polling failure keeps last known state', async function () {
    resetApi({ job: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'x' }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(30)
    // 停止自动轮询，避免与手动触发的中断互相干扰（验证的是单轮行为）
    vm.destroyed = false
    vm.stopPolling()
    while (vm.polling) { await tick(5) }
    vm.pollAttempt = 0
    // 轮询写回的是**本地行**（__localRow），断言针对本地行与再次计算出的显示行
    vm.localRows[0].nativeState = 'RUNNING'
    await vm.tickPoll()
    await settle(vm)
    assert.strictEqual(vm.localRows[0].nativeState, 'RUNNING', '保持最后已知状态')
    assert.ok(/同步失败/.test(vm.localRows[0].errorText), '应标记同步未知')
    // 用户看到的行必须反映更新（rowList 重新计算后仍能看到）
    assert.ok(/同步失败/.test(vm.rowList[0].errorText), '显示行必须反映轮询结果')
  })


  // ================= .cux2 P1-3A：不得等待后端不存在的 verified 字段
  await test('P1-3A 列表对终态任务零查询，也不产生核验结论', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：**本批有意改变**。
    // 旧断言要求列表对 SUCCEEDED 触发一次 full 才显示"完成"；本批取消该行为：
    //   - "解析完成"只表示任务执行终态（来自数据库摘要）；
    //   - 列表**不**发起 getParseJob、**不**发起 full、**不**设置核验结论。
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED' } }], total: 1 } }) },
      job: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED' } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling(); while (vm.polling) { await tick(5) }
    const before = calls.job
    vm.pollAttempt = 0
    vm.polling = false
    await vm.tickPoll()
    await tick(30)
    assert.strictEqual(calls.job, before, '终态任务不得触发任何任务查询')
    assert.strictEqual(viewLog.filter(function (v) { return v.view === 'full' }).length, 0,
      '列表不得发起完整核验（full）')
    const row = vm.rowList[0]
    assert.strictEqual(vm.parseOf(row).text, '解析完成', '任务终态显示为解析完成')
    assert.strictEqual(row.verificationState || null, null, '列表不得产生核验结论')
    assert.notStrictEqual(row.resultAvailable, true, '列表不得宣称结果可用')
    vm.stopPolling()
  })

  await test('P1-3A SUCCEEDED 显示任务终态，但不得产生结果可用性结论', async function () {
    resetApi()
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(40)
    const row = vm.localRows[0]
    row.nativeState = 'SUCCEEDED'
    row.resultAvailable = false
    assert.strictEqual(vm.parseOf(row).text, '解析完成')
    assert.strictEqual(row.resultAvailable, false, '列表不得把任务终态当成结果可用')
  })

  await test('P1-3A list summary is NOT treated as verified completion', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：列表摘要仍不得带来核验结论；
    // 但"解析完成"现在只表示任务终态，所以断言改为"摘要不改写 resultAvailable"。
    resetApi({ list: function () {
      return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultAvailable: true } }], total: 1 } })
    } })
    const vm = makeVm()
    await vm.loadDocuments()
    const row = vm.rowList[0]
    // §5.2：文案改为任务终态；摘要仍不得升级成"结果可用"或核验结论。
    assert.strictEqual(vm.parseOf(row).text, '解析完成')
    assert.strictEqual(row.verificationState || null, null, '摘要不得升级为已核验')
    assert.notStrictEqual(row.resultAvailable, true, '摘要不得宣称结果可用')
  })

  // ================= .cux2 P1-3B：纯服务器行轮询写回不丢失
  await test('P1-3B server-only row keeps polled state across recompute', async function () {
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }], total: 1 } }) },
      job: function () { return Promise.resolve({ ok: true, data: { nativeState: 'SUCCEEDED', syncState: 'SYNCED', resultVerification: 'CHECKED', resultAvailable: true } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    assert.strictEqual(vm.rowList[0].nativeState, 'RUNNING', '初始来自服务器摘要')
    vm.stopPolling()
    while (vm.polling) { await tick(5) }
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    // 重新计算 rowList（模拟下一次渲染）后仍须保留轮询结果
    assert.strictEqual(vm.rowList[0].nativeState, 'SUCCEEDED', '纯服务器行的轮询写回不得丢')
    assert.strictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')
  })

  await test('P1-3B merged row also keeps polled state', async function () {
    resetApi({
      // 必须与默认 upload 返回的 documentId 一致，否则无法合并
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1' }], total: 1 } }) },
      job: function () { return Promise.resolve({ ok: true, data: { nativeState: 'FAILED', syncState: 'SYNCED', resultAvailable: false } }) }
    })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(50)
    vm.stopPolling()
    while (vm.polling) { await tick(5) }
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    assert.strictEqual(vm.rowList[0].nativeState, 'FAILED')
    assert.strictEqual(vm.parseOf(vm.rowList[0]).text, '解析失败')
  })

  // ================= .cux2 P2-1：同步未知必须显示
  await test('P2-1 syncState UNKNOWN is shown as status-to-verify', async function () {
    resetApi()
    const vm = makeVm()
    const row = { stage: 'job_submitted', nativeState: 'RUNNING', syncState: 'UNKNOWN', cmpJobId: 'J1' }
    const d = vm.parseOf(row)
    assert.ok(/同步待核对/.test(d.text), '同步未知必须显示为待核对：' + d.text)
    assert.ok(/RUNNING|解析中|最后已知/.test(d.text), '应保留最后已知状态')
  })

  await test('P2-1 poll failure marks syncState UNKNOWN and shows reason', async function () {
    resetApi({ job: function () { return Promise.resolve({ ok: false, kind: 'NETWORK', message: 'timeout' }) } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(40)
    vm.stopPolling()
    await vm.tickPoll()
    await settle(vm)
    const row = vm.rowList[0]
    assert.strictEqual(row.syncState, 'UNKNOWN', '查询失败必须标记同步未知')
    assert.ok(row.errorText && row.errorText.length > 0, '必须记录可读原因')
    assert.ok(/同步待核对/.test(vm.parseOf(row).text))
  })

  await test('P2-1 definite FAILED is not masked as unknown', async function () {
    resetApi()
    const vm = makeVm()
    const row = { stage: 'job_submitted', nativeState: 'FAILED', syncState: 'SYNCED' }
    assert.strictEqual(vm.parseOf(row).text, '解析失败')
  })

  // ================= .cux2 P2-2：上传并发上限 1
  await test('P2-2 two files selected => at most one active upload', async function () {
    const pending = []
    resetApi({ upload: function () {
      return new Promise(function (resolve) { pending.push(resolve) })
    } })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    vm.onFileChange({ raw: file('b.pdf') })
    await tick(10)
    assert.strictEqual(vm.localRows.length, 2, '两个文件都必须入列（可见排队行）')
    assert.strictEqual(calls.upload, 1, '并发上限 1：第二个必须排队，不得同时上传')
    assert.strictEqual(vm.activeUploads, 1)
    // 放行第一个后，第二个才开始
    pending[0]({ ok: true, data: { documentId: 'D1' } })
    await tick(40)
    assert.strictEqual(calls.upload, 2, '前一个结算后推进下一个')
    if (pending[1]) pending[1]({ ok: true, data: { documentId: 'D2' } })
    await tick(40)
    assert.ok(vm.activeUploads <= 1, '任何时刻活动上传数不超过 1')
  })


  // ================= 复核 .cux4 R4-2：本地导入行也必须按任务身份换代
  await test('R4-2 local import row switches to NEW task on refresh', async function () {
    // 1) 本地导入并成功（旧任务 OLD/SUCCEEDED）
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'OLD', nativeState: 'SUCCEEDED' } }], total: 1 } }) },
      createJob: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'OLD', nativeState: 'QUEUED' } }) }
    })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(60)
    // 标记为已完成（模拟轮询到 SUCCEEDED + 当前身份完整核验通过）
    vm.localRows[0].cmpJobId = 'OLD'
    vm.localRows[0].nativeState = 'SUCCEEDED'
    vm.localRows[0].verifiedForJobId = 'OLD'
    vm.localRows[0].verificationKey = 'DOC1|OLD|-|-|-'
    vm.localRows[0].verificationState = 'AVAILABLE'
    vm.localRows[0].resultAvailable = true
    assert.strictEqual(vm.parseOf(vm.rowList[0]).text, '解析完成')

    // 2) 同文档出现**新任务**（如从详情页重新解析），返回列表刷新
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'NEW', nativeState: 'RUNNING' } }], total: 1 } }) }
    })
    vm.loadDocuments = Object.getPrototypeOf(vm).loadDocuments || vm.loadDocuments
    await vm.loadDocuments()
    const row = vm.rowList[0]
    assert.strictEqual(row.cmpJobId, 'NEW', '本地行必须切到新任务身份')
    assert.strictEqual(row.nativeState, 'RUNNING', '不得沿用旧任务的 SUCCEEDED')
    assert.notStrictEqual(vm.parseOf(row).text, '解析完成', '新任务未完成时不得显示完成')
    // 本地行的上传元信息不丢
    assert.ok(row.clientUploadId, 'clientUploadId 必须保留')
    vm.stopPolling()
  })


  // ================= 复核 .cux5 R5-1：旧任务在途轮询迟到不得污染新任务
  function deferred () {
    let resolve
    const p = new Promise(function (r) { resolve = r })
    p.resolve = resolve
    return p
  }

  await test('R5-1 late OLD success does not mark NEW as completed (local row)', async function () {
    const dOld = deferred()
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'OLD', nativeState: 'RUNNING' } }], total: 1 } }) },
      job: function (jobId) {
        // 只对 OLD 挂起；NEW 不应被请求
        if (jobId === 'OLD') return dOld
        return Promise.resolve({ ok: true, data: { cmpJobId: jobId, nativeState: 'RUNNING' } })
      }
    })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(60)
    vm.stopPolling()
    vm.localRows[0].cmpJobId = 'OLD'
    vm.localRows[0].nativeState = 'RUNNING'
    vm.polling = false
    vm.pollAttempt = 0
    const inflight = vm.tickPoll()          // 发起 OLD 查询，挂起

    // 列表刷新：同文档换成 NEW 任务（原地换代）
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'NEW', nativeState: 'RUNNING' } }], total: 1 } }) }
    })
    await vm.loadDocuments()
    assert.strictEqual(vm.rowList[0].cmpJobId, 'NEW', '换代已完成')

    // 放行 OLD 的成功响应
    dOld.resolve({ ok: true, data: { cmpJobId: 'OLD', nativeState: 'SUCCEEDED', resultAvailable: true } })
    await inflight

    const row = vm.rowList[0]
    assert.strictEqual(row.cmpJobId, 'NEW')
    assert.strictEqual(row.nativeState, 'RUNNING', '旧任务的迟到成功不得写进新任务')
    assert.strictEqual(row.resultAvailable, false, '新任务不得被标为可用')
    assert.notStrictEqual(vm.parseOf(row).text, '解析完成')
    vm.stopPolling()
  })

  await test('R5-1 late OLD failure does not mark NEW as sync-unknown (local row)', async function () {
    const dOld = deferred()
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'OLD', nativeState: 'RUNNING' } }], total: 1 } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling()
    vm.polling = false
    vm.pollAttempt = 0
    vm.rowsStub = null
    // 让第一轮查询挂起
    jobImpl = function () { return dOld }
    const inflight = vm.tickPoll()

    listImpl = function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'NEW', nativeState: 'RUNNING' } }], total: 1 } }) }
    await vm.loadDocuments()
    dOld.resolve({ ok: false, kind: 'NETWORK', message: 'timeout' })
    await inflight

    const row = vm.rowList[0]
    assert.strictEqual(row.cmpJobId, 'NEW')
    assert.notStrictEqual(row.syncState, 'UNKNOWN', '旧任务的失败不得标给新任务')
    assert.ok(!/同步失败/.test(row.errorText || ''), '不得写入旧任务的错误')
    vm.stopPolling()
  })

  await test('R5-1 same task normal response still applies', async function () {
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'J1', nativeState: 'RUNNING' } }], total: 1 } }) },
      job: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J1', nativeState: 'SUCCEEDED', resultVerification: 'CHECKED', resultAvailable: true } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling()
    vm.polling = false
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    const row = vm.rowList[0]
    assert.strictEqual(row.nativeState, 'SUCCEEDED', '同一任务的正常响应必须生效')
    assert.strictEqual(vm.parseOf(row).text, '解析完成')
    vm.stopPolling()
  })


  // ================= 复核 .cux5 R5-1 连带：纯服务器行轮询必须能落地
  await test('R5-1 server-only row poll result actually lands (state identity stable)', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：终态不再轮询，因此把本用例的**非终态**夹具下验证
    // "轮询结果必须落到 stateTable 同一对象"这一原意图（原实现每次计算产生新对象→
    // isSameTaskTarget 恒 false→结果全丢）。
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC9', latestJob: { cmpJobId: 'J9', nativeState: 'QUEUED' } }], total: 1 } }) },
      job: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J9', nativeState: 'RUNNING', syncState: 'SYNCED' } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling()
    while (vm.polling) { await tick(5) }
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    const row = vm.rowList[0]
    assert.strictEqual(row.nativeState, 'RUNNING',
      '纯服务器行的轮询结果必须落到 stateTable 同一对象（原实现每次计算产生新对象→结果全丢）')
    assert.strictEqual(vm.parseOf(row).text, '解析中')
    vm.stopPolling()
  })


  // ================= 复核 .cux7 R7-1：核验标记必须绑定任务身份
  await test('R7-1 列表换代：NEW 获得独立查询（不继承 OLD 的任何结论）', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：列表不再做核验，因此本条只验证**列表职责内**的
    // 换代语义——OLD 的结论不得留在 NEW 上，且 NEW（非终态）获得自己的查询。
    // "核验标记绑定 cmpJobId" 的完整行为改由 cmp-detail-verify.cjs 在详情页真实方法上验证。
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', latestJob: { cmpJobId: 'OLD', nativeState: 'QUEUED' } }], total: 1 } }) },
      job: function (jobId) { return Promise.resolve({ ok: true, data: { cmpJobId: jobId, nativeState: 'RUNNING', syncState: 'SYNCED' } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling(); while (vm.polling) { await tick(5) }
    vm.pollAttempt = 0
    await vm.tickPoll()
    await settle(vm)
    assert.strictEqual(vm.rowList[0].cmpJobId, 'OLD')

    // 同文档出现 NEW（仍在解析）
    listImpl = function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D1', latestJob: { cmpJobId: 'NEW', nativeState: 'QUEUED' } }], total: 1 } }) }
    await vm.loadDocuments()
    const r = vm.rowList[0]
    assert.strictEqual(r.cmpJobId, 'NEW')
    assert.strictEqual(r.verificationState || null, null, '换代不得沿用旧任务的核验结论')

    const before = calls.job
    vm.polling = false
    await vm.tickPoll()
    await settle(vm)
    assert.ok(calls.job > before, 'NEW（非终态）必须获得自己的状态查询')
    assert.strictEqual(vm.rowList[0].cmpJobId, 'NEW')
    vm.stopPolling()
  })

  await test('R7-1 列表对终态任务零查询（SUCCEEDED 不再为核验而轮询）', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：**本批有意改变**——终态任务不查询、不核验。
    // 原"同一任务只核验一次"的保护意图在详情页由 in-flight 去重保证（见 cmp-detail-verify.cjs）。
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D2', latestJob: { cmpJobId: 'J2', nativeState: 'SUCCEEDED' } }], total: 1 } }) },
      job: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'J2', nativeState: 'SUCCEEDED', resultAvailable: false } }) }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling(); while (vm.polling) { await tick(5) }
    vm.pollAttempt = 0
    const before = calls.job
    vm.polling = false
    await vm.tickPoll()
    vm.polling = false
    await vm.tickPoll()
    await tick(20)
    assert.strictEqual(calls.job, before, '终态任务不得被轮询，更不得触发完整核验')
    vm.stopPolling()
  })

  await test('R7-1 本地行与显示行共享同一状态对象（终态后零查询）', async function () {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：列表不再做核验，"核验标记贯通"改由详情页验证。
    // 列表侧保留的等价保护：本地行的状态写入必须能被显示行看到，且终态后不再查询。
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'DOC1', latestJob: { cmpJobId: 'JL', nativeState: 'SUCCEEDED' } }], total: 1 } }) },
      createJob: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'JL', nativeState: 'QUEUED' } }) },
      job: function () { return Promise.resolve({ ok: true, data: { cmpJobId: 'JL', nativeState: 'SUCCEEDED', syncState: 'SYNCED' } }) }
    })
    const vm = makeVm()
    vm.onFileChange({ raw: file('a.pdf') })
    await tick(60)
    vm.stopPolling(); while (vm.polling) { await tick(5) }
    const shown = vm.rowList[0]
    assert.strictEqual(queue.stateTargetOf(shown).clientUploadId, vm.localRows[0].clientUploadId,
      '显示行的写入目标必须是同一本地行对象')
    vm.pollAttempt = 0
    const before = calls.job
    vm.polling = false
    await vm.tickPoll()
    await tick(20)
    assert.strictEqual(calls.job, before, '终态后本地行也不得再被查询')
    vm.stopPolling()
  })

  await test('R7-1 late OLD response still discarded after job handover', async function () {
    const dOld = deferred()
    resetApi({
      list: function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D3', latestJob: { cmpJobId: 'OLD3', nativeState: 'RUNNING' } }], total: 1 } }) },
      job: function () { return dOld }
    })
    const vm = makeVm()
    await vm.loadDocuments()
    vm.stopPolling(); vm.polling = false; vm.pollAttempt = 0
    const inflight = vm.tickPoll()
    listImpl = function () { return Promise.resolve({ ok: true, data: { rows: [{ documentId: 'D3', latestJob: { cmpJobId: 'NEW3', nativeState: 'RUNNING' } }], total: 1 } }) }
    await vm.loadDocuments()
    dOld.resolve({ ok: true, data: { cmpJobId: 'OLD3', nativeState: 'SUCCEEDED', resultAvailable: true } })
    await inflight
    const r = vm.rowList[0]
    assert.strictEqual(r.cmpJobId, 'NEW3')
    assert.strictEqual(r.nativeState, 'RUNNING', '迟到 OLD 不得污染 NEW')
    assert.notStrictEqual(r.verifiedForJobId, 'OLD3', '迟到响应不得写入新任务的核验标记')
    vm.stopPolling()
  })
  console.log('---')
  console.log('passed=' + passed + ' failures=' + failures)
  process.exit(failures === 0 ? 0 : 1)
})().catch(function (e) {
  console.error('FATAL ' + (e && e.stack))
  process.exit(1)
})
