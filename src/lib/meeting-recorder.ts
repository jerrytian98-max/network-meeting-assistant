export type MeetingRecorder = {
  readonly seconds: number
  addMicrophone: (stream: MediaStream) => void
  stop: () => Promise<void>
}

// A single audio clock keeps both inputs aligned, independently of ASR latency or silence gating.
export async function startMeetingRecorder(id: string, system: MediaStream, onError: (message: string) => void): Promise<MeetingRecorder> {
  const context = new AudioContext({ sampleRate: 16000 })
  const processor = context.createScriptProcessor(1024, 1, 1)
  const mix = context.createGain()
  mix.channelCount = 1
  mix.channelCountMode = 'explicit'
  const sources: MediaStreamAudioSourceNode[] = []
  let microphone = false
  let stopped = false
  let failed = false
  let pending = Promise.resolve()
  let queued = 0
  let samples = new Int16Array(16000)
  let length = 0
  let frames = 0

  function disconnect() {
    processor.onaudioprocess = null
    for (const source of sources) source.disconnect()
    mix.disconnect()
    processor.disconnect()
    void context.close().catch(() => {})
  }

  function fail(error: unknown) {
    if (failed) return
    failed = true
    if (!stopped) disconnect()
    onError(error instanceof Error ? error.message : String(error))
  }

  function flush() {
    if (!length || failed) return
    if (queued >= 12) {
      fail('磁盘写入过慢，请检查剩余空间')
      return
    }
    const pcm = length === samples.length ? samples.buffer : samples.buffer.slice(0, length * 2)
    const hasMic = microphone
    samples = new Int16Array(16000)
    length = 0
    queued++
    pending = pending.then(async () => {
      queued--
      if (failed) return
      const result = await window.electron.meetingRequest({ operation: 'audio', id, pcm, microphone: hasMic })
      if (!result.ok) throw new Error(result.error || '无法写入录音')
    }).catch(fail)
  }

  function connect(stream: MediaStream) {
    const source = context.createMediaStreamSource(stream)
    source.connect(mix)
    sources.push(source)
  }

  try {
    connect(system)
    mix.connect(processor)
    // Only the unmodified (silent) output buffer reaches the speakers.
    processor.connect(context.destination)
    processor.onaudioprocess = event => {
      const input = event.inputBuffer.getChannelData(0)
      frames += input.length
      for (const sample of input) {
        samples[length++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767)
        if (length === samples.length) {
          flush()
          if (failed) break
        }
      }
    }
    await context.resume()
  } catch (error) {
    disconnect()
    throw error
  }
  return {
    get seconds() { return frames / context.sampleRate },
    addMicrophone(stream) {
      if (failed || stopped || microphone) return
      connect(stream)
      microphone = true
      mix.gain.value = 0.5
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { mix.gain.value = 1 }, { once: true })
    },
    stop() {
      if (!stopped) {
        stopped = true
        if (!failed) {
          disconnect()
          flush()
        }
      }
      return pending
    },
  }
}
