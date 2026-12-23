const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const ts = require('typescript')
const Module = require('node:module')

const cache = new Map()
function load(file) {
  file = path.resolve(__dirname, '..', file)
  if (cache.has(file)) return cache.get(file)
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText
  const mod = new Module(file)
  const baseRequire = Module.createRequire(file)
  mod.require = name => name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : baseRequire(name)
  mod._compile(compiled, file)
  cache.set(file, mod.exports)
  return mod.exports
}

async function main() {
  const { createMeetingStore } = load('electron/meeting-store.ts')
  const { playAudio } = load('electron/meeting-audio.ts')
  const { fullTranscript, transcriptChunks, generateMeetingNotes } = load('src/lib/meeting-notes.ts')
  const { searchMeetings, evidencePrompt } = load('src/lib/meeting-search.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hearcue-meeting-store-test-'))
  const store = createMeetingStore(root, 'launch-one')
  const first = (await store.request({ operation: 'begin' })).record
  const second = (await store.request({ operation: 'begin' })).record
  const audio = { operation: 'audio', id: second.id, pcm: new Int16Array(16000).fill(12).buffer, microphone: true }
  assert.equal((await store.request({ ...audio, id: '../../invalid' })).ok, false)
  assert.equal((await store.request({ ...audio, pcm: new ArrayBuffer(3) })).ok, false)
  assert((await store.request(audio)).ok)
  assert((await store.request(audio)).ok)
  assert.notEqual(first.id, second.id)
  const turns = Array.from({ length: 240 }, (_, index) => ({
    id: `turn-${index}`, speaker: index % 2 ? 'self' : 'other',
    text: `发言${index}：双方讨论需求事项。`, at: new Date(1700000000000 + index * 1000).toISOString(),
  }))
  const writes = await Promise.all(turns.map(turn => store.request({ operation: 'append', id: first.id, turn })))
  assert(writes.every(result => result.ok))
  const ended = await store.request({ operation: 'end', id: first.id, turns })
  assert.equal((await store.request({ ...audio, id: first.id })).ok, false)
  assert.equal(ended.record.audio, undefined)
  assert.equal(ended.record.turns.length, 240)
  assert.equal(ended.record.turns.at(-1).id, 'turn-239')
  assert.equal((await store.request({ operation: 'read', id: second.id })).record.turns.length, 0)
  assert.equal((await store.request({ operation: 'read', id: '../../outside' })).ok, false)
  const generation = await store.request({ operation: 'generate', id: first.id })
  const edit = await store.request({ operation: 'save', id: first.id, revision: 0, title: '命名会话', notes: '人工修改', actions: '核实信息' })
  assert.equal(edit.ok, true)
  const late = await store.request({ operation: 'generated', id: first.id, generationId: generation.record.generationId, notes: '旧AI内容', actions: '旧任务' })
  assert.equal(late.ok, false, 'AI must not overwrite user edits')
  const next = await store.request({ operation: 'generate', id: first.id })
  await store.request({ operation: 'failed', id: first.id, generationId: next.record.generationId, error: 'network unavailable' })
  const reopened = createMeetingStore(root, 'launch-two')
  const saved = (await reopened.request({ operation: 'read', id: first.id })).record
  assert.equal(saved.notes, '人工修改')
  assert.equal(saved.actions, '核实信息')
  assert.equal(saved.turns.length, 240)
  assert.equal(saved.notesStatus, 'error')
  const interrupted = (await reopened.request({ operation: 'read', id: second.id })).record
  assert.equal(interrupted.state, 'interrupted')
  assert.deepEqual(interrupted.audio, { microphone: true, seconds: 2 })
  assert.equal((await reopened.request(audio)).ok, false)
  const url = 'hearcue-audio://local/' + second.id
  const range = await playAudio(root, new Request(url, { headers: { Range: 'bytes=40-45' } }))
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 40-45/64044')
  const fragment = Buffer.from(await range.arrayBuffer())
  assert.equal(fragment.readUInt32LE(0), 64000)
  assert.equal(fragment.readInt16LE(4), 12)
  assert.equal((await playAudio(root, new Request(url, { headers: { Range: 'bytes=99999-' } }))).status, 416)
  assert.equal((await playAudio(root, new Request(url + '.json'))).status, 404)
  console.log('PASS: audio recovery after restart, WAV byte range, missing/invalid requests, closed meeting protection')

  const longTurns = turns.map(turn => ({ ...turn, text: turn.text.repeat(12) }))
  const transcript = fullTranscript(longTurns)
  assert.equal(transcriptChunks(transcript).join(''), transcript)
  const prompts = []
  const result = await generateMeetingNotes(longTurns, async (prompt, label) => {
    prompts.push({ prompt, label })
    return label === '生成纪要与后续事项' ? '## 纪要\n测试总结\n## 后续事项\n没有明确约定' : `整理结果${prompts.length}`
  })
  assert.equal(result.notes, '测试总结')
  assert.equal(result.actions, '没有明确约定')
  const chunkPrompts = prompts.filter(item => item.label.startsWith('整理转录'))
  assert.equal(chunkPrompts.length, transcriptChunks(transcript).length)
  assert(chunkPrompts[0].prompt.includes('发言0'))
  assert(chunkPrompts.at(-1).prompt.includes('发言239'))
  await assert.rejects(generateMeetingNotes(turns.slice(0, 1), async () => 'incomplete format'))
  await assert.rejects(generateMeetingNotes([], async () => 'should not be called'))
  const fixture = { ...saved, title: '上线评审会', notes: '已经编辑的纪要', actions: '周五确认验收进度', turns: [
    { ...turns[0], text: '上线验收需要哪些材料？' },
    { ...turns[1], text: '准备测试报告，下周由我发送。' },
    { ...turns[2], text: '普通发言。'.repeat(2000) + '罕见术语WebRTC的结论在长发言末尾。' },
  ] }
  const different = { ...fixture, id: second.id, title: '另一场会议', turns: [{ ...turns[0], text: '上线验收暂不启动。' }] }
  const found = searchMeetings([fixture, different], '上线验收')
  assert.equal(found.scannedMeetings, 2)
  assert(found.sources.some(source => source.meetingId === first.id && source.text.includes('测试报告')))
  assert(found.sources.some(source => source.meetingId === second.id))
  assert.equal(new Set(found.sources.map(source => source.citation)).size, found.sources.length)
  assert(found.sources.every(source => source.kind !== 'transcript' || source.at))
  assert(searchMeetings([fixture], 'WebRTC').sources.some(source => source.text.includes('长发言末尾')))
  assert.equal(searchMeetings([fixture], '量子计算').sources.length, 0)
  assert.equal(searchMeetings([{ ...fixture, state: 'recording' }], '上线验收').scannedMeetings, 0)
  assert(searchMeetings([fixture, different], '总结', first.id).sources.every(source => source.meetingId === first.id))
  const bounded = searchMeetings([{ ...fixture, turns }], '需求')
  assert.equal(bounded.limited, true)
  assert(bounded.sources.length <= 18)
  assert(bounded.sources.reduce((sum, source) => sum + source.text.length, 0) <= 22000)
  assert.equal(JSON.parse(evidencePrompt('我的问题', found)).question, '我的问题')
  const searched = await store.request({ operation: 'search', query: '人工修改' })
  assert.equal(searched.ok, true)
  assert(searched.search.sources.some(source => source.kind === 'notes' && source.text.includes('人工修改')))
  assert.equal((await store.request({ operation: 'search', query: '需求', meetingId: '../../oops' })).ok, false)
  assert.equal((await store.request({ operation: 'search', query: '' })).ok, false)
  const healthy = await store.request({ operation: 'list' })
  assert(healthy.records.length > 0)
  fs.writeFileSync(path.join(root, 'meeting_00000000-0000-0000-0000-000000000000.json'), 'broken')
  assert.equal((await store.request({ operation: 'search', query: '需求' })).search.unreadableMeetings, 1)
  const invalidId = 'meeting_00000000-0000-0000-0000-000000000001'
  fs.writeFileSync(path.join(root, invalidId + '.json'), JSON.stringify({ ...fixture, id: invalidId, turns: [null] }))
  const mixed = await store.request({ operation: 'list' })
  assert.equal(mixed.unreadableMeetings, 2)
  assert.deepEqual(mixed.records, healthy.records)
  assert.equal((await store.request({ operation: 'search', query: '需求' })).search.unreadableMeetings, 2)
  const targeted = searchMeetings([{ ...fixture, turns: [
    { ...turns[0], text: '你好', at: '2026-01-01T00:00:00Z' },
    { ...turns[1], text: '上线验收', at: '2026-01-01T00:00:02Z' },
  ] }], '上线验收')
  assert.equal(targeted.sources.find(source => source.kind === 'transcript').at, '2026-01-01T00:00:02Z')
  console.log('PASS: history retrieval, cross-meeting scope, edited notes, Chinese keywords, long-turn tail, evidence IDs, context bound, missing evidence, invalid IDs, unreadable file warning')
  console.log('PASS: 240-turn persistence, separate recordings, concurrent writes, restart recovery, manual-edit protection, failure retention, complete long-transcript chunking, malformed output')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
