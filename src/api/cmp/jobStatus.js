// CMP 三类事实的展示投影（TASK-CMP-STATUS-QUERY-03 §3.1 / §4）。
// 纯逻辑，无 Vue / axios 依赖，可被 Node 测试直接 require。
//
// 三类事实**分开管理**，任何一类的失败都不得改写另外两类：
//   上传：本地字节进度 / 服务端存储确认 / uploadStatus
//   解析：nativeState + syncState + 最后成功同步时间
//   结果核验：完整结果身份（jobId + attemptNo + manifestSha256）的字节/SHA 核验结论
//
// 铁律：
//   - 上传列只读上传事实；解析失败/UNKNOWN 后上传列仍显示"上传完成"；
//   - 100% 字节 ≠ 服务端存储成功；
//   - SUCCEEDED 只是解析终态，结果可用必须由完整核验得出；
//   - 轻量查询的 resultAvailable=false 只表示"未核验"，不得读成"不可用"。
'use strict'

// ---------------------------------------------------------------- 上传事实

/** 上传事实枚举（展示用） */
const UPLOAD_FACT = Object.freeze({
  NONE: 'NONE',                        // 无上传记录（服务器行无 uploadStatus 时）
  QUEUED: 'QUEUED',                    // 排队待上传
  UPLOADING: 'UPLOADING',              // 上传 n%
  STORING: 'STORING',                  // 字节已发完，等服务端存储确认
  STORED: 'STORED',                    // 服务端确认已存储
  UNKNOWN: 'UNKNOWN',                  // 上传响应丢失：待核对（不自动重发）
  FAILED: 'FAILED'                     // 明确上传失败
})

const UPLOAD_LABEL = Object.freeze({
  NONE: { text: '-', type: 'info' },
  QUEUED: { text: '排队上传', type: 'info' },
  UPLOADING: { text: '上传中', type: 'info' },
  STORING: { text: '存储处理中', type: 'info' },
  STORED: { text: '上传完成', type: 'success' },
  UNKNOWN: { text: '上传待核对', type: 'warning' },
  FAILED: { text: '上传失败', type: 'danger' }
})

/** 本地行阶段 → 上传事实（只读 stage，不看 nativeState/syncState）。 */
const LOCAL_STAGE_TO_UPLOAD_FACT = Object.freeze({
  queued: UPLOAD_FACT.QUEUED,
  uploading: UPLOAD_FACT.UPLOADING,
  upload_processing: UPLOAD_FACT.STORING,
  uploaded: UPLOAD_FACT.STORED,
  upload_unknown: UPLOAD_FACT.UNKNOWN,
  create_job: UPLOAD_FACT.STORED,
  job_submitted: UPLOAD_FACT.STORED,
  job_unknown: UPLOAD_FACT.STORED,
  failed: UPLOAD_FACT.FAILED,
  interrupted: UPLOAD_FACT.UNKNOWN
})

/**
 * 上传列投影：**独立于**解析状态。
 *
 * @param {Object} row 合并后的显示行
 * @param {Object} [localRow] 本地行（若有）
 * @returns {{fact, text, type, percent, indeterminate, note}}
 *   note：解释性说明（如"解析失败不影响上传结论"），只在确有必要时给出。
 */
function uploadProjection (row, localRow) {
  // **来源必须显式**，不能凭"有 stage 字段"认定是本地行：
  // 服务器行也会由 restoreFromServer/ensureRowStates 派生 stage（如 job_submitted），
  // 若把它当本地行，就会忽略真实 uploadStatus（FAILED 被显示成"上传完成"）。
  //
  // 判定顺序：
  //   1) 显式传入的 localRow（含 null：调用方明确说"不是本地行"）；
  //   2) 本地行身份标记 `row.__localRow`（合并显示行携带）；
  //   3) 行自身带 `__local: true`（本地行对象本身，createLocalRow 产生）；
  // 其余一律按服务器行处理：只读 uploadStatus。
  var local = null
  if (typeof localRow !== 'undefined') {
    local = localRow
  } else if (row && row.__localRow) {
    local = row.__localRow
  } else if (row && row.__local === true) {
    local = row
  }
  const factOf = function (f, extra) {
    const meta = UPLOAD_LABEL[f] || UPLOAD_LABEL.NONE
    return Object.assign({
      fact: f,
      text: meta.text,
      type: meta.type,
      percent: null,
      indeterminate: false,
      note: ''
    }, extra || {})
  }
  if (local) {
    const fact = LOCAL_STAGE_TO_UPLOAD_FACT[local.stage] || UPLOAD_FACT.NONE
    const pct = typeof local.uploadPercent === 'number' ? local.uploadPercent : 0
    const indet = local.uploadIndeterminate === true
    const extra = {
      percent: fact === UPLOAD_FACT.UPLOADING ? pct : (fact === UPLOAD_FACT.STORED ? 100 : null),
      indeterminate: indet
    }
    if (fact === UPLOAD_FACT.UPLOADING) {
      extra.text = indet ? '上传中 …' : '上传 ' + pct + '%'
    }
    // 已存储后即便解析后续失败/未知，上传列仍如实反映"上传完成"，不串列
    const result = factOf(fact, extra)
    if (fact === UPLOAD_FACT.STORED && row && (row.nativeState === 'FAILED' || row.syncState === 'UNKNOWN')) {
      result.note = '上传已确认存储（与解析结果无关）'
    }
    return result
  }
  // 纯服务器行：只看 uploadStatus，不看 latestJob
  const st = row && row.uploadStatus
  if (st === 'STORED') return factOf(UPLOAD_FACT.STORED)
  if (st === 'FAILED') return factOf(UPLOAD_FACT.FAILED)
  if (!st) return factOf(UPLOAD_FACT.NONE)
  // 未知取值：如实显示原值，不猜成完成
  return { fact: UPLOAD_FACT.NONE, text: String(st), type: 'info', percent: null, indeterminate: false, note: '' }
}

// ---------------------------------------------------------------- 解析事实

const PARSE_FACT = Object.freeze({
  NONE: 'NONE',            // 未提交解析
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  WAITING: 'WAITING',
  CANCELLING: 'CANCELLING',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  SYNC_UNKNOWN: 'SYNC_UNKNOWN',   // 同步待核对（最后已知状态单独给出）
  SUCCEEDED: 'SUCCEEDED'          // 解析终态（≠ 结果可用）
})

const PARSE_LABEL = Object.freeze({
  NONE: { text: '未提交解析', type: 'info' },
  QUEUED: { text: '排队', type: 'primary' },
  RUNNING: { text: '解析中', type: 'primary' },
  WAITING: { text: '等待依赖', type: 'primary' },
  CANCELLING: { text: '取消中', type: 'warning' },
  FAILED: { text: '解析失败', type: 'danger' },
  CANCELLED: { text: '已取消', type: 'info' },
  SYNC_UNKNOWN: { text: '同步待核对', type: 'warning' },
  SUCCEEDED: { text: '解析完成', type: 'success' }
})

/**
 * 解析列投影。
 *
 * @param {Object} row
 * @returns {{fact, text, type, lastKnown, lastSyncedAt, reason}}
 *   syncState=UNKNOWN → fact=SYNC_UNKNOWN，lastKnown 保留最后已知 nativeState
 *   （文案“同步待核对（最后已知：解析中）”），绝不显示为新的终态。
 */
function parseProjection (row) {
  const out = function (fact, extra) {
    const meta = PARSE_LABEL[fact] || PARSE_LABEL.NONE
    return Object.assign({
      fact: fact,
      text: meta.text,
      type: meta.type,
      lastKnown: null,
      lastSyncedAt: null,
      reason: ''
    }, extra || {})
  }
  if (!row) return out(PARSE_FACT.NONE)
  const nat = row.nativeState || null
  const sync = row.syncState || null
  const lastSyncedAt = row.lastSyncedAt || null
  const err = row.errorText || row.errorMessage || ''
  if (!nat && !row.cmpJobId) return out(PARSE_FACT.NONE)
  if (sync === 'UNKNOWN') {
    return out(PARSE_FACT.SYNC_UNKNOWN, {
      lastKnown: nat,
      lastSyncedAt: lastSyncedAt,
      reason: err || '上游状态未知'
    })
  }
  if (!nat) return out(PARSE_FACT.NONE)
  if (nat === 'WAITING' || nat === 'WAITING_DEPENDENCY') return out(PARSE_FACT.WAITING, { reason: err })
  if (nat === 'SUCCEEDED') return out(PARSE_FACT.SUCCEEDED, { reason: err })
  if (nat === 'FAILED') return out(PARSE_FACT.FAILED, { reason: err })
  if (nat === 'CANCELLED') return out(PARSE_FACT.CANCELLED, { reason: err })
  if (nat === 'QUEUED') return out(PARSE_FACT.QUEUED, { reason: err })
  if (nat === 'RUNNING') return out(PARSE_FACT.RUNNING, { reason: err })
  if (nat === 'CANCELLING') return out(PARSE_FACT.CANCELLING, { reason: err })
  return out(PARSE_FACT.NONE, { reason: '未知状态：' + nat })
}

// ---------------------------------------------------------------- 结果核验

/**
 * 核验状态枚举（§3.3）：
 *   NOT_VERIFIED  未核验（含"轻量查询未核验"，绝不等于不可用）
 *   VERIFYING     核验中（有界完整查询在途）
 *   AVAILABLE     完整核验通过，可展示结果
 *   REJECTED      确证拒绝（服务端明确完整性/身份错误码）
 *   UNKNOWN       未知（网络/超时/协议不完整/查询失败）
 */
const VERIFICATION = Object.freeze({
  NOT_VERIFIED: 'NOT_VERIFIED',
  VERIFYING: 'VERIFYING',
  AVAILABLE: 'AVAILABLE',
  REJECTED: 'REJECTED',
  UNKNOWN: 'UNKNOWN'
})

const VERIFICATION_LABEL = Object.freeze({
  NOT_VERIFIED: { text: '结果未核验', type: 'info' },
  VERIFYING: { text: '核验中', type: 'primary' },
  AVAILABLE: { text: '确认可用', type: 'success' },
  REJECTED: { text: '结果确证不可用', type: 'danger' },
  UNKNOWN: { text: '核验待核对', type: 'warning' }
})

/** 明确的结果完整性/身份错误码 → 确证拒绝（其余错误只到 UNKNOWN）。 */
const REJECT_CODES = Object.freeze([
  'RESULT_INTEGRITY',
  'RESULT_UNAVAILABLE',
  'RESULT_NOT_READY'
])

/**
 * 结果核验身份：至少 documentId + cmpJobId；已知时绑定 resultRef + manifestSha256。
 * 身份任一变化 → 旧核验结论失效（换代），同一身份对象重建不算换代。
 */
function resultIdentityOf (row) {
  if (!row) return null
  const ref = (row.resultRef && typeof row.resultRef === 'object') ? row.resultRef : {}
  return {
    documentId: row.documentId || null,
    cmpJobId: row.cmpJobId || null,
    jobId: ref.jobId || row.resultRefJobId || null,
    attemptNo: (ref.attemptNo !== undefined && ref.attemptNo !== null)
      ? ref.attemptNo
      : (row.resultRefAttemptNo !== undefined ? row.resultRefAttemptNo : null),
    manifestSha256: row.publishedManifestSha256 || row.resultManifestSha256 || null
  }
}

/**
 * 从服务端响应提取结果身份事实（状态与完整查询共用）。
 * 未给出的字段返回 null —— 调用方据此区分"补全"与"冲突"。
 */
function identityOfResponse (data) {
  if (!data || typeof data !== 'object') return null
  const ref = (data.resultRef && typeof data.resultRef === 'object') ? data.resultRef : null
  return {
    documentId: data.documentId || null,
    cmpJobId: data.cmpJobId || null,
    jobId: ref ? (ref.jobId || null) : null,
    attemptNo: ref && ref.attemptNo !== undefined && ref.attemptNo !== null ? ref.attemptNo : null,
    manifestSha256: data.publishedManifestSha256 || null
  }
}

function identityKey (id) {
  if (!id || !id.documentId || !id.cmpJobId) return null
  return [id.documentId, id.cmpJobId, id.jobId || '-', id.attemptNo === null || id.attemptNo === undefined ? '-' : id.attemptNo,
    (id.manifestSha256 || '-')].join('|')
}

/**
 * R2-2 [P1]：**生产身份形状**的键（jobId + attemptNo + manifestSha256）。
 *
 * `identityFromStructure` 返回 `{jobId,attemptNo,manifestSha256,cmpJobId}`，
 * **不含 documentId**——用 `identityKey`（要求 documentId/cmpJobId）比较时，
 * 有效身份与它自身比较也返回 null → false，导致正常成功图片被丢弃（复核反例）。
 *
 * 使用方：
 *   - `sameVerificationIdentity` 改用本函数：只比较**结果版本三元组**；
 *   - 资产写回核对要求 documentId/cmpJobId 时另行显式核对（不混用）。
 */
function resultVersionKey (id) {
  if (!id) return null
  const jobId = id.jobId || null
  const attemptNo = (id.attemptNo === undefined || id.attemptNo === null) ? null : id.attemptNo
  const sha = id.manifestSha256 || null
  if (!jobId && attemptNo === null && !sha) return null
  return [jobId || '-', attemptNo === null ? '-' : attemptNo, sha || '-'].join('|')
}

function sameVerificationIdentity (a, b) {
  // R2-2 [P1]：改用生产身份形状键，兼容 identityFromStructure（无 documentId）。
  const ka = resultVersionKey(a)
  const kb = resultVersionKey(b)
  return !!ka && ka !== '-' && ka === kb
}

/**
 * 由一次**完整**查询结果得出核验结论。
 *
 * @param {Object} res   cmpApi.getParseJob(..., {view:'full'}) 的返回 {ok,data|kind,code,httpStatus}
 * @returns {state, detail, code}
 *   只有 res.ok && data.resultVerification !== 'NOT_CHECKED' && resultAvailable===true → AVAILABLE；
 *   明确 REJECT_CODES → REJECTED；其余失败（网络/超时/5xx/协议）→ UNKNOWN；
 *   拿到的是轻量投影（NOT_CHECKED）→ NOT_VERIFIED（不得升级）。
 */
function verificationOutcome (res) {
  if (!res) return { state: VERIFICATION.UNKNOWN, detail: '无响应', code: null }
  if (res.ok && res.data) {
    const data = res.data
    if (data.resultVerification === 'NOT_CHECKED') {
      return { state: VERIFICATION.NOT_VERIFIED, detail: '仅取得轻量状态，未做结果核验', code: null }
    }
    if (data.resultAvailable === true) {
      return { state: VERIFICATION.AVAILABLE, detail: '', code: null }
    }
    // 完整查询 2xx 但 resultAvailable=false：**只能说明"未确认可用"**。
    // 生产 CmpResultService.isResultAvailable 会吞掉所有 CmpException（含对象读取失败/超时），
    // false 没有"已核验且确证坏"的含义；旧接口也不细分原因。因此这里保留 UNKNOWN，
    // 绝不编造 RESULT_INTEGRITY/RESULT_UNAVAILABLE 之类的确证结论（任务书 §3.3）。
    return {
      state: VERIFICATION.UNKNOWN,
      detail: '服务端未确认结果可用（原因未细分：可能是完整性不符，也可能是读取失败/超时）',
      code: 'RESULT_UNCONFIRMED'
    }
  }
  const code = res.code || null
  if (code && REJECT_CODES.indexOf(code) !== -1) {
    return { state: VERIFICATION.REJECTED, detail: res.message || '', code: code }
  }
  return {
    state: VERIFICATION.UNKNOWN,
    detail: res.message || res.kind || '核验请求失败',
    code: code
  }
}

/**
 * 核验结论是否属于当前身份（同任务换代/attempt 变化即失效）。
 * @param {Object} record {identityKey, state, detail, code, at}
 * @param {Object} row    当前行
 */
function verificationStillValid (record, row) {
  if (!record) return false
  const id = resultIdentityOf(row)
  return !!record.identityKey && record.identityKey === identityKey(id)
}

/**
 * 核验结论展示文案（含原因，便于用户判断，不暴露栈）。
 *
 * **每个返回值都必须带 `state`**：模板会对 `state` 做 class 拼接/小写化，
 * 缺少 state 会让正常输入（已 SUCCEEDED 但尚未核验）在渲染时分外抛错。
 * 未知/缺失结论一律落到 NOT_VERIFIED，而不是"不可用"。
 */
function verificationProjection (record) {
  const known = record && record.state && VERIFICATION_LABEL[record.state] ? record.state : null
  const state = known || VERIFICATION.NOT_VERIFIED
  const meta = VERIFICATION_LABEL[state]
  return {
    state: state,
    text: meta.text,
    type: meta.type,
    reason: record && record.detail ? String(record.detail) : ''
  }
}

module.exports = {
  UPLOAD_FACT: UPLOAD_FACT,
  PARSE_FACT: PARSE_FACT,
  VERIFICATION: VERIFICATION,
  REJECT_CODES: REJECT_CODES,
  LOCAL_STAGE_TO_UPLOAD_FACT: LOCAL_STAGE_TO_UPLOAD_FACT,
  uploadProjection: uploadProjection,
  parseProjection: parseProjection,
  resultIdentityOf: resultIdentityOf,
  identityKey: identityKey,
  sameVerificationIdentity: sameVerificationIdentity,
  resultVersionKey: resultVersionKey,
  identityOfResponse: identityOfResponse,
  verificationOutcome: verificationOutcome,
  verificationStillValid: verificationStillValid,
  verificationProjection: verificationProjection
}
