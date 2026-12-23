import React, { useMemo } from 'react'
import { renderMarkdown } from '../lib/markdown'

/**
 * AI 回答展示。要点：
 * - 单条回答抽成 memo 化的 SuggestionItem，markdown 解析用 useMemo 缓存，
 *   只有正在增长的回复会重新解析，已完成的历史条目不再重复解析，配合
 *   流式节流，长回答下也不卡。
 * - 悬浮窗隐藏提供商和模型标签。
 */

const stripModelLabel = (value: string) =>
  value.replace(/^\[(MiniMax|OpenAI|OpenRouter|硅基流动|DeepSeek|智谱)[^\]]*\]\s*\n?/, '')

type SuggestionItemProps = { text: string; keyPrefix: string }

const SuggestionItem = React.memo(function SuggestionItem({ text, keyPrefix }: SuggestionItemProps) {
  const content = useMemo(() => renderMarkdown(text, keyPrefix), [text, keyPrefix])
  return <>{content}</>
})

type SuggestionViewProps = {
  suggestions: { id: string; text: string }[]
  isGenerating: boolean
}

function SuggestionView({ suggestions, isGenerating }: SuggestionViewProps) {
  if (!suggestions.length) return <span className="overlay-empty">等待会议内容</span>
  return (
    <>
      {suggestions.map((sug, i) => {
        const text = stripModelLabel(sug.text)
        return (
          <div key={sug.id} data-overlay-suggestion-index={i} className="overlay-suggestion-entry">
            {isGenerating && !text.trim()
              ? <span className="overlay-waiting-spinner" role="status" aria-label="正在等待模型回复" />
              : <SuggestionItem text={text} keyPrefix={`overlay-${i}`} />}
          </div>
        )
      })}
      <div className="overlay-scroll-spacer" aria-hidden="true" />
    </>
  )
}

export default React.memo(SuggestionView)
