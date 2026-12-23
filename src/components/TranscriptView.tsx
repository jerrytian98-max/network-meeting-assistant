import React, { useLayoutEffect, useRef } from 'react'
import { EmptyState } from './Interface'

/**
 * 实时转录列表。抽成 memo 组件，使得「打字配置、AI 流式输出」等其它 state 变化时
 * 不会连带重渲染转录区。role="log" + aria-live 让读屏用户也能感知新转录。
 */

type TranscriptViewProps = {
  lines: string[]
}

function TranscriptView({ lines }: TranscriptViewProps) {
  const list = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  useLayoutEffect(() => {
    if (list.current && followLatest.current) list.current.scrollTop = list.current.scrollHeight
  }, [lines])
  return (
    <div className="overlay-transcript" role="log" aria-label="实时转录内容" tabIndex={0} ref={list}
      onScroll={({ currentTarget: el }) => {
        followLatest.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24
      }}>
      {!lines.length && <EmptyState type="transcript" />}
      {lines.map((text, i) => {
        const speaker = text.match(/^((?:我|对方)(?:\([^)]+\))?):\s*/)
        return <p key={i} className={`transcript-line${speaker?.[1] === '我' ? ' transcript-line-self' : ''}`}>
          {speaker && <strong>{speaker[1]}</strong>}
          {speaker ? text.slice(speaker[0].length) : text}
        </p>
      })}
    </div>
  )
}

export default React.memo(TranscriptView)
