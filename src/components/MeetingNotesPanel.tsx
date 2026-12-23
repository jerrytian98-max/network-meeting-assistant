import { useEffect, useRef, useState, type RefObject } from 'react'
import type { MeetingInfo, MeetingRecord } from '../lib/meeting-types'
import { fullTranscript } from '../lib/meeting-notes'
import MeetingHistoryQA from './MeetingHistoryQA'
import { EmptyState } from './Interface'
import type { AskHistory } from '../lib/meeting-search'

type Props = {
  visible: boolean
  allowPlayback: boolean
  refreshKey: number
  focusId: string
  progress: Record<string, string>
  onGenerate: (id: string) => Promise<void>
  onAsk: AskHistory
}

function duration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds))
  const pair = (value: number) => String(value).padStart(2, '0')
  return [Math.floor(total / 3600) || null, pair(Math.floor(total / 60) % 60), pair(total % 60)].filter(Boolean).join(':')
}

const meetingDate = (date: string) => new Date(date).toLocaleString('sv-SE', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

function MeetingPlayer({ record, player }: { record: MeetingRecord; player: RefObject<HTMLAudioElement> }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const audio = player.current
    return () => audio?.pause()
  }, [record.state, failed, player])
  if (record.state === 'recording') return <p className="meeting-muted">结束会议后即可查看本次录音。</p>
  if (!record.audio) return <p className="meeting-muted">本次会议没有保存录音。</p>
  return <div className="meeting-audio">
    {record.state === 'interrupted' && <span>录音可能不完整</span>}
    {failed ? <span role="alert">录音文件缺失或损坏，无法播放。</span> :
      <audio ref={player} controls preload="metadata" aria-label="播放会议录音" src={`hearcue-audio://local/${record.id}`}
        onError={() => setFailed(true)} />}
  </div>
}

export default function MeetingNotesPanel({ visible, refreshKey, focusId, progress, onGenerate, onAsk, allowPlayback }: Props) {
  const [meetings, setMeetings] = useState<MeetingInfo[]>([])
  const [unreadable, setUnreadable] = useState(0)
  const [record, setRecord] = useState<MeetingRecord | null>(null)
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [actions, setActions] = useState('')
  const [dirty, setDirty] = useState(false)
  const dirtyRef = useRef(false)
  const selectedRef = useRef('')
  const lastFocusRef = useRef('')
  const readVersion = useRef(0)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState<'notes' | 'transcript' | 'ask'>('transcript')
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const player = useRef<HTMLAudioElement>(null)
  const [search, setSearch] = useState('')
  const [sourceAt, setSourceAt] = useState('')
  const sourceTurnRef = useRef<HTMLDivElement>(null)

  const apply = (next: MeetingRecord) => {
    if (selectedRef.current !== next.id) {
      setTab('transcript'); setSearch(''); setSourceAt(''); setStatus('')
    }
    selectedRef.current = next.id
    setRecord(next); setTitle(next.title); setNotes(next.notes); setActions(next.actions)
    dirtyRef.current = false; setDirty(false)
  }
  const open = async (id: string) => {
    if (saving) return false
    if (id === selectedRef.current) return true
    if (dirtyRef.current && !window.confirm('当前修改尚未保存，放弃修改并切换会议？')) return
    const version = ++readVersion.current
    try {
      const result = await window.electron.meetingRequest({ operation: 'read', id })
      if (version !== readVersion.current) return
      if (!result.ok || !result.record) throw new Error(result.error || '会议读取失败')
      apply(result.record); setStatus(''); setSearch(''); setSourceAt('')
      return true
    } catch (error) { setStatus(String(error)) }
  }
  useEffect(() => {
    if (tab === 'transcript' && sourceAt) sourceTurnRef.current?.scrollIntoView({ block: 'nearest' })
  }, [tab, sourceAt, record?.id])

  useEffect(() => {
    if (!visible) return
    let disposed = false
    const version = ++readVersion.current
    void (async () => {
      try {
        const result = await window.electron.meetingRequest({ operation: 'list' })
        if (disposed || version !== readVersion.current) return
        if (!result.ok) throw new Error(result.error)
        setMeetings(result.records || [])
        setUnreadable(result.unreadableMeetings || 0)
        const newFocus = focusId !== lastFocusRef.current
        lastFocusRef.current = focusId
        if (newFocus) {
          setFilter('')
          if (dirtyRef.current && focusId !== selectedRef.current) {
            setStatus('新会议已保存。请先保存当前修改，再从列表切换。')
          } else {
            setTab('transcript')
            setSearch('')
            setSourceAt('')
          }
        }
        const id = dirtyRef.current ? selectedRef.current : (newFocus && focusId) || selectedRef.current || result.records?.[0]?.id
        if (!id || !result.records?.some(item => item.id === id)) {
          setRecord(null); selectedRef.current = ''; return
        }
        const detail = await window.electron.meetingRequest({ operation: 'read', id })
        if (!detail.ok) throw new Error(detail.error || '会议读取失败')
        if (!disposed && version === readVersion.current && detail.record) {
          if (dirtyRef.current) setRecord(detail.record)
          else apply(detail.record)
        }
      } catch (error) { if (!disposed && version === readVersion.current) setStatus(String(error)) }
      finally { if (!disposed) setLoading(false) }
    })()
    return () => { disposed = true }
  }, [refreshKey, focusId, visible])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const edit = (setter: (value: string) => void, value: string) => {
    setter(value); dirtyRef.current = true; setDirty(true)
  }
  const save = async () => {
    if (!record || saving) return
    setSaving(true)
    try {
      const result = await window.electron.meetingRequest({ operation: 'save', id: record.id, revision: record.revision, title, notes, actions })
      if (!result.ok || !result.record) throw new Error(result.error || '保存失败')
      apply(result.record)
      setMeetings(previous => previous.map(item => item.id === record.id ? { ...item, title } : item))
      setStatus('已保存到本机')
    } catch (error) { setStatus(String(error)) }
    finally { setSaving(false) }
  }
  const regenerate = async () => {
    if (!record) return
    if (dirty) { setStatus('请先保存修改，再重新生成'); return }
    if ((notes || actions) && !window.confirm('重新生成会替换当前纪要和后续事项，是否继续？')) return
    await onGenerate(record.id)
  }
  const visibleTurns = tab === 'transcript' && visible
    ? record?.turns.filter(turn => !search || turn.text.toLowerCase().includes(search.toLowerCase())) || []
    : []
  const filtered = meetings.filter(item =>
    !filter.trim() || (item.title + ' ' + meetingDate(item.startedAt)).toLowerCase().includes(filter.trim().toLowerCase()))
  const canSeek = allowPlayback && !!record?.audio && record.state !== 'recording'
  const seek = (seconds: number) => {
    const audio = player.current
    if (!audio) { setStatus('录音不可用'); return }
    // The timestamp is when ASR finalized the sentence, not its first spoken word.
    const end = Number.isFinite(audio.duration) ? audio.duration : seconds
    audio.currentTime = Math.max(0, Math.min(seconds, end) - 5)
    void audio.play().catch(() => { if (player.current === audio) setStatus('请使用上方播放器继续播放') })
  }

  return <section className="meeting-notes-panel">
    <aside className="meeting-sidebar">
      <div className="meeting-sidebar-title"><strong>全部会议</strong><span>{meetings.length}</span></div>
      <input type="search" aria-label="筛选会议" placeholder="搜索名称或日期" value={filter} onChange={e => setFilter(e.target.value)} />
    {unreadable > 0 && <p role="alert">有 {unreadable} 份会议文件无法读取，已跳过。原文件仍保留在日志目录中。</p>}
      {!filtered.length && meetings.length > 0 && <p className="meeting-muted">未找到匹配的会议</p>}
      <div className="meeting-list">
        {filtered.map(item => <button type="button" key={item.id} aria-pressed={item.id === record?.id}
          disabled={saving} onClick={() => void open(item.id)}>
          <strong>{item.title || meetingDate(item.startedAt)}</strong>
          <span>{item.title && meetingDate(item.startedAt) + ' · '}{item.turnCount} 条发言</span>
          <span className="meeting-length">{item.state === 'recording' ? '进行中' :
            item.audio ? '录音 ' + (item.audio.seconds < 1 ? '不足 1 秒' : duration(item.audio.seconds)) : '无录音'}{item.state === 'interrupted' && ' · 中断'}</span>
        </button>)}
      </div>
      <select className="meeting-picker" aria-label="选择录音会议" value={record?.id || ''} onChange={event => void open(event.target.value)} disabled={saving || !filtered.length}>
        {!filtered.some(item => item.id === record?.id) && <option value="">选择会议</option>}
        {filtered.map(item => <option key={item.id} value={item.id}>
          {item.title || meetingDate(item.startedAt)} · {item.turnCount} 条发言{item.audio ? ' · ' + duration(item.audio.seconds) : ''}
        </option>)}
      </select>
    </aside>
    <div className="meeting-detail">
    {!record && <div className="meeting-empty">{loading ? '正在读取会议…' : status || <EmptyState type="history" />}</div>}
    {record && <>
      <div className="meeting-info">
        <h2>{record.title || meetingDate(record.startedAt) + ' 会议'}</h2>
        <span>{record.title && meetingDate(record.startedAt) + ' · '}
          {record.endedAt && '结束于 ' + new Date(record.endedAt).toLocaleTimeString('zh-CN', { hour12: false })}
          {record.audio && (record.audio.microphone ? ' · 电脑输出 + 麦克风' : ' · 仅电脑输出')}
        </span>
      </div>
      {allowPlayback ? <MeetingPlayer key={record.id} record={record} player={player} /> :
        <p className="meeting-muted">采集期间暂停历史回放，避免录入回放声音。</p>}
      <div className="meeting-detail-nav">
        <button type="button" aria-pressed={tab === 'transcript'} onClick={() => setTab('transcript')}>完整转录（{record.turns.length}）</button>
        <button type="button" aria-pressed={tab === 'notes'} onClick={() => setTab('notes')}>纪要与后续事项</button>
        <button type="button" aria-pressed={tab === 'ask'} onClick={() => setTab('ask')}>历史问答</button>
        {dirty ? <small>未保存</small> : progress[record.id] && <small>纪要生成中</small>}
      </div>
      <div hidden={tab !== 'ask'}>
        <MeetingHistoryQA meetingId={record.id} onAsk={onAsk} onOpen={source => {
          void open(source.meetingId).then(opened => {
            if (!opened) return
            setFilter(''); setSearch('')
            setTab(source.kind === 'transcript' ? 'transcript' : 'notes')
            setSourceAt(source.at)
            setStatus(source.at ? `参考发言时间：${new Date(source.at).toLocaleTimeString('zh-CN')}` : '已打开参考会议')
          })
        }} />
      </div>
      {tab === 'notes' && <div className="meeting-editor">
        {record.notesError && <p role="alert">{record.notesError}</p>}
        {progress[record.id] && <pre className="meeting-progress" role="status">{progress[record.id]}</pre>}
        <label>会议名称<input aria-label="会议名称" value={title} maxLength={160} disabled={saving} onChange={event => edit(setTitle, event.target.value)} /></label>
        <label>纪要<textarea aria-label="会议纪要" value={notes} disabled={saving} placeholder="结束会议后自动生成，也可以手动填写" onChange={event => edit(setNotes, event.target.value)} /></label>
        <label>后续事项<textarea aria-label="会议后续事项" value={actions} disabled={saving} placeholder="事项、责任人、时间；未明确的信息不作推断" onChange={event => edit(setActions, event.target.value)} /></label>
        <div className="meeting-toolbar">
          <button type="button" onClick={() => void save()} disabled={!dirty || saving}>{saving ? '保存中...' : '保存修改'}</button>
          <button type="button" onClick={() => void regenerate()} disabled={saving || !!progress[record.id] || record.state === 'recording' || !record.turns.length}>重新生成纪要</button>
          <span role="status">{dirty ? '有未保存的修改。' : ''}{status || (!dirty && record.notesStatus === 'ready' ? '已保存' : '')}</span>
        </div>
      </div>}
      {tab === 'transcript' && <>
        <div className="meeting-toolbar">
          <input type="search" aria-label="搜索完整转录" placeholder="搜索本次转录" value={search} onChange={event => setSearch(event.target.value)} />
          <button type="button" onClick={() => void navigator.clipboard.writeText(fullTranscript(record.turns)).then(() => setStatus('完整转录已复制')).catch(error => setStatus(String(error)))}>复制完整转录</button>
        </div>
        {canSeek && record.turns.length > 0 && <small className="meeting-muted">点击时间回听，从识别完成前约 5 秒开始。</small>}
        <div className="meeting-transcript" key={record.id}>
          {visibleTurns.map(turn => {
            const elapsed = turn.audioOffsetSeconds ?? Math.max(0, (Date.parse(turn.at) - Date.parse(record.startedAt)) / 1000)
            const seconds = Math.min(elapsed, record.audio?.seconds ?? elapsed)
            return <div key={turn.id} ref={turn.at === sourceAt ? sourceTurnRef : undefined} className={`meeting-turn ${turn.speaker === 'self' ? 'meeting-turn-self' : ''} ${turn.at === sourceAt ? 'meeting-turn-source' : ''}`}>
            <small>{turn.speaker === 'self' ? '我' : '对方'} · {canSeek
              ? <button className="turn-seek" type="button" title="回听这段发言" onClick={() => seek(seconds)}>{duration(seconds)}</button>
              : new Date(turn.at).toLocaleTimeString('zh-CN')}</small>
            <p>{turn.text}</p>
          </div>})}
          {!visibleTurns.length && <p>{search ? '暂无匹配的转录' : '本次会议没有转录文字。'}</p>}
        </div>
      </>}
      {status && tab !== 'notes' && <small role="status">{status}</small>}
    </>}
    </div>
  </section>
}
