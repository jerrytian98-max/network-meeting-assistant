export const overlayActions = [
  { id: 'screen-answer', label: '截图分析' },
  { id: 'toggle-capture', label: '启动、暂停或继续助手' },
  { id: 'smart-webpage', label: '网页分析' },
  { id: 'exit-overlay', label: '退出悬浮' },
] as const

export type OverlayAction = typeof overlayActions[number]['id']
export type OverlayShortcuts = Record<OverlayAction, string>
export const functionKeys = Array.from({ length: 12 }, (_, i) => 'F' + (i + 1))
export const defaultShortcuts: OverlayShortcuts = {
  'screen-answer': 'F1',
  'toggle-capture': 'F2',
  'smart-webpage': 'F3',
  'exit-overlay': 'F4',
}

// Configuration files and IPC messages must not be able to register arbitrary accelerators.
export function validShortcuts(value: unknown): value is OverlayShortcuts {
  if (!value || typeof value !== 'object') return false
  const keys = overlayActions.map(({ id }) => (value as OverlayShortcuts)[id])
  return keys.every(key => functionKeys.includes(key)) && new Set(keys).size === keys.length
}

export function loadShortcuts(): OverlayShortcuts {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('overlayShortcuts') || 'null')
    if (validShortcuts(saved)) return saved
  } catch { /* Ignore a malformed local preference. */ }
  return defaultShortcuts
}

export function reassignShortcut(current: OverlayShortcuts, action: OverlayAction, key: string) {
  const previous = overlayActions.find(({ id }) => current[id] === key)
  const updated = { ...current, [action]: key }
  if (previous) updated[previous.id] = current[action]
  return updated
}

export const clipboardThreshold = 300
export const webpageModes = {
  auto: { label: '自动识别', hint: `优先读取剪贴板中的链接或至少 ${clipboardThreshold} 字的文本，否则截取浏览器画面。` },
  preferClipboard: { label: '优先剪贴板', hint: '优先读取复制的链接或文字，短文本也会发送。剪贴板没有文字时才截取画面。' },
  clipboard: { label: '仅剪贴板', hint: '只读取复制的链接或文字，不截屏。适合长文档或不支持图片的模型。' },
  visible: { label: '仅网页画面', hint: '不读取剪贴板，只截取浏览器当前可见区域。需要支持图片的模型。' },
}
export type WebpageMode = keyof typeof webpageModes
export const isWebpageMode = (value: unknown): value is WebpageMode =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(webpageModes, value)
