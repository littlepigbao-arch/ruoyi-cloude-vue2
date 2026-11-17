// CMP 解析任务有界轮询控制器（纯逻辑，无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require）。
// 任务书规则：
//   - syncState ∈ {PENDING, SYNCED} 且 nativeState ∈ {QUEUED,RUNNING,WAITING,CANCELLING} 时轮询
//   - 每 3s 一次，最多 200 次
//   - 终态 / UNKNOWN / destroy / maxPolls 时停止
//   - document.hidden 时暂停，恢复可见时继续
//   - 刷新按钮复用同一 job（GET），绝不创建新任务
'use strict'

const stateApi = require('./state')

const DEFAULT_INTERVAL_MS = 3000
const DEFAULT_MAX_POLLS = 200

function createPollingController (options) {
  const opts = options || {}
  const fetchJob = opts.fetchJob // (jobId) => Promise<job>：只允许 GET 语义，调用方保证
  const intervalMs = typeof opts.intervalMs === 'number' ? opts.intervalMs : DEFAULT_INTERVAL_MS
  const maxPolls = typeof opts.maxPolls === 'number' ? opts.maxPolls : DEFAULT_MAX_POLLS
  const setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer || ((h) => clearTimeout(h))
  const isHidden = opts.isHidden || (() => false)
  const onUpdate = opts.onUpdate || (() => {})
  const onError = opts.onError || (() => {})
  const onStop = opts.onStop || (() => {})

  if (typeof fetchJob !== 'function') {
    throw new Error('createPollingController: fetchJob(jobId) is required')
  }

  const ctl = {
    jobId: null,
    running: false,
    stopped: true,
    paused: false,
    polls: 0,
    timer: null,
    currentJob: null
  }
  let generation = 0

  function clearTimerSafe () {
    if (ctl.timer != null) {
      try { clearTimer(ctl.timer) } catch (e) { /* noop */ }
      ctl.timer = null
    }
  }

  function schedule () {
    if (ctl.stopped) return
    if (isHidden()) {
      // 页面隐藏：暂停，不遗留计时器；恢复可见时由 notifyVisible() 唤醒
      ctl.paused = true
      return
    }
    ctl.paused = false
    ctl.timer = setTimer(() => {
      ctl.timer = null
      tick()
    }, intervalMs)
  }

  function stop (reason) {
    generation++ // 使任何在途响应失效
    ctl.stopped = true
    ctl.running = false
    ctl.paused = false
    clearTimerSafe()
    onStop(reason)
  }

  async function tick () {
    if (ctl.stopped) return
    const gen = generation
    ctl.polls++
    let job
    try {
      job = await fetchJob(ctl.jobId)
    } catch (e) {
      if (gen !== generation) return // 已停止/已重建，丢弃
      onError(e)
      // 网络抖动不打断有界轮询，继续调度；终态判断交给下一次响应。
      // R5 修复：失败路径同样消耗同一轮询上限——否则连续 HTTP 错误时
      // maxPolls 永不生效，页面会在后台无限重试。
      if (ctl.polls >= maxPolls) {
        stop('max-polls')
        return
      }
      schedule()
      return
    }
    if (gen !== generation) return // 已停止/已重建，丢弃过期响应
    ctl.currentJob = job
    onUpdate(job)
    if (!stateApi.shouldPoll(job)) {
      // 终态停止；UNKNOWN 单独标记（待核对，不代表失败）
      stop(job && job.syncState === 'UNKNOWN' ? 'unknown' : 'terminal')
      return
    }
    if (ctl.polls >= maxPolls) {
      stop('max-polls')
      return
    }
    schedule()
  }

  function start (jobId) {
    if (ctl.running && ctl.jobId === jobId) return
    generation++
    clearTimerSafe()
    ctl.jobId = jobId
    ctl.running = true
    ctl.stopped = false
    ctl.paused = false
    ctl.polls = 0
    ctl.currentJob = null
    // 立即首轮，之后按 intervalMs 调度
    tick()
  }

  // 恢复可见（组件监听 visibilitychange 后调用）
  function notifyVisible () {
    if (ctl.stopped || !ctl.running) return
    if (!ctl.paused) return
    ctl.paused = false
    // 立即补一轮，重新回到有界调度
    tick()
  }

  // 刷新按钮：只读同一 job（GET），绝不创建新任务；
  // 若任务仍活跃则重启有界轮询，否则停止。
  // 缺陷修复：ctl.jobId 只在 start() 时赋值。若页面打开时任务已处于终态
  // （从未 start 过轮询），此处 ctl.jobId 为空会把请求打到 /parse-jobs/undefined。
  // 允许调用方显式传入要刷新的 jobId，仅在未传时才回退到内部状态。
  async function refresh (jobId) {
    const targetId = jobId || ctl.jobId
    if (!targetId) throw new Error('no job to refresh')
    const job = await fetchJob(targetId)
    ctl.currentJob = job
    onUpdate(job)
    if (stateApi.shouldPoll(job)) {
      // R6 修复：用本次已经核对过的 targetId 初始化控制器。
      // 原先传 ctl.jobId，而该值在从未 start 过的页面（任务终态/UNKNOWN 打开）里为 null，
      // 恢复出活跃任务后下一轮会以空 id 请求。
      if (!ctl.running || ctl.stopped) start(targetId)
    } else if (!ctl.stopped) {
      stop(job && job.syncState === 'UNKNOWN' ? 'unknown' : 'terminal')
    }
    return job
  }

  function destroy () {
    if (ctl.stopped && !ctl.running) return
    stop('destroyed')
  }

  return {
    start: start,
    stop: stop,
    refresh: refresh,
    notifyVisible: notifyVisible,
    destroy: destroy,
    getState: function () {
      return {
        jobId: ctl.jobId,
        running: ctl.running,
        stopped: ctl.stopped,
        paused: ctl.paused,
        polls: ctl.polls,
        currentJob: ctl.currentJob
      }
    }
  }
}

module.exports = {
  createPollingController: createPollingController,
  DEFAULT_INTERVAL_MS: DEFAULT_INTERVAL_MS,
  DEFAULT_MAX_POLLS: DEFAULT_MAX_POLLS
}
