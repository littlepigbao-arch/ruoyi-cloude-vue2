/**
 * 工作簿级默认授权（2026-12-03 AI 默认工作簿范围）。
 *
 * 普通 AI 与计划执行在发送前冻结「当前工作簿当前分支全部已有 Sheet」的有限授权：
 * 每个 Sheet 使用一个覆盖其已声明尺寸的 A1 全表矩形，按快照 sheetOrder 稳定顺序生成。
 * 本模块只处理元数据，不生成单元格数组、actions 或额外快照上传；也不把全量内容发给模型。
 */
import { toA1 } from './ai-action-schema'

export const WORKBOOK_SCOPE_MODE = 'workbook'
export const MAX_WORKBOOK_SCOPES = 200

/** 0-based 行列号无关；返回覆盖 rowCount×columnCount 的整表 A1 矩形（如 10 行 × 5 列 → A1:E10）。 */
export function fullTableRange(rowCount, columnCount) {
  if (!Number.isInteger(rowCount) || rowCount <= 0 || !Number.isInteger(columnCount) || columnCount <= 0) {
    throw new Error('WRITE_SCOPE_INVALID: Sheet 尺寸无效')
  }
  return 'A1:' + toA1(rowCount - 1, columnCount - 1)
}

/** 稳定顺序：优先快照 sheetOrder，缺失时回退 sheets 的键序（Object.keys 稳定）。 */
export function snapshotSheetOrder(snapshot) {
  if (!snapshot || !snapshot.sheets || typeof snapshot.sheets !== 'object') {
    throw new Error('WRITE_SCOPE_INVALID: 无法获取工作簿 Sheet 清单')
  }
  const order = Array.isArray(snapshot.sheetOrder) && snapshot.sheetOrder.length
    ? snapshot.sheetOrder
    : Object.keys(snapshot.sheets)
  if (order.length !== Object.keys(snapshot.sheets).length) {
    throw new Error('WRITE_SCOPE_INVALID: Sheet 顺序清单与 Sheet 集合不一致')
  }
  return order
}

/** 为快照生成「每个 Sheet 一个全表矩形」的 writeScopes，按 sheetOrder 稳定顺序。 */
export function buildWorkbookScopes(snapshot) {
  const sheets = snapshot && snapshot.sheets
  const order = snapshotSheetOrder(snapshot)
  const scopes = []
  const seen = new Set()
  for (const sheetId of order) {
    if (seen.has(sheetId)) throw new Error('WRITE_SCOPE_INVALID: Sheet 顺序重复: ' + sheetId)
    seen.add(sheetId)
    const sheet = sheets[sheetId]
    if (!sheet || typeof sheet !== 'object') throw new Error('WRITE_SCOPE_INVALID: Sheet 不存在: ' + sheetId)
    const rowCount = Number(sheet.rowCount)
    const columnCount = Number(sheet.columnCount)
    if (!Number.isInteger(rowCount) || rowCount <= 0 || !Number.isInteger(columnCount) || columnCount <= 0) {
      throw new Error('WRITE_SCOPE_INVALID: Sheet 尺寸无效: ' + sheetId)
    }
    scopes.push({ sheetId, range: fullTableRange(rowCount, columnCount) })
  }
  if (scopes.length > MAX_WORKBOOK_SCOPES) {
    throw new Error('WRITE_SCOPE_INVALID: 工作簿 Sheet 数量超过 ' + MAX_WORKBOOK_SCOPES + ' 张预算')
  }
  return scopes
}

/**
 * 校验 writeScopes 是否恰好覆盖快照全部 Sheet，且每个 Sheet 恰为一个全表矩形。
 * 返回 null 表示合法；否则返回结构化拒绝原因字符串（由调用方抛 Error，逐字透传）。
 */
export function validateWorkbookScopes(scopes, snapshot) {
  let expected
  try {
    expected = buildWorkbookScopes(snapshot)
  } catch (e) {
    return e && e.message ? e.message : 'WRITE_SCOPE_INVALID: 工作簿 Sheet 结构无效'
  }
  if (!Array.isArray(scopes) || scopes.length !== expected.length) {
    return 'WRITE_SCOPE_REQUIRED: 工作簿授权必须恰好覆盖全部 Sheet'
  }
  const expectedBySheet = new Map(expected.map(s => [s.sheetId, s.range]))
  const seen = new Set()
  for (const scope of scopes) {
    if (!scope || typeof scope.sheetId !== 'string' || !scope.sheetId.trim()) {
      return 'WRITE_SCOPE_INVALID: Sheet ID 缺失'
    }
    if (seen.has(scope.sheetId)) return 'WRITE_SCOPE_INVALID: Sheet ID 重复: ' + scope.sheetId
    seen.add(scope.sheetId)
    const range = expectedBySheet.get(scope.sheetId)
    if (range === undefined) return 'WRITE_SCOPE_INVALID: 未知 Sheet: ' + scope.sheetId
    if (scope.range !== range) return 'WRITE_SCOPE_INVALID: 授权范围不是全表矩形: ' + scope.sheetId
  }
  return null
}
