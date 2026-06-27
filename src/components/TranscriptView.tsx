import React from 'react'

/**
 * 实时转录列表。抽成 memo 组件，使得「打字配置、AI 流式输出」等其它 state 变化时
 * 不会连带重渲染转录区。role="log" + aria-live 让读屏用户也能感知新转录。
 */

type TranscriptViewProps = {
  lines: string[]
}

function TranscriptView({ lines }: TranscriptViewProps) {
  if (lines.length === 0) {
    return <p style={{ color: '#6b7280' }}>等待语音输入...</p>
  }
  return (
    <>
      {lines.map((text, i) => (
        <p key={i} className="transcript-line">
          {text}
        </p>
      ))}
    </>
  )
}

export default React.memo(TranscriptView)
