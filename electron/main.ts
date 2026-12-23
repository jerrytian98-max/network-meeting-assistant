import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, protocol, screen, session, shell } from 'electron'
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { appendFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket, { type RawData } from 'ws'
import { closeAllLocalAsrSessions, registerLocalAsrIpc } from './local-asr'
import { createMeetingStore } from './meeting-store'
import { playAudio } from './meeting-audio'
import { defaultShortcuts, overlayActions, validShortcuts } from '../src/lib/overlay-settings'
import { build } from '../package.json'

protocol.registerSchemesAsPrivileged([
  { scheme: 'hearcue-audio', privileges: { standard: true, secure: true, stream: true } },
])

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const { RPCClient } = require('@alicloud/pop-core')

process.env.DIST_ELECTRON = path.join(__dirname, '../dist-electron')
process.env.DIST = path.join(__dirname, '../dist')
process.env.PUBLIC = process.env.VITE_DEV_SERVER_URL
  ? path.join(__dirname, '../public')
  : process.env.DIST

const PORTABLE_DATA_DIR_NAME = 'meeting-assistant-data'

// Some Windows machines crash Electron's GPU process on startup. Force software
// rendering so the packaged app can open reliably across different GPU drivers.
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-compositing')
app.commandLine.appendSwitch('disable-gpu-sandbox')
app.commandLine.appendSwitch('disable-software-rasterizer')
app.commandLine.appendSwitch('disable-accelerated-2d-canvas')
app.commandLine.appendSwitch('disable-accelerated-video-decode')
app.commandLine.appendSwitch('use-gl', 'disabled')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,VizDisplayCompositor')

const tryUsePortableDataPath = () => {
  if (!app.isPackaged) {
    return {
      portable: false,
      userDataPath: app.getPath('userData'),
      reason: 'dev-mode',
    }
  }

  const executableDir = path.dirname(process.execPath)
  const configuredDir = process.env.MEETING_ASSISTANT_PORTABLE_DATA_DIR?.trim()
  const candidates = [
    configuredDir,
    path.join(executableDir, PORTABLE_DATA_DIR_NAME),
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    try {
      mkdirSync(candidate, { recursive: true })
      const probeFile = path.join(candidate, '.write-test')
      writeFileSync(probeFile, 'ok', 'utf8')
      rmSync(probeFile, { force: true })
      app.setPath('userData', candidate)
      return {
        portable: true,
        userDataPath: candidate,
        reason: 'portable-dir',
      }
    } catch (error) {
      console.error('Portable data directory is not writable:', candidate, error)
    }
  }

  return {
    portable: false,
    userDataPath: app.getPath('userData'),
    reason: 'portable-dir-not-writable',
  }
}

const runtimeStorageInfo = tryUsePortableDataPath()
// Electron 29 puts this name in the User-Agent, including for local audio requests.
// Use the bilingual product name only for display, and keep the original profile.
app.setName('Hearcue')
if (app.getPath('userData') !== runtimeStorageInfo.userDataPath) {
  app.setPath('userData', runtimeStorageInfo.userDataPath)
}

let win: BrowserWindow | null = null
function requireMainWindow() {
  if (!win || win.isDestroyed()) throw new Error('主窗口已关闭，请重新打开后再试')
  return win
}
let overlayModeActive = false
let homeWindow: { bounds: Electron.Rectangle; maximized: boolean } | undefined
let floatingBounds: Electron.Rectangle | undefined

function switchWindowLayout(window: BrowserWindow, floating: boolean) {
  if (window.isFullScreen()) return
  if (floating) {
    const bounds = window.getNormalBounds()
    homeWindow = { bounds, maximized: window.isMaximized() }
    if (homeWindow.maximized) window.unmaximize()
    const width = Math.min(740, bounds.width)
    const height = Math.min(410, bounds.height)
    // Reuse the user's floating layout, unless its display has been disconnected.
    const target = floatingBounds ?? {
      x: bounds.x + Math.round((bounds.width - width) / 2),
      y: bounds.y + Math.round((bounds.height - height) / 2),
      width, height,
    }
    const area = screen.getDisplayMatching(target).workArea
    window.setBounds({
      x: Math.max(area.x, Math.min(target.x, area.x + area.width - target.width)),
      y: Math.max(area.y, Math.min(target.y, area.y + area.height - target.height)),
      width: Math.min(target.width, area.width),
      height: Math.min(target.height, area.height),
    })
  } else if (homeWindow) {
    floatingBounds = window.getNormalBounds()
    if (window.isMaximized()) window.unmaximize()
    window.setBounds(homeWindow.bounds)
    if (homeWindow.maximized) window.maximize()
    homeWindow = undefined
  }
}
const preload = path.join(__dirname, 'preload.cjs')
const url = process.env.VITE_DEV_SERVER_URL
const indexHtml = path.join(process.env.DIST, 'index.html')

type ProxyLLMRequest = {
  provider?: LLMProvider
  operation?: 'chat' | 'models'
  endpoint?: string
  apiKey: string
  method?: 'GET' | 'POST'
  body?: unknown
  timeoutMs?: number
  retries?: number
}

type ProxyLLMStreamRequest = ProxyLLMRequest & {
  requestId: string
}

type LLMProvider = 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'

type ProviderModelsRequest = {
  provider?: LLMProvider
  apiKey?: string
  limit?: number
}

type LLMPreconnectRequest = {
  provider?: LLMProvider
  apiKey?: string
  model?: string
}

type LLMStreamTiming = {
  responseHeadersMs?: number
  firstChunkMs?: number
  totalMs?: number
  attempts: number
}

type LLMModelWarmupRequest = {
  provider?: LLMProvider
  apiKey?: string
  model?: string
}

type AliyunTokenRequest = {
  accessKeyId: string
  accessKeySecret: string
}

type BailianRegion = 'cn-beijing' | 'ap-southeast-1'

type BailianAsrStartRequest = {
  requestId: string
  apiKey: string
  workspaceId: string
  region?: BailianRegion
  model?: string
  maxSentenceSilenceMs?: number
  vocabularyId?: string
  contextText?: string
}

type BailianAsrAudioRequest = {
  requestId: string
  audio: ArrayBuffer | Uint8Array
}

type BailianAsrStopRequest = {
  requestId: string
}

type BailianAsrEvent = {
  requestId: string
  type: 'connecting' | 'ready' | 'result' | 'reconnecting' | 'finished' | 'error'
  text?: string
  isFinal?: boolean
  sentenceId?: number
  usageDuration?: number
  attempt?: number
  error?: string
  errorCode?: string
}

type BailianAsrSession = {
  requestId: string
  ownerId: number
  sender: Electron.WebContents
  payload: BailianAsrStartRequest
  socket: WebSocket | null
  taskId: string
  taskStarted: boolean
  stopped: boolean
  finishing: boolean
  reconnectAttempts: number
  reconnectTimer: NodeJS.Timeout | null
  queuedAudio: Buffer[]
  queuedAudioBytes: number
}

type VisualCaptureRequest = {
  sourceId?: string | null
}

type AiInteractionLogRequest = {
  interactionId?: string
  [key: string]: unknown
}

type AiInteractionReadRequest = {
  interactionId?: string | null
}

type AiInteractionListRequest = {
  limit?: number
  query?: string
  dateFrom?: string
  dateTo?: string
}

type AiSessionNameUpdateRequest = {
  sessionId?: string | null
  name?: string | null
}

type ConfigExportRequest = {
  config?: Record<string, unknown>
}

type AiDebugLogClearRequest = {
  scope?: 'all'
}

type WebpageContentRequest = {
  url?: string | null
}

const MAX_WEBPAGE_BYTES = 2 * 1024 * 1024
const MAX_WEBPAGE_TEXT_CHARS = 60000
const AI_DEBUG_LOG_DIR_NAME = 'ai-debug-logs'
const DEFAULT_LLM_TIMEOUT_MS = 45000
const DEFAULT_LLM_RETRIES = 1
const BAILIAN_ASR_MODEL = 'fun-asr-realtime'
const BAILIAN_ASR_MAX_RECONNECTS = 3
const BAILIAN_ASR_MAX_QUEUED_AUDIO_BYTES = 16_000 * 2 * 10
const activeBailianAsrSessions = new Map<string, BailianAsrSession>()
const MINIMAX_FALLBACK_MODEL_OPTIONS = [
  'MiniMax-M2.7',
  'MiniMax-M2.7-highspeed',
  'MiniMax-M2.5',
  'MiniMax-M2.5-highspeed',
  'MiniMax-M2.1',
  'MiniMax-M2.1-highspeed',
  'MiniMax-M2',
]
const OPENAI_FALLBACK_MODEL_OPTIONS = ['gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-4.1']
const OPENROUTER_FALLBACK_MODEL_OPTIONS = ['openrouter/auto', 'openai/gpt-5.2']
const SILICONFLOW_FALLBACK_MODEL_OPTIONS = [
  'Pro/zai-org/GLM-4.7',
  'deepseek-ai/DeepSeek-V3.2',
  'Qwen/Qwen3.5-35B-A3B',
  'Qwen/Qwen3.5-27B',
]
const DEEPSEEK_FALLBACK_MODEL_OPTIONS = ['deepseek-v4-pro', 'deepseek-v4-flash']
const ZHIPU_FALLBACK_MODEL_OPTIONS = [
  'glm-5.2',
  'glm-5.1',
  'glm-5-turbo',
  'glm-5',
  'glm-4.7',
  'glm-4.7-flash',
  'glm-4.7-flashx',
  'glm-4.6',
  'glm-4.6v-flash',
  'glm-4.5-air',
]
const activeStreamControllers = new Map<string, AbortController>()
const activeModelWarmups = new Map<string, Promise<Record<string, unknown>>>()
const registeredOverlayKeys = new Set<string>()

const getAiDebugLogRoot = () => path.join(app.getPath('userData'), AI_DEBUG_LOG_DIR_NAME)

const safeFilePart = (value: string) =>
  value
    .replace(/[:.]/g, '-')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 96)

const createLogId = (prefix: string) =>
  `${prefix}_${safeFilePart(new Date().toISOString())}_${randomUUID().slice(0, 8)}`

const APP_SESSION_STARTED_AT = new Date().toISOString()
const APP_SESSION_ID = `session_${safeFilePart(APP_SESSION_STARTED_AT)}_${randomUUID().slice(0, 8)}`
const meetingRoot = path.join(getAiDebugLogRoot(), 'meetings')
const meetingStore = createMeetingStore(meetingRoot, APP_SESSION_ID)

const ensureAiDebugLogDirs = async () => {
  const root = getAiDebugLogRoot()
  await Promise.all([
    mkdir(root, { recursive: true }),
    mkdir(path.join(root, 'captures'), { recursive: true }),
    mkdir(path.join(root, 'interactions'), { recursive: true }),
    mkdir(path.join(root, 'sessions'), { recursive: true }),
  ])
  return root
}

const appendAiDebugEvent = async (event: Record<string, unknown>) => {
  const root = await ensureAiDebugLogDirs()
  const enrichedEvent = {
    loggedAt: new Date().toISOString(),
    sessionId: APP_SESSION_ID,
    sessionStartedAt: APP_SESSION_STARTED_AT,
    ...event,
  }
  await appendFile(
    path.join(root, 'events.jsonl'),
    `${JSON.stringify(enrichedEvent)}\n`,
    'utf8',
  )
}

const writeJsonLog = async (subdir: 'captures' | 'interactions' | 'sessions', id: string, data: Record<string, unknown>) => {
  const root = await ensureAiDebugLogDirs()
  const filePath = path.join(root, subdir, `${safeFilePart(id)}.json`)
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return filePath
}

const writeAppSessionLog = async (status: 'started' | 'ended') => {
  const endedAt = status === 'ended' ? new Date().toISOString() : undefined
  const root = await ensureAiDebugLogDirs()
  const sessionPath = path.join(root, 'sessions', `${safeFilePart(APP_SESSION_ID)}.json`)
  let existingData: Record<string, unknown> = {}
  try {
    existingData = await readJsonFile(sessionPath)
  } catch {
    existingData = {}
  }
  const data = {
    ...existingData,
    type: 'app-session',
    sessionId: APP_SESSION_ID,
    sessionStartedAt: APP_SESSION_STARTED_AT,
    status,
    endedAt: endedAt || existingData.endedAt,
    loggedAt: new Date().toISOString(),
  }
  const filePath = await writeJsonLog('sessions', APP_SESSION_ID, data)
  await appendAiDebugEvent({ ...data, filePath })
}

const saveCaptureDebugLog = async (payload: {
  captureId: string
  sourceId: string
  sourceName: string
  imageBuffer: Buffer
  imageSize: { width: number; height: number }
  selfWindowHidden?: boolean
}) => {
  const root = await ensureAiDebugLogDirs()
  const imagePath = path.join(root, 'captures', `${safeFilePart(payload.captureId)}.jpg`)
  await writeFile(imagePath, payload.imageBuffer)

  const metadata = {
    type: 'capture',
    ok: true,
    sessionId: APP_SESSION_ID,
    sessionStartedAt: APP_SESSION_STARTED_AT,
    captureId: payload.captureId,
    sourceId: payload.sourceId,
    sourceName: payload.sourceName,
    imagePath,
    imageSizeBytes: payload.imageBuffer.byteLength,
    imageWidth: payload.imageSize.width,
    imageHeight: payload.imageSize.height,
    selfWindowHidden: Boolean(payload.selfWindowHidden),
    capturedAt: new Date().toISOString(),
  }
  const metadataPath = await writeJsonLog('captures', payload.captureId, metadata)
  await appendAiDebugEvent({ ...metadata, metadataPath })
  return { ...metadata, metadataPath }
}

const logCaptureFailure = async (payload: Record<string, unknown>) => {
  try {
    await appendAiDebugEvent({
      type: 'capture',
      ok: false,
      ...payload,
    })
  } catch (error) {
    console.error('Failed to write capture failure log:', error)
  }
}

const writeAiInteractionLog = async (payload: AiInteractionLogRequest) => {
  const interactionId = String(payload.interactionId || createLogId('interaction'))
  const logData = {
    type: 'ai-interaction',
    interactionId,
    ...payload,
    sessionId: APP_SESSION_ID,
    sessionStartedAt: APP_SESSION_STARTED_AT,
    loggedAt: new Date().toISOString(),
  }
  const filePath = await writeJsonLog('interactions', interactionId, logData)
  await appendAiDebugEvent({
    type: 'ai-interaction',
    interactionId,
    sessionId: APP_SESSION_ID,
    sessionStartedAt: APP_SESSION_STARTED_AT,
    filePath,
    provider: payload.provider,
    model: payload.model,
    sourceType: payload.sourceType,
    sourceLabel: payload.sourceLabel,
    status: payload.status,
    startedAt: payload.startedAt,
    endedAt: payload.endedAt,
    durationMs: payload.durationMs,
    responseLength: payload.responseLength,
    error: payload.error,
    captureId: payload.captureId,
    captureImagePath: payload.captureImagePath,
  })
  return { ok: true, interactionId, sessionId: APP_SESSION_ID, filePath, logRoot: getAiDebugLogRoot() }
}

const asText = (value: unknown) => (typeof value === 'string' ? value : '')

const compactPreview = (value: unknown, maxLength = 160) => {
  const text = asText(value).replace(/\s+/g, ' ').trim()
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text
}

const getLogTimeMs = (log: Record<string, unknown>, modifiedAtMs = 0) =>
  Date.parse(asText(log.endedAt) || asText(log.startedAt) || asText(log.loggedAt)) || modifiedAtMs || 0

const matchesInteractionFilters = (
  log: Record<string, unknown>,
  payload: AiInteractionListRequest | undefined,
  modifiedAtMs: number,
) => {
  const timeMs = getLogTimeMs(log, modifiedAtMs)
  const dateFromMs = payload?.dateFrom ? Date.parse(`${payload.dateFrom}T00:00:00`) : 0
  const dateToMs = payload?.dateTo ? Date.parse(`${payload.dateTo}T23:59:59.999`) : 0

  if (dateFromMs && timeMs && timeMs < dateFromMs) return false
  if (dateToMs && timeMs && timeMs > dateToMs) return false

  const query = payload?.query?.trim().toLowerCase()
  if (!query) return true

  const searchable = [
    log.provider,
    log.providerLabel,
    log.model,
    log.sourceType,
    log.sourceLabel,
    log.inputText,
    log.promptText,
    log.response,
    log.error,
    log.webpageUrl,
    log.extraLog,
  ].map(value => {
    if (typeof value === 'string') return value
    if (value && typeof value === 'object') return JSON.stringify(value)
    return ''
  }).join('\n').toLowerCase()

  return searchable.includes(query)
}

const readJsonFile = async (filePath: string) => {
  const raw = await readFile(filePath, 'utf8')
  return JSON.parse(raw) as Record<string, unknown>
}

const readSessionMetadataMap = async () => {
  const root = await ensureAiDebugLogDirs()
  const sessionsDir = path.join(root, 'sessions')
  const entries = await readdir(sessionsDir, { withFileTypes: true })
  const result = new Map<string, Record<string, unknown>>()

  await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map(async (entry) => {
      const filePath = path.join(sessionsDir, entry.name)
      try {
        const data = await readJsonFile(filePath)
        const sessionId = asText(data.sessionId) || entry.name.replace(/\.json$/i, '')
        result.set(sessionId, data)
      } catch (error) {
        console.error('Failed to read session metadata:', filePath, error)
      }
    }))

  return result
}

const isInsideDir = (targetPath: string, dirPath: string) => {
  const relative = path.relative(path.resolve(dirPath), path.resolve(targetPath))
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative)
}

const summarizeAiInteractionLog = (
  log: Record<string, unknown>,
  filePath: string,
  modifiedAtMs: number,
  sessionMetadata?: Record<string, unknown>,
) => {
  const error = log.error
  const errorMessage =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && 'message' in error
        ? String((error as { message?: unknown }).message || '')
        : ''

  return {
    interactionId: asText(log.interactionId),
    sessionId: asText(log.sessionId),
    sessionStartedAt: asText(log.sessionStartedAt),
    sessionName: asText(sessionMetadata?.name),
    filePath,
    status: asText(log.status),
    provider: asText(log.provider),
    providerLabel: asText(log.providerLabel),
    model: asText(log.model),
    sourceType: asText(log.sourceType),
    sourceLabel: asText(log.sourceLabel),
    startedAt: asText(log.startedAt),
    endedAt: asText(log.endedAt),
    loggedAt: asText(log.loggedAt),
    durationMs: typeof log.durationMs === 'number' ? log.durationMs : undefined,
    responseLength: typeof log.responseLength === 'number' ? log.responseLength : undefined,
    hasCapture: Boolean(log.captureId || log.captureImagePath),
    captureId: asText(log.captureId),
    captureImagePath: asText(log.captureImagePath),
    inputPreview: compactPreview(log.inputText || log.promptText),
    responsePreview: compactPreview(log.response),
    errorMessage,
    modifiedAtMs,
  }
}

const listAiInteractionLogs = async (payload?: AiInteractionListRequest) => {
  const root = await ensureAiDebugLogDirs()
  const interactionsDir = path.join(root, 'interactions')
  const limit = Math.max(1, Math.min(Number(payload?.limit || 200), 500))
  const entries = await readdir(interactionsDir, { withFileTypes: true })
  const jsonEntries = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
  const sessionMetadata = await readSessionMetadataMap()

  const records = await Promise.all(
    jsonEntries.map(async (entry) => {
      const filePath = path.join(interactionsDir, entry.name)
      try {
        const [log, fileStat] = await Promise.all([readJsonFile(filePath), stat(filePath)])
        if (!matchesInteractionFilters(log, payload, fileStat.mtimeMs)) {
          return null
        }
        return summarizeAiInteractionLog(
          log,
          filePath,
          fileStat.mtimeMs,
          sessionMetadata.get(asText(log.sessionId)),
        )
      } catch (error: any) {
        return {
          interactionId: entry.name.replace(/\.json$/i, ''),
          sessionId: '',
          sessionStartedAt: '',
          sessionName: '',
          filePath,
          status: 'read-error',
          provider: '',
          providerLabel: '',
          model: '',
          sourceType: '',
          sourceLabel: '',
          startedAt: '',
          endedAt: '',
          loggedAt: '',
          hasCapture: false,
          captureId: '',
          captureImagePath: '',
          inputPreview: '',
          responsePreview: '',
          errorMessage: error?.message || 'Failed to read log',
          modifiedAtMs: 0,
        }
      }
    }),
  )

  const filteredRecords = records.filter((record): record is NonNullable<typeof record> => Boolean(record))

  filteredRecords.sort((a, b) => {
    const aTime = Date.parse(a.endedAt || a.startedAt || a.loggedAt) || a.modifiedAtMs || 0
    const bTime = Date.parse(b.endedAt || b.startedAt || b.loggedAt) || b.modifiedAtMs || 0
    return bTime - aTime
  })

  return { ok: true, records: filteredRecords.slice(0, limit), total: filteredRecords.length, logRoot: root }
}

const readAiInteractionLog = async (payload?: AiInteractionReadRequest) => {
  const interactionId = safeFilePart(String(payload?.interactionId || ''))
  if (!interactionId) {
    return { ok: false, error: 'Missing interactionId' }
  }

  const root = await ensureAiDebugLogDirs()
  const interactionsDir = path.join(root, 'interactions')
  const filePath = path.join(interactionsDir, `${interactionId}.json`)
  if (!isInsideDir(filePath, interactionsDir)) {
    return { ok: false, error: 'Invalid interactionId' }
  }

  const log = await readJsonFile(filePath)
  const captureImagePath = asText(log.captureImagePath)
  let captureDataUrl = ''

  if (captureImagePath) {
    const capturesDir = path.join(root, 'captures')
    if (isInsideDir(captureImagePath, capturesDir)) {
      try {
        const imageBuffer = await readFile(captureImagePath)
        captureDataUrl = `data:image/jpeg;base64,${imageBuffer.toString('base64')}`
      } catch (error) {
        console.error('Failed to read capture image for history:', error)
      }
    }
  }

  const sessionMetadata = await readSessionMetadataMap()
  const sessionName = asText(sessionMetadata.get(asText(log.sessionId))?.name)

  return {
    ok: true,
    record: {
      ...log,
      filePath,
      sessionName,
      captureDataUrl,
    },
    logRoot: root,
  }
}

const updateAiSessionName = async (payload?: AiSessionNameUpdateRequest) => {
  const rawSessionId = String(payload?.sessionId || '').trim()
  if (!rawSessionId) {
    return { ok: false, error: 'Missing sessionId' }
  }

  const sessionId = safeFilePart(rawSessionId)
  const name = String(payload?.name || '').trim().slice(0, 120)
  const root = await ensureAiDebugLogDirs()
  const sessionsDir = path.join(root, 'sessions')
  const filePath = path.join(sessionsDir, `${sessionId}.json`)
  if (!isInsideDir(filePath, sessionsDir)) {
    return { ok: false, error: 'Invalid sessionId' }
  }

  let existingData: Record<string, unknown> = {}
  try {
    existingData = await readJsonFile(filePath)
  } catch {
    existingData = {}
  }

  const data = {
    ...existingData,
    type: 'app-session',
    sessionId,
    sessionStartedAt: asText(existingData.sessionStartedAt) || '',
    name,
    renamedAt: new Date().toISOString(),
    loggedAt: new Date().toISOString(),
  }

  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await appendAiDebugEvent({
    type: 'app-session-name-updated',
    targetSessionId: sessionId,
    name,
    filePath,
  })

  return { ok: true, sessionId, name, filePath, logRoot: root }
}

const decodeHtmlEntities = (value: string) =>
  value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
    const named: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: ' ',
    }

    if (named[entity]) return named[entity]
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match
    }
    return match
  })

const extractTitle = (html: string) => {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return match ? decodeHtmlEntities(match[1].replace(/\s+/g, ' ').trim()) : ''
}

const htmlToReadableText = (html: string) => {
  const withoutNoise = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
  const withBreaks = withoutNoise
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|main|aside|li|h[1-6]|tr|table|pre|blockquote)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '\t')
  const text = withBreaks.replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(text)
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const normalizeWebpageUrl = (rawUrl: string) => {
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new Error('Missing URL')
  const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  const parsed = new URL(withProtocol)
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http/https URLs are supported')
  }
  return parsed.toString()
}

const getProviderLabel = (provider?: LLMProvider) => {
  if (provider === 'openai') return 'OpenAI'
  if (provider === 'openrouter') return 'OpenRouter'
  if (provider === 'siliconflow') return '硅基流动'
  if (provider === 'deepseek') return 'DeepSeek'
  if (provider === 'zhipu') return '智谱'
  return 'MiniMax'
}

const getLLMEndpoint = (payload: ProxyLLMRequest, streamOnly = false) => {
  const provider = payload.provider
  const operation = payload.operation || 'chat'

  if (provider) {
    if (operation === 'models') {
      if (provider === 'openai') return 'https://api.openai.com/v1/models'
      if (provider === 'openrouter') return 'https://openrouter.ai/api/v1/models'
      if (provider === 'siliconflow') return 'https://api.siliconflow.cn/v1/models?sub_type=chat'
      if (provider === 'deepseek') return 'https://api.deepseek.com/models'
      if (provider === 'zhipu') return 'https://open.bigmodel.cn/api/paas/v4/models'
      return 'https://api.minimax.chat/v1/models'
    }
    if (provider === 'openai') return 'https://api.openai.com/v1/chat/completions'
    if (provider === 'openrouter') return 'https://openrouter.ai/api/v1/chat/completions'
    if (provider === 'siliconflow') return 'https://api.siliconflow.cn/v1/chat/completions'
    if (provider === 'deepseek') return 'https://api.deepseek.com/chat/completions'
    if (provider === 'zhipu') return 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
    return 'https://api.minimax.chat/v1/text/chatcompletion_v2'
  }

  const endpoint = payload.endpoint || ''
  const allowed = streamOnly
    ? [
      'https://api.minimax.chat/v1/text/chatcompletion_v2',
      'https://api.openai.com/v1/chat/completions',
      'https://openrouter.ai/api/v1/chat/completions',
      'https://api.siliconflow.cn/v1/chat/completions',
      'https://api.deepseek.com/chat/completions',
      'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    ]
    : [
      'https://api.minimax.chat/v1/text/chatcompletion_v2',
      'https://api.minimax.chat/v1/models',
      'https://api.openai.com/v1/chat/completions',
      'https://api.openai.com/v1/models',
      'https://openrouter.ai/api/v1/chat/completions',
      'https://openrouter.ai/api/v1/models',
      'https://api.siliconflow.cn/v1/chat/completions',
      'https://api.siliconflow.cn/v1/models?sub_type=chat',
      'https://api.deepseek.com/chat/completions',
      'https://api.deepseek.com/models',
      'https://open.bigmodel.cn/api/paas/v4/chat/completions',
      'https://open.bigmodel.cn/api/paas/v4/models',
    ]

  return allowed.includes(endpoint) ? endpoint : ''
}

const getLLMRequestHeaders = (provider: LLMProvider | undefined, apiKey: string, stream = false) => ({
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${apiKey}`,
  ...(stream ? { 'Accept': 'text/event-stream', 'Cache-Control': 'no-cache' } : {}),
  ...(provider === 'openrouter' ? { 'X-OpenRouter-Title': 'Hearcue' } : {}),
})

const parseJsonSafely = (raw: string) => {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

const extractApiErrorMessage = (data: any, raw: string, fallback: string) =>
  data?.error?.message ||
  data?.error?.code ||
  data?.base_resp?.status_msg ||
  data?.base_resp?.status_code ||
  data?.message ||
  raw ||
  fallback

const normalizeProxyError = (payload: {
  message: string
  provider?: LLMProvider
  endpoint?: string
  status?: number
  statusText?: string
  code?: string
  retryable?: boolean
}) => ({
  message: payload.message,
  provider: payload.provider || '',
  endpoint: payload.endpoint || '',
  status: payload.status ?? 0,
  statusText: payload.statusText || '',
  code: payload.code || '',
  retryable: Boolean(payload.retryable),
})

const responseToProxyResult = async (response: Response, payload: ProxyLLMRequest, endpoint: string) => {
  const raw = await response.text()
  const data = parseJsonSafely(raw)

  if (!response.ok) {
    const errorDetail = normalizeProxyError({
      message: String(extractApiErrorMessage(data, raw, `${response.status} ${response.statusText}`)),
      provider: payload.provider,
      endpoint,
      status: response.status,
      statusText: response.statusText,
      retryable: response.status === 408 || response.status === 429 || response.status >= 500,
    })

    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      data,
      raw,
      error: errorDetail.message,
      errorDetail,
    }
  }

  return {
    ok: true,
    status: response.status,
    statusText: response.statusText,
    data,
    raw,
  }
}

const fetchWithTimeout = async (
  endpoint: string,
  init: Parameters<typeof session.defaultSession.fetch>[1],
  timeoutMs: number,
  externalController?: AbortController,
) => {
  const controller = externalController || new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await session.defaultSession.fetch(endpoint, {
      ...init,
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timeout)
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const withSelfWindowExcludedFromCapture = async <T>(
  captureFn: (selfWindowHidden: boolean) => Promise<T>,
) => {
  const targetWindow = win
  const shouldHide =
    overlayModeActive &&
    Boolean(targetWindow) &&
    !targetWindow!.isDestroyed() &&
    targetWindow!.isVisible()

  if (!shouldHide || !targetWindow) {
    return captureFn(false)
  }

  const wasFocused = targetWindow.isFocused()
  const wasMinimized = targetWindow.isMinimized()

  targetWindow.hide()
  await sleep(180)

  try {
    return await captureFn(true)
  } finally {
    if (!targetWindow.isDestroyed()) {
      if (wasMinimized) {
        targetWindow.minimize()
      } else if (wasFocused) {
        targetWindow.show()
        targetWindow.focus()
      } else {
        targetWindow.showInactive()
      }
    }
  }
}

const requestLLM = async (payload: ProxyLLMRequest) => {
  const endpoint = getLLMEndpoint(payload)
  const apiKey = payload.apiKey?.trim()
  const method = payload.method || (payload.operation === 'models' ? 'GET' : 'POST')
  const timeoutMs = Math.max(5000, Math.min(Number(payload.timeoutMs || DEFAULT_LLM_TIMEOUT_MS), 180000))
  const retries = Math.max(0, Math.min(Number(payload.retries ?? DEFAULT_LLM_RETRIES), 2))

  if (!endpoint) {
    const errorDetail = normalizeProxyError({ message: 'Unsupported endpoint', provider: payload.provider, status: 400, statusText: 'Bad Request' })
    return { ok: false, status: 400, statusText: 'Bad Request', error: errorDetail.message, errorDetail }
  }
  if (!apiKey) {
    const errorDetail = normalizeProxyError({ message: 'Missing API key', provider: payload.provider, endpoint, status: 401, statusText: 'Unauthorized' })
    return { ok: false, status: 401, statusText: 'Unauthorized', error: errorDetail.message, errorDetail }
  }

  let lastResult: any = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchWithTimeout(endpoint, {
        method,
        headers: getLLMRequestHeaders(payload.provider, apiKey),
        body: method === 'GET' ? undefined : JSON.stringify(payload.body ?? {}),
      }, timeoutMs)
      const result = await responseToProxyResult(response, payload, endpoint)
      if (result.ok || !result.errorDetail?.retryable || attempt >= retries) return result
      lastResult = result
    } catch (error: any) {
      const causeMessage = error?.cause?.message || error?.cause?.code || ''
      const message = error?.name === 'AbortError'
        ? `Request timed out after ${Math.round(timeoutMs / 1000)}s`
        : [error?.message || 'Unknown proxy error', causeMessage].filter(Boolean).join(' | ')
      const errorDetail = normalizeProxyError({
        message,
        provider: payload.provider,
        endpoint,
        status: 0,
        statusText: error?.name === 'AbortError' ? 'Timeout' : 'FetchError',
        code: error?.name || error?.code || '',
        retryable: true,
      })
      lastResult = { ok: false, status: 0, statusText: errorDetail.statusText, error: errorDetail.message, errorDetail }
      if (attempt >= retries) return lastResult
    }

    await sleep(500 * (attempt + 1))
  }

  return lastResult || { ok: false, status: 0, statusText: 'Unknown', error: 'Unknown proxy error' }
}

const fetchTextPage = async (targetUrl: string, timeoutMs = 12000) => {
  const response = await fetchWithTimeout(targetUrl, {
    method: 'GET',
    headers: {
      'Accept': 'text/html,text/plain;q=0.9,*/*;q=0.8',
      'User-Agent': `Mozilla/5.0 Hearcue/${app.getVersion()}`,
    },
  }, timeoutMs)
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
  return response.text()
}

const listProviderModels = async (payload: ProviderModelsRequest) => {
  const provider = payload.provider
  const limit = Math.max(1, Math.min(Number(payload.limit || 10), 20))

  if (provider === 'minimax') {
    const docsUrls = [
      'https://platform.minimaxi.com/docs/api-reference/text-openai-api',
      'https://platform.minimaxi.com/document/guides/chat-model/V2',
      'https://www.minimaxi.com/document/guides/chat-model/V2',
    ]
    let docsError = ''
    for (const docsUrl of docsUrls) {
      try {
        const docsText = await fetchTextPage(docsUrl)
        const docsMatches = docsText.match(/MiniMax-M[0-9.]+(?:-highspeed)?/g) || []
        const models = Array.from(new Set(docsMatches))
          .filter((model) => /^MiniMax-M/i.test(model))
          .slice(0, limit)
        if (models.length > 0) {
          return {
            ok: true,
            provider,
            models,
            source: docsUrl,
            warning: '',
          }
        }
      } catch (error: any) {
        docsError = error?.message || String(error)
      }
    }

    return {
      ok: true,
      provider,
      models: MINIMAX_FALLBACK_MODEL_OPTIONS.slice(0, limit),
      source: 'fallback',
      warning: docsError ? `MiniMax 模型列表在线拉取失败，已使用内置列表：${docsError}` : 'MiniMax 使用内置模型列表',
    }
  }

  if (provider === 'openai') {
    const key = payload.apiKey?.trim()
    if (!key) {
      return { ok: false, provider, models: [], error: 'Missing OpenAI API key' }
    }
    const result = await requestLLM({
      provider,
      operation: 'models',
      apiKey: key,
      method: 'GET',
      timeoutMs: 30000,
      retries: 1,
    })
    if (!result.ok) {
      return { ok: false, provider, models: [], error: result.error, errorDetail: result.errorDetail }
    }

    const sourceModels =
      Array.isArray(result.data?.data) ? result.data.data :
      Array.isArray(result.data?.models) ? result.data.models :
      Array.isArray(result.data?.model_list) ? result.data.model_list : []
    const models = sourceModels
      .map((m: any) => ({
        id: m?.id || m?.model || m?.name,
        created: Number(m?.created || m?.created_at || m?.create_time || 0),
      }))
      .filter((m: any) => typeof m.id === 'string' && m.id.trim())
      .filter((m: any) => /^(gpt|o\d|chatgpt)/i.test(m.id))
      .sort((a: any, b: any) => b.created - a.created)
      .slice(0, limit)
      .map((m: any) => m.id)

    return {
      ok: models.length > 0,
      provider,
      models: models.length > 0 ? models : OPENAI_FALLBACK_MODEL_OPTIONS.slice(0, limit),
      source: 'openai-models-api',
      warning: models.length > 0 ? '' : 'OpenAI /models 未返回可识别的聊天模型，已使用内置列表',
      error: models.length > 0 ? undefined : 'No chat models found',
    }
  }

  if (provider === 'openrouter') {
    const key = payload.apiKey?.trim()
    if (!key) {
      return { ok: false, provider, models: [], error: 'Missing OpenRouter API key' }
    }
    const result = await requestLLM({
      provider,
      operation: 'models',
      apiKey: key,
      method: 'GET',
      timeoutMs: 30000,
      retries: 1,
    })
    if (!result.ok) {
      return { ok: false, provider, models: [], error: result.error, errorDetail: result.errorDetail }
    }

    const sourceModels = Array.isArray(result.data?.data) ? result.data.data : []
    const models = sourceModels
      .filter((model: any) => {
        const outputModalities = model?.architecture?.output_modalities
        return !Array.isArray(outputModalities) || outputModalities.includes('text')
      })
      .map((model: any) => ({
        id: model?.id,
        created: Number(model?.created || 0),
      }))
      .filter((model: any) => typeof model.id === 'string' && model.id.trim())
      .sort((a: any, b: any) => b.created - a.created)
      .slice(0, limit)
      .map((model: any) => model.id)

    return {
      ok: models.length > 0,
      provider,
      models: models.length > 0 ? models : OPENROUTER_FALLBACK_MODEL_OPTIONS.slice(0, limit),
      source: 'openrouter-models-api',
      warning: models.length > 0 ? '' : 'OpenRouter /models 未返回可识别的文本模型，已使用内置列表',
      error: models.length > 0 ? undefined : 'No chat models found',
    }
  }

  if (provider === 'siliconflow') {
    const key = payload.apiKey?.trim()
    if (!key) {
      return { ok: false, provider, models: [], error: 'Missing SiliconFlow API key' }
    }
    const result = await requestLLM({
      provider,
      operation: 'models',
      apiKey: key,
      method: 'GET',
      timeoutMs: 30000,
      retries: 1,
    })
    if (!result.ok) {
      return { ok: false, provider, models: [], error: result.error, errorDetail: result.errorDetail }
    }

    const sourceModels = Array.isArray(result.data?.data) ? result.data.data : []
    const models = sourceModels
      .map((model: any) => ({
        id: model?.id,
        created: Number(model?.created || 0),
      }))
      .filter((model: any) => typeof model.id === 'string' && model.id.trim())
      .sort((a: any, b: any) => b.created - a.created)
      .slice(0, limit)
      .map((model: any) => model.id)

    return {
      ok: models.length > 0,
      provider,
      models: models.length > 0 ? models : SILICONFLOW_FALLBACK_MODEL_OPTIONS.slice(0, limit),
      source: 'siliconflow-models-api',
      warning: models.length > 0 ? '' : '硅基流动 /models 未返回可识别的聊天模型，已使用内置列表',
      error: models.length > 0 ? undefined : 'No chat models found',
    }
  }

  if (provider === 'deepseek') {
    const key = payload.apiKey?.trim()
    if (!key) {
      return { ok: false, provider, models: [], error: 'Missing DeepSeek API key' }
    }
    const result = await requestLLM({
      provider,
      operation: 'models',
      apiKey: key,
      method: 'GET',
      timeoutMs: 30000,
      retries: 1,
    })
    if (!result.ok) {
      return { ok: false, provider, models: [], error: result.error, errorDetail: result.errorDetail }
    }

    const sourceModels = Array.isArray(result.data?.data) ? result.data.data : []
    const models = sourceModels
      .map((model: any) => model?.id)
      .filter((modelId: any) => typeof modelId === 'string' && modelId.trim())
      .slice(0, limit)

    return {
      ok: models.length > 0,
      provider,
      models: models.length > 0 ? models : DEEPSEEK_FALLBACK_MODEL_OPTIONS.slice(0, limit),
      source: 'deepseek-models-api',
      warning: models.length > 0 ? '' : 'DeepSeek /models 未返回可识别的模型，已使用内置列表',
      error: models.length > 0 ? undefined : 'No chat models found',
    }
  }

  if (provider === 'zhipu') {
    return {
      ok: true,
      provider,
      models: ZHIPU_FALLBACK_MODEL_OPTIONS.slice(0, limit),
      source: 'zhipu-official-model-catalog',
      warning: '智谱未公开稳定的账号模型列表接口，已使用官方当前模型清单；具体权限请通过连通性测试确认。',
    }
  }

  return { ok: false, provider, models: [], error: 'Unsupported provider' }
}

const exportLocalConfig = async (payload: ConfigExportRequest) => {
  const result = await dialog.showSaveDialog(requireMainWindow(), {
    title: '导出听弦本地配置',
    defaultPath: `hearcue-config-${safeFilePart(new Date().toISOString())}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true, error: 'Export canceled' }
  }

  const data = {
    version: 1,
    app: 'hearcue',
    exportedAt: new Date().toISOString(),
    config: payload.config || {},
  }
  await writeFile(result.filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return { ok: true, filePath: result.filePath }
}

const importLocalConfig = async () => {
  const result = await dialog.showOpenDialog(requireMainWindow(), {
    title: '导入听弦本地配置',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || !result.filePaths[0]) {
    return { ok: false, canceled: true, error: 'Import canceled' }
  }

  const raw = await readFile(result.filePaths[0], 'utf8')
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  const config = parsed?.config && typeof parsed.config === 'object' ? parsed.config : parsed
  if (!config || typeof config !== 'object' || Array.isArray(config) || !Object.keys(config).length) {
    throw new Error('配置文件内容无效，请选择听弦导出的 JSON 文件')
  }
  return { ok: true, filePath: result.filePaths[0], config }
}

const checkAiDebugLogDirectory = async () => {
  const root = await ensureAiDebugLogDirs()
  const probePath = path.join(root, `.health-check-${Date.now()}.json`)
  const payload = { ok: true, checkedAt: new Date().toISOString() }
  await writeFile(probePath, JSON.stringify(payload), 'utf8')
  const raw = await readFile(probePath, 'utf8')
  await rm(probePath, { force: true })
  if (!raw.includes('"ok":true')) {
    throw new Error('Log directory write/read verification failed')
  }
  return { ok: true, logRoot: root }
}

const exportAiDebugLogs = async () => {
  const root = await ensureAiDebugLogDirs()
  const result = await dialog.showOpenDialog(requireMainWindow(), {
    title: '选择日志导出目录',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || !result.filePaths[0]) {
    return { ok: false, canceled: true, error: 'Export canceled', logRoot: root }
  }

  const targetDir = path.join(result.filePaths[0], `hearcue-ai-debug-logs-${safeFilePart(new Date().toISOString())}`)
  await cp(root, targetDir, { recursive: true, force: true })
  return { ok: true, exportPath: targetDir, logRoot: root }
}

const clearAiDebugLogs = async (_payload?: AiDebugLogClearRequest) => {
  if (activeStreamControllers.size) return { ok: false, error: '请等待模型回复完成，再清理记录。' }
  await meetingStore.drain()
  const meetings = await meetingStore.request({ operation: 'list' })
  if (!meetings.ok) return { ok: false, error: meetings.error }
  if (meetings.records?.some(record => record.state === 'recording' || record.notesStatus === 'generating')) {
    return { ok: false, error: '请先停止录音并等待纪要生成完成，再清理记录。' }
  }
  const root = getAiDebugLogRoot()
  await rm(root, { recursive: true, force: true })
  await ensureAiDebugLogDirs()
  await writeAppSessionLog('started')
  return { ok: true, logRoot: root }
}

const normalizeBailianAsrPayload = (payload: BailianAsrStartRequest) => {
  const requestId = payload?.requestId?.trim()
  const apiKey = payload?.apiKey?.trim()
  const workspaceId = payload?.workspaceId?.trim()
  const region: BailianRegion = payload?.region === 'ap-southeast-1'
    ? 'ap-southeast-1'
    : 'cn-beijing'

  if (!requestId) throw new Error('Missing Bailian ASR requestId')
  if (!apiKey) throw new Error('Missing Bailian API Key')
  if (!workspaceId) throw new Error('Missing Bailian Workspace ID')
  if (!/^[a-zA-Z0-9-]+$/.test(workspaceId)) {
    throw new Error('Invalid Bailian Workspace ID')
  }

  return {
    ...payload,
    requestId,
    apiKey,
    workspaceId,
    region,
    model: payload.model?.trim() || BAILIAN_ASR_MODEL,
    vocabularyId: payload.vocabularyId?.trim() || '',
    contextText: payload.contextText?.trim().slice(0, 400) || '',
    maxSentenceSilenceMs: Math.max(200, Math.min(6000, Math.round(Number(payload.maxSentenceSilenceMs) || 1300))),
  }
}

const getBailianAsrEndpoint = (payload: ReturnType<typeof normalizeBailianAsrPayload>) =>
  `wss://${payload.workspaceId}.${payload.region}.maas.aliyuncs.com/api-ws/v1/inference`

const normalizeBailianAsrError = (
  rawMessage: unknown,
  payload: ReturnType<typeof normalizeBailianAsrPayload>,
) => {
  const message = String(rawMessage || '百炼语音识别任务失败')
  if (/url error|check url/i.test(message)) {
    return `百炼拒绝了语音服务地址。请确认 API Key、Workspace ID 与地域属于同一业务空间（当前地域：${payload.region}）。服务端原始错误：${message}`
  }
  return message
}

const buildBailianRunTask = (session: BailianAsrSession) => {
  const payload = normalizeBailianAsrPayload(session.payload)
  const parameters: Record<string, unknown> = {
    format: 'pcm',
    sample_rate: 16000,
    semantic_punctuation_enabled: false,
    max_sentence_silence: payload.maxSentenceSilenceMs,
    heartbeat: true,
  }
  if (payload.vocabularyId) {
    parameters.vocabulary_id = payload.vocabularyId
  }

  return {
    header: {
      action: 'run-task',
      task_id: session.taskId,
      streaming: 'duplex',
    },
    payload: {
      task_group: 'audio',
      task: 'asr',
      function: 'recognition',
      model: payload.model,
      parameters,
      input: payload.contextText
        ? {
            context: [{
              role: 'user',
              content: [{ type: 'input_text', text: payload.contextText }],
            }],
          }
        : {},
    },
  }
}

const emitBailianAsrEvent = (session: BailianAsrSession, event: Omit<BailianAsrEvent, 'requestId'>) => {
  if (!session.sender.isDestroyed()) {
    session.sender.send('bailian-asr-event', {
      requestId: session.requestId,
      ...event,
    } satisfies BailianAsrEvent)
  }
}

const flushBailianQueuedAudio = (session: BailianAsrSession) => {
  if (!session.socket || session.socket.readyState !== WebSocket.OPEN || !session.taskStarted) return
  for (const chunk of session.queuedAudio) {
    session.socket.send(chunk)
  }
  session.queuedAudio = []
  session.queuedAudioBytes = 0
}

const closeBailianAsrSession = (session: BailianAsrSession, sendFinish: boolean) => {
  if (sendFinish && session.finishing) return
  const socket = session.socket
  if (sendFinish && socket?.readyState === WebSocket.OPEN && session.taskStarted) {
    session.finishing = true
    socket.send(JSON.stringify({
      header: {
        action: 'finish-task',
        task_id: session.taskId,
        streaming: 'duplex',
      },
      payload: { input: {} },
    }))
    setTimeout(() => {
      if (!session.stopped) {
        closeBailianAsrSession(session, false)
      }
    }, 1500)
    return
  }

  session.stopped = true
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer)
    session.reconnectTimer = null
  }
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.close()
  } else if (socket?.readyState === WebSocket.CONNECTING) {
    socket.terminate()
  }
  activeBailianAsrSessions.delete(session.requestId)
}

const connectBailianAsrSession = (session: BailianAsrSession) => {
  if (session.stopped || session.finishing || session.sender.isDestroyed()) return

  const payload = normalizeBailianAsrPayload(session.payload)
  session.taskId = randomUUID().replace(/-/g, '')
  session.taskStarted = false
  emitBailianAsrEvent(session, {
    type: session.reconnectAttempts > 0 ? 'reconnecting' : 'connecting',
    attempt: session.reconnectAttempts,
  })

  const socket = new WebSocket(getBailianAsrEndpoint(payload), {
    headers: {
      Authorization: `Bearer ${payload.apiKey}`,
      'X-DashScope-WorkSpace': payload.workspaceId,
      'User-Agent': `Hearcue/${app.getVersion()}`,
    },
    handshakeTimeout: 10_000,
  })
  session.socket = socket
  let socketError = ''

  socket.on('open', () => {
    if (session.stopped || session.finishing || socket !== session.socket) return
    socket.send(JSON.stringify(buildBailianRunTask(session)))
  })

  socket.on('message', (raw: RawData, isBinary: boolean) => {
    if (isBinary || session.stopped || socket !== session.socket) return
    try {
      const response = JSON.parse(raw.toString())
      const eventName = String(response?.header?.event || '')
      if (eventName === 'task-started') {
        session.taskStarted = true
        session.reconnectAttempts = 0
        emitBailianAsrEvent(session, { type: 'ready' })
        flushBailianQueuedAudio(session)
        return
      }
      if (eventName === 'result-generated') {
        const sentence = response?.payload?.output?.sentence
        if (sentence?.heartbeat) return
        const text = String(sentence?.text || '').trim()
        if (!text) return
        emitBailianAsrEvent(session, {
          type: 'result',
          text,
          isFinal: Boolean(sentence?.sentence_end),
          sentenceId: sentence?.sentence_id == null ? undefined : Number(sentence.sentence_id),
          usageDuration: Number(response?.payload?.usage?.duration || 0),
        })
        return
      }
      if (eventName === 'task-finished') {
        emitBailianAsrEvent(session, { type: 'finished' })
        closeBailianAsrSession(session, false)
        return
      }
      if (eventName === 'task-failed') {
        const errorMessage = normalizeBailianAsrError(response?.header?.error_message, payload)
        emitBailianAsrEvent(session, {
          type: 'error',
          error: errorMessage,
          errorCode: String(response?.header?.error_code || ''),
        })
        closeBailianAsrSession(session, false)
      }
    } catch (error: any) {
      console.error('Failed to parse Bailian ASR response:', error)
    }
  })

  socket.on('unexpected-response', (_request, response) => {
    socketError = `百炼语音服务握手失败：HTTP ${response.statusCode} ${response.statusMessage || ''}`.trim()
    response.resume()
    socket.terminate()
  })

  socket.on('error', (error) => {
    socketError ||= error?.message || '百炼语音服务连接错误'
  })

  socket.on('close', (code, reason) => {
    if (socket !== session.socket || session.stopped) return
    session.taskStarted = false
    session.socket = null

    if (session.finishing) {
      closeBailianAsrSession(session, false)
      return
    }

    if (session.reconnectAttempts < BAILIAN_ASR_MAX_RECONNECTS) {
      session.reconnectAttempts += 1
      const delayMs = 750 * (2 ** (session.reconnectAttempts - 1))
      emitBailianAsrEvent(session, {
        type: 'reconnecting',
        attempt: session.reconnectAttempts,
        error: socketError || `连接已关闭（${code}${reason.length ? `: ${reason.toString()}` : ''}）`,
      })
      session.reconnectTimer = setTimeout(() => {
        session.reconnectTimer = null
        connectBailianAsrSession(session)
      }, delayMs)
      return
    }

    emitBailianAsrEvent(session, {
      type: 'error',
      error: socketError || `百炼语音服务连接已断开（${code}）`,
    })
    closeBailianAsrSession(session, false)
  })
}

const testBailianAsrConnection = async (rawPayload: BailianAsrStartRequest) => {
  const payload = normalizeBailianAsrPayload(rawPayload)
  const taskId = randomUUID().replace(/-/g, '')

  return await new Promise<{ ok: boolean; detail?: string; error?: string }>((resolve) => {
    let settled = false
    const socket = new WebSocket(getBailianAsrEndpoint(payload), {
      headers: {
        Authorization: `Bearer ${payload.apiKey}`,
        'X-DashScope-WorkSpace': payload.workspaceId,
        'User-Agent': `Hearcue/${app.getVersion()}`,
      },
      handshakeTimeout: 10_000,
    })
    const finish = (result: { ok: boolean; detail?: string; error?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close()
      }
      resolve(result)
    }
    const timeout = setTimeout(() => {
      finish({ ok: false, error: '百炼语音服务连接测试超时' })
    }, 12_000)

    socket.on('open', () => {
      const testSession: BailianAsrSession = {
        requestId: payload.requestId,
        ownerId: 0,
        sender: null as unknown as Electron.WebContents,
        payload,
        socket,
        taskId,
        taskStarted: false,
        stopped: false,
        finishing: false,
        reconnectAttempts: 0,
        reconnectTimer: null,
        queuedAudio: [],
        queuedAudioBytes: 0,
      }
      socket.send(JSON.stringify(buildBailianRunTask(testSession)))
    })
    socket.on('message', (raw: RawData, isBinary: boolean) => {
      if (isBinary) return
      try {
        const response = JSON.parse(raw.toString())
        const eventName = String(response?.header?.event || '')
        if (eventName === 'task-started') {
          socket.send(JSON.stringify({
            header: {
              action: 'finish-task',
              task_id: taskId,
              streaming: 'duplex',
            },
            payload: { input: {} },
          }))
          finish({ ok: true, detail: '百炼 Fun-ASR 连接成功，任务已正常启动' })
        } else if (eventName === 'task-failed') {
          finish({ ok: false, error: normalizeBailianAsrError(response?.header?.error_message, payload) })
        }
      } catch {
        // Wait for a valid task event.
      }
    })
    socket.on('unexpected-response', (_request, response) => {
      response.resume()
      finish({ ok: false, error: `百炼语音服务握手失败：HTTP ${response.statusCode} ${response.statusMessage || ''}`.trim() })
    })
    socket.on('error', (error) => {
      finish({ ok: false, error: error?.message || '百炼语音服务连接错误' })
    })
  })
}

function protectWindowFromCapture(targetWindow: BrowserWindow) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return

  try {
    targetWindow.setContentProtection(true)
    // Electron 29 has no status getter; record the request, not capture success.
    void appendAiDebugEvent({
      type: 'window-capture-protection',
      platform: process.platform,
      requested: true,
    }).catch((error) => console.error('Failed to log capture protection:', error))
  } catch (error) {
    console.error('Failed to enable window capture protection:', error)
    void appendAiDebugEvent({
      type: 'window-capture-protection-error',
      platform: process.platform,
      error: error instanceof Error ? error.message : String(error),
    }).catch((logError) => console.error('Failed to log capture protection:', logError))
  }
}

function createWindow() {
  overlayModeActive = false
  homeWindow = undefined
  win = new BrowserWindow({
    title: build.productName,
    width: 1200,
    height: 800,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#06111d',
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  })
  win.setMenu(null)
  win.setMenuBarVisibility(false)
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url).catch(() => console.warn('无法打开外部链接'))
    }
    return { action: 'deny' }
  })

  // Apply protection before the first visible frame, in both window modes.
  protectWindowFromCapture(win)
  const createdWindow = win
  createdWindow.once('ready-to-show', () => {
    if (!createdWindow.isDestroyed()) createdWindow.show()
  })

  if (url) {
    win.loadURL(url)
    // win.webContents.openDevTools()
  } else {
    win.loadFile(indexHtml)
  }

  win.webContents.on('render-process-gone', (_event, details) => {
    appendAiDebugEvent({
      type: 'renderer-process-gone',
      reason: details.reason,
      exitCode: details.exitCode,
    }).catch((error) => {
      console.error('Failed to write renderer crash log:', error)
    })
  })

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    appendAiDebugEvent({
      type: 'renderer-did-fail-load',
      errorCode,
      errorDescription,
      validatedURL,
    }).catch((error) => {
      console.error('Failed to write renderer load failure log:', error)
    })
  })

  createdWindow.once('closed', () => {
    unregisterOverlayShortcuts()
    for (const controller of activeStreamControllers.values()) controller.abort()
    activeStreamControllers.clear()
    closeAllLocalAsrSessions()
    for (const session of activeBailianAsrSessions.values()) closeBailianAsrSession(session, false)
    if (win === createdWindow) win = null
  })
}

function registerWindowIpc() {
  ipcMain.handle('get-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: 1280, height: 720 },
    })

    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      thumbnail: source.thumbnail.toDataURL(),
    }))
  })

  ipcMain.handle('get-visual-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 0, height: 0 },
    })

    return sources.map((source) => ({
      id: source.id,
      name: source.name,
    }))
  })

  ipcMain.handle('capture-visual-source', async (_event, payload: VisualCaptureRequest) => {
    const requestedSourceId = payload?.sourceId?.trim()
    try {
      return await withSelfWindowExcludedFromCapture(async (selfWindowHidden) => {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 2560, height: 1440 },
        })
        const source = requestedSourceId ? sources.find(item => item.id === requestedSourceId) : sources[0]

        if (!source) {
          const reason = requestedSourceId ? '所选屏幕或窗口已不可用，请刷新来源并重新选择' : '未发现可截取的屏幕或窗口'
          await logCaptureFailure({
            reason,
            requestedSourceId,
          })
          return { ok: false, error: reason }
        }
        if (source.thumbnail.isEmpty()) {
          await logCaptureFailure({
            reason: 'Selected source has no capturable image',
            requestedSourceId,
            sourceId: source.id,
            sourceName: source.name,
            selfWindowHidden,
          })
          return { ok: false, error: 'Selected source has no capturable image' }
        }

        const captureId = createLogId('capture')
        const imageBuffer = source.thumbnail.toJPEG(90)
        const imageSize = source.thumbnail.getSize()
        let captureLog: Awaited<ReturnType<typeof saveCaptureDebugLog>>

        try {
          captureLog = await saveCaptureDebugLog({
            captureId,
            sourceId: source.id,
            sourceName: source.name,
            imageBuffer,
            imageSize,
            selfWindowHidden,
          })
        } catch (error: any) {
          console.error('Failed to save capture log:', error)
          await logCaptureFailure({
            reason: error?.message || 'Failed to save capture log',
            requestedSourceId,
            sourceId: source.id,
            sourceName: source.name,
            captureId,
            selfWindowHidden,
          })
          return {
            ok: false,
            error: `Screenshot was captured, but debug log save failed: ${error?.message || 'unknown error'}`,
          }
        }

        return {
          ok: true,
          sourceId: source.id,
          sourceName: source.name,
          dataUrl: `data:image/jpeg;base64,${imageBuffer.toString('base64')}`,
          captureId,
          imagePath: captureLog.imagePath,
          imageSizeBytes: imageBuffer.byteLength,
          captureMetadataPath: captureLog.metadataPath,
          selfWindowHidden,
        }
      })
    } catch (error: any) {
      await logCaptureFailure({
        reason: error?.message || 'Unknown screenshot capture error',
        requestedSourceId,
      })
      return {
        ok: false,
        error: error?.message || 'Unknown screenshot capture error',
      }
    }
  })

  ipcMain.handle('get-clipboard-text', () => clipboard.readText())

  ipcMain.handle('log-ai-interaction', async (_event, payload: AiInteractionLogRequest) => {
    try {
      return await writeAiInteractionLog(payload || {})
    } catch (error: any) {
      console.error('Failed to write AI interaction log:', error)
      return {
        ok: false,
        error: error?.message || 'Failed to write AI interaction log',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('get-ai-debug-log-root', () => getAiDebugLogRoot())

  ipcMain.handle('list-ai-interactions', async (_event, payload: AiInteractionListRequest) => {
    try {
      return await listAiInteractionLogs(payload)
    } catch (error: any) {
      return {
        ok: false,
        records: [],
        error: error?.message || 'Failed to list AI interaction logs',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('read-ai-interaction', async (_event, payload: AiInteractionReadRequest) => {
    try {
      return await readAiInteractionLog(payload)
    } catch (error: any) {
      return {
        ok: false,
        error: error?.message || 'Failed to read AI interaction log',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('update-ai-session-name', async (_event, payload: AiSessionNameUpdateRequest) => {
    try {
      return await updateAiSessionName(payload)
    } catch (error: any) {
      return {
        ok: false,
        error: error?.message || 'Failed to update AI session name',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('export-ai-debug-logs', async () => {
    try {
      return await exportAiDebugLogs()
    } catch (error: any) {
      return {
        ok: false,
        error: error?.message || 'Failed to export AI debug logs',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('clear-ai-debug-logs', async (_event, payload: AiDebugLogClearRequest) => {
    try {
      return await clearAiDebugLogs(payload)
    } catch (error: any) {
      return {
        ok: false,
        error: error?.message || 'Failed to clear AI debug logs',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('check-ai-debug-log-directory', async () => {
    try {
      return await checkAiDebugLogDirectory()
    } catch (error: any) {
      return {
        ok: false,
        error: error?.message || 'Log directory check failed',
        logRoot: getAiDebugLogRoot(),
      }
    }
  })

  ipcMain.handle('fetch-webpage-content', async (_event, payload: WebpageContentRequest) => {
    try {
      const targetUrl = normalizeWebpageUrl(payload?.url || '')
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 15000)

      try {
        const response = await session.defaultSession.fetch(targetUrl, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
            'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Hearcue/${app.getVersion()} Safari/537.36`,
          },
        })

        if (!response.ok) {
          return {
            ok: false,
            status: response.status,
            statusText: response.statusText,
            error: `${response.status} ${response.statusText}`,
          }
        }

        const contentLength = Number(response.headers.get('content-length') || 0)
        if (contentLength > MAX_WEBPAGE_BYTES) {
          return {
            ok: false,
            status: response.status,
            statusText: response.statusText,
            error: 'Page is too large to read safely',
          }
        }

        const contentType = response.headers.get('content-type') || ''
        const raw = await response.arrayBuffer()
        if (raw.byteLength > MAX_WEBPAGE_BYTES) {
          return {
            ok: false,
            status: response.status,
            statusText: response.statusText,
            error: 'Page is too large to read safely',
          }
        }

        const charsetMatch = contentType.match(/charset=([^;\s]+)/i)
        const charset = charsetMatch?.[1]?.trim() || 'utf-8'
        let bodyText = ''
        try {
          bodyText = new TextDecoder(charset).decode(raw)
        } catch {
          bodyText = new TextDecoder('utf-8').decode(raw)
        }

        const isHtml = /html|xml/i.test(contentType) || /<html[\s>]/i.test(bodyText)
        const title = isHtml ? extractTitle(bodyText) : ''
        const content = isHtml
          ? htmlToReadableText(bodyText)
          : bodyText.replace(/\r/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
        const truncated = content.length > MAX_WEBPAGE_TEXT_CHARS

        return {
          ok: true,
          status: response.status,
          statusText: response.statusText,
          url: response.url || targetUrl,
          title,
          content: truncated ? content.slice(0, MAX_WEBPAGE_TEXT_CHARS) : content,
          truncated,
          contentType,
        }
      } finally {
        clearTimeout(timeout)
      }
    } catch (error: any) {
      return {
        ok: false,
        status: 0,
        statusText: 'FetchError',
        error: error?.name === 'AbortError'
          ? 'Webpage fetch timed out'
          : (error?.message || 'Unknown webpage fetch error'),
      }
    }
  })

  ipcMain.handle('get-platform', () => process.platform)

  ipcMain.handle('window-control', (_event, action: 'minimize' | 'maximize' | 'close') => {
    if (!win) return { ok: false, error: 'Window is not available' }
    if (action === 'minimize') {
      win.minimize()
      return { ok: true }
    }
    if (action === 'maximize') {
      if (win.isMaximized()) {
        win.unmaximize()
      } else {
        win.maximize()
      }
      return { ok: true }
    }
    if (action === 'close') {
      win.close()
      return { ok: true }
    }
    return { ok: false, error: 'Unknown window action' }
  })

  ipcMain.handle('get-runtime-info', () => ({
    platform: process.platform,
    isPackaged: app.isPackaged,
    portable: runtimeStorageInfo.portable,
    portableReason: runtimeStorageInfo.reason,
    userDataPath: app.getPath('userData'),
    logRoot: getAiDebugLogRoot(),
    executablePath: process.execPath,
    executableDir: path.dirname(process.execPath),
  }))

  ipcMain.handle('export-local-config', async (_event, payload: ConfigExportRequest) => {
    try {
      return await exportLocalConfig(payload || {})
    } catch (error: any) {
      return { ok: false, error: error?.message || 'Failed to export config' }
    }
  })

  ipcMain.handle('import-local-config', async () => {
    try {
      return await importLocalConfig()
    } catch (error: any) {
      return { ok: false, error: error?.message || 'Failed to import config' }
    }
  })

  ipcMain.handle('fetch-aliyun-token', async (_event, payload: AliyunTokenRequest) => {
    const accessKeyId = payload?.accessKeyId?.trim()
    const accessKeySecret = payload?.accessKeySecret?.trim()

    if (!accessKeyId || !accessKeySecret) {
      return { ok: false, error: 'Missing AccessKey ID or AccessKey Secret' }
    }

    try {
      const client = new RPCClient({
        accessKeyId,
        accessKeySecret,
        endpoint: 'https://nls-meta.cn-shanghai.aliyuncs.com',
        apiVersion: '2019-02-28',
      })
      const result = await client.request('CreateToken', {}, { method: 'POST' })
      const token = result?.Token?.Id
      const expireTime = Number(result?.Token?.ExpireTime || 0)

      if (!token || !Number.isFinite(expireTime) || expireTime <= 0) {
        return { ok: false, error: 'Aliyun token response missing token or expireTime' }
      }

      return {
        ok: true,
        token,
        expireTime,
        requestId: result?.RequestId,
      }
    } catch (error: any) {
      const detail =
        error?.data?.Message ||
        error?.message ||
        error?.code ||
        'Unknown Aliyun token error'
      return { ok: false, error: String(detail) }
    }
  })

  ipcMain.handle('test-bailian-asr-connection', async (_event, payload: BailianAsrStartRequest) => {
    try {
      return await testBailianAsrConnection({
        ...payload,
        requestId: payload?.requestId || randomUUID(),
      })
    } catch (error: any) {
      return { ok: false, error: error?.message || '百炼语音服务连接测试失败' }
    }
  })

  ipcMain.on('bailian-asr-start', (event, rawPayload: BailianAsrStartRequest) => {
    try {
      const payload = normalizeBailianAsrPayload(rawPayload)
      const existing = activeBailianAsrSessions.get(payload.requestId)
      if (existing) {
        closeBailianAsrSession(existing, false)
      }
      const asrSession: BailianAsrSession = {
        requestId: payload.requestId,
        ownerId: event.sender.id,
        sender: event.sender,
        payload,
        socket: null,
        taskId: '',
        taskStarted: false,
        stopped: false,
        finishing: false,
        reconnectAttempts: 0,
        reconnectTimer: null,
        queuedAudio: [],
        queuedAudioBytes: 0,
      }
      activeBailianAsrSessions.set(payload.requestId, asrSession)
      connectBailianAsrSession(asrSession)
    } catch (error: any) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('bailian-asr-event', {
          requestId: rawPayload?.requestId || '',
          type: 'error',
          error: error?.message || '无法启动百炼语音识别',
        } satisfies BailianAsrEvent)
      }
    }
  })

  ipcMain.on('bailian-asr-audio', (event, payload: BailianAsrAudioRequest) => {
    const requestId = payload?.requestId?.trim()
    const asrSession = requestId ? activeBailianAsrSessions.get(requestId) : undefined
    if (!asrSession || asrSession.ownerId !== event.sender.id || asrSession.stopped || asrSession.finishing || !payload?.audio) return

    const view = payload.audio instanceof Uint8Array
      ? payload.audio
      : new Uint8Array(payload.audio)
    const chunk = Buffer.from(view.buffer, view.byteOffset, view.byteLength)

    if (asrSession.socket?.readyState === WebSocket.OPEN && asrSession.taskStarted) {
      asrSession.socket.send(chunk)
      return
    }

    asrSession.queuedAudio.push(Buffer.from(chunk))
    asrSession.queuedAudioBytes += chunk.byteLength
    while (
      asrSession.queuedAudioBytes > BAILIAN_ASR_MAX_QUEUED_AUDIO_BYTES &&
      asrSession.queuedAudio.length > 1
    ) {
      const discarded = asrSession.queuedAudio.shift()
      asrSession.queuedAudioBytes -= discarded?.byteLength || 0
    }
  })

  ipcMain.on('bailian-asr-stop', (event, payload: BailianAsrStopRequest) => {
    const requestId = payload?.requestId?.trim()
    const asrSession = requestId ? activeBailianAsrSessions.get(requestId) : undefined
    if (!asrSession || asrSession.ownerId !== event.sender.id) return
    closeBailianAsrSession(asrSession, true)
  })

  ipcMain.on('toggle-overlay', (event, isOverlay, shortcuts: unknown) => {
    if (!win) return

    if (overlayModeActive === (isOverlay === true)) return
    overlayModeActive = isOverlay === true
    switchWindowLayout(win, overlayModeActive)
    if (overlayModeActive) {
      const unavailable = registerOverlayShortcuts(shortcuts)
      if (unavailable.length) event.sender.send('overlay-shortcut-error', unavailable)
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true)
      win.setOpacity(0.9)
      protectWindowFromCapture(win)
      return
    }

    unregisterOverlayShortcuts()
    win.setAlwaysOnTop(false)
    win.setVisibleOnAllWorkspaces(false)
    win.setOpacity(1.0)
    protectWindowFromCapture(win)
  })

  ipcMain.handle('list-provider-models', async (_event, payload: ProviderModelsRequest) => {
    try {
      return await listProviderModels(payload || {})
    } catch (error: any) {
      return {
        ok: false,
        provider: payload?.provider,
        models: [],
        error: error?.message || 'Failed to list provider models',
      }
    }
  })

  ipcMain.handle('deepseek-asr', async (_event, payload: { apiKey: string; wav: ArrayBuffer }) => {
    try {
      if (!payload?.apiKey?.trim()) throw new Error('请先填写 DeepSeek API Key')
      if (!(payload.wav instanceof ArrayBuffer) || payload.wav.byteLength < 44 || payload.wav.byteLength > 8 * 1024 * 1024) throw new Error('语音文件无效或超过 8 MiB 限制')
      const form = new FormData()
      form.append('file', new Blob([payload.wav], { type: 'audio/wav' }), 'speech.wav')
      const response = await session.defaultSession.fetch('https://api.deepseek.com/v1/tools/asr', {
        method: 'POST', headers: { Authorization: `Bearer ${payload.apiKey.trim()}` }, body: form,
        signal: AbortSignal.timeout(60000),
      })
      if (!response.ok) {
        const labels: Record<number, string> = {
          400: '音频格式无效', 401: 'API Key 无效或已失效', 402: '账户余额不足', 403: '没有语音识别权限',
          413: '音频超过大小限制', 429: '请求过于频繁', 503: '服务繁忙，请稍后重试', 504: '识别超时',
        }
        throw new Error(`DeepSeek 语音识别失败：${labels[response.status] || '服务请求失败'}（HTTP ${response.status}）`)
      }
      const data = await response.json() as { text?: unknown }
      if (typeof data.text !== 'string') throw new Error('DeepSeek 未返回有效的识别文本')
      return { ok: true, text: data.text }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('proxy-llm-request', async (_event, payload: ProxyLLMRequest) => {
    return await requestLLM(payload || ({} as ProxyLLMRequest))
  })

  ipcMain.handle('preconnect-llm-provider', async (_event, payload: LLMPreconnectRequest) => {
    const startedAtMs = Date.now()
    const endpoint = getLLMEndpoint({
      provider: payload?.provider,
      apiKey: '',
      operation: 'chat',
    }, true)

    if (!endpoint) {
      return { ok: false, error: 'Unsupported provider' }
    }

    try {
      const endpointUrl = new URL(endpoint)
      const dnsStartedAtMs = Date.now()
      const resolvePromise = session.defaultSession.resolveHost(endpointUrl.hostname)
        .then(() => Date.now() - dnsStartedAtMs)
        .catch(() => undefined)

      session.defaultSession.preconnect({ url: endpoint, numSockets: 1 })

      let gatewayWarmed = false
      if (payload?.provider === 'siliconflow' && payload.apiKey?.trim()) {
        const modelsEndpoint = getLLMEndpoint({
          provider: 'siliconflow',
          apiKey: '',
          operation: 'models',
        })
        const response = await fetchWithTimeout(modelsEndpoint, {
          method: 'GET',
          headers: getLLMRequestHeaders('siliconflow', payload.apiKey.trim()),
        }, 10000)
        await response.arrayBuffer()
        gatewayWarmed = response.ok

        if (!response.ok) {
          return {
            ok: false,
            endpoint,
            gatewayWarmed,
            durationMs: Date.now() - startedAtMs,
            error: `SiliconFlow gateway warm-up failed: ${response.status} ${response.statusText}`,
          }
        }
      }

      const dnsMs = await resolvePromise
      return {
        ok: true,
        endpoint,
        gatewayWarmed,
        dnsMs,
        durationMs: Date.now() - startedAtMs,
      }
    } catch (error: any) {
      return {
        ok: false,
        endpoint,
        gatewayWarmed: false,
        durationMs: Date.now() - startedAtMs,
        error: error?.message || 'Failed to preconnect model provider',
      }
    }
  })

  ipcMain.handle('warmup-llm-model', async (_event, payload: LLMModelWarmupRequest) => {
    const provider = payload?.provider
    const apiKey = payload?.apiKey?.trim() || ''
    const model = payload?.model?.trim() || ''
    if (provider !== 'siliconflow') {
      return { ok: false, error: 'Strong warm-up is currently only supported for SiliconFlow' }
    }
    if (!apiKey || !model) {
      return { ok: false, error: 'Missing SiliconFlow API key or model' }
    }

    const warmupKey = createHash('sha256')
      .update(`${provider}\u0000${model}\u0000${apiKey}`)
      .digest('hex')
    const activeWarmup = activeModelWarmups.get(warmupKey)
    if (activeWarmup) return await activeWarmup

    const warmupPromise = (async () => {
      const startedAtMs = Date.now()
      const result = await requestLLM({
        provider: 'siliconflow',
        operation: 'chat',
        apiKey,
        method: 'POST',
        body: {
          model,
          messages: [{ role: 'user', content: '请只回复：好' }],
          stream: false,
          max_tokens: 1,
          ...(/(?:^|\/)GLM-5\.2(?:$|[-/])/i.test(model) ? { enable_thinking: false } : {}),
        },
        timeoutMs: 45000,
        retries: 0,
      })
      const durationMs = Date.now() - startedAtMs
      if (result.ok) {
        return { ok: true, cached: false, model, durationMs }
      }
      return {
        ok: false,
        cached: false,
        model,
        durationMs,
        error: result.error || 'SiliconFlow model warm-up failed',
        errorDetail: result.errorDetail,
      }
    })()

    activeModelWarmups.set(warmupKey, warmupPromise)
    try {
      return await warmupPromise
    } finally {
      activeModelWarmups.delete(warmupKey)
    }
  })

  ipcMain.on('proxy-llm-stream', async (event, payload: ProxyLLMStreamRequest) => {
    const sender = event.sender
    const { requestId, apiKey, body } = payload || ({} as ProxyLLMStreamRequest)
    const channel = 'proxy-llm-stream-event'
    const emit = (data: Record<string, unknown>) => {
      if (!sender.isDestroyed()) sender.send(channel, { requestId, ...data })
    }
    const proxyStartedAtMs = Date.now()
    const endpoint = getLLMEndpoint(payload || ({} as ProxyLLMStreamRequest), true)
    const timeoutMs = Math.max(5000, Math.min(Number(payload?.timeoutMs || DEFAULT_LLM_TIMEOUT_MS), 180000))
    const retries = Math.max(0, Math.min(Number(payload?.retries ?? DEFAULT_LLM_RETRIES), 2))

    if (!requestId) {
      emit({ type: 'error', error: normalizeProxyError({ message: 'Missing requestId', provider: payload?.provider, endpoint }) })
      return
    }
    if (!endpoint) {
      emit({ type: 'error', error: normalizeProxyError({ message: 'Unsupported endpoint', provider: payload?.provider, status: 400, statusText: 'Bad Request' }) })
      return
    }
    if (!apiKey || !apiKey.trim()) {
      emit({ type: 'error', error: normalizeProxyError({ message: 'Missing API key', provider: payload?.provider, endpoint, status: 401, statusText: 'Unauthorized' }) })
      return
    }

    let chunksStarted = false
    let lastError: any = null
    let responseHeadersAtMs = 0
    let firstChunkAtMs = 0
    let attempts = 0
    const getStreamTiming = (): LLMStreamTiming => ({
      responseHeadersMs: responseHeadersAtMs ? responseHeadersAtMs - proxyStartedAtMs : undefined,
      firstChunkMs: firstChunkAtMs ? firstChunkAtMs - proxyStartedAtMs : undefined,
      totalMs: Date.now() - proxyStartedAtMs,
      attempts,
    })
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      attempts = attempt + 1
      const controller = new AbortController()
      activeStreamControllers.set(requestId, controller)
      try {
        const response = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: getLLMRequestHeaders(payload.provider, apiKey.trim(), true),
          body: JSON.stringify(body ?? {}),
        }, timeoutMs, controller)

        if (!response.ok) {
          const rawError = await response.text()
          const parsedError = parseJsonSafely(rawError)
          const errorDetail = normalizeProxyError({
            message: String(extractApiErrorMessage(parsedError, rawError, `${response.status} ${response.statusText}`)),
            provider: payload.provider,
            endpoint,
            status: response.status,
            statusText: response.statusText,
            retryable: response.status === 408 || response.status === 429 || response.status >= 500,
          })
          lastError = errorDetail
          if (!errorDetail.retryable || attempt >= retries) {
            emit({ type: 'error', status: response.status, statusText: response.statusText, error: errorDetail })
            return
          }
          await sleep(500 * (attempt + 1))
          if (activeStreamControllers.get(requestId) !== controller || sender.isDestroyed()) return
          continue
        }

        responseHeadersAtMs = Date.now()

        if (!response.body) {
          emit({ type: 'error', error: normalizeProxyError({ message: 'No response body', provider: payload.provider, endpoint, status: response.status, statusText: response.statusText }) })
          return
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder('utf-8')
        while (true) {
          const { done, value } = await reader.read()
          if (value) {
            const isFirstChunk = !firstChunkAtMs
            if (isFirstChunk) firstChunkAtMs = Date.now()
            chunksStarted = true
            emit({
              type: 'chunk',
              chunk: decoder.decode(value, { stream: !done }),
              ...(isFirstChunk ? { timing: getStreamTiming() } : {}),
            })
          }
          if (done) {
            const tail = decoder.decode()
            if (tail) emit({ type: 'chunk', chunk: tail })
            break
          }
        }

        emit({
          type: 'done',
          status: response.status,
          statusText: response.statusText,
          provider: payload.provider,
          providerLabel: getProviderLabel(payload.provider),
          timing: getStreamTiming(),
        })
        return
      } catch (error: any) {
        if (activeStreamControllers.get(requestId) !== controller || sender.isDestroyed()) return
        const causeMessage = error?.cause?.message || error?.cause?.code || ''
        const message = error?.name === 'AbortError'
          ? 'Request canceled or timed out'
          : [error?.message || 'Unknown stream proxy error', causeMessage].filter(Boolean).join(' | ')
        lastError = normalizeProxyError({
          message,
          provider: payload.provider,
          endpoint,
          status: 0,
          statusText: error?.name === 'AbortError' ? 'AbortError' : 'FetchError',
          code: error?.name || error?.code || '',
          retryable: !chunksStarted,
        })
        if (chunksStarted || attempt >= retries) {
          emit({ type: 'error', status: 0, statusText: lastError.statusText, error: lastError })
          return
        }
        await sleep(500 * (attempt + 1))
        if (activeStreamControllers.get(requestId) !== controller || sender.isDestroyed()) return
      } finally {
        if (activeStreamControllers.get(requestId) === controller) {
          activeStreamControllers.delete(requestId)
        }
      }
    }

    emit({ type: 'error', status: 0, statusText: lastError?.statusText || 'FetchError', error: lastError || normalizeProxyError({ message: 'Unknown stream proxy error', provider: payload.provider, endpoint }) })
  })

  ipcMain.on('proxy-llm-stream-cancel', (_event, payload: { requestId?: string }) => {
    const requestId = payload?.requestId
    if (!requestId) return
    const controller = activeStreamControllers.get(requestId)
    if (controller) {
      controller.abort()
      activeStreamControllers.delete(requestId)
    }
  })
}

function unregisterOverlayShortcuts() {
  for (const key of registeredOverlayKeys) globalShortcut.unregister(key)
  registeredOverlayKeys.clear()
}

function registerOverlayShortcuts(shortcuts: unknown) {
  const bindings = validShortcuts(shortcuts) ? shortcuts : defaultShortcuts
  const unavailable: string[] = []
  let lastCaptureKey = 0
  for (const { id } of overlayActions) {
    const key = bindings[id]
    try {
      const registered = globalShortcut.register(key, () => {
        if (id === 'toggle-capture') {
          const now = Date.now()
          const repeated = now - lastCaptureKey < 600
          lastCaptureKey = now
          if (repeated) return
        }
        win?.webContents.send('overlay-shortcut', id)
      })
      if (registered) registeredOverlayKeys.add(key)
      else unavailable.push(key)
    } catch {
      unavailable.push(key)
    }
  }
  return unavailable
}

app.whenReady().then(() => {
  protocol.handle('hearcue-audio', request => playAudio(meetingRoot, request))
  ipcMain.handle('meeting-request', async (event, request) => {
    const result = await meetingStore.request(request)
    if (result.ok && !event.sender.isDestroyed()) {
      if (request.operation === 'begin') event.sender.setBackgroundThrottling(false)
      if (request.operation === 'end') event.sender.setBackgroundThrottling(true)
    }
    return result
  })
  registerLocalAsrIpc()
  registerWindowIpc()
  createWindow()
  app.on('activate', () => {
    if (!win) createWindow()
  })
  writeAppSessionLog('started').catch((error) => {
    console.error('Failed to write app session start log:', error)
  })

  const isMediaPermission = (permission: string) => permission === 'media' || permission === 'display-capture'
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(contents === win?.webContents && isMediaPermission(permission))
  })

  session.defaultSession.setPermissionCheckHandler((contents, permission) => {
    return contents === win?.webContents && isMediaPermission(permission)
  })

  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] })
      .then((sources) => {
        if (!sources.length) {
          callback({})
          return
        }

        if (process.platform === 'win32') {
          callback({ video: sources[0], audio: 'loopback' })
          return
        }

        callback({ video: sources[0] })
      })
      .catch((err) => {
        console.error('Error getting sources for display media:', err)
        callback({})
      })
  })
})

app.on('will-quit', () => {
  closeAllLocalAsrSessions()
  for (const asrSession of activeBailianAsrSessions.values()) {
    closeBailianAsrSession(asrSession, false)
  }
  writeAppSessionLog('ended').catch((error) => {
    console.error('Failed to write app session end log:', error)
  })
  globalShortcut.unregisterAll()
})

app.on('window-all-closed', () => {
  win = null
  if (process.platform !== 'darwin') app.quit()
})

app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
})
