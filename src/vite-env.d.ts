/// <reference types="vite/client" />

type AiInteractionSummary = {
  interactionId: string
  sessionId: string
  sessionStartedAt: string
  sessionName: string
  filePath: string
  status: string
  provider: string
  providerLabel: string
  model: string
  sourceType: string
  sourceLabel: string
  startedAt: string
  endedAt: string
  loggedAt: string
  durationMs?: number
  responseLength?: number
  hasCapture: boolean
  captureId: string
  captureImagePath: string
  inputPreview: string
  responsePreview: string
  errorMessage: string
  modifiedAtMs: number
}

type AiInteractionDetail = Record<string, unknown> & {
  interactionId?: string
  sessionId?: string
  sessionStartedAt?: string
  sessionName?: string
  filePath?: string
  status?: string
  provider?: string
  providerLabel?: string
  model?: string
  sourceType?: string
  sourceLabel?: string
  startedAt?: string
  endedAt?: string
  loggedAt?: string
  durationMs?: number
  responseLength?: number
  captureId?: string
  captureImagePath?: string
  captureDataUrl?: string
  inputText?: string
  promptText?: string
  response?: string
  error?: string | { message?: string; stack?: string }
}

type BailianAsrConnectionPayload = {
  requestId: string
  apiKey: string
  workspaceId: string
  region?: 'cn-beijing' | 'ap-southeast-1'
  model?: string
  maxSentenceSilenceMs?: number
  vocabularyId?: string
  contextText?: string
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

type LocalAsrModelStatus = {
  available: boolean
  modelId: string
  modelDir: string
  source: 'bundled' | 'downloaded' | 'missing'
  missingFiles: string[]
  totalBytes: number
}

type LocalAsrEvent = {
  requestId: string
  type: 'loading' | 'ready' | 'result' | 'finished' | 'error'
  text?: string
  isFinal?: boolean
  error?: string
}

type LocalAsrModelProgress = {
  fileName: string
  downloadedBytes: number
  totalBytes: number
  percent: number
}

interface Window {
  electron: {
    deepseekAsr: (payload: { apiKey: string; wav: ArrayBuffer }) => Promise<{ ok: boolean; text?: string; error?: string }>
    meetingRequest: (payload: import('./lib/meeting-types').MeetingRequest) => Promise<import('./lib/meeting-types').MeetingResult>
    getSources: () => Promise<any[]>
    getVisualSources: () => Promise<Array<{ id: string; name: string }>>
    captureVisualSource: (payload: { sourceId?: string | null }) => Promise<{
      ok: boolean
      sourceId?: string
      sourceName?: string
      dataUrl?: string
      captureId?: string
      imagePath?: string
      imageSizeBytes?: number
      captureMetadataPath?: string
      selfWindowHidden?: boolean
      logWarning?: string
      error?: string
    }>
    getClipboardText: () => Promise<string>
    logAiInteraction: (payload: Record<string, unknown>) => Promise<{
      ok: boolean
      interactionId?: string
      filePath?: string
      logRoot?: string
      error?: string
    }>
    getAiDebugLogRoot: () => Promise<string>
    listAiInteractions: (payload?: { limit?: number; query?: string; dateFrom?: string; dateTo?: string }) => Promise<{
      ok: boolean
      records: AiInteractionSummary[]
      total?: number
      logRoot?: string
      error?: string
    }>
    readAiInteraction: (payload: { interactionId: string }) => Promise<{
      ok: boolean
      record?: AiInteractionDetail
      logRoot?: string
      error?: string
    }>
    updateAiSessionName: (payload: { sessionId: string; name: string }) => Promise<{
      ok: boolean
      sessionId?: string
      name?: string
      filePath?: string
      logRoot?: string
      error?: string
    }>
    fetchWebpageContent: (payload: { url?: string | null }) => Promise<{
      ok: boolean
      status?: number
      statusText?: string
      url?: string
      title?: string
      content?: string
      truncated?: boolean
      contentType?: string
      error?: string
    }>
    getPlatform: () => Promise<string>
    getRuntimeInfo: () => Promise<{
      platform: string
      isPackaged: boolean
      portable: boolean
      portableReason: string
      userDataPath: string
      logRoot: string
      executablePath: string
      executableDir: string
    }>
    exportLocalConfig: (payload: { config: Record<string, unknown> }) => Promise<{
      ok: boolean
      filePath?: string
      canceled?: boolean
      error?: string
    }>
    importLocalConfig: () => Promise<{
      ok: boolean
      filePath?: string
      config?: Record<string, unknown>
      canceled?: boolean
      error?: string
    }>
    listProviderModels: (payload: { provider: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; apiKey?: string; limit?: number }) => Promise<{
      ok: boolean
      provider?: string
      models: string[]
      source?: string
      warning?: string
      error?: string
      errorDetail?: {
        message?: string
        status?: number
        statusText?: string
        code?: string
        retryable?: boolean
      }
    }>
    fetchAliyunToken: (payload: { accessKeyId: string; accessKeySecret: string }) => Promise<{
      ok: boolean
      token?: string
      expireTime?: number
      requestId?: string
      error?: string
    }>
    testBailianAsrConnection: (payload: BailianAsrConnectionPayload) => Promise<{
      ok: boolean
      detail?: string
      error?: string
    }>
    startBailianAsr: (payload: BailianAsrConnectionPayload) => void
    sendBailianAsrAudio: (payload: { requestId: string; audio: ArrayBuffer }) => void
    stopBailianAsr: (payload: { requestId: string }) => void
    onBailianAsrEvent: (handler: (event: BailianAsrEvent) => void) => () => void
    getLocalAsrModelStatus: () => Promise<LocalAsrModelStatus>
    downloadLocalAsrModel: () => Promise<{
      ok: boolean
      status?: LocalAsrModelStatus
      error?: string
    }>
    testLocalAsr: (payload?: { endpointSilenceMs?: number }) => Promise<{
      ok: boolean
      status?: LocalAsrModelStatus
      detail?: string
      error?: string
    }>
    startLocalAsr: (payload: { requestId: string; endpointSilenceMs?: number }) => Promise<{
      ok: boolean
      modelId?: string
      error?: string
    }>
    sendLocalAsrAudio: (payload: { requestId: string; audio: ArrayBuffer }) => void
    stopLocalAsr: (payload: { requestId: string }) => Promise<{ ok: boolean; error?: string }>
    onLocalAsrEvent: (handler: (event: LocalAsrEvent) => void) => () => void
    onLocalAsrModelProgress: (handler: (event: LocalAsrModelProgress) => void) => () => void
    exportAiDebugLogs: () => Promise<{
      ok: boolean
      exportPath?: string
      logRoot?: string
      canceled?: boolean
      error?: string
    }>
    clearAiDebugLogs: (payload?: { scope?: 'all' }) => Promise<{
      ok: boolean
      logRoot?: string
      error?: string
    }>
    checkAiDebugLogDirectory: () => Promise<{
      ok: boolean
      logRoot?: string
      error?: string
    }>
    windowControl: (action: 'minimize' | 'maximize' | 'close') => Promise<{
      ok: boolean
      error?: string
    }>
    toggleOverlay: (isOverlay: boolean, shortcuts: import('./lib/overlay-settings').OverlayShortcuts) => void
    onOverlayShortcutError: (handler: (keys: string[]) => void) => () => void
    proxyLLMRequest: (payload: { provider?: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; operation?: 'chat' | 'models'; endpoint?: string; apiKey: string; method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number; retries?: number }) => Promise<{
      ok: boolean
      status: number
      statusText: string
      data?: any
      raw?: string
      error?: string
      errorDetail?: {
        message?: string
        status?: number
        statusText?: string
        code?: string
        retryable?: boolean
      }
    }>
    preconnectLLMProvider: (payload: { provider: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; apiKey?: string; model?: string }) => Promise<{
      ok: boolean
      endpoint?: string
      gatewayWarmed?: boolean
      dnsMs?: number
      durationMs?: number
      error?: string
    }>
    warmupLLMModel: (payload: { provider: 'siliconflow'; apiKey: string; model: string }) => Promise<{
      ok: boolean
      cached?: boolean
      model?: string
      durationMs?: number
      error?: string
      errorDetail?: {
        message?: string
        status?: number
        statusText?: string
        code?: string
        retryable?: boolean
      }
    }>
    proxyLLMStreamStart: (payload: { requestId: string; provider: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; apiKey: string; body: unknown; timeoutMs?: number; retries?: number }) => void
    proxyLLMStreamCancel: (payload: { requestId: string }) => void
    onProxyLLMStreamEvent: (handler: (event: {
      requestId: string
      type: 'chunk' | 'done' | 'error'
      chunk?: string
      status?: number
      statusText?: string
      timing?: {
        responseHeadersMs?: number
        firstChunkMs?: number
        totalMs?: number
        attempts?: number
      }
      error?: string | {
        message?: string
        status?: number
        statusText?: string
        code?: string
        retryable?: boolean
      }
    }) => void) => () => void
    onOverlayShortcut: (handler: (action: import('./lib/overlay-settings').OverlayAction) => void) => () => void
  }
}
