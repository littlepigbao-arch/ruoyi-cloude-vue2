// 导入队列纯逻辑回归（TASK-CMP-UX-IMPORT-02 §6）。
// 覆盖：两段进度分开、不伪造解析百分比、合并不产生第二行、恢复、有界轮询。
'use strict'
const path = require('path')
const assert = require('assert')

const q = require(path.resolve(__dirname, '../../src/api/cmp/importQueue'))
const jobStatus = require(path.resolve(__dirname, '../../src/api/cmp/jobStatus'))

let passed = 0
let failures = 0
function test (name, fn) {
  try { fn(); passed++; console.log('PASS ' + name) }
  catch (e) { failures++; console.error('FAIL ' + name + ': ' + e.message) }
}

test('valid file creates a local row immediately', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1234 })
  assert.ok(row.clientUploadId, '必须有稳定 clientUploadId')
  assert.strictEqual(row.stage, q.STAGE.QUEUED)
  assert.strictEqual(row.uploadPercent, 0)
  assert.strictEqual(row.documentId, null)
  assert.strictEqual(q.jobDisplayOf(row).text, '未提交解析', '解析列不复用上传阶段文案（上传列独立投影）')
})

test('clientUploadId is not derived from file name', function () {
  const a = q.createLocalRow({ name: 'same.pdf', size: 1 })
  const b = q.createLocalRow({ name: 'same.pdf', size: 1 })
  assert.notStrictEqual(a.clientUploadId, b.clientUploadId, '同名文件不得共用键')
})

test('upload progress reflects real loaded/total', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1000 })
  q.applyUploadProgress(row, { loaded: 500, total: 1000 })
  assert.strictEqual(row.uploadPercent, 50)
  assert.strictEqual(q.jobDisplayOf(row).text, '未提交解析')
  assert.strictEqual(jobStatus.uploadProjection(row).text, '上传 50%', '上传进度由上传列投影给出')
})

test('unknown total shows indeterminate, never invents a number', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1000 })
  q.applyUploadProgress(row, { loaded: 300 })
  assert.strictEqual(row.uploadIndeterminate, true)
  assert.strictEqual(jobStatus.uploadProjection(row).text, '上传中 …')
})

test('100% bytes sent is NOT upload complete (waits for server confirm)', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1000 })
  q.applyUploadProgress(row, { loaded: 1000, total: 1000 })
  assert.strictEqual(row.stage, q.STAGE.UPLOAD_PROCESSING)
  assert.strictEqual(jobStatus.uploadProjection(row).text, '存储处理中',
    '100% 只代表字节发完，不得等同服务端已存储')
})

test('server confirm moves to upload complete', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1000 })
  q.applyUploadProgress(row, { loaded: 1000, total: 1000 })
  q.applyUploaded(row, { documentId: 'DOC1', displayName: 'a.pdf', sizeBytes: 1000 })
  assert.strictEqual(row.stage, q.STAGE.UPLOADED)
  assert.strictEqual(row.documentId, 'DOC1')
  assert.strictEqual(jobStatus.uploadProjection(row).text, '上传完成')
})

test('upload response without documentId is unknown, not success', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1000 })
  q.applyUploaded(row, {})
  assert.strictEqual(row.stage, q.STAGE.UPLOAD_UNKNOWN)
  assert.strictEqual(jobStatus.uploadProjection(row).text, '上传待核对',
    '上传响应丢失：上传列独立显示待核对')
})

test('SUCCEEDED shows task-terminal "解析完成" without list-side verification', function () {
  // TASK-CMP-READ-PERFORMANCE-04 §5.2：**本批有意改变**——列表的"解析完成"
  // 只表示任务执行终态，不再为了这一行文案强制逐行完整核验。
  // 结果完整性改由详情页按用户操作核验（列表既不置 resultAvailable，也不给核验时间）。
  const row = q.createLocalRow({ name: 'a.pdf', size: 1 })
  row.stage = q.STAGE.JOB_SUBMITTED
  row.nativeState = 'SUCCEEDED'
  row.resultAvailable = false
  assert.strictEqual(q.jobDisplayOf(row).text, '解析完成',
    '任务终态即显示解析完成（含义仅限任务执行结束）')
  assert.strictEqual(row.resultAvailable, false, '列表不得夸大结果可用性')
  // FAILED / CANCELLED 同样读库展示，不改造成"还在解析"
  const failed = Object.assign({}, row, { nativeState: 'FAILED' })
  assert.strictEqual(q.jobDisplayOf(failed).text, '解析失败')
  const cancelled = Object.assign({}, row, { nativeState: 'CANCELLED' })
  assert.strictEqual(q.jobDisplayOf(cancelled).text, '已取消')
})

test('job states map to distinct texts without fake percentages', function () {
  const row = q.createLocalRow({ name: 'a.pdf', size: 1 })
  row.stage = q.STAGE.JOB_SUBMITTED
  const cases = {
    QUEUED: '排队',
    RUNNING: '解析中',
    WAITING: '等待依赖',
    FAILED: '解析失败',
    CANCELLED: '已取消'
  }
  Object.keys(cases).forEach(function (nat) {
    row.nativeState = nat
    const d = q.jobDisplayOf(row)
    assert.strictEqual(d.text, cases[nat], nat + ' 文案不符')
    assert.ok(!/%/.test(d.text), nat + ' 不得伪造百分比')
  })
})

test('merge keeps single row per documentId', function () {
  const local = q.createLocalRow({ name: 'a.pdf', size: 10 })
  local.documentId = 'DOC1'
  local.stage = q.STAGE.JOB_SUBMITTED
  local.cmpJobId = 'JOB1'
  const merged = q.mergeRows([local], [{ documentId: 'DOC1', displayName: 'a.pdf' }])
  assert.strictEqual(merged.length, 1, '不得出现本地行 + 服务器行两行')
  assert.strictEqual(merged[0].cmpJobId, 'JOB1')
  assert.strictEqual(merged[0].__local, true)
})

test('active local rows without documentId stay pinned above server rows', function () {
  const uploading = q.createLocalRow({ name: 'b.pdf', size: 10 })
  const merged = q.mergeRows([uploading], [
    { documentId: 'DOC9', displayName: 'x.pdf' },
    { documentId: 'DOC8', displayName: 'y.pdf' }
  ])
  assert.strictEqual(merged.length, 3)
  assert.strictEqual(merged[0].clientUploadId, uploading.clientUploadId, '活动行固定在顶部')
  assert.deepStrictEqual(merged.slice(1).map(function (r) { return r.documentId }), ['DOC9', 'DOC8'],
    '服务器行顺序不变')
})

test('server summary restores job state after reload', function () {
  const row = { documentId: 'DOC1', stage: q.STAGE.UPLOADED, cmpJobId: null, nativeState: null }
  q.restoreFromServer(row, undefined)
  row.latestJob = { cmpJobId: 'JOB9', nativeState: 'RUNNING', syncState: 'SYNCED', resultAvailable: false, verified: false }
  q.restoreFromServer(row)
  assert.strictEqual(row.cmpJobId, 'JOB9')
  assert.strictEqual(row.nativeState, 'RUNNING')
  assert.strictEqual(row.stage, q.STAGE.JOB_SUBMITTED)
})

test('list summary verified=false is not treated as fillable', function () {
  const row = { documentId: 'DOC1' }
  row.latestJob = { cmpJobId: 'JOB9', nativeState: 'SUCCEEDED', resultAvailable: true, verified: false }
  q.restoreFromServer(row)
  // .cux2 P1-3A：后端无 verified 字段；摘要**未经核验**，不得带来核验结论
  assert.strictEqual(row.unverifiedSummary, true, '必须标记为未核验摘要')
  // TASK-CMP-READ-PERFORMANCE-04 §5.2：**本批有意改变**——列表"解析完成"只表示任务终态，
  // 但摘要本身仍不得升级为"结果可用"（不置 resultAvailable 结论）。
  assert.strictEqual(q.jobDisplayOf(row).text, '解析完成')
  assert.strictEqual(row.resultAvailableFromSummary, true, '摘要记录仅供参考')
  assert.notStrictEqual(row.verificationState, 'AVAILABLE', '摘要不得产生核验结论')
})

test('polling is bounded with backoff and terminal-state aware', function () {
  assert.strictEqual(q.shouldStopPolling(q.POLL_DEFAULTS.maxAttempts), true)
  assert.strictEqual(q.shouldStopPolling(0), false)
  const d0 = q.nextDelay(0)
  const d3 = q.nextDelay(3)
  assert.ok(d3 > d0, '退避必须递增')
  assert.ok(q.nextDelay(100) <= q.POLL_DEFAULTS.maxDelayMs, '退避必须有上限')

  // TASK-CMP-READ-PERFORMANCE-04 §5.2：**本批有意改变**——终态一律停止轮询。
  // 旧实现为"到达 SUCCEEDED 后补一次完整核验"让 SUCCEEDED 保持活动，
  // 会对列表里每个已结束任务发 getParseJob/full。
  const doneUnverified = { stage: q.STAGE.JOB_SUBMITTED, nativeState: 'SUCCEEDED', cmpJobId: 'J1' }
  assert.strictEqual(q.isActive(doneUnverified), false, 'SUCCEEDED 为终态，不再轮询')
  const doneVerified = { stage: q.STAGE.JOB_SUBMITTED, nativeState: 'SUCCEEDED', cmpJobId: 'J1', resultAvailable: true }
  assert.strictEqual(q.isActive(doneVerified), false, '已核验的终态不再轮询')
  const doneQueried = { stage: q.STAGE.JOB_SUBMITTED, nativeState: 'SUCCEEDED', cmpJobId: 'J1', resultAvailable: false, verifiedForJobId: 'J1' }
  assert.strictEqual(q.isActive(doneQueried), false, '终态不再轮询')
  // 非终态（RUNNING/QUEUED）仍必须轮询——这是本批保留的核心行为
  assert.strictEqual(q.isActive({ stage: q.STAGE.JOB_SUBMITTED, nativeState: 'RUNNING', cmpJobId: 'J1' }), true,
    '非终态必须继续轮询')
  // .cux7 R7-1：标记属于**别的任务**时不得让新任务跳过核验（本断言意图保留，
  // 改在非终态上验证：跨任务标记不影响活动判定）
  const staleMark = { stage: q.STAGE.JOB_SUBMITTED, nativeState: 'RUNNING', cmpJobId: 'J2', resultAvailable: false, verifiedForJobId: 'J1' }
  assert.strictEqual(q.isActive(staleMark), true, '旧任务的核验标记不得使新任务跳过核验')
  const failed = { stage: q.STAGE.JOB_SUBMITTED, nativeState: 'FAILED' }
  assert.strictEqual(q.isActive(failed), false, 'FAILED 为终态')
  const running = { stage: q.STAGE.JOB_SUBMITTED, nativeState: 'RUNNING' }
  assert.strictEqual(q.isActive(running), true)
  const unknown = { stage: q.STAGE.UPLOAD_UNKNOWN }
  assert.strictEqual(q.isActive(unknown), false, '待核对的传输不得自动重试')
})

test('file validation rejects non-pdf and oversize without sending', function () {
  assert.strictEqual(q.validateFile({ name: 'a.docx', size: 1 }).ok, false)
  assert.strictEqual(q.validateFile({ name: 'a.pdf', size: 999 }, 100).ok, false)
  assert.strictEqual(q.validateFile({ name: 'A.PDF', size: 10 }, 100).ok, true)
  assert.strictEqual(q.validateFile(null).ok, false)
})

test('local row with documentId is NOT dropped while server list is stale', function () {
  // 缺陷回归：上传成功后、列表刷新前（或列表查询失败）服务器行尚不存在，
  // 该行不得凭空消失——否则用户看不到自己刚上传的文档。
  const local = q.createLocalRow({ name: 'a.pdf', size: 10 })
  local.documentId = 'DOC1'
  local.cmpJobId = 'JOB1'
  local.stage = q.STAGE.JOB_SUBMITTED
  assert.strictEqual(q.mergeRows([local], []).length, 1, '空服务器列表不得丢行')
  assert.strictEqual(q.mergeRows([local], undefined).length, 1, '列表未加载不得丢行')
  const merged = q.mergeRows([local], [{ documentId: 'OTHER' }])
  assert.strictEqual(merged.length, 2, '其他服务器行插入后仍保留本地行')
})

console.log('---')
console.log('passed=' + passed + ' failures=' + failures)
process.exit(failures === 0 ? 0 : 1)
