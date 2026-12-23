import type { SpeechTurn } from './speech-channel'

export type MeetingRecord = {
  id: string
  appSessionId: string
  title: string
  startedAt: string
  endedAt: string
  updatedAt: string
  state: 'recording' | 'ended' | 'interrupted'
  audio?: { microphone: boolean; seconds: number }
  turns: SpeechTurn[]
  notes: string
  actions: string
  notesStatus: 'idle' | 'generating' | 'ready' | 'error'
  notesError: string
  revision: number
  generationId: string
}
export type MeetingInfo = Omit<MeetingRecord, 'turns'> & { turnCount: number }
export type MeetingRequest =
  | { operation: 'begin' }
  | { operation: 'list' }
  | { operation: 'search'; query: string; meetingId?: string }
  | { operation: 'read'; id: string }
  | { operation: 'append'; id: string; turn: SpeechTurn }
  | { operation: 'audio'; id: string; pcm: ArrayBuffer; microphone: boolean }
  | { operation: 'end'; id: string; turns: SpeechTurn[] }
  | { operation: 'save'; id: string; revision: number; title: string; notes: string; actions: string }
  | { operation: 'generate'; id: string }
  | { operation: 'generated'; id: string; generationId: string; notes: string; actions: string }
  | { operation: 'failed'; id: string; generationId: string; error: string }
export type MeetingSource = {
  citation: string
  meetingId: string
  title: string
  startedAt: string
  at: string
  kind: 'transcript' | 'notes' | 'actions'
  text: string
}
export type MeetingSearch = {
  sources: MeetingSource[]
  scannedMeetings: number
  matchedPassages: number
  limited: boolean
  unreadableMeetings: number
}
export type MeetingResult = { ok: boolean; record?: MeetingRecord; records?: MeetingInfo[]; unreadableMeetings?: number; search?: MeetingSearch; error?: string }
