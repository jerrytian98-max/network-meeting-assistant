import React, { useMemo } from 'react'
import { renderMarkdown } from '../lib/markdown'

/**
 * AI 回答展示。要点：
 * - 单条回答抽成 memo 化的 SuggestionItem，markdown 解析用 useMemo 缓存，
 *   只有「正在增长的最后一条」会重新解析，已完成的历史条目不再重复解析 —— 配合
 *   流式节流，长回答下也不卡。
 * - main / overlay 两种形态共用一套渲染；overlay 会隐藏 "[MiniMax xxx]" 模型标签。
 */

const stripModelLabel = (value: string) =>
  value.replace(/^\[(MiniMax|OpenAI)[^\]]*\]\s*\n?/, '')

type SuggestionItemProps = { text: string; keyPrefix: string }

const SuggestionItem = React.memo(function SuggestionItem({ text, keyPrefix }: SuggestionItemProps) {
  const content = useMemo(() => renderMarkdown(text, keyPrefix), [text, keyPrefix])
  return <>{content}</>
})

type SuggestionViewProps = {
  suggestions: string[]
  isGenerating: boolean
  variant?: 'main' | 'overlay'
}

function SuggestionView({ suggestions, isGenerating, variant = 'main' }: SuggestionViewProps) {
  const isOverlay = variant === 'overlay'

  if (isOverlay) {
    const latest = suggestions.length > 0 ? stripModelLabel(suggestions[suggestions.length - 1]).trim() : ''
    const showWaiting = isGenerating && !latest

    return (
      <>
        {suggestions.map((sug, i) => {
          const overlayText = stripModelLabel(sug)
          if (showWaiting && i === suggestions.length - 1 && !overlayText.trim()) return null
          return (
            <div
              key={i}
              style={{ marginBottom: '16px', borderBottom: '1px solid rgba(148,163,184,0.28)', paddingBottom: '12px' }}
            >
              <SuggestionItem text={overlayText} keyPrefix={`overlay-${i}`} />
            </div>
          )
        })}
        {showWaiting && <span className="overlay-waiting-spinner" role="status" aria-label="正在等待模型回复" />}
        {suggestions.length === 0 && !showWaiting && (
          <span style={{ color: '#6b7280', fontStyle: 'italic' }}>等待AI回复...</span>
        )}
      </>
    )
  }

  if (suggestions.length === 0) {
    return <span style={{ color: '#6b7280', fontStyle: 'italic' }}>等待上下文...</span>
  }

  return (
    <>
      {suggestions.map((sug, i) => (
        <div
          key={i}
          style={{ marginBottom: '16px', borderBottom: '1px solid rgba(148,163,184,0.18)', paddingBottom: '12px', lineHeight: 1.6 }}
        >
          <SuggestionItem text={sug} keyPrefix={`main-${i}`} />
        </div>
      ))}
    </>
  )
}

export default React.memo(SuggestionView)
