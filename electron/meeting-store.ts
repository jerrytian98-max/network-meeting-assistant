import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { MeetingRecord, MeetingRequest, MeetingResult } from '../src/lib/meeting-types'
import type { SpeechTurn } from '../src/lib/speech-channel'
import { searchMeetings } from '../src/lib/meeting-search'
import { appendAudio, recordedSeconds } from './meeting-audio'

export function createMeetingStore(root: string, appSessionId: string) {
  let queue: Promise<unknown> = Promise.resolve()
  const activeAudio = new Map<string, { bytes: number; seconds: number; microphone: boolean }>()
  const fileFor = (id: string) => {
    if (!/^meeting_[a-f0-9-]{36}$/.test(id)) throw new Error('无效会议 ID')
    return path.join(root, `${id}.json`)
  }
  const persist = async (record: MeetingRecord) => {
    await mkdir(root, { recursive: true })
    record.updatedAt = new Date().toISOString()
    const file = fileFor(record.id)
    const temp = `${file}.${randomUUID()}.tmp`
    await writeFile(temp, JSON.stringify(record, null, 2), 'utf8')
    await rename(temp, file)
  }
  const read = async (id: string): Promise<MeetingRecord> => {
    const record = JSON.parse(await readFile(fileFor(id), 'utf8')) as MeetingRecord
    if (!record || record.id !== id || !Array.isArray(record.turns) ||
        !['recording', 'ended', 'interrupted'].includes(record.state) ||
        !['idle', 'generating', 'ready', 'error'].includes(record.notesStatus) ||
        !Number.isInteger(record.revision) || !Number.isFinite(Date.parse(record.startedAt)) ||
        ![record.appSessionId, record.title, record.startedAt, record.endedAt, record.updatedAt,
          record.notes, record.actions, record.notesError, record.generationId].every(value => typeof value === 'string')) {
      throw new Error('会议文件格式无效')
    }
    record.turns.forEach(validateTurn)
    if (record.appSessionId !== appSessionId && (record.state === 'recording' || record.notesStatus === 'generating')) {
      if (record.state === 'recording') {
        record.state = 'interrupted'
        record.endedAt = record.updatedAt
        const seconds = await recordedSeconds(root, id)
        if (seconds) record.audio = { seconds, microphone: !!record.audio?.microphone }
      }
      record.notesStatus = 'error'
      record.notesError = '上次会议或纪要生成意外中断，已保存的转录仍可查看，可重新生成纪要。'
      record.generationId = ''
      await persist(record)
    }
    return record
  }
  const validateTurn = (turn: SpeechTurn) => {
    if (!turn || typeof turn.id !== 'string' || !['self', 'other'].includes(turn.speaker) ||
      typeof turn.text !== 'string' || !turn.text.trim() || typeof turn.at !== 'string' || !Number.isFinite(Date.parse(turn.at))) {
      throw new Error('转录格式无效')
    }
    const { id, speaker, text, at, audioOffsetSeconds } = turn
    if (audioOffsetSeconds !== undefined && (!Number.isFinite(audioOffsetSeconds) || audioOffsetSeconds < 0)) {
      throw new Error('录音时间无效')
    }
    return { id, speaker, text, at, audioOffsetSeconds }
  }
  async function execute(request: MeetingRequest): Promise<MeetingResult> {
    if (request.operation === 'begin') {
      const now = new Date().toISOString()
      const record: MeetingRecord = {
        id: `meeting_${randomUUID()}`, appSessionId, title: '', startedAt: now, endedAt: '', updatedAt: now,
        state: 'recording', turns: [], notes: '', actions: '', notesStatus: 'idle', notesError: '', revision: 0, generationId: '',
      }
      await persist(record)
      activeAudio.set(record.id, { bytes: 0, seconds: 0, microphone: false })
      return { ok: true, record }
    }
    if (request.operation === 'audio') {
      const current = activeAudio.get(request.id)
      if (!current) throw new Error('只能写入本次启动中尚未结束的会议')
      const size = await appendAudio(root, request.id, request.pcm, current.bytes)
      const microphone = current.microphone || request.microphone === true
      activeAudio.set(request.id, { ...size, microphone })
      if (!current.bytes || microphone !== current.microphone) {
        const record = await read(request.id)
        record.audio = { seconds: size.seconds, microphone }
        await persist(record)
      }
      return { ok: true }
    }
    if (request.operation === 'search') {
      if (typeof request.query !== 'string' || !request.query.trim() || request.query.length > 4000) throw new Error('问题不能为空且不能超过4000字')
      if (request.meetingId) fileFor(request.meetingId)
      await mkdir(root, { recursive: true })
      const records: MeetingRecord[] = []
      let unreadableMeetings = 0
      const entries = request.meetingId ? [`${request.meetingId}.json`] : await readdir(root)
      for (const entry of entries) {
        if (!/^meeting_[a-f0-9-]{36}\.json$/.test(entry)) continue
        try { records.push(await read(entry.slice(0, -5))) }
        catch { unreadableMeetings++ }
      }
      const search = searchMeetings(records, request.query, request.meetingId)
      return { ok: true, search: { ...search, unreadableMeetings } }
    }
    if (request.operation === 'list') {
      await mkdir(root, { recursive: true })
      const records = []
      let unreadableMeetings = 0
      for (const entry of await readdir(root)) {
        if (!/^meeting_[a-f0-9-]{36}\.json$/.test(entry)) continue
        try {
          const { turns, ...record } = await read(entry.slice(0, -5))
          records.push({ ...record, turnCount: turns.length })
        } catch { unreadableMeetings++ }
      }
      records.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      return { ok: true, records, unreadableMeetings }
    }
    const record = await read(request.id)
    if (request.operation === 'read') return { ok: true, record }
    if (request.operation === 'append') {
      if (record.state !== 'recording') throw new Error('会议已结束')
      const turn = validateTurn(request.turn)
      if (!record.turns.some(existing => existing.id === turn.id)) record.turns.push(turn)
    } else if (request.operation === 'end') {
      const turns = request.turns.map(validateTurn)
      const merged = new Map(record.turns.map(turn => [turn.id, turn]))
      turns.forEach(turn => merged.set(turn.id, turn))
      record.turns = [...merged.values()].sort((a, b) => a.at.localeCompare(b.at))
      record.state = 'ended'
      record.endedAt ||= new Date().toISOString()
      const audio = activeAudio.get(record.id)
      if (audio?.bytes) record.audio = { microphone: audio.microphone, seconds: audio.seconds }
    } else if (request.operation === 'save') {
      if (request.revision !== record.revision) throw new Error('内容已更新，请重新打开此会议后再编辑')
      record.title = String(request.title).slice(0, 160)
      record.notes = String(request.notes)
      record.actions = String(request.actions)
      record.revision++
      record.generationId = '' // A late AI response must never overwrite a user's edits.
      record.notesStatus = 'ready'
      record.notesError = ''
    } else if (request.operation === 'generate') {
      if (record.state === 'recording') throw new Error('请先结束会议')
      if (!record.turns.length) throw new Error('没有实际转录，无法生成纪要')
      if (record.notesStatus === 'generating') throw new Error('纪要正在生成')
      record.notesStatus = 'generating'
      record.notesError = ''
      record.generationId = randomUUID()
    } else if (request.operation === 'generated' || request.operation === 'failed') {
      if (!request.generationId || request.generationId !== record.generationId) {
        throw new Error('生成期间内容已编辑，本次生成结果未覆盖已保存内容')
      }
      record.generationId = ''
      if (request.operation === 'generated') {
        record.notes = request.notes
        record.actions = request.actions
        record.notesStatus = 'ready'
        record.notesError = ''
        record.revision++
      } else {
        record.notesStatus = 'error'
        record.notesError = request.error
      }
    } else throw new Error('不支持的会议操作')
    await persist(record)
    if (request.operation === 'end') activeAudio.delete(record.id)
    return { ok: true, record }
  }
  return {
    request(request: MeetingRequest): Promise<MeetingResult> {
      const task = queue.then(() => execute(request))
      queue = task.catch(() => {})
      return task.catch(error => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    },
    drain: () => queue,
  }
}
