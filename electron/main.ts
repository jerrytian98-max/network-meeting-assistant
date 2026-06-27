import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, session } from 'electron'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { appendFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

let win: BrowserWindow | null = null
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

type LLMProvider = 'minimax' | 'openai'

type ProviderModelsRequest = {
  provider?: LLMProvider
  apiKey?: string
  limit?: number
}

type AliyunTokenRequest = {
  accessKeyId: string
  accessKeySecret: string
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
const activeStreamControllers = new Map<string, AbortController>()
const OVERLAY_SHORTCUTS = [
  { accelerator: 'F1', action: 'screen-answer' },
  { accelerator: 'F3', action: 'smart-webpage' },
  { accelerator: 'F4', action: 'exit-overlay' },
] as const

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

const getProviderLabel = (provider?: LLMProvider) =>
  provider === 'openai' ? 'OpenAI' : 'MiniMax'

const getLLMEndpoint = (payload: ProxyLLMRequest, streamOnly = false) => {
  const provider = payload.provider
  const operation = payload.operation || 'chat'

  if (provider) {
    if (operation === 'models') {
      if (provider === 'openai') return 'https://api.openai.com/v1/models'
      return 'https://api.minimax.chat/v1/models'
    }
    if (provider === 'openai') return 'https://api.openai.com/v1/chat/completions'
    return 'https://api.minimax.chat/v1/text/chatcompletion_v2'
  }

  const endpoint = payload.endpoint || ''
  const allowed = streamOnly
    ? [
      'https://api.minimax.chat/v1/text/chatcompletion_v2',
      'https://api.openai.com/v1/chat/completions',
    ]
    : [
      'https://api.minimax.chat/v1/text/chatcompletion_v2',
      'https://api.minimax.chat/v1/models',
      'https://api.openai.com/v1/chat/completions',
      'https://api.openai.com/v1/models',
    ]

  return allowed.includes(endpoint) ? endpoint : ''
}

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
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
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
      'User-Agent': 'Mozilla/5.0 NetworkMeetingAssistant/1.0',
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

  return { ok: false, provider, models: [], error: 'Unsupported provider' }
}

const exportLocalConfig = async (payload: ConfigExportRequest) => {
  const result = await dialog.showSaveDialog(win || undefined, {
    title: '导出网络会议助手本地配置',
    defaultPath: `meeting-assistant-config-${safeFilePart(new Date().toISOString())}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true, error: 'Export canceled' }
  }

  const data = {
    version: 1,
    app: 'network-meeting-assistant',
    exportedAt: new Date().toISOString(),
    config: payload.config || {},
  }
  await writeFile(result.filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return { ok: true, filePath: result.filePath }
}

const importLocalConfig = async () => {
  const result = await dialog.showOpenDialog(win || undefined, {
    title: '导入网络会议助手本地配置',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || !result.filePaths[0]) {
    return { ok: false, canceled: true, error: 'Import canceled' }
  }

  const raw = await readFile(result.filePaths[0], 'utf8')
  const parsed = JSON.parse(raw)
  const config = parsed?.config && typeof parsed.config === 'object' ? parsed.config : parsed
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
  const result = await dialog.showOpenDialog(win || undefined, {
    title: '选择日志导出目录',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || !result.filePaths[0]) {
    return { ok: false, canceled: true, error: 'Export canceled', logRoot: root }
  }

  const targetDir = path.join(result.filePaths[0], `meeting-assistant-ai-debug-logs-${safeFilePart(new Date().toISOString())}`)
  await cp(root, targetDir, { recursive: true, force: true })
  return { ok: true, exportPath: targetDir, logRoot: root }
}

const clearAiDebugLogs = async (_payload?: AiDebugLogClearRequest) => {
  const root = getAiDebugLogRoot()
  await rm(root, { recursive: true, force: true })
  await ensureAiDebugLogDirs()
  await writeAppSessionLog('started')
  return { ok: true, logRoot: root }
}

function createWindow() {
  win = new BrowserWindow({
    title: '网络会议助手',
    width: 1200,
    height: 800,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
    },
  })
  win.setMenu(null)
  win.setMenuBarVisibility(false)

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
        const source = sources.find((item) => item.id === requestedSourceId) || sources[0]

        if (!source) {
          await logCaptureFailure({
            reason: 'No screen or window source found',
            requestedSourceId,
          })
          return { ok: false, error: 'No screen or window source found' }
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
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) NetworkMeetingAssistant/1.0 Safari/537.36',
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

  ipcMain.on('toggle-overlay', (_event, isOverlay) => {
    if (!win) return

    if (isOverlay) {
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true)
      win.setOpacity(0.9)
      return
    }

    win.setAlwaysOnTop(false)
    win.setVisibleOnAllWorkspaces(false)
    win.setOpacity(1.0)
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

  ipcMain.handle('proxy-llm-request', async (_event, payload: ProxyLLMRequest) => {
    return await requestLLM(payload || ({} as ProxyLLMRequest))
  })

  ipcMain.on('proxy-llm-stream', async (event, payload: ProxyLLMStreamRequest) => {
    const sender = event.sender
    const { requestId, apiKey, body } = payload || ({} as ProxyLLMStreamRequest)
    const channel = 'proxy-llm-stream-event'
    const emit = (data: Record<string, unknown>) => sender.send(channel, { requestId, ...data })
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
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController()
      activeStreamControllers.set(requestId, controller)
      try {
        const response = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey.trim()}`,
          },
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
          continue
        }

        if (!response.body) {
          emit({ type: 'error', error: normalizeProxyError({ message: 'No response body', provider: payload.provider, endpoint, status: response.status, statusText: response.statusText }) })
          return
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder('utf-8')
        while (true) {
          const { done, value } = await reader.read()
          if (value) {
            chunksStarted = true
            emit({ type: 'chunk', chunk: decoder.decode(value, { stream: !done }) })
          }
          if (done) {
            const tail = decoder.decode()
            if (tail) emit({ type: 'chunk', chunk: tail })
            break
          }
        }

        emit({ type: 'done', status: response.status, statusText: response.statusText, provider: payload.provider, providerLabel: getProviderLabel(payload.provider) })
        return
      } catch (error: any) {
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

function registerOverlayShortcuts() {
  for (const shortcut of OVERLAY_SHORTCUTS) {
    globalShortcut.register(shortcut.accelerator, () => {
      win?.webContents.send('overlay-shortcut', shortcut.action)
    })
  }
}

app.whenReady().then(() => {
  createWindow()
  registerOverlayShortcuts()
  writeAppSessionLog('started').catch((error) => {
    console.error('Failed to write app session start log:', error)
  })

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'display-capture') {
      callback(true)
      return
    }

    callback(false)
  })

  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    if (permission === 'media' || permission === 'display-capture') {
      return true
    }
    return false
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
