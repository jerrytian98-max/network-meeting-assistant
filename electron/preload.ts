import { ipcRenderer, contextBridge } from 'electron'
import type { MeetingRequest } from '../src/lib/meeting-types'
import type { OverlayAction, OverlayShortcuts } from '../src/lib/overlay-settings'

// ----------------------------------------------------------------------

const api = {
  deepseekAsr: (payload: { apiKey: string; wav: ArrayBuffer }) => ipcRenderer.invoke('deepseek-asr', payload),
  meetingRequest: (payload: MeetingRequest) => ipcRenderer.invoke('meeting-request', payload),
  getSources: () => ipcRenderer.invoke('get-sources'),
  getVisualSources: () => ipcRenderer.invoke('get-visual-sources'),
  captureVisualSource: (payload: { sourceId?: string | null }) =>
    ipcRenderer.invoke('capture-visual-source', payload),
  getClipboardText: () => ipcRenderer.invoke('get-clipboard-text'),
  logAiInteraction: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('log-ai-interaction', payload),
  getAiDebugLogRoot: () => ipcRenderer.invoke('get-ai-debug-log-root'),
  listAiInteractions: (payload?: { limit?: number; query?: string; dateFrom?: string; dateTo?: string }) =>
    ipcRenderer.invoke('list-ai-interactions', payload),
  readAiInteraction: (payload: { interactionId: string }) =>
    ipcRenderer.invoke('read-ai-interaction', payload),
  updateAiSessionName: (payload: { sessionId: string; name: string }) =>
    ipcRenderer.invoke('update-ai-session-name', payload),
  fetchWebpageContent: (payload: { url?: string | null }) =>
    ipcRenderer.invoke('fetch-webpage-content', payload),
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  getRuntimeInfo: () => ipcRenderer.invoke('get-runtime-info'),
  exportLocalConfig: (payload: { config: Record<string, unknown> }) =>
    ipcRenderer.invoke('export-local-config', payload),
  importLocalConfig: () => ipcRenderer.invoke('import-local-config'),
  listProviderModels: (payload: { provider: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; apiKey?: string; limit?: number }) =>
    ipcRenderer.invoke('list-provider-models', payload),
  fetchAliyunToken: (payload: { accessKeyId: string; accessKeySecret: string }) =>
    ipcRenderer.invoke('fetch-aliyun-token', payload),
  testBailianAsrConnection: (payload: { requestId: string; apiKey: string; workspaceId: string; region?: 'cn-beijing' | 'ap-southeast-1'; model?: string; maxSentenceSilenceMs?: number; vocabularyId?: string; contextText?: string }) =>
    ipcRenderer.invoke('test-bailian-asr-connection', payload),
  startBailianAsr: (payload: { requestId: string; apiKey: string; workspaceId: string; region?: 'cn-beijing' | 'ap-southeast-1'; model?: string; maxSentenceSilenceMs?: number; vocabularyId?: string; contextText?: string }) =>
    ipcRenderer.send('bailian-asr-start', payload),
  sendBailianAsrAudio: (payload: { requestId: string; audio: ArrayBuffer }) =>
    ipcRenderer.send('bailian-asr-audio', payload),
  stopBailianAsr: (payload: { requestId: string }) =>
    ipcRenderer.send('bailian-asr-stop', payload),
  onBailianAsrEvent: (handler: (event: any) => void) => {
    const listener = (_event: unknown, data: any) => handler(data)
    ipcRenderer.on('bailian-asr-event', listener)
    return () => ipcRenderer.removeListener('bailian-asr-event', listener)
  },
  getLocalAsrModelStatus: () => ipcRenderer.invoke('local-asr-model-status'),
  downloadLocalAsrModel: () => ipcRenderer.invoke('local-asr-model-download'),
  testLocalAsr: (payload?: { endpointSilenceMs?: number }) =>
    ipcRenderer.invoke('local-asr-test', payload),
  startLocalAsr: (payload: { requestId: string; endpointSilenceMs?: number }) =>
    ipcRenderer.invoke('local-asr-start', payload),
  sendLocalAsrAudio: (payload: { requestId: string; audio: ArrayBuffer }) =>
    ipcRenderer.send('local-asr-audio', payload),
  stopLocalAsr: (payload: { requestId: string }) =>
    ipcRenderer.invoke('local-asr-stop', payload),
  onLocalAsrEvent: (handler: (event: any) => void) => {
    const listener = (_event: unknown, data: any) => handler(data)
    ipcRenderer.on('local-asr-event', listener)
    return () => ipcRenderer.removeListener('local-asr-event', listener)
  },
  onLocalAsrModelProgress: (handler: (event: any) => void) => {
    const listener = (_event: unknown, data: any) => handler(data)
    ipcRenderer.on('local-asr-model-progress', listener)
    return () => ipcRenderer.removeListener('local-asr-model-progress', listener)
  },
  exportAiDebugLogs: () => ipcRenderer.invoke('export-ai-debug-logs'),
  clearAiDebugLogs: (payload?: { scope?: 'all' }) =>
    ipcRenderer.invoke('clear-ai-debug-logs', payload),
  checkAiDebugLogDirectory: () => ipcRenderer.invoke('check-ai-debug-log-directory'),
  windowControl: (action: 'minimize' | 'maximize' | 'close') =>
    ipcRenderer.invoke('window-control', action),
  toggleOverlay: (isOverlay: boolean, shortcuts: OverlayShortcuts) => ipcRenderer.send('toggle-overlay', isOverlay, shortcuts),
  onOverlayShortcutError: (handler: (keys: string[]) => void) => {
    const listener = (_event: unknown, keys: string[]) => handler(keys)
    ipcRenderer.on('overlay-shortcut-error', listener)
    return () => ipcRenderer.removeListener('overlay-shortcut-error', listener)
  },
  proxyLLMRequest: (payload: { provider?: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; operation?: 'chat' | 'models'; endpoint?: string; apiKey: string; method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number; retries?: number }) =>
    ipcRenderer.invoke('proxy-llm-request', payload),
  preconnectLLMProvider: (payload: { provider: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; apiKey?: string; model?: string }) =>
    ipcRenderer.invoke('preconnect-llm-provider', payload),
  warmupLLMModel: (payload: { provider: 'siliconflow'; apiKey: string; model: string }) =>
    ipcRenderer.invoke('warmup-llm-model', payload),
  proxyLLMStreamStart: (payload: { requestId: string; provider: 'minimax' | 'openai' | 'openrouter' | 'siliconflow' | 'deepseek' | 'zhipu'; apiKey: string; body: unknown; timeoutMs?: number; retries?: number }) =>
    ipcRenderer.send('proxy-llm-stream', payload),
  proxyLLMStreamCancel: (payload: { requestId: string }) =>
    ipcRenderer.send('proxy-llm-stream-cancel', payload),
  onProxyLLMStreamEvent: (handler: (event: any) => void) => {
    const listener = (_event: unknown, data: any) => handler(data)
    ipcRenderer.on('proxy-llm-stream-event', listener)
    return () => ipcRenderer.removeListener('proxy-llm-stream-event', listener)
  },
  onOverlayShortcut: (handler: (action: OverlayAction) => void) => {
    const listener = (_event: unknown, action: any) => handler(action)
    ipcRenderer.on('overlay-shortcut', listener)
    return () => ipcRenderer.removeListener('overlay-shortcut', listener)
  },
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = api
}
