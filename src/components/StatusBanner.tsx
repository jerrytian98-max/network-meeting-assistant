import React from 'react'

/**
 * 统一的状态提示条。把原先散落各处、样式各异的 setXxxStatus 文本收敛成一个组件：
 * - tone 控制语义颜色（info / success / warn / error），不再到处手写颜色十六进制。
 * - aria-live 让状态变化对读屏可见（符合 PRD 11.3「关键错误要有人话提示」）。
 */

type Tone = 'info' | 'success' | 'warn' | 'error'

const TONE_COLOR: Record<Tone, string> = {
  info: 'var(--text-dim, #9ca3af)',
  success: 'var(--ok, #86efac)',
  warn: 'var(--warn, #fbbf24)',
  error: 'var(--danger-text, #fca5a5)',
}

type StatusBannerProps = {
  children: React.ReactNode
  tone?: Tone
  /** assertive 用于错误/需要立即播报的提示，polite 用于普通进度 */
  live?: 'off' | 'polite' | 'assertive'
  style?: React.CSSProperties
}

function StatusBanner({ children, tone = 'info', live = 'polite', style }: StatusBannerProps) {
  return (
    <div
      role="status"
      aria-live={live}
      style={{
        fontSize: '12px',
        lineHeight: 1.5,
        color: TONE_COLOR[tone],
        wordBreak: 'break-word',
        ...style,
      }}
    >
      {children}
    </div>
  )
}

export default React.memo(StatusBanner)
