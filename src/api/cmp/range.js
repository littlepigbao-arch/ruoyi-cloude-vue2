// CMP 原件回查辅助（纯逻辑，无 Vue / DOM 依赖，可被 Node .cjs 测试直接 require）。
// 契约依据：CONTRACT.md §6 A9（GET /v1/documents/{id}/source，Range 头可选，200/206）。
'use strict'

// 构造 Range 请求头。startByte/endByte 均为包含边界的字节偏移；仅校验基本形状，不构造非法负值。
function buildRangeHeader (startByte, endByte) {
  const start = Number(startByte)
  if (!Number.isInteger(start) || start < 0) {
    throw new Error('invalid range start')
  }
  if (endByte === undefined || endByte === null) {
    return { Range: 'bytes=' + start + '-' }
  }
  const end = Number(endByte)
  if (!Number.isInteger(end) || end < start) {
    throw new Error('invalid range end')
  }
  return { Range: 'bytes=' + start + '-' + end }
}

// 200/206 均为成功（206 = 部分内容，Range 已生效）
function isRangeResponseOk (status) {
  return status === 200 || status === 206
}

// 给（blob）URL 追加 PDF 页码片段 #page=N，供 <iframe>/<embed> 打开指定页。
// 已有 fragment 时先剥除再追加，避免 #page=1#page=2。
function appendPageFragment (url, page) {
  const p = Number(page)
  if (!Number.isInteger(p) || p < 1) {
    throw new Error('invalid page number')
  }
  const base = String(url).split('#')[0]
  return base + '#page=' + p
}

module.exports = {
  buildRangeHeader: buildRangeHeader,
  isRangeResponseOk: isRangeResponseOk,
  appendPageFragment: appendPageFragment
}
