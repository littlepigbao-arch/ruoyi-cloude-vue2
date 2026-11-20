// 清册幂等键 + 上传缓存（纯逻辑，无 axios / DOM 依赖，可被 Node .cjs 测试直接 require）。
//
// 契约（8848 服务 comparison.py / service.py）：
//   - 同一份请求因超时或断网重试时必须复用原 Idempotency-Key，服务端据此只创建一个任务；
//   - 修改类型或任一文件后即为一轮新请求，必须换新键；
//   - 已明确结束（成功/失败）的任务再提交，是对同一组文件发起新一轮：也必须换新键；
//   - 生成请求的参考软件清册以 file_id 引用，同一文件的网络重试必须带同一个 file_id，
//     否则服务端按“幂等标识已用于另一组参数”拒绝。
'use strict'

/** UUID v4；非安全上下文（内网 http 非 localhost）没有 crypto.randomUUID，按标准位规则手写。 */
function uuid () {
  var c = typeof globalThis !== 'undefined' && globalThis.crypto
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID()
  }
  var bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  var hex = ''
  for (var j = 0; j < 16; j++) hex += bytes[j].toString(16).padStart(2, '0')
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' +
    hex.slice(16, 20) + '-' + hex.slice(20)
}

/** 文件参与幂等的身份：名称/大小/修改时间（浏览器不允许从磁盘重新读内容做摘要）。 */
function fileStamp (file) {
  if (!file) return null
  return [file.name, file.size, file.lastModified].join(':')
}

/** 幂等签名：固定顺序序列化；文件项用 fileStamp。 */
function signature (parts) {
  var list = []
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i]
    if (part && typeof part === 'object' && typeof part.name !== 'undefined') {
      list.push(fileStamp(part))
    } else {
      list.push(part)
    }
  }
  return JSON.stringify(list)
}

/**
 * 键会话：同一组参数复用同一个键。
 * - keyFor(parts)：参数与上次相同则复用，否则换新键（换回旧参数也算新的一轮，
 *   因为那个键可能已经用在另一组文件上，服务端会 409）；
 * - renew()：终态后显式发起新一轮时换新键；
 * - reset()：清空，下次生成新键。
 */
function createKeyStore (makeKey) {
  var mk = makeKey || uuid
  var snapshot = null
  var key = null
  return {
    keyFor: function (parts) {
      var next = signature(parts)
      if (!key || next !== snapshot) {
        snapshot = next
        key = mk()
      }
      return key
    },
    peek: function () {
      return key
    },
    renew: function () {
      key = mk()
      return key
    },
    reset: function () {
      snapshot = null
      key = null
    }
  }
}

/**
 * 参考软件清册上传缓存：同一文件的 file_id 只上传一次。
 * 超时/断网重试必须带同一个 file_id；更换文件（名称/大小/修改时间变化）才重新上传。
 * 上传失败不缓存，下次提交重新上传。
 */
function createUploadCache (upload) {
  var stamp = null
  var pending = null
  return function uploadOnce (file) {
    var next = signature([file])
    if (next !== stamp) {
      stamp = next
      pending = null
    }
    if (pending && pending.failed) pending = null
    if (!pending) {
      pending = upload(file).then(
        function (result) { return result.file_id },
        function (error) {
          if (pending) pending.failed = true
          throw error
        }
      )
    }
    return pending
  }
}

module.exports = { uuid: uuid, signature: signature, fileStamp: fileStamp, createKeyStore: createKeyStore, createUploadCache: createUploadCache }
