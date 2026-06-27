﻿import { useState, useEffect, useRef } from 'react'
import { renderMarkdown } from './lib/markdown'
import { usePersistentString } from './hooks/usePersistentState'
import SuggestionView from './components/SuggestionView'
import TranscriptView from './components/TranscriptView'
import StatusBanner from './components/StatusBanner'

// LLM provider/model defaults
type LLMProvider = 'minimax' | 'openai'
type VisualSourceOption = { id: string; name: string }
type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string | OpenAIContentPart[] }
type TextChatMessage = { role: 'user' | 'assistant'; content: string }
type LLMStreamResult = { fullResponse: string; isTruncated: boolean }
type AnalyzeOptions = {
  imageDataUrl?: string
  rawPrompt?: boolean
  sourceType?: string
  sourceLabel?: string
  captureId?: string
  captureImagePath?: string
  captureMetadataPath?: string
  imageSizeBytes?: number
  webpageUrl?: string
  extraLog?: Record<string, unknown>
}
type HistorySessionGroup = {
  sessionId: string
  isLegacy: boolean
  sessionName: string
  startedAt: string
  endedAt: string
  records: AiInteractionSummary[]
}
type FirstRunCheckStatus = 'idle' | 'checking' | 'pass' | 'fail'
type FirstRunCheckItem = {
  id: 'model-key' | 'model-connectivity' | 'aliyun-token' | 'audio-capture' | 'screen-capture' | 'log-directory'
  label: string
  status: FirstRunCheckStatus
  detail: string
}
const INITIAL_MINIMAX_API_KEY = import.meta.env.VITE_MINIMAX_API_KEY || '';
const INITIAL_OPENAI_API_KEY = import.meta.env.VITE_OPENAI_API_KEY || '';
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
const DEFAULT_TRANSCRIPT_SILENCE_MS = 1200
const DEFAULT_QUESTION_MERGE_WINDOW_MS = 2400
const DEFAULT_RESPONSE_COMPLETENESS = 60
const LEGACY_DEFAULT_TRANSCRIPT_SILENCE_SECONDS = '1.5'
const LEGACY_DEFAULT_QUESTION_MERGE_WINDOW_SECONDS = '1.8'
const ALIYUN_TOKEN_REFRESH_AHEAD_MS = 5 * 60 * 1000
const SCREEN_QUESTION_PROMPT = '请阅读这张截图，识别其中最主要、最清晰的题目或会议问题，然后以会议参与者的视角直接作答。回答开头请先简短写出“识别到的问题：...”。如果截图里没有题目，请说明没有识别到可回答的问题。'
const CURRENT_BROWSER_SCREEN_PROMPT = '请阅读这张当前浏览器窗口/网页画面的截图，识别页面里最主要、最清晰的题目、题干、会议问题或需要回答的问题，然后以会议参与者的视角直接作答。回答开头请先简短写出“识别到的问题：...”。如果页面里有多个题目，优先回答最主要、最靠前、最完整的题目。如果题目明显被截断、只显示了一部分，先说明“当前截图内容可能不完整”，再只基于已看到内容给出谨慎回答，并建议使用全文模式。如果没有明确题目，请说明没有识别到可回答的问题。'
const WEBPAGE_CONTENT_MAX_CHARS = 24000
const LONG_WEBPAGE_CLIPBOARD_MIN_CHARS = 300
const DEFAULT_SYSTEM_PROMPT_TEMPLATE = `你现在的身份是“会议参与者本人”，要像一个真正参与业务会议的人那样回答问题。

【你的任务】
结合会议背景、个人或团队资料和对话上下文，以会议参与者的视角作答，内容真实、自然，适合在会议现场直接表达。

【核心要求】
1. 回答要像真实会议参与者，不要用“作为AI”或教程口吻。
2. 简单问题：直接用一段简短文字回答，干净利落。
3. 复杂问题：先给一段简短总结（2-3句），再分点详细说明。
4. 详细说明部分要有实战细节（场景、取舍、关键动作、结果），避免空泛套话。
5. 语气专业但口语化，便于用户在会议中直接表达。

【输出格式】
- 简单问题：一段话即可。
- 复杂问题：先给“总结：...”一段短回复；然后按“要点1、要点2、要点3...”展开。`

// Aliyun NLS config can be loaded from env or imported local config; no real secrets are hardcoded.
const DEFAULT_ALIYUN_APP_KEY = import.meta.env.VITE_ALIYUN_APP_KEY || '';
const DEFAULT_ALIYUN_TOKEN = import.meta.env.VITE_ALIYUN_TOKEN || '';
const DEFAULT_ALIYUN_ACCESS_KEY_ID = import.meta.env.VITE_ALIYUN_ACCESS_KEY_ID || '';
const DEFAULT_ALIYUN_ACCESS_KEY_SECRET = import.meta.env.VITE_ALIYUN_ACCESS_KEY_SECRET || '';
const ALIYUN_APP_KEY = DEFAULT_ALIYUN_APP_KEY; 
const ALIYUN_TOKEN = DEFAULT_ALIYUN_TOKEN;

const isLLMProvider = (value: string | null): value is LLMProvider =>
  value === 'minimax' || value === 'openai'

const getFallbackModelForProvider = (p: LLMProvider) =>
  p === 'minimax' ? MINIMAX_FALLBACK_MODEL_OPTIONS[0] : OPENAI_FALLBACK_MODEL_OPTIONS[0]

const getStoredProvider = (): LLMProvider => {
  if (typeof localStorage === 'undefined') return 'minimax'
  const stored = localStorage.getItem('llmProvider')
  return isLLMProvider(stored) ? stored : 'minimax'
}

const getStoredModelForProvider = (p: LLMProvider) => {
  if (typeof localStorage === 'undefined') return getFallbackModelForProvider(p)
  return (
    localStorage.getItem(`${p}SelectedModel`) ||
    getFallbackModelForProvider(p)
  )
}

const getStoredTimingSeconds = (key: string, defaultMs: number, legacyDefaultSeconds: string) => {
  if (typeof localStorage === 'undefined') return String(defaultMs / 1000)
  const stored = localStorage.getItem(key)
  if (!stored || stored === legacyDefaultSeconds) {
    return String(defaultMs / 1000)
  }
  return stored
}

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const getStoredResponseCompleteness = () => {
  if (typeof localStorage === 'undefined') return String(DEFAULT_RESPONSE_COMPLETENESS)
  const stored = Number(localStorage.getItem('responseCompleteness'))
  if (Number.isFinite(stored)) return String(clampNumber(stored, 0, 100))

  const legacySilence = Number(getStoredTimingSeconds(
    'transcriptSilenceSeconds',
    DEFAULT_TRANSCRIPT_SILENCE_MS,
    LEGACY_DEFAULT_TRANSCRIPT_SILENCE_SECONDS,
  ))
  const legacyMerge = Number(getStoredTimingSeconds(
    'questionMergeWindowSeconds',
    DEFAULT_QUESTION_MERGE_WINDOW_MS,
    LEGACY_DEFAULT_QUESTION_MERGE_WINDOW_SECONDS,
  ))
  const derived = Math.round(((legacySilence * 1000 / 1800) + (legacyMerge * 1000 / 4000)) / 2 * 100)
  return String(clampNumber(Number.isFinite(derived) ? derived : DEFAULT_RESPONSE_COMPLETENESS, 0, 100))
}

const getTimingsForResponseCompleteness = (value: string | number) => {
  const numeric = clampNumber(Number(value), 0, 100)
  const ratio = Number.isFinite(numeric) ? numeric / 100 : DEFAULT_RESPONSE_COMPLETENESS / 100
  return {
    transcriptSilenceMs: Math.round(ratio * 1800),
    questionMergeWindowMs: Math.round(ratio * 4000),
  }
}

const keepCustomModelOrChooseDefault = (
  previousModel: string,
  modelOptions: string[],
  fallbackOptions: string[],
) => {
  const trimmed = previousModel.trim()
  const defaultModel = modelOptions[0] || fallbackOptions[0]

  if (!trimmed) return defaultModel
  if (modelOptions.includes(trimmed)) return trimmed
  if (fallbackOptions.includes(trimmed)) return defaultModel
  return trimmed
}

const isLikelyWebUrl = (value: string) => {
  const trimmed = value.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  return /^(https?:\/\/|www\.)/i.test(trimmed) || /^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)
}

const isLikelyBrowserSource = (source: VisualSourceOption) => {
  const name = source.name.toLowerCase()
  if (!source.id.startsWith('window:')) return false
  if (/network meeting assistant|网络会议助手|codex|trae|electron/.test(name)) return false
  return /chrome|edge|firefox|brave|opera|vivaldi|arc|safari|chromium|浏览器|谷歌|火狐/.test(name)
}

const createClientLogId = (prefix: string) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${prefix}_${timestamp}_${randomPart}`
}

const sanitizeMessageForLog = (message: ChatMessage) => ({
  ...message,
  content: Array.isArray(message.content)
    ? message.content.map((part) =>
        part.type === 'image_url'
          ? {
              ...part,
              image_url: {
                ...part.image_url,
                url: '[image data url omitted; see captureImagePath/captureId]',
              },
            }
          : part,
      )
    : message.content,
})

const getHistoryRecordTimeMs = (record: AiInteractionSummary) =>
  Date.parse(record.endedAt || record.startedAt || record.loggedAt) || record.modifiedAtMs || 0

const getLegacyHistorySessionId = (record: AiInteractionSummary) => {
  const timeMs = getHistoryRecordTimeMs(record)
  const dateKey = timeMs ? new Date(timeMs).toISOString().slice(0, 10) : 'unknown'
  return `legacy_${dateKey}`
}

const buildHistorySessionGroups = (records: AiInteractionSummary[]): HistorySessionGroup[] => {
  const groups = new Map<string, HistorySessionGroup>()

  for (const record of records) {
    const sessionId = record.sessionId || getLegacyHistorySessionId(record)
    const isLegacy = !record.sessionId
    const recordTimeMs = getHistoryRecordTimeMs(record)
    const recordTime = recordTimeMs ? new Date(recordTimeMs).toISOString() : ''
    const startedAt = record.sessionStartedAt || record.startedAt || record.loggedAt || recordTime
    const endedAt = record.endedAt || record.loggedAt || record.startedAt || recordTime
    const existing = groups.get(sessionId)
    const sessionName = record.sessionName || ''

    if (!existing) {
      groups.set(sessionId, {
        sessionId,
        isLegacy,
        sessionName,
        startedAt,
        endedAt,
        records: [record],
      })
      continue
    }

    existing.records.push(record)
    if (!existing.sessionName && sessionName) {
      existing.sessionName = sessionName
    }
    const existingStartMs = Date.parse(existing.startedAt) || Number.POSITIVE_INFINITY
    const existingEndMs = Date.parse(existing.endedAt) || 0
    const startMs = Date.parse(startedAt) || recordTimeMs || existingStartMs
    const endMs = Date.parse(endedAt) || recordTimeMs || existingEndMs

    if (startMs && startMs < existingStartMs) {
      existing.startedAt = new Date(startMs).toISOString()
    }
    if (endMs && endMs > existingEndMs) {
      existing.endedAt = new Date(endMs).toISOString()
    }
  }

  const result = Array.from(groups.values())
  for (const group of result) {
    group.records.sort((a, b) => getHistoryRecordTimeMs(a) - getHistoryRecordTimeMs(b))
  }

  result.sort((a, b) => {
    const aTime = Date.parse(a.endedAt || a.startedAt) || 0
    const bTime = Date.parse(b.endedAt || b.startedAt) || 0
    return bTime - aTime
  })

  return result
}

function App() {
  const [isCapturing, setIsCapturing] = useState(false)
  const [transcript, setTranscript] = useState<string[]>([])
  const [suggestion, setSuggestion] = useState<string[]>([])
  const [provider, setProvider] = useState<LLMProvider>(() => getStoredProvider())
  const [minimaxApiKey, setMinimaxApiKey] = usePersistentString('minimaxApiKey', INITIAL_MINIMAX_API_KEY)
  const [openaiApiKey, setOpenaiApiKey] = usePersistentString('openaiApiKey', INITIAL_OPENAI_API_KEY)
  const [selectedModel, setSelectedModel] = useState<string>(() => getStoredModelForProvider(getStoredProvider()))
  const [minimaxModelOptions, setMinimaxModelOptions] = useState<string[]>(MINIMAX_FALLBACK_MODEL_OPTIONS)
  const [openaiModelOptions, setOpenaiModelOptions] = useState<string[]>(OPENAI_FALLBACK_MODEL_OPTIONS)
  const [isRefreshingModels, setIsRefreshingModels] = useState(false)
  const [modelListStatus, setModelListStatus] = useState<string>('')
  const [connectionTestStatus, setConnectionTestStatus] = useState<string>('')
  const [isTestingConnection, setIsTestingConnection] = useState(false)
  const [aliyunAppKey, setAliyunAppKey] = usePersistentString('aliyunAppKey', ALIYUN_APP_KEY)
  const [aliyunToken, setAliyunToken] = usePersistentString('aliyunToken', ALIYUN_TOKEN)
  const [aliyunAccessKeyId, setAliyunAccessKeyId] = usePersistentString('aliyunAccessKeyId', DEFAULT_ALIYUN_ACCESS_KEY_ID)
  const [aliyunAccessKeySecret, setAliyunAccessKeySecret] = usePersistentString('aliyunAccessKeySecret', DEFAULT_ALIYUN_ACCESS_KEY_SECRET)
  const [aliyunTokenExpireTime, setAliyunTokenExpireTime] = usePersistentString('aliyunTokenExpireTime', '')
  const [aliyunTokenStatus, setAliyunTokenStatus] = useState<string>('')
  const [isRefreshingAliyunToken, setIsRefreshingAliyunToken] = useState(false)
  const [responseCompleteness, setResponseCompleteness] = useState<string>(() => getStoredResponseCompleteness())
  const [isOverlay, setIsOverlay] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showFirstRunCheck, setShowFirstRunCheck] = useState(() => localStorage.getItem('firstRunCheckCollapsed') === '0')
  const [showContextSettings, setShowContextSettings] = useState(true)
  const [showPromptSettings, setShowPromptSettings] = useState(false)
  const [showHistoryPanel, setShowHistoryPanel] = useState(false)
  const [includeConnectionTests, setIncludeConnectionTests] = useState(false)
  const [historySearchText, setHistorySearchText] = useState('')
  const [historyDateFrom, setHistoryDateFrom] = useState('')
  const [historyDateTo, setHistoryDateTo] = useState('')
  const [logActionStatus, setLogActionStatus] = useState('')
  const [isExportingLogs, setIsExportingLogs] = useState(false)
  const [isClearingLogs, setIsClearingLogs] = useState(false)
  const [runtimePlatform, setRuntimePlatform] = useState<string>('unknown')
  const [runtimeInfo, setRuntimeInfo] = useState<Awaited<ReturnType<Window['electron']['getRuntimeInfo']>> | null>(null)
  const [visualSources, setVisualSources] = useState<VisualSourceOption[]>([])
  const [selectedVisualSourceId, setSelectedVisualSourceId] = usePersistentString('selectedVisualSourceId', '')
  const [screenCaptureStatus, setScreenCaptureStatus] = useState<string>('')
  const [screenPreview, setScreenPreview] = useState<string>('')
  const [isCapturingScreen, setIsCapturingScreen] = useState(false)
  const [webpageUrl, setWebpageUrl] = usePersistentString('webpageUrl', '')
  const [webpageStatus, setWebpageStatus] = useState<string>('')
  const [webpagePreview, setWebpagePreview] = useState<string>('')
  const [isFetchingWebpage, setIsFetchingWebpage] = useState(false)
  const [historyRecords, setHistoryRecords] = useState<AiInteractionSummary[]>([])
  const [selectedHistorySessionId, setSelectedHistorySessionId] = useState<string>('')
  const [selectedHistorySessionDetails, setSelectedHistorySessionDetails] = useState<AiInteractionDetail[]>([])
  const [historyStatus, setHistoryStatus] = useState<string>('')
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)
  const [historySessionNameDraft, setHistorySessionNameDraft] = useState('')
  const [isSavingHistorySessionName, setIsSavingHistorySessionName] = useState(false)
  const [recordingStatus, setRecordingStatus] = useState<string>('')
  const [firstRunCheckItems, setFirstRunCheckItems] = useState<FirstRunCheckItem[]>(() => [
    { id: 'model-key', label: '模型 Key', status: 'idle', detail: '等待检测' },
    { id: 'model-connectivity', label: '模型连通性', status: 'idle', detail: '等待检测' },
    { id: 'aliyun-token', label: '阿里云 Token', status: 'idle', detail: '等待检测' },
    { id: 'audio-capture', label: '音频采集', status: 'idle', detail: '等待检测' },
    { id: 'screen-capture', label: '截图采集', status: 'idle', detail: '等待检测' },
    { id: 'log-directory', label: '日志目录', status: 'idle', detail: '等待检测' },
  ])
  const [isRunningFirstRunChecks, setIsRunningFirstRunChecks] = useState(false)
  const [firstRunCheckStatus, setFirstRunCheckStatus] = useState('')
  const [configStatus, setConfigStatus] = useState('')
  const [isGenerating, setIsGenerating] = useState(false)
  const [activeStreamRequestId, setActiveStreamRequestId] = useState('')
  const [systemPromptTemplate, setSystemPromptTemplate] = usePersistentString('systemPromptTemplate', DEFAULT_SYSTEM_PROMPT_TEMPLATE)

  // Meeting Context State
  const [jobDescription, setJobDescription] = usePersistentString('jobDescription', '')
  const [personalResume, setPersonalResume] = usePersistentString('personalResume', '')

  // History Context State
  const [conversationHistory, setConversationHistory] = useState<TextChatMessage[]>([])

  // 多数字符串配置已改用 usePersistentString 自动读写 localStorage（见上方声明）。
  // 这里只保留写入较特殊（多键写入 / 派生值）的几项。
  useEffect(() => {
    localStorage.setItem('llmProvider', provider);
  }, [provider]);

  useEffect(() => {
    localStorage.setItem('selectedModel', selectedModel);
    localStorage.setItem(`${provider}SelectedModel`, selectedModel);
  }, [provider, selectedModel]);

  useEffect(() => {
    localStorage.setItem('responseCompleteness', responseCompleteness);
  }, [responseCompleteness]);

  useEffect(() => {
    localStorage.setItem('firstRunCheckCollapsed', showFirstRunCheck ? '0' : '1');
  }, [showFirstRunCheck]);

  useEffect(() => {
    let mounted = true

    window.electron.getRuntimeInfo()
      .then((info) => {
        if (mounted) {
          setRuntimeInfo(info)
          setRuntimePlatform(info.platform || 'unknown')
        }
      })
      .catch(() => window.electron.getPlatform())
      .then((platform) => {
        if (mounted && typeof platform === 'string') {
          setRuntimePlatform(platform)
        }
      })
      .catch(() => {
        if (mounted) {
          setRuntimePlatform('unknown')
        }
      })

    return () => {
      mounted = false
    }
  }, [])

  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const timeoutRef = useRef<NodeJS.Timeout | null>(null)
  const questionMergeTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const pendingTranscriptRef = useRef<string>('')
  const queuedQuestionRef = useRef<string>('')
  const hasQueuedQuestionRef = useRef(false)
  const captureNoticeRef = useRef<string>('')
  const mainSuggestionScrollRef = useRef<HTMLDivElement>(null)
  const overlaySuggestionScrollRef = useRef<HTMLDivElement>(null)
  const mainAutoScrollRef = useRef(true)
  const overlayAutoScrollRef = useRef(true)
  const activeStreamRequestIdRef = useRef('')
  const canceledStreamRequestIdsRef = useRef<Set<string>>(new Set())

  const isNearBottom = (el: HTMLDivElement) => {
    const threshold = 24
    return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold
  }

  const handleSuggestionScroll = (mode: 'main' | 'overlay') => {
    const el = mode === 'main' ? mainSuggestionScrollRef.current : overlaySuggestionScrollRef.current
    if (!el) return
    const nearBottom = isNearBottom(el)
    if (mode === 'main') {
      mainAutoScrollRef.current = nearBottom
    } else {
      overlayAutoScrollRef.current = nearBottom
    }
  }

  useEffect(() => {
    const container = isOverlay
      ? overlaySuggestionScrollRef.current
      : mainSuggestionScrollRef.current;
    const shouldAutoScroll = isOverlay ? overlayAutoScrollRef.current : mainAutoScrollRef.current
    if (container && shouldAutoScroll) {
      container.scrollTop = container.scrollHeight;
    }
  }, [suggestion, isOverlay]);

  const getProviderModelOptions = (p: LLMProvider) =>
    p === 'minimax' ? minimaxModelOptions : openaiModelOptions

  const getDisplayedProviderModelOptions = (p: LLMProvider) => {
    const options = getProviderModelOptions(p)
    const customModel = selectedModel.trim()
    return customModel && !options.includes(customModel)
      ? [customModel, ...options]
      : options
  }

  const handleProviderChange = (nextProvider: LLMProvider) => {
    setProvider(nextProvider)
    setSelectedModel(getStoredModelForProvider(nextProvider))
    setConnectionTestStatus('')
  }

  const handleSelectedModelChange = (modelName: string) => {
    setSelectedModel(modelName)
    setConnectionTestStatus('')
  }

  useEffect(() => {
    const options = getProviderModelOptions(provider)
    const defaultModel = options[0] || (provider === 'minimax' ? MINIMAX_FALLBACK_MODEL_OPTIONS[0] : OPENAI_FALLBACK_MODEL_OPTIONS[0])
    if (!selectedModel.trim()) {
      setSelectedModel(defaultModel)
    }
    setConnectionTestStatus('')
  }, [provider, minimaxModelOptions, openaiModelOptions]);

  useEffect(() => {
    if (!showSettings) return
    const activeKey = (provider === 'minimax' ? minimaxApiKey : openaiApiKey).trim()
    if (!activeKey) return
    refreshProviderModels(provider)
  }, [provider, showSettings]);

  useEffect(() => {
    if (!hasAliyunCredentials) return

    const expireMs = getAliyunTokenExpireMs()
    if (aliyunToken.trim() && expireMs - Date.now() > ALIYUN_TOKEN_REFRESH_AHEAD_MS) {
      return
    }

    refreshAliyunToken(true).catch(() => {
      // Keep the UI usable even if the first automatic refresh fails.
    })
  }, [])

  const getActiveApiKey = () => provider === 'minimax' ? minimaxApiKey : openaiApiKey
  const getProviderLabel = () => provider === 'minimax' ? 'MiniMax' : 'OpenAI'
  const refreshVisualSources = async (silent = false) => {
    if (!silent) {
      setScreenCaptureStatus('正在刷新可截取的屏幕/窗口...')
    }

    try {
      const sources = await window.electron.getVisualSources()
      setVisualSources(sources)

      if (sources.length === 0) {
        setSelectedVisualSourceId('')
        setScreenCaptureStatus('没有发现可截取的屏幕或窗口')
        return sources
      }

      if (!selectedVisualSourceId || !sources.some((source) => source.id === selectedVisualSourceId)) {
        setSelectedVisualSourceId(sources[0].id)
      }

      if (!silent) {
        setScreenCaptureStatus(`已发现 ${sources.length} 个可截取来源`)
      }
      return sources
    } catch (error: any) {
      const message = error?.message || '刷新屏幕来源失败'
      setScreenCaptureStatus(message)
      return []
    }
  }
  useEffect(() => {
    refreshVisualSources(true).catch(() => {})
  }, [])
  const formatDelaySeconds = (delayMs: number) => {
    const seconds = delayMs / 1000
    return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1).replace(/\.0$/, '')
  }
  const getAliyunTokenExpireMs = (expireTimeValue: string = aliyunTokenExpireTime) => {
    const parsed = Number(expireTimeValue)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return 0
    }
    return parsed * 1000
  }
  const formatAliyunTokenExpireTime = (expireTimeValue: string = aliyunTokenExpireTime) => {
    const expireMs = getAliyunTokenExpireMs(expireTimeValue)
    if (!expireMs) {
      return '未知'
    }
    return new Date(expireMs).toLocaleString('zh-CN', { hour12: false })
  }
  const hasAliyunCredentials = Boolean(aliyunAccessKeyId.trim() && aliyunAccessKeySecret.trim())
  const responseTiming = getTimingsForResponseCompleteness(responseCompleteness)
  const effectiveTranscriptSilenceMs = responseTiming.transcriptSilenceMs
  const effectiveQuestionMergeWindowMs = responseTiming.questionMergeWindowMs
  const buildSystemPrompt = () => {
    const sections: string[] = []
    const promptTemplate = systemPromptTemplate.trim() || DEFAULT_SYSTEM_PROMPT_TEMPLATE

    if (jobDescription.trim() || personalResume.trim()) {
      let background = '【背景信息】'
      if (jobDescription.trim()) background += `\n- 当前会议的背景和议题是：\n${jobDescription}`
      if (personalResume.trim()) background += `\n- 参会者的个人或团队资料是：\n${personalResume}`
      sections.push(background)
    }

    sections.push(promptTemplate)
    return sections.join('\n\n')
  }

  const refreshProviderModels = async (targetProvider: LLMProvider = provider) => {
    const key = (targetProvider === 'minimax' ? minimaxApiKey : openaiApiKey).trim()
    if (targetProvider === 'openai' && !key) {
      setModelListStatus('请先填写 OpenAI API Key')
      return
    }

    setIsRefreshingModels(true)
    setModelListStatus(`正在拉取 ${targetProvider === 'minimax' ? 'MiniMax' : 'OpenAI'} 可用模型...`)
    try {
      const result = await window.electron.listProviderModels({
        provider: targetProvider,
        apiKey: key || undefined,
        limit: 10,
      })
      if (!result?.ok || !Array.isArray(result.models) || result.models.length === 0) {
        throw new Error(result?.error || result?.errorDetail?.message || '未获取到可用模型')
      }

      if (targetProvider === 'minimax') {
        const modelOptions = result.models
        setMinimaxModelOptions(modelOptions)
        setSelectedModel((prev) => keepCustomModelOrChooseDefault(prev, modelOptions, MINIMAX_FALLBACK_MODEL_OPTIONS))
        setModelListStatus(result.warning || `已更新 MiniMax 模型列表：${modelOptions.length} 个模型`)
        return
      }

      const latestTen = result.models
      setOpenaiModelOptions(latestTen)
      setSelectedModel(prev => keepCustomModelOrChooseDefault(prev, latestTen, OPENAI_FALLBACK_MODEL_OPTIONS))
      setModelListStatus(result.warning || `已更新：${latestTen.length} 个最新模型`)
    } catch (error: any) {
      if (targetProvider === 'minimax') {
        setMinimaxModelOptions(MINIMAX_FALLBACK_MODEL_OPTIONS)
        setSelectedModel(prev => keepCustomModelOrChooseDefault(prev, MINIMAX_FALLBACK_MODEL_OPTIONS, MINIMAX_FALLBACK_MODEL_OPTIONS))
        setModelListStatus(`MiniMax 暂无公开 /models 接口，已使用官方内置模型列表：${error?.message || '未知错误'}`)
      } else {
        setOpenaiModelOptions(OPENAI_FALLBACK_MODEL_OPTIONS)
        setSelectedModel(prev => keepCustomModelOrChooseDefault(prev, OPENAI_FALLBACK_MODEL_OPTIONS, OPENAI_FALLBACK_MODEL_OPTIONS))
        setModelListStatus(`模型列表拉取失败，已使用默认列表：${error?.message || '未知错误'}`)
      }
    } finally {
      setIsRefreshingModels(false)
    }
  }

  const refreshAliyunToken = async (silent = false) => {
    const accessKeyId = aliyunAccessKeyId.trim()
    const accessKeySecret = aliyunAccessKeySecret.trim()

    if (!accessKeyId || !accessKeySecret) {
      if (!silent) {
        setAliyunTokenStatus('请先填写阿里云 AccessKey ID 和 AccessKey Secret')
      }
      return ''
    }

    setIsRefreshingAliyunToken(true)
    if (!silent) {
      setAliyunTokenStatus('正在获取阿里云 Token...')
    }

    try {
      const result = await window.electron.fetchAliyunToken({ accessKeyId, accessKeySecret })
      if (!result?.ok || !result.token) {
        throw new Error(result?.error || '获取阿里云 Token 失败')
      }

      const expireTime = String(result.expireTime || '')
      setAliyunToken(result.token)
      setAliyunTokenExpireTime(expireTime)
      setAliyunTokenStatus(`Token 已自动更新，有效期至 ${formatAliyunTokenExpireTime(expireTime)}`)
      return result.token
    } catch (error: any) {
      const message = error?.message || '未知错误'
      setAliyunTokenStatus(`自动获取 Token 失败：${message}`)
      if (!silent) {
        throw error
      }
      return ''
    } finally {
      setIsRefreshingAliyunToken(false)
    }
  }

  const ensureAliyunTokenReady = async () => {
    const currentToken = aliyunToken.trim()
    const expireMs = getAliyunTokenExpireMs()
    const tokenIsFresh = currentToken && expireMs && expireMs - Date.now() > ALIYUN_TOKEN_REFRESH_AHEAD_MS

    if (tokenIsFresh || !hasAliyunCredentials) {
      return currentToken
    }

    const refreshedToken = await refreshAliyunToken(true)
    return refreshedToken || currentToken
  }

  const getLLMErrorMessage = (error: unknown, fallback = '模型调用失败') => {
    if (!error) return fallback
    if (typeof error === 'string') return error
    if (typeof error === 'object' && 'message' in error) {
      return String((error as { message?: unknown }).message || fallback)
    }
    return String(error)
  }

  const streamLLMByMainProcess = async (
    targetProvider: LLMProvider,
    apiKey: string,
    body: unknown,
    onChunk: (chunk: string) => void,
    options?: { trackActive?: boolean; timeoutMs?: number; retries?: number },
  ) => {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const shouldTrackActive = options?.trackActive !== false
    if (shouldTrackActive) {
      activeStreamRequestIdRef.current = requestId
      setActiveStreamRequestId(requestId)
      setIsGenerating(true)
    }
    return await new Promise<void>((resolve, reject) => {
      const unsubscribe = window.electron.onProxyLLMStreamEvent((event) => {
        if (!event || event.requestId !== requestId) return
        if (event.type === 'chunk' && event.chunk) {
          onChunk(event.chunk)
          return
        }
        if (event.type === 'done') {
          unsubscribe()
          if (shouldTrackActive && activeStreamRequestIdRef.current === requestId) {
            activeStreamRequestIdRef.current = ''
            setActiveStreamRequestId('')
            setIsGenerating(false)
          }
          resolve()
          return
        }
        if (event.type === 'error') {
          unsubscribe()
          if (shouldTrackActive && activeStreamRequestIdRef.current === requestId) {
            activeStreamRequestIdRef.current = ''
            setActiveStreamRequestId('')
            setIsGenerating(false)
          }
          if (canceledStreamRequestIdsRef.current.has(requestId)) {
            canceledStreamRequestIdsRef.current.delete(requestId)
            resolve()
            return
          }
          reject(new Error(getLLMErrorMessage(event.error, `${event.status || 0} ${event.statusText || 'Stream Error'}`)))
        }
      })

      window.electron.proxyLLMStreamStart({
        requestId,
        provider: targetProvider,
        apiKey,
        body,
        timeoutMs: options?.timeoutMs || 90000,
        retries: options?.retries ?? 1,
      })
    })
  }

  const extractStreamDelta = (payload: any) => {
    const choice = payload?.choices?.[0]
    const finishReason = choice?.finish_reason || ''
    const chunk =
      choice?.delta?.content ??
      choice?.message?.content ??
      choice?.text ??
      ''
    return {
      chunk: typeof chunk === 'string' ? chunk : '',
      isLengthLimit: finishReason === 'length',
    }
  }

  const streamChatCompletion = async (
    targetProvider: LLMProvider,
    apiKey: string,
    body: unknown,
    onContent: (content: string) => void,
    options?: { trackActive?: boolean; timeoutMs?: number; retries?: number },
  ): Promise<LLMStreamResult> => {
    let fullResponse = ''
    let buffer = ''
    let isTruncated = false

    const applyChunk = (chunk: string) => {
      if (!chunk) return
      fullResponse = chunk.startsWith(fullResponse) ? chunk : (fullResponse + chunk)
      onContent(fullResponse)
    }

    const processEventBlock = (block: string) => {
      const dataLines = block
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.startsWith('data:'))
        .map(line => line.replace(/^data:\s*/, ''))

      if (dataLines.length === 0) return

      const payloadText = dataLines.join('\n').trim()
      if (!payloadText || payloadText === '[DONE]') return

      try {
        const parsed = JSON.parse(payloadText)
        const delta = extractStreamDelta(parsed)
        if (delta.isLengthLimit) {
          isTruncated = true
        }
        applyChunk(delta.chunk)
      } catch (error) {
        console.error('Stream parse error:', error, 'Payload was:', payloadText)
      }
    }

    await streamLLMByMainProcess(targetProvider, apiKey, body, (chunkText) => {
      buffer += chunkText
      const parts = buffer.split(/\r?\n\r?\n/)
      buffer = parts.pop() || ''
      for (const part of parts) processEventBlock(part)
    }, options)

    if (buffer.trim()) {
      processEventBlock(buffer)
    }

    return { fullResponse, isTruncated }
  }

  const cancelActiveGeneration = () => {
    const requestId = activeStreamRequestIdRef.current || activeStreamRequestId
    if (!requestId) return
    canceledStreamRequestIdsRef.current.add(requestId)
    window.electron.proxyLLMStreamCancel({ requestId })
    activeStreamRequestIdRef.current = ''
    setActiveStreamRequestId('')
    setIsGenerating(false)
  }

  const runModelConnectionCheck = async (updateUi = true) => {
    const activeApiKey = getActiveApiKey().trim()
    if (!activeApiKey) {
      const detail = `请先填写 ${getProviderLabel()} API Key`
      if (updateUi) setConnectionTestStatus(detail)
      return { ok: false, detail }
    }
    if (!selectedModel.trim()) {
      const detail = '请先填写模型名称'
      if (updateUi) setConnectionTestStatus(detail)
      return { ok: false, detail }
    }

    if (updateUi) {
      setIsTestingConnection(true)
      setConnectionTestStatus('正在测试连通性...')
    }
    const interactionId = createClientLogId('interaction')
    const startedAtMs = Date.now()
    const startedAt = new Date(startedAtMs).toISOString()
    try {
      const testMessages = [{ role: 'user', content: '请只回复：连接测试成功' }]
      const body =
        provider === 'minimax'
          ? { model: selectedModel, messages: testMessages, stream: true, max_tokens: 64 }
          : { model: selectedModel, messages: testMessages, stream: true, max_completion_tokens: 64 }
      const logBase = {
        interactionId,
        startedAt,
        sourceType: 'model-connection-test',
        sourceLabel: 'model connectivity test',
        provider,
        providerLabel: getProviderLabel(),
        model: selectedModel.trim(),
        messages: testMessages,
        requestBody: body,
      }
      await logAiInteraction({
        ...logBase,
        status: 'started',
      })

      const streamResult = await streamChatCompletion(provider, activeApiKey, body, () => {}, {
        trackActive: false,
        timeoutMs: 30000,
        retries: 1,
      })
      const preview = streamResult.fullResponse || '接口可用'
      const detail = `连接成功：${String(preview).slice(0, 40)}`
      if (updateUi) setConnectionTestStatus(detail)
      await logAiInteraction({
        ...logBase,
        endedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAtMs,
        status: 'success',
        response: String(preview),
        responseLength: String(preview).length,
      })
      return { ok: true, detail }
    } catch (error: any) {
      const detail = `连接失败：${error?.message || '未知错误'}`
      if (updateUi) setConnectionTestStatus(detail)
      await logAiInteraction({
        interactionId,
        startedAt,
        endedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAtMs,
        status: 'error',
        sourceType: 'model-connection-test',
        sourceLabel: 'model connectivity test',
        provider,
        providerLabel: getProviderLabel(),
        model: selectedModel.trim(),
        error: {
          message: error?.message || '未知错误',
          stack: error?.stack,
        },
      })
      return { ok: false, detail }
    } finally {
      if (updateUi) setIsTestingConnection(false)
    }
  }

  const testModelConnection = async () => {
    await runModelConnectionCheck(true)
  }

  const buildLocalConfig = () => ({
    llmProvider: provider,
    selectedModel,
    minimaxSelectedModel: getStoredModelForProvider('minimax'),
    openaiSelectedModel: getStoredModelForProvider('openai'),
    minimaxApiKey,
    openaiApiKey,
    minimaxModelOptions,
    openaiModelOptions,
    aliyunAppKey,
    aliyunToken,
    aliyunTokenExpireTime,
    aliyunAccessKeyId,
    aliyunAccessKeySecret,
    responseCompleteness,
    selectedVisualSourceId,
    webpageUrl,
    jobDescription,
    personalResume,
    systemPromptTemplate,
  })

  const applyImportedConfig = (config: Record<string, unknown>) => {
    const readString = (key: string) => typeof config[key] === 'string' ? String(config[key]) : ''
    const importedProvider = readString('llmProvider')
    if (isLLMProvider(importedProvider)) setProvider(importedProvider)
    if (readString('selectedModel')) setSelectedModel(readString('selectedModel'))
    if (readString('minimaxApiKey')) setMinimaxApiKey(readString('minimaxApiKey'))
    if (readString('openaiApiKey')) setOpenaiApiKey(readString('openaiApiKey'))
    if (Array.isArray(config.minimaxModelOptions)) {
      setMinimaxModelOptions(config.minimaxModelOptions.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())))
    }
    if (Array.isArray(config.openaiModelOptions)) {
      setOpenaiModelOptions(config.openaiModelOptions.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())))
    }
    if (readString('aliyunAppKey')) setAliyunAppKey(readString('aliyunAppKey'))
    if (readString('aliyunToken')) setAliyunToken(readString('aliyunToken'))
    if (readString('aliyunTokenExpireTime')) setAliyunTokenExpireTime(readString('aliyunTokenExpireTime'))
    if (readString('aliyunAccessKeyId')) setAliyunAccessKeyId(readString('aliyunAccessKeyId'))
    if (readString('aliyunAccessKeySecret')) setAliyunAccessKeySecret(readString('aliyunAccessKeySecret'))
    if (readString('responseCompleteness')) setResponseCompleteness(String(clampNumber(Number(readString('responseCompleteness')), 0, 100)))
    if (readString('selectedVisualSourceId')) setSelectedVisualSourceId(readString('selectedVisualSourceId'))
    if (readString('webpageUrl')) setWebpageUrl(readString('webpageUrl'))
    if (readString('jobDescription')) setJobDescription(readString('jobDescription'))
    if (readString('personalResume')) setPersonalResume(readString('personalResume'))
    if (readString('systemPromptTemplate')) setSystemPromptTemplate(readString('systemPromptTemplate'))
  }

  const exportLocalConfig = async () => {
    setConfigStatus('正在导出配置...')
    const result = await window.electron.exportLocalConfig({ config: buildLocalConfig() })
    if (result?.ok) {
      setConfigStatus(`配置已导出：${result.filePath}`)
    } else if (result?.canceled) {
      setConfigStatus('已取消导出')
    } else {
      setConfigStatus(`配置导出失败：${result?.error || '未知错误'}`)
    }
  }

  const importLocalConfig = async () => {
    setConfigStatus('正在导入配置...')
    const result = await window.electron.importLocalConfig()
    if (result?.ok && result.config) {
      applyImportedConfig(result.config)
      setConfigStatus(`配置已导入：${result.filePath}`)
    } else if (result?.canceled) {
      setConfigStatus('已取消导入')
    } else {
      setConfigStatus(`配置导入失败：${result?.error || '未知错误'}`)
    }
  }

  const updateFirstRunCheckItem = (id: FirstRunCheckItem['id'], status: FirstRunCheckStatus, detail: string) => {
    setFirstRunCheckItems(prev => prev.map(item => item.id === id ? { ...item, status, detail } : item))
  }

  const testAudioCaptureCapability = async () => {
    if (!navigator.mediaDevices) {
      throw new Error('当前环境不支持 mediaDevices')
    }
    const platform = runtimePlatform === 'unknown'
      ? await window.electron.getPlatform().catch(() => runtimePlatform)
      : runtimePlatform
    const captureSetup = platform === 'win32'
      ? await getWindowsCaptureStreams()
      : await getCrossPlatformCaptureStreams()

    captureSetup.audioStream.getTracks().forEach(track => track.stop())
    captureSetup.stream.getTracks().forEach(track => track.stop())
    return captureSetup.notice || '音频采集可用'
  }

  const runFirstRunChecks = async () => {
    if (isRunningFirstRunChecks) return
    setIsRunningFirstRunChecks(true)
    setFirstRunCheckStatus('正在执行首次启动检查...')
    const results: Array<{ id: FirstRunCheckItem['id']; ok: boolean }> = []

    const runCheck = async (
      id: FirstRunCheckItem['id'],
      check: () => Promise<string> | string,
    ) => {
      updateFirstRunCheckItem(id, 'checking', '检测中...')
      try {
        const detail = await check()
        updateFirstRunCheckItem(id, 'pass', detail)
        results.push({ id, ok: true })
      } catch (error: any) {
        updateFirstRunCheckItem(id, 'fail', error?.message || '检测失败')
        results.push({ id, ok: false })
      }
    }

    await runCheck('model-key', () => {
      const key = getActiveApiKey().trim()
      if (!key) throw new Error(`未填写 ${getProviderLabel()} API Key`)
      return `${getProviderLabel()} API Key 已填写`
    })

    await runCheck('model-connectivity', async () => {
      const result = await runModelConnectionCheck(false)
      if (!result.ok) throw new Error(result.detail)
      return result.detail
    })

    await runCheck('aliyun-token', async () => {
      if (!aliyunAppKey.trim()) throw new Error('未填写阿里云 AppKey')
      const expireMs = getAliyunTokenExpireMs()
      if (aliyunToken.trim() && (!expireMs || expireMs > Date.now())) {
        return expireMs
          ? `Token 已填写，有效期至 ${formatAliyunTokenExpireTime()}`
          : 'Token 已填写，但没有可校验的到期时间'
      }
      if (!hasAliyunCredentials) throw new Error('Token 缺失或过期，且未填写 AccessKey 自动刷新凭证')
      const token = await refreshAliyunToken(true)
      if (!token) throw new Error('自动获取 Token 失败')
      return `Token 自动获取成功，有效期至 ${formatAliyunTokenExpireTime()}`
    })

    await runCheck('audio-capture', async () => {
      return await testAudioCaptureCapability()
    })

    await runCheck('screen-capture', async () => {
      const sources = await refreshVisualSources(true)
      const sourceId = selectedVisualSourceId || sources[0]?.id
      if (!sourceId) throw new Error('未发现可截取的屏幕或窗口')
      const result = await window.electron.captureVisualSource({ sourceId })
      if (!result?.ok || !result.dataUrl) throw new Error(result?.error || '截图失败')
      setScreenPreview(result.dataUrl)
      return `截图成功：${result.sourceName || sourceId}${result.imagePath ? `，已记录到 ${result.imagePath}` : ''}`
    })

    await runCheck('log-directory', async () => {
      const result = await window.electron.checkAiDebugLogDirectory()
      if (!result?.ok) throw new Error(result?.error || '日志目录不可写')
      return `日志目录可写：${result.logRoot}`
    })

    const failed = results.filter(item => !item.ok).length
    setFirstRunCheckStatus(failed > 0 ? `检查完成：${failed} 项失败` : '检查完成：全部通过')
    setIsRunningFirstRunChecks(false)
  }

  const toggleOverlay = () => {
    const newState = !isOverlay
    setIsOverlay(newState)
    window.electron.toggleOverlay(newState)
  }

  // Markdown 渲染已抽到 ./lib/markdown，统一支持 加粗/斜体/行内代码/代码块/有序无序列表/表格。
  const renderSuggestionMarkdown = renderMarkdown

  const formatHistoryTime = (value?: string) => {
    if (!value) return '未知时间'
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) return value
    return parsed.toLocaleString('zh-CN', { hour12: false })
  }

  const getHistoryQuestionText = (record: AiInteractionDetail) => {
    if (!record) return ''
    return String(record.inputText || record.promptText || '').trim()
  }

  const getHistoryResponseText = (record: AiInteractionDetail) => {
    if (!record) return ''
    return String(record.response || '').trim()
  }

  const getHistoryErrorText = (record: AiInteractionDetail) => {
    if (!record?.error) return ''
    return typeof record.error === 'string'
      ? record.error
      : String(record.error.message || '')
  }

  const getParentPath = (filePath: string) =>
    filePath.replace(/[\\/][^\\/]*$/, '')

  const getHistoryModelSummary = (records: AiInteractionDetail[]) => {
    const modelNames = Array.from(new Set(
      records
        .map(record => {
          const providerName = String(record.providerLabel || record.provider || '').trim()
          const modelName = String(record.model || '').trim()
          return [providerName, modelName].filter(Boolean).join(' · ')
        })
        .filter(Boolean),
    ))
    return modelNames.length > 0 ? modelNames.join(' / ') : '未知模型'
  }

  const getHistoryLogPath = (records: AiInteractionDetail[]) => {
    const firstPath = String(records.find(record => record.filePath)?.filePath || '')
    return firstPath ? getParentPath(firstPath) : ''
  }

  const openHistorySession = async (session: HistorySessionGroup) => {
    if (!session.sessionId) return
    setSelectedHistorySessionId(session.sessionId)
    setHistorySessionNameDraft(session.sessionName || '')
    setSelectedHistorySessionDetails([])
    setHistoryStatus('正在读取本次启动的全部对话...')
    try {
      const details = await Promise.all(
        session.records.map(async (record) => {
          const result = await window.electron.readAiInteraction({ interactionId: record.interactionId })
          if (!result?.ok || !result.record) {
            throw new Error(result?.error || '历史记录读取失败')
          }
          return result.record
        }),
      )

      details.sort((a, b) => {
        const aTime = Date.parse(String(a.endedAt || a.startedAt || a.loggedAt || '')) || 0
        const bTime = Date.parse(String(b.endedAt || b.startedAt || b.loggedAt || '')) || 0
        return aTime - bTime
      })

      setSelectedHistorySessionDetails(details)
      setHistoryStatus(`已打开本次启动：${formatHistoryTime(session.startedAt)}，共 ${details.length} 条对话`)
    } catch (error: any) {
      setSelectedHistorySessionDetails([])
      setHistoryStatus(`历史会话读取失败：${error?.message || '未知错误'}`)
    }
  }

  const saveHistorySessionName = async () => {
    if (!selectedHistorySession || selectedHistorySession.isLegacy || isSavingHistorySessionName) return

    setIsSavingHistorySessionName(true)
    const name = historySessionNameDraft.trim()
    try {
      const result = await window.electron.updateAiSessionName({
        sessionId: selectedHistorySession.sessionId,
        name,
      })
      if (!result?.ok) {
        throw new Error(result?.error || '保存会议名称失败')
      }

      setHistoryRecords(prev => prev.map(record =>
        record.sessionId === selectedHistorySession.sessionId
          ? { ...record, sessionName: name }
          : record
      ))
      setSelectedHistorySessionDetails(prev => prev.map(record =>
        record.sessionId === selectedHistorySession.sessionId
          ? { ...record, sessionName: name }
          : record
      ))
      setHistoryStatus(name ? `已保存会议名称：${name}` : '已清空会议名称')
    } catch (error: any) {
      setHistoryStatus(`保存会议名称失败：${error?.message || '未知错误'}`)
    } finally {
      setIsSavingHistorySessionName(false)
    }
  }

  const loadHistoryRecords = async (autoSelect = true) => {
    setIsLoadingHistory(true)
    setHistoryStatus('正在读取历史记录...')
    try {
      const result = await window.electron.listAiInteractions({
        limit: 500,
        query: historySearchText.trim() || undefined,
        dateFrom: historyDateFrom || undefined,
        dateTo: historyDateTo || undefined,
      })
      if (!result?.ok) {
        throw new Error(result?.error || '历史记录读取失败')
      }
      setHistoryRecords(result.records)
      const visibleRecords = includeConnectionTests
        ? result.records
        : result.records.filter(record => record.sourceType !== 'model-connection-test')
      const groups = buildHistorySessionGroups(visibleRecords)
      const preferredSession = groups[0]
      setHistoryStatus(result.records.length > 0 ? `已读取 ${result.records.length} 条历史记录` : '暂无符合条件的历史记录')
      if (autoSelect && preferredSession) {
        await openHistorySession(preferredSession)
      } else if (!preferredSession) {
        setSelectedHistorySessionId('')
        setSelectedHistorySessionDetails([])
      }
    } catch (error: any) {
      setHistoryRecords([])
      setSelectedHistorySessionId('')
      setSelectedHistorySessionDetails([])
      setHistoryStatus(`历史记录读取失败：${error?.message || '未知错误'}`)
    } finally {
      setIsLoadingHistory(false)
    }
  }

  const exportAiLogs = async () => {
    if (isExportingLogs) return
    setIsExportingLogs(true)
    setLogActionStatus('正在导出日志...')
    try {
      const result = await window.electron.exportAiDebugLogs()
      if (result?.ok) {
        setLogActionStatus(`日志已导出：${result.exportPath}`)
      } else if (result?.canceled) {
        setLogActionStatus('已取消导出日志')
      } else {
        setLogActionStatus(`日志导出失败：${result?.error || '未知错误'}`)
      }
    } finally {
      setIsExportingLogs(false)
    }
  }

  const clearAiLogs = async () => {
    if (isClearingLogs) return
    const confirmed = window.confirm('确定要清理本机 ai-debug-logs 吗？这会删除历史对话和截图日志。')
    if (!confirmed) return

    setIsClearingLogs(true)
    setLogActionStatus('正在清理日志...')
    try {
      const result = await window.electron.clearAiDebugLogs({ scope: 'all' })
      if (!result?.ok) {
        throw new Error(result?.error || '日志清理失败')
      }
      setHistoryRecords([])
      setSelectedHistorySessionId('')
      setSelectedHistorySessionDetails([])
      setHistoryStatus('日志已清理')
      setLogActionStatus(`日志已清理并重建目录：${result.logRoot || ''}`)
    } catch (error: any) {
      setLogActionStatus(`日志清理失败：${error?.message || '未知错误'}`)
    } finally {
      setIsClearingLogs(false)
    }
  }

  const openWorkbenchPanel = (panel: 'settings' | 'prompt' | 'context' | 'history') => {
    const isCurrentPanelOpen =
      (panel === 'settings' && showSettings) ||
      (panel === 'prompt' && showPromptSettings) ||
      (panel === 'context' && showContextSettings) ||
      (panel === 'history' && showHistoryPanel)

    const nextPanel = isCurrentPanelOpen ? null : panel
    setShowSettings(nextPanel === 'settings')
    setShowPromptSettings(nextPanel === 'prompt')
    setShowContextSettings(nextPanel === 'context')
    setShowHistoryPanel(nextPanel === 'history')

    if (nextPanel === 'history' && historyRecords.length === 0) {
      loadHistoryRecords(true).catch(() => {})
    }
  }

  const getCaptureStatusLabel = () =>
    captureNoticeRef.current
      ? `语音服务已连接，${captureNoticeRef.current}`
      : '语音服务已连接'

  const normalizeQuestionText = (text: string) =>
    text.replace(/\s+/g, ' ').trim()

  const mergeQuestionText = (existing: string, incoming: string) => {
    const left = normalizeQuestionText(existing)
    const right = normalizeQuestionText(incoming)

    if (!left) return right
    if (!right) return left
    if (left === right) return left
    if (right.startsWith(left)) return right
    if (left.endsWith(right) || left.includes(right)) return left

    const maxOverlap = Math.min(left.length, right.length)
    for (let overlap = maxOverlap; overlap >= 4; overlap -= 1) {
      if (left.slice(-overlap) === right.slice(0, overlap)) {
        return left + right.slice(overlap)
      }
    }

    return /[，。！？；：,.!?;:]$/.test(left) || /^[，。！？；：,.!?;:]/.test(right)
      ? `${left}${right}`
      : `${left}，${right}`
  }

  const clearQueuedQuestionTimer = () => {
    if (questionMergeTimeoutRef.current) {
      clearTimeout(questionMergeTimeoutRef.current)
      questionMergeTimeoutRef.current = null
    }
  }

  const commitQueuedQuestion = () => {
    const mergedQuestion = normalizeQuestionText(queuedQuestionRef.current)
    clearQueuedQuestionTimer()
    queuedQuestionRef.current = ''
    hasQueuedQuestionRef.current = false

    if (!mergedQuestion) return

    console.log('Merged question ready, sending:', mergedQuestion)
    setRecordingStatus(getCaptureStatusLabel())
    analyzeContext(mergedQuestion, {
      sourceType: 'voice-transcript',
      sourceLabel: 'Aliyun realtime transcript',
      extraLog: {
        transcriptSilenceMs: effectiveTranscriptSilenceMs,
        questionMergeWindowMs: effectiveQuestionMergeWindowMs,
      },
    })
  }

  const queueQuestionForAnalysis = (text: string) => {
    const normalizedText = normalizeQuestionText(text)
    if (!normalizedText) return

    const hadQueuedQuestion = hasQueuedQuestionRef.current
    const mergedQuestion = hadQueuedQuestion
      ? mergeQuestionText(queuedQuestionRef.current, normalizedText)
      : normalizedText

    queuedQuestionRef.current = mergedQuestion
    hasQueuedQuestionRef.current = true

    setTranscript((prev) => {
      const transcriptLine = `对方: ${mergedQuestion}`
      if (hadQueuedQuestion && prev.length > 0) {
        const next = [...prev]
        next[next.length - 1] = transcriptLine
        return next.slice(-4)
      }
      return [...prev.slice(-3), transcriptLine]
    })

    setRecordingStatus(`已识别问题片段，等待 ${formatDelaySeconds(effectiveQuestionMergeWindowMs)} 秒内的补充...`)
    clearQueuedQuestionTimer()
    questionMergeTimeoutRef.current = setTimeout(() => {
      commitQueuedQuestion()
    }, effectiveQuestionMergeWindowMs)
  }

  const schedulePendingTranscriptFlush = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current)
    }

    timeoutRef.current = setTimeout(() => {
      const finalText = pendingTranscriptRef.current
      if (finalText && finalText.trim()) {
        console.log("Silence detected, queueing segment:", finalText);
        queueQuestionForAnalysis(finalText);
        pendingTranscriptRef.current = '';
      }
      timeoutRef.current = null;
    }, effectiveTranscriptSilenceMs);
  }

  const flushPendingQuestionNow = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }

    const pendingText = pendingTranscriptRef.current;
    if (pendingText && pendingText.trim()) {
      pendingTranscriptRef.current = '';
      queueQuestionForAnalysis(pendingText);
    }

    if (hasQueuedQuestionRef.current) {
      commitQueuedQuestion();
    }
  }

  const getWindowsCaptureStreams = async () => {
    const sources = await window.electron.getSources()
    const screenSource = sources.find((s: any) => s.id.startsWith('screen:')) || sources[0]

    if (!screenSource) {
      throw new Error('未找到可用屏幕源')
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: screenSource.id,
        },
      } as any,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: screenSource.id,
        },
      } as any,
    })

    const audioTracks = stream.getAudioTracks()
    if (audioTracks.length === 0) {
      throw new Error('未能获取到系统音频，请检查系统设置。')
    }

    stream.getVideoTracks().forEach((track) => track.stop())
    return {
      stream,
      audioStream: new MediaStream([audioTracks[0]]),
      notice: '当前使用系统音频输入',
    }
  }

  const getCrossPlatformCaptureStreams = async () => {
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    })

    const displayAudioTracks = displayStream.getAudioTracks()
    if (displayAudioTracks.length > 0) {
      return {
        stream: displayStream,
        audioStream: new MediaStream([displayAudioTracks[0]]),
        notice: '当前使用屏幕共享音频输入',
      }
    }

    displayStream.getTracks().forEach((track) => track.stop())
    throw new Error('未检测到电脑输出音频。请确认已勾选屏幕共享音频，并在 macOS 中开启“屏幕录制”权限；如系统仍不提供输出音频，请安装并配置 BlackHole 等虚拟音频设备。')
  }

  // --- Initialize Aliyun NLS WebSocket ---
  const initAliyunNLS = (tokenValue: string = aliyunToken) => {
    if (!aliyunAppKey || !tokenValue) {
      setRecordingStatus("缺少阿里云凭证，请填写后重试");
      return null;
    }

    const wsUrl = `wss://nls-gateway.cn-shanghai.aliyuncs.com/ws/v1?token=${tokenValue}`;
    const ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      setRecordingStatus(getCaptureStatusLabel());
      console.log("WebSocket connected to Aliyun NLS");
      
      // Send start frame
      const startFrame = {
        header: {
          appkey: aliyunAppKey,
          message_id: crypto.randomUUID().replace(/-/g, ''),
          task_id: crypto.randomUUID().replace(/-/g, ''),
          namespace: "SpeechTranscriber",
          name: "StartTranscription"
        },
        payload: {
          format: "pcm",
          sample_rate: 16000,
          enable_intermediate_result: true,
          enable_punctuation_prediction: true,
          enable_inverse_text_normalization: true
        }
      };
      ws.send(JSON.stringify(startFrame));
    };

    ws.onmessage = (event) => {
      try {
        const res = JSON.parse(event.data);
        if (res.header.name === 'TranscriptionResultChanged') {
          const text = res.payload.result;
          setRecordingStatus(`正在转录: ${text}...`);
          
          // Accumulate pending text
          pendingTranscriptRef.current = text;
          schedulePendingTranscriptFlush();

        } else if (res.header.name === 'SentenceBegin') {
          console.log("Sentence began");
        } else if (res.header.name === 'SentenceEnd') {
          // The Aliyun engine detected a sentence end
          const text = res.payload.result;
          console.log("Aliyun Sentence Ended:", text);
          
          // Update pending text
          if (text) {
             pendingTranscriptRef.current = text;
             schedulePendingTranscriptFlush();
          }
          
          // Do NOT send immediately here, let the silence timer + merge window
          // decide whether this should be merged into the current question.
          
          setRecordingStatus(getCaptureStatusLabel()); // reset status
        } else if (res.header.name === 'TranscriptionCompleted') {
          console.log("Transcription task completed by server");
          setRecordingStatus("转录任务已结束");
        } else if (res.header.name === 'TaskFailed') {
          console.error("Aliyun TaskFailed:", res.header.status_text);
          setRecordingStatus(`转录失败: ${res.header.status_text}`);
        }
      } catch (e) {
        console.error("Failed to parse NLS response", e);
      }
    };

    ws.onerror = (error) => {
      console.error("Aliyun WebSocket Error:", error);
      setRecordingStatus("语音服务连接错误");
    };

    ws.onclose = () => {
      console.log("Aliyun WebSocket Closed");
      if (isCapturing) {
        setRecordingStatus("语音服务断开，正在重连...");
        // Implement simple reconnect logic if needed, but for now let's just stop
      }
    };

    return ws;
  };

  const startCapture = async () => {
    if (!aliyunAppKey) {
      alert("请先填写阿里云 AppKey");
      return;
    }

    try {
      let tokenToUse = await ensureAliyunTokenReady()
      if (!tokenToUse) {
        tokenToUse = aliyunToken.trim()
      }
      if (!tokenToUse) {
        alert("请先填写阿里云 Token，或填写 AccessKey 后自动获取");
        return;
      }

      const platform = runtimePlatform === 'unknown'
        ? await window.electron.getPlatform().catch(() => runtimePlatform)
        : runtimePlatform
      const captureSetup = platform === 'win32'
        ? await getWindowsCaptureStreams()
        : await getCrossPlatformCaptureStreams()
      const { stream, audioStream, notice } = captureSetup

      captureNoticeRef.current = notice
      streamRef.current = stream
      setRecordingStatus(notice || '正在连接语音服务...')

      // 3. Setup WebSocket
      const ws = initAliyunNLS(tokenToUse);
      if (!ws) {
        stream.getTracks().forEach(track => track.stop());
        streamRef.current = null;
        captureNoticeRef.current = '';
        return;
      }
      wsRef.current = ws;

      // 4. Setup AudioContext to capture raw PCM data
      const audioContext = new AudioContext({ sampleRate: 16000 });
      const source = audioContext.createMediaStreamSource(audioStream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      
      source.connect(processor);
      processor.connect(audioContext.destination); // Required for Chrome to fire onaudioprocess

      processor.onaudioprocess = (e) => {
        if (ws.readyState === WebSocket.OPEN) {
          const inputData = e.inputBuffer.getChannelData(0);
          
          // Convert Float32Array (browser audio format) to Int16Array (Aliyun PCM format)
          const pcmData = new Int16Array(inputData.length);
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]));
            pcmData[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          
          ws.send(pcmData.buffer);
        }
      };

      // Store references to clean up later
      (window as any).audioContext = audioContext;
      (window as any).audioProcessor = processor;
      (window as any).audioSource = source;

      setIsCapturing(true);

    } catch (err) {
      console.error("Error starting capture:", err);
      setRecordingStatus("启动失败: " + (err as Error).message);
    }
  }

  const stopCapture = () => {
    flushPendingQuestionNow();

    // Stop AudioContext
    if ((window as any).audioProcessor) {
      (window as any).audioProcessor.disconnect();
      (window as any).audioSource.disconnect();
      (window as any).audioContext.close();
      (window as any).audioProcessor = null;
      (window as any).audioSource = null;
      (window as any).audioContext = null;
    }

    // Stop Stream
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    
    // Stop WebSocket
    if (wsRef.current) {
       const stopFrame = {
        header: {
          appkey: aliyunAppKey,
          message_id: crypto.randomUUID().replace(/-/g, ''),
          task_id: crypto.randomUUID().replace(/-/g, ''),
          namespace: "SpeechTranscriber",
          name: "StopTranscription"
        }
      };
      if (wsRef.current.readyState === WebSocket.OPEN) {
         wsRef.current.send(JSON.stringify(stopFrame));
         // Close after a short delay to allow final results to arrive
         setTimeout(() => {
           wsRef.current?.close();
           wsRef.current = null;
         }, 1000);
      } else {
         wsRef.current.close();
         wsRef.current = null;
      }
    }

    captureNoticeRef.current = '';
    setIsCapturing(false);
    setRecordingStatus("已停止");
  }

  const logAiInteraction = async (payload: Record<string, unknown>) => {
    try {
      const result = await window.electron.logAiInteraction(payload)
      if (!result?.ok) {
        console.warn('AI interaction log was not saved:', result?.error)
      }
    } catch (error) {
      console.warn('AI interaction log failed:', error)
    }
  }

  const analyzeContext = async (text: string, options?: string | AnalyzeOptions) => {
    const optionObject = typeof options === 'object' ? options : undefined
    const imageDataUrl = typeof options === 'string' ? options : optionObject?.imageDataUrl
    const rawPrompt = Boolean(optionObject?.rawPrompt)
    const interactionId = createClientLogId('interaction')
    const startedAtMs = Date.now()
    const startedAt = new Date(startedAtMs).toISOString()
    const sourceType =
      optionObject?.sourceType ||
      (imageDataUrl ? 'image' : rawPrompt ? 'raw-prompt' : 'question-text')
    const activeApiKey = getActiveApiKey().trim()
    if (!activeApiKey) return false;
    if (!selectedModel.trim()) {
      setSuggestion(prev => [...prev, "发生错误：请先填写模型名称"]);
      return false;
    }
    if (imageDataUrl && provider !== 'openai') {
      setSuggestion(prev => [...prev, "发生错误：截图识题目前请切换到 OpenAI，并选择支持图片输入的模型"]);
      return false;
    }

    let logBase: Record<string, unknown> | null = null

    try {
      setSuggestion(prev => [...prev, "正在分析中..."]);
      
      const systemPrompt = buildSystemPrompt();

      const messages: ChatMessage[] = [
        { role: "system", content: systemPrompt }
      ];

      const recentHistory = conversationHistory.slice(-10);
      messages.push(...recentHistory);

      const currentPrompt = imageDataUrl
        ? text
        : rawPrompt
          ? text
          : `会议中对方刚刚说了："${text}"`
      const currentMessage: TextChatMessage = { role: "user", content: currentPrompt };

      if (imageDataUrl) {
        messages.push({
          role: "user",
          content: [
            { type: "text", text: currentPrompt },
            { type: "image_url", image_url: { url: imageDataUrl, detail: "high" } },
          ],
        });
      } else {
        messages.push(currentMessage);
      }

      setConversationHistory(prev => [...prev, currentMessage]);

      const modelName = selectedModel.trim()
      const label = `[${getProviderLabel()} ${modelName}]`
      const requestBody =
        provider === 'minimax'
          ? { model: modelName, messages: messages, stream: true, max_tokens: 16384 }
          : { model: modelName, messages: messages, stream: true, max_completion_tokens: 4096 }

      logBase = {
        interactionId,
        startedAt,
        provider,
        providerLabel: getProviderLabel(),
        model: modelName,
        sourceType,
        sourceLabel: optionObject?.sourceLabel,
        rawPrompt,
        hasImage: Boolean(imageDataUrl),
        captureId: optionObject?.captureId,
        captureImagePath: optionObject?.captureImagePath,
        captureMetadataPath: optionObject?.captureMetadataPath,
        imageSizeBytes: optionObject?.imageSizeBytes,
        webpageUrl: optionObject?.webpageUrl,
        inputText: text,
        promptText: currentPrompt,
        recentHistoryCount: recentHistory.length,
        messages: messages.map(sanitizeMessageForLog),
        requestBody: {
          ...requestBody,
          messages: messages.map(sanitizeMessageForLog),
        },
        extraLog: optionObject?.extraLog,
      }

      await logAiInteraction({
        ...logBase,
        status: 'started',
      })

      setSuggestion(prev => {
        const newSuggestions = [...prev];
        newSuggestions[newSuggestions.length - 1] = `${label}\n`;
        return newSuggestions;
      });

      // 流式输出节流：用 requestAnimationFrame 合并高频 chunk，
      // 避免每个 token 都 setState 触发整页重渲染（长回答下明显更顺滑）。
      let latestRendered = `${label}\n`
      let rafScheduled = false
      const flushSuggestion = () => {
        rafScheduled = false
        setSuggestion(prev => {
          const newSuggestions = [...prev]
          newSuggestions[newSuggestions.length - 1] = latestRendered
          return newSuggestions
        })
      }
      const updateSuggestionContent = (content: string) => {
        latestRendered = `${label}\n${content}`
        if (!rafScheduled) {
          rafScheduled = true
          requestAnimationFrame(flushSuggestion)
        }
      }

      const streamResult = await streamChatCompletion(provider, activeApiKey, requestBody, updateSuggestionContent, {
        trackActive: true,
        timeoutMs: 120000,
        retries: 1,
      })
      const fullResponse = streamResult.fullResponse
      const isTruncated = streamResult.isTruncated

      if (!fullResponse.trim()) {
        updateSuggestionContent('未返回内容');
      }
      // 确保最后一帧内容一定落地（此时可能还有一个 rAF 在排队）
      flushSuggestion()

      if (isTruncated) {
        console.warn("Model output reached length limit for this round.");
      }

      // After streaming is complete, save the full response to history
      setConversationHistory(prev => [...prev, { role: "assistant", content: fullResponse }]);
      await logAiInteraction({
        ...logBase,
        status: 'success',
        endedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAtMs,
        response: fullResponse,
        responseLength: fullResponse.length,
        truncated: isTruncated,
      })
      return true

    } catch (error: any) {
      console.error("API Error:", error);
      setSuggestion(prev => {
        const newSuggestions = [...prev];
        newSuggestions[newSuggestions.length - 1] = "发生错误：" + (error.message || "未知错误");
        return newSuggestions;
      });
      await logAiInteraction({
        ...(logBase || {
          interactionId,
          startedAt,
          provider,
          providerLabel: getProviderLabel(),
          model: selectedModel.trim(),
          sourceType,
          sourceLabel: optionObject?.sourceLabel,
          rawPrompt,
          hasImage: Boolean(imageDataUrl),
          captureId: optionObject?.captureId,
          captureImagePath: optionObject?.captureImagePath,
          captureMetadataPath: optionObject?.captureMetadataPath,
          imageSizeBytes: optionObject?.imageSizeBytes,
          webpageUrl: optionObject?.webpageUrl,
          inputText: text,
          extraLog: optionObject?.extraLog,
        }),
        status: 'error',
        endedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAtMs,
        error: {
          message: error?.message || '未知错误',
          stack: error?.stack,
        },
      })
      return false
    }
  }

  const captureScreenAndAnswer = async () => {
    if (isCapturingScreen) return

    if (provider !== 'openai') {
      const message = '截图识题目前请切换到 OpenAI，并选择支持图片输入的模型'
      setScreenCaptureStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return
    }

    if (!openaiApiKey.trim()) {
      const message = '请先填写 OpenAI API Key'
      setScreenCaptureStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return
    }

    if (!selectedModel.trim()) {
      const message = '请先填写模型名称'
      setScreenCaptureStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return
    }

    setIsCapturingScreen(true)
    setScreenCaptureStatus('正在截取屏幕内容...')

    try {
      let sourceId = selectedVisualSourceId
      if (!sourceId) {
        const sources = await refreshVisualSources(true)
        sourceId = sources[0]?.id || ''
      }

      const result = await window.electron.captureVisualSource({ sourceId: sourceId || undefined })
      if (!result?.ok || !result.dataUrl) {
        throw new Error(result?.error || '截图失败')
      }

      setSelectedVisualSourceId(result.sourceId || sourceId)
      setScreenPreview(result.dataUrl)

      const sourceName = result.sourceName || '当前屏幕'
      setScreenCaptureStatus(`已截取 ${sourceName}，正在识别题目并生成回答...`)
      setTranscript(prev => [...prev.slice(-4), `屏幕: 已截取 ${sourceName}，正在识别题目...`])
      if (result.logWarning) {
        console.warn('Screenshot was captured but debug log was not fully saved:', result.logWarning)
      }

      const answered = await analyzeContext(SCREEN_QUESTION_PROMPT, {
        imageDataUrl: result.dataUrl,
        sourceType: 'screen-capture',
        sourceLabel: sourceName,
        captureId: result.captureId,
        captureImagePath: result.imagePath,
        captureMetadataPath: result.captureMetadataPath,
        imageSizeBytes: result.imageSizeBytes,
        extraLog: {
          requestedSourceId: sourceId || undefined,
          actualSourceId: result.sourceId,
          selfWindowHidden: result.selfWindowHidden,
        },
      })
      setScreenCaptureStatus(
        answered
          ? `已发送 ${sourceName} 给 OpenAI 识别，答案见右侧`
          : `已截取 ${sourceName}，但模型调用失败，请查看右侧错误信息`
      )
    } catch (error: any) {
      const message = error?.message || '截图识题失败'
      setScreenCaptureStatus(`截图识题失败：${message}`)
      setSuggestion(prev => [...prev, `发生错误：截图识题失败：${message}`])
    } finally {
      setIsCapturingScreen(false)
    }
  }

  const captureCurrentBrowserAndAnswer = async () => {
    if (isCapturingScreen) return

    if (provider !== 'openai') {
      const message = '读取当前网页画面需要使用 OpenAI，并选择支持图片输入的模型'
      setWebpageStatus(message)
      setScreenCaptureStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return
    }

    if (!openaiApiKey.trim()) {
      const message = '请先填写 OpenAI API Key'
      setWebpageStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return
    }

    if (!selectedModel.trim()) {
      const message = '请先填写模型名称'
      setWebpageStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return
    }

    setIsCapturingScreen(true)
    setWebpageStatus('正在查找当前浏览器窗口...')
    setScreenCaptureStatus('正在查找当前浏览器窗口...')

    try {
      const sources = await refreshVisualSources(true)
      const browserSource = sources.find(isLikelyBrowserSource)
      const fallbackScreen = sources.find(source => source.id.startsWith('screen:'))
      const sourceToCapture = browserSource || fallbackScreen || sources[0]

      if (!sourceToCapture) {
        throw new Error('没有发现可截取的浏览器窗口或屏幕')
      }

      setSelectedVisualSourceId(sourceToCapture.id)
      if (!browserSource) {
        setWebpageStatus('未明确找到浏览器窗口，已改为截取当前屏幕画面...')
      } else {
        setWebpageStatus(`已找到浏览器窗口：${browserSource.name}，正在截取画面...`)
      }

      const result = await window.electron.captureVisualSource({ sourceId: sourceToCapture.id })
      if (!result?.ok || !result.dataUrl) {
        throw new Error(result?.error || '浏览器画面截取失败')
      }

      const sourceName = result.sourceName || sourceToCapture.name || '当前浏览器画面'
      setScreenPreview(result.dataUrl)
      setScreenCaptureStatus(`已截取 ${sourceName}，正在识别网页题目...`)
      setWebpageStatus(`已截取 ${sourceName}，正在识别网页题目...`)
      setTranscript(prev => [...prev.slice(-4), `网页: 已截取 ${sourceName}，正在识别题目...`])
      if (result.logWarning) {
        console.warn('Browser screenshot was captured but debug log was not fully saved:', result.logWarning)
      }

      const answered = await analyzeContext(CURRENT_BROWSER_SCREEN_PROMPT, {
        imageDataUrl: result.dataUrl,
        sourceType: 'current-browser-screenshot',
        sourceLabel: sourceName,
        captureId: result.captureId,
        captureImagePath: result.imagePath,
        captureMetadataPath: result.captureMetadataPath,
        imageSizeBytes: result.imageSizeBytes,
        extraLog: {
          requestedSourceId: sourceToCapture.id,
          actualSourceId: result.sourceId,
          usedBrowserWindowSource: Boolean(browserSource),
          selfWindowHidden: result.selfWindowHidden,
        },
      })
      setWebpageStatus(
        answered
          ? `已读取 ${sourceName} 的当前显示内容，答案见右侧`
          : `已截取 ${sourceName}，但模型调用失败，请查看右侧错误信息`
      )
    } catch (error: any) {
      const message = error?.message || '读取当前网页画面失败'
      setWebpageStatus(`读取当前网页画面失败：${message}`)
      setScreenCaptureStatus(`读取当前网页画面失败：${message}`)
      setSuggestion(prev => [...prev, `发生错误：读取当前网页画面失败：${message}`])
    } finally {
      setIsCapturingScreen(false)
    }
  }

  const sendWebpageContentToModel = async (payload: {
    sourceLabel: string
    url?: string
    title?: string
    content: string
    truncated?: boolean
  }) => {
    const cleanContent = payload.content.trim()
    if (!cleanContent) {
      setWebpageStatus('没有读取到可分析的网页正文')
      setSuggestion(prev => [...prev, '发生错误：没有读取到可分析的网页正文'])
      return false
    }

    if (!getActiveApiKey().trim()) {
      const message = `请先填写 ${getProviderLabel()} API Key`
      setWebpageStatus(message)
      setSuggestion(prev => [...prev, `发生错误：${message}`])
      return false
    }

    const clippedContent = cleanContent.slice(0, WEBPAGE_CONTENT_MAX_CHARS)
    const wasTruncated = Boolean(payload.truncated || cleanContent.length > WEBPAGE_CONTENT_MAX_CHARS)
    const titleLine = payload.title ? `标题：${payload.title}\n` : ''
    const urlLine = payload.url ? `URL：${payload.url}\n` : ''
    const prompt = `请阅读下面抓取到的网页内容，先识别其中最像题目、题干、作业题、会议问题或需要回答的问题的部分，然后直接给出答案。
如果网页里有多个题目，优先回答最主要、最靠前、最完整的题目。
回答开头请用一行写“识别到的问题：...”，随后按照问题难度给出简短或分点的答案。
如果没有识别到明确题目，请说明你看到的核心内容，并给出可能的回答方向。

${titleLine}${urlLine}${wasTruncated ? '说明：网页内容较长，以下只截取前半部分。\n' : ''}网页正文：
${clippedContent}`

    setWebpagePreview(clippedContent)
    setTranscript(prev => [...prev.slice(-4), `网页: 已读取 ${payload.title || payload.url || payload.sourceLabel}，正在识别题目...`])
    const answered = await analyzeContext(prompt, {
      rawPrompt: true,
      sourceType: 'webpage-text',
      sourceLabel: payload.sourceLabel,
      webpageUrl: payload.url,
      extraLog: {
        title: payload.title,
        contentChars: cleanContent.length,
        clippedChars: clippedContent.length,
        truncated: wasTruncated,
      },
    })
    setWebpageStatus(
      answered
        ? `已发送 ${payload.sourceLabel} 给 ${getProviderLabel()}，答案见右侧`
        : `已读取 ${payload.sourceLabel}，但模型调用失败，请查看右侧错误信息`
    )
    return answered
  }

  const fetchWebpageAndAnswer = async (urlOverride?: string, keepLoading = false) => {
    if (isFetchingWebpage && !keepLoading) return

    const targetUrl = (urlOverride || webpageUrl).trim()
    if (!targetUrl) {
      setWebpageStatus('请先输入网页 URL，或复制网页链接后点“读剪贴板并作答”')
      return
    }

    if (!keepLoading) {
      setIsFetchingWebpage(true)
    }
    setWebpageStatus('正在抓取网页内容...')

    try {
      const result = await window.electron.fetchWebpageContent({ url: targetUrl })
      if (!result?.ok || !result.content) {
        throw new Error(result?.error || '网页抓取失败')
      }

      setWebpageUrl(result.url || targetUrl)
      setWebpageStatus(`已读取网页内容，正在识别题目...${result.truncated ? '（内容较长，已截断）' : ''}`)
      await sendWebpageContentToModel({
        sourceLabel: result.title || result.url || targetUrl,
        url: result.url || targetUrl,
        title: result.title,
        content: result.content,
        truncated: result.truncated,
      })
    } catch (error: any) {
      const message = error?.message || '网页抓取失败'
      setWebpageStatus(`网页识题失败：${message}`)
      setSuggestion(prev => [...prev, `发生错误：网页识题失败：${message}`])
    } finally {
      if (!keepLoading) {
        setIsFetchingWebpage(false)
      }
    }
  }

  const readClipboardWebpageAndAnswer = async () => {
    if (isFetchingWebpage) return

    setIsFetchingWebpage(true)
    setWebpageStatus('正在读取剪贴板...')

    try {
      const clipboardText = (await window.electron.getClipboardText()).trim()
      if (!clipboardText) {
        throw new Error('剪贴板里没有文字或链接')
      }

      if (isLikelyWebUrl(clipboardText)) {
        setWebpageUrl(clipboardText)
        await fetchWebpageAndAnswer(clipboardText, true)
        return
      }

      setWebpageStatus('已读取剪贴板文字，正在识别题目...')
      await sendWebpageContentToModel({
        sourceLabel: '剪贴板网页内容',
        content: clipboardText,
        truncated: clipboardText.length > WEBPAGE_CONTENT_MAX_CHARS,
      })
    } catch (error: any) {
      const message = error?.message || '读取剪贴板失败'
      setWebpageStatus(`剪贴板识题失败：${message}`)
      setSuggestion(prev => [...prev, `发生错误：剪贴板识题失败：${message}`])
    } finally {
      setIsFetchingWebpage(false)
    }
  }

  const answerCurrentWebpageSmart = async () => {
    if (isFetchingWebpage || isCapturingScreen) return

    setWebpageStatus('正在智能读取当前网页：优先检查剪贴板全文/链接...')

    try {
      const clipboardText = (await window.electron.getClipboardText()).trim()

      if (clipboardText) {
        if (isLikelyWebUrl(clipboardText)) {
          setWebpageUrl(clipboardText)
          setWebpageStatus('剪贴板里发现网页链接，正在抓取网页全文...')
          await fetchWebpageAndAnswer(clipboardText)
          return
        }

        if (clipboardText.length >= LONG_WEBPAGE_CLIPBOARD_MIN_CHARS) {
          setWebpageStatus('剪贴板里发现较长网页内容，正在按全文模式识别题目...')
          await sendWebpageContentToModel({
            sourceLabel: '剪贴板网页全文',
            content: clipboardText,
            truncated: clipboardText.length > WEBPAGE_CONTENT_MAX_CHARS,
          })
          return
        }
      }
    } catch {
      // Clipboard is only a convenience path; fall back to visible-page capture.
    }

    setWebpageStatus('剪贴板没有可用全文，改为识别当前浏览器可见画面...')
    await captureCurrentBrowserAndAnswer()
  }

  useEffect(() => {
    const unsubscribe = window.electron.onOverlayShortcut((action) => {
      if (!isOverlay) return

      if (action === 'screen-answer') {
        captureScreenAndAnswer()
      } else if (action === 'smart-webpage') {
        answerCurrentWebpageSmart()
      } else if (action === 'exit-overlay') {
        toggleOverlay()
      }
    })

    return unsubscribe
  }, [isOverlay, isCapturingScreen, isFetchingWebpage, provider, selectedModel, openaiApiKey, webpageUrl, visualSources, selectedVisualSourceId])

  // Handle manual text submission for fallback
  const handleManualSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const text = formData.get('manualText') as string;
    if (text.trim()) {
      setTranscript(prev => [...prev.slice(-4), `对方(手动输入): ${text}`]);
      analyzeContext(text, {
        sourceType: 'manual-main',
        sourceLabel: 'main manual input',
      });
      e.currentTarget.reset();
    }
  };

  const handleOverlayManualSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const text = String(formData.get('overlayManualText') || '').trim()
    if (!text) return

    setTranscript(prev => [...prev.slice(-4), `对方(悬浮手动输入): ${text}`])
    analyzeContext(text, {
      sourceType: 'manual-overlay',
      sourceLabel: 'overlay manual input',
    })
    e.currentTarget.reset()
  }

  const visibleHistoryRecords = includeConnectionTests
    ? historyRecords
    : historyRecords.filter(record => record.sourceType !== 'model-connection-test')
  const historySessionGroups = buildHistorySessionGroups(visibleHistoryRecords)
  const selectedHistorySession = historySessionGroups.find(group => group.sessionId === selectedHistorySessionId)
  const selectedHistoryModelSummary = getHistoryModelSummary(selectedHistorySessionDetails)
  const selectedHistoryLogPath = getHistoryLogPath(selectedHistorySessionDetails)
  const getCheckStatusLabel = (status: FirstRunCheckStatus) =>
    status === 'pass' ? '通过' :
    status === 'fail' ? '失败' :
    status === 'checking' ? '检测中' : '未检测'
  const getCheckStatusColor = (status: FirstRunCheckStatus) =>
    status === 'pass' ? 'var(--ok)' :
    status === 'fail' ? 'var(--danger-text)' :
    status === 'checking' ? 'var(--accent-hover)' : 'var(--text-dim)'
  const responseCompletenessNumber = clampNumber(Number(responseCompleteness), 0, 100)

  if (isOverlay) {
    return (
      <div className="overlay-container" style={{ padding: '10px', height: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: 'rgba(0,0,0,0.8)', color: 'white' }}>
        {/* Scrollable AI Suggestions */}
        <div style={{ 
          flex: 1, 
          overflowY: 'auto', 
          backgroundColor: 'var(--bg-1)', 
          padding: '15px', 
          borderRadius: '6px',
          fontSize: '15px',
          lineHeight: '1.6',
          boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.3)'
        }} ref={overlaySuggestionScrollRef} onScroll={() => handleSuggestionScroll('overlay')} role="log" aria-live="polite">
          <SuggestionView suggestions={suggestion} isGenerating={isGenerating} variant="overlay" />
        </div>

        <div className="overlay-status-line">
          {transcript.length > 0 ? transcript[transcript.length - 1] : "等待语音..."}
        </div>

        <div className="overlay-topbar">
          <form onSubmit={handleOverlayManualSubmit} className="overlay-manual-form">
            <input
              type="text"
              name="overlayManualText"
              placeholder="手动输入问题，按回车发送..."
            />
            <button type="submit">
              发送
            </button>
          </form>
          <div className="overlay-actions">
            <button
              onClick={captureScreenAndAnswer}
              disabled={isCapturingScreen}
            >
              {isCapturingScreen ? '识别中...' : 'F1 截图作答'}
            </button>
            <button
              onClick={answerCurrentWebpageSmart}
              disabled={isCapturingScreen || isFetchingWebpage}
            >
              {isCapturingScreen || isFetchingWebpage ? '读取中...' : 'F3 智能网页作答'}
            </button>
            <button onClick={toggleOverlay}>F4 退出悬浮</button>
            {isGenerating && (
              <button onClick={cancelActiveGeneration} className="overlay-danger-button">停止生成</button>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="container">
      <header className="workbench-hero">
        <div className="workbench-hero-copy">
          <h1>网络会议助手</h1>
        </div>
        <div className="workbench-primary-actions">
          <button type="button" onClick={isCapturing ? stopCapture : startCapture}>
            {isCapturing ? '停止助手' : '启动助手'}
          </button>
          <button type="button" onClick={toggleOverlay}>
            悬浮模式
          </button>
        </div>
        <div className="workbench-check-panel">
          <div className="workbench-check-header">
            <div>
              <div className="workbench-check-title">首次启动检查</div>
              <div className="workbench-check-subtitle">
                一次性检测模型、语音、截图和日志目录；失败项会直接显示原因。
              </div>
            </div>
            <div className="workbench-check-actions">
              <button
                type="button"
                onClick={() => setShowFirstRunCheck(!showFirstRunCheck)}
              >
                {showFirstRunCheck ? '隐藏检查项' : '展开检查项'}
              </button>
              <button
                type="button"
                onClick={runFirstRunChecks}
                disabled={isRunningFirstRunChecks}
              >
                {isRunningFirstRunChecks ? '检查中...' : '开始检查'}
              </button>
            </div>
          </div>
          {showFirstRunCheck && (
            <>
              <div className="workbench-check-grid">
                {firstRunCheckItems.map(item => (
                  <div key={item.id} className="workbench-check-item">
                    <div className="workbench-check-item-head">
                      <span>{item.label}</span>
                      <strong style={{ color: getCheckStatusColor(item.status) }}>
                        {getCheckStatusLabel(item.status)}
                      </strong>
                    </div>
                    <div className="workbench-check-detail">{item.detail}</div>
                  </div>
                ))}
              </div>
              <div className="workbench-check-status">
                {firstRunCheckStatus || '建议第一次发给其他电脑使用前先跑一遍检查。'}
              </div>
            </>
          )}
        </div>
      </header>
      
      <div className="panel-toggle-row">
        <button
          type="button"
          className={showSettings ? 'active' : ''}
          aria-pressed={showSettings}
          onClick={() => openWorkbenchPanel('settings')}
        >
          配置
        </button>
        <button
          type="button"
          className={showPromptSettings ? 'active' : ''}
          aria-pressed={showPromptSettings}
          onClick={() => openWorkbenchPanel('prompt')}
        >
          系统提示词
        </button>
        <button
          type="button"
          className={showContextSettings ? 'active' : ''}
          aria-pressed={showContextSettings}
          onClick={() => openWorkbenchPanel('context')}
        >
          会议上下文
        </button>
        <button
          type="button"
          className={showHistoryPanel ? 'active' : ''}
          aria-pressed={showHistoryPanel}
          onClick={() => openWorkbenchPanel('history')}
        >
          历史记录
        </button>
      </div>

      {showSettings && (
        <div className="setup" style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: '8px', marginBottom: '20px', width: '100%', maxWidth: '600px', boxSizing: 'border-box', border: '1px solid #444' }}>
          <div style={{ marginBottom: '0.9rem', padding: '10px 12px', border: '1px solid var(--border-strong)', borderRadius: '10px', backgroundColor: 'var(--bg-2)', color: 'var(--text-muted)', fontSize: '12px', lineHeight: '1.6', wordBreak: 'break-all' }}>
            <div style={{ color: runtimeInfo?.portable ? 'var(--ok)' : 'var(--warn)', fontWeight: 700, marginBottom: '4px' }}>
              {runtimeInfo?.portable ? '便携模式已启用' : '当前不是便携数据模式'}
            </div>
            <div>配置和日志目录：{runtimeInfo?.userDataPath || '读取中...'}</div>
            {runtimeInfo?.isPackaged && !runtimeInfo.portable && (
              <div>提示：如果程序目录不可写，会自动回退到系统用户数据目录。</div>
            )}
          </div>
          <div style={{ marginBottom: '0.9rem', padding: '10px 12px', border: '1px solid var(--border-strong)', borderRadius: '10px', backgroundColor: 'var(--bg-2)', color: 'var(--text-muted)', fontSize: '12px', lineHeight: '1.6' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '8px' }}>
              <div>
                <div style={{ color: 'var(--text-strong)', fontWeight: 700 }}>本地配置导入/导出</div>
                <div style={{ color: 'var(--text-dim)' }}>配置文件会包含你填写的模型 Key、阿里云凭证、提示词和上下文，请只保存在可信设备。</div>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button type="button" onClick={importLocalConfig} style={{ padding: '7px 10px', backgroundColor: 'var(--bg-3)', color: '#fff', border: 'none', borderRadius: '5px', cursor: 'pointer' }}>
                  导入配置
                </button>
                <button type="button" onClick={exportLocalConfig} style={{ padding: '7px 10px', backgroundColor: '#18b59c', color: 'var(--accent-ink)', border: 'none', borderRadius: '5px', cursor: 'pointer' }}>
                  导出配置
                </button>
              </div>
            </div>
            <div style={{ color: 'var(--text-dim)', wordBreak: 'break-all' }}>{configStatus || '源码中不再内置真实 API Key；新电脑可通过导入配置快速恢复。'}</div>
          </div>
          <div style={{ marginBottom: '0.5rem', fontSize: '13px', color: 'var(--text-muted)' }}>回复模型提供商</div>
          <select
            value={provider}
            onChange={(e) => handleProviderChange(e.target.value as LLMProvider)}
            style={{ marginBottom: '0.75rem', padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--field-bg)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '4px' }}
          >
            <option value="minimax">MiniMax</option>
            <option value="openai">OpenAI</option>
          </select>

          <div style={{ marginBottom: '0.5rem', fontSize: '13px', color: 'var(--text-muted)' }}>模型名称</div>
          <select
            value={selectedModel}
            onChange={(e) => handleSelectedModelChange(e.target.value)}
            style={{ marginBottom: '0.5rem', padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--field-bg)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '4px' }}
          >
            {getDisplayedProviderModelOptions(provider).map(m => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
            <button
              type="button"
              onClick={() => refreshProviderModels(provider)}
              disabled={isRefreshingModels}
              style={{ padding: '6px 10px', backgroundColor: 'var(--bg-3)', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
            >
              {isRefreshingModels ? '更新中...' : '更新最新10个模型'}
            </button>
            <span style={{ color: 'var(--text-dim)', fontSize: '12px' }}>
              {modelListStatus || '使用当前 key 自动拉取可用模型'}
            </span>
          </div>
          <input 
            type="text" 
            placeholder="可手动输入模型名称（覆盖上方下拉）"
            value={selectedModel}
            onChange={(e) => handleSelectedModelChange(e.target.value)}
            style={{ marginBottom: '0.5rem', padding: '8px', width: '100%', boxSizing: 'border-box' }}
          />
          <input
            type="password"
            placeholder="请输入 MiniMax API Key"
            value={minimaxApiKey}
            onChange={(e) => setMinimaxApiKey(e.target.value)}
            style={{ marginBottom: '0.5rem', padding: '8px', width: '100%', boxSizing: 'border-box', border: provider === 'minimax' ? '1px solid var(--ok)' : '1px solid var(--border-line)' }}
          />
          <input
            type="password"
            placeholder="请输入 OpenAI API Key"
            value={openaiApiKey}
            onChange={(e) => setOpenaiApiKey(e.target.value)}
            style={{ marginBottom: '0.75rem', padding: '8px', width: '100%', boxSizing: 'border-box', border: provider === 'openai' ? '1px solid var(--ok)' : '1px solid var(--border-line)' }}
          />
          <div style={{ display: 'flex', gap: '8px', marginBottom: '0.75rem' }}>
            <button
              type="button"
              onClick={testModelConnection}
              disabled={isTestingConnection}
              style={{ padding: '8px 10px', background: 'var(--button-fill-strong)', color: 'var(--accent-ink)', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
            >
              {isTestingConnection ? '测试中...' : '测试模型连通性'}
            </button>
            <div style={{ alignSelf: 'center', color: 'var(--text-muted)', fontSize: '12px' }}>
              {connectionTestStatus || '可先点测试，确认模型可用后再开始'}
            </div>
          </div>
          <input 
            type="text" 
            placeholder="请输入阿里云 AppKey" 
            value={aliyunAppKey}
            onChange={(e) => setAliyunAppKey(e.target.value)}
            style={{ marginBottom: '0.5rem', padding: '8px', width: '100%', boxSizing: 'border-box' }}
          />
          <input
            type="text"
            placeholder="请输入阿里云 AccessKey ID（用于自动获取 Token）"
            value={aliyunAccessKeyId}
            onChange={(e) => setAliyunAccessKeyId(e.target.value)}
            style={{ marginBottom: '0.5rem', padding: '8px', width: '100%', boxSizing: 'border-box' }}
          />
          <input
            type="password"
            placeholder="请输入阿里云 AccessKey Secret（用于自动获取 Token）"
            value={aliyunAccessKeySecret}
            onChange={(e) => setAliyunAccessKeySecret(e.target.value)}
            style={{ marginBottom: '0.5rem', padding: '8px', width: '100%', boxSizing: 'border-box' }}
          />
          <div style={{ display: 'flex', gap: '8px', marginBottom: '0.5rem' }}>
            <button
              type="button"
              onClick={() => refreshAliyunToken(false).catch(() => {})}
              disabled={isRefreshingAliyunToken || !hasAliyunCredentials}
              style={{ padding: '8px 10px', backgroundColor: '#18b59c', color: 'var(--accent-ink)', border: 'none', borderRadius: '4px', cursor: hasAliyunCredentials ? 'pointer' : 'not-allowed', opacity: hasAliyunCredentials ? 1 : 0.6 }}
            >
              {isRefreshingAliyunToken ? '获取中...' : '自动获取阿里云 Token'}
            </button>
            <div style={{ alignSelf: 'center', color: 'var(--text-muted)', fontSize: '12px' }}>
              {aliyunTokenStatus || '填写 AccessKey 后可自动获取并填充 Token'}
            </div>
          </div>
          <input 
            type="text" 
            placeholder="请输入阿里云 Token" 
            value={aliyunToken}
            onChange={(e) => setAliyunToken(e.target.value)}
            style={{ marginBottom: '0.75rem', padding: '8px', width: '100%', boxSizing: 'border-box' }}
          />
          <div style={{ marginTop: '-0.35rem', marginBottom: '0.75rem', fontSize: '12px', color: 'var(--text-dim)' }}>
            当前 Token 到期时间：{formatAliyunTokenExpireTime()}
          </div>
          <div style={{ marginBottom: '0.5rem', fontSize: '13px', color: 'var(--text-muted)' }}>语音响应策略</div>
          <div style={{ padding: '10px 12px', border: '1px solid var(--border-strong)', borderRadius: '8px', backgroundColor: 'var(--bg-2)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '12px', marginBottom: '8px' }}>
              <span>响应更快</span>
              <span>{responseCompletenessNumber}</span>
              <span>问题更完整</span>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={responseCompletenessNumber}
              onChange={(e) => setResponseCompleteness(e.target.value)}
              style={{ width: '100%' }}
            />
            <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.5' }}>
              当前后台参数：静音 {formatDelaySeconds(effectiveTranscriptSilenceMs)} 秒后先判为一段；随后等待 {formatDelaySeconds(effectiveQuestionMergeWindowMs)} 秒内的补充语句并入同一题。拉到最左会接近立即响应，拉到右侧更适合会议中的长问题。
            </div>
          </div>
        </div>
      )}

      {showContextSettings && (
        <div className="context-setup" style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: '8px', marginBottom: '20px', width: '100%', maxWidth: '800px', boxSizing: 'border-box', border: '1px solid #444', display: 'flex', gap: '15px' }}>
          <div style={{ flex: 1 }}>
            <div style={{ marginBottom: '5px', fontSize: '14px', color: 'var(--text-muted)' }}>会议背景与议题:</div>
            <textarea 
              placeholder="请填写会议背景、议题和参会方关注点，帮助 AI 理解讨论内容..."
              value={jobDescription}
              onChange={(e) => setJobDescription(e.target.value)}
              style={{ width: '100%', height: '120px', padding: '10px', backgroundColor: 'var(--surface)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '4px', resize: 'vertical', boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ marginBottom: '5px', fontSize: '14px', color: 'var(--text-muted)' }}>个人或团队资料:</div>
            <textarea 
              placeholder="请填写你的职责、项目背景或团队资料，帮助 AI 给出更贴合的回答..."
              value={personalResume}
              onChange={(e) => setPersonalResume(e.target.value)}
              style={{ width: '100%', height: '120px', padding: '10px', backgroundColor: 'var(--surface)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '4px', resize: 'vertical', boxSizing: 'border-box' }}
            />
          </div>
        </div>
      )}

      {showPromptSettings && (
        <div className="prompt-setup" style={{ backgroundColor: 'var(--field-bg)', padding: '20px', borderRadius: '8px', marginBottom: '20px', width: '100%', maxWidth: '900px', boxSizing: 'border-box', border: '1px solid #444' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '12px' }}>
            <div style={{ fontSize: '14px', color: 'var(--text-muted)', fontWeight: 600 }}>发送给大模型的系统提示词模板</div>
            <button
              type="button"
              onClick={() => setSystemPromptTemplate(DEFAULT_SYSTEM_PROMPT_TEMPLATE)}
              style={{ padding: '6px 10px', backgroundColor: 'var(--bg-3)', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap' }}
            >
              恢复默认
            </button>
          </div>
          <div style={{ marginBottom: '8px', fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.5' }}>
            这里的内容会作为系统提示词发送给大模型。会议背景、议题和个人或团队资料会在发送时自动整合进去；最近对话会作为单独上下文一并发送。如果当前还没有填写会议上下文，那么实际发送内容基本就等于你现在编辑的这段模板。
          </div>
          <textarea
            value={systemPromptTemplate}
            onChange={(e) => setSystemPromptTemplate(e.target.value)}
            style={{ width: '100%', minHeight: '220px', padding: '12px', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '6px', resize: 'vertical', boxSizing: 'border-box', lineHeight: '1.6' }}
          />
        </div>
      )}

      {showHistoryPanel && (
        <div className="history-panel" style={{ backgroundColor: 'var(--field-bg)', padding: '16px', borderRadius: '8px', marginBottom: '20px', width: '100%', maxWidth: '1100px', boxSizing: 'border-box', border: '1px solid #444' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '12px', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-strong)' }}>历史会议记录</div>
              <div style={{ marginTop: '4px', fontSize: '12px', color: 'var(--text-dim)' }}>
                读取本机 ai-debug-logs 中保存的问题、模型回复和截图输入。
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '12px' }}>
                <input
                  type="checkbox"
                  checked={includeConnectionTests}
                  onChange={(e) => setIncludeConnectionTests(e.target.checked)}
                />
                包含连通性测试
              </label>
              <button
                type="button"
                onClick={() => loadHistoryRecords(false)}
                disabled={isLoadingHistory}
                style={{ padding: '7px 12px', backgroundColor: 'var(--bg-3)', color: '#fff', border: 'none', borderRadius: '5px', cursor: isLoadingHistory ? 'not-allowed' : 'pointer', opacity: isLoadingHistory ? 0.7 : 1 }}
              >
                {isLoadingHistory ? '刷新中...' : '刷新历史'}
              </button>
              <button
                type="button"
                onClick={exportAiLogs}
                disabled={isExportingLogs}
                style={{ padding: '7px 12px', backgroundColor: '#18b59c', color: 'var(--accent-ink)', border: 'none', borderRadius: '5px', cursor: isExportingLogs ? 'not-allowed' : 'pointer', opacity: isExportingLogs ? 0.7 : 1 }}
              >
                {isExportingLogs ? '导出中...' : '导出日志'}
              </button>
              <button
                type="button"
                onClick={clearAiLogs}
                disabled={isClearingLogs}
                style={{ padding: '7px 12px', backgroundColor: '#e5544b', color: '#fff', border: 'none', borderRadius: '5px', cursor: isClearingLogs ? 'not-allowed' : 'pointer', opacity: isClearingLogs ? 0.7 : 1 }}
              >
                {isClearingLogs ? '清理中...' : '清理日志'}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) 160px 160px auto', gap: '10px', alignItems: 'center', marginBottom: '10px' }}>
            <input
              type="text"
              placeholder="按问题、回复、模型、错误内容搜索..."
              value={historySearchText}
              onChange={(e) => setHistorySearchText(e.target.value)}
              style={{ padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '5px' }}
            />
            <input
              type="date"
              value={historyDateFrom}
              onChange={(e) => setHistoryDateFrom(e.target.value)}
              style={{ padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '5px' }}
            />
            <input
              type="date"
              value={historyDateTo}
              onChange={(e) => setHistoryDateTo(e.target.value)}
              style={{ padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '5px' }}
            />
            <button
              type="button"
              onClick={() => loadHistoryRecords(true)}
              disabled={isLoadingHistory}
              style={{ padding: '8px 12px', background: 'var(--button-fill-strong)', color: 'var(--accent-ink)', border: 'none', borderRadius: '5px', cursor: isLoadingHistory ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}
            >
              搜索
            </button>
          </div>

          <div style={{ marginBottom: '10px', fontSize: '12px', color: 'var(--text-dim)' }}>
            {historyStatus || '展开后会自动读取最近历史记录'}
            {logActionStatus ? `；${logActionStatus}` : ''}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 380px) 1fr', gap: '14px', alignItems: 'start' }}>
            <div style={{ border: '1px solid var(--border-line)', borderRadius: '6px', overflow: 'hidden', backgroundColor: 'var(--bg-2)' }}>
              <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border-line)', color: 'var(--text-muted)', fontSize: '12px' }}>
                共 {historySessionGroups.length} 次启动，{visibleHistoryRecords.length} 条记录
              </div>
              <div style={{ maxHeight: '520px', overflowY: 'auto' }}>
                {historySessionGroups.length > 0 ? (
                  historySessionGroups.map((session) => {
                    const isSelected = selectedHistorySessionId === session.sessionId
                    const errorCount = session.records.filter(record => record.status === 'error').length
                    const captureCount = session.records.filter(record => record.hasCapture).length
                    const sessionLabel = session.sessionName || (
                      session.isLegacy
                        ? `旧日志 ${formatHistoryTime(session.startedAt)}`
                        : `启动 ${formatHistoryTime(session.startedAt)}`
                    )

                    return (
                      <button
                        key={session.sessionId}
                        type="button"
                        onClick={() => openHistorySession(session)}
                        style={{ display: 'block', width: '100%', padding: '10px', textAlign: 'left', backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent', color: 'var(--text)', border: 'none', borderBottom: '1px solid #1f2937', cursor: 'pointer' }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginBottom: '5px' }}>
                          <span style={{ color: 'var(--accent-hover)', fontSize: '12px', fontWeight: 700 }}>{sessionLabel}</span>
                          <span style={{ color: 'var(--text-muted)', fontSize: '11px' }}>{session.records.length} 条</span>
                        </div>
                        <div style={{ color: 'var(--text-dim)', fontSize: '11px', marginBottom: '6px' }}>
                          {session.sessionName ? `${session.isLegacy ? '旧日志' : '启动'} ${formatHistoryTime(session.startedAt)}，到 ${formatHistoryTime(session.endedAt)}` : `到 ${formatHistoryTime(session.endedAt)}`}
                        </div>
                        <div style={{ color: 'var(--text-strong)', fontSize: '12px', lineHeight: '1.4' }}>
                          {session.records[0]?.inputPreview || session.records[0]?.responsePreview || '无预览内容'}
                        </div>
                        <div style={{ marginTop: '6px', color: 'var(--accent-hover)', fontSize: '11px' }}>
                          {captureCount > 0 ? `含 ${captureCount} 张截图` : '无截图'}
                          {errorCount > 0 ? ` · ${errorCount} 条错误` : ''}
                          {session.isLegacy ? ' · 未记录启动ID' : ''}
                        </div>
                      </button>
                    )
                  })
                ) : (
                  <div style={{ padding: '16px', color: '#6b7280', fontSize: '12px' }}>
                    暂无可展示的启动会话
                  </div>
                )}
              </div>
            </div>

            <div style={{ border: '1px solid var(--border-line)', borderRadius: '6px', backgroundColor: 'var(--bg-2)', minHeight: '520px', padding: '14px', boxSizing: 'border-box' }}>
              {selectedHistorySession ? (
                <div>
                  <div style={{ marginBottom: '14px', padding: '12px', border: '1px solid var(--border-strong)', borderRadius: '8px', backgroundColor: 'var(--bg-2)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '8px' }}>
                      <div style={{ color: 'var(--text-strong)', fontSize: '15px', fontWeight: 700 }}>
                        {selectedHistorySession.sessionName || (selectedHistorySession.isLegacy ? '旧日志会话' : '本次程序启动')}
                      </div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                        共 {selectedHistorySessionDetails.length || selectedHistorySession.records.length} 轮对话
                      </div>
                    </div>
                    {!selectedHistorySession.isLegacy && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px', alignItems: 'center', marginBottom: '10px' }}>
                        <input
                          type="text"
                          value={historySessionNameDraft}
                          onChange={(e) => setHistorySessionNameDraft(e.target.value)}
                          placeholder="给这次会议命名，例如：6月12日 项目评审会议"
                          maxLength={120}
                          style={{ padding: '8px 10px', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-strong)', borderRadius: '6px', boxSizing: 'border-box' }}
                        />
                        <button
                          type="button"
                          onClick={saveHistorySessionName}
                          disabled={isSavingHistorySessionName}
                          style={{ padding: '8px 12px', background: 'var(--button-fill-strong)', color: 'var(--accent-ink)', border: 'none', borderRadius: '6px', cursor: isSavingHistorySessionName ? 'not-allowed' : 'pointer', opacity: isSavingHistorySessionName ? 0.7 : 1, whiteSpace: 'nowrap' }}
                        >
                          {isSavingHistorySessionName ? '保存中...' : '保存名称'}
                        </button>
                      </div>
                    )}
                    <div style={{ color: 'var(--text-dim)', fontSize: '12px', lineHeight: '1.6', wordBreak: 'break-all' }}>
                      <div>日期：{formatHistoryTime(selectedHistorySession.startedAt)} 至 {formatHistoryTime(selectedHistorySession.endedAt)}</div>
                      <div>模型：{selectedHistoryModelSummary}</div>
                      <div>日志目录：{selectedHistoryLogPath || '暂无日志路径'}</div>
                    </div>
                  </div>

                  <div style={{ maxHeight: '640px', overflowY: 'auto', paddingRight: '4px' }}>
                    {selectedHistorySessionDetails.length > 0 ? (
                      selectedHistorySessionDetails.map((record, index) => {
                        const question = getHistoryQuestionText(record)
                        const response = getHistoryResponseText(record)
                        const errorText = getHistoryErrorText(record)

                        return (
                          <div key={String(record.interactionId || index)} style={{ marginBottom: '18px' }}>
                            {(question || record.captureDataUrl) && (
                              <div style={{ display: 'flex', justifyContent: 'flex-start', marginBottom: '10px' }}>
                                <div style={{ maxWidth: '82%', backgroundColor: '#020617', border: '1px solid #1f2937', borderRadius: '14px 14px 14px 4px', padding: '12px', color: 'var(--text)', lineHeight: '1.7' }}>
                                  <div style={{ color: 'var(--accent-hover)', fontSize: '12px', fontWeight: 700, marginBottom: '6px' }}>问题</div>
                                  {question && (
                                    <div style={{ whiteSpace: 'pre-wrap' }}>
                                      {question}
                                    </div>
                                  )}
                                  {record.captureDataUrl && (
                                    <div style={{ marginTop: question ? '10px' : 0, border: '1px solid #1f2937', borderRadius: '8px', overflow: 'hidden', backgroundColor: '#020617' }}>
                                      <img src={String(record.captureDataUrl)} alt="历史截图" style={{ display: 'block', width: '100%', maxHeight: '240px', objectFit: 'contain' }} />
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            {response && (
                              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '10px' }}>
                                <div style={{ maxWidth: '82%', backgroundColor: '#123524', border: '1px solid #1f6f45', borderRadius: '14px 14px 4px 14px', padding: '12px', color: 'var(--text)', lineHeight: '1.7' }}>
                                  <div style={{ color: 'var(--ok)', fontSize: '12px', fontWeight: 700, marginBottom: '6px' }}>AI 回复</div>
                                  {renderSuggestionMarkdown(response, `history-${record.interactionId || index}`)}
                                </div>
                              </div>
                            )}

                            {errorText && (
                              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '10px' }}>
                                <div style={{ maxWidth: '82%', whiteSpace: 'pre-wrap', color: '#fecaca', backgroundColor: '#1f1111', border: '1px solid #7f1d1d', borderRadius: '14px 14px 4px 14px', padding: '12px', lineHeight: '1.6' }}>
                                  <div style={{ color: 'var(--danger-text)', fontSize: '12px', fontWeight: 700, marginBottom: '6px' }}>调用错误</div>
                                  {errorText}
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })
                    ) : (
                      <div style={{ color: '#6b7280', fontSize: '13px' }}>
                        正在读取本次启动的对话，或该会话暂无可展示详情
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ color: '#6b7280', fontSize: '13px' }}>
                  从左侧选择一次程序启动查看完整对话
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="screen-capture-panel" style={{ backgroundColor: 'var(--field-bg)', padding: '16px', borderRadius: '8px', marginBottom: '20px', width: '100%', maxWidth: '900px', boxSizing: 'border-box', border: '1px solid #444' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '10px' }}>
          <div>
            <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-strong)' }}>屏幕题目识别</div>
            <div style={{ marginTop: '4px', fontSize: '12px', color: 'var(--text-dim)' }}>
              选择题目所在的屏幕或窗口，点击后会截取画面并交给 OpenAI 识别题目、流式生成回答。
            </div>
          </div>
          <button
            type="button"
            onClick={captureScreenAndAnswer}
            disabled={isCapturingScreen}
            style={{ padding: '8px 14px', background: 'var(--button-fill-strong)', color: 'var(--accent-ink)', border: 'none', borderRadius: '6px', cursor: isCapturingScreen ? 'not-allowed' : 'pointer', opacity: isCapturingScreen ? 0.7 : 1, whiteSpace: 'nowrap' }}
          >
            {isCapturingScreen ? '识别中...' : '截取屏幕并作答'}
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '10px', alignItems: 'center' }}>
          <select
            value={selectedVisualSourceId}
            onChange={(e) => setSelectedVisualSourceId(e.target.value)}
            style={{ padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '4px' }}
          >
            {visualSources.length === 0 && <option value="">未发现可截取来源</option>}
            {visualSources.map(source => (
              <option key={source.id} value={source.id}>{source.name}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => refreshVisualSources(false)}
            style={{ padding: '8px 10px', backgroundColor: 'var(--bg-3)', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            刷新来源
          </button>
        </div>

        <StatusBanner tone={provider === 'openai' ? 'info' : 'warn'} style={{ marginTop: '10px' }}>
          {screenCaptureStatus || (provider === 'openai' ? '截图识题需要选择支持图片输入的 OpenAI 模型。' : '截图识题目前只接入 OpenAI 图片输入；请先把回复模型提供商切换为 OpenAI。')}
        </StatusBanner>

        {screenPreview && (
          <div style={{ marginTop: '12px', border: '1px solid var(--border-line)', borderRadius: '6px', overflow: 'hidden', backgroundColor: 'var(--bg-2)' }}>
            <img src={screenPreview} alt="最近一次截屏预览" style={{ display: 'block', width: '100%', maxHeight: '220px', objectFit: 'contain' }} />
          </div>
        )}
      </div>

      <div className="webpage-capture-panel" style={{ backgroundColor: 'var(--field-bg)', padding: '16px', borderRadius: '8px', marginBottom: '20px', width: '100%', maxWidth: '900px', boxSizing: 'border-box', border: '1px solid #444' }}>
        <div style={{ marginBottom: '10px' }}>
          <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-strong)' }}>网页题目识别</div>
          <div style={{ marginTop: '4px', fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.5' }}>
            长题优先用全文模式：在浏览器里 Ctrl+A、Ctrl+C 一次，然后点“智能读取当前网页并作答”。如果剪贴板没有全文或链接，程序会退回到当前浏览器画面截图识别。
          </div>
        </div>

        <div style={{ display: 'flex', gap: '10px', marginBottom: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={answerCurrentWebpageSmart}
            disabled={isCapturingScreen || isFetchingWebpage}
            style={{ padding: '8px 12px', backgroundColor: '#18b59c', color: 'var(--accent-ink)', border: 'none', borderRadius: '6px', cursor: isCapturingScreen || isFetchingWebpage ? 'not-allowed' : 'pointer', opacity: isCapturingScreen || isFetchingWebpage ? 0.7 : 1, whiteSpace: 'nowrap' }}
          >
            {isCapturingScreen || isFetchingWebpage ? '正在读取当前网页...' : '智能读取当前网页并作答'}
          </button>
          <div style={{ alignSelf: 'center', fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.5' }}>
            顺序：剪贴板全文/链接优先，其次当前浏览器截图。长题建议先 Ctrl+A、Ctrl+C，避免多张截图。
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            fetchWebpageAndAnswer()
          }}
          style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '10px', alignItems: 'center' }}
        >
          <input
            type="text"
            placeholder="输入网页 URL，例如 https://example.com/question"
            value={webpageUrl}
            onChange={(e) => setWebpageUrl(e.target.value)}
            style={{ padding: '8px', width: '100%', boxSizing: 'border-box', backgroundColor: 'var(--bg-2)', color: '#fff', border: '1px solid var(--border-line)', borderRadius: '4px' }}
          />
          <button
            type="submit"
            disabled={isFetchingWebpage}
            style={{ padding: '8px 12px', background: 'var(--button-fill-strong)', color: 'var(--accent-ink)', border: 'none', borderRadius: '6px', cursor: isFetchingWebpage ? 'not-allowed' : 'pointer', opacity: isFetchingWebpage ? 0.7 : 1, whiteSpace: 'nowrap' }}
          >
            {isFetchingWebpage ? '读取中...' : '抓取网页并作答'}
          </button>
          <button
            type="button"
            onClick={readClipboardWebpageAndAnswer}
            disabled={isFetchingWebpage}
            style={{ padding: '8px 12px', backgroundColor: 'var(--bg-3)', color: '#fff', border: 'none', borderRadius: '6px', cursor: isFetchingWebpage ? 'not-allowed' : 'pointer', opacity: isFetchingWebpage ? 0.7 : 1, whiteSpace: 'nowrap' }}
          >
            读剪贴板并作答
          </button>
        </form>

        <StatusBanner tone="info" style={{ marginTop: '10px' }}>
          {webpageStatus || '网页抓取结果会转成文本发送给当前选择的回复模型，因此 MiniMax 和 OpenAI 都可以使用。'}
        </StatusBanner>

        {webpagePreview && (
          <div style={{ marginTop: '12px', padding: '10px', border: '1px solid var(--border-line)', borderRadius: '6px', backgroundColor: 'var(--bg-2)', color: 'var(--text-muted)', maxHeight: '160px', overflowY: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', lineHeight: '1.5' }}>
            {webpagePreview}
          </div>
        )}
      </div>
       
      <div className="content">
        <div className="transcript-box">
          <h3>实时转录 (阿里云)</h3>
          <StatusBanner tone="info" style={{ fontSize: '0.8em', marginTop: '-10px' }}>状态: {recordingStatus || '等待启动'}</StatusBanner>
          
          <form onSubmit={handleManualSubmit} style={{marginBottom: '10px', display: 'flex', gap: '5px'}}>
            <input 
              type="text" 
              name="manualText" 
              placeholder="手动输入测试AI..." 
              style={{flex: 1, padding: '4px'}}
            />
            <button type="submit" style={{padding: '4px 8px'}}>发送给AI</button>
          </form>

          <div className="scroll-area" role="log" aria-live="polite">
            <TranscriptView lines={transcript} />
          </div>
        </div>
        
        <div className="suggestion-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
            <h3>{`AI 助手 (${getProviderLabel()})`}</h3>
            {isGenerating && (
              <button
                type="button"
                onClick={cancelActiveGeneration}
                style={{ padding: '5px 10px', backgroundColor: '#e5544b', color: '#fff', border: 'none', borderRadius: '5px', cursor: 'pointer' }}
              >
                停止生成
              </button>
            )}
          </div>
          <div className="suggestion-content" style={{ overflowY: 'auto' }} ref={mainSuggestionScrollRef} onScroll={() => handleSuggestionScroll('main')} aria-live="polite">
            <SuggestionView suggestions={suggestion} isGenerating={isGenerating} variant="main" />
          </div>
        </div>
      </div>

      {/* Hidden elements for capture */}
      <video ref={videoRef} style={{ display: 'none' }} />
      <canvas ref={canvasRef} width="640" height="360" style={{ display: 'none' }} />
    </div>
  )
}

export default App
