// Build first. Uses synthetic audio and mocked ASR/LLM IPC; no microphone or cloud API is used.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, session } from 'electron'

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hearcue-dual-speech-'))
app.setPath('userData', profile)
delete process.env.VITE_DEV_SERVER_URL
const timeout = setTimeout(() => { console.error('FAIL: test timed out'); app.exit(1) }, 90000)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const requests = []
const answers = []
const summaries = []
const historyQuestions = []
let failNextHistoryQuestion = false
let failNextSummary = false
const audioIds = new Set()

async function waitFor(predicate, description) {
  for (let i = 0; i < 80; i++) { if (await predicate()) return; await delay(100) }
  throw new Error(`Timed out: ${description}`)
}

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', () => { void run(window).catch(error => {
    console.error(error); clearTimeout(timeout); app.exit(1)
  }) })
})

async function run(window) {
  const js = expression => window.webContents.executeJavaScript(expression, true)
  const preview = async name => {
    if (!process.argv.includes('--preview-history')) return
    await delay(250)
    const frame = await window.webContents.capturePage()
    fs.writeFileSync(path.join(profile, name + '.png'), frame.resize({ width: window.getContentSize()[0] }).toPNG())
    console.log('History preview:', path.join(profile, name + '.png'))
  }
  const replace = (name, fn) => { ipcMain.removeHandler(name); ipcMain.handle(name, fn) }
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: /^https?:/.test(details.url) }))
  replace('preconnect-llm-provider', () => ({ ok: true }))
  replace('list-provider-models', () => ({ ok: true, models: ['test-model'] }))
  replace('local-asr-model-status', () => ({ available: true, modelId: 'test', source: 'bundled', missingFiles: [] }))
  replace('get-sources', () => [{ id: 'screen:test', name: 'Synthetic system audio' }])
  let clipboardReads = 0
  let copied = ''
  let captures = 0
  replace('get-clipboard-text', () => { clipboardReads++; return copied })
  desktopCapturer.getSources = async ({ thumbnailSize }) => {
    if (thumbnailSize?.width) captures++
    const thumbnail = nativeImage.createFromBitmap(Buffer.alloc(64, 255), { width: 4, height: 4 })
    return [
      { id: 'screen:fixture', name: '模拟主屏幕', thumbnail },
      { id: 'window:browser', name: '模拟网页 - Chrome', thumbnail },
      { id: 'screen:second', name: '模拟扩展屏幕', thumbnail },
    ]
  }
  replace('local-asr-start', (event, payload) => {
    requests.push(payload.requestId)
    setTimeout(() => event.sender.send('local-asr-event', { requestId: payload.requestId, type: 'ready' }), 0)
    return { ok: true }
  })
  replace('local-asr-stop', (event, payload) => {
    event.sender.send('local-asr-event', { requestId: payload.requestId, type: 'finished' })
    return { ok: true }
  })
  ipcMain.removeAllListeners('local-asr-audio')
  ipcMain.on('local-asr-audio', (_event, payload) => audioIds.add(payload.requestId))
  const realProxy = ipcMain.listeners('proxy-llm-stream')
  ipcMain.removeAllListeners('proxy-llm-stream')
  let holdAnswers = false
  ipcMain.on('proxy-llm-stream', (event, payload) => {
    const summary = payload.body.messages[0].content.includes('会议记录员')
    const history = payload.body.messages[0].content.includes('历史会议问答助手')
    ;(history ? historyQuestions : summary ? summaries : answers).push(payload)
    if (holdAnswers) return
    if (history && failNextHistoryQuestion) {
      failNextHistoryQuestion = false
      event.sender.send('proxy-llm-stream-event', { requestId: payload.requestId, type: 'error', error: { message: 'Test history network failure' } })
      return
    }
    if (summary && failNextSummary) {
      failNextSummary = false
      event.sender.send('proxy-llm-stream-event', { requestId: payload.requestId, type: 'error', error: { message: 'Test summary network failure' } })
      return
    }
    const content = history ? '对方询问了上线验收。[S1]' : summary ? '## 纪要\n双方讨论产品原型和上线验收。\n## 后续事项\n本次会议未明确约定后续事项。' : '测试建议'
    event.sender.send('proxy-llm-stream-event', { requestId: payload.requestId, type: 'chunk',
      chunk: `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n` })
    event.sender.send('proxy-llm-stream-event', { requestId: payload.requestId, type: 'done' })
  })
  await js(`localStorage.clear(); localStorage.setItem('speechRecognitionProvider','local-paraformer');
    localStorage.setItem('systemPromptTemplate','自定义：只整理迭代复盘会的结论。');
    localStorage.setItem('jobDescription','产品上线评审');
    localStorage.setItem('personalResume','我负责验收');
    localStorage.setItem('streamingAsrRestoredV1','1');
    localStorage.setItem('llmProvider','openai'); localStorage.setItem('openaiApiKey','test-key');
    localStorage.setItem('openaiSelectedModel','test-model'); localStorage.setItem('responseCompleteness','0');`)
  const loaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve))
  window.webContents.reload()
  await loaded
  await js(`
    window.testAudio = new AudioContext();
    window.testTracks = [];
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (window.failSystemAudio && constraints.audio.mandatory) throw new Error('Test system audio unavailable');
      if (window.failMicrophone && !constraints.audio.mandatory) throw new Error('Test microphone permission denied');
      const dest = window.testAudio.createMediaStreamDestination();
      const tone = window.testAudio.createOscillator();
      tone.frequency.value = constraints.audio.mandatory ? 400 : 800;
      tone.connect(dest);
      tone.start();
      window.testTracks.push(...dest.stream.getTracks());
      return dest.stream;
    };
    navigator.mediaDevices.enumerateDevices = async () => [];
    true;
  `)
  const click = text => js(`[...document.querySelectorAll('button')].find(button => button.getClientRects().length && button.textContent.trim() === ${JSON.stringify(text)}).click()`)
  const visible = selector => js(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`)
  await waitFor(() => js(`!!document.querySelector('.speech-microphone-toggle')`), 'microphone control')
  const productName = '听弦 · Hearcue'
  assert.equal(app.getName(), 'Hearcue')
  assert.match(window.webContents.getUserAgent(), /^[\x20-\x7e]+$/, 'Audio request headers must be ASCII')
  assert.equal(window.getTitle(), productName)
  assert.equal(await js('document.title'), productName)
  assert.equal(await js("document.querySelector('.brand').textContent.trim()"), '听弦 Hearcue')
  assert(await js("document.querySelector('.brand img').naturalWidth > 0"))
  assert.equal(app.getPath('userData'), profile, 'Changing the display name must not switch profiles')
  console.log('PASS: Hearcue app name, window title, sidebar brand and existing profile')
  const fits = async name => {
    await delay(220)
    assert(await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), name + ' must fit the viewport')
    await preview(name)
  }
  nativeTheme.themeSource = 'light'
  await fits('live')
  window.webContents.setZoomFactor(1.25)
  await fits('live-zoom')
  window.webContents.setZoomFactor(1)
  nativeTheme.themeSource = 'dark'
  await fits('live-dark')
  nativeTheme.themeSource = 'light'
  assert.deepEqual(await js("[...document.querySelectorAll('.workspace-nav button')].map(b => b.textContent.trim())"), ['会议助手', '历史记录', '设置'])
  assert(!await visible('.screen-capture-panel, .webpage-capture-panel, [aria-label="网页地址"]'))
  await click('去检查')
  await waitFor(() => visible('.workbench-check-panel'), 'first-run setup guidance')
  assert.equal(await js("document.querySelectorAll('.workbench-check-item').length"), 6)
  assert.equal(captures + clipboardReads + answers.length, 0, 'guidance must not run checks or read personal data')
  await fits('checks')
  await click('悬浮模式')
  await waitFor(() => visible('.overlay-settings'), 'overlay preferences')
  await fits('overlay-settings')
  await click('配置')
  await waitFor(() => visible('.setup'), 'settings page')
  await fits('settings')
  window.setContentSize(390, 740)
  await fits('settings-small')
  const choose = (selector, value) => js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await click('悬浮模式')
  await waitFor(() => js("!!document.querySelector('[aria-label=截屏来源]:not(:disabled)')"), 'available screenshot sources')
  await choose('[aria-label=截屏来源]', 'screen:second')
  await fits('overlay-settings-small')
  await click('预览截图')
  await waitFor(() => js("document.querySelector('.source-preview')?.naturalWidth > 0"), 'local preview')
  assert.equal(captures, 1)
  assert.equal(answers.length, 0, 'preview never sends a model request')
  await choose('[aria-label=截图分析快捷键]', 'F3')
  assert.equal(await js("document.querySelector('[aria-label=网页分析快捷键]').value"), 'F1', 'duplicate keys swap')
  await click('恢复默认快捷键')
  await click('配置')
  for (const provider of ['minimax', 'openrouter', 'zhipu', 'deepseek', 'siliconflow', 'openai']) {
    await choose('.setup select', provider)
    await waitFor(() => js(`localStorage.getItem('llmProvider') === '${provider}'`), 'switch to ' + provider)
    assert(await js(`document.querySelector('.setup input[type=password]').value === '${provider === 'openai' ? 'test-key' : ''}'`), 'provider key isolation')
  }
  await js("document.querySelector('.setup details summary').click()")
  assert.equal(await js("document.querySelectorAll('.setup details input[type=password]').length"), 5)
  await js("document.querySelector('.setup details summary').click()")
  for (const speech of ['bailian-funasr', 'aliyun-nls', 'deepseek-asr', 'local-paraformer']) {
    await choose('.setup .settings-group:nth-child(2) select', speech)
    await waitFor(() => js(`localStorage.getItem('speechRecognitionProvider') === '${speech}'`), 'speech input ' + speech)
    assert(await js("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), speech + ' compact layout')
  }
  console.log('PASS: adaptive tools, zoom, six model provider fields and four speech service forms')
  await click('系统提示词')
  assert(await visible('.prompt-setup'))
  const readTemplate = () => js("document.querySelector('.prompt-setup textarea').value")
  assert.equal(await readTemplate(), '自定义：只整理迭代复盘会的结论。', 'keep user-written prompts')
  await click('恢复默认')
  await waitFor(async () => (await readTemplate()).includes('会议 AI 助手'), 'meeting prompt restored')
  await fits('prompt-small')
  await click('会议背景')
  assert(await visible('.context-setup'))
  assert.deepEqual(await js("[...document.querySelectorAll('.context-setup textarea')].map(t => t.value)"), ['产品上线评审', '我负责验收'])
  assert.deepEqual(await js("[...document.querySelectorAll('.context-setup strong')].map(t => t.textContent)"), ['会议主题与议程', '我的角色与参考资料'])
  await fits('context-small')
  assert(!await visible('.launch-panel'))
  await click('历史记录')
  await waitFor(() => visible('.meeting-empty'), 'empty history')
  await fits('empty-small')
  assert(!await visible('.launch-panel'))
  await click('会议助手')
  const assertHome = async () => {
    assert(await visible('.launch-panel'))
    assert(!await js("!!document.querySelector('.overlay-container, .transcript-box, .suggestion-box, .compose, input[name=manualText], input[name=overlayManualText]')"))
  }
  await assertHome()
  assert(!await visible('.startup-guide'))
  assert.equal(await js("localStorage.getItem('startupGuideDismissed')"), 'true')
  await js("document.querySelector('.home-context').click()")
  await waitFor(() => visible('.context-setup'), 'open meeting background from home')
  await click('会议助手')
  await click('自定义')
  await waitFor(() => visible('.overlay-settings'), 'open shortcut preferences from home')
  await click('会议助手')
  await fits('live-small')
  window.setContentSize(320, 660)
  await fits('live-min')
  window.setContentSize(1200, 800)
  await fits('home')
  const originalSize = window.getSize()
  await click('启动助手')
  await waitFor(() => visible('.overlay-container'), 'start directly in overlay')
  await waitFor(() => window.getSize()[0] < originalSize[0] && window.getSize()[1] < originalSize[1], 'compact overlay')
  await waitFor(() => requests.length === 2, 'two separate ASR sessions')
  await waitFor(() => audioIds.size === 2, 'PCM delivered on both channels')
  const recordings = path.join(profile, 'ai-debug-logs', 'meetings')
  await waitFor(() => fs.readdirSync(recordings).some(file => file.endsWith('.wav') &&
    fs.statSync(path.join(recordings, file)).size >= 32044), 'first playable second before stop')
  window.minimize()
  await waitFor(() => window.isMinimized(), 'minimized window')
  const wavPath = path.join(recordings, fs.readdirSync(recordings).find(f => f.endsWith('.wav')))
  const beforeMinimized = fs.statSync(wavPath).size
  await waitFor(() => fs.statSync(wavPath).size >= beforeMinimized + 64000, 'background recording while minimized')
  window.restore()
  await delay(400)
  const result = (id, text, final = true) => window.webContents.send('local-asr-event', { requestId: id, type: 'result', text, isFinal: final })
  await js("document.querySelector('.overlay-speech-status').click()")
  result(requests[1], '我负责产品原型设计')
  await waitFor(() => js(`document.querySelector('.transcript-line-self')?.textContent.includes('我负责产品原型设计')`), 'self transcript')
  assert.equal(answers.length, 0, 'self speech must not trigger an LLM request')
  result(requests[0], '你如何处理上线验收？')
  await waitFor(() => answers.length === 1, 'other question triggers exactly one answer')
  assert.match(JSON.stringify(answers[0].body.messages), /我负责产品原型设计/)
  assert.match(JSON.stringify(answers[0].body.messages), /实际发言/)
  assert.match(answers[0].body.messages[0].content, /会议背景.*产品上线评审.*我负责验收.*会议 AI 助手/s)
  assert.match(answers[0].body.messages.at(-1).content, /对方刚刚说/)
  assert.doesNotMatch(JSON.stringify(answers[0].body.messages), /自定义：只整理迭代复盘会的结论/)
  await waitFor(() => js(`document.querySelector('.overlay-result')?.textContent.includes('测试建议')`), 'streamed AI suggestion')
  await preview('live-active')
  result(requests[1], '最后一段补充', false)
  await delay(100)
  await click('结束会议')
  await waitFor(() => visible('.meeting-transcript'), 'end from overlay and review')
  assert.deepEqual(window.getSize(), originalSize, 'restore the full review window')
  assert(!await visible('.overlay-container'))
  await waitFor(() => js(`document.querySelector('.meeting-transcript').textContent.includes('最后一段补充')`), 'tail transcript retained')
  assert.equal(answers.length, 1, 'self tail must not trigger AI')
  await waitFor(() => js("document.querySelector('.meeting-audio audio')?.duration > 1"), 'recording metadata')
  assert(await visible('.meeting-turn'))
  assert(!await visible('.meeting-history-qa'))
  assert(!await visible('.launch-panel'))
  assert.equal(await js("document.querySelector('.workspace-nav [aria-current]').textContent.trim()"), '历史记录')
  const player = "document.querySelector('.meeting-audio audio')"
  await js(`(async () => { const audio = ${player}; audio.muted = true; audio.currentTime = 0.4; await audio.play() })()`)
  await waitFor(() => js(`${player}.currentTime > 0.5`), 'seek and playback')
  await js(`${player}.pause()`)
  await js("document.querySelector('.turn-seek').click()")
  await waitFor(() => js(`!${player}.paused`), 'play from transcript timestamp')
  await js(`${player}.pause()`)
  await click('纪要与后续事项')
  await waitFor(() => js(`document.querySelector('[aria-label="会议纪要"]')?.value.includes('双方讨论产品原型')`), 'automatic summary')
  assert.equal(summaries.length, 1)
  assert.match(summaries[0].body.messages[1].content, /最后一段补充/)
  assert.doesNotMatch(summaries[0].body.messages[1].content, /测试建议/)
  await js(`document.querySelector('[aria-label="会议纪要"]').focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(document.querySelector('[aria-label="会议纪要"]'), '用户编辑的纪要');
    document.querySelector('[aria-label="会议纪要"]').dispatchEvent(new Event('input', { bubbles: true }));`)
  assert(!globalShortcut.isRegistered('F1'))
  await click('会议助手')
  assert(!await visible('.meeting-audio audio'))
  await click('仅打开悬浮窗')
  await waitFor(() => js("!!document.querySelector('.overlay-container')"), 'enter overlay')
  assert(!await js("document.querySelector('.overlay-container').textContent.includes('test-model')"))
  assert.equal(requests.length, 2, 'opening the overlay alone does not capture audio')
  assert(!await js("document.querySelector('.overlay-result').textContent.includes('测试建议')"), 'previous meeting cleared')
  await js(`(() => {
    const input = document.querySelector('[name=overlayManualText]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, '草稿未发送')
    input.dispatchEvent(new Event('input', {bubbles:true}))
  })()`)
  await click('F4 退出悬浮')
  await assertHome()
  await click('仅打开悬浮窗')
  assert.equal(await js("document.querySelector('[name=overlayManualText]').value"), '草稿未发送')
  await click('F4 退出悬浮')
  await waitFor(() => js("!document.querySelector('.overlay-container')"), 'leave overlay')
  assert(!globalShortcut.isRegistered('F1'))
  await click('历史记录')
  assert.equal(await js(`document.querySelector('[aria-label="会议纪要"]').value`), '用户编辑的纪要')
  await click('保存修改')
  await waitFor(() => js(`document.querySelector('.meeting-editor').textContent.includes('已保存到本机')`), 'edit saved')
  await click('完整转录（3）')
  await waitFor(() => js(`document.querySelectorAll('.meeting-turn').length === 3`), 'complete transcript viewer')
  await click('纪要与后续事项')
  await js('window.confirm = () => true; true;')
  failNextSummary = true
  await click('重新生成纪要')
  await waitFor(() => js(`document.querySelector('.meeting-notes-panel [role="alert"]')?.textContent.includes('Test summary network failure')`), 'summary error visible')
  assert.equal(await js(`document.querySelector('[aria-label="会议纪要"]').value`), '用户编辑的纪要', 'failed retry preserves edits')
  assert.equal(summaries.length, 2)

  const askHistory = async question => {
    await click('历史问答')
    await js(`Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(document.querySelector('[aria-label="询问历史会议"]'), ${JSON.stringify(question)});
      document.querySelector('[aria-label="询问历史会议"]').dispatchEvent(new Event('input', { bubbles: true }));`)
    await click('询问 AI')
  }
  await askHistory('上线验收讨论了什么？')
  await waitFor(() => js(`document.querySelector('.meeting-qa-answer')?.textContent.includes('对方询问了上线验收')`), 'streamed history answer')
  assert.equal(historyQuestions.length, 1)
  assert.equal(historyQuestions[0].body.stream, true)
  assert.match(historyQuestions[0].body.messages[1].content, /你如何处理上线验收/)
  assert.doesNotMatch(historyQuestions[0].body.messages[1].content, /测试建议/)
  assert(await js(`document.querySelector('.meeting-qa-sources').textContent.includes('实际转录')`))
  await js(`document.querySelector('.meeting-qa-sources summary').click(); document.querySelector('.meeting-qa-source button').click()`)
  await waitFor(() => js(`document.querySelectorAll('.meeting-turn').length === 3`), 'source opens full transcript')
  await askHistory('量子纠缠和火星基地')
  await waitFor(() => js(`document.querySelectorAll('.meeting-qa-answer')[1]?.textContent.includes('未检索到')`), 'no evidence answer')
  assert.equal(historyQuestions.length, 1, 'no evidence must not call cloud model')
  failNextHistoryQuestion = true
  await askHistory('上线验收')
  await waitFor(() => js(`document.querySelector('.meeting-history-qa [role="alert"]')?.textContent.includes('Test history network failure')`), 'history error visible')
  await askHistory('上线验收')
  await waitFor(() => js(`document.querySelectorAll('.meeting-qa-answer')[3]?.textContent.includes('对方询问')`), 'history retry succeeds')
  assert.equal(answers.length, 1, 'history QA must not enter live conversation pipeline')

  await click('AI 对话与日志')
  await waitFor(() => visible('.history-panel'), 'AI conversation logs')
  await fits('logs')
  assert(!await visible('.meeting-notes-panel'))
  await click('会议回放')
  await waitFor(() => visible('.meeting-notes-panel'), 'back to meeting playback')
  await click('会议助手')
  await js('window.failMicrophone = true')
  await click('启动助手')
  await waitFor(() => js(`document.querySelector('.speech-source-status')?.textContent.includes('Test microphone permission denied')`), 'permission failure surfaced')
  await waitFor(() => visible('.overlay-end:not(:disabled)'), 'system channel survives')
  await click('F4 退出悬浮')
  await assertHome()
  await fits('home-active')
  assert.equal(requests.length, 3, 'failed microphone must not start another ASR session')
  await click('历史记录')
  await waitFor(() => visible('.session-strip'), 'stop control in history')
  assert(!await js(`!!${player}`), 'no history audio while recording')
  await click('返回悬浮窗')
  await waitFor(() => visible('.overlay-end'), 'return to same meeting from history')
  await click('F4 退出悬浮')
  await assertHome()
  assert.equal(requests.length, 3, 'history round-trip must not start another ASR session')
  await click('历史记录')
  await delay(550)
  await click('结束会议')
  await waitFor(() => js("!document.querySelector('.session-strip')"), 'second stop')
  await click('会议助手')
  await js(`document.querySelector('.speech-microphone-toggle input').click()`)
  await click('历史记录')
  await waitFor(() => js(`localStorage.getItem('captureMicrophone') === 'false'`), 'microphone preference persisted')
  const logRoot = path.join(profile, 'ai-debug-logs', 'interactions')
  await waitFor(() => fs.existsSync(logRoot) && fs.readdirSync(logRoot).length >= 4, 'transcript logs')
  const records = fs.readdirSync(logRoot).filter(name => name.endsWith('.json')).map(name => JSON.parse(fs.readFileSync(path.join(logRoot, name), 'utf8')))
  assert(records.some(record => record.speaker === 'self' && record.inputText === '我负责产品原型设计'))
  assert(records.some(record => record.speaker === 'other' && record.inputText === '你如何处理上线验收？'))
  assert(records.some(record => record.sourceType === 'meeting-history-qa' && record.status === 'success' && record.sources.length))
  const meetingFiles = fs.readdirSync(path.join(profile, 'ai-debug-logs', 'meetings')).filter(name => name.endsWith('.json'))
  assert.equal(meetingFiles.length, 2, 'one recording per start/stop, not one per app launch')
  const savedMeetings = meetingFiles.map(name => JSON.parse(fs.readFileSync(path.join(profile, 'ai-debug-logs', 'meetings', name), 'utf8')))
  assert(savedMeetings.some(record => record.notes === '用户编辑的纪要' && record.turns.length === 3))
  for (const meeting of savedMeetings) {
    const dual = meeting.turns.length > 0
    assert.equal(meeting.audio.microphone, dual)
    const wav = fs.readFileSync(path.join(recordings, meeting.id + '.wav'))
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.readUInt32LE(40), wav.length - 44)
    assert.equal(wav.readUInt32LE(24), 16000)
    assert.equal(meeting.audio.seconds, (wav.length - 44) / 32000)
    // Check the last 200ms for both tones, including the final partial chunk.
    const amplitude = hz => {
      let x = 0, y = 0
      for (let i = 0; i < 3200; i++) {
        const sample = wav.readInt16LE(wav.length - 6400 + 2 * i)
        const angle = i * hz * Math.PI / 8000
        x += sample * Math.cos(angle)
        y += sample * Math.sin(angle)
      }
      return Math.hypot(x, y) / 1600
    }
    assert(amplitude(400) > 3000, 'system signal retained')
    assert(dual ? amplitude(800) > 3000 : amplitude(800) < 500, 'microphone signal matches availability')
  }
  await waitFor(() => js(`${player}?.duration > 0`), 'system-only playback')
  const firstId = savedMeetings.find(record => record.audio.microphone).id
  await js("document.querySelectorAll('.meeting-list button')[1].click()")
  await waitFor(() => js(`${player}?.src.endsWith('${firstId}') && ${player}.duration > 1`), 'switch to earlier audio')
  assert(await visible('.turn-seek'))
  const filterInput = (selector, value) => js(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await filterInput('.meeting-sidebar input', 'not-a-meeting')
  await waitFor(() => js("!document.querySelector('.meeting-list button')"), 'filter meetings')
  await filterInput('.meeting-sidebar input', '')
  await filterInput('[aria-label="搜索完整转录"]', '上线验收')
  await waitFor(() => js("document.querySelectorAll('.meeting-turn').length === 1"), 'filter transcript')
  await filterInput('[aria-label="搜索完整转录"]', '')
  await waitFor(() => js("document.querySelectorAll('.meeting-turn').length === 3"), 'reset transcript filter')
  await preview('desktop')
  window.setContentSize(550, 770)
  await waitFor(() => visible('.meeting-picker'), 'compact recording picker')
  await preview('compact')
  assert(await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
  await js(`(() => { const select = document.querySelector('[aria-label="选择录音会议"]')
    select.selectedIndex = 0; select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await waitFor(() => js(`${player} && !${player}.src.endsWith('${firstId}')`), 'compact meeting switch')
  window.setContentSize(1200, 800)
  await click('会议助手')
  await js("document.querySelector('.recording-options input').click()")
  await waitFor(() => js("localStorage.getItem('saveMeetingAudio') === 'false'"), 'recording opt-out')
  await click('启动助手')
  await waitFor(() => requests.length === 4, 'ASR active without saving audio')
  await delay(350)
  await click('结束会议')
  await waitFor(() => visible('.meeting-transcript'), 'stop without recording')
  assert.equal(fs.readdirSync(recordings).filter(file => file.endsWith('.wav')).length, 2)
  await waitFor(() => visible('.meeting-transcript'), 'history with no recording')
  await click('会议助手')
  console.log('PASS: visible navigation, transcript-first review, timestamp playback, notes draft, logs, capture controls, compact layout')
  console.log('PASS: live WAV writes, minimized recording, dual frequencies, mic failure fallback, short tail, playback and seeking, meeting switch, recording opt-out')
  assert.equal(summaries.length, 2, 'empty recording must not invoke summary model')

  await js(`window.failMicrophone = false;
    document.querySelector('.recording-options input').click();
    document.querySelector('.speech-microphone-toggle input').click()`)
  const existing = new Set(fs.readdirSync(recordings))
  const newMeetings = () => fs.readdirSync(recordings).filter(file => file.endsWith('.json') && !existing.has(file))
  const waitCapture = label => waitFor(() => js(`document.querySelector('.overlay-capture-button:not(:disabled)')?.textContent.trim() === '${label}'`), label)
  let toggle
  const register = globalShortcut.register
  const simulateF2 = process.argv.includes('--simulate-f2')
  globalShortcut.register = (key, handler) => {
    if (key === 'F2') {
      toggle = handler
      if (simulateF2) return true
    }
    return register.call(globalShortcut, key, handler)
  }
  assert(!globalShortcut.isRegistered('F2'))
  await click('仅打开悬浮窗')
  await waitCapture('F2 启动助手')
  window.setContentSize(550, 350)
  await fits('overlay')
  window.setContentSize(320, 240)
  await fits('overlay-min')
  window.setContentSize(550, 350)
  if (simulateF2) console.log('Simulating F2 registration without taking the system shortcut')
  await waitFor(() => simulateF2 ? !!toggle : globalShortcut.isRegistered('F2'), 'overlay-only shortcut registered')
  globalShortcut.register = register
  toggle()
  await waitCapture('F2 暂停')
  await waitFor(() => requests.length === 6 && requests.slice(-2).every(id => audioIds.has(id)), 'dual audio in overlay')
  assert(await js(`(() => {
    const line = document.querySelector('.overlay-speech-status')
    const dot = line.querySelector('.recording-indicator')
    return dot?.offsetWidth > 0 && getComputedStyle(dot).backgroundColor === 'rgb(85, 230, 180)' &&
      dot.getAttribute('aria-label').includes('麦克风') && !line.textContent.includes('录音中')
  })()`), 'recording shown as a green dot without the source label')
  result(requests[5], '暂停前的尾句', false)
  await click('F2 暂停')
  await waitCapture('F2 继续')
  assert(await js("window.testTracks.every(track => track.readyState === 'ended')"))
  assert(!await visible('.overlay-container .recording-indicator'))
  await preview('overlay-paused')
  assert.equal(newMeetings().length, 1)
  const sessionFile = path.join(recordings, newMeetings()[0])
  const readSession = () => JSON.parse(fs.readFileSync(sessionFile, 'utf8'))
  const size = () => fs.statSync(sessionFile.replace(/\.json$/, '.wav')).size
  const pausedSize = size()
  assert(pausedSize > 44)
  assert.equal(readSession().state, 'recording')
  assert.equal(readSession().turns[0].text, '暂停前的尾句')
  result(requests[5], '暂停期间的迟到消息')
  await delay(1250)
  assert.equal(size(), pausedSize, 'paused WAV must not grow')
  assert.equal(summaries.length, 2, 'pausing must not trigger notes')
  await js('window.failSystemAudio = true')
  await click('F2 继续')
  await waitFor(() => js("document.querySelector('.overlay-speech-status').textContent.includes('Test system audio unavailable')"), 'resume failure visible')
  await waitCapture('F2 继续')
  assert.equal(readSession().state, 'recording')
  await js('window.failSystemAudio = false')
  toggle()
  await waitCapture('F2 暂停')
  await waitFor(() => requests.length === 8 && requests.slice(-2).every(id => audioIds.has(id)), 'both ASR channels restarted')
  await waitFor(() => size() >= pausedSize + 32000, 'audio appended to original recording')
  const resumedText = '继续后的发言：请说明这个项目中遇到过的最复杂的问题，以及你是如何评估和解决它的。'
  result(requests[7], resumedText)
  await waitFor(() => js("document.querySelector('.overlay-speech-status').textContent.includes('继续后的发言')"), 'resumed transcript')
  await preview('overlay-active')
  assert(await js(`(() => {
    const button = document.querySelector('.overlay-capture-button')
    const {left, top, width, height} = button.getBoundingClientRect()
    return left >= 0 && left + width <= innerWidth && button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  })()`), 'capture control accessible in narrow overlay')
  await click('F4 退出悬浮')
  await assertHome()
  const backgroundSpeech = '首页不应出现这句发言'
  const backgroundSize = size()
  result(requests[6], backgroundSpeech)
  await waitFor(() => readSession().turns.length === 3 && size() > backgroundSize, 'background recording and transcription continue')
  assert(!await js("document.body.innerText.includes('首页不应出现这句发言')"))
  assert.equal(answers.length, 1, 'no automatic replies on home')
  await click('返回悬浮窗')
  await waitCapture('F2 暂停')
  assert.deepEqual(window.getContentSize(), [550, 350], 'reuse resized overlay')
  assert.equal(requests.length, 8, 'returning does not restart ASR')
  assert(await js("document.querySelector('.overlay-speech-status').textContent.includes('首页不应出现这句发言')"))
  await click('F2 暂停')
  await waitCapture('F2 继续')
  await click('F4 退出悬浮')
  await waitFor(() => !globalShortcut.isRegistered('F2'), 'F2 released on overlay exit')
  window.setContentSize(1200, 800)
  assert(await js("document.querySelector('.workbench-primary-actions').textContent.includes('继续助手')"))
  await click('结束会议')
  await waitFor(() => readSession().notesStatus === 'ready', 'one final summary after stopping while paused')
  assert.equal(newMeetings().length, 1)
  assert.equal(summaries.length, 3)
  const finished = readSession()
  assert.equal(finished.state, 'ended')
  assert.deepEqual(finished.turns.map(t => t.text), ['暂停前的尾句', resumedText, backgroundSpeech])
  const [before, after] = finished.turns.map(t => t.audioOffsetSeconds)
  assert.equal(before, (pausedSize - 44) / 32000)
  assert(after > before && after <= finished.audio.seconds)
  assert((Date.parse(finished.turns[1].at) - Date.parse(finished.startedAt)) / 1000 > after + 1, 'seek omits pause')
  await waitFor(() => js(`${player}?.src.endsWith('${finished.id}') && ${player}.duration > 0`), 'same audio in history')
  await click('会议助手')
  console.log('PASS: F2 and button, pause releases both inputs, no WAV growth, retry resume, same meeting and audio clock, stop while paused')

  await click('仅打开悬浮窗')
  holdAnswers = true
  const submit = text => js(`(() => {
    const input = document.querySelector('input[name="overlayManualText"]')
    input.value = ${JSON.stringify(text)}
    input.form.requestSubmit()
  })()`)
  const send = (index, type, chunk) => window.webContents.send('proxy-llm-stream-event', { requestId: answers[index].requestId, type, chunk })
  const delta = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n'
  const displayed = () => js("Array.from(document.querySelectorAll('.overlay-suggestion-entry'), x => x.textContent)")
  await submit('并发问题甲')
  await submit('并发问题乙')
  await waitFor(() => answers.length === 3, 'overlapping requests')
  const split = delta('哈') + delta('哈')
  send(2, 'chunk', split.slice(0, 12))
  send(2, 'chunk', split.slice(12))
  send(2, 'done')
  await waitFor(async () => (await displayed())[1]?.includes('哈哈'), 'repeated deltas')
  assert(await js("!!document.querySelector('.overlay-danger-button')"))
  send(1, 'chunk', delta('第一条回复\n' + '长内容滚动测试。'.repeat(150) + '\n\n| 标题 | 示例 |\n| --- | --- |\n| 值 | 数据 |'))
  send(1, 'done')
  await waitFor(async () => (await displayed())[0]?.includes('第一条回复'), 'out-of-order response')
  assert((await displayed())[1].includes('哈哈'))
  assert(await js(`(() => {
    const output = document.querySelector('.overlay-result')
    return !!output.querySelector('table') && output.scrollHeight > output.clientHeight &&
      output.closest('.overlay-container').scrollHeight <= innerHeight + 1
  })()`), 'long replies and tables scroll inside the overlay')
  await submit('中断测试')
  await waitFor(() => answers.length === 4, 'cancel request')
  send(3, 'chunk', delta('部分回答'))
  await waitFor(async () => (await displayed())[2]?.includes('部分回答'), 'partial answer')
  await click('停止生成')
  send(3, 'chunk', delta('迟到内容'))
  send(3, 'done')
  await waitFor(async () => (await displayed())[2]?.includes('已停止生成'), 'cancelled reply')
  assert(!(await displayed())[2].includes('迟到内容'))
  await submit('空响应')
  await waitFor(() => answers.length === 5, 'empty request')
  send(4, 'done')
  await waitFor(async () => (await displayed())[3]?.includes('模型未返回正文'), 'empty response error')
  await click('F4 退出悬浮')
  console.log('PASS: overlay draft survival, shortcut release, simultaneous requests, fragmented SSE, repeated text, cancellation, empty responses')

  holdAnswers = false
  const enterWithMode = async mode => {
    await click('设置')
    if (!await visible('.overlay-settings')) await click('悬浮模式')
    await choose('[aria-label=网页识别策略]', mode)
    await choose('[aria-label=截图分析快捷键]', 'F8')
    await click('会议助手')
    await click('仅打开悬浮窗')
    await waitFor(() => visible('.overlay-container'), 'enter overlay with ' + mode)
  }
  const runTool = async trigger => {
    const before = answers.length
    await trigger()
    await waitFor(() => answers.length === before + 1, 'overlay tool model request')
    await waitFor(() => js("!!document.querySelector('.overlay-actions button:not(:disabled)[aria-label=截图分析]')"), 'ready for next question')
    return JSON.stringify(answers[before].body.messages.at(-1))
  }
  const useWeb = () => runTool(() => click('F3 网页分析'))
  let customKey
  globalShortcut.register = (key, handler) => {
    if (key === 'F8') { customKey = handler; return true }
    if (key === 'F2') return false
    return register.call(globalShortcut, key, handler)
  }
  await enterWithMode('visible')
  await waitFor(() => visible('.shortcut-warning'), 'occupied key warning')
  globalShortcut.register = register
  assert.equal(typeof customKey, 'function')
  assert.match(await useWeb(), /image_url/)
  assert.equal(clipboardReads, 0, 'visible mode must not touch clipboard')
  assert.equal(await js("localStorage.getItem('selectedVisualSourceId')"), 'screen:second')
  assert.match(await runTool(customKey), /image_url/)
  assert(await js("document.querySelector('.overlay-speech-status').textContent.includes('已截取 模拟扩展屏幕')"))
  await click('F4 退出悬浮')
  const imageCount = captures
  await enterWithMode('clipboard')
  await click('F3 网页分析')
  await waitFor(() => js("document.querySelector('.overlay-result')?.textContent.includes('请先复制网页文字')"), 'no screenshot on empty clipboard')
  copied = '剪贴板上的短问题'
  assert.match(await useWeb(), /剪贴板上的短问题/)
  await click('F4 退出悬浮')
  await enterWithMode('preferClipboard')
  assert.match(await useWeb(), /剪贴板上的短问题/)
  await click('F4 退出悬浮')
  await enterWithMode('auto')
  copied = '长网页问题'.repeat(70)
  assert.match(await useWeb(), /长网页问题/)
  assert.equal(captures, imageCount, 'text inputs must not trigger screenshots')
  copied = '短文本'
  assert.match(await useWeb(), /image_url/)
  await click('F4 退出悬浮')
  await waitFor(() => !globalShortcut.isRegistered('F8'), 'custom shortcut released')
  console.log('PASS: three destinations, local preview, custom key binding, conflict warning, four overlay-only webpage strategies, independent screenshot target')

  ipcMain.removeAllListeners('proxy-llm-stream')
  for (const listener of realProxy) ipcMain.on('proxy-llm-stream', listener)
  let attempts = 0
  session.defaultSession.fetch = async () => {
    attempts++
    return new Response('busy', { status: 503 })
  }
  await click('仅打开悬浮窗')
  await submit('重试等待中取消')
  await waitFor(() => attempts === 1, 'proxy retry backoff')
  await click('停止生成')
  await delay(750)
  assert.equal(attempts, 1, 'no retry after cancellation')
  await click('F4 退出悬浮')
  session.defaultSession.fetch = async () => new Response('<html><title>模拟题目</title><body><script>noise()</script><p>题目正文测试</p></body></html>', { headers: { 'Content-Type': 'text/html' } })
  const page = await js("window.electron.fetchWebpageContent({url:'https://example.com/'})")
  assert.equal(page.title, '模拟题目')
  assert.match(page.content, /题目正文测试/)
  assert.doesNotMatch(page.content, /noise/)
  desktopCapturer.getSources = async () => [{ id: 'screen:fixture', name: 'Fixture', thumbnail: nativeImage.createFromBitmap(Buffer.alloc(64, 255), {width:4, height:4}) }]
  const missing = await js("window.electron.captureVisualSource({sourceId:'window:gone'})")
  assert.equal(missing.ok, false)
  assert.match(missing.error, /重新选择/)
  const captured = await js("window.electron.captureVisualSource({sourceId:'screen:fixture'})")
  assert.equal(captured.sourceId, 'screen:fixture')
  assert(fs.existsSync(captured.imagePath))
  assert(fs.existsSync(captured.captureMetadataPath))
  console.log('PASS: proxy cancel during backoff, webpage parsing, missing capture source, synthetic JPEG and metadata')

  const configPath = path.join(profile, 'config.json')
  dialog.showSaveDialog = async (_window, options) => {
    assert.match(options.defaultPath, /^hearcue-config-.*\.json$/)
    return { canceled: false, filePath: configPath }
  }
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [configPath] })
  await click('设置')
  await waitFor(() => visible('.overlay-settings'), 'remember overlay settings tab')
  await choose('[aria-label=网页识别策略]', 'clipboard')
  await click('配置')
  await click('导出配置')
  await waitFor(() => js("document.querySelector('.local-config').textContent.includes('配置已导出')"), 'UI export')
  const { app: exportApp, config: savedConfig } = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  assert.equal(exportApp, 'hearcue')
  assert.equal(savedConfig.jobDescription, '产品上线评审')
  assert.equal(savedConfig.personalResume, '我负责验收')
  assert.match(savedConfig.systemPromptTemplate, /会议 AI 助手/)
  assert.equal(savedConfig.selectedVisualSourceId, 'screen:second')
  assert.equal(savedConfig.overlayShortcuts['screen-answer'], 'F8')
  assert.equal(savedConfig.webpageMode, 'clipboard')
  assert(!Object.hasOwn(savedConfig, 'webpageUrl'))
  await click('悬浮模式')
  await waitFor(() => js("!!document.querySelector('[aria-label=截屏来源]:not(:disabled)')"), 'refresh before config import')
  await choose('[aria-label=截屏来源]', '')
  await choose('[aria-label=网页识别策略]', 'auto')
  await click('恢复默认快捷键')
  await click('配置')
  await click('导入配置')
  await waitFor(() => js("document.querySelector('.local-config').textContent.includes('配置已导入')"), 'UI import')
  await click('悬浮模式')
  assert.equal(await js("document.querySelector('[aria-label=截屏来源]').value"), 'screen:second')
  assert.equal(await js("document.querySelector('[aria-label=网页识别策略]').value"), 'clipboard')
  assert.equal(await js("document.querySelector('[aria-label=截图分析快捷键]').value"), 'F8')
  assert.equal(await js("JSON.parse(localStorage.getItem('overlayShortcuts'))['screen-answer']"), 'F8')
  await fits('preferences-restored')
  console.log('PASS: UI exports, restores and persists custom screenshot source, webpage policy and shortcut bindings')
  assert((await js("window.electron.exportLocalConfig({config:{llmProvider:'openai'}})")).ok)
  assert.equal((await js("window.electron.importLocalConfig()")).config.llmProvider, 'openai')
  fs.writeFileSync(configPath, JSON.stringify({ app: 'network-meeting-assistant', version: 1, config: { llmProvider: 'minimax' } }))
  assert.equal((await js("window.electron.importLocalConfig()")).config.llmProvider, 'minimax')
  fs.writeFileSync(configPath, '[]')
  assert.equal((await js("window.electron.importLocalConfig()")).ok, false)
  const matches = await js("window.electron.listAiInteractions({query:'并发问题甲'})")
  assert(matches.records.some(item => item.status === 'success'))
  assert.equal((await js("window.electron.listAiInteractions({dateTo:'2000-01-01'})")).records.length, 0)
  assert.equal(path.resolve(await js("window.electron.getAiDebugLogRoot()")), path.join(profile, 'ai-debug-logs'))
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [profile] })
  const exported = await js("window.electron.exportAiDebugLogs()")
  assert.match(path.basename(exported.exportPath), /^hearcue-ai-debug-logs-/)
  assert(fs.existsSync(path.join(exported.exportPath, 'meetings', meetingFiles[0])))
  assert(fs.existsSync(path.join(exported.exportPath, 'meetings', firstId + '.wav')))
  assert((await js("window.electron.clearAiDebugLogs({scope:'all'})")).ok)
  assert(!fs.existsSync(path.join(recordings, firstId + '.wav')))
  assert.equal((await js("window.electron.listAiInteractions()")).records.length, 0)
  assert(fs.existsSync(path.join(exported.exportPath, 'meetings', meetingFiles[0])))
  console.log('PASS: config round-trip and validation, text/date filter, export and isolated log cleanup')
  console.log('PASS: dual speech, auto-summary, tail included, editable persistent notes, full-transcript tab, error/retry retention, empty-session skip, independent sessions, mic fallback; history QA streaming, source navigation, no-evidence skip, error/retry, audit logging, live-answer isolation')
  clearTimeout(timeout)
  app.exit(0)
}

await import(new URL('../dist-electron/main.js', import.meta.url).href)
