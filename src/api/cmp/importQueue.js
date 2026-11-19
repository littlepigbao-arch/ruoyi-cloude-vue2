// 导入队列纯逻辑（TASK-CMP-UX-IMPORT-02 §6）。
// 无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require。
//
// 两段进度**必须分开**（§6.2）：
//   上传段：排队中 → 上传 n% → 上传处理中(100% 字节发送) → 上传完成(服务端确认)
//   解析段：提交解析中 → 排队/解析中/等待依赖 → 结果待核验 → 解析完成
// 不得用同一个 0-100 进度条把上传 90% 顺延成解析 100%。
'use strict'

/** 本地行阶段。 */
const STAGE = Object.freeze({
  QUEUED: 'queued',          // 待上传（本地临时行已建立）
  UPLOADING: 'uploading',    // 上传中（loaded/total）
  UPLOAD_PROCESSING: 'upload_processing', // 字节已发完，等待服务端确认存储
  UPLOADED: 'uploaded',      // 服务端确认存储（有 documentId）
  UPLOAD_UNKNOWN: 'upload_unknown', // 上传响应丢失：待核对，不自动重发
  CREATE_JOB: 'create_job',  // 提交解析中
  JOB_SUBMITTED: 'job_submitted', // 解析任务已创建
  JOB_UNKNOWN: 'job_unknown',     // 创建解析响应丢失：沿用原幂等键核对
  FAILED: 'failed',          // 传输/校验失败（明确失败）
  INTERRUPTED: 'interrupted' // 页面离开导致未完成的上传（无法恢复 File）
})

let seq = 0

/**
 * 清空一行的**结果核验结论**（保留上传/解析事实）。
 *
 * 换代（新 cmpJobId）或身份键变化时必须调用：旧任务/旧 attempt/旧 manifest 的
 * 「可用」或「确证不可用」都不得沿用（TASK-CMP-STATUS-QUERY-03 §3.3）。
 */
function clearVerification (row) {
  if (!row) return row
  row.verificationKey = null
  row.verificationState = null
  row.verificationDetail = ''
  row.verificationCode = null
  row.verifiedForJobId = null
  return row
}

/** 创建一个本地临时行（选定合法文件后**立即**建立，不等网络）。 */
function createLocalRow (file, now) {
  seq += 1
  return {
    // 本地行身份标记：上传列据此区分"本地行"与"服务器行派生行"（不能凭 stage 存在判断）
    __local: true,
    clientUploadId: 'up-' + Date.now().toString(36) + '-' + seq,
    fileName: file && file.name ? file.name : '',
    sizeBytes: (file && typeof file.size === 'number') ? file.size : 0,
    stage: STAGE.QUEUED,
    uploadPercent: 0,
    uploadIndeterminate: false,
    documentId: null,
    cmpJobId: null,
    nativeState: null,
    syncState: null,
    resultAvailable: false,
    // 已通过任务查询核验所属的 cmpJobId（.cux7 R7-1：绑定任务身份）
    verifiedForJobId: null,
    // 核验结论绑定的身份键（documentId|cmpJobId|jobId|attemptNo|manifestSha256）：
    // 任一变化即视为换代，旧结论（含"不可用/未知"）全部失效（TASK-CMP-STATUS-QUERY-03 §3.3）
    verificationKey: null,
    // 结果核验结论（jobStatus.VERIFICATION 之一），与 verifiedForJobId 同步复位
    verificationState: null,
    verificationDetail: '',
    verificationCode: null,
    // 最近一次成功同步时间（解析事实，来自轻量状态投影）
    lastSyncedAt: null,
    // 列表摘要未经核验（.cux2 P1-3A）
    resultAvailableFromSummary: false,
    unverifiedSummary: false,
    errorText: '',
    createdAt: now || Date.now()
  }
}

/** 上传进度 → 百分比与"是否已发完"。total 未知时不伪造百分比。 */
function applyUploadProgress (row, progress) {
  if (!row) return row
  const total = progress && typeof progress.total === 'number' ? progress.total : 0
  const loaded = progress && typeof progress.loaded === 'number' ? progress.loaded : 0
  if (total > 0) {
    row.uploadIndeterminate = false
    row.uploadPercent = Math.min(100, Math.round((loaded / total) * 100))
  } else {
    // 未知 total：显示不定进度，绝不编造数字
    row.uploadIndeterminate = true
    row.uploadPercent = 0
  }
  if (row.uploadPercent >= 100) {
    // 100% 只代表字节发完，不等于服务端已确认存储
    row.stage = STAGE.UPLOAD_PROCESSING
  } else {
    row.stage = STAGE.UPLOADING
  }
  return row
}

/** 上传成功 → 合并为正式行（同 clientUploadId，不新增第二行）。 */
function applyUploaded (row, documentView) {
  const v = documentView || {}
  row.documentId = v.documentId || null
  row.fileName = v.displayName || row.fileName
  row.sizeBytes = typeof v.sizeBytes === 'number' ? v.sizeBytes : row.sizeBytes
  row.stage = v.documentId ? STAGE.UPLOADED : STAGE.UPLOAD_UNKNOWN
  row.uploadPercent = row.stage === STAGE.UPLOADED ? 100 : row.uploadPercent
  return row
}

/**
 * 解析列文案（TASK-CMP-STATUS-QUERY-03 §3.1 / §4）。
 *
 * **只描述解析事实**：上传类阶段（排队上传/上传中/存储处理中/上传待核对）不再复用本函数
 * ——上传列由 `jobStatus.uploadProjection` 独立投影，避免两列串列。
 * 解析列在此类阶段显示"未提交解析"，而不是把上传状态当成解析状态。
 *
 * @param {Object} row
 * @param {Object} [verification] 已校验属于当前身份的结果核验结论 {state, detail}（可选）
 */
function jobDisplayOf (row, verification) {
  if (!row) return { text: '-', type: 'info' }
  const stage = row.stage
  if (stage === STAGE.QUEUED || stage === STAGE.UPLOADING ||
      stage === STAGE.UPLOAD_PROCESSING || stage === STAGE.UPLOAD_UNKNOWN) {
    return { text: '未提交解析', type: 'info' }
  }
  if (stage === STAGE.CREATE_JOB) return { text: '提交解析中', type: 'info' }
  if (stage === STAGE.JOB_UNKNOWN) return { text: '解析任务状态待核对', type: 'warning' }
  if (stage === STAGE.FAILED) return { text: '上传失败', type: 'danger' }
  if (stage === STAGE.INTERRUPTED) return { text: '已中断（待重新上传）', type: 'warning' }
  // 复核 .cux2 P2-1：同步未知必须显式呈现，不能被最后的 nativeState 掩盖
  //（任务书：不得把 UNKNOWN 伪装成正常进度）。保留"最后已知"便于判断。
  if (row.syncState === 'UNKNOWN') {
    const stage = row.stage
    // 未获任务身份/刚提交时的同步未知属于"提交结果待核对"，不能冒充解析状态
    if (stage === STAGE.UPLOADED || !stage || stage === STAGE.QUEUED) {
      return { text: '解析提交结果待核对', type: 'warning' }
    }
    const last = row.nativeState ? '（最后已知：' + row.nativeState + '）' : ''
    return { text: '同步待核对' + last, type: 'warning' }
  }
  // 已提交解析：看真实任务状态
  const nat = row.nativeState
  if (!nat) return { text: '解析任务已提交', type: 'info' }
  if (nat === 'QUEUED') return { text: '排队', type: 'info' }
  if (nat === 'RUNNING') return { text: '解析中', type: 'info' }
  if (nat === 'WAITING' || nat === 'WAITING_DEPENDENCY') return { text: '等待依赖', type: 'warning' }
  if (nat === 'FAILED') return { text: '解析失败', type: 'danger', reason: row.errorText || row.errorMessage || '' }
  if (nat === 'CANCELLED') return { text: '已取消', type: 'info' }
  if (nat === 'SUCCEEDED') {
    // TASK-CMP-READ-PERFORMANCE-04 §5.2：列表的 SUCCEEDED 直接显示"解析完成"，
    // 含义仅为**任务执行终态**，不再为了这一行文案强制逐行完整核验。
    // 结果完整性单独在详情页按用户操作核验；列表既不置 resultAvailable=true，
    // 也不伪造核验时间——它只是任务状态，不是结果可用性结论。
    return { text: '解析完成', type: 'success' }
  }
  return { text: '状态待核对（' + nat + '）', type: 'warning' }
}

/** 是否还在活动（需要轮询）。终态与人为中止状态不轮询。 */
function isActive (row) {
  if (!row) return false
  const stage = row.stage
  if (stage === STAGE.QUEUED || stage === STAGE.UPLOADING || stage === STAGE.UPLOAD_PROCESSING ||
      stage === STAGE.CREATE_JOB) {
    return true
  }
  if (stage === STAGE.UPLOAD_UNKNOWN || stage === STAGE.JOB_UNKNOWN || stage === STAGE.FAILED ||
      stage === STAGE.INTERRUPTED) {
    return false
  }
  // 已提交任务：按真实终态判定
  const nat = row.nativeState
  if (!nat) return true
  // TASK-CMP-READ-PERFORMANCE-04 §5.2：**终态一律不再轮询**。
  // 上一批为"到达 SUCCEEDED 后补一次完整核验"把 SUCCEEDED 保持在活动集合里，
  // 导致列表对每个已结束任务都会发起 getParseJob/full。本批改为：
  //   - 列表只负责展示任务终态（读摘要），完整性由用户在详情里按需触发；
  //   - 因此 SUCCEEDED / FAILED / CANCELLED 都返回 false。
  // 旧的"核验标记绑定 cmpJobId"逻辑仍保留在 detail 页（那里才是核验入口）。
  if (nat === 'FAILED' || nat === 'CANCELLED' || nat === 'SUCCEEDED') return false
  return true
}

/**
 * 本地活动行与服务器行的合并（§6.3）。
 * - 已获得 documentId 的本地行与服务器同 documentId 行**合并**，不产生第二行；
 * - 尚未获得 documentId 的活动行固定在列表上方；
 * - 服务器行保持原有顺序。
 */
/**
 * 合并本地行与服务器行（§6.3）。
 *
 * 复核 .cux2 P1-3B：**每种来源的行都必须有稳定的状态归属**。
 * 纯服务器行若只返回临时副本，轮询写回会落在副本上、下次计算即丢失
 * （界面永远停在 RUNNING）。因此：
 *   - 有本地行 → 合并并携带 __localRow 引用；
 *   - 纯服务器行 → 从 stateTable（按 documentId 的响应式状态表）取**同一对象**，
 *     没有则创建并写回 stateTable，保证后续更新可见。
 *
 * @param {Array} localRows 本地行
 * @param {Array} serverRows 服务器行
 * @param {Object} stateTable 可选的 {documentId: state} 响应式状态表（调用方持有）
 */
function mergeRows (localRows, serverRows, stateTable) {
  const table = stateTable || Object.create(null)
  const byDoc = Object.create(null)
  const locals = []
  // 本地行对象 → 合并表项：同一本地行跨多次计算复用**同一**表项。
  // 若按 documentId 取表项，已合并行会与纯服务器行争用同一条目并被替换重建，
  // 每次计算都产生新的显示行对象 → 按对象身份判定的轮询/核验写回全部失配。
  const entryForLocal = new WeakMap()
  ;(localRows || []).forEach(function (r) {
    if (r.documentId) {
      byDoc[r.documentId] = r
    } else {
      locals.push(r)
    }
  })
  const merged = []
  const served = Object.create(null)
  ;(serverRows || []).forEach(function (s) {
    const docId = s.documentId
    served[docId] = true
    const local = byDoc[docId]
    if (local) {
      // 已合并的本地行必须落在**稳定表项**上（不放进 table，避免与纯服务器行互挤）
      let entry = entryForLocal.get(local)
      if (!entry) {
        entry = { __merged: true, __stateKey: docId, __serverDocId: docId, __localRow: local }
        entryForLocal.set(local, entry)
      }
      entry.__localRow = local
      merged.push(shallowMerge(s, local, entry))
      return
    }
    // 纯服务器行：状态归属到 stateTable 中的同一对象。
    // 复核 .cux3 P1-2A：**不在此处新增表项**——computed 里普通赋值 Vue2 观察不到。
    // 表项由调用方用 Vue.$set 预建；缺失时退化为只读视图（不会丢行，只是不随轮询更新）。
    let state = table[docId]
    if (!state) {
      // 复核 .cux5/R5-1 连带：缺表项时必须**回填到 text6/table**，否则每次计算
      // rowList 都产生新对象，isSameTaskTarget 永远不匹配 → 轮询结果全被丢弃。
      // 调用方（Vue）会用 $set 预建响应式项；此处回填仅保证对象身份稳定。
      state = Object.assign({ __serverOnly: true, __stateKey: docId }, s)
      // 同时从 latestJob 派生任务字段：否则新建表项没有 cmpJobId，
      // 后续 rowList 过滤「有 cmpJobId 的活动行」会漏掉它，轮询根本不派发。
      if (s.latestJob) {
        state.cmpJobId = s.latestJob.cmpJobId || null
        state.nativeState = s.latestJob.nativeState || null
        state.syncState = s.latestJob.syncState || null
        state.unverifiedSummary = true
        state.resultAvailable = false
        clearVerification(state)
        state.lastSyncedAt = null
        state.stage = s.latestJob.cmpJobId ? 'job_submitted' : 'uploaded'
        state.errorText = state.errorText || ''
      }
      try { table[docId] = state } catch (e) { /* 冻结表：退化为只读 */ }
    } else {
      // 保留轮询写入的状态字段，只刷新服务器侧字段
      // 复核 .cux3 P1-2B：**以任务身份界定缓存生命周期**。
      // latestJob 的 cmpJobId 变化 → 旧任务的成功/核验/同步结论全部失效，
      // 否则同文档出现新任务后仍显示旧任务的"解析完成"，且不会再轮询新任务。
      const prevJobId = state.cmpJobId
      const nextJobId = s.latestJob && s.latestJob.cmpJobId
      // 换代判定必须**双向**：prev 为空而 next 有值同样是换代（原先只判 prev 非空，
      // 导致 OLD→NEW 时不清理旧任务的 resultRef/manifest，新任务的合法响应被误判为冲突）。
      const jobChanged = !!nextJobId && nextJobId !== (prevJobId || null)
      Object.keys(s).forEach(function (k) {
        if (k === 'latestJob' || k === 'displayName' || k === 'sizeBytes' || k === 'sha256' || !(k in state)) {
          state[k] = s[k]
        }
      })
      if (jobChanged) {
        state.cmpJobId = nextJobId
        state.nativeState = s.latestJob.nativeState || null
        state.syncState = s.latestJob.syncState || null
        // 新任务未核验：清空旧结论（含 R7-1 的核验标记，否则新任务永远不会被核验）
        state.resultAvailable = false
        clearVerification(state)
        // 旧任务的结果身份必须一并清除：否则新任务按旧 ref/attempt 判定身份，
        // 合法的新身份会被当成"冲突"丢弃，界面永远停在待核验。
        state.resultRef = null
        state.publishedManifestSha256 = null
        state.lastSyncedAt = null
        state.errorText = ''
      }
    }
    merged.push(state)
  })
  // 已有 documentId 但服务器列表尚未包含它的本地行**不能丢**
  Object.keys(byDoc).forEach(function (docId) {
    if (!served[docId]) {
      const local = byDoc[docId]
      merged.push(Object.assign({ __localOnly: true, __local: true, __localRow: local }, local))
    }
  })
  return locals.concat(merged)
}

/**
 * 轮询写回前的归属核对（复核 .cux5 R5-1）。
 *
 * 列表刷新会**原地**把同一行对象从旧任务切到新任务，因此"拿到了同一个对象引用"
 * 并不代表"还是同一个任务"。派发时记录 (documentId, cmpJobId)，写回前用本函数
 * 重新在当前列表中定位该行并核对身份；不一致即视为旧任务的迟到响应，整条丢弃。
 *
 * @param rows 当前显示行（rowList）
 * @param targetRow 写回目标对象（本地行或 rowStates 项）
 * @param documentId 派发时的 documentId
 * @param jobId 派发时的 cmpJobId
 * @returns {boolean} 仍属于同一次派发才返回 true
 */
function isSameTaskTarget (rows, targetRow, documentId, jobId) {
  if (!targetRow || !documentId || !jobId) return false
  const list = rows || []
  for (let i = 0; i < list.length; i++) {
    const shown = list[i]
    const shownTarget = stateTargetOf(shown)
    if (shown.documentId !== documentId) continue
    if (shownTarget !== targetRow) return false   // 该文档已换用别的行对象
    if (shown.cmpJobId !== jobId) return false     // 任务已换代
    return true
  }
  return false                                     // 行已不在列表中（已合并/移除）
}

/** 取某行的稳定写入目标：本地行优先，其次纯服务器状态对象。 */
function stateTargetOf (row) {
  if (!row) return null
  if (row.__localRow) return row.__localRow
  return row
}

function shallowMerge (server, local, entry) {
  // 保留对**本地行**的引用：轮询等异步更新必须写回本地行，
  // 否则每次计算 rowList 都会生成新对象，更新会被丢弃（用户看不到状态变化）。
  const serverJobId = server.latestJob && server.latestJob.cmpJobId
  // 复核 .cux4 R4-2：**本地行同样必须按任务身份换代**。
  // 本地行拿着旧任务（OLD/SUCCEEDED）时，若服务器已出现新任务（NEW/RUNNING），
  // 继续优先本地字段会让界面永远显示旧任务成功，且不再跟踪新任务。
  const jobChanged = !!(serverJobId && local.cmpJobId && serverJobId !== local.cmpJobId)
  if (jobChanged) {
    // 就地切换本地行到新任务：清掉旧任务的所有结论
    local.cmpJobId = serverJobId
    local.nativeState = server.latestJob.nativeState || null
    local.syncState = server.latestJob.syncState || null
    local.resultAvailable = false
    local.unverifiedSummary = true
    // 复核 .cux7 R7-1：换代必须复位核验标记
    local.verifiedForJobId = null
    local.resultAvailable = false
    clearVerification(local)
    local.lastSyncedAt = null
    local.errorText = ''
    if (!local.stage || local.stage === STAGE.UPLOADED) {
      local.stage = STAGE.JOB_SUBMITTED
    }
  } else if (!local.cmpJobId && serverJobId) {
    // 本地尚无任务身份（如刚上传完）：采纳服务器任务，但不采纳其"已完成"结论
    local.cmpJobId = serverJobId
    local.nativeState = server.latestJob.nativeState || null
    local.syncState = server.latestJob.syncState || null
    if (!local.stage || local.stage === STAGE.UPLOADED) {
      local.stage = STAGE.JOB_SUBMITTED
    }
    local.unverifiedSummary = true
  }
  const merged = Object.assign({}, server, {
    __local: true,
    __localRow: local,
    clientUploadId: local.clientUploadId,
    stage: local.stage,
    uploadPercent: local.uploadPercent,
    uploadIndeterminate: local.uploadIndeterminate,
    cmpJobId: local.cmpJobId || serverJobId || null,
    nativeState: local.nativeState || null,
    syncState: local.syncState || null,
    resultAvailable: local.resultAvailable === true,
    unverifiedSummary: local.unverifiedSummary === true,
    // 复核 .cux7 R7-1：核验标记必须**贯通到显示行**，否则 isActive 认为
    // 从未查询过，会对同一终态任务重复执行慢核验。
    verifiedForJobId: local.verifiedForJobId || null,
    // 核验结论同样必须贯通到显示行（否则列表把已确认可用又显示成"待核验"）
    verificationKey: local.verificationKey || null,
    verificationState: local.verificationState || null,
    verificationDetail: local.verificationDetail || '',
    verificationCode: local.verificationCode || null,
    lastSyncedAt: local.lastSyncedAt || (server.latestJob && server.latestJob.lastSyncedAt) || null,
    errorText: local.errorText
  })
  // 有稳定表项时**以表项为载体原地更新**：每次计算都返回同一对象，
  // 这样"按显示行对象身份"判定的轮询/核验写回（isSameTaskTarget）才能成立；
  // 同时避免 computed 每次产生新对象导致下游 watcher 反复触发。
  if (entry && typeof entry === 'object') {
    Object.keys(merged).forEach(function (k) {
      if (entry[k] !== merged[k]) entry[k] = merged[k]
    })
    entry.__local = true
    entry.__localRow = local
    return entry
  }
  return merged
}

/** 从服务器记录恢复本地行状态（§6.3：返回列表/刷新后恢复）。 */
function restoreFromServer (row) {
  const lj = row && row.latestJob
  if (!lj) return row
  row.cmpJobId = lj.cmpJobId || row.cmpJobId
  row.nativeState = lj.nativeState || row.nativeState
  row.syncState = lj.syncState || row.syncState
  // 列表摘要**未经全量核验**：不采用其 resultAvailable 作为完成依据，
  // 只记录任务身份与状态，完成与否等任务查询/详情核验后再定（.cux2 P1-3A）。
  row.resultAvailableFromSummary = lj.resultAvailable === true
  row.unverifiedSummary = true
  if (!row.stage || row.stage === STAGE.UPLOADED) {
    row.stage = lj.cmpJobId ? STAGE.JOB_SUBMITTED : STAGE.UPLOADED
  }
  return row
}

/** 有界轮询预算（§6.3）：最大次数、退避、并发上限。 */
const POLL_DEFAULTS = Object.freeze({
  maxAttempts: 60,
  baseDelayMs: 1500,
  maxDelayMs: 15000,
  maxConcurrent: 3
})

function nextDelay (attempt, opts) {
  const o = Object.assign({}, POLL_DEFAULTS, opts || {})
  const d = o.baseDelayMs * Math.pow(1.5, Math.max(0, attempt))
  return Math.min(o.maxDelayMs, Math.round(d))
}

/** 是否应停止轮询（超出次数预算）。 */
function shouldStopPolling (attempt, opts) {
  const o = Object.assign({}, POLL_DEFAULTS, opts || {})
  return attempt >= o.maxAttempts
}

/** 选中文件后的本地校验（不合法不发请求）。 */
function validateFile (file, maxBytes) {
  const name = (file && file.name ? file.name : '').toLowerCase()
  if (!name) return { ok: false, reason: '未选择文件' }
  if (name.lastIndexOf('.pdf') !== name.length - 4) return { ok: false, reason: '仅支持 .pdf 文件' }
  if (maxBytes && file.size > maxBytes) {
    return { ok: false, reason: '文件超过 ' + Math.round(maxBytes / 1024 / 1024) + 'MB 上限' }
  }
  return { ok: true }
}

module.exports = {
  STAGE: STAGE,
  POLL_DEFAULTS: POLL_DEFAULTS,
  createLocalRow: createLocalRow,
  applyUploadProgress: applyUploadProgress,
  applyUploaded: applyUploaded,
  jobDisplayOf: jobDisplayOf,
  clearVerification: clearVerification,
  isActive: isActive,
  mergeRows: mergeRows,
  stateTargetOf: stateTargetOf,
  isSameTaskTarget: isSameTaskTarget,
  restoreFromServer: restoreFromServer,
  nextDelay: nextDelay,
  shouldStopPolling: shouldStopPolling,
  validateFile: validateFile
}
