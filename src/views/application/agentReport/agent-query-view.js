/**
 * 阶段 2B：普通聊天两段式 queryResult 与任务模式 query_rows 结果的纯展示/透传工具。
 *
 * 该模块只做数据整形，不依赖 Vue/Univer/网络：
 * - markSnapshotTruncated：前端 manualSnapshot 兜底快照打标（字段名必须与后端
 *   WorkbookQueryService.SNAPSHOT_TRUNCATED_FIELD / ..._REASON_FIELD 一致）；
 * - buildChatQueryFields：发送聊天时可选透传 branchId / loadedRevision，取不到就不传；
 * - buildQueryResultView：ChatResponse.queryResult / POST /ai/chat/query 的渲染视图
 *   （有界命中、完整性、来源版本、服务端分页 cursor）；
 * - appendQueryPage：把只读查询接口的下一页合并进已有视图（按 sheetId+address 去重；
 *   来源 revision 变化时返回 stale，绝不把两个版本的命中混在一起）；
 * - classifyQueryPageError：查询接口错误分类（409 + QUERY_CURSOR_STALE/INVALID → stale）；
 * - buildQueryRowsView：任务步骤 dataSummary（后端 querySummary）的渲染视图。
 */

export const SNAPSHOT_TRUNCATED_FIELD = 'snapshotTruncated'
export const SNAPSHOT_TRUNCATED_REASON_FIELD = 'snapshotTruncatedReason'
export const MANUAL_SNAPSHOT_TRUNCATION_REASON = 'workbook.save 失败后按 5000 行 × 500 列兜底导出，可能缺尾'

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch (e) {
    return String(value)
  }
}

function shortRevision(value) {
  const revision = text(value)
  if (!revision) return ''
  return revision.length > 12 ? revision.slice(0, 12) + '…' : revision
}

function toCount(value) {
  const count = Number(value)
  return Number.isFinite(count) && count >= 0 ? count : 0
}

function toCellValues(values) {
  if (!isObject(values)) return []
  return Object.keys(values).map((label) => ({ label, value: text(values[label]) }))
}

function toHit(hit) {
  if (!isObject(hit)) return null
  return {
    sheetId: text(hit.sheetId),
    sheetName: text(hit.sheetName),
    row: toCount(hit.row),
    address: text(hit.address),
    matchedColumn: text(hit.matchedColumn),
    matchedValue: text(hit.matchedValue),
    values: toCellValues(hit.values)
  }
}

function toHits(rawHits, limit) {
  if (!Array.isArray(rawHits)) return []
  return rawHits.slice(0, limit).map(toHit).filter(Boolean)
}

function sourceInfo(raw) {
  const source = isObject(raw.source) ? raw.source : {}
  return {
    revision: text(source.revision),
    revisionShort: shortRevision(source.revision),
    digest: text(source.digest),
    versionMatch: source.versionMatch === true ? true : source.versionMatch === false ? false : null,
    clientLoadedRevision: text(source.clientLoadedRevision),
    clientRevisionShort: shortRevision(source.clientLoadedRevision),
    truncated: source.truncated === true
  }
}

function pagesInfo(raw) {
  const pages = isObject(raw) ? raw : {}
  return {
    pageSize: toCount(pages.pageSize),
    offset: toCount(pages.offset),
    returned: toCount(pages.returned),
    nextCursor: text(pages.nextCursor)
  }
}

function totalsInfo(matched, returned, pageSize, offset) {
  return { matched, returned, pageSize, offset }
}

function hitKey(hit) {
  return text(hit.sheetId) + '\u0000' + text(hit.address)
}

function dedupeHits(hits, seen) {
  const out = []
  hits.forEach((hit) => {
    const key = hitKey(hit)
    if (seen.has(key)) return
    seen.add(key)
    out.push(hit)
  })
  return out
}

function pageLabel(matched, returned) {
  return '命中 ' + matched + ' 条，已返回 ' + returned + ' 条'
}

export function markSnapshotTruncated(snapshot, reason) {
  if (!isObject(snapshot)) return snapshot
  snapshot[SNAPSHOT_TRUNCATED_FIELD] = true
  snapshot[SNAPSHOT_TRUNCATED_REASON_FIELD] = reason || MANUAL_SNAPSHOT_TRUNCATION_REASON
  return snapshot
}

/** 只透传合法的可选字段；branchId 为 0/null/空串或 loadedRevision 非字符串时不传。 */
export function buildChatQueryFields(state) {
  const source = isObject(state) ? state : {}
  const fields = {}
  const branchId = source.branchId
  if ((typeof branchId === 'number' || typeof branchId === 'string') && String(branchId).trim() !== '' && String(branchId) !== '0') {
    fields.branchId = branchId
  }
  const loadedRevision = source.loadedRevision
  if (typeof loadedRevision === 'string' && loadedRevision.trim() !== '') {
    fields.loadedRevision = loadedRevision.trim()
  }
  return fields
}

/**
 * ChatResponse.queryResult / POST /ai/chat/query（结构相同）→ 渲染视图。
 * 无字段/非法返回 null（旧响应兼容）。分页字段：
 * - `pages` 保留最新一页的 `{pageSize,offset,returned,nextCursor}`，并平铺为同名便捷字段；
 * - `returned` 是当前视图已累计展示的命中数，`remaining = matched - returned`；
 * - `hasMore` 仅在 `complete && nextCursor 非空 && remaining>0` 时为 true；
 * - `query` 保留服务端回显的查询条件（含 pageSize，不含 cursor），供「加载更多」复用；
 * - `totals` 归一为 `{matched, returned(累计), pageSize, offset}`。
 */
export function buildQueryResultView(raw) {
  if (!isObject(raw)) return null
  const meaningful = ['status', 'complete', 'totals', 'hits', 'source', 'reason']
  if (!meaningful.some((key) => Object.prototype.hasOwnProperty.call(raw, key))) return null
  const totalsRaw = isObject(raw.totals) ? raw.totals : {}
  const hits = toHits(raw.hits, 100)
  const source = sourceInfo(raw)
  const pages = pagesInfo(raw.pages)
  const matched = toCount(totalsRaw.matched)
  const returned = hits.length
  const remaining = Math.max(matched - returned, 0)
  const pageSize = pages.pageSize || toCount(totalsRaw.pageSize)
  const offset = isObject(raw.pages) ? pages.offset : toCount(totalsRaw.offset)
  const complete = raw.complete === true
  return {
    status: text(raw.status),
    complete,
    reason: text(raw.reason),
    query: isObject(raw.query) ? raw.query : null,
    matched,
    returned,
    remaining,
    hasMore: complete && pages.nextCursor !== '' && remaining > 0,
    pages,
    nextCursor: pages.nextCursor,
    pageSize,
    offset,
    pageReturned: pages.returned || returned,
    totals: totalsInfo(matched, returned, pageSize, offset),
    pageLabel: pageLabel(matched, returned),
    hits,
    ...source
  }
}

/**
 * 把只读查询接口的下一页合并进已有视图（纯函数，不修改入参）。
 * - 按 `sheetId + address` 去重后追加，绝不重复展示同一单元格；
 * - 来源 `source.revision` 不一致时返回 `{stale:true}`，不合并（两个版本的命中不能混在一起）；
 * - 成功后重算 `returned/remaining/hasMore/nextCursor/totals/pageLabel`。
 * @returns {{stale:boolean, applied:boolean, added:number, view:object, reason?:string}}
 */
export function appendQueryPage(view, rawPage) {
  if (!isObject(view) || !Array.isArray(view.hits)) {
    return { stale: false, applied: false, added: 0, view: view || null, reason: 'INVALID_VIEW' }
  }
  const page = buildQueryResultView(rawPage)
  if (!page) {
    return { stale: false, applied: false, added: 0, view, reason: 'INVALID_PAGE' }
  }
  const currentRevision = text(view.revision)
  const nextRevision = text(page.revision)
  if (currentRevision && nextRevision && currentRevision !== nextRevision) {
    return { stale: true, applied: false, added: 0, view, reason: 'SOURCE_REVISION_CHANGED', revision: nextRevision }
  }
  const seen = new Set(view.hits.map(hitKey))
  const addedHits = dedupeHits(page.hits, seen)
  const hits = view.hits.concat(addedHits)
  const matched = page.matched > 0 ? page.matched : toCount(view.matched)
  const returned = hits.length
  const remaining = Math.max(matched - returned, 0)
  const complete = view.complete === true && page.complete === true
  const merged = {
    ...view,
    status: page.status || view.status,
    complete,
    reason: page.reason || view.reason,
    matched,
    returned,
    remaining,
    hasMore: complete && page.nextCursor !== '' && remaining > 0,
    pages: page.pages,
    nextCursor: page.nextCursor,
    pageSize: page.pageSize || view.pageSize,
    offset: page.offset,
    pageReturned: page.pageReturned,
    totals: totalsInfo(matched, returned, page.pageSize || view.pageSize, page.offset),
    pageLabel: pageLabel(matched, returned),
    hits
  }
  return { stale: false, applied: true, added: addedHits.length, view: merged }
}

/**
 * 查询接口错误分类：仅「HTTP/业务状态 409 + 消息含 QUERY_CURSOR_STALE/INVALID」判定为 stale cursor。
 * 非法 spec（QUERY_SPEC_INVALID 等）不在此列，调用方按普通错误展示服务端消息。
 */
export function classifyQueryPageError(error) {
  const source = isObject(error) ? error : {}
  const message = text(source.message || source.msg)
  const rawStatus = source.status !== undefined && source.status !== null ? source.status : source.code
  const status = Number(rawStatus)
  return {
    message,
    status: Number.isFinite(status) ? status : 0,
    stale: status === 409 && /QUERY_CURSOR_(STALE|INVALID)/.test(message)
  }
}

/** 任务步骤 dataSummary（后端 AgentTools.querySummary）→ 展示前若干条命中的视图。 */
export function buildQueryRowsView(summary, limit) {
  if (!isObject(summary)) return null
  const meaningful = ['status', 'complete', 'totals', 'hits', 'source', 'reason']
  if (!meaningful.some((key) => Object.prototype.hasOwnProperty.call(summary, key))) return null
  const max = Number.isInteger(limit) && limit > 0 ? limit : 5
  const totals = isObject(summary.totals) ? summary.totals : {}
  const rawHits = Array.isArray(summary.hits) ? summary.hits : []
  const hits = toHits(rawHits, max)
  const source = sourceInfo(summary)
  return {
    ...source,
    status: text(summary.status),
    complete: summary.complete === true,
    reason: text(summary.reason),
    matched: toCount(totals.matched),
    returned: hits.length,
    pageLabel: '命中 ' + toCount(totals.matched) + ' 条，已返回 ' + hits.length + ' 条',
    hits,
    truncated: rawHits.length > max
  }
}
