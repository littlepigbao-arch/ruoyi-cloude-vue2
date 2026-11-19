// CMP 资产加载队列（TASK-CMP-READ-PERFORMANCE-04 §6.2）。
// 纯逻辑，无 Vue / DOM 依赖，可被 Node 测试直接 require。
//
// 解决的问题：
//   三类资产（普通 / 按结果身份 / 历史属性）原先各自限并发，汇总后会同时发出十几个请求；
//   且 Axios 超时从"调用即计时"，排队项也会被 10 秒超时打断。
//
// 本模块提供**全页共享**的一条队列：
//   - 实际网络并发上限默认 2（三类资产共用同一个槽位池，不是各限 2）；
//   - 按 documentId + 结果完整身份 + assetId（历史再加 valueId）去重；
//   - **未取得槽位的排队项不启动超时**：计时只在拿到槽位后开始；
//   - 切换上下文撤销尚未发出的项；**已发出的请求保持名额直到真实结算**
//     （"取消本地等待"≠"物理请求已终止"）；
//   - 共享请求的某个消费者离开，不影响其他消费者。
'use strict'

/** 三类资产的操作种类：参与去重键，保证不会互相顶替。 */
const ASSET_KIND = Object.freeze({
  PLAIN: 'plain',              // documentId + assetId
  RESULT_IDENTITY: 'result',    // documentId + 结果完整身份 + assetId
  HISTORY_VALUE: 'history'      // documentId + valueId + assetId
})

/** 资产加载状态（§6.2：排队、加载中、加载超时、对象不可定位/读取失败、身份不匹配） */
const STATE = Object.freeze({
  QUEUED: 'QUEUED',
  LOADING: 'LOADING',
  LOADED: 'LOADED',
  TIMEOUT: 'TIMEOUT',
  NOT_FOUND: 'NOT_FOUND',
  READ_FAILED: 'READ_FAILED',
  IDENTITY_MISMATCH: 'IDENTITY_MISMATCH',
  ROUTE_ERROR: 'ROUTE_ERROR',      // 未取到槽位就失败（本地参数/身份错误）
  CANCELLED: 'CANCELLED'
})

const STATE_TEXT = Object.freeze({
  QUEUED: { text: '排队中', type: 'info' },
  LOADING: { text: '加载中', type: 'info' },
  LOADED: { text: '已加载', type: 'success' },
  TIMEOUT: { text: '加载超时', type: 'warning' },
  NOT_FOUND: { text: '对象不可定位', type: 'danger' },
  READ_FAILED: { text: '读取失败', type: 'danger' },
  IDENTITY_MISMATCH: { text: '身份不匹配', type: 'danger' },
  ROUTE_ERROR: { text: '请求无法发出', type: 'danger' },
  CANCELLED: { text: '已取消', type: 'info' }
})

const DEFAULT_CONCURRENCY = 2
const DEFAULT_TIMEOUT_MS = 120000

function isPlainObject (v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/**
 * 去重键：操作种类 + documentId + assetId + （历史）valueId + 完整身份。
 */
function assetKey (kind, params, identity) {
  const p = isPlainObject(params) ? params : {}
  const parts = [String(kind || ''), String(p.documentId || ''), String(p.assetId || '')]
  if (p.valueId) parts.push('v=' + String(p.valueId))
  const id = isPlainObject(identity) ? identity : null
  if (id && id.jobId) {
    parts.push('id=' + String(id.jobId) + '/' + String(id.attemptNo) + '/' +
      String(id.manifestSha256 || ''))
  }
  return parts.join('|')
}

/** 错误分类：保留稳定错误码，不把一切失败画成同一个坏图标。 */
function classifyError (err) {
  if (!err) return STATE.READ_FAILED
  if (err.timedOut) return STATE.TIMEOUT
  const code = err.code || (err.result && err.result.code)
  if (code === 'ASSET_NOT_FOUND' || code === 'NOT_FOUND') return STATE.NOT_FOUND
  if (code === 'RESULT_INTEGRITY' || code === 'IDENTITY_MISMATCH') return STATE.IDENTITY_MISMATCH
  if (code === 'CANCELLED') return STATE.CANCELLED
  return STATE.READ_FAILED
}

function describeError (err) {
  if (!err) return ''
  if (err.timedOut) return '加载超时'
  return err.message || String(err)
}

/**
 * 创建共享资产队列。
 *
 * @param {Object} options
 *   - limit       实际网络并发上限（默认 2）
 *   - timeoutMs   单请求时限（默认 120000）；**只在取得槽位后才开始计时**
 *   - setTimer/clearTimer 可注入时钟（测试用）
 *   - loader(key, entry)  真正的请求执行体（调用方注入），返回 Promise
 */
function createAssetQueue (options) {
  const opts = options || {}
  const limit = typeof opts.limit === 'number' && opts.limit > 0 ? opts.limit : DEFAULT_CONCURRENCY
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
    ? opts.timeoutMs : DEFAULT_TIMEOUT_MS
  const setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer || ((h) => clearTimeout(h))
  const loader = typeof opts.loader === 'function' ? opts.loader : null

  let active = 0
  let epoch = 0
  let seq = 0
  const pending = []                      // 排队项（**未启动计时**）
  const inflight = Object.create(null)    // key -> entry（已发出，占用名额）
  const states = Object.create(null)      // key -> {state, detail}（仅展示）
  const listeners = []

  function stats () {
    return { active: active, waiting: pending.length, inflight: Object.keys(inflight).length, limit: limit }
  }

  function emit () {
    const s = stats()
    listeners.slice().forEach(function (fn) {
      try { fn(s) } catch (e) { /* 监听器异常不影响队列 */ }
    })
  }

  function setState (entry, state, detail) {
    entry.state = state
    entry.detail = detail || ''
    states[entry.key] = { state: state, detail: entry.detail }
    emit()
  }

  function pump () {
    while (active < limit && pending.length > 0) {
      const entry = pending.shift()
      if (entry.cancelled || entry.started) continue
      start(entry)
    }
  }

  function start (entry) {
    active++
    entry.started = true
    setState(entry, STATE.LOADING)
    // **取得槽位后才启动超时计时**
    entry.timer = setTimer(function () {
      if (entry.done) return
      entry.timedOut = true
      setState(entry, STATE.TIMEOUT, '加载超时')
    }, timeoutMs)
    let p
    try {
      p = Promise.resolve(loader ? loader(entry.key, entry) : null)
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(function (value) {
      if (!entry.done) {
        entry.done = true
        clearTimer(entry.timer)
        if (!entry.cancelled && !entry.timedOut) setState(entry, STATE.LOADED)
      }
      entry.resolve(value)
      release(entry)
    }, function (err) {
      if (!entry.done) {
        entry.done = true
        clearTimer(entry.timer)
        if (!entry.cancelled && !entry.timedOut) {
          setState(entry, entry.timedOut ? STATE.TIMEOUT : classifyError(err), describeError(err))
        }
      }
      entry.reject(err)
      release(entry)
    })
    emit()
  }

  /** 名额只在**真实结算**后归还（取消本地等待不算）。 */
  function release (entry) {
    if (entry.released) return
    entry.released = true
    active = Math.max(0, active - 1)
    if (inflight[entry.key] === entry) delete inflight[entry.key]
    pump()
    emit()
  }

  /**
   * 请求一个资产。
   * @returns {{key, promise, shared, state(), cancel()}}
   */
  function request (kind, params, identity) {
    const contentKey = assetKey(kind, params, identity)
    // 同键已发出 → 共享同一物理请求（不新增并发占用）
    if (inflight[contentKey]) {
      const shared = inflight[contentKey]
      // RP15 P1（.crp12）：同键复用**必须登记消费者**。此前共享分支不记 consumer，
      // 章节句柄 revokePending 时会把整个物理项撤掉，导致其他有效消费者（侧面板/穿梭预览）
      // 收到 CANCELLED。现在每个句柄都是一名 consumer，只有**最后一名**离开才撤销物理请求。
      const consumer = { cancelled: false }
      shared.consumers.push(consumer)
      return {
        key: contentKey,
        promise: shared.promise,
        shared: true,
        entry: shared,
        consumer: consumer,
        state: function () { return states[contentKey] || { state: shared.state || STATE.QUEUED } },
        cancel: function () { return releaseConsumer(shared, consumer) }
      }
    }
    const entry = {
      id: ++seq,
      key: contentKey,
      kind: kind,
      // 装载器需要这两项：kind 决定走哪个接口，identity 决定是哪个结果版本
      params: params || {},
      identity: identity || null,
      cancelled: false,
      started: false,
      done: false,
      released: false,
      // RP15 P1：该物理请求的消费者集合；首个请求方也在此列
      consumers: [],
      timedOut: false,
      state: STATE.QUEUED,
      detail: ''
    }
    entry.promise = new Promise(function (resolve, reject) {
      entry.resolve = resolve
      entry.reject = reject
    })
    const consumer = { cancelled: false }
    entry.consumers.push(consumer)
    // 先登记在途（占位），避免同键重复入队
    inflight[contentKey] = entry
    setState(entry, STATE.QUEUED)
    pending.push(entry)
    pump()

    return {
      key: contentKey,
      promise: entry.promise,
      shared: false,
      state: function () { return states[contentKey] || { state: entry.state } },
      // RP15 P1：句柄暴露 entry/consumer，供 revokePending 精确撤销自己的需求
      entry: entry,
      consumer: consumer,
      cancel: function () { return releaseConsumer(entry, consumer) }
    }
  }

  /**
   * RP15 P1：撤销**指定请求集合**里尚未发出的排队项（换章节专用）。
   *
   * 与 invalidatePending 的区别：只撤 handles 里、且仍在排队（未 started）的那几条；
   * 已发出（真实传输中）的保持槽位直到结算；**其他消费者**（条目面板、穿梭框）的排队项不受影响。
   * @param {Array<{entry}>} handles request() 返回的句柄集合
   * @returns {number} 实际撤销的数量
   */
  /**
   * RP15 P1：一名消费者离开。
   * - 还有别的消费者：只把自己移出集合，**物理请求照常**（返回 true 表示该需求已撤销）；
   * - 已发出或已结算：不撤请求，仅移出集合；
   * - 没有消费者且尚未发出：撤销整个排队项并 reject。
   */
  function releaseConsumer (entry, consumer) {
    if (!entry || !consumer || consumer.cancelled) return false
    consumer.cancelled = true
    var idx = entry.consumers.indexOf(consumer)
    if (idx >= 0) entry.consumers.splice(idx, 1)
    if (entry.consumers.length > 0) return true      // 还有有效消费者：保留物理请求
    if (entry.started || entry.done) return true     // 已发出：等真实结算
    entry.cancelled = true
    var pidx = pending.indexOf(entry)
    if (pidx >= 0) pending.splice(pidx, 1)
    if (inflight[entry.key] === entry) delete inflight[entry.key]
    setState(entry, STATE.CANCELLED)
    entry.reject(Object.assign(new Error('已取消'), { code: 'CANCELLED' }))
    pump()
    return true
  }

  function revokePending (handles) {
    var revoked = 0
    ;(handles || []).forEach(function (h) {
      if (!h) return
      if (releaseConsumer(h.entry, h.consumer)) revoked++
    })
    if (revoked) emit()
    return revoked
  }

  /** 切换上下文：撤销**尚未发出**的排队项；已发出的保持名额直到结算。 */
  function invalidatePending () {
    epoch++
    // RP15 P1：上下文整体切换（结果换代/销毁）时，排队项一律撤销——
    // 此时所有消费者都基于旧上下文，保留下来只会服务于已失效的身份。
    const revoked = pending.splice(0, pending.length)
    revoked.forEach(function (entry) {
      entry.cancelled = true
      if (inflight[entry.key] === entry) delete inflight[entry.key]
      setState(entry, STATE.CANCELLED)
      entry.reject(Object.assign(new Error('上下文已切换'), { code: 'CANCELLED' }))
    })
    emit()
    return revoked.length
  }

  function subscribe (fn) {
    listeners.push(fn)
    return function () {
      const i = listeners.indexOf(fn)
      if (i >= 0) listeners.splice(i, 1)
    }
  }

  return {
    request: request,
    invalidatePending: invalidatePending,
    revokePending: revokePending,
    stats: stats,
    stateOf: function (key) { return states[key] || null },
    subscribe: subscribe,
    getEpoch: function () { return epoch }
  }
}

/**
 * 用**生产 request.js** 构造装载器（§6.2 / RP10）。
 *
 * 关键点：`requestJson`/`requestBlob` 的超时是**从调用开始计时**的；如果直接把它交给队列，
 * 排队项也会开始计时。因此这里只在**队列分配槽位之后**（loader 被调用时）才真正发起请求，
 * 从而天然满足"未发出的排队项不启动 Axios 超时"。
 *
 * @param {Object} cmpApi 生产 request.js 模块（getAsset / getResultAsset / getPropertyValueAsset）
 * @param {number} timeoutMs 资产读取时限（默认 120000，仅作用于三类资产接口）
 */
function createCmpLoader (cmpApi, timeoutMs) {
  const limit = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const withTimeout = function (p, startedAt) {
    // 资产接口本身已配 120s；这里额外给出"时限到了先返回 TIMEOUT 状态"的信号，
    // 但**不**取消底层请求——名额仍由真实结算归还。
    return new Promise(function (resolve, reject) {
      let settled = false
      const timer = setTimeout(function () {
        if (settled) return
        // 只上报超时状态，不 resolve：Promise 仍等真实结算（保持名额语义）
        if (typeof globalThis !== 'undefined' && globalThis.__cmpAssetTimedOut) {
          globalThis.__cmpAssetTimedOut()
        }
      }, Math.max(0, limit - (Date.now() - startedAt)))
      p.then(function (v) { if (!settled) { settled = true; clearTimeout(timer); resolve(v) } },
        function (e) { if (!settled) { settled = true; clearTimeout(timer); reject(e) } })
    })
  }
  return function loader (key, entry) {
    const kind = entry.kind
    const params = entry.params || {}
    const identity = entry.identity || null
    // 只有此刻（已取得槽位）才发起网络请求 → 超时从这一刻开始
    const startedAt = Date.now()
    let p
    if (kind === ASSET_KIND.PLAIN) {
      p = cmpApi.getAsset(params.documentId, params.assetId)
    } else if (kind === ASSET_KIND.RESULT_IDENTITY) {
      p = cmpApi.getResultAsset(params.documentId, params.assetId, identity)
    } else {
      p = cmpApi.getPropertyValueAsset(params.documentId, params.valueId, params.assetId)
    }
    return withTimeout(Promise.resolve(p).then(function (res) {
      if (res && res.ok) return res.data
      throw Object.assign(new Error((res && res.message) || '资产读取失败'),
        { code: (res && res.code) || 'READ_FAILED', result: res })
    }), startedAt)
  }
}

module.exports = {
  ASSET_KIND: ASSET_KIND,
  STATE: STATE,
  STATE_TEXT: STATE_TEXT,
  DEFAULT_CONCURRENCY: DEFAULT_CONCURRENCY,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  assetKey: assetKey,
  classifyError: classifyError,
  createAssetQueue: createAssetQueue,
  createCmpLoader: createCmpLoader
}
