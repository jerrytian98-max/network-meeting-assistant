export type SpeechProvider = 'local-paraformer' | 'aliyun-nls' | 'bailian-funasr' | 'deepseek-asr'
export type SpeechSpeaker = 'self' | 'other'
export type SpeechTurn = { id: string; speaker: SpeechSpeaker; text: string; at: string; audioOffsetSeconds?: number }

export const speakerLabel = (speaker: SpeechSpeaker) => speaker === 'self' ? '我' : '对方'
export const shouldAnswerSpeech = (speaker: SpeechSpeaker) => speaker === 'other'
export const speechContext = (turns: SpeechTurn[]) => turns.slice(-30).map(turn =>
  `${speakerLabel(turn.speaker)}（实际发言）：${turn.text.slice(0, 2000)}`,
).join('\n')

type Options = {
  provider: SpeechProvider
  token: string
  deepseekApiKey?: string
  appKey: string
  endpointSilenceMs: number
  bailian: Omit<BailianAsrConnectionPayload, 'requestId'>
  onResult: (text: string, final: boolean) => void
  onStatus: (message: string) => void
}

// Each audio source owns its socket/request ID, callbacks and shutdown timer.
export function createSpeechChannel(options: Options) {
  const bridge = window.electron
  const requestId = crypto.randomUUID()
  let audioParts: Int16Array[] = []
  let audioSamples = 0
  let silentSamples = 0
  let hasVoice = false
  let pending = Promise.resolve()
  let queuedSegments = 0
  let preRoll = new Int16Array(0)
  let socket: WebSocket | null = null
  let unsubscribe: (() => void) | undefined
  let disposed = false
  let stopping = false
  let ready = false
  let readySettled = false
  let partial = ''
  let finishStop: (() => void) | undefined
  let stopPromise: Promise<void> | undefined
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  const finalIds = new Set<string>()
  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  const started = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  // Callers may acquire a second stream before awaiting readiness.
  void started.catch(() => {})
  const readyTimer = setTimeout(() => fail('语音服务启动超时'), 20000)

  function markReady() {
    ready = true
    readySettled = true
    clearTimeout(readyTimer)
    resolveReady()
    options.onStatus('已连接')
  }

  function result(text: string, final: boolean, id?: string) {
    if (disposed || !text.trim()) return
    if (final && id) {
      if (finalIds.has(id)) return
      finalIds.add(id)
    }
    partial = final ? '' : text
    options.onResult(text, final)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    audioParts = []; preRoll = new Int16Array(0)
    clearTimeout(readyTimer)
    clearTimeout(stopTimer)
    unsubscribe?.()
    if (options.provider === 'local-paraformer') void bridge.stopLocalAsr({ requestId }).catch(() => {})
    if (options.provider === 'bailian-funasr') bridge.stopBailianAsr({ requestId })
    if (socket) {
      socket.onclose = null
      socket.onerror = null
      socket.onmessage = null
      socket.onopen = null
      socket.close()
    }
    if (!readySettled) { readySettled = true; rejectReady(new Error('语音通道已关闭')) }
    finishStop?.()
  }

  function finish() {
    if (partial) result(partial, true)
    if (!stopping) options.onStatus('语音连接已结束，请停止后重新启动')
    dispose()
  }

  function fail(message: string) {
    if (disposed) return
    options.onStatus(message)
    if (!readySettled) { readySettled = true; rejectReady(new Error(message)) }
    dispose()
  }

  const onEvent = (event: LocalAsrEvent | BailianAsrEvent) => {
    if (disposed || event.requestId !== requestId) return
    if (event.type === 'ready') markReady()
    else if (event.type === 'result' && event.text) result(event.text, !!event.isFinal,
      'sentenceId' in event && event.sentenceId !== undefined ? String(event.sentenceId) : undefined)
    else if (event.type === 'error') fail(event.error || '语音识别失败')
    else if (event.type === 'finished') finish()
    else if (event.type === 'reconnecting') { finalIds.clear(); options.onStatus('连接中断，正在重连') }
  }

  function flushDeepseek() {
    if (!hasVoice || !audioSamples) { audioParts = []; audioSamples = 0; silentSamples = 0; hasVoice = false; return }
    if (queuedSegments >= 8) { fail('DeepSeek 转录失败：待处理音频过多，请停止后检查网络并重试'); return }
    const wav = new ArrayBuffer(44 + audioSamples * 2)
    const view = new DataView(wav)
    const write = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
    write(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true); write(8, 'WAVE'); write(12, 'fmt ')
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
    write(36, 'data'); view.setUint32(40, audioSamples * 2, true)
    let offset = 44
    for (const part of audioParts) for (const sample of part) { view.setInt16(offset, sample, true); offset += 2 }
    audioParts = []; audioSamples = 0; silentSamples = 0; hasVoice = false
    queuedSegments++
    pending = pending.then(async () => {
      if (disposed) return
      options.onStatus('正在识别已采集的语音...')
      const response = await bridge.deepseekAsr({ apiKey: options.deepseekApiKey || '', wav })
      if (disposed) return
      if (!response.ok) throw new Error(response.error || 'DeepSeek 语音识别失败')
      if (response.text) result(response.text, true)
      options.onStatus('等待下一段语音')
    }).catch(error => { if (!disposed) options.onStatus(`DeepSeek 转录失败：${error instanceof Error ? error.message : String(error)}`) })
      .finally(() => { queuedSegments-- })
  }

  try {
    if (options.provider === 'deepseek-asr') {
      if (!options.deepseekApiKey?.trim()) throw new Error('请先填写 DeepSeek API Key')
      markReady()
      options.onStatus('已就绪，停顿后提交语音识别')
    } else if (options.provider === 'local-paraformer') {
      unsubscribe = bridge.onLocalAsrEvent(onEvent)
      void bridge.startLocalAsr({ requestId, endpointSilenceMs: options.endpointSilenceMs })
        .then(value => {
          if (disposed) void bridge.stopLocalAsr({ requestId }).catch(() => {})
          else if (!value.ok) fail(value.error || '本地模型启动失败')
        })
        .catch(error => fail(String(error)))
    } else if (options.provider === 'bailian-funasr') {
      unsubscribe = bridge.onBailianAsrEvent(onEvent)
      bridge.startBailianAsr({ ...options.bailian, requestId })
    } else {
      socket = new WebSocket(`wss://nls-gateway.cn-shanghai.aliyuncs.com/ws/v1?token=${encodeURIComponent(options.token)}`)
      const header = (name: string) => ({
        appkey: options.appKey, message_id: crypto.randomUUID().replace(/-/g, ''),
        task_id: requestId.replace(/-/g, ''), namespace: 'SpeechTranscriber', name,
      })
      socket.onopen = () => socket?.send(JSON.stringify({
        header: header('StartTranscription'),
        payload: { format: 'pcm', sample_rate: 16000, enable_intermediate_result: true,
          enable_punctuation_prediction: true, enable_inverse_text_normalization: true },
      }))
      socket.onmessage = event => {
        try {
          const value = JSON.parse(event.data)
          const name = value.header?.name
          if (name === 'TranscriptionStarted') markReady()
          else if (name === 'TranscriptionResultChanged') result(value.payload?.result || '', false)
          else if (name === 'SentenceEnd') result(value.payload?.result || '', true,
            value.payload?.index === undefined ? undefined : String(value.payload.index))
          else if (name === 'TranscriptionCompleted') finish()
          else if (name === 'TaskFailed') fail(value.header?.status_text || '阿里云转录失败')
        } catch { fail('无法解析语音服务返回内容') }
      }
      socket.onerror = () => fail('语音服务连接错误')
      socket.onclose = () => { if (!disposed) finish() }
    }
  } catch (error) { fail(error instanceof Error ? error.message : String(error)) }

  return {
    started,
    send(audio: ArrayBuffer) {
      if (disposed || stopping || !ready) return
      if (options.provider === 'deepseek-asr') {
        const samples = new Int16Array(audio)
        if (!samples.length) return
        let sum = 0
        for (const sample of samples) sum += sample * sample
        const voice = Math.sqrt(sum / samples.length) > 200
        if (!hasVoice && !voice) { preRoll = samples.slice(-4000); return }
        if (!hasVoice && preRoll.length) {
          audioParts.push(preRoll); audioSamples += preRoll.length; preRoll = new Int16Array(0)
        }
        hasVoice ||= voice
        silentSamples = voice ? 0 : silentSamples + samples.length
        audioParts.push(samples.slice()); audioSamples += samples.length
        if (silentSamples >= 16000 * Math.max(0.6, options.endpointSilenceMs / 1000) || audioSamples >= 16000 * 15) flushDeepseek()
      } else if (options.provider === 'local-paraformer') bridge.sendLocalAsrAudio({ requestId, audio })
      else if (options.provider === 'bailian-funasr') bridge.sendBailianAsrAudio({ requestId, audio })
      else if (socket?.readyState === WebSocket.OPEN) socket.send(audio)
    },
    stop() {
      if (disposed) return Promise.resolve()
      if (stopPromise) return stopPromise
      stopping = true
      if (options.provider === 'deepseek-asr') {
        flushDeepseek()
        stopPromise = pending.then(() => { dispose() })
        return stopPromise
      }
      stopPromise = new Promise<void>(resolve => { finishStop = resolve })
      stopTimer = setTimeout(finish, 4000)
      if (options.provider === 'local-paraformer') {
        void bridge.stopLocalAsr({ requestId }).catch(error => fail(String(error)))
      } else if (options.provider === 'bailian-funasr') bridge.stopBailianAsr({ requestId })
      else if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ header: {
        appkey: options.appKey, message_id: crypto.randomUUID().replace(/-/g, ''),
        task_id: requestId.replace(/-/g, ''), namespace: 'SpeechTranscriber', name: 'StopTranscription',
      } }))
      else finish()
      return stopPromise
    },
    dispose,
  }
}

export type SpeechChannel = ReturnType<typeof createSpeechChannel>

export async function pipeSpeechAudio(stream: MediaStream, channel: SpeechChannel) {
  const context = new AudioContext({ sampleRate: 16000 })
  const source = context.createMediaStreamSource(stream)
  const processor = context.createScriptProcessor(4096, 1, 1)
  const silence = context.createGain()
  silence.gain.value = 0 // Never play microphone audio back into the speakers.
  const close = () => {
    processor.onaudioprocess = null
    source.disconnect()
    processor.disconnect()
    silence.disconnect()
    void context.close().catch(() => {})
  }
  try {
    processor.onaudioprocess = event => {
      const samples = event.inputBuffer.getChannelData(0)
      const pcm = new Int16Array(samples.length)
      for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, samples[i]))
        pcm[i] = value < 0 ? value * 0x8000 : value * 0x7fff
      }
      channel.send(pcm.buffer)
    }
    source.connect(processor)
    processor.connect(silence)
    silence.connect(context.destination)
    await context.resume()
    return close
  } catch (error) { close(); throw error }
}
