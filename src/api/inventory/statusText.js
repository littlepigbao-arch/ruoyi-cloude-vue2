// 清册界面文案：状态、阶段、文件角色、错误原因与文件校验。
// 纯逻辑，无 axios / DOM 依赖，可被 Node .cjs 测试直接 require。
//
// 依据 8848 服务（c919_inventory/compare.py、job.py）与前端开发方案：
//   - 失败时 error.message 可能以角色代码开头（previous/current/module…），需要换成中文；
//   - error.role 是逗号分隔的角色代码，页面要指明是“上一版”还是“本次”；
//   - 比对单文件上限 64 MiB，生成参考文件上限 32 MiB（与 8848 服务一致，前端先校验）。
'use strict'

var STATUS = Object.freeze({
  queued: { text: '排队中', type: 'info' },
  running: { text: '处理中', type: 'primary' },
  waiting: { text: '待确认', type: 'warning' },
  succeeded: { text: '已完成', type: 'success' },
  failed: { text: '失败', type: 'danger' }
})

function statusText (status) {
  return (STATUS[status] && STATUS[status].text) || '未知状态'
}

function statusType (status) {
  return (STATUS[status] && STATUS[status].type) || 'info'
}

/** 文件角色：上一版 / 本次；生成任务的角色按编制端口径。 */
var ROLE = Object.freeze({
  previous: '上一版',
  current: '本次',
  module: '设计模块',
  device: '机载设备',
  software: '机载软件',
  component: '零组件',
  disposal: '更改处置',
  params: '参数'
})

function roleText (role) {
  if (!role) return ''
  return String(role)
    .split(',')
    .map(function (item) { return ROLE[item.trim()] || item.trim() })
    .join('、')
}

/** 失败阶段说明：便于用户判断能否换文件重试。 */
var FAILED_STAGE = Object.freeze({
  storage: '报告存储失败；可稍后按原任务重新比对',
  validate: '文件校验未通过',
  compare: '比较处理失败'
})

/**
 * 失败原因：服务端 message 可能以角色代码开头（previous / current / module …），
 * 换成中文并保证能定位到文件；已含中文角色时不再重复追加。
 */
function errorText (error) {
  if (!error) return ''
  var message = error.message || '处理失败'
  var role = error.role || ''
  var label = roleText(role)
  if (role) {
    var lead = new RegExp('^' + String(role).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[\\s：:，,（(]|$)')
    if (lead.test(message)) {
      message = message.replace(lead, label)
    } else {
      var items = String(role).split(',')
      var already = false
      for (var i = 0; i < items.length; i++) {
        if (message.indexOf(roleText(items[i].trim())) !== -1) { already = true; break }
      }
      if (label && !already) message = message + '（文件：' + label + '）'
    }
  }
  return message
}

/** 文件大小显示。 */
function formatSize (bytes) {
  if (!bytes && bytes !== 0) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

/** 文件选择校验：扩展名、空文件、体积。返回错误文案或空串。 */
function checkFile (file, limit, kind) {
  kind = kind || '文件'
  if (!file) return '请选择' + kind
  if (!/\.xlsx$/i.test(file.name || '')) return kind + '须为 .xlsx 成品清册'
  if (!file.size) return kind + '为空文件'
  if (file.size > limit) return kind + '超过 ' + Math.floor(limit / 1024 / 1024) + ' MiB'
  return ''
}

module.exports = {
  STATUS_TEXT: STATUS,
  FAILED_STAGE: FAILED_STAGE,
  ROLE_TEXT: ROLE,
  statusText: statusText,
  statusType: statusType,
  roleText: roleText,
  errorText: errorText,
  formatSize: formatSize,
  checkFile: checkFile
}
