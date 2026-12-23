// Opt-in, billable smoke test. Read only the selected development provider's settings.
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const profile = path.resolve(process.argv[2] || path.join(app.getPath('appData'), 'network-meeting-assistant'))
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'hearcue-model-check-')))
delete process.env.VITE_DEV_SERVER_URL
const guard = setTimeout(() => { console.error('FAIL: connection timed out'); app.exit(1) }, 50000)

async function check() {
  const storage = session.fromPath(profile)
  storage.protocol.handle('http', () => new Response('<!doctype html><title>Model check</title>'))
  const reader = new BrowserWindow({ show: false, webPreferences: { session: storage, sandbox: true } })
  await reader.loadURL('http://localhost:5173/')
  const { provider, model, apiKey } = await reader.webContents.executeJavaScript(`(() => {
    const provider = localStorage.getItem('llmProvider')
    if (!['openai','minimax','siliconflow','zhipu','openrouter','deepseek'].includes(provider)) return {}
    return { provider, model: localStorage.getItem(provider + 'SelectedModel'), apiKey: localStorage.getItem(provider + 'ApiKey') }
  })()`)
  reader.destroy()
  if (!provider || !model || !apiKey?.trim()) {
    console.error('FAIL: selected model or credentials not configured in localhost:5173')
    return false
  }
  const requestId = randomUUID()
  const body = {
    model, stream: true, messages: [{ role: 'user', content: '请只回复：连接测试成功' }],
    ...(provider === 'openai' ? { max_completion_tokens: 512 } : { max_tokens: 256 }),
    ...(provider === 'zhipu' && /^glm-[45]/i.test(model) ? { thinking: { type: 'disabled' } } : {}),
  }
  const start = Date.now()
  let raw = ''
  let status
  let done = false
  const sender = {
    isDestroyed: () => false,
    send(_channel, event) {
      if (event.requestId !== requestId) return
      if (event.type === 'chunk') raw += event.chunk
      else { status = event.status; done = event.type === 'done' }
    },
  }
  const [proxy] = ipcMain.listeners('proxy-llm-stream')
  await proxy({ sender }, { requestId, provider, apiKey, body, timeoutMs: 30000, retries: 0 })
  let reply = ''
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    const event = JSON.parse(data)
    if (event.error) done = false
    reply += event.choices?.[0]?.delta?.content || ''
  }
  const ok = done && reply.includes('连接测试成功')
  console.log(JSON.stringify({ ok, provider, model, status, durationMs: Date.now() - start, replyChars: reply.length }))
  return ok
}

app.once('browser-window-created', (_event, window) => {
  window.once('ready-to-show', () => window.hide())
  window.webContents.once('did-finish-load', async () => {
    let ok = false
    try { ok = await check() } catch { console.error('FAIL: unable to read profile or parse model reply') }
    clearTimeout(guard)
    app.exit(ok ? 0 : 1)
  })
})
await import(new URL('../dist-electron/main.js', import.meta.url).href)
