import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

/**
 * 把一份字符串状态与 localStorage 绑定：初始化时读取，变化时写回。
 * 用它替换原先散落在 App 里 ~12 个 "useState(() => localStorage.getItem(k) || fb)"
 * 配套 "useEffect(() => localStorage.setItem(k, v), [v])" 的重复样板。
 *
 * 刻意保持「按原样存字符串」（不做 JSON 编码），以兼容已有的本地数据、
 * getStored* 读取助手以及配置导入/导出逻辑。
 */
export function usePersistentString(
  key: string,
  fallback = '',
): [string, Dispatch<SetStateAction<string>>] {
  const [value, setValue] = useState<string>(() => {
    if (typeof localStorage === 'undefined') return fallback
    // 用 "|| fallback" 而非 "?? fallback"，保持与原代码 (getItem(k) || FB) 完全一致：
    // 存了空串时回退到默认值（例如清空系统提示词后重新载入会恢复默认模板）。
    return localStorage.getItem(key) || fallback
  })

  // 用 ref 锁定 key，避免把 key 误列进依赖触发重订阅
  const keyRef = useRef(key)
  keyRef.current = key

  useEffect(() => {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(keyRef.current, value)
  }, [value])

  return [value, setValue]
}
