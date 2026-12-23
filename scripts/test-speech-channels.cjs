const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { webcrypto } = require('node:crypto')

const source = fs.readFileSync(path.join(__dirname, '../src/lib/speech-channel.ts'), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
} }).outputText

function setup() {
  const listeners = { local: new Set(), bailian: new Set() }
  const requests = []
  const sent = []
  const sockets = []
  const timers = new Map()
  let nextTimer = 0
  const emit = (kind, event) => [...listeners[kind]].forEach(callback => callback(event))
  const bridge = {}
  for (const [kind, name] of [['local', 'Local'], ['bailian', 'Bailian']]) {
    bridge[`on${name}AsrEvent`] = callback => { listeners[kind].add(callback); return () => listeners[kind].delete(callback) }
    bridge[`start${name}Asr`] = payload => { requests.push({ kind, ...payload }); return Promise.resolve({ ok: true }) }
    bridge[`send${name}AsrAudio`] = payload => sent.push({ kind, ...payload })
    bridge[`stop${name}Asr`] = () => Promise.resolve({ ok: true })
  }
  class Socket {
    static OPEN = 1
    constructor() { this.readyState = 0; this.sent = []; sockets.push(this) }
    send(data) { this.sent.push(data) }
    close() { this.readyState = 3 }
    open() { this.readyState = 1; this.onopen?.() }
    event(name, payload = {}) { this.onmessage?.({ data: JSON.stringify({ header: { name }, payload }) }) }
  }
  const exports = {}
  vm.runInNewContext(code, {
    exports, window: { electron: bridge }, crypto: webcrypto, WebSocket: Socket,
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer },
    clearTimeout: id => timers.delete(id), console,
  })
  return { ...exports, requests, sent, sockets, emit, listeners, timers, bridge }
}

async function testDeepseek() {
  const env = setup()
  const received = []
  const statuses = []
  const requests = []
  let rejectNext = false
  env.bridge.deepseekAsr = async payload => {
    requests.push(payload)
    if (rejectNext) { rejectNext = false; return { ok: false, error: 'HTTP 401' } }
    return { ok: true, text: `识别结果${requests.length}` }
  }
  const channel = env.createSpeechChannel({ provider: 'deepseek-asr', deepseekApiKey: 'fake-test-key', endpointSilenceMs: 600,
    onResult: text => received.push(text), onStatus: text => statuses.push(text) })
  await channel.started
  const silence = new Int16Array(16000).buffer
  const voice = new Int16Array(8000).fill(1000).buffer
  channel.send(silence)
  assert.equal(requests.length, 0, 'idle silence must not be uploaded')
  channel.send(voice)
  channel.send(silence)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 1)
  const view = new DataView(requests[0].wav)
  assert.equal(String.fromCharCode(...new Uint8Array(requests[0].wav, 0, 4)), 'RIFF')
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(40, true), requests[0].wav.byteLength - 44)
  rejectNext = true
  channel.send(voice); channel.send(silence)
  await new Promise(resolve => setImmediate(resolve))
  assert(statuses.some(text => text.includes('HTTP 401')))
  channel.send(voice)
  await channel.stop()
  assert.equal(received.at(-1), '识别结果3', 'stop must await the remaining voice segment')
  assert.equal(env.timers.size, 0)
  const second = env.createSpeechChannel({ provider: 'deepseek-asr', deepseekApiKey: 'fake-test-key', endpointSilenceMs: 600,
    onResult: () => assert.fail('disposed result must not be delivered'), onStatus: () => {} })
  await second.started
  second.send(voice); second.send(silence); second.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 3, 'dispose must skip queued uploads')
  console.log('PASS DeepSeek: silence gating, PCM WAV, ordered segments, visible errors, recovery, stop tail, disposed queue suppression')
}

async function testProvider(provider) {
  const env = setup()
  const received = { self: [], other: [] }
  const options = speaker => ({
    provider, token: 'test-token', appKey: 'test-app', endpointSilenceMs: 500,
    bailian: { apiKey: 'test-key', workspaceId: 'test-workspace' },
    onResult: (text, final) => { if (final) received[speaker].push(text) }, onStatus: () => {},
  })
  const other = env.createSpeechChannel(options('other'))
  const self = env.createSpeechChannel(options('self'))
  let result, finish
  if (provider === 'aliyun-nls') {
    env.sockets.forEach(socket => { socket.open(); socket.event('TranscriptionStarted') })
    result = (index, text, final, id = 1) => env.sockets[index].event(final ? 'SentenceEnd' : 'TranscriptionResultChanged', { result: text, index: id })
    finish = index => env.sockets[index].event('TranscriptionCompleted')
  } else {
    const kind = provider === 'local-paraformer' ? 'local' : 'bailian'
    assert.notEqual(env.requests[0].requestId, env.requests[1].requestId)
    env.requests.forEach(request => env.emit(kind, { requestId: request.requestId, type: 'ready' }))
    result = (index, text, final, id = 1) => env.emit(kind, {
      requestId: env.requests[index].requestId, type: 'result', text, isFinal: final,
      ...(kind === 'bailian' ? { sentenceId: id } : {}),
    })
    finish = index => env.emit(kind, { requestId: env.requests[index].requestId, type: 'finished' })
    env.emit(kind, { requestId: 'unrelated', type: 'result', text: 'wrong stream', isFinal: true })
  }
  await Promise.all([self.started, other.started])
  other.send(new Int16Array([100]).buffer)
  self.send(new Int16Array([200]).buffer)
  if (provider !== 'aliyun-nls') {
    assert.equal(env.sent[0].requestId, env.requests[0].requestId)
    assert.equal(env.sent[1].requestId, env.requests[1].requestId)
    assert.equal(new Int16Array(env.sent[1].audio)[0], 200)
  }
  result(0, 'Please describe your project', true)
  result(1, 'I managed the transaction', true)
  assert.deepEqual(received.other, ['Please describe your project'])
  assert.deepEqual(received.self, ['I managed the transaction'])
  if (provider !== 'local-paraformer') {
    result(0, 'Please describe your project', true)
    assert.equal(received.other.length, 1, 'duplicate sentence IDs must not trigger another answer')
  }
  result(1, 'Final partial', false)
  const pending = self.stop()
  result(1, 'Final completed sentence', true, 2)
  finish(1)
  await pending
  result(0, 'Follow-up question', true, 2)
  assert.equal(received.other.at(-1), 'Follow-up question', 'stopping self must not unsubscribe other')
  assert.deepEqual(received.self, ['I managed the transaction', 'Final completed sentence'])
  const stopOther = other.stop()
  finish(0)
  await stopOther
  assert.equal(env.listeners.local.size + env.listeners.bailian.size, 0)
  assert.equal(env.timers.size, 0)
  console.log(`PASS ${provider}: separate audio/results, tail sentence, independent stop, no listener/timer leaks`)
}

async function main() {
  await testDeepseek()
  for (const provider of ['local-paraformer', 'bailian-funasr', 'aliyun-nls']) await testProvider(provider)
  const env = setup()
  assert.equal(env.shouldAnswerSpeech('self'), false)
  assert.equal(env.shouldAnswerSpeech('other'), true)
  const context = env.speechContext([{ speaker: 'self', text: 'My actual reply' }, { speaker: 'other', text: 'A follow-up' }])
  assert.match(context, /我（实际发言）：My actual reply/)
  assert.match(context, /对方（实际发言）：A follow-up/)
  const channel = env.createSpeechChannel({ provider: 'local-paraformer', onStatus: () => {}, onResult: () => {} })
  channel.dispose()
  await assert.rejects(channel.started)
  assert.equal(env.listeners.local.size, 0)
  assert.equal(env.timers.size, 0)
  console.log('PASS role routing, actual-speech context, cancellation during startup')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
