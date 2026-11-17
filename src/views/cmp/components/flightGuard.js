// 在途请求守卫（纯逻辑，无 Vue / DOM / axios 依赖，可被 Node .cjs 测试直接 require）。
// 用途（契约 §7）：切换条目 / 销毁组件时取消在途响应，过期响应在落地任何状态或
// 创建任何 object URL 之前被丢弃，保证无跨条目泄漏。
//
// 说明：CMP 网络层（src/api/cmp/request.js）不暴露 HTTP 级取消能力，本守卫做
// 应用层取消——cancelAll() 使所有未完成的 token 失效，配合组件内
// "if (!guard.isCurrent(token)) return" 的守卫判断达成同样的可观察效果：
// 过期响应不会写入状态、不会创建 blob URL。
'use strict'

function createFlightGuard () {
  let generation = 0
  const outstanding = new Set()
  return {
    // 开始一次请求，返回 token；组件在响应到达后用 isCurrent(token) 判定是否过期。
    begin: function () {
      const token = { generation: generation, cancelled: false }
      outstanding.add(token)
      return token
    },
    // 请求完成（无论成败）后归还 token。
    end: function (token) {
      if (token) outstanding.delete(token)
    },
    // 取消全部在途请求：换代 + 标记失效。切换条目/销毁组件时调用。
    cancelAll: function () {
      generation += 1
      outstanding.forEach(function (t) { t.cancelled = true })
      outstanding.clear()
    },
    // token 仍有效：未取消且属当前代次。
    isCurrent: function (token) {
      return !!token && token.cancelled === false && token.generation === generation
    },
    outstandingCount: function () { return outstanding.size }
  }
}

module.exports = {
  createFlightGuard: createFlightGuard
}
