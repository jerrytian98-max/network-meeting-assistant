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

interface Window {
  electron: {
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
    listProviderModels: (payload: { provider: 'minimax' | 'openai'; apiKey?: string; limit?: number }) => Promise<{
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
    toggleOverlay: (isOverlay: boolean) => void
    proxyLLMRequest: (payload: { provider?: 'minimax' | 'openai'; operation?: 'chat' | 'models'; endpoint?: string; apiKey: string; method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number; retries?: number }) => Promise<{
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
    proxyLLMStreamStart: (payload: { requestId: string; provider: 'minimax' | 'openai'; apiKey: string; body: unknown; timeoutMs?: number; retries?: number }) => void
    proxyLLMStreamCancel: (payload: { requestId: string }) => void
    onProxyLLMStreamEvent: (handler: (event: {
      requestId: string
      type: 'chunk' | 'done' | 'error'
      chunk?: string
      status?: number
      statusText?: string
      error?: string | {
        message?: string
        status?: number
        statusText?: string
        code?: string
        retryable?: boolean
      }
    }) => void) => () => void
    onOverlayShortcut: (handler: (action: 'screen-answer' | 'smart-webpage' | 'exit-overlay') => void) => () => void
  }
}
