/**
 * 复审 P3：表格页「自动保存」开关的纯偏好模块（不依赖 Vue/Univer/网络，便于离线回归）。
 *
 * 语义（2026-12-11 用户改口径：默认关闭）：
 * - 默认关闭（false）；storage 缺失、读取抛错、值非法时一律回退 false（不替用户自动写服务器）；
 * - 只有显式持久化的 'true'（兼容 '1'，大小写不敏感）才视为开启；
 * - 关闭后自动保存入口不再排 timer / 不保存，由「保存」按钮与阻止切换/预览的判定接管。
 */

/** localStorage key（值只写 'true' / 'false'）。 */
export const AUTO_SAVE_STORAGE_KEY = 'agentReport:autoSave'

/** 自动保存关闭且存在未保存修改时，切换工作簿/预览历史版本的阻止提示。 */
export const UNSAVED_BLOCK_MESSAGE = '自动保存已关闭，当前有未保存修改；请先点击“保存”后再切换或预览历史版本。'

/** 读取自动保存偏好：缺省/异常/非法值 → false（默认关闭）；仅显式 'true'/'1' 开启。 */
export function readAutoSaveEnabled(storage) {
  if (!storage || typeof storage.getItem !== 'function') return false
  let raw
  try {
    raw = storage.getItem(AUTO_SAVE_STORAGE_KEY)
  } catch (e) {
    return false
  }
  if (raw === null || raw === undefined) return false
  const value = String(raw).trim().toLowerCase()
  return value === 'true' || value === '1'
}

/** 持久化自动保存偏好；storage 不可用时静默降级（不阻塞开关本身）。 */
export function writeAutoSaveEnabled(storage, enabled) {
  if (!storage || typeof storage.setItem !== 'function') return false
  try {
    storage.setItem(AUTO_SAVE_STORAGE_KEY, enabled === false ? 'false' : 'true')
    return true
  } catch (e) {
    return false
  }
}

/** 关闭自动保存且仍有未保存修改（pendingCount>0）时才阻止切换/预览。 */
export function shouldBlockForUnsaved(state) {
  const source = state && typeof state === 'object' ? state : {}
  const pending = Number(source.pendingCount)
  return source.autoSaveEnabled === false && Number.isFinite(pending) && pending > 0
}
