import { app, ipcMain, type WebContents } from 'electron'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const require = createRequire(import.meta.url)

export const LOCAL_ASR_MODEL_ID = 'sherpa-onnx-streaming-paraformer-bilingual-zh-en'
const LOCAL_ASR_DOWNLOAD_BASES = [
  `https://hf-mirror.com/csukuangfj/${LOCAL_ASR_MODEL_ID}/resolve/main`,
  `https://huggingface.co/csukuangfj/${LOCAL_ASR_MODEL_ID}/resolve/main`,
]
const LOCAL_ASR_SAMPLE_RATE = 16000
const LOCAL_ASR_MODEL_FILES = [
  { name: 'encoder.int8.onnx', size: 165_462_184 },
  { name: 'decoder.int8.onnx', size: 71_664_561 },
  { name: 'tokens.txt', size: 75_756 },
] as const
const LOCAL_ASR_TOTAL_BYTES = LOCAL_ASR_MODEL_FILES.reduce((total, file) => total + file.size, 0)

type LocalAsrModelSource = 'bundled' | 'downloaded' | 'missing'

export type LocalAsrModelStatus = {
  available: boolean
  modelId: string
  modelDir: string
  source: LocalAsrModelSource
  missingFiles: string[]
  totalBytes: number
}

type LocalAsrStartRequest = {
  requestId: string
  endpointSilenceMs?: number
}

type LocalAsrAudioRequest = {
  requestId: string
  audio: ArrayBuffer | Uint8Array
}

type LocalAsrStopRequest = {
  requestId: string
}

type LocalAsrEvent = {
  requestId: string
  type: 'loading' | 'ready' | 'result' | 'finished' | 'error'
  text?: string
  isFinal?: boolean
  error?: string
}

type LocalAsrSession = {
  requestId: string
  ownerId: number
  sender: WebContents
  recognizer: any
  stream: any
  lastText: string
  stopped: boolean
}

let ipcRegistered = false
let sherpaModule: any = null
let recognizerCache: {
  modelDir: string
  endpointSilenceMs: number
  recognizer: any
} | null = null
let activeDownload: Promise<LocalAsrModelStatus> | null = null
const activeSessions = new Map<string, LocalAsrSession>()

const getBundledModelDir = () => app.isPackaged
  ? path.join(process.resourcesPath, 'local-asr-model', LOCAL_ASR_MODEL_ID)
  : path.join(app.getAppPath(), 'resources', 'local-asr-model', LOCAL_ASR_MODEL_ID)

const getDownloadedModelDir = () => path.join(app.getPath('userData'), 'models', LOCAL_ASR_MODEL_ID)

const getMissingModelFiles = async (modelDir: string) => {
  const missing: string[] = []
  for (const file of LOCAL_ASR_MODEL_FILES) {
    try {
      const info = await stat(path.join(modelDir, file.name))
      if (!info.isFile() || info.size !== file.size) missing.push(file.name)
    } catch {
      missing.push(file.name)
    }
  }
  return missing
}

export const getLocalAsrModelStatus = async (): Promise<LocalAsrModelStatus> => {
  const candidates: Array<{ dir: string; source: Exclude<LocalAsrModelSource, 'missing'> }> = [
    { dir: getBundledModelDir(), source: 'bundled' },
    { dir: getDownloadedModelDir(), source: 'downloaded' },
  ]

  for (const candidate of candidates) {
    const missingFiles = await getMissingModelFiles(candidate.dir)
    if (missingFiles.length === 0) {
      return {
        available: true,
        modelId: LOCAL_ASR_MODEL_ID,
        modelDir: candidate.dir,
        source: candidate.source,
        missingFiles: [],
        totalBytes: LOCAL_ASR_TOTAL_BYTES,
      }
    }
  }

  return {
    available: false,
    modelId: LOCAL_ASR_MODEL_ID,
    modelDir: getDownloadedModelDir(),
    source: 'missing',
    missingFiles: LOCAL_ASR_MODEL_FILES.map(file => file.name),
    totalBytes: LOCAL_ASR_TOTAL_BYTES,
  }
}

const emitDownloadProgress = (
  sender: WebContents,
  payload: { fileName: string; downloadedBytes: number; totalBytes: number; percent: number },
) => {
  if (!sender.isDestroyed()) sender.send('local-asr-model-progress', payload)
}

const downloadModelFile = async (
  sender: WebContents,
  modelDir: string,
  file: typeof LOCAL_ASR_MODEL_FILES[number],
  completedBytes: number,
) => {
  const targetPath = path.join(modelDir, file.name)
  const partialPath = `${targetPath}.part`
  let lastError: unknown = null

  for (const baseUrl of LOCAL_ASR_DOWNLOAD_BASES) {
    await rm(partialPath, { force: true })
    const controller = new AbortController()
    let timeout = setTimeout(() => controller.abort(), 45_000)
    try {
      const response = await fetch(`${baseUrl}/${file.name}`, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': `Hearcue-LocalASR/${app.getVersion()}` },
      })
      clearTimeout(timeout)
      timeout = setTimeout(() => controller.abort(), 15 * 60 * 1000)
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
      }

      let receivedBytes = 0
      const source = Readable.fromWeb(response.body as any)
      source.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.byteLength
        const downloadedBytes = completedBytes + receivedBytes
        emitDownloadProgress(sender, {
          fileName: file.name,
          downloadedBytes,
          totalBytes: LOCAL_ASR_TOTAL_BYTES,
          percent: Math.min(100, Math.round(downloadedBytes / LOCAL_ASR_TOTAL_BYTES * 100)),
        })
      })
      await pipeline(source, createWriteStream(partialPath))

      const downloaded = await stat(partialPath)
      if (downloaded.size !== file.size) {
        throw new Error(`${file.name} 文件大小不正确：${downloaded.size}/${file.size}`)
      }
      await rm(targetPath, { force: true })
      await rename(partialPath, targetPath)
      clearTimeout(timeout)
      return
    } catch (error) {
      lastError = error
      clearTimeout(timeout)
      await rm(partialPath, { force: true }).catch(() => {})
    }
  }

  throw lastError || new Error(`${file.name} 下载失败`)
}

const downloadLocalAsrModel = async (sender: WebContents) => {
  if (activeDownload) return activeDownload

  activeDownload = (async () => {
    const modelDir = getDownloadedModelDir()
    await mkdir(modelDir, { recursive: true })
    let completedBytes = 0

    for (const file of LOCAL_ASR_MODEL_FILES) {
      const targetPath = path.join(modelDir, file.name)
      let isComplete = false
      try {
        const info = await stat(targetPath)
        isComplete = info.isFile() && info.size === file.size
      } catch {
        isComplete = false
      }

      if (!isComplete) await downloadModelFile(sender, modelDir, file, completedBytes)
      completedBytes += file.size
      emitDownloadProgress(sender, {
        fileName: file.name,
        downloadedBytes: completedBytes,
        totalBytes: LOCAL_ASR_TOTAL_BYTES,
        percent: Math.min(100, Math.round(completedBytes / LOCAL_ASR_TOTAL_BYTES * 100)),
      })
    }

    const status = await getLocalAsrModelStatus()
    if (!status.available) {
      throw new Error(`模型下载完成但校验失败：${status.missingFiles.join(', ')}`)
    }
    recognizerCache = null
    return status
  })().finally(() => {
    activeDownload = null
  })

  return activeDownload
}

const loadSherpaModule = () => {
  if (sherpaModule) return sherpaModule

  if (process.platform === 'darwin') {
    try {
      const platformPackage = `sherpa-onnx-darwin-${process.arch}`
      const libraryDir = path.dirname(require.resolve(`${platformPackage}/package.json`))
      process.env.DYLD_LIBRARY_PATH = [libraryDir, process.env.DYLD_LIBRARY_PATH]
        .filter(Boolean)
        .join(path.delimiter)
    } catch {
      // The package loader below returns the actionable error.
    }
  }

  sherpaModule = require('sherpa-onnx-node')
  return sherpaModule
}

const getLocalRecognizer = async (endpointSilenceMs: number) => {
  const status = await getLocalAsrModelStatus()
  if (!status.available) {
    throw new Error('本地语音模型尚未下载，请先在配置中下载约 230 MB 的本地模型')
  }

  const normalizedSilenceMs = Math.max(300, Math.min(6000, Math.round(endpointSilenceMs || 1200)))
  if (
    recognizerCache &&
    recognizerCache.modelDir === status.modelDir &&
    recognizerCache.endpointSilenceMs === normalizedSilenceMs
  ) {
    return recognizerCache.recognizer
  }

  const sherpa = loadSherpaModule()
  const recognizer = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: LOCAL_ASR_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      paraformer: {
        encoder: path.join(status.modelDir, 'encoder.int8.onnx'),
        decoder: path.join(status.modelDir, 'decoder.int8.onnx'),
      },
      tokens: path.join(status.modelDir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: true,
    rule1MinTrailingSilence: normalizedSilenceMs / 1000,
    rule2MinTrailingSilence: normalizedSilenceMs / 1000,
    rule3MinUtteranceLength: 30,
  })

  recognizerCache = { modelDir: status.modelDir, endpointSilenceMs: normalizedSilenceMs, recognizer }
  return recognizer
}

const emitLocalAsrEvent = (session: LocalAsrSession, event: Omit<LocalAsrEvent, 'requestId'>) => {
  if (!session.sender.isDestroyed()) {
    session.sender.send('local-asr-event', { requestId: session.requestId, ...event } satisfies LocalAsrEvent)
  }
}

const emitLocalResult = (session: LocalAsrSession, isFinal: boolean) => {
  const result = session.recognizer.getResult(session.stream)
  const text = String(result?.text || session.lastText || '').trim()
  if (!text || (!isFinal && text === session.lastText)) return

  session.lastText = text
  emitLocalAsrEvent(session, { type: 'result', text, isFinal })
}

const processLocalAudio = (session: LocalAsrSession, audio: ArrayBuffer | Uint8Array) => {
  const view = audio instanceof Uint8Array ? audio : new Uint8Array(audio)
  const sampleCount = Math.floor(view.byteLength / 2)
  if (sampleCount === 0) return

  const pcm = new Int16Array(view.buffer, view.byteOffset, sampleCount)
  const samples = new Float32Array(sampleCount)
  for (let index = 0; index < sampleCount; index += 1) samples[index] = pcm[index] / 32768

  session.stream.acceptWaveform({ samples, sampleRate: LOCAL_ASR_SAMPLE_RATE })
  while (session.recognizer.isReady(session.stream)) session.recognizer.decode(session.stream)
  emitLocalResult(session, false)

  if (session.recognizer.isEndpoint(session.stream)) {
    emitLocalResult(session, true)
    session.recognizer.reset(session.stream)
    session.lastText = ''
  }
}

const closeLocalAsrSession = (session: LocalAsrSession, emitFinished: boolean) => {
  if (session.stopped) return
  session.stopped = true

  try {
    session.stream.inputFinished()
    while (session.recognizer.isReady(session.stream)) session.recognizer.decode(session.stream)
    emitLocalResult(session, true)
  } catch (error: any) {
    emitLocalAsrEvent(session, { type: 'error', error: error?.message || '本地语音识别结束失败' })
  }

  if (emitFinished) emitLocalAsrEvent(session, { type: 'finished' })
  activeSessions.delete(session.requestId)
}

export const closeAllLocalAsrSessions = () => {
  for (const session of activeSessions.values()) closeLocalAsrSession(session, false)
}

export const registerLocalAsrIpc = () => {
  if (ipcRegistered) return
  ipcRegistered = true

  ipcMain.handle('local-asr-model-status', async () => getLocalAsrModelStatus())

  ipcMain.handle('local-asr-model-download', async (event) => {
    try {
      return { ok: true, status: await downloadLocalAsrModel(event.sender) }
    } catch (error: any) {
      return { ok: false, error: error?.message || '本地语音模型下载失败' }
    }
  })

  ipcMain.handle('local-asr-test', async (_event, payload?: { endpointSilenceMs?: number }) => {
    try {
      const status = await getLocalAsrModelStatus()
      if (!status.available) return { ok: false, status, error: '本地语音模型尚未下载' }
      await getLocalRecognizer(payload?.endpointSilenceMs || 1200)
      return { ok: true, status, detail: '本地 Paraformer 模型加载成功' }
    } catch (error: any) {
      return { ok: false, error: error?.message || '本地语音模型加载失败' }
    }
  })

  ipcMain.handle('local-asr-start', async (event, payload: LocalAsrStartRequest) => {
    const requestId = payload?.requestId?.trim()
    if (!requestId) return { ok: false, error: '缺少本地语音识别 requestId' }

    const existing = activeSessions.get(requestId)
    if (existing) closeLocalAsrSession(existing, false)

    try {
      if (!event.sender.isDestroyed()) {
        event.sender.send('local-asr-event', { requestId, type: 'loading' } satisfies LocalAsrEvent)
      }
      const recognizer = await getLocalRecognizer(payload.endpointSilenceMs || 1200)
      const session: LocalAsrSession = {
        requestId,
        ownerId: event.sender.id,
        sender: event.sender,
        recognizer,
        stream: recognizer.createStream(),
        lastText: '',
        stopped: false,
      }
      activeSessions.set(requestId, session)
      emitLocalAsrEvent(session, { type: 'ready' })
      return { ok: true, modelId: LOCAL_ASR_MODEL_ID }
    } catch (error: any) {
      const message = error?.message || '无法启动本地语音识别'
      if (!event.sender.isDestroyed()) {
        event.sender.send('local-asr-event', { requestId, type: 'error', error: message } satisfies LocalAsrEvent)
      }
      return { ok: false, error: message }
    }
  })

  ipcMain.on('local-asr-audio', (event, payload: LocalAsrAudioRequest) => {
    const requestId = payload?.requestId?.trim()
    const session = requestId ? activeSessions.get(requestId) : undefined
    if (!session || session.ownerId !== event.sender.id || session.stopped || !payload.audio) return

    try {
      processLocalAudio(session, payload.audio)
    } catch (error: any) {
      emitLocalAsrEvent(session, { type: 'error', error: error?.message || '本地语音识别失败' })
      closeLocalAsrSession(session, false)
    }
  })

  ipcMain.handle('local-asr-stop', (event, payload: LocalAsrStopRequest) => {
    const requestId = payload?.requestId?.trim()
    const session = requestId ? activeSessions.get(requestId) : undefined
    if (!session || session.ownerId !== event.sender.id) return { ok: true }
    closeLocalAsrSession(session, true)
    return { ok: true }
  })
}
