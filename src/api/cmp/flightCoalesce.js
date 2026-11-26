// CMP 同键在途请求协调（TASK-CMP-STATUS-QUERY-03 §5.2）。
// 纯逻辑、无 Vue / axios 依赖，可被 Node 测试直接 require。
//
// 规则：
//   - 键 = 操作种类 + 规范参数 + （可用时）完整结果身份；不同操作**永不**合并
//     （概览语义 JSON 与任务 DTO 不能共用一个响应，图片不能拿 JSON）。
//   - 只共享**仍在途**的请求；结束（成功/失败）即移除，**不是**长期结果缓存。
//   - 消费者各自拿结果副本；一个消费者退出（本地取消等待）不影响其他消费者。
//   - 在途上限（轻量状态 3 / 完整核验 1）由调用方按操作配置；本模块
//     只负责"同键合并 + 在途计数"，上限判定由调用方在拿号前做。
'use strict'

/** 操作种类（进入键的一部分，保证不同操作不合并）。 */
const KIND = Object.freeze({
  JOB_STATUS: 'job-status',
  JOB_FULL: 'job-full',
  STRUCTURE: 'structure',
  REQUIREMENT_OVERVIEW: 'requirement-overview',
  CONTENT_USAGE: 'content-usage',
  RESULT_ASSET: 'result-asset',
  LIST_DOCUMENTS: 'list-documents',
  DOCUMENT_DETAIL: 'document-detail',
  // TASK-CMP-AI-FILL-05：AI 填充预览（与保存/取值是不同的只读操作）
  AI_FILL: 'ai-fill',
  // TASK-CMP-FILL-WORKSPACE-07：整体填充工作台（只读查询，按 documentId 合并在途）
  FILL_WORKSPACE: 'fill-workspace',
  // 目标汇总内容（大类/叶子直达，按 documentId + propertyId 合并）
  FILL_TARGET_CONTENT: 'fill-target-content',
  // 保存回执查询（幂等核对）
  FILL_OPERATION: 'fill-operation'
})

function isPlainObject (v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/**
 * 键规范：键段一律字符串化并按名称排序，保证 {a:1,b:2} 与 {b:2,a:1} 同键。
 * 未给值的段直接跳过（不写 undefined / null 字符串），避免两种"空"产生两个键。
 */
function buildKey (kind, params, identity) {
  const parts = [String(kind || '')]
  const p = isPlainObject(params) ? params : {}
  Object.keys(p).sort().forEach(function (k) {
    const v = p[k]
    if (v === undefined || v === null || v === '') return
    parts.push(k + '=' + String(v))
  })
  const id = isPlainObject(identity) ? identity : null
  if (id && id.jobId) {
    parts.push('id=' + String(id.jobId) + '/' + String(id.attemptNo) + '/' + String(id.manifestSha256 || ''))
  }
  return parts.join('|')
}

/**
 * 创建协调器。
 * @param {Object} options
 *   - start(key, run)：run 为返回 Promise 的函数；在途时不调用
 *   - onSettled(key)：可选，结算通知（用于统计/日志）
 */
function createFlightCoalesce (options) {
  const opts = options || {}
  const onSettled = typeof opts.onSettled === 'function' ? opts.onSettled : function () {}
  // key -> {promise, key}
  const inflight = Object.create(null)

  function isInFlight (key) {
    return Object.prototype.hasOwnProperty.call(inflight, key)
  }

  function count () {
    return Object.keys(inflight).length
  }

  /**
   * 发起（或加入）同键请求。
   * @returns Promise：解析结果对每个消费者独立（不共享可变对象本身时也按引用返回；
   *   调用方如需修改必须先拷贝——本模块不对结果做深拷贝，避免大 blob 复制）。
   */
  function run (kind, params, identity, start) {
    const key = buildKey(kind, params, identity)
    if (isInFlight(key)) {
      return inflight[key].promise
    }
    let promise
    try {
      promise = Promise.resolve(start(key))
    } catch (e) {
      // 同步异常也按一次失败结算，绝不留下"永远在途"的键
      promise = Promise.reject(e)
    }
    const entry = { promise: promise, key: key }
    inflight[key] = entry
    const settle = function () {
      // 只有仍是同一入口时才移除（同键极端情况下被替换也不误删新入口）
      if (inflight[key] === entry) delete inflight[key]
      onSettled(key)
    }
    entry.promise.then(settle, settle)
    return entry.promise
  }

  /** 只读查询：当前是否在途。 */
  function peek (kind, params, identity) {
    return isInFlight(buildKey(kind, params, identity))
  }

  /** 全部清空（页面销毁时调用；不取消真实请求，仅停止共享记忆）。 */
  function reset () {
    Object.keys(inflight).forEach(function (k) { delete inflight[k] })
  }

  return {
    run: run,
    peek: peek,
    count: count,
    reset: reset,
    buildKey: buildKey
  }
}

/**
 * 有界并发闸门（§5.2：列表轻量状态并发 3、完整核验并发 1）。
 *
 * 公平性：按调用顺序 FIFO 取号（先到先得），不按文档/任务分组，
 * 因此不会出现"前 3 条长期排队把后面的行饿死"。失败/超时也必须在 finally
 * 里 release，否则名额泄漏会让后面的行永远等不到执行。
 */
function createGate (max) {
  const limit = typeof max === 'number' && max > 0 ? max : 1
  let active = 0
  // 每个排队项：{fn, cancelled, token}
  const waiters = []

  function release () {
    if (active > 0) active--
    while (waiters.length > 0 && active < limit) {
      const next = waiters.shift()
      if (next.cancelled) continue        // 已撤销的排队项不占名额、也不执行
      next.fn()
    }
  }

  /**
   * 取一个执行名额。返回的 Promise 解析为 release 函数。
   * - 排队中：Promise 上附带 `cancel()`，撤销后不再占名额（尚未实际执行任何工作）；
   * - 已执行：**不可撤销**，必须由执行体在真正结算时调用 release 归还名额。
   *   （并发上限约束的是实际在途操作，不是"被采信的结论数"。）
   */
  function acquire (options) {
    // priority：插到队首执行（用于"身份已作废的旧请求仍占着槽位"时的新身份，
    // 避免它排在已无意义的旧核验之后空等；旧的执行体自身会在写回时被 epoch 丢弃）
    const priority = !!(options && options.priority)
    if (active < limit) {
      active++
      // **活动槽位不可撤销**：已发出请求必须等它真正结算（或传输层确认取消）才归还名额。
      // "结论不再采信"（epoch 作废）不等于"操作已结束"，提前归还会让并发上限失真。
      return Promise.resolve(release)
    }
    let resolve
    const p = new Promise(function (r) { resolve = r })
    const entry = { cancelled: false, fn: null }
    entry.fn = function () {
      active++
      resolve(release)
    }
    // 只有**尚未执行**的排队项可以取消（它还没有占用物理资源）
    p.cancel = function () {
      if (entry.cancelled) return
      entry.cancelled = true
      resolve(function noop () {})
    }
    if (priority) waiters.unshift(entry)
    else waiters.push(entry)
    return p
  }

  async function withSlot (fn) {
    const releaseSlot = await acquire()
    try {
      return await fn()
    } finally {
      releaseSlot()
    }
  }

  return {
    withSlot: withSlot,
    // 可撤销取号：排队期间身份作废 → cancel() 让位（见 index.vue invalidateVerificationFor）
    acquire: acquire,
    stats: function () { return { active: active, waiting: waiters.length, limit: limit } }
  }
}

module.exports = {
  KIND: KIND,
  buildKey: buildKey,
  createFlightCoalesce: createFlightCoalesce,
  createGate: createGate
}
