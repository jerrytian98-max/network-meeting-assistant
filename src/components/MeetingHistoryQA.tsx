import { useRef, useState } from 'react'
import type { MeetingSearch, MeetingSource } from '../lib/meeting-types'
import type { AskHistory } from '../lib/meeting-search'
import { renderMarkdown } from '../lib/markdown'

type Entry = { id: number; question: string; answer: string; search?: MeetingSearch; error: string; scope: string }
type Props = { meetingId: string; onAsk: AskHistory; onOpen: (source: MeetingSource) => void }

export default function MeetingHistoryQA({ meetingId, onAsk, onOpen }: Props) {
  const [scope, setScope] = useState('all')
  const [question, setQuestion] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const nextId = useRef(0)

  const submit = async () => {
    const text = question.trim()
    if (!text || busyRef.current || (scope === 'current' && !meetingId)) return
    busyRef.current = true; setBusy(true)
    const id = ++nextId.current
    const scopeId = scope === 'current' ? meetingId : 'all'
    const previous = entries.filter(entry => entry.scope === scopeId && entry.answer && !entry.error).slice(-3)
    const patch = (value: Partial<Entry>) => setEntries(items => items.map(item => item.id === id ? { ...item, ...value } : item))
    setEntries(items => [...items, { id, question: text, answer: '', error: '', scope: scopeId }])
    setQuestion('')
    try {
      const query = /那|这个|他们|对方|刚才|上述|继续/.test(text) && previous.length
        ? `${previous[previous.length - 1].question.slice(0, 1500)}\n${text}` : text
      const result = await window.electron.meetingRequest({ operation: 'search', query, meetingId: scopeId === 'all' ? undefined : scopeId })
      if (!result.ok || !result.search) throw new Error(result.error || '读取历史会议失败')
      patch({ search: result.search })
      if (!result.search.sources.length) {
        patch({ answer: result.search.scannedMeetings
          ? '未检索到相关片段。这不代表会议中从未讨论过，请换用原话中的关键词，或选择“当前选中会议”再问。'
          : '暂无可检索的已结束会议。请先启动并停止一次录音；旧版仅有问答日志的记录不包含完整会议转录。' })
        return
      }
      await onAsk(text, result.search, previous.map(item => ({ question: item.question, answer: item.answer })), answer => patch({ answer }))
    } catch (error) { patch({ error: String(error) }) }
    finally { busyRef.current = false; setBusy(false) }
  }

  return <section className="meeting-history-qa">
    <h3>询问历史会议</h3>
    <p className="meeting-muted">在本机检索转录、纪要和后续事项。提问时会向当前模型发送问题、检索片段和同一范围内最近至多 3 轮问答，可能遗漏其他发言。</p>
    <div className="meeting-toolbar">
      <label>检索范围 <select aria-label="历史问答范围" value={scope} disabled={busy} onChange={event => setScope(event.target.value)}>
        <option value="all">全部已结束会议</option>
        <option value="current" disabled={!meetingId}>当前选中会议</option>
      </select></label>
      <button type="button" disabled={busy || !entries.length} onClick={() => setEntries([])}>清空问答</button>
    </div>
    <div className="meeting-qa-messages" aria-label="历史会议问答记录">
      {entries.map((entry, index) => <article key={entry.id} className="meeting-qa-entry">
        <p className="meeting-qa-question">{entry.question}</p>
        <div className="meeting-qa-answer">{renderMarkdown(entry.answer, `history-qa-${entry.id}`)}</div>
        {busy && index === entries.length - 1 && <p role="status">{entry.search ? '正在生成回答...' : '正在检索本机会议...'}</p>}
        {entry.error && <p role="alert">{entry.error}，可重新输入问题重试。已输出内容可能不完整。</p>}
        {entry.search && <>
          <p className="meeting-muted">检索 {entry.search.scannedMeetings} 场会议，提供 {entry.search.sources.length} 段参考材料{entry.search.limited ? '（命中内容较多，仅提供最相关片段）' : ''}。{entry.search.unreadableMeetings > 0 ? `${entry.search.unreadableMeetings} 场读取失败，未纳入回答。` : ''}</p>
          <details className="meeting-qa-sources">
            <summary>查看参考原文（{entry.search.sources.length}）</summary>
            {entry.search.sources.map(source => <div key={source.citation} className="meeting-qa-source">
              <button type="button" onClick={() => onOpen(source)}>[{source.citation}] {source.title} · {new Date(source.startedAt).toLocaleString('zh-CN')}{source.at ? ` · ${new Date(source.at).toLocaleTimeString('zh-CN')}` : ''}</button>
              <small>{source.kind === 'transcript' ? '实际转录' : source.kind === 'notes' ? '已保存纪要（可能经人工编辑）' : '已保存后续事项（可能经人工编辑）'}</small>
              <p>{source.text}</p>
            </div>)}
          </details>
        </>}
      </article>)}
    </div>
    <form className="meeting-qa-compose" onSubmit={event => { event.preventDefault(); void submit() }}>
      <textarea aria-label="询问历史会议" maxLength={2000} rows={2} placeholder="例如：之前讨论上线验收时，对方提出了哪些顾虑？" value={question} onChange={event => setQuestion(event.target.value)} />
      <button type="submit" disabled={busy || !question.trim() || (scope === 'current' && !meetingId)}>{busy ? '回答中...' : '询问 AI'}</button>
    </form>
  </section>
}
