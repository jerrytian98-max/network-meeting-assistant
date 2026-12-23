// Read credentials inside Chromium and print only test results, never secrets.
const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const WebSocket = require('ws')
const { RPCClient } = require('@alicloud/pop-core')
const root = path.resolve(__dirname, '..')
const profile = process.argv[2]
const audioFile = process.argv[3]
const apply = process.argv.includes('--apply')
const bailian = process.argv.includes('--bailian')
app.setPath('userData', profile)
app.disableHardwareAcceleration()
for (const flag of ['no-sandbox', 'disable-gpu', 'disable-gpu-compositing', 'disable-gpu-sandbox', 'disable-software-rasterizer']) app.commandLine.appendSwitch(flag)
app.commandLine.appendSwitch('use-gl', 'disabled')
const timer = setTimeout(() => { console.log(JSON.stringify({ ok: false, error: 'Test timeout' })); app.exit(1) }, 60000)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } })
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: details.resourceType !== 'mainFrame' }))
  await session.defaultSession.protocol.handle('http', () => new Response('<!doctype html><title>ASR connection check</title>'))
  const keys = ['speechRecognitionProvider', 'aliyunAppKey', 'aliyunToken', 'aliyunAccessKeyId', 'aliyunAccessKeySecret', 'bailianApiKey', 'bailianWorkspaceId', 'bailianRegion', 'bailianVocabularyId']
  let config = {}
  let origin = ''
  try {
    for (const url of ['http://localhost:5173', 'http://127.0.0.1:5173', pathToFileURL(path.join(root, 'dist', 'index.html')).href]) {
      await win.loadURL(url)
      const candidate = await win.webContents.executeJavaScript(`Object.fromEntries(${JSON.stringify(keys)}.map(key => [key, localStorage.getItem(key) || '']))`)
      if (bailian ? candidate.bailianApiKey && candidate.bailianWorkspaceId : candidate.aliyunAppKey && (candidate.aliyunToken || (candidate.aliyunAccessKeyId && candidate.aliyunAccessKeySecret))) {
        config = candidate; origin = new URL(url).origin; break
      }
    }
    if (bailian ? !config.bailianApiKey : !config.aliyunAppKey) { console.log(JSON.stringify({ ok: false, missingCredentials: true, profile })); return }
    let token = config.aliyunToken
    let expires = 0
    let tokenRefreshFailed = false
    if (!bailian && config.aliyunAccessKeyId && config.aliyunAccessKeySecret) {
      const client = new RPCClient({ accessKeyId: config.aliyunAccessKeyId, accessKeySecret: config.aliyunAccessKeySecret,
        endpoint: 'https://nls-meta.cn-shanghai.aliyuncs.com', apiVersion: '2019-02-28', opts: { timeout: 15000 } })
      try {
        const value = await client.request('CreateToken', {}, { method: 'POST' })
        token = value.Token.Id; expires = value.Token.ExpireTime
      } catch (error) {
        tokenRefreshFailed = true
        if (!token) throw error
      }
    }
    const pcm = audioFile && fs.existsSync(audioFile) ? fs.readFileSync(audioFile) : null
    let audio = null
    if (pcm) {
      for (let offset = 12; offset + 8 <= pcm.length;) {
        const length = pcm.readUInt32LE(offset + 4)
        if (pcm.toString('ascii', offset, offset + 4) === 'data') { audio = pcm.subarray(offset + 8, offset + 8 + length); break }
        offset += 8 + length + (length % 2)
      }
      if (!audio?.length) throw new Error('Test WAV contains no audio')
    }
    const result = await new Promise(resolve => {
      const task = randomUUID().replace(/-/g, '')
      const region = config.bailianRegion || 'cn-beijing'
      if (bailian && (!/^[a-zA-Z0-9-]+$/.test(config.bailianWorkspaceId) || !['cn-beijing', 'ap-southeast-1'].includes(region))) throw new Error('Invalid workspace/region')
      const ws = new WebSocket(bailian
        ? `wss://${config.bailianWorkspaceId}.${region}.maas.aliyuncs.com/api-ws/v1/inference`
        : `wss://nls-gateway.cn-shanghai.aliyuncs.com/ws/v1?token=${encodeURIComponent(token)}`, {
        handshakeTimeout: 10000,
        ...(bailian ? { headers: { Authorization: `Bearer ${config.bailianApiKey}`, 'X-DashScope-WorkSpace': config.bailianWorkspaceId } } : {}),
      })
      const events = []; const texts = []; let upload; let offset = 0; let settled = false
      const timeout = setTimeout(() => finish(false, 'Recognition timeout'), 30000)
      const header = name => ({ appkey: config.aliyunAppKey, message_id: randomUUID().replace(/-/g, ''), task_id: task, namespace: 'SpeechTranscriber', name })
      const stopFrame = () => bailian ? { header: { action: 'finish-task', task_id: task, streaming: 'duplex' }, payload: { input: {} } } : { header: header('StopTranscription') }
      const finish = (ok, error) => { if (settled) return; settled = true; clearTimeout(timeout); clearInterval(upload); ws.close(); resolve({ ok, events, recognizedText: texts.at(-1) || '', error }) }
      ws.on('open', () => ws.send(JSON.stringify(bailian ? {
        header: { action: 'run-task', task_id: task, streaming: 'duplex' },
        payload: { task_group: 'audio', task: 'asr', function: 'recognition', model: 'fun-asr-realtime',
          parameters: { format: 'pcm', sample_rate: 16000, semantic_punctuation_enabled: false, max_sentence_silence: 800, heartbeat: true,
            ...(config.bailianVocabularyId ? { vocabulary_id: config.bailianVocabularyId } : {}) }, input: {} },
      } : { header: header('StartTranscription'), payload: {
        format: 'pcm', sample_rate: 16000, enable_intermediate_result: true, enable_punctuation_prediction: true, enable_inverse_text_normalization: true,
      } })))
      ws.on('message', raw => {
        const value = JSON.parse(raw.toString()); const name = value.header?.name || value.header?.event
        if (name) events.push(name)
        if (name === 'TaskFailed' || name === 'task-failed') finish(false, value.header.status_text || value.header.error_message || 'TaskFailed')
        if (name === 'TranscriptionStarted' || name === 'task-started') {
          if (!audio) { ws.send(JSON.stringify(stopFrame())); return }
          upload = setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) return
            if (offset < audio.length) { ws.send(audio.subarray(offset, offset + 6400)); offset += 6400 }
            else { clearInterval(upload); ws.send(JSON.stringify(stopFrame())) }
          }, 200)
        }
        if (value.payload?.result) texts.push(value.payload.result)
        if (value.payload?.output?.sentence?.text) texts.push(value.payload.output.sentence.text)
        if (name === 'TranscriptionCompleted' || name === 'task-finished') finish(!audio || texts.length > 0, audio && !texts.length ? 'No transcript returned' : undefined)
      })
      ws.on('error', () => finish(false, 'ASR network connection failed'))
      ws.on('unexpected-response', (_req, response) => finish(false, `HTTP ${response.statusCode}`))
      ws.on('close', () => { if (!settled) finish(false, 'Connection closed before completion') })
    })
    if (result.ok && apply) {
      const values = { speechRecognitionProvider: bailian ? 'bailian-funasr' : 'aliyun-nls', streamingAsrRestoredV1: '1',
        ...(!bailian ? { aliyunToken: token, aliyunTokenExpireTime: String(expires) } : {}) }
      await win.webContents.executeJavaScript(`for(const [key,value] of Object.entries(${JSON.stringify(values)}))localStorage.setItem(key,value);true`)
      session.defaultSession.flushStorageData()
    }
    console.log(JSON.stringify({ ...result, profile, origin, provider: bailian ? 'bailian-funasr' : 'aliyun-nls', tokenRefreshFailed, saved: result.ok && apply, audioTest: !!audio,
      otherStreamingCredentialsPresent: !!(config.bailianApiKey && config.bailianWorkspaceId) }))
  } catch (error) {
    let message = String(error)
    for (const [key, value] of Object.entries(config)) if (value && /secret|key|token/i.test(key)) message = message.split(value).join('[hidden]')
    console.log(JSON.stringify({ ok: false, error: message }))
  } finally { clearTimeout(timer); win.destroy(); await session.defaultSession.closeAllConnections(); app.quit() }
}).catch(() => { clearTimeout(timer); console.log(JSON.stringify({ ok: false, error: 'Unable to inspect local profile' })); app.exit(1) })
