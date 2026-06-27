import { ipcRenderer, contextBridge } from 'electron'

// ----------------------------------------------------------------------

const api = {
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
  listProviderModels: (payload: { provider: 'minimax' | 'openai'; apiKey?: string; limit?: number }) =>
    ipcRenderer.invoke('list-provider-models', payload),
  fetchAliyunToken: (payload: { accessKeyId: string; accessKeySecret: string }) =>
    ipcRenderer.invoke('fetch-aliyun-token', payload),
  exportAiDebugLogs: () => ipcRenderer.invoke('export-ai-debug-logs'),
  clearAiDebugLogs: (payload?: { scope?: 'all' }) =>
    ipcRenderer.invoke('clear-ai-debug-logs', payload),
  checkAiDebugLogDirectory: () => ipcRenderer.invoke('check-ai-debug-log-directory'),
  toggleOverlay: (isOverlay: boolean) => ipcRenderer.send('toggle-overlay', isOverlay),
  proxyLLMRequest: (payload: { provider?: 'minimax' | 'openai'; operation?: 'chat' | 'models'; endpoint?: string; apiKey: string; method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number; retries?: number }) =>
    ipcRenderer.invoke('proxy-llm-request', payload),
  proxyLLMStreamStart: (payload: { requestId: string; provider: 'minimax' | 'openai'; apiKey: string; body: unknown; timeoutMs?: number; retries?: number }) =>
    ipcRenderer.send('proxy-llm-stream', payload),
  proxyLLMStreamCancel: (payload: { requestId: string }) =>
    ipcRenderer.send('proxy-llm-stream-cancel', payload),
  onProxyLLMStreamEvent: (handler: (event: any) => void) => {
    const listener = (_event: unknown, data: any) => handler(data)
    ipcRenderer.on('proxy-llm-stream-event', listener)
    return () => ipcRenderer.removeListener('proxy-llm-stream-event', listener)
  },
  onOverlayShortcut: (handler: (action: 'screen-answer' | 'smart-webpage' | 'exit-overlay') => void) => {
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
