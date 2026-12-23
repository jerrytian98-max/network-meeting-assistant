import { useEffect, useState } from 'react'
import { Icon } from './Interface'
import StatusBanner from './StatusBanner'
import {
  defaultShortcuts, functionKeys, isWebpageMode, overlayActions, reassignShortcut, webpageModes,
  type OverlayShortcuts, type WebpageMode,
} from '../lib/overlay-settings'

type Props = {
  shortcuts: OverlayShortcuts
  onShortcuts: (keys: OverlayShortcuts) => void
  mode: WebpageMode
  onMode: (mode: WebpageMode) => void
  sourceId: string
  onSource: (id: string) => void
  checking: boolean
}

export default function OverlaySettings({ shortcuts, onShortcuts, mode, onMode, sourceId, onSource, checking }: Props) {
  const [sources, setSources] = useState<Array<{ id: string; name: string }>>([])
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')

  useEffect(() => {
    let active = true
    setBusy(true)
    setPreview('')
    setError('')
    window.electron.getVisualSources().then(list => {
      if (!active) return
      setSources(list)
      if (!list.length) setError('未发现可用的屏幕或窗口，请检查屏幕录制权限。')
    }).catch(reason => {
      if (active) setError(String(reason))
    }).finally(() => {
      if (active) setBusy(false)
    })
    return () => { active = false }
  }, [refresh])

  const unavailable = !!sourceId && !sources.some(source => source.id === sourceId)
  const showPreview = async () => {
    setBusy(true)
    setPreview('')
    setError('')
    try {
      const result = await window.electron.captureVisualSource({ sourceId: sourceId || undefined })
      if (!result.ok || !result.dataUrl) throw new Error(result.error || '截图失败')
      setPreview(result.dataUrl)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return <div className="overlay-settings">
    <section className="settings-group">
      <h2><Icon name="screen" />截图来源</h2>
      <label className="field">屏幕或窗口
        <select aria-label="截屏来源" value={sourceId} disabled={busy || checking}
          onChange={event => { setPreview(''); setError(''); onSource(event.target.value) }}>
          <option value="">默认来源{sources[0] ? ' · ' + sources[0].name : ''}</option>
          {unavailable && <option value={sourceId}>原来源不可用，请重新选择</option>}
          {sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
        </select>
      </label>
      <div className="control-row">
        <button type="button" disabled={busy} onClick={() => setRefresh(n => n + 1)}>刷新来源</button>
        <button type="button" disabled={busy || checking || !sources.length || unavailable} onClick={showPreview}>预览截图</button>
      </div>
      {error && <StatusBanner tone="error">{error}</StatusBanner>}
      {preview && <img className="source-preview" src={preview} alt="所选来源的截图预览" />}
      <p>预览图保存在本机截图日志中，不会发送给 AI。进入悬浮模式后按 {shortcuts['screen-answer']} 分析截图。</p>
    </section>
    <section className="settings-group">
      <h2><Icon name="web" />网页识别</h2>
      <label className="field">识别策略
        <select aria-label="网页识别策略" value={mode} onChange={event => {
          if (isWebpageMode(event.target.value)) onMode(event.target.value)
        }}>
          {Object.entries(webpageModes).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
        </select>
      </label>
      <p>{webpageModes[mode].hint}</p>
      <p>仅在悬浮窗点击“网页分析”或按 {shortcuts['smart-webpage']} 时读取并发送给模型。
        {mode !== 'clipboard' && '找不到浏览器窗口时会截取当前屏幕。'}</p>
    </section>
    <section className="settings-group shortcut-settings">
      <header className="tool-heading">
        <h2><Icon name="float" />悬浮快捷键</h2>
        <button type="button" onClick={() => onShortcuts(defaultShortcuts)}>恢复默认快捷键</button>
      </header>
      <div className="shortcut-fields">
        {overlayActions.map(({ id, label }) => <label key={id}>{label}
          <select aria-label={label + '快捷键'} value={shortcuts[id]}
            onChange={event => onShortcuts(reassignShortcut(shortcuts, id, event.target.value))}>
            {functionKeys.map(key => <option key={key}>{key}</option>)}
          </select>
        </label>)}
      </div>
      <p>只在悬浮模式下生效。选择已分配的按键时，两项快捷键会互换。</p>
    </section>
  </div>
}
