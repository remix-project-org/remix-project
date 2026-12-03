/* eslint-disable @nrwl/nx/enforce-module-boundaries */
import React, { useState, useEffect, useCallback, useMemo, useRef, useImperativeHandle, MutableRefObject, useContext } from 'react'
import { createPortal } from 'react-dom'
//@ts-ignore
import '../css/remix-ai-assistant.css'

import { ChatCommandParser, GenerationParams, ChatHistory, HandleStreamResponse, AIModel, ANONYMOUS_FALLBACK_MODELS, remixAILogger, modelKey, parseModelKey, findModel, applyByokKeyPolicy, BYOK_API_KEY_SETTINGS, modelTransportProvider, onApiKeysChange, isAutoModelId, isCheapModel, modelSupportsVision, describeCaptureError, type ChatAttachment, type ModelTransport } from '@remix/remix-ai-core'
import { ToolApprovalRequest, ApiKeyErrorEvent, SCREEN_CAPTURE_SETTING, type ApprovalScope, AIFileChange, AIFileChangeRecord, type ToolStep } from '@remix/remix-ai-core'
import { ScreenCaptureConsentCard } from './ScreenCaptureConsentCard'
import { isFrontierModelId, isHighCostModelId, isSubstituteModel } from '@remix/remix-ai-core/model-tiers'
import { HandleOpenAICompatibleResponse, HandleOllamaResponse } from '@remix/remix-ai-core'
//@ts-ignore
import '../css/color.css'
import { ModalTypes } from '@remix-ui/app'
import { isStarterCreditPack, STARTER_PACK_CREDITS } from '@remix-ui/plan-manager'
import { MatomoEvent, AIEvent, Features, PublicPlan, ChatPromptMetadata } from '@remix-api'
//@ts-ignore
import { TrackingContext } from '@remix-ide/tracking'
import { ChatHistoryComponent } from './chat'
import { ActivityType, ChatMessage, ConversationMetadata, assistantAvatar, assitantAvatarLight } from '../lib/types'
import { useOnClickOutside } from './onClickOutsideHook'
import { RemixAIAssistant } from 'apps/remix-ide/src/app/plugins/remix-ai-assistant'
import ChatHistoryHeading from './chatHistoryHeading'
import { ChatHistorySidebar } from './chatHistorySidebar'
import { AIPanelBackButton } from './aiPanel'
import AiChatPromptArea from './aiChatPromptArea'
import { ClaudeBridgeCard, type ClaudeBridgeUiStatus } from './claudeBridgeCard'
import { ClaudeConsole, type ClaudeActivityUi } from './claudeConsole'
import { ClaudeConnectWizard } from './claudeConnectWizard'
import { CooldownBanner } from './cooldownBanner'
import { ChatNoticeStrip, type ChatNoticeDisplay, type ChatNoticeActionDisplay } from './chatNoticeStrip'
import { useModelAccess } from '../hooks/useModelAccess'
import { useAttachments, captureIdeScreenshot } from '../hooks/useAttachments'
import { ToolApprovalModal, describeApproval } from './ToolApprovalModal'

const USED_COMMANDS_PARAM = 'remixai/used-commands'
import { AIChangesPanel, AIChangesSelection, changeKey, foldFileChanges, isReviewableApproval } from './aiChangesPanel'

// ─── Generative UI payload validation ────────────────────────────────────────
// Mirrors the VALID_TYPES set in GenerativeUIHandler.ts. Kept here as a
// runtime guard so a malformed LLM response is caught before it reaches the
// renderer, which has no try-catch around its recursive node walk.
const VALID_UI_NODE_TYPES = new Set([
  'text', 'stack', 'card', 'button', 'input',
  'select', 'radio_group', 'checkbox', 'form', 'badge', 'divider'
])

function isValidUIPayload(payload: any): payload is { tree: Record<string, any>; title?: string } {
  if (!payload || typeof payload !== 'object') return false
  const { tree } = payload
  if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return false
  return typeof tree.type === 'string' && VALID_UI_NODE_TYPES.has(tree.type)
}

/** A chat-title seed for a message that carries only attachments, e.g. "Screenshot of the Remix IDE". */
function describeAttachmentsForTitle(attachments: ChatAttachment[]): string {
  if (attachments.length === 0) return ''
  const first = attachments[0]
  const more = attachments.length > 1 ? ` and ${attachments.length - 1} more` : ''
  if (first.source === 'screenshot' || first.source === 'ai-capture') return `Screenshot of the Remix IDE${more}`
  const name = (first.name || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
  const kind = first.kind === 'image' ? 'Image' : first.kind === 'document' ? 'PDF' : 'File'
  return name ? `${kind} ${name}${more}` : `${kind} attachment${more}`
}

export interface RemixUiRemixAiAssistantProps {
  plugin: RemixAIAssistant
  isInitializing?: boolean
  queuedMessage: { text: string; isEditorCodeAnalysis?: boolean; timestamp: number; metadata?: ChatPromptMetadata } | null
  initialMessages?: ChatMessage[]
  onMessagesChange?: (msgs: ChatMessage[]) => void
  /** optional callback whenever the user or AI does something */
  onActivity?: (type: ActivityType, payload?: any) => void
  /** Conversation management props */
  conversations?: ConversationMetadata[]
  currentConversationId?: string | null
  showHistorySidebar?: boolean
  isMaximized?: boolean
  onNewConversation?: () => void
  onLoadConversation?: (id: string) => Promise<void>
  onArchiveConversation?: (id: string) => Promise<void>
  onDeleteConversation?: (id: string) => Promise<void>
  onDeleteAllConversations?: () => void
  onToggleHistorySidebar?: () => void
  onSearch?: (query: string) => Promise<ConversationMetadata[]>
  onOpenSkillsModal?: () => void
  onOpenChecklistModal?: (mode?: 'audit' | 'checklist') => void
}
export interface RemixUiRemixAiAssistantHandle {
  /** Programmatically send a prompt to the chat (returns after processing starts) */
  sendChat: (prompt: string, isEditorCodeAnalysis?: boolean, metadata?: ChatPromptMetadata) => Promise<void>
  submitCurrentInput: () => Promise<void>
  /** Focus the prompt; `highlight` also plays the one-shot spotlight around the prompt box */
  focusInput: (options?: { highlight?: boolean }) => void
  addAssistantMessage: (text: string) => void
  clearChat: () => void
  /** Returns current chat history array */
  getHistory: () => ChatMessage[]
}

function getSystemThemeFallback(): string {
  const bodyTheme = document.body.getAttribute('data-theme')
    || document.documentElement.getAttribute('data-theme')
  if (bodyTheme) return bodyTheme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** Coarse duration label for analytics — keeps the value cardinality bounded. */
const bucketDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown'
  if (ms < 5000) return '<5s'
  if (ms < 15000) return '5-15s'
  if (ms < 60000) return '15-60s'
  if (ms < 300000) return '1-5m'
  return '>5m'
}

/** `Comprehensive_Auditor`, however the harness spells it. */
const isAuditorAgentName = (name?: string): boolean =>
  !!name && name.toLowerCase().replace(/[_\s-]/g, '').includes('comprehensiveauditor')

// Shown in the chat when the Ollama provider is selected but unreachable.
const OLLAMA_NOT_AVAILABLE_MESSAGE = [
  '**Ollama is not available.**',
  '',
  'To use Ollama with Remix Web3:',
  '',
  '1. **Install Ollama**: Visit [ollama.ai](https://ollama.ai) to download',
  '2. **Start Ollama**: Run `ollama serve` in your terminal',
  '3. **Install a model**: Run `ollama pull codestral:latest`',
  '4. **Configure CORS**: e.g `OLLAMA_ORIGINS=https://app.remix.live ollama serve`',
  '',
  'See the [Ollama Setup Guide](https://github.com/ethereum/remix-project/blob/master/OLLAMA_SETUP.md) for detailed instructions.',
  '',
  '*Switching back to default model for now.*'
].join('\n')

/** Minimum time the thinking indicator stays up once raised. */
const THINKING_MIN_VISIBLE_MS = 2000
// Stable empty set so the memoized changes panel does not re-render for nothing
const NO_STALE_KEYS = new Set<string>()

/** Chat notices raised by this component rather than read from assistantState. */
const LOCAL_CHAT_NOTICE_CODES = new Set(['MODEL_SUBSTITUTED', 'AUDIT_MODEL_HINT'])
// Characters of answer text kept to place a file change in the answer
const CHANGE_ANCHOR_LENGTH = 40
// Names an editor diff side after its content: the editor reuses a model with the same name without updating it
const contentHash = (content: string) => {
  let hash = 0
  for (let i = 0; i < content.length; i++) hash = (Math.imul(hash, 31) + content.charCodeAt(i)) | 0
  return `remixai-${(hash >>> 0).toString(36)}-${content.length}`
}

export const RemixUiRemixAiAssistant = React.forwardRef<
  RemixUiRemixAiAssistantHandle,
  RemixUiRemixAiAssistantProps
>(function RemixUiRemixAiAssistant(props, ref) {
  const [messages, setMessages] = useState<ChatMessage[]>(props.initialMessages || [])
  // Latest messages for event handlers registered once
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const [input, setInput] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  // sendPrompt is memoized without `messages` / `currentConversationId` in its
  // deps, so its closure goes stale (e.g. after starting a new chat mid-session).
  // Mirror the live values in a ref so the first-message detection stays correct.
  const firstPromptStateRef = useRef({ count: (props.initialMessages || []).length, conversationId: props.currentConversationId })
  useEffect(() => {
    firstPromptStateRef.current = { count: messages.length, conversationId: props.currentConversationId }
  }, [messages, props.currentConversationId])
  const [isThinking, setIsThinking] = useState(false)
  /**
   * `isThinking` held on screen for a minimum dwell so it cannot flicker.
   *
   * The model flips the flag many times in a turn — between tool calls it can
   * be true for a few hundred ms — which read as a strobe. Every raise restarts
   * the dwell, so a burst of rapid toggles shows as one steady indicator.
   */
  const [thinkingVisible, setThinkingVisible] = useState(false)
  const thinkingHoldUntilRef = useRef(0)
  const [runModel, setRunModel] = useState<string | null>(null)
  // Read from event handlers, which are memoized without `runModel`.
  const runModelRef = useRef<string | null>(null)
  // One hint per request for the auditor, and the flag that says the
  // audit is the thing running when the resolved model finally arrives.
  const auditHintShownRef = useRef(false)
  const auditRunningRef = useRef(false)
  const [showModelSelector, setShowModelSelector] = useState(false)
  // OpenRouter is the router every hosted model arrives on, so it is the only
  // sensible value before a selection resolves from /permissions.
  const [assistantChoice, setAssistantChoice] = useState<ModelTransport>('openrouter')
  const [showArchivedConversations, setShowArchivedConversations] = useState(false)
  const [selectedOllamaModel, setSelectedOllamaModel] = useState<string | null>(null)
  const [selectedModelId, setSelectedModelId] = useState<string>('')
  // MCP Enhancement is gated by the `mcp:basicExternal` feature flag.
  // Anonymous users have no permissions, so the section stays hidden.
  // Refreshed in the same `refreshFeatures` block as `ai:auto`.
  const [mcpEnabled, setMcpEnabled] = useState(true)

  // Route readiness signal — drives the small badge next to the model
  // selector and gates the input while DeepAgent/MCP/model are still
  // settling. Updated via the `routeStatusChanged` event from the plugin
  // (plus an initial fetch on mount).
  const [aiRouteStatus, setAiRouteStatus] = useState<{
    route: 'initializing' | 'agent' | 'tools' | 'chat'
    ready: boolean
  }>({ route: 'initializing', ready: false })
  // Mirrored for sendPrompt, which is memoized without the route in its deps.
  const aiRouteRef = useRef<'initializing' | 'agent' | 'tools' | 'chat'>('initializing')
  useEffect(() => { aiRouteRef.current = aiRouteStatus.route }, [aiRouteStatus.route])
  // Sustained slowdown of a served model, from the drift monitor. Keyed by the
  // served model: under Auto one picked model can recover while another is slow.
  const [degradedModels, setDegradedModels] = useState<Record<string, { modelId: string; detail: string }>>({})

  // Authentication signal — mirrored from the assistantState snapshot.
  // Drives the composer's sign-in CTA so an anonymous user gets a clear
  // "Sign in to chat" affordance instead of a perpetually-disabled
  // "Initialising agents…" placeholder (the route will never become
  // ready until they authenticate).
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false)

  // Permission-derived state for the locked-model picker pills. Defaults
  // to 'hidden' so an unauthenticated/loading account never flashes a
  // checkout CTA. Re-computed whenever assistantState emits stateChanged.
  // See contextOptMenu.tsx for the rendering rules.
  type PillState = 'hidden' | 'coming_soon' | 'available'
  const [pillStates, setPillStates] = useState<{ upgrade: PillState; buyCredits: PillState }>({
    upgrade: 'hidden',
    buyCredits: 'hidden'
  })

  // Permission state for specific features
  const [hasAuditorPermission, setHasAuditorPermission] = useState(false)
  const [hasSkillsPermission, setHasSkillsPermission] = useState(false)
  // Public plans catalog (feature -> plan tier), loaded once on mount.
  // Used to label upsell CTAs with the cheapest plan granting a feature.
  const [publicPlans, setPublicPlans] = useState<PublicPlan[]>([])

  const [mcpEnhanced, setMcpEnhanced] = useState(false)
  const [pendingApprovals, setPendingApprovals] = useState<ToolApprovalRequest[]>([])
  const approvalQueueRef = useRef<ToolApprovalRequest[]>([])
  // Tracks which approval requests are currently being reviewed in the editor via showCustomDiff
  const [reviewingApprovals, setReviewingApprovals] = useState<Set<string>>(new Set())
  // The approval shown in the dock when several are pending; back to the first whenever the list changes
  const [approvalIndex, setApprovalIndex] = useState(0)
  useEffect(() => setApprovalIndex(0), [pendingApprovals])
  const pendingDiffApprovalRef = useRef<{ requestId: string; filePath: string } | null>(null)

  // File changes of the answer being written, in order (for the chat and the
  // AI mode changes panel); moved onto the answer's message when it completes.
  const [liveFileChanges, setLiveFileChanges] = useState<AIFileChangeRecord[]>([])
  const liveFileChangesRef = useRef<AIFileChangeRecord[]>([])
  const updateLiveFileChanges = (records: AIFileChangeRecord[]) => {
    liveFileChangesRef.current = records
    setLiveFileChanges(records)
  }
  const [showChangesPanel, setShowChangesPanel] = useState(false)
  const [changesSelection, setChangesSelection] = useState<AIChangesSelection>(null)
  const [changesWorkspace, setChangesWorkspace] = useState<string>()
  const [staleChangeKeys, setStaleChangeKeys] = useState<Set<string>>(NO_STALE_KEYS)

  // HITL auto-accept state
  const HITL_AUTO_ACCEPT_KEY = 'remix_hitl_auto_accept'
  const [hitlAutoAccept, setHitlAutoAccept] = useState(() => localStorage.getItem('remix_hitl_auto_accept') === 'true')
  const hitlAutoAcceptRef = useRef(hitlAutoAccept)
  useEffect(() => { hitlAutoAcceptRef.current = hitlAutoAccept }, [hitlAutoAccept])
  const toggleHitlAutoAccept = useCallback(() => {
    setHitlAutoAccept(prev => {
      const next = !prev
      localStorage.setItem(HITL_AUTO_ACCEPT_KEY, String(next))
      remixAILogger.log('[HITL] Auto-accept toggled:', next)
      return next
    })
  }, [])
  const { trackMatomoEvent: baseTrackEvent } = useContext(TrackingContext)
  const trackMatomoEvent = <T extends MatomoEvent = AIEvent>(event: T) => {
    baseTrackEvent?.<T>(event)
  }
  const modelAccess = useModelAccess(props.plugin as any)
  // Live AI model catalogue, sourced from the assistantState plugin (which
  // owns the /permissions response). Picker `isLocked` is derived from
  // each entry's `available` flag — we no longer cross-check provider
  // features here. Anonymous users see ANONYMOUS_FALLBACK_MODELS until
  // assistantState reports otherwise.
  const [availableModels, setAvailableModels] = useState<AIModel[]>(ANONYMOUS_FALLBACK_MODELS)
  const [modelOpt, setModelOpt] = useState<{ top?: number, bottom?: number, right: number, width: number, maxHeight: number }>({ top: 0, right: 0, width: 320, maxHeight: 0 })
  const menuRef = useRef<any>()
  const [ollamaModels, setOllamaModels] = useState<{ name: string; supported: boolean }[]>([])
  const [selectedModel, setSelectedModel] = useState<AIModel | null>(null)
  const selectedModelDegradedDetail = selectedModel
    ? Object.values(degradedModels).find(entry => entry.modelId === selectedModel.id)?.detail
    : undefined
  // Set when a starter credit pack is confirmed; cleared once the switch to a
  // low-cost model has actually been applied (the catalogue is refreshed
  // asynchronously after the purchase, so the switch can't happen inline).
  const [pendingCheapSwitch, setPendingCheapSwitch] = useState(false)
  /**
   * A switch_model request waiting for the current turn to end.
   *
   * The tool cannot apply the switch itself: ModelManager.setModel rebuilds the
   * DeepAgent, which closes the very inferencer running the tool call. So the
   * tool emits and we drain it here once the stream is done.
   */
  const [pendingModelSwitch, setPendingModelSwitch] = useState<{ modelId: string; provider?: string; displayName?: string; reason?: string } | null>(null)
  // Composer toggle: narrows the model menu to the `ai:cheapModels` tier.
  const [cheapModelsOnly, setCheapModelsOnly] = useState(false)
  // The armed-switch effect re-runs on every catalogue refresh; this keeps the
  // "purchase applied but nothing to switch to" event to one per purchase.
  const cheapUnavailableTrackedRef = useRef(false)
  // Mirrors `selectedModel` for callbacks that must not capture a stale value
  // (the API-key change subscription lives outside the render closure).
  const selectedModelRef = useRef<AIModel | null>(null)
  // Commands the user has run at least once: their tips stop showing.
  const [usedCommands, setUsedCommands] = useState<string[]>([])
  // Conversation where the user closed the tip line (×); tips stay hidden there.
  const [tipDismissedFor, setTipDismissedFor] = useState<string | null | undefined>(undefined)
  // Mirror of the stored BYOK keys, so the picker can mark which rows run on
  // the user's key and which are waiting for one.
  const [byokKeyPresence, setByokKeyPresence] = useState<Record<string, boolean>>({})
  const [usingOwnApiKey, setUsingOwnApiKey] = useState(false)
  // "Bring your own Claude": chat routed to the user's local Claude Code.
  const [claudeBridge, setClaudeBridge] = useState<ClaudeBridgeUiStatus | null>(null)
  const claudeBridgeActiveRef = useRef(false)
  const [claudeActivity, setClaudeActivity] = useState<ClaudeActivityUi | null>(null)
  const [claudeWizardOpen, setClaudeWizardOpen] = useState(false)
  const [claudeHighlight, setClaudeHighlight] = useState(0)
  /** Show Claude's live activity: close the wizard and flash the Claude console. */
  const watchClaude = useCallback(() => {
    setClaudeWizardOpen(false)
    setShowModelSelector(false)
    setClaudeHighlight(Date.now())
  }, [])
  const [claudePromoDismissed, setClaudePromoDismissed] = useState(() => {
    try { return window.localStorage.getItem('remix.claudePromo.dismissed') === '1' } catch { return false }
  })
  claudeBridgeActiveRef.current = !!claudeBridge?.chatActive
  // Claude mode: the user's own Claude is in charge and this panel is its console, not a chat
  const claudeMode = !!claudeBridge?.enabled
  const [apiKeyError, setApiKeyError] = useState<ApiKeyErrorEvent | null>(null)
  const [themeTracker, setThemeTracker] = useState<{ name: string } | null>(() => ({ name: getSystemThemeFallback() }))
  const historyRef = useRef<HTMLDivElement | null>(null)
  const modelBtnRef = useRef(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const aiChatRef = useRef<HTMLDivElement>(null)
  const userHasScrolledRef = useRef(false)
  // The list is far enough from its end to offer the "Latest" button
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)
  const lastMessageCountRef = useRef(0)
  const abortControllerRef = useRef<AbortController | null>(null)
  // Tracks whether the current request has been stopped. Event handlers check this
  // to early-return and avoid processing stale events after the user clicks stop.
  const isStoppedRef = useRef<boolean>(false)
  const clearToolTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const uiToolCallbackRef = useRef<((isExecuting: boolean, toolName?: string, toolArgs?: Record<string, any>) => void) | null>(null)
  const wasInitializingRef = useRef(props.isInitializing)
  const streamingAssistantIdRef = useRef<string | null>(null)
  // Active subagent bubble. When a chunk arrives with `isSubagent: true`,
  // we render it into a SEPARATE bubble (keyed by subagent name) so the
  // Comprehensive Auditor / Planner / etc. doesn't append into the main
  // agent's growing message and push the Task Plan off-screen. Reset on
  // onSubagentComplete and at the end of every turn.
  const streamingSubagentBubbleRef = useRef<{ id: string; name: string } | null>(null)
  // Set true the moment a stream chunk lazily creates a bubble, or when
  // onStreamComplete fires. Tells the post-`await answer()` branch below
  // that the response was already painted by the streaming pipeline, so
  // we must NOT create a second bubble with the full text.
  const streamConsumedThisTurnRef = useRef<boolean>(false)
  if (props.isInitializing) wasInitializingRef.current = true

  // Cooldown UI state — driven by the assistantState plugin's `stateChanged`
  // event. When non-null, we render a banner above the prompt area. The
  // banner is informational only and the user can dismiss it; we remember
  // the dismissed key (code+expiresAt) in a ref so re-emits don't bring it
  // back until a new cooldown starts.
  const [cooldownDisplay, setCooldownDisplay] = useState<any | null>(null)
  const dismissedCooldownKeyRef = useRef<string | null>(null)
  // Chat-notice state — covers every AIError that ISN'T a cooldown and
  // ISN'T a plan-manager hand-off (PROVIDER_DENIED, server errors,
  // validation, unknown codes). Non-blocking: input stays editable.
  const [chatNotice, setChatNotice] = useState<ChatNoticeDisplay | null>(null)
  // Images staged on the composer for the next prompt.
  const attachmentState = useAttachments()
  // Files staged before signing out could never be sent
  const clearAttachments = attachmentState.clear
  useEffect(() => {
    if (!isAuthenticated) clearAttachments()
  }, [isAuthenticated, clearAttachments])

  const dismissChatNotice = useCallback(() => {
    setChatNotice(null)
    try { void props.plugin.call('assistantState' as any, 'dismissChatNotice') } catch { /* noop */ }
  }, [props.plugin])

  const handleChatNoticeAction = useCallback(async (action: ChatNoticeActionDisplay) => {
    if (!action?.plugin || !action?.method) return
    try {
      const args = Array.isArray(action.args) ? action.args : []
      await props.plugin.call(action.plugin as any, action.method as any, ...args)
      if (action.dismissOnClick) dismissChatNotice()
    } catch (e) {
      remixAILogger.warn('[remix-ai-assistant] chat notice action failed', action, e)
    }
  }, [dismissChatNotice, props.plugin])

  useOnClickOutside([modelBtnRef, menuRef], () => setShowModelSelector(false))

  const chatCmdParser = new ChatCommandParser(props.plugin)

  const dispatchActivity = useCallback(
    (type: ActivityType, payload?: any) => {
      props.onActivity?.(type, payload)
    },
    [props.onActivity]
  )

  /**
   * Emit prompt-provenance + engagement activities for a single send.
   * Distinguishes user-typed from preset prompts and reports conversation
   * depth. NEVER passes the prompt text — only derived metadata (source,
   * presetId, length, message count).
   */
  const trackPromptActivity = useCallback(
    (metadata: ChatPromptMetadata | undefined, length: number, priorMessageCount: number) => {
      const source = metadata?.source ?? 'user'
      const isPreset = !!(metadata && (metadata.presetId || (metadata.source && metadata.source !== 'user')))
      // Retained for dashboard continuity — provenance only, no prompt text.
      dispatchActivity('promptSend', { source, length })
      dispatchActivity(isPreset ? 'prompt_preset' : 'prompt_typed', {
        source,
        presetId: metadata?.presetId,
        length
      })
      // Engagement depth — number of messages in the conversation including this turn.
      dispatchActivity('conversation_size', priorMessageCount + 1)
    },
    [dispatchActivity]
  )

  useEffect(() => {
    const external = props.plugin.externalMessage
    if (external?.text) {
      setMessages(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', content: external.text, timestamp: external.timestamp, sentiment: 'none' }])
      props.plugin.externalMessage = null
    }
  }, [props.plugin.externalMessage])

  // Sync messages when initialMessages changes (e.g., when loading a different conversation)
  useEffect(() => {
    if (props.initialMessages) {
      setMessages(props.initialMessages)
    }
  }, [props.initialMessages])

  useEffect(() => {
    (async () => {
      try {
        const stored = await props.plugin.call('config' as any, 'getAppParameter', USED_COMMANDS_PARAM)
        const parsed = stored ? JSON.parse(stored) : []
        if (Array.isArray(parsed)) setUsedCommands(parsed)
      } catch { /* nothing stored yet */ }
    })()
  }, [props.plugin])

  const handleCommandUsed = useCallback((command: string) => {
    setUsedCommands(prev => {
      if (prev.includes(command)) return prev
      const next = [...prev, command]
      props.plugin.call('config' as any, 'setAppParameter', USED_COMMANDS_PARAM, JSON.stringify(next)).catch(() => {})
      return next
    })
  }, [props.plugin])

  // When switching conversations, clean up any in-flight streaming / pending approvals.
  const prevConversationIdRef = useRef(props.currentConversationId)
  useEffect(() => {
    if (prevConversationIdRef.current === props.currentConversationId) return
    prevConversationIdRef.current = props.currentConversationId

    // 1. Reject all pending approvals so DeepAgent's approvalGate unblocks
    setPendingApprovals(prev => {
      for (const approval of prev) {
        try {
          ;(props.plugin as any).respondToToolApproval({
            requestId: approval.requestId,
            approved: false
          })
        } catch { /* best-effort */ }
      }
      return []
    })
    setReviewingApprovals(new Set())

    // 2. Cancel the backend request and abort the frontend stream
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    // Use the assistant plugin's stopRequest (engine event) rather than
    // call('remixAI', 'cancelRequest') so it bypasses remixAI's busy request
    // queue and aborts the in-flight answer() synchronously.
    ;(props.plugin as any).stopRequest()

    // 3. Stop the spinner so the new conversation starts clean
    setIsStreaming(false)
    // The model that answered in the previous conversation says nothing about
    // this one.
    setRunModel(null)
    streamingAssistantIdRef.current = null
    if (clearToolTimeoutRef.current) {
      clearTimeout(clearToolTimeoutRef.current)
      clearToolTimeoutRef.current = null
    }
    uiToolCallbackRef.current = null
  }, [props.currentConversationId, props.plugin])

  const pushSystemNotice = useCallback((content: string) => {
    setMessages(prev => [
      ...prev,
      { id: crypto.randomUUID(), role: 'assistant', content, timestamp: Date.now(), sentiment: 'none' }
    ])
  }, [])

  /**
   * Tells the user when Auto picked something weak for an audit.
   *
   * `runModelRef` is only populated while the user is on Auto (handleModelUsed
   * bails otherwise), so reaching here already means Auto picked the route —
   * we only speak up when what it picked is below frontier class.
   */
  const hintAuditModel = useCallback(() => {
    const model = runModelRef.current
    if (!auditRunningRef.current || auditHintShownRef.current) return
    if (!model || isFrontierModelId(model)) return

    auditHintShownRef.current = true
    setChatNotice({
      severity: 'info',
      code: 'AUDIT_MODEL_HINT',
      title: 'Better on a frontier model',
      message: `Auto picked ${model}. Audits reason over a whole contract against every checklist item — a frontier model (Claude Opus/Sonnet, GPT-5, GLM 5) catches noticeably more.`,
      actionable: false
    })
  }, [])

  const handleOllamaModelSelection = useCallback(async (modelName: string) => {
    const previousModel = selectedOllamaModel
    setSelectedOllamaModel(modelName)
    setShowModelSelector(false)
    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'ollama_model_selected', value: `${modelName}|from:${previousModel || 'none'}`, isClick: true })
    try {
      await props.plugin.call('remixAI', 'setOllamaModel', modelName)
      trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'ollama_model_set_backend_success', value: modelName, isClick: false })
      trackMatomoEvent<AIEvent>({ category: 'ai', action: 'remixAI', name: 'ollama_model_selected_final', value: modelName, isClick: true })
    } catch (error: any) {
      // The model isn't usable (e.g. no tool support). Tell the user and fall
      // back to a tool-capable model instead of leaving a broken selection.
      remixAILogger.warn('Failed to set Ollama model:', error)
      trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'ollama_model_set_backend_failed', value: `${modelName}|${error.message || 'unknown'}`, isClick: false })
      pushSystemNotice(`**${modelName}** can't be used: ${error?.message || 'this model is not supported by the agent.'}`)
      try {
        const models: { name: string; supported: boolean }[] = await props.plugin.call('remixAI', 'getOllamaModels')
        setOllamaModels(models || [])
        const fallback = (models || []).find(m => m.supported && m.name !== modelName)?.name
        if (fallback) {
          await props.plugin.call('remixAI', 'setOllamaModel', fallback)
          setSelectedOllamaModel(fallback)
          pushSystemNotice(`Switched to **${fallback}**, which supports the features the agent needs.`)
          trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'ollama_model_fallback', value: `${modelName}->${fallback}`, isClick: false })
        } else {
          setSelectedOllamaModel(previousModel)
          pushSystemNotice('No tool-capable Ollama model is available to fall back to. Install one (e.g. `ollama pull qwen2.5-coder`) and try again.')
        }
      } catch {
        setSelectedOllamaModel(previousModel)
      }
    }
  }, [props.plugin, selectedOllamaModel, pushSystemNotice])

  useEffect(() => {
    props.plugin.call('theme', 'currentTheme')
      .then((theme) => setThemeTracker(theme))
      .catch((error: any) => remixAILogger.log(error))

    props.plugin.on('theme', 'themeChanged', (theme: any) => {
      setThemeTracker(theme)
    })
    return () => {
      props.plugin.off('theme', 'themeChanged')
    }
  }, [])

  useEffect(() => {
    // Initialize: fetch current model from plugin on mount
    const initializeModel = async () => {
      try {
        const currentModelId = await props.plugin.call('remixAI', 'getSelectedModel')
        // Resolve with the provider too — ids aren't unique across providers.
        let currentProvider: string | undefined
        try { currentProvider = await props.plugin.call('remixAI', 'getAssistantProvider') } catch { /* no selection yet */ }
        const model = findModel(availableModels, currentModelId, currentProvider)
        if (model) {
          setSelectedModelId(currentModelId)
          setSelectedModel(model)
          setAssistantChoice(model.provider)
        }
        await props.plugin.call('remixAI', 'setModelAccess', modelAccess)
      } catch (error) {
        remixAILogger.warn('[RemixAI Assistant UI] Failed to get initial model from plugin:', error)
      }
    }

    initializeModel()

    const handleModelChanged = async (modelId: string) => {
      remixAILogger.log('[RemixAI Assistant UI] Model changed to:', modelId)
      let changedProvider: string | undefined
      try { changedProvider = await props.plugin.call('remixAI', 'getAssistantProvider') } catch { /* no selection */ }
      const model = findModel(availableModels, modelId, changedProvider)
      if (model) {
        setSelectedModelId(modelId)
        setSelectedModel(model)
        setAssistantChoice(model.provider)
      }
    }

    props.plugin.on('remixAI', 'modelChanged', handleModelChanged)

    const handleOllamaModelDiscovered = (ollamaModelName: string) => {
      setSelectedOllamaModel(ollamaModelName)
    }
    props.plugin.on('remixAI', 'ollamaModelDiscovered', handleOllamaModelDiscovered)

    const checkApiKeyStatus = async () => {
      try {
        const isUsingOwn = await props.plugin.call('remixAI', 'isUsingOwnApiKey')
        setUsingOwnApiKey(!!isUsingOwn)
      } catch (error) {
        remixAILogger.warn('[RemixAI Assistant] Failed to check API key status:', error)
      }
    }
    checkApiKeyStatus()

    const handleApiKeyModeChanged = (data: { usingOwnKey: boolean }) => {
      setUsingOwnApiKey(data.usingOwnKey)
    }
    props.plugin.on('remixAI', 'apiKeyModeChanged', handleApiKeyModeChanged)

    const handleApiKeyError = (error: ApiKeyErrorEvent) => {
      remixAILogger.error('[RemixAI Assistant] API key error:', error)
      setApiKeyError(error)
    }
    props.plugin.on('remixAI', 'onApiKeyError', handleApiKeyError)

    return () => {
      props.plugin.off('remixAI', 'modelChanged')
      props.plugin.off('remixAI', 'ollamaModelDiscovered')
      props.plugin.off('remixAI', 'apiKeyModeChanged')
      props.plugin.off('remixAI', 'onApiKeyError')
    }
  }, [props.plugin, availableModels])

  useEffect(() => { selectedModelRef.current = selectedModel }, [selectedModel])
  useEffect(() => { setRunModel(null) }, [selectedModel?.id, selectedModel?.provider])

  useEffect(() => { runModelRef.current = runModel }, [runModel])

  const runModelLabel = useMemo(() => {
    if (!runModel) return ''
    const known = availableModels.find(m => m.id === runModel)
    return known?.displayName || runModel
  }, [runModel, availableModels])

  // Which BYOK keys are currently stored. Deleting a key in Settings clears the
  // setting, so the provider it belonged to must stop being selectable — either
  // its rows vanish (Bedrock, BYOK-only) or they go unavailable (proxy-backed
  // providers, key-only rows). Re-read on every catalogue refresh.
  const readByokKeyPresence = useCallback(async (): Promise<Record<string, boolean>> => {
    const entries = await Promise.all(
      Object.entries(BYOK_API_KEY_SETTINGS).map(async ([provider, settingKey]) => {
        try {
          const value = await props.plugin.call('settings' as any, 'get', `settings/${settingKey}`)
          return [provider, !!(value && String(value).trim())] as const
        } catch {
          return [provider, false] as const
        }
      })
    )
    return Object.fromEntries(entries)
  }, [props.plugin])

  // Deleting the key that backs the *currently selected* model must not leave
  // the composer pointing at a dead provider — drop back to the backend default
  // (or the first usable row) and tell the user why.
  const dropSelectionInvalidatedByKeys = useCallback(async (models: AIModel[]) => {
    const current = selectedModelRef.current
    if (!current || current.provider === 'ollama') return
    const stillUsable = models.some(m => m.id === current.id && m.provider === current.provider && m.available !== false)
    if (stillUsable) return
    setChatNotice({
      severity: 'warning',
      code: 'API_KEY_REQUIRED',
      title: `${current.displayName} is no longer available`,
      message: 'Its API key was removed. Add it back under Settings → RemixAI Assistant -> Bring Your Own API Keys to use this model again.',
      actionable: false
    })
    let fallback: AIModel | null = null
    try {
      const def: AIModel | null = await props.plugin.call('assistantState' as any, 'getDefaultModel')
      if (def && def.available !== false && models.some(m => m.id === def.id && m.provider === def.provider && m.available !== false)) {
        fallback = def
      }
    } catch { /* assistantState not active — fall through to the catalogue */ }
    if (!fallback) fallback = models.find(m => m.available !== false && m.provider !== 'ollama') ?? null
    if (!fallback) return
    setSelectedModelId(fallback.id)
    setSelectedModel(fallback)
    setAssistantChoice(fallback.provider)
    try {
      await props.plugin.call('remixAI', 'setModel', fallback.id, fallback.provider)
    } catch (e) {
      remixAILogger.warn('[remix-ai-assistant] setModel(fallback) failed after API key removal', e)
    }
  }, [props.plugin])

  const reloadAvailableModels = useCallback(async () => {
    try {
      const models = await props.plugin.call('assistantState' as any, 'getAvailableModels')
      if (Array.isArray(models) && models.length > 0) {
        const presence = await readByokKeyPresence()
        setByokKeyPresence(presence)
        const curated = applyByokKeyPolicy(models, presence)
        setAvailableModels(curated)
        await dropSelectionInvalidatedByKeys(curated)
      }
    } catch (e) {
      remixAILogger.warn('[remix-ai-assistant] reloadAvailableModels failed', e)
    }
  }, [props.plugin, readByokKeyPresence, dropSelectionInvalidatedByKeys])

  useEffect(() => onApiKeysChange(() => { void reloadAvailableModels() }), [reloadAvailableModels])

  // Subscribe to AI route-status updates so the UI can show a readiness
  // badge and gate the input while DeepAgent/MCP/model are settling.
  useEffect(() => {
    let cancelled = false
    const handleRouteStatusChanged = (status: { route: 'initializing' | 'agent' | 'tools' | 'chat'; ready: boolean }) => {
      if (cancelled) return
      setAiRouteStatus({ route: status.route, ready: status.ready })
    }
    props.plugin.on('remixAI', 'routeStatusChanged', handleRouteStatusChanged)
    // Initial pull — the plugin may have published before we subscribed.
    ;(async () => {
      try {
        const status = await props.plugin.call('remixAI', 'getRouteStatus' as any)
        if (!cancelled && status) handleRouteStatusChanged(status as any)
      } catch (err) {
        if (!cancelled) remixAILogger.warn('[RemixAI Assistant] getRouteStatus failed:', err)
      }
    })()
    return () => {
      cancelled = true
      props.plugin.off('remixAI', 'routeStatusChanged')
    }
  }, [props.plugin])

  useEffect(() => {
    let refreshTimeout: NodeJS.Timeout | null = null
    let isRefreshing = false // avoid circular calls

    const handleAuthStateChanged = async (authState: any) => {
      // Mirror the auth flag immediately (no debounce) so the composer's
      // sign-in CTA + disabled input react the instant the user logs out.
      // The assistantState `stateChanged` event isn't guaranteed to re-fire
      // on logout, so this is the reliable signal — same one the model
      // selector resets from below.
      setIsAuthenticated(!!authState?.isAuthenticated)

      if (isRefreshing) return

      if (refreshTimeout) {
        clearTimeout(refreshTimeout)
      }

      refreshTimeout = setTimeout(async () => {
        isRefreshing = true
        if (authState.isAuthenticated) {
          remixAILogger.log('Auth state changed to authenticated, refreshing model access...')
        } else {
          remixAILogger.log('Auth state changed to logged out, refreshing model access. Model selection will clear until /permissions resolves.')
          // No literal default to switch to — clear the selection. The
          // picker shows ANONYMOUS_FALLBACK_MODELS while logged out.
          setSelectedModelId('')
          setSelectedModel(null)
          setAssistantChoice('openrouter')
        }
        await modelAccess.refreshAccess()
        isRefreshing = false
      }, 500) // Reduced from 2000ms to 500ms for faster UI Update
    }

    props.plugin.on('auth', 'authStateChanged', handleAuthStateChanged)

    return () => {
      if (refreshTimeout) {
        clearTimeout(refreshTimeout)
      }
      props.plugin.off('auth', 'authStateChanged')
    }
  }, [props.plugin])

  // Listen for streaming chunks from DeepAgent
  useEffect(() => {
    // Handle stream chunks - supports both legacy string format and new object format
    const handleStreamChunk = (data: string | { content: string; isIntermediate?: boolean; source?: string; isSubagent?: boolean; subagentName?: string; threadId?: string }) => {
      // Early-return if the request has been stopped to prevent stale events from updating UI
      if (isStoppedRef.current) {
        remixAILogger.log('[RemixAI Assistant] Ignoring stream chunk - request was stopped')
        return
      }

      const chunk = typeof data === 'string' ? data : data.content
      const isIntermediate = typeof data === 'object' ? data.isIntermediate : false
      const isSubagent = typeof data === 'object' ? !!data.isSubagent : false
      const subagentName = typeof data === 'object' ? (data.subagentName || '') : ''

      streamConsumedThisTurnRef.current = true
      if (!isStreaming) setIsStreaming(true)

      // ── SUBAGENT CHUNK ──────────────────────────────────────────────
      // Each subagent gets its OWN bubble. Otherwise its prose appends
      // into the main agent's message and pushes the Task Plan offscreen.
      // A new bubble is created on first subagent chunk OR when the
      // subagent name changes (Auditor → Gas Optimizer, etc.).
      // NOTE: Subagent UI bubbles are temporarily disabled - uncomment to re-enable
      /*
      if (isSubagent) {
        const current = streamingSubagentBubbleRef.current
        const effectiveName = subagentName || current?.name || ''
        const needsNewBubble = !current || (subagentName && current.name !== subagentName)

        if (needsNewBubble) {
          const subId = crypto.randomUUID()
          streamingSubagentBubbleRef.current = { id: subId, name: effectiveName }
          setMessages(prev => [
            ...prev,
            {
              id: subId,
              role: 'assistant',
              content: chunk,
              timestamp: Date.now(),
              sentiment: 'none',
              isIntermediateContent: isIntermediate,
              isSubagentStreaming: true,
              streamingSubagentName: effectiveName
            }
          ])
          return
        }
        setMessages(prev =>
          prev.map(m =>
            m.id === current.id
              ? {
                ...m,
                content: m.content + chunk,
                isIntermediateContent: isIntermediate,
                isSubagentStreaming: true,
                streamingSubagentName: effectiveName
              }
              : m
          )
        )
        return
      }
      */

      // ── MAIN AGENT CHUNK ────────────────────────────────────────────
      // Lazy-create the main bubble on first chunk (DeepAgent's `answer()`
      // is now awaited so we can't rely on its empty-string return as the
      // "create bubble" trigger).
      if (!streamingAssistantIdRef.current) {
        const assistantId = crypto.randomUUID()
        streamingAssistantIdRef.current = assistantId
        setMessages(prev => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            content: chunk,
            timestamp: Date.now(),
            sentiment: 'none',
            isIntermediateContent: isIntermediate,
            isSubagentStreaming: false,
            streamingSubagentName: undefined
          }
        ])
        return
      }

      setIsThinking(false)
      // Read the id now: a stream complete emitted in the same tick clears
      // the ref before React runs this updater, and the chunk would be lost.
      const targetId = streamingAssistantIdRef.current
      setMessages(prev =>
        prev.map(m =>
          m.id === targetId
            ? {
              ...m,
              content: m.content + chunk,
              isIntermediateContent: isIntermediate,
              isSubagentStreaming: false,
              streamingSubagentName: undefined
            }
            : m
        )
      )
    }

    const handleStreamComplete = (finalText: string) => {
      // Early-return if the request has been stopped
      if (isStoppedRef.current) {
        remixAILogger.log('[RemixAI Assistant] Ignoring stream complete - request was stopped')
        return
      }

      // Mark consumed even if there was no streaming bubble (e.g. an empty
      // turn that finished before the first chunk) so the post-await
      // branch in sendPrompt doesn't paint the full text again.
      streamConsumedThisTurnRef.current = true
      // Save to chat history when streaming completes
      if (streamingAssistantIdRef.current) {
        const assistantId = streamingAssistantIdRef.current
        const fileChanges = liveFileChangesRef.current.length ? liveFileChangesRef.current : undefined
        updateLiveFileChanges([])
        setMessages(prev => {
          const userMsg = prev[prev.length - 2]
          if (userMsg && userMsg.role === 'user' && finalText) {
            // Screenshots the AI took ride on the assistant message
            const captures = prev.find(m => m.id === assistantId)?.attachments
            Promise.resolve(ChatHistory.pushHistory(userMsg.content, finalText, userMsg.displayContent, { fileChanges, attachments: captures }, { attachments: userMsg.attachments })).then(() => props.plugin.loadConversations())
          }
          // Clear streaming states but preserve subagent name for persistent styling
          return prev.map(m =>
            m.id === assistantId
              ? {
                ...m,
                fileChanges: fileChanges || m.fileChanges,
                isSubagentStreaming: false,
                // Keep streamingSubagentName to preserve subagent styling after completion
                activeSubagent: undefined,
                subagentTask: undefined,
                isExecutingTools: false,
                executingToolName: undefined,
                executingToolArgs: undefined,
                executingToolUIString: undefined,
                currentTask: undefined,
                taskStatus: undefined,
                isIntermediateContent: false,
                todos: m.todos?.map(todo =>
                  todo.status === 'in_progress'
                    ? { ...todo, status: 'completed' as const }
                    : todo
                ),
                currentTodoIndex: undefined
              }
              : m
          )
        })
      }
      setIsStreaming(false)
      setIsThinking(false)
      streamingAssistantIdRef.current = null
      streamingSubagentBubbleRef.current = null
    }

    // Handle tool call events from DeepAgent
    const handleToolCall = (data: { toolName: string; toolInput?: any; toolUIString?: string; toolOutput?: any; status: 'start' | 'end'; threadId?: string }) => {
      // Early-return if the request has been stopped
      if (isStoppedRef.current) return

      remixAILogger.log('[RemixAI Assistant] Tool call event:', data)

      // A tool can run before the answer has any text (e.g. compiling first):
      // its bubble starts here, so the chat shows what the agent is doing.
      if (!streamingAssistantIdRef.current && data.status === 'start') {
        const newId = crypto.randomUUID()
        streamingAssistantIdRef.current = newId
        setMessages(prev => [
          ...prev,
          {
            id: newId,
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            sentiment: 'none'
          }
        ])
      }
      const assistantId = streamingAssistantIdRef.current
      if (!assistantId) return

      if (data.status === 'start') {
        if (clearToolTimeoutRef.current) {
          clearTimeout(clearToolTimeoutRef.current)
          clearToolTimeoutRef.current = null
        }
        setMessages(prev =>
          prev.map(m => (m.id === assistantId ? {
            ...m,
            isExecutingTools: true,
            executingToolName: data.toolName,
            executingToolArgs: data.toolInput,
            executingToolUIString: data.toolUIString,
            toolSteps: [...(m.toolSteps ?? []), { label: data.toolUIString || data.toolName, status: 'running' }]
          } : m))
        )
      } else {
        if (clearToolTimeoutRef.current) {
          clearTimeout(clearToolTimeoutRef.current)
          clearToolTimeoutRef.current = null
        }
        const targetId = assistantId
        // The step this end closes: the oldest one of that tool still running
        setMessages(prev =>
          prev.map(m => {
            if (m.id !== targetId || !m.toolSteps) return m
            const label = data.toolUIString || data.toolName
            let index = m.toolSteps.findIndex(step => step.status === 'running' && step.label === label)
            if (index === -1) index = m.toolSteps.findIndex(step => step.status === 'running')
            if (index === -1) return m
            return { ...m, toolSteps: m.toolSteps.map((step, i) => (i === index ? { ...step, status: 'done' } : step)) }
          })
        )
        clearToolTimeoutRef.current = setTimeout(() => {
          setMessages(prev =>
            prev.map(m => (m.id === targetId ? {
              ...m,
              isExecutingTools: false,
              executingToolName: undefined,
              executingToolArgs: undefined,
              executingToolUIString: undefined
            } : m))
          )
          clearToolTimeoutRef.current = null
        }, 3000)
      }
    }

    // Handle subagent start events
    const handleSubagentStart = (data: { id: string; name: string; task: string; status: string; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.log('[RemixAI Assistant] Subagent started:', data)

      // The subagent name goes in `name`: matomo stores an event's value as a
      // number, so a name sent there is dropped and every row collapses onto
      // the bare 'subagent_start' label. It is still sent as `value` for
      // dashboard continuity.
      const startedSubagent = data.name || 'unknown'
      trackMatomoEvent({
        category: 'ai',
        action: 'remixAI',
        name: `subagent_start|${startedSubagent}`,
        value: startedSubagent,
        isClick: false
      })

      if (isAuditorAgentName(data.name)) {
        auditRunningRef.current = true
        hintAuditModel()
      }
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? { ...m, activeSubagent: data.name, subagentTask: data.task }
              : m
          )
        )
      }
    }

    // Handle subagent complete events
    // NOTE: Subagent UI bubbles are temporarily disabled - uncomment to re-enable
    const handleSubagentComplete = (data: { id: string; name: string; status: string; duration: number; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.log('[RemixAI Assistant] Subagent completed:', data)

      // Same as subagent_start: the name has to ride in `name` to survive.
      const completedSubagent = data.name || 'unknown'
      trackMatomoEvent({
        category: 'ai',
        action: 'remixAI',
        name: `subagent_complete|${completedSubagent}|${bucketDuration(data.duration)}`,
        value: `${completedSubagent}|${bucketDuration(data.duration)}`,
        isClick: false
      })
      /*
      // Update subagent bubble styling when subagent completes
      const sub = streamingSubagentBubbleRef.current
      if (sub) {
        setMessages(prev =>
          prev.map(m =>
            m.id === sub.id
              ? {
                ...m,
                isSubagentStreaming: false,
                isIntermediateContent: false
              }
              : m
          )
        )
      }
      */
      // Clear any subagent annotations stamped on the main bubble
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? {
                ...m,
                activeSubagent: undefined,
                subagentTask: undefined
              }
              : m
          )
        )
      }
    }

    // A drift countermeasure retried the answer: drop what the first attempt
    // streamed. Only from the end of the bubble — anything else means the
    // text moved on, and leaving it is safer than cutting the wrong part.
    const handleStreamReplace = (data: { remove: string; threadId?: string }) => {
      if (isStoppedRef.current || !data?.remove || !streamingAssistantIdRef.current) return
      setMessages(prev =>
        prev.map(m =>
          m.id === streamingAssistantIdRef.current && m.content.endsWith(data.remove)
            ? { ...m, content: m.content.slice(0, m.content.length - data.remove.length) }
            : m
        )
      )
    }

    const handleModelDegraded = (data: { modelId: string; label: string; degraded: boolean; detail: string }) => {
      if (!data?.modelId) return
      const key = data.label || data.modelId
      setDegradedModels(prev => {
        const next = { ...prev }
        if (data.degraded) next[key] = { modelId: data.modelId, detail: data.detail }
        else delete next[key]
        return next
      })
    }

    const handleModelUsed = (data: { model: string; threadId?: string }) => {
      if (isStoppedRef.current) return
      const selected = selectedModelRef.current
      if (!isAutoModelId(selected?.id)) {
        // A concrete pick that OpenRouter served with a fallback model. The
        // user is billed for the model that answered, so they must see it.
        const served = data?.model
        if (!selected || modelTransportProvider(selected) !== 'openrouter' || !isSubstituteModel(selected.id, served)) return
        setRunModel(served)
        runModelRef.current = served
        const premium = isHighCostModelId(served)
        setChatNotice({
          severity: premium ? 'warning' : 'info',
          code: 'MODEL_SUBSTITUTED',
          title: `${selected.displayName} was unavailable`,
          message: premium
            ? `This answer was served by ${served}, a premium model that consumes more credits. Stop the request if you do not want to continue on it.`
            : `This answer was served by ${served} instead.`,
          actionable: false
        })
        return
      }
      setRunModel(data?.model || null)
      // Track it on the ref from the event, not the render, so a QuickDapp run
      // that started first sees the model immediately.
      runModelRef.current = data?.model || null
      hintAuditModel()
    }

    // Handle thinking events from Ollama (DeepAgent path)
    const handleThinking = (data: { isThinking: boolean; content?: string; threadId?: string }) => {
      if (isStoppedRef.current) return
      setIsThinking(data.isThinking)
    }

    // Handle task start events
    const handleTaskStart = (data: { id: string; name: string; status: string; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.log('[RemixAI Assistant] Task started:', data)
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? { ...m, currentTask: data.name, taskStatus: 'running' }
              : m
          )
        )
      }
    }

    // Handle task complete events
    const handleTaskComplete = (data: { id: string; name: string; status: string; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.log('[RemixAI Assistant] Task completed:', data)
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? { ...m, currentTask: undefined, taskStatus: 'completed' }
              : m
          )
        )
      }
    }

    // Handle todo update events from DeepAgent's write_todos tool
    const handleTodoUpdate = (data: { todos: any[]; currentTodoIndex?: number; timestamp: number; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.log('[RemixAI Assistant] Todo list updated:', data)
      if (streamingAssistantIdRef.current) {
        // Update existing assistant message with todos
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? { ...m, todos: data.todos, currentTodoIndex: data.currentTodoIndex }
              : m
          )
        )
      } else {
        // No assistant message exists yet - create one to show the todos
        // This can happen if the todo tool is called before any streaming content
        const assistantId = crypto.randomUUID()
        streamingAssistantIdRef.current = assistantId
        setMessages(prev => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            sentiment: 'none',
            todos: data.todos,
            currentTodoIndex: data.currentTodoIndex
          }
        ])
      }
    }

    // Handle error events - mark current todo as failed
    const handleTodoError = (data: { error: string; timestamp: number; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.log('[RemixAI Assistant] Todo error received:', data)
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m => {
            if (m.id !== streamingAssistantIdRef.current) return m
            // Mark the current in-progress todo as failed
            const updatedTodos = m.todos?.map((todo, idx) => {
              if (todo.status === 'in_progress' || idx === m.currentTodoIndex) {
                return { ...todo, status: 'failed' as const }
              }
              return todo
            })
            return {
              ...m,
              todos: updatedTodos,
              isExecutingTools: false,
              executingToolName: undefined,
              executingToolArgs: undefined,
              executingToolUIString: undefined
            }
          })
        )
      }
    }

    // Handle agent error events - display error message
    const handleAgentError = (data: { message: string; timestamp: number; type: string; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.error('[RemixAI Assistant] Agent error:', data)
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? {
                ...m,
                error: data.message,
                isExecutingTools: false,
                executingToolName: undefined,
                executingToolArgs: undefined,
                executingToolUIString: undefined,
                todos: m.todos?.map(todo =>
                  todo.status === 'in_progress'
                    ? { ...todo, status: 'failed' as const }
                    : todo
                )
              }
              : m
          )
        )
      }
    }

    // Handle API errors (rate limits, quota exceeded, etc.)
    const handleApiError = (data: { type: string; message: string; retryable: boolean; retryAfter?: number; originalError?: string; timestamp: number; threadId?: string }) => {
      if (isStoppedRef.current) return
      remixAILogger.error('[RemixAI Assistant] API error:', data)
      setIsStreaming(false)

      // Do NOT write the error into the chat bubble — it is surfaced by the
      // notice strip above the prompt. Just clear the in-flight tool/todo
      // status on the streaming bubble.
      if (streamingAssistantIdRef.current) {
        setMessages(prev =>
          prev.map(m =>
            m.id === streamingAssistantIdRef.current
              ? {
                ...m,
                isExecutingTools: false,
                executingToolName: undefined,
                executingToolArgs: undefined,
                executingToolUIString: undefined,
                todos: m.todos?.map(todo =>
                  todo.status === 'in_progress'
                    ? { ...todo, status: 'failed' as const }
                    : todo
                )
              }
              : m
          )
        )
      }
    }

    props.plugin.on('remixAI', 'onStreamResult', handleStreamChunk)
    props.plugin.on('remixAI', 'onStreamComplete', handleStreamComplete)
    props.plugin.on('remixAI', 'onThinking', handleThinking)
    props.plugin.on('remixAI', 'onModelUsed', handleModelUsed)
    props.plugin.on('remixAI', 'onStreamReplace', handleStreamReplace)
    props.plugin.on('remixAI', 'onModelDegraded', handleModelDegraded)
    props.plugin.on('remixAI', 'onToolCall', handleToolCall)
    props.plugin.on('remixAI', 'onSubagentStart', handleSubagentStart)
    props.plugin.on('remixAI', 'onSubagentComplete', handleSubagentComplete)
    props.plugin.on('remixAI', 'onTaskStart', handleTaskStart)
    props.plugin.on('remixAI', 'onTaskComplete', handleTaskComplete)
    props.plugin.on('remixAI', 'onTodoUpdate', handleTodoUpdate)
    props.plugin.on('remixAI', 'onTodoError', handleTodoError)
    props.plugin.on('remixAI', 'onAgentError', handleAgentError)
    props.plugin.on('remixAI', 'onApiError', handleApiError)

    // Subscribe to the assistant-state machine so the cooldown banner
    // can render a live countdown when the AI service rate-limits us.
    const refreshCooldown = async () => {
      try {
        const display = await props.plugin.call('assistantState' as any, 'getCooldownDisplay')
        if (display) {
          const key = `${display.code}:${display.expiresAt ?? ''}`
          if (dismissedCooldownKeyRef.current === key) {
            return // user dismissed this exact cooldown — don't bring it back
          }
        } else {
          dismissedCooldownKeyRef.current = null
        }
        setCooldownDisplay(display)
      } catch { /* assistantState not active — ignore */ }
    }
    // Same pattern as cooldown: ask the plugin for the typed notice for
    // any pending error that's NOT already covered by the cooldown banner
    // or plan-manager hand-off. Re-ran on every stateChanged.
    const refreshChatNotice = async () => {
      try {
        const notice = await props.plugin.call('assistantState' as any, 'getChatNotice')
        // Notices raised here in the chat (not by assistantState) survive a
        // refresh that has nothing to say — a credits update after every
        // answer used to wipe the "served by another model" warning at once.
        setChatNotice(prev => notice ?? (prev && LOCAL_CHAT_NOTICE_CODES.has(prev.code) ? prev : null))
      } catch { /* assistantState not active — ignore */ }
    }
    // Refresh the model catalogue from the assistantState plugin. Same
    // pattern as the cooldown display — the plugin re-emits stateChanged
    // whenever permissions land or auth flips, so the picker stays in sync.
    const refreshModels = async () => {
      try {
        const models = await props.plugin.call('assistantState' as any, 'getAvailableModels')
        remixAILogger.log('[remix-ai-assistant] getAvailableModels →',
          Array.isArray(models) ? models.map((m: any) => `${m.id}(${m.available ? 'on' : 'off'})`).join(', ') : models)
        if (Array.isArray(models) && models.length > 0) {
          // BYOK policy: Bedrock rows stay hidden until its bearer token is
          // stored, and key-only rows on the other providers go unavailable
          // when their key is deleted (kept in sync by onApiKeysChange above).
          const presence = await readByokKeyPresence()
          setByokKeyPresence(presence)
          setAvailableModels(applyByokKeyPolicy(models, presence))
        }
      } catch (e) { remixAILogger.warn('[remix-ai-assistant] getAvailableModels failed', e) }
    }
    const refreshFeatures = async () => {
      try {
        // const mcp = await props.plugin.call('assistantState' as any, 'hasFeature', 'mcp:basicExternal')
        setMcpEnabled(true)
        // When the section gets hidden, also collapse the inner toggle so
        // we don't leave MCP enhancement "on" for a user who can no longer
        // see or control it.
        // if (!mcp) setMcpEnhanced(false)
      } catch { /* assistantState not active — ignore */ }
    }
    const onAssistantStateChange = (snap: any) => {
      remixAILogger.log('[remix-ai-assistant] stateChanged event received', {
        availability: snap?.availability,
        permissionsState: snap?.permissionsState,
        isAuthenticated: snap?.isAuthenticated,
        cooldown: snap?.cooldown,
        ai_models_len: Array.isArray(snap?.permissions?.ai_models) ? snap.permissions.ai_models.length : 'absent'
      })
      setIsAuthenticated(!!snap?.isAuthenticated)
      // Derive pill visibility from the same snapshot. `ai:modes_coming_soon`
      // wins over the specific entitlement so a soft-launch account never
      // exposes a working checkout pill.
      const features = snap?.permissions?.features
      const isOn = (key: string): boolean => {
        if (!features) return false
        if (Array.isArray(features)) return features.some((f: any) => f?.feature_name === key && f?.is_enabled !== false)
        const entry = features[key]
        if (entry == null) return false
        if (typeof entry === 'boolean') return entry
        return entry?.is_enabled !== false && entry?.allowed !== false
      }
      const comingSoon = isOn(Features.AI_MODES_COMING_SOON)

      // Check specific feature permissions
      setHasAuditorPermission(isOn(Features.AI_AUDITOR))
      setHasSkillsPermission(isOn(Features.AI_SKILLS))

      const nextPillStates = {
        upgrade: (comingSoon || isOn(Features.AI_UPGRADE_AVAILABLE)) ? 'available' : 'hidden',
        buyCredits: isOn(Features.AI_BUY_CREDITS) ? 'available' : 'hidden'
      } as const
      setPillStates(nextPillStates)
      void refreshCooldown()
      void refreshModels()
      void refreshFeatures()
      void refreshChatNotice()
    }
    props.plugin.on('assistantState' as any, 'stateChanged', onAssistantStateChange)
    // Initial probe — covers the case where the panel mounts after
    // permissions have already loaded.
    void refreshCooldown()
    void refreshModels()
    void refreshFeatures()
    void refreshChatNotice()
    // Seed the authenticated flag synchronously from the cached snapshot
    // so the composer never flashes a "sign in" CTA for an already
    // logged-in user on remount.
    ;(async () => {
      try {
        const snap: any = await props.plugin.call('assistantState' as any, 'getSnapshot')
        if (snap) {
          setIsAuthenticated(!!snap.isAuthenticated)
          // Reuse the same derivation as the event handler so the initial
          // pill state is correct without waiting for a stateChanged.
          onAssistantStateChange(snap)
        }
      } catch { /* assistantState not active */ }
    })()

    // Load the public plans catalog once so upsell badges can name the
    // cheapest plan that grants a locked feature (e.g. "Pro").
    ;(async () => {
      try {
        const plans: PublicPlan[] = await props.plugin.call('auth' as any, 'getPublicPlans')
        if (Array.isArray(plans) && plans.length) setPublicPlans(plans)
      } catch { /* auth plugin not active */ }
    })()

    // Human-in-the-loop: listen for tool approval requests (batch processing)
    const handleToolApproval = (request: ToolApprovalRequest) => {
      // Don't show new approval dialogs if the request has been stopped.
      // Claude Code bridge requests are not part of that run: always show them.
      if (isStoppedRef.current && request.origin !== 'claude-bridge') return
      remixAILogger.log('[Assistant UI] approval requested', request.toolName, request.requestId)
      // "Auto-accept all tool changes" is about file edits. Letting it answer
      // "may we photograph your screen?" would make a privacy decision the
      // user never knowingly made.
      if (request.category === 'screen_capture') {
        trackMatomoEvent({
          category: 'ai',
          action: 'remixAI',
          name: 'screen_capture_prompt',
          value: request.consent?.wholeIde === false ? 'region' : 'full_ide',
          isClick: false
        })
      }
      // Nor a deletion: auto-accept was switched on to stop confirming edits,
      // not to let the agent wipe folders unseen.
      if (hitlAutoAcceptRef.current && request.category !== 'screen_capture' && request.category !== 'file_delete') {
        try {
          ;(props.plugin as any).respondToToolApproval({
            requestId: request.requestId,
            approved: true
          })
          remixAILogger.log('[HITL][AutoAccept] approved', request.requestId)
        } catch (err: any) {
          remixAILogger.error('[HITL][AutoAccept] Failed to auto-approve:', err)
        }
        return
      }
      setPendingApprovals(prev => [...prev, request])
    }
    props.plugin.on('remixAI', 'onToolApprovalRequired', handleToolApproval)

    // The agent settled these without the user (its run stopped or it was
    // rebuilt). An Allow clicked on one of them would reach no-one.
    const handleToolApprovalCancelled = (data: { requestIds: string[] }) => {
      const cancelled = new Set(data?.requestIds || [])
      if (cancelled.size === 0) return
      remixAILogger.log('[Assistant UI] approvals cancelled by the agent', Array.from(cancelled))
      setPendingApprovals(prev => prev.filter(approval => !cancelled.has(approval.requestId)))
      setReviewingApprovals(prev => new Set(Array.from(prev).filter(id => !cancelled.has(id))))
      if (pendingDiffApprovalRef.current && cancelled.has(pendingDiffApprovalRef.current.requestId)) {
        pendingDiffApprovalRef.current = null
      }
    }
    props.plugin.on('remixAI', 'onToolApprovalCancelled', handleToolApprovalCancelled)

    // DApp update review: listen for post-update file changes
    const handleDappUpdateCompleted = (data: { slug: string; files: Record<string, string>; backups: Record<string, string> }) => {
      remixAILogger.log('[DAppReview] Update completed for:', data.slug, '- files:', Object.keys(data.files).length)
      // Find the latest assistant message (may or may not be streaming) and attach review data
      setMessages(prev => {
        // Find the last assistant message to attach the review to
        const lastAssistantIdx = [...prev].reverse().findIndex(m => m.role === 'assistant')
        if (lastAssistantIdx === -1) return prev
        const targetIdx = prev.length - 1 - lastAssistantIdx
        return prev.map((m, idx) =>
          idx === targetIdx
            ? {
              ...m,
              dappUpdateReview: {
                workspaceName: data.slug,
                files: data.files,
                backups: data.backups,
                status: 'pending' as const
              }
            }
            : m
        )
      })
    }
    props.plugin.on('remixAI', 'onDappUpdateCompleted', handleDappUpdateCompleted)

    // Generative UI: attach UI tree to the active streaming message, or create one if none exists yet
    const handleRenderUI = (payload: { tree: Record<string, any>; title?: string }) => {
      if (!isValidUIPayload(payload)) {
        remixAILogger.warn('[render_ui] received invalid UI payload — root node type missing or unrecognised, ignoring', payload)
        return
      }
      const activeId = streamingAssistantIdRef.current
      if (activeId) {
        // Attach to the message that is currently streaming, and retire any
        // earlier component: a superseded picker left live in the transcript is
        // still clickable, and answering it sends the model back into an
        // exchange it has already moved past.
        setMessages(prev => prev.map(m => {
          if (m.id === activeId) return { ...m, uiComponent: payload, uiComponentStale: false }
          return m.uiComponent && !m.uiComponentStale ? { ...m, uiComponentStale: true } : m
        }))
        return
      }
      // No active stream yet (render_ui called before any text) — create an assistant bubble
      // and wire it up so subsequent stream chunks append to it rather than creating a new one
      const uiMsgId = crypto.randomUUID()
      streamingAssistantIdRef.current = uiMsgId
      setMessages(prev => [
        ...prev.map(m => m.uiComponent && !m.uiComponentStale ? { ...m, uiComponentStale: true } : m),
        {
          id: uiMsgId,
          role: 'assistant' as const,
          content: '',
          timestamp: Date.now(),
          sentiment: 'none' as const,
          uiComponent: payload
        }
      ])
    }
    props.plugin.on('remixAI', 'renderUI', handleRenderUI)

    /**
     * The assistant took a picture of the IDE. Put it in the transcript so the
     * user can see exactly what was sent on their behalf — a consent prompt
     * they answered minutes ago is not a record of what left the machine.
     *
     * Two copies cross into the chat: the thumbnail that renders in the
     * bubble, and a full-view JPEG that opens when it is clicked. Only the
     * thumbnail survives into storage — `stripAttachmentPayloads` drops
     * `dataUrl` — and the copy the model reads stays in the vision buffer.
     */
    const handleScreenshotCaptured = (payload: {
      id: string
      thumbnailDataUrl: string
      previewDataUrl?: string
      label?: string
      capturedAt?: number
      reason?: string
    }) => {
      if (!payload?.thumbnailDataUrl) return
      // Fires for every capture, including the ones that needed no prompt —
      // the gap against screen_capture_prompt is how much is happening silently.
      trackMatomoEvent({
        category: 'ai',
        action: 'remixAI',
        name: 'screen_capture_taken',
        isClick: false
      })
      const attachment: ChatAttachment = {
        id: payload.id || crypto.randomUUID(),
        name: payload.label ? `Screenshot of ${payload.label}` : 'Screenshot of your IDE',
        mimeType: 'image/jpeg',
        kind: 'image',
        thumbnailDataUrl: payload.thumbnailDataUrl,
        // Full-view copy, opened when the thumbnail is clicked. In memory
        // only — stripAttachmentPayloads drops `dataUrl` before persistence.
        dataUrl: payload.previewDataUrl,
        source: 'ai-capture'
      }
      const activeId = streamingAssistantIdRef.current
      if (activeId) {
        setMessages(prev => prev.map(m => m.id === activeId
          ? { ...m, attachments: [...(m.attachments || []), attachment]}
          : m))
        return
      }
      const capMsgId = crypto.randomUUID()
      streamingAssistantIdRef.current = capMsgId
      setMessages(prev => [
        ...prev,
        {
          id: capMsgId,
          role: 'assistant' as const,
          content: '',
          timestamp: payload.capturedAt || Date.now(),
          sentiment: 'none' as const,
          attachments: [attachment]
        }
      ])
    }
    props.plugin.on('remixAI', 'aiScreenshotCaptured', handleScreenshotCaptured)

    const handleModelSwitchRequested = (data: { modelId: string; provider?: string; displayName?: string; reason?: string }) => {
      if (!data?.modelId) return
      setPendingModelSwitch(data)
    }
    props.plugin.on('remixAI', 'modelSwitchRequested', handleModelSwitchRequested)

    return () => {
      props.plugin.off('remixAI', 'onStreamResult')
      props.plugin.off('remixAI', 'onStreamComplete')
      props.plugin.off('remixAI', 'onThinking')
      props.plugin.off('remixAI', 'onModelUsed')
      props.plugin.off('remixAI', 'onStreamReplace')
      props.plugin.off('remixAI', 'onModelDegraded')
      props.plugin.off('remixAI', 'onToolCall')
      props.plugin.off('remixAI', 'onSubagentStart')
      props.plugin.off('remixAI', 'onSubagentComplete')
      props.plugin.off('remixAI', 'onTaskStart')
      props.plugin.off('remixAI', 'onTaskComplete')
      props.plugin.off('remixAI', 'onTodoUpdate')
      props.plugin.off('remixAI', 'onTodoError')
      props.plugin.off('remixAI', 'onAgentError')
      props.plugin.off('remixAI', 'onApiError')
      props.plugin.off('remixAI', 'onToolApprovalRequired')
      props.plugin.off('remixAI', 'onToolApprovalCancelled')
      props.plugin.off('remixAI', 'onDappUpdateCompleted')
      props.plugin.off('remixAI', 'renderUI')
      props.plugin.off('remixAI', 'aiScreenshotCaptured')
      props.plugin.off('remixAI', 'modelSwitchRequested')
      try { props.plugin.off('assistantState' as any, 'stateChanged') } catch { /* noop */ }
    }
  }, [props.plugin])

  // bubble messages up to parent
  useEffect(() => {
    props.onMessagesChange?.(messages)
  }, [messages, props.onMessagesChange])

  // Smart auto-scroll: only scroll to bottom if:
  useEffect(() => {
    const node = historyRef.current
    if (!node || messages.length === 0) return

    const userSentNewMessage = messages.length > lastMessageCountRef.current &&
                                messages[messages.length - 1]?.role === 'user'
    // Auto-scroll conditions:
    // - User sent a new message (always scroll)
    // - User hasn't scrolled up (scrolling back to the bottom clears userHasScrolledRef)
    if (userSentNewMessage || !userHasScrolledRef.current) {
      node.scrollTop = node.scrollHeight
      userHasScrolledRef.current = false
    }
    setShowJumpToLatest(node.scrollHeight - node.scrollTop - node.clientHeight > 30)

    lastMessageCountRef.current = messages.length
  }, [messages, isStreaming])

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [])

  useEffect(() => {
    // Focus textarea when streaming stops (after request processing)
    if (!isStreaming && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [isStreaming])

  // helper to toggle like / dislike feedback and push Matomo events
  const recordFeedback = (msgId: string, next: 'like' | 'dislike' | 'none') => {
    setMessages(prev =>
      prev.map(m => (m.id === msgId ? { ...m, sentiment: next } : m))
    )
    if (next === 'like') {
      trackMatomoEvent<AIEvent>({ category: 'ai', action: 'remixAI', name: 'like-response', isClick: true })
    } else if (next === 'dislike') {
      trackMatomoEvent<AIEvent>({ category: 'ai', action: 'remixAI', name: 'dislike-response', isClick: true })
    }
  }

  // Helper: remove a specific approval from the pending list
  const removeApproval = useCallback((requestId: string) => {
    setReviewingApprovals(prev => {
      const next = new Set(prev)
      next.delete(requestId)
      return next
    })
    pendingDiffApprovalRef.current = null
    setPendingApprovals(prev => prev.filter(approval => approval.requestId !== requestId))
  }, [])

  // Deploys, transactions and other tools leave a line in the answer once
  // decided. File edits don't need one: their change lines already say it.
  const recordApprovalDecisions = useCallback((approvals: ToolApprovalRequest[], approved: boolean) => {
    const decided = approvals.filter(a => a.category !== 'screen_capture' && (!a.filePath || a.category === 'deployment' || a.category === 'transaction'))
    if (decided.length === 0) return
    const steps: ToolStep[] = decided.map(a => {
      const { verb, subject } = describeApproval(a)
      return { label: `${approved ? 'Accepted' : 'Rejected'}: ${verb} ${subject}`, status: approved ? 'done' : 'failed', kind: 'decision' }
    })
    setMessages(prev => {
      const targetId = streamingAssistantIdRef.current || [...prev].reverse().find(m => m.role === 'assistant')?.id
      if (!targetId) return prev
      return prev.map(m => m.id === targetId ? { ...m, toolSteps: [...(m.toolSteps ?? []), ...steps]} : m)
    })
  }, [])

  /**
   * Open showCustomDiff in the editor for line-by-line review.
   * The agent stays blocked until the user clicks Accept All or Reject All.
   */
  const handleReviewChanges = useCallback(async (approval: ToolApprovalRequest) => {
    if (!approval) return
    const { proposedContent, requestId } = approval
    const { filePath } = approval
    if (!filePath || !proposedContent) {
      remixAILogger.warn('[HITL][Review] Cannot open review — missing filePath or proposedContent')
      return
    }

    // Normalize path: Remix fileManager expects paths without leading '/'
    // (e.g. 'contracts/X.sol', not '/contracts/X.sol')
    const normalizedPath = filePath.replace(/^\/+/, '')

    try {
      // For new files: create empty file and open it (same as Stefan's handler pattern)
      const exists = await props.plugin.call('fileManager', 'exists', normalizedPath)
      if (!exists) {

        await props.plugin.call('fileManager', 'writeFile', normalizedPath, '')
      }
      await props.plugin.call('fileManager', 'open', normalizedPath)

      // Store pending state before calling showCustomDiff
      pendingDiffApprovalRef.current = { requestId, filePath: normalizedPath }
      setReviewingApprovals(prev => new Set([...prev, requestId]))

      // Call showCustomDiff — this shows inline diff with Accept/Decline widgets
      await props.plugin.call('editor', 'showCustomDiff', normalizedPath, proposedContent)

    } catch (err) {
      remixAILogger.error('[HITL][Review] Failed to open showCustomDiff:', err)
      // Fallback: reset reviewing state so the modal buttons are usable again
      setReviewingApprovals(prev => {
        const next = new Set(prev)
        next.delete(requestId)
        return next
      })
      pendingDiffApprovalRef.current = null
    }
  }, [props.plugin])

  // Listen for Accept All / Reject All events from the editor
  useEffect(() => {
    const handleDiffAccepted = async (file: string) => {
      const pending = pendingDiffApprovalRef.current
      if (!pending) return

      // Read the final editor model content (includes selective accept/decline)
      let finalContent: string | undefined
      try {
        finalContent = await props.plugin.call('editor', 'getText')

      } catch (err) {
        remixAILogger.warn('[HITL][Review] Could not read editor text, using proposedContent as fallback')
      }

      // Send approval with the final content as modifiedArgs
      const modifiedArgs = finalContent ? { content: finalContent } : undefined
      ;(props.plugin as any).respondToToolApproval({
        requestId: pending.requestId,
        approved: true,
        modifiedArgs
      })

      removeApproval(pending.requestId)
    }

    const handleDiffRejected = (file: string) => {
      const pending = pendingDiffApprovalRef.current
      if (!pending) return

      ;(props.plugin as any).respondToToolApproval({
        requestId: pending.requestId,
        approved: false
      })

      removeApproval(pending.requestId)
    }

    props.plugin.on('editor', 'customDiffAccepted', handleDiffAccepted)
    props.plugin.on('editor', 'customDiffRejected', handleDiffRejected)

    return () => {
      props.plugin.off('editor', 'customDiffAccepted')
      props.plugin.off('editor', 'customDiffRejected')
    }
  }, [props.plugin, removeApproval])

  const handleApproveToolAction = useCallback(async (approval: ToolApprovalRequest, options?: { modifiedArgs?: Record<string, any>; enableAutoAccept?: boolean }) => {
    if (!approval) return
    remixAILogger.log('[Assistant UI] handleApproveToolAction', approval.toolName, approval.requestId)

    // Close DiffEditor tab if the user had opened a Review
    if (reviewingApprovals.has(approval.requestId)) {
      try {
        const sessions = await props.plugin.call('editor', 'getDiffSessions')
        for (const session of sessions) {
          await props.plugin.call('editor', 'closeDiffSession', session.id)
        }
      } catch (err) {
        remixAILogger.warn('[HITL] Failed to close diff sessions:', err)
      }
    }

    // Enable auto-accept if the user checked the checkbox in the modal
    if (options?.enableAutoAccept && !hitlAutoAcceptRef.current) {
      setHitlAutoAccept(true)
      localStorage.setItem(HITL_AUTO_ACCEPT_KEY, 'true')
      remixAILogger.log('[HITL] Auto-accept ENABLED from approval modal')
    }

    try {
      ;(props.plugin as any).respondToToolApproval({
        requestId: approval.requestId,
        approved: true,
        modifiedArgs: options?.modifiedArgs
      })
      remixAILogger.log('[Assistant UI] respondToToolApproval emitted', approval.requestId)
    } catch (err) {
      remixAILogger.error('[Assistant UI] respondToToolApproval threw', approval.requestId, err)
    }
    recordApprovalDecisions([approval], true)
    removeApproval(approval.requestId)
  }, [props.plugin, removeApproval, reviewingApprovals, recordApprovalDecisions])

  const handleRejectToolAction = useCallback(async (approval: ToolApprovalRequest) => {
    if (!approval) return

    // Close DiffEditor tab if the user had opened a Review
    if (reviewingApprovals.has(approval.requestId)) {
      try {
        const sessions = await props.plugin.call('editor', 'getDiffSessions')
        for (const session of sessions) {
          await props.plugin.call('editor', 'closeDiffSession', session.id)
        }
      } catch (err) {
        remixAILogger.warn('[HITL] Failed to close diff sessions:', err)
      }
    }

    ;(props.plugin as any).respondToToolApproval({
      requestId: approval.requestId,
      approved: false
    })
    recordApprovalDecisions([approval], false)
    removeApproval(approval.requestId)
  }, [props.plugin, removeApproval, reviewingApprovals, recordApprovalDecisions])

  /**
   * Answers a screen-capture consent prompt. The scope travels with the
   * response so the gate knows how long the answer holds; "always" is the only
   * one that outlives the session, so it is also the only one written to
   * settings.
   *
   * "Don't allow" is deliberately a one-time no rather than "never ask again":
   * a misclick should not silently blind the assistant forever. Turning it off
   * permanently is a deliberate trip to Settings.
   */
  const handleScreenCaptureDecision = useCallback(async (approval: ToolApprovalRequest, scope: ApprovalScope) => {
    if (!approval) return
    remixAILogger.log('[Assistant UI] screen-capture decision', scope, approval.requestId)

    // How often people grant, scope or refuse screen sharing is the signal
    // that tells us whether this prompt is understood or just dismissed.
    trackMatomoEvent({
      category: 'ai',
      action: 'remixAI',
      name: 'screen_capture_decision',
      value: `${scope}|${approval.consent?.wholeIde === false ? 'region' : 'full_ide'}`,
      isClick: true
    })

    if (scope === 'always') {
      try {
        await props.plugin.call('config' as any, 'setAppParameter', `settings/${SCREEN_CAPTURE_SETTING}`, 'always')
      } catch (err) {
        remixAILogger.warn('[ScreenCapture] could not persist "always allow"', err)
      }
    }

    try {
      ;(props.plugin as any).respondToToolApproval({
        requestId: approval.requestId,
        approved: scope !== 'deny',
        scope
      })
    } catch (err) {
      remixAILogger.error('[ScreenCapture] respondToToolApproval threw', approval.requestId, err)
    }
    removeApproval(approval.requestId)
  }, [props.plugin, removeApproval])
  // AI mode changes panel
  useEffect(() => {
    const handleFileChanged = async (change: AIFileChange) => {
      // Where the change happened in the answer: the streaming bubble and the end of its text
      const messageId = streamingAssistantIdRef.current || undefined
      const bubbleText = messageId ? messagesRef.current.find(m => m.id === messageId)?.content || '' : ''
      const record: AIFileChangeRecord = { ...change, messageId, anchor: bubbleText.slice(-CHANGE_ANCHOR_LENGTH) }
      try {
        record.workspace = (await props.plugin.call('filePanel' as any, 'getCurrentWorkspace'))?.name
      } catch { /* no workspace information */ }
      try {
        record.gitHead = await props.plugin.call('dgitApi' as any, 'resolveref', { ref: 'HEAD' })
      } catch { /* not a git repository */ }
      updateLiveFileChanges([...liveFileChangesRef.current, record])
    }
    props.plugin.on('remixAI', 'onAIFileChanged', handleFileChanged)
    return () => {
      props.plugin.off('remixAI', 'onAIFileChanged')
    }
  }, [props.plugin])

  // The conversation's file changes: those saved on its messages, then the answer being written.
  // Rebuilt when messages come and go or their changes change, not on every streamed token.
  const fileChangesSignature = messages.map(m => m.fileChanges ? `${m.id}:${m.fileChanges.length}` : m.id).join('|')
  const { changedFiles, fileChangesByMessage } = useMemo(() => {
    // Each change shows in the bubble that was streaming when it happened while that bubble
    // is still in the list; after a reload, in the saved answer that carries it.
    const byMessage: Record<string, AIFileChangeRecord[]> = {}
    const messageIds = new Set(messages.map(m => m.id))
    const place = (record: AIFileChangeRecord, ownerId: string | undefined) => {
      const target = record.messageId && messageIds.has(record.messageId) ? record.messageId : ownerId
      if (target) (byMessage[target] = byMessage[target] || []).push(record)
    }
    messages.forEach(m => m.fileChanges?.forEach(record => place(record, m.id)))
    const lastAssistantId = [...messages].reverse().find(m => m.role === 'assistant')?.id
    liveFileChanges.forEach(record => place(record, lastAssistantId))
    return {
      changedFiles: foldFileChanges([...messages.filter(m => m.fileChanges?.length).map(m => m.fileChanges), liveFileChanges]),
      fileChangesByMessage: byMessage
    }
  }, [fileChangesSignature, liveFileChanges])

  // Flag files that no longer hold what the agent wrote (edited since, branch switched, ...)
  useEffect(() => {
    if (!showChangesPanel) return
    let cancelled = false
    ;(async () => {
      let workspace: string | undefined
      try {
        workspace = (await props.plugin.call('filePanel' as any, 'getCurrentWorkspace'))?.name
      } catch { /* no workspace information */ }
      const stale = new Set<string>()
      for (const file of changedFiles) {
        if (file.deleted || (file.workspace && workspace && file.workspace !== workspace)) continue
        try {
          const exists = await props.plugin.call('fileManager', 'exists', file.path)
          const content = exists ? await props.plugin.call('fileManager', 'readFile', file.path) : null
          if (content !== file.latestContent) stale.add(file.key)
        } catch { /* unreadable: leave it unflagged */ }
      }
      if (cancelled) return
      setChangesWorkspace(workspace)
      setStaleChangeKeys(stale.size ? stale : NO_STALE_KEYS)
    })()
    return () => {
      cancelled = true
    }
  }, [showChangesPanel, changedFiles, props.plugin])

  const reviewableApprovals = useMemo(() => pendingApprovals.filter(isReviewableApproval), [pendingApprovals])

  const openChangesPanel = useCallback((selection: AIChangesSelection = null) => {
    setChangesSelection(selection)
    setShowChangesPanel(true)
    if (props.showHistorySidebar) props.onToggleHistorySidebar?.()
  }, [props.showHistorySidebar, props.onToggleHistorySidebar])

  const closeChangesPanel = useCallback(() => {
    setShowChangesPanel(false)
    setChangesSelection(null)
  }, [])

  const toggleChangesPanel = useCallback(() => {
    if (showChangesPanel) closeChangesPanel()
    else openChangesPanel()
  }, [showChangesPanel, openChangesPanel, closeChangesPanel])

  // History and changes share the right column in AI mode
  useEffect(() => {
    if (props.showHistorySidebar) setShowChangesPanel(false)
  }, [props.showHistorySidebar])

  useEffect(() => {
    setChangesSelection(null)
    updateLiveFileChanges([])
  }, [props.currentConversationId])

  // Open the panel on the diff when the agent waits for approval of a file change
  const seenApprovalIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const fresh = reviewableApprovals.filter(approval => !seenApprovalIdsRef.current.has(approval.requestId))
    fresh.forEach(approval => seenApprovalIdsRef.current.add(approval.requestId))
    if (fresh.length === 0 || !props.isMaximized) return
    setShowChangesPanel(true)
    setChangesSelection(current => {
      const stillValid = current && (current.kind === 'file' || reviewableApprovals.some(approval => approval.requestId === current.requestId))
      return stillValid ? current : { kind: 'pending', requestId: fresh[0].requestId }
    })
    if (props.showHistorySidebar) props.onToggleHistorySidebar?.()
  }, [reviewableApprovals, props.isMaximized])

  // After a decision in the panel, move on to the next file waiting for approval
  const selectNextPendingChange = useCallback((decided: ToolApprovalRequest) => {
    const next = reviewableApprovals.find(approval => approval.requestId !== decided.requestId)
    setChangesSelection(next ? { kind: 'pending', requestId: next.requestId } : null)
  }, [reviewableApprovals])

  const acceptChangeFromPanel = useCallback((approval: ToolApprovalRequest) => {
    selectNextPendingChange(approval)
    handleApproveToolAction(approval)
  }, [selectNextPendingChange, handleApproveToolAction])

  const rejectChangeFromPanel = useCallback((approval: ToolApprovalRequest) => {
    selectNextPendingChange(approval)
    handleRejectToolAction(approval)
  }, [selectNextPendingChange, handleRejectToolAction])

  // An edit RemixAI already made, as a view-only diff in the editor
  const openAppliedDiff = useCallback(async (change: { path: string, oldContent: string, newContent: string, existed: boolean, deleted?: boolean }) => {
    try {
      await props.plugin.call('fileManager' as any, 'diff', {
        type: change.deleted ? 'deleted' : change.existed ? 'modified' : 'added',
        path: change.path.replace(/^\/+/, ''),
        hashOriginal: contentHash(change.oldContent),
        hashModified: contentHash(change.newContent),
        original: change.oldContent,
        modified: change.newContent,
        readonly: true,
        source: 'ai-applied'
      })
    } catch (err) {
      remixAILogger.warn('[AIChanges] Failed to open the diff', err)
    }
  }, [props.plugin])

  // A change line in the chat: its file in the changes panel in AI mode, else that edit's diff in the editor
  const openFileChange = useCallback((change: AIFileChangeRecord) => {
    if (props.isMaximized) {
      openChangesPanel({ kind: 'file', key: changeKey(change.workspace, change.path) })
      return
    }
    openAppliedDiff(change)
  }, [props.isMaximized, openChangesPanel, openAppliedDiff])

  // Code mode: a row of the changes list opens in the editor, where there is more room than in the chat
  const openChangeInEditor = useCallback((selection: AIChangesSelection) => {
    if (!selection) return
    if (selection.kind === 'pending') {
      const approval = reviewableApprovals.find(approval => approval.requestId === selection.requestId)
      if (approval) handleReviewChanges(approval)
      return
    }
    const file = changedFiles.find(file => file.key === selection.key)
    if (file) openAppliedDiff({ path: file.path, oldContent: file.baseContent, newContent: file.latestContent, existed: file.existed, deleted: file.deleted })
  }, [reviewableApprovals, changedFiles, handleReviewChanges, openAppliedDiff])

  const openChangedFileInEditor = useCallback(async (path: string) => {
    try {
      await props.plugin.call('fileManager', 'open', path.replace(/^\/+/, ''))
      await props.plugin.restorePanel()
    } catch (err) {
      remixAILogger.warn('[AIChanges] Failed to open file in editor', err)
    }
  }, [props.plugin])

  // Handle approving all pending approvals at once
  const handleApproveAll = useCallback(async () => {
    // Close any open DiffEditor sessions first
    if (reviewingApprovals.size > 0) {
      try {
        const sessions = await props.plugin.call('editor', 'getDiffSessions')
        for (const session of sessions) {
          await props.plugin.call('editor', 'closeDiffSession', session.id)
        }
      } catch (err) {
        remixAILogger.warn('[HITL] Failed to close diff sessions:', err)
      }
    }

    // Bulk-approving a batch of file edits must not also hand over a picture
    // of the user's screen — those stay on screen to be answered on their own.
    const approvals = pendingApprovals.filter(a => a.category !== 'screen_capture')
    for (const approval of approvals) {
      ;(props.plugin as any).respondToToolApproval({
        requestId: approval.requestId,
        approved: true
      })
    }
    recordApprovalDecisions(approvals, true)
    setPendingApprovals(prev => prev.filter(a => a.category === 'screen_capture'))
    setReviewingApprovals(new Set())
  }, [pendingApprovals, props.plugin, reviewingApprovals, recordApprovalDecisions])

  // Handle rejecting all pending approvals at once
  const handleRejectAll = useCallback(async () => {
    // Close any open DiffEditor sessions first
    if (reviewingApprovals.size > 0) {
      try {
        const sessions = await props.plugin.call('editor', 'getDiffSessions')
        for (const session of sessions) {
          await props.plugin.call('editor', 'closeDiffSession', session.id)
        }
      } catch (err) {
        remixAILogger.warn('[HITL] Failed to close diff sessions:', err)
      }
    }

    // Same reasoning as handleApproveAll: a consent prompt is answered
    // deliberately, not swept up in a bulk action about file edits.
    const approvals = pendingApprovals.filter(a => a.category !== 'screen_capture')
    for (const approval of approvals) {
      ;(props.plugin as any).respondToToolApproval({
        requestId: approval.requestId,
        approved: false
      })
    }
    recordApprovalDecisions(approvals, false)
    setPendingApprovals(prev => prev.filter(a => a.category === 'screen_capture'))
    setReviewingApprovals(new Set())
  }, [pendingApprovals, props.plugin, reviewingApprovals, recordApprovalDecisions])

  // ── DApp Update Review Handlers ──

  /** Close any open diff editor sessions */
  const closeDiffSessions = useCallback(async () => {
    try {
      const sessions = await props.plugin.call('editor', 'getDiffSessions')
      for (const session of sessions) {
        await props.plugin.call('editor', 'closeDiffSession', session.id)
      }
    } catch (err) {
      remixAILogger.warn('[DAppReview] Failed to close diff sessions:', err)
    }
  }, [props.plugin])

  /**
   * Retires a rendered component once the user has answered it.
   *
   * The answer goes to the model as a new turn, so without this the control
   * stays live in the transcript indefinitely and a second click would reopen
   * an exchange the model has already completed.
   */
  const handleUiComponentAnswered = useCallback((msgId: string) => {
    setMessages(prev => prev.map(m => m.id === msgId ? { ...m, uiComponentStale: true } : m))
  }, [])

  const handleDappReviewAcceptAll = useCallback(async (msgId: string) => {
    remixAILogger.log('[DAppReview] Accept all for message:', msgId)
    await closeDiffSessions()
    // Remove review data entirely so the card disappears
    setMessages(prev =>
      prev.map(m =>
        m.id === msgId && m.dappUpdateReview
          ? { ...m, dappUpdateReview: { ...m.dappUpdateReview, status: 'accepted' as const } }
          : m
      )
    )
  }, [closeDiffSessions])

  const handleDappReviewRevertAll = useCallback(async (msgId: string) => {
    const msg = messages.find(m => m.id === msgId)
    if (!msg?.dappUpdateReview) return
    const { backups, workspaceName } = msg.dappUpdateReview

    remixAILogger.log('[DAppReview] Reverting', Object.keys(backups).length, 'files in', workspaceName)

    // Close diff editors first
    await closeDiffSessions()

    try {
      // Ensure we're on the right workspace
      const currentWs = await props.plugin.call('filePanel', 'getCurrentWorkspace')
      if (currentWs?.name !== workspaceName) {
        await props.plugin.call('filePanel' as any, 'switchToWorkspace', {
          name: workspaceName,
          isLocalhost: false,
        })
        await new Promise(r => setTimeout(r, 300))
      }

      // Restore each backup file
      for (const [filePath, originalContent] of Object.entries(backups)) {
        const normalizedPath = filePath.startsWith('/') ? filePath : `/${filePath}`
        try {
          if (originalContent === '') {
            try {
              await props.plugin.call('fileManager', 'remove', normalizedPath)
              remixAILogger.log('[DAppReview] Deleted new file:', normalizedPath)
            } catch (e) {
              remixAILogger.warn('[DAppReview] Could not delete:', normalizedPath)
            }
          } else {
            await props.plugin.call('fileManager', 'writeFile', normalizedPath, originalContent)
            remixAILogger.log('[DAppReview] Reverted:', normalizedPath)
          }
        } catch (e: any) {
          remixAILogger.error('[DAppReview] Failed to revert file:', normalizedPath, e?.message)
        }
      }

      // Mark as reverted (card will hide via return null)
      setMessages(prev =>
        prev.map(m =>
          m.id === msgId && m.dappUpdateReview
            ? { ...m, dappUpdateReview: { ...m.dappUpdateReview, status: 'reverted' as const } }
            : m
        )
      )
      remixAILogger.log('[DAppReview] All files reverted in', workspaceName)
    } catch (e: any) {
      remixAILogger.error('[DAppReview] Revert failed:', e?.message)
    }
  }, [messages, props.plugin, closeDiffSessions])

  const handleDappReviewViewDiff = useCallback(async (filePath: string, newContent: string, oldContent: string) => {
    try {
      const normalizedPath = filePath.replace(/^\/+/, '')
      remixAILogger.log('[DAppReview] Opening diff for:', normalizedPath)

      // showCustomDiff compares current file content against proposed content.
      // Since the new content is already on disk, temporarily write old content
      // so the diff correctly shows before → after.
      const currentContent = await props.plugin.call('fileManager', 'readFile', normalizedPath).catch(() => '')

      if (currentContent === newContent && oldContent) {
        await props.plugin.call('fileManager', 'writeFile', normalizedPath, oldContent)
      }

      await props.plugin.call('fileManager', 'open', normalizedPath)
      await props.plugin.call('editor', 'showCustomDiff', normalizedPath, newContent)
    } catch (err) {
      remixAILogger.error('[DAppReview] Failed to show diff:', err)
    }
  }, [props.plugin])

  // Push a queued message (if any) into history once props update
  useEffect(() => {
    if (props.queuedMessage) {
      const { text, isEditorCodeAnalysis, timestamp, metadata } = props.queuedMessage
      setMessages(prev => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: isEditorCodeAnalysis ? 'editor_code_analysis' : 'user',
          content: text,
          ...(metadata?.displayText ? { displayContent: metadata.displayText } : {}),
          timestamp
        }
      ])
      // This path bypasses sendPrompt (it only paints the bubble), so emit the
      // prompt-provenance + engagement activities here too. Preset prompts
      // queued before the panel mounts would otherwise go untracked.
      trackPromptActivity(metadata, (text || '').trim().length, firstPromptStateRef.current.count)
    }
  }, [props.queuedMessage, trackPromptActivity])

  // Stop ongoing request - ALWAYS execute stop logic regardless of abort controller state
  const stopRequest = useCallback(() => {
    isStoppedRef.current = true

    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }

    // Capture the current user/assistant conversation so the reinitialized
    // LangGraph (after cancelRequest tears down the running graph) can be
    // seeded with the existing context. We snapshot from the React state
    // BEFORE the cleanup setState below mutates the array, and we filter
    // out empty/intermediate/status-only assistant bubbles.
    const historyMessages = messages
      .filter(m => {
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) return false
        const content = (m.content || '').trim()
        if (!content) return false
        if (m.role === 'assistant') {
          if (content.startsWith('***')) return false
          if (content.startsWith('**Request stopped by user!**')) return false
        }
        return true
      })
      .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }))

    // Fire-and-forget so the Stop button stays instant. Emitted as an engine
    // event via the assistant plugin (stopRequest) instead of
    // call('remixAI', 'cancelRequest') so it bypasses remixAI's serialized
    // request queue — otherwise it would deadlock behind the still-running
    // answer() it is trying to cancel. The next prompt dispatch is gated in
    // remixAIPlugin.answer/code_generation/code_explaining via
    // DeepAgentManager.awaitReady(), not here.
    try {
      ;(props.plugin as any).stopRequest(historyMessages)
    } catch (err) {
      remixAILogger.warn('[RemixAI Assistant] stopRequest failed:', err)
    }

    // Always stop streaming state
    setIsStreaming(false)

    if (clearToolTimeoutRef.current) {
      clearTimeout(clearToolTimeoutRef.current)
      clearToolTimeoutRef.current = null
    }

    uiToolCallbackRef.current = null
    const stoppedAssistantId = streamingAssistantIdRef.current
    const stoppedFileChanges = liveFileChangesRef.current.length ? liveFileChangesRef.current : undefined
    updateLiveFileChanges([])
    if (streamingAssistantIdRef.current) {
      const streamedId = streamingAssistantIdRef.current
      const idx = messages.findIndex(m => m.id === streamedId)
      const streamedContent = (idx >= 0 ? messages[idx].content || '' : '').trim()
      const userMsg = idx > 0 ? messages[idx - 1] : null
      if (userMsg && userMsg.role === 'user' && streamedContent) {
        Promise.resolve(ChatHistory.pushHistory(userMsg.content, streamedContent, userMsg.displayContent, { fileChanges: stoppedFileChanges, attachments: messages[idx].attachments }, { attachments: userMsg.attachments }))
          .then(() => props.plugin.loadConversations())
          .catch((err) => remixAILogger.warn('[RemixAI Assistant] failed to persist stopped stream:', err))
      }
    }

    streamingAssistantIdRef.current = null
    streamingSubagentBubbleRef.current = null
    setIsThinking(false)
    //@ts-ignore
    setMessages(prev => {
      const cleanedMessages = prev
        .map(m => m.id === stoppedAssistantId && stoppedFileChanges ? { ...m, fileChanges: stoppedFileChanges } : m)
        .filter(m => {
          if (m.role !== 'assistant' || m.stopped) return true
          const content = m.content.trim()
          return content !== '' && !content.startsWith('***')
        })
        .map(m => ({
          ...m,
          isExecutingTools: false,
          executingToolName: undefined,
          executingToolArgs: undefined,
          executingToolUIString: undefined,
          activeSubagent: undefined,
          subagentTask: undefined,
          currentTask: undefined,
          taskStatus: undefined,
          isIntermediateContent: undefined,
          // Mark any in_progress todos as stopped so spinner stops
          todos: m.todos?.map(todo =>
            todo.status === 'in_progress'
              ? { ...todo, status: 'stopped' as const }
              : todo
          ),
          currentTodoIndex: undefined
        }))

      // The stopped answer says so under itself; with nothing written yet, an empty answer carries the line
      if (stoppedAssistantId && cleanedMessages.some(m => m.id === stoppedAssistantId)) {
        return cleanedMessages.map(m => m.id === stoppedAssistantId ? { ...m, stopped: true } : m)
      }
      return [
        ...cleanedMessages,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: '',
          stopped: true,
          timestamp: Date.now(),
          sentiment: 'none'
        }
      ]
    })

    // Clear all pending HITL approval modals from the aborted request
    setPendingApprovals([])
    setReviewingApprovals(new Set())

    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'StopRequest', isClick: true })
  }, [props.plugin, isStreaming, messages])

  // reusable sender (used by both UI button and imperative ref)
  const sendPrompt = useCallback(
    async (prompt: string, isEditorCodeAnalysis: boolean = false, metadata?: ChatPromptMetadata, attachments: ChatAttachment[] = []) => {
      const trimmed = prompt.trim()
      // An image on its own is a valid prompt ("what is this?"), so only an
      // entirely empty turn is rejected.
      if ((!trimmed && attachments.length === 0) || isStreaming) return

      // Gate via assistantState — if the user is anonymous, unverified or
      // feature-blocked this opens planManager with the right reason and
      // returns false so we never show an orphan user bubble + null error.
      try {
        const ready = claudeBridgeActiveRef.current || await props.plugin.call('assistantState' as any, 'requireReady')
        if (!ready) return
      } catch { /* assistantState not active — fall through to legacy behaviour */ }

      // Navigate back to chat view if the history sidebar or the changes list replaced it
      if (props.showHistorySidebar && !props.isMaximized) {
        props.onToggleHistorySidebar?.()
      }
      if (!props.isMaximized) closeChangesPanel()

      // firstPromptStateRef holds the live message count — sendPrompt is
      // intentionally memoized without `messages`, so its closure value is stale.
      trackPromptActivity(metadata, trimmed.length, firstPromptStateRef.current.count)

      // The previous run's model no longer describes what is about to answer.
      setRunModel(null)
      auditHintShownRef.current = false
      auditRunningRef.current = false
      // Reset the per-turn "stream consumed" flag — it gates the
      // post-await duplicate-bubble guard further down.
      streamConsumedThisTurnRef.current = false
      // Clear any leftover subagent bubble ref from a previous turn so
      // the next subagent chunk creates a fresh bubble.
      streamingSubagentBubbleRef.current = null
      // Reset the stopped flag from any previous stop. Without this,
      // every event handler short-circuits and the new request appears
      // to silently swallow all stream chunks/tool events.
      isStoppedRef.current = false
      // Make sure no stale streaming bubble id leaks from a previous,
      // stopped turn — otherwise new chunks could append into an old
      // bubble that belongs to a different conversation/turn.
      streamingAssistantIdRef.current = null
      // Clear any error notice from a previous turn so the old warning
      // doesn't linger while a new request is in flight. If this request
      // also fails, refreshChatNotice picks up the fresh notice afterwards.
      dismissChatNotice()

      // optimistic user message
      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: isEditorCodeAnalysis ? 'editor_code_analysis' : 'user',
        content: trimmed,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(metadata?.displayText ? { displayContent: metadata.displayText.trim() } : {}),
        timestamp: Date.now()
      }
      setMessages(prev => [...prev, userMsg])

      const { count: priorMessageCount, conversationId: activeConversationId } = firstPromptStateRef.current
      if (priorMessageCount === 0 && activeConversationId) {
        // An attachment-only first message has no text to title the chat from
        props.plugin.onFirstPromptSent(activeConversationId, metadata?.displayText?.trim() || trimmed || describeAttachmentsForTitle(attachments))
      }

      /** append streaming chunks helper - clears tool status when content arrives */
      const appendAssistantChunk = (msgId: string, chunk: string) => {
        // Clear any pending tool status timeout since content is now displaying
        if (clearToolTimeoutRef.current) {
          clearTimeout(clearToolTimeoutRef.current)
          clearToolTimeoutRef.current = null
        }

        setIsThinking(false)
        setMessages(prev =>
          prev.map(m => (m.id === msgId ? {
            ...m,
            content: m.content + chunk,
            // Clear tool execution status when content starts arriving
            isExecutingTools: false,
            executingToolName: undefined,
            executingToolArgs: undefined,
            executingToolUIString: undefined
          } : m))
        )
      }

      try {
        abortControllerRef.current = new AbortController()
        setIsStreaming(true)

        // Add temporary assistant message for parsing status
        const parsingId = crypto.randomUUID()
        setMessages(prev => [
          ...prev,
          { id: parsingId, role: 'assistant', content: '***Processing command...***', timestamp: Date.now(), sentiment: 'none' }
        ])

        // callback to update parsing status with minimum display time
        const updateParsingStatus = (status: string): Promise<void> => {
          setMessages(prev =>
            prev.map(m => (m.id === parsingId ? { ...m, content: `***${status}***` } : m))
          )
          return new Promise<void>(resolve => setTimeout(resolve, 400))
        }

        const parseResult = await chatCmdParser.parse(trimmed, updateParsingStatus)

        if (parseResult) {
          // Remove the temporary parsing message and add the actual result
          setMessages(prev => [
            ...prev.filter(m => m.id !== parsingId),
            {
              id: crypto.randomUUID(),
              role: 'assistant',
              content: parseResult,
              timestamp: Date.now(),
              sentiment: 'none'
            }
          ])
          setIsStreaming(false)
          return
        }
        // Remove all temporary parsing message if no parse result
        setMessages(prev => prev.filter(m => m.id !== parsingId))

        GenerationParams.stream_result = true
        GenerationParams.stream = true
        GenerationParams.return_stream_response = true
        GenerationParams.threadId = await props.plugin.call('remixAI', 'getAssistantThrId') || ""

        // Attachments only travel on the DeepAgent route. Within it, text and
        // source files work on any model (they are sent as text), while images
        // and PDFs need a vision-capable one. Rather than drop the whole turn,
        // send what can be sent and name what was left out.
        const modelReadsImages = modelSupportsVision(selectedModelRef.current || undefined)
        const routeCarriesAttachments = aiRouteRef.current === 'agent'
        const sendable = !routeCarriesAttachments
          ? []
          : modelReadsImages
            ? attachments
            : attachments.filter(a => a.kind === 'text')
        const dropped = attachments.length - sendable.length

        if (dropped > 0) {
          const modelName = selectedModelRef.current?.displayName || 'The selected model'
          setChatNotice({
            severity: 'warning',
            code: routeCarriesAttachments ? 'MODEL_NO_VISION' : 'ROUTE_NO_ATTACHMENTS',
            title: dropped === attachments.length ? 'Attachments not sent' : 'Some attachments not sent',
            message: !routeCarriesAttachments
              ? 'Attachments are only supported by the agent route. Your message was sent without them.'
              : `${modelName} cannot read images or PDFs, so ${dropped} attachment(s) were left out. Pick a vision-capable model to include them.`,
            actionable: true
          })
        }
        GenerationParams.attachments = sendable.length > 0 ? sendable : undefined

        const pending = await props.plugin.call('remixAI', 'isChatRequestPending')
        const response = pending
          ? await props.plugin.call('remixAI', 'ProcessChatRequestBuffer', GenerationParams)
          : await props.plugin.call('remixAI', 'answer', trimmed, GenerationParams)

        remixAILogger.log('Received response from plugin:', response)

        if (response === null || response === undefined) {
          setIsStreaming(false)
          streamingAssistantIdRef.current = null
          abortControllerRef.current = null
          const notice = await props.plugin.call('assistantState' as any, 'getChatNotice').catch(() => null)
          setChatNotice(notice ?? {
            title: 'Request not sent',
            body: 'The assistant declined this request. Check your plan, sign-in state or any cooldown shown above.'
          } as any)
          return
        }

        // Handle langchain/deepagent mode: response is plain text
        if (typeof response === 'string') {
          if (streamConsumedThisTurnRef.current) {
            setIsStreaming(false)
            streamingAssistantIdRef.current = null
            return
          }

          const assistantId = crypto.randomUUID()

          // If response is empty, this is a streaming response
          // Set up an empty message that will be filled by stream events
          if (response === '' || response.length === 0) {
            // A tool event of this turn may already have opened the bubble
            if (streamingAssistantIdRef.current) return
            streamingAssistantIdRef.current = assistantId
            setMessages(prev => [
              ...prev,
              { id: assistantId, role: 'assistant', content: '', timestamp: Date.now(), sentiment: 'none' }
            ])
            // Don't setIsStreaming(false) here - let the stream complete
            // The streaming will continue via the onStreamResult event listener
            return
          }

          // If response has content, it's the final non-streamed response
          setMessages(prev => [
            ...prev,
            { id: assistantId, role: 'assistant', content: response, timestamp: Date.now(), sentiment: 'none' }
          ])
          Promise.resolve(ChatHistory.pushHistory(trimmed, response, metadata?.displayText?.trim(), undefined, { attachments: userMsg.attachments })).then(() => props.plugin.loadConversations())
          setIsStreaming(false)
          streamingAssistantIdRef.current = null
          return
        }

        const assistantId = crypto.randomUUID()
        setMessages(prev => [
          ...prev,
          { id: assistantId, role: 'assistant', content: '', timestamp: Date.now(), sentiment: 'none' }
        ])

        // Add tool execution callback with minimum display time
        let toolExecutionStartTime: number | null = null

        const uiToolCallback = (isExecuting: boolean, toolName?: string, toolArgs?: Record<string, any>) => {
          const MIN_DISPLAY_TIME = 30000 // 30 seconds

          // Clear any pending timeout
          if (clearToolTimeoutRef.current) {
            clearTimeout(clearToolTimeoutRef.current)
            clearToolTimeoutRef.current = null
          }

          if (isExecuting) {
            if (!toolExecutionStartTime) {
              toolExecutionStartTime = Date.now()
            }

            setMessages(prev =>
              prev.map(m => (m.id === assistantId ? {
                ...m,
                // Only show tool execution indicator if no content has arrived yet
                isExecutingTools: m.content.length === 0 ? isExecuting : m.isExecutingTools,
                executingToolName: m.content.length === 0 ? toolName : m.executingToolName,
                executingToolArgs: m.content.length === 0 ? toolArgs : m.executingToolArgs
              } : m))
            )
          } else {
            // Tool execution ending - check minimum display time
            if (toolExecutionStartTime) {
              const elapsedTime = Date.now() - toolExecutionStartTime
              const remainingTime = MIN_DISPLAY_TIME - elapsedTime

              if (remainingTime > 0) {
                // Not enough time has passed - delay the clearing
                clearToolTimeoutRef.current = setTimeout(() => {
                  setMessages(prev =>
                    prev.map(m => (m.id === assistantId ? {
                      ...m,
                      isExecutingTools: false,
                      executingToolName: undefined,
                      executingToolArgs: undefined,
                      executingToolUIString: undefined
                    } : m))
                  )
                  toolExecutionStartTime = null
                }, remainingTime)
              } else {
                // Enough time has passed - clear immediately
                setMessages(prev =>
                  prev.map(m => (m.id === assistantId ? {
                    ...m,
                    isExecutingTools: false,
                    executingToolName: undefined,
                    executingToolArgs: undefined,
                    executingToolUIString: undefined
                  } : m))
                )
                toolExecutionStartTime = null
              }
            } else {
              // No start time recorded - clear immediately
              setMessages(prev =>
                prev.map(m => (m.id === assistantId ? {
                  ...m,
                  isExecutingTools: false,
                  executingToolName: undefined,
                  executingToolArgs: undefined,
                  executingToolUIString: undefined
                } : m))
              )
            }
          }
        }
        uiToolCallbackRef.current = uiToolCallback

        // Attach the callback and abort signal to the response if it's an object
        if (response && typeof response === 'object') {
          response.uiToolCallback = uiToolCallback
          response.abortSignal = abortControllerRef.current?.signal
          response.modelId = selectedModel?.id
        }

        // Only the `remote` and `mcp` routes reach here: they bypass
        // LangChain entirely, fetching the solcoder endpoint directly and
        // handing back a raw Response whose SSE we parse ourselves. The
        // DeepAgent route returns a plain string and already returned above,
        // its streaming handled by LangChain + StreamEventHandler.
        //
        // The transport decides which parser: Ollama has its own SSE shape,
        // everything else on solcoder is OpenAI-compatible.
        const currentProvider = (selectedModel ? modelTransportProvider(selectedModel) : undefined) || assistantChoice

        switch (currentProvider) {
        case 'openrouter':
        {
          const thinkingCallback = (thinking: boolean) => {
            if (abortControllerRef.current?.signal.aborted) return
            setIsThinking(thinking)
          }

          await HandleOpenAICompatibleResponse(
            response,
            (chunk: string) => {
              if (abortControllerRef.current?.signal.aborted) return
              appendAssistantChunk(assistantId, chunk)
            },
            (finalText: string, threadId) => {
              if (abortControllerRef.current?.signal.aborted) return
              setIsThinking(false)
              Promise.resolve(ChatHistory.pushHistory(trimmed, finalText, metadata?.displayText?.trim(), undefined, { attachments: userMsg.attachments })).then(() => props.plugin.loadConversations())
              setIsStreaming(false)
              props.plugin.call('remixAI', 'setAssistantThrId', threadId)
            },
            thinkingCallback
          )
          break;
        }
        case 'ollama':
        {
          const thinkingCallback = (thinking: boolean) => {
            if (abortControllerRef.current?.signal.aborted) return
            setIsThinking(thinking)
          }

          await HandleOllamaResponse(
            response,
            (chunk: string) => {
              if (abortControllerRef.current?.signal.aborted) return
              appendAssistantChunk(assistantId, chunk)
            },
            (finalText: string) => {
              if (abortControllerRef.current?.signal.aborted) return
              setIsThinking(false)
              Promise.resolve(ChatHistory.pushHistory(trimmed, finalText, metadata?.displayText?.trim(), undefined, { attachments: userMsg.attachments })).then(() => props.plugin.loadConversations())
              setIsStreaming(false)
            },
            undefined,
            thinkingCallback
          )
          break;
        }
        default:
          await HandleStreamResponse(
            response,
            (chunk: string) => {
              if (abortControllerRef.current?.signal.aborted) return
              appendAssistantChunk(assistantId, chunk)
            },
            (finalText: string) => {
              if (abortControllerRef.current?.signal.aborted) return
              Promise.resolve(ChatHistory.pushHistory(trimmed, finalText, metadata?.displayText?.trim(), undefined, { attachments: userMsg.attachments })).then(() => props.plugin.loadConversations())
              setIsStreaming(false)
            }
          )
        }
        // Note: setIsStreaming(false) is called in each handler's completion callback
        // DO NOT call it here as it would stop the spinner before the response completes
      }
      catch (error: any) {
        remixAILogger.error('Error sending prompt:', error)
        setIsStreaming(false)
        abortControllerRef.current = null

        if (clearToolTimeoutRef.current) {
          clearTimeout(clearToolTimeoutRef.current)
          clearToolTimeoutRef.current = null
        }
        uiToolCallbackRef.current = null

        // Don't show error message if request was aborted by user
        if (error.name === 'AbortError') {
          return
        }

        // The turn failed. The error is surfaced by the chat-notice strip
        // above the prompt (routed via assistantState.reportError upstream),
        // so we do NOT write the error text into a chat bubble. Clean up the
        // in-flight assistant bubble: keep any partial streamed content, but
        // drop the bubble entirely if it never produced output.
        const streamingId = streamingAssistantIdRef.current
        if (streamingId) {
          setMessages(prev => prev
            .map(m =>
              m.id === streamingId
                ? { ...m, isExecutingTools: false, executingToolName: undefined, executingToolArgs: undefined, executingToolUIString: undefined }
                : m
            )
            .filter(m => !(m.id === streamingId && (!m.content || m.content.trim().length === 0)))
          )
          streamingAssistantIdRef.current = null
        }
      }
      finally {
        // Refine the sidebar title now that the turn is over. This used to run
        // *before* the request as a fire-and-forget model call, racing the
        // user's own prompt for the same model and quota. It only relabels a
        // row that already shows the prompt's first 50 characters, so it has
        // no business on the critical path.
        try {
          await props.plugin.call('remixaiassistant' as any, 'refineQueuedConversationTitle')
        } catch { /* cosmetic — never let a title failure surface to the user */ }
      }
    },
    [isStreaming, props.plugin, selectedModel, assistantChoice, dismissChatNotice, props.showHistorySidebar, props.isMaximized, props.onToggleHistorySidebar, closeChangesPanel]
  )

  const handleSend = useCallback(async () => {
    // We do NOT hard-gate on cooldownDisplay — the banner is informational
    // only. If the user wants to retry while rate-limited, that's their
    // call; the backend will reject it and we surface the error normally.
    const trimmed = input.trim()
    const staged = attachmentState.attachments
    if ((!trimmed && staged.length === 0) || isStreaming) return

    // Pre-flight the assistant gate so we only clear the textarea when
    // the prompt will actually be processed. If the user is anonymous,
    // has no verified email, lacks the feature or is out of quota,
    // requireReady opens planManager and returns false — we preserve the
    // typed prompt (which can be long) so it isn't silently wiped.
    try {
      const ready = claudeBridgeActiveRef.current || await props.plugin.call('assistantState' as any, 'requireReady')
      if (!ready) return
    } catch { /* assistantState not active — fall through, sendPrompt will retry the check */ }

    setInput('')
    attachmentState.clear()
    await sendPrompt(trimmed, false, { source: 'user' }, staged)
  }, [input, isStreaming, props.plugin, sendPrompt, attachmentState])

  /** Rasterizes the IDE and stages it as an attachment. */
  const handleCaptureScreenshot = useCallback(async () => {
    try {
      const dataUrl = await captureIdeScreenshot()
      await attachmentState.addDataUrl(dataUrl, 'remix-ide-screenshot.png', 'screenshot')
    } catch (e: any) {
      remixAILogger.error('[RemixAI] screenshot capture failed', e)
      setChatNotice({
        severity: 'warning',
        code: 'SCREENSHOT_FAILED',
        title: 'Could not capture the IDE',
        message: `Rendering the interface to an image failed: ${describeCaptureError(e)}. Try attaching a screenshot taken with your OS instead.`,
        actionable: false
      })
    }
  }, [attachmentState])

  /*
  useEffect(() => {
    const handleMCPToggle = async () => {
      // Only toggle MCP if it's enabled via query parameter
      if (!mcpEnabled) {
        // Ensure MCP is disabled if query param is not set
        try {
          await props.plugin.call('remixAI', 'disableMCPEnhancement')
        } catch (error) {
          remixAILogger.warn('Failed to disable MCP enhancement:', error)
        }
        return
      }

      try {
        if (mcpEnhanced) {
          await props.plugin.call('remixAI', 'enableMCPEnhancement')
        } else {
          await props.plugin.call('remixAI', 'disableMCPEnhancement')
        }
      } catch (error) {
        remixAILogger.warn('Failed to toggle MCP enhancement:', error)
      }
    }
    if (mcpEnhanced !== null) { // Only call when state is initialized
      handleMCPToggle()
    }
  }, [mcpEnhanced, mcpEnabled])
  */

  // Clear Ollama state when switching away from Ollama provider
  // The backend handles model discovery via handleOllamaProvider and emits
  // 'ollamaModelDiscovered' which is handled in the useEffect above
  useEffect(() => {
    if (selectedModel?.provider !== 'ollama') {
      setOllamaModels([])
      setSelectedOllamaModel(null)
    }
  }, [selectedModel?.provider])

  const handleSetModel = useCallback(() => {
    dispatchActivity('button', 'setModel')
    setShowModelSelector(prev => !prev)
  }, [])

  const handleModelSelection = useCallback(async (selectionKey: string, options?: { keepMenuOpen?: boolean }) => {
    setChatNotice(null)
    const { id: modelId, provider: selectedProvider } = parseModelKey(selectionKey)
    const model = findModel(availableModels, modelId, selectedProvider)
    if (!model) return

    if (model.requireAPIKey) {
      // Keyed on the transport, not the brand: an OpenRouter-routed Claude needs
      // the OpenRouter key.
      const settingKey = BYOK_API_KEY_SETTINGS[modelTransportProvider(model)]
      let hasKey = true
      if (settingKey) {
        try {
          const value = await props.plugin.call('settings' as any, 'get', `settings/${settingKey}`)
          hasKey = !!(value && String(value).trim())
        } catch {
          hasKey = false
        }
      }
      if (!hasKey) {
        setChatNotice({
          severity: 'warning',
          code: 'API_KEY_REQUIRED',
          title: `${model.displayName} needs an API key`,
          message: 'Add the required API key under Settings → RemixAI Assistant -> Bring Your Own API Keys, then select this model again.',
          actionable: false
        })
        setShowModelSelector(false)
        return
      }
    }

    // Check access — backend's `available` flag is the source of truth. Checked
    // after the key test above so a row invalidated by a deleted key explains
    // itself instead of opening the plan-manager paywall.
    if (!model.available) {
      handleLockedModelClick(model.id, model.displayName)
      return
    }

    setSelectedModelId(modelId)
    setSelectedModel(model)

    // Always update assistantChoice to match the selected model's provider
    setAssistantChoice(model.provider)
    remixAILogger.log('Setting assistant choice to:', model.provider)

    if (model.provider === 'ollama') {
      try {
        await props.plugin.call('remixAI', 'setModel', model.id, model.provider)
        trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'model_selected', value: modelKey(model), isClick: true })
        const models: { name: string; supported: boolean }[] = await props.plugin.call('remixAI', 'getOllamaModels')
        setOllamaModels(models || [])
        if (!models || models.length === 0) {
          pushSystemNotice('No Ollama models are installed. Pull one (e.g. `ollama pull qwen2.5-coder`) and reselect Ollama.')
        } else if (!models.some(m => m.supported)) {
          pushSystemNotice('None of your installed Ollama models support tool calling, which the agent requires. Install a tool-capable model (e.g. `ollama pull qwen2.5-coder`).')
        }
      } catch (err: any) {
        remixAILogger.error('Ollama not available:', err)
        setOllamaModels([])
        pushSystemNotice(OLLAMA_NOT_AVAILABLE_MESSAGE)
        try {
          const def: AIModel | null = await props.plugin.call('assistantState' as any, 'getDefaultModel')
          const fallbackModel = def || availableModels.find(m => m.available && m.provider !== 'ollama')
          if (fallbackModel) {
            await props.plugin.call('remixAI', 'setModel', fallbackModel.id, fallbackModel.provider)
            setSelectedModelId(fallbackModel.id)
            setSelectedModel(fallbackModel)
            setAssistantChoice(fallbackModel.provider)
          }
        } catch (e) {
          remixAILogger.warn('[remix-ai-assistant] failed to switch back to default model after Ollama unavailable', e)
        }
      }
    } else {
      try {
        await props.plugin.call('remixAI', 'setModel', model.id, model.provider)
        trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'model_selected', value: modelKey(model), isClick: true })
      } catch (error) {
        remixAILogger.warn('Failed to set model:', error)
      }
    }

    // The low-cost switch picks a model too, but lives in the menu: keep it open.
    if (!options?.keepMenuOpen) setShowModelSelector(false)
  }, [props.plugin, modelAccess, pushSystemNotice])

  const hasCheapModels = useMemo(
    () => availableModels.some(m => isCheapModel(m)),
    [availableModels]
  )

  // Never leave the menu stuck on a filter that can't match anything.
  useEffect(() => {
    if (!hasCheapModels && cheapModelsOnly) setCheapModelsOnly(false)
  }, [hasCheapModels, cheapModelsOnly])

  const handleToggleCheapModels = useCallback(() => {
    const next = !cheapModelsOnly
    setCheapModelsOnly(next)
    dispatchActivity('button', 'cheapModelsOnly')
    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: next ? 'cheap_models_on' : 'cheap_models_off', value: 'manual', isClick: true })

    if (next) {
      // Switch to the first available cheap model
      const target = availableModels
        .filter(m => m.available && m.provider !== 'ollama' && isCheapModel(m))
        .sort((a, b) => a.sortOrder - b.sortOrder)[0]
      if (target) void handleModelSelection(modelKey(target), { keepMenuOpen: true })
    } else {
      // Switch back to the auto model, or fall back to the backend default
      const autoModel = availableModels.find(m => isAutoModelId(m.id) && m.available !== false)
      if (autoModel) {
        void handleModelSelection(modelKey(autoModel), { keepMenuOpen: true })
      } else {
        void (async () => {
          try {
            const def: AIModel | null = await props.plugin.call('assistantState' as any, 'getDefaultModel')
            if (def && def.available !== false) void handleModelSelection(modelKey(def), { keepMenuOpen: true })
          } catch { /* ignore */ }
        })()
      }
    }
  }, [cheapModelsOnly, availableModels, handleModelSelection, props.plugin])

  // A confirmed starter credit pack arms the switch to the low-cost tier.
  useEffect(() => {
    const onPurchaseConfirmed = (payload: any) => {
      const items = Array.isArray(payload?.items) ? payload.items : []
      if (!items.some(isStarterCreditPack)) return
      cheapUnavailableTrackedRef.current = false
      setPendingCheapSwitch(true)
    }
    props.plugin.on('planManager' as any, 'purchaseConfirmed', onPurchaseConfirmed)
    return () => {
      props.plugin.off('planManager' as any, 'purchaseConfirmed')
    }
  }, [props.plugin])

  /**
   * Drain a queued switch_model request once the turn is over.
   *
   */
  useEffect(() => {
    if (!pendingModelSwitch || isStreaming) return
    const request = pendingModelSwitch
    setPendingModelSwitch(null)

    const model = findModel(availableModels, request.modelId, request.provider)
    if (!model) return

    void handleModelSelection(modelKey(model)).then(() => {
      setChatNotice({
        severity: 'info',
        code: 'MODEL_SWITCHED_BY_AGENT',
        title: `Switched to ${model.displayName}`,
        message: request.reason
          ? `${request.reason} Pick any other model from the selector whenever you want.`
          : `The assistant switched models for the next message. Pick any other model from the selector whenever you want.`,
        actionable: false
      })
    })
  }, [pendingModelSwitch, isStreaming, availableModels, handleModelSelection])

  // Apply the armed switch as soon as the refreshed catalogue actually offers a
  // low-cost model, then tell the user what changed and why.
  useEffect(() => {
    if (!pendingCheapSwitch) return

    const explain = (model: AIModel) =>
      `Your ${STARTER_PACK_CREDITS.toLocaleString()}-credit top-up unlocked the low-cost models, so the assistant switched to ${model.displayName} to make those credits last. Pick any other model from the selector whenever you want.`

    // The modal lives in the plan manager, which fires it at the end of
    // checkout so it lands whether or not this panel is open. Here we narrow
    // the picker to the tier we just switched to and leave the record in the
    // strip. Turning the filter on is part of announcing the switch, so it runs
    // on both paths — including when the user already sat on a cheap model.
    const announce = (model: AIModel) => {
      setCheapModelsOnly(true)
      setChatNotice({
        severity: 'info',
        code: 'CHEAP_MODELS_ENABLED',
        title: `Switched to ${model.displayName}`,
        message: explain(model),
        actionable: false
      })
    }

    if (selectedModel && isCheapModel(selectedModel) && selectedModel.available) {
      setPendingCheapSwitch(false)
      trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'cheap_models_auto_kept', value: modelKey(selectedModel), isClick: false })
      announce(selectedModel)
      return
    }

    const target = availableModels
      .filter(m => m.available && m.provider !== 'ollama' && isCheapModel(m))
      .sort((a, b) => a.sortOrder - b.sortOrder)[0]
    if (!target) {
      // Stay armed — the catalogue may still be refreshing after the purchase.
      if (!cheapUnavailableTrackedRef.current) {
        cheapUnavailableTrackedRef.current = true
        trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'cheap_models_unavailable', value: 'no_model', isClick: false })
      }
      return
    }

    let cancelled = false
    void (async () => {
      await handleModelSelection(modelKey(target))
      if (cancelled) return
      setPendingCheapSwitch(false)
      trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'cheap_models_auto_switch', value: modelKey(target), isClick: false })
      // handleModelSelection clears the strip on entry, so announce after it.
      announce(target)
    })()
    return () => { cancelled = true }
  }, [pendingCheapSwitch, availableModels, selectedModel, handleModelSelection])

  const handleLockedModelClick = useCallback((selectionKey: string, _modelName: string) => {
    const { id: modelId, provider } = parseModelKey(selectionKey)
    const model = findModel(availableModels, modelId, provider)
    let reason: 'auth-required' | 'email-unverified' | 'feature-required' | 'quota-exhausted' = 'feature-required'
    let requiredFeature: string | null = null
    if (model?.reason === 'auth_required' || modelId === '__signin__') {
      reason = 'auth-required'
    } else if (model?.requiredFeature) {
      reason = 'feature-required'
      requiredFeature = model.requiredFeature
    }
    props.plugin.call('planManager' as any, 'open', { reason, requiredFeature }).catch(() => {
      // planManager not active (e.g. tests) — fall back to legacy beta widget
      props.plugin.call('betaCornerWidget', 'show').catch(() => { /* noop */ })
    })
    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'locked_model_click', value: modelId, isClick: true })
  }, [props.plugin, availableModels])

  // Buy-credits pill route: opens plan-manager with the quota-exhausted
  // intent so it lands on the top-up section directly. `modelName` is
  // currently unused but kept symmetrical with handleLockedModelClick in
  // case we want to surface "which model triggered this" later.
  const handleBuyCreditsClick = useCallback((modelId: string, _modelName: string) => {
    props.plugin.call('planManager' as any, 'open', { reason: 'quota-exhausted' }).catch(() => {
      props.plugin.call('betaCornerWidget', 'show').catch(() => { /* noop */ })
    })
    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'buy_credits_pill_click', value: modelId, isClick: true })
  }, [props.plugin])

  // Opens the plan-manager paywall/sign-in modal with reason=auth-required.
  // This is the same hand-off the locked-model picker uses for the
  // `__signin__` placeholder model — keeping it consistent means the user
  // sees the same sign-in UX from every entry point.
  const handleSignIn = useCallback(() => {
    props.plugin.call('planManager' as any, 'open', { reason: 'auth-required' }).catch(() => {
      // planManager not active (e.g. tests) — fall back to legacy beta widget
      props.plugin.call('betaCornerWidget', 'show').catch(() => { /* noop */ })
    })
    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'composer_sign_in_click', isClick: true })
  }, [props.plugin, trackMatomoEvent])

  // Hand-off when a user picks a slash command they lack the entitlement
  // for. Opens the plan-manager on the feature-required section with the
  // first missing feature so the upsell is contextual. Falls back to the
  // legacy beta widget when planManager isn't active (e.g. tests).
  const handleFeatureUpgradeRequired = useCallback((commandName: string, missingFeature: string) => {
    // When the user isn't signed in yet, the real gate is authentication, not
    // a plan tier — so route to the sign-in flow (same hand-off as the locked
    // model picker / composer CTA) and let the upsell happen post-login.
    const reason = isAuthenticated ? 'feature-required' : 'auth-required'
    const requiredFeature = isAuthenticated ? missingFeature : null
    props.plugin.call('planManager' as any, 'open', { reason, requiredFeature }).catch(() => {
      props.plugin.call('betaCornerWidget', 'show').catch(() => { /* noop */ })
    })
    trackMatomoEvent({ category: 'ai', action: 'remixAI', name: 'command_upgrade_required', value: commandName, isClick: true })
  }, [props.plugin, trackMatomoEvent, isAuthenticated])

  // Resolve the cheapest plan tier that grants a given feature, returning
  // its display name (e.g. "Pro") so the UI can label the upsell badge.
  // Picks the lowest-priority (cheapest) plan whose feature is enabled.
  const getRequiredPlanName = useCallback((feature: string): string | null => {
    if (!publicPlans.length) return null
    const granting = publicPlans
      .filter((plan) => plan.features?.some((f) => f.feature_name === feature && f.is_enabled !== false))
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
    return granting[0]?.display_name ?? null
  }, [publicPlans])

  const modalMessage = () => {
    return (
      <ul className="p-3">
        <div className="mb-2">
          <span>Describe the files you want in the new Workspace, for example:</span>
        </div>
        <li>
          <span className="fst-italic fw-light">Create an ERC-20 token and explain it with comments in the contract</span>
        </li>
        <li>
          <span className="fst-italic fw-light">Create a voting contract and explain the contract with comments</span>
        </li>
        <li>
          <span className="fst-italic fw-light">Create a proxy contract with explanations in comments</span>
        </li>
      </ul>
    )
  }

  const handleLoadSkills = useCallback(() => {
    if (props.onOpenSkillsModal) {
      props.onOpenSkillsModal()
    }
  }, [props.onOpenSkillsModal])

  const handleOpenSettings = useCallback(async (subSectionTitle?: string) => {
    const isActive = await props.plugin.call('manager', 'isActive', 'settings')
    if (!isActive) await props.plugin.call('manager', 'activatePlugin', 'settings')
    await props.plugin.call('tabs', 'focus', 'settings')
    props.plugin.call('settings', 'showSection' as any, 'ai', subSectionTitle)
  }, [props.plugin])

  const handleOpenApiKeySettings = useCallback(
    () => handleOpenSettings('settings.deepAgentApiKeysSection'),
    [handleOpenSettings]
  )

  useEffect(() => {
    props.plugin.on('remixAI', 'claudeBridgeStatusChanged', (status: ClaudeBridgeUiStatus) => setClaudeBridge(status))
    props.plugin.on('remixAI', 'claudeBridgeActivity' as any, (activity: ClaudeActivityUi) => setClaudeActivity(activity))
    props.plugin.on('remixAI', 'claudeBridgeWizardRequested' as any, () => setClaudeWizardOpen(true))
    props.plugin.on('remixAI', 'claudeBridgeActivityRequested' as any, () => watchClaude())
    props.plugin.call('remixAI', 'getClaudeBridgeStatus' as any).then((status: ClaudeBridgeUiStatus) => {
      setClaudeBridge(status)
      // The wizard can be requested (top bar, Home) before this panel has mounted
      if (status?.wizardRequestedAt && Date.now() - status.wizardRequestedAt < 10_000) setClaudeWizardOpen(true)
      if (status?.activityRequestedAt && Date.now() - status.activityRequestedAt < 10_000) watchClaude()
    }).catch(() => {})
    props.plugin.call('remixAI', 'getClaudeBridgeActivity' as any).then(setClaudeActivity).catch(() => {})
    return () => {
      props.plugin.off('remixAI', 'claudeBridgeStatusChanged')
      props.plugin.off('remixAI', 'claudeBridgeActivity' as any)
      props.plugin.off('remixAI', 'claudeBridgeWizardRequested' as any)
      props.plugin.off('remixAI', 'claudeBridgeActivityRequested' as any)
    }
  }, [props.plugin])

  const disableClaudeBridge = useCallback(() => {
    props.plugin.call('remixAI', 'disableClaudeBridge' as any).then(setClaudeBridge).catch(() => {})
  }, [props.plugin])
  const enableClaudeBridge = useCallback(() => {
    props.plugin.call('remixAI', 'enableClaudeBridge' as any).then(setClaudeBridge).catch(() => {})
  }, [props.plugin])
  const setClaudeApprovals = useCallback((mode: 'auto' | 'always') => {
    props.plugin.call('remixAI', 'setClaudeBridgeApprovals' as any, mode).then(setClaudeBridge).catch(() => {})
  }, [props.plugin])
  const openClaudePlans = useCallback(() => {
    setShowModelSelector(false)
    props.plugin.call('planManager' as any, 'open', { reason: 'feature-required', requiredFeature: 'ai:claude-bridge' }).catch(() => {})
  }, [props.plugin])
  const openClaudeWizard = useCallback(() => {
    setShowModelSelector(false)
    setClaudeWizardOpen(true)
  }, [])
  const dismissClaudePromo = useCallback(() => {
    setClaudePromoDismissed(true)
    try { window.localStorage.setItem('remix.claudePromo.dismissed', '1') } catch { /* private mode */ }
  }, [])

  const claudeBridgeCard = (
    <ClaudeBridgeCard
      status={claudeBridge}
      onEnable={enableClaudeBridge}
      onDisable={disableClaudeBridge}
      onRouteChat={(on) => { props.plugin.call('remixAI', 'setClaudeBridgeRouteChat' as any, on).then(setClaudeBridge).catch(() => {}) }}
      onApprovals={setClaudeApprovals}
      onRotateToken={() => { props.plugin.call('remixAI', 'rotateClaudeBridgeToken' as any).catch(() => {}) }}
      onRevokeGrant={(id) => { props.plugin.call('remixAI', 'revokeClaudeBridgeGrant' as any, id).catch(() => {}) }}
      onUpgrade={openClaudePlans}
      onOpenWizard={openClaudeWizard}
    />
  )

  // `/audit` and `/load-audit-checklist` open the same modal; the mode is what
  // tells it whether to finish by running the audit or just saving checklists.
  const handleLoadAuditChecklist = useCallback((mode: 'audit' | 'checklist' = 'checklist') => {
    if (props.onOpenChecklistModal) props.onOpenChecklistModal(mode)
  }, [props.onOpenChecklistModal])

  const handleGasOptimisationAudit = useCallback(async () => {
    await props.plugin.newConversation()
    try {
      await props.plugin.call('skillsexplorermodal', 'loadSkill', 'coding-solidity-gas-optimization')
    } catch {
      // skill endpoint unavailable — proceed without it
    }
    props.plugin.chatPipe('Start gas optimization checks. Use the skill solidity-gas-optimization for reference and propose me to go over some specific focussed areas instead of general checks. Ask me which contract file to optimize.', true, { source: 'ai-assistant', presetId: 'gas-optimization-audit' })
  }, [props.plugin])

  const handleGenerateWorkspace = useCallback(async () => {
    dispatchActivity('button', 'generateWorkspace')
    try {
      const description: string = await new Promise((resolve, reject) => {
        const modalContent = {
          id: 'generate-workspace',
          title: 'Generate Workspace',
          message: modalMessage(),
          placeholderText: 'Create a Voting contract and explain the contract',
          modalType: ModalTypes.textarea,
          okLabel: 'Generate',
          cancelLabel: 'Cancel',
          okFn: (value: string) => setTimeout(() => resolve(value), 0),
          cancelFn: () => setTimeout(() => reject(new Error('Canceled')), 0),
          hideFn: () => setTimeout(() => reject(new Error('Hide')), 0)
        }
        // @ts-ignore – the notification plugin's modal signature
        props.plugin.call('notification', 'modal', modalContent)
      })

      if (description && description.trim()) {
        sendPrompt(`/generate ${description.trim()}`, false, { source: 'ai-assistant', presetId: 'generate-workspace-modal' })
        trackMatomoEvent<AIEvent>({ category: 'ai', action: 'GenerateNewAIWorkspaceFromModal', name: description, isClick: true })
      }
    } catch {
      /* user cancelled */
    }
  }, [props.plugin, sendPrompt])

  useImperativeHandle(
    ref,
    () => ({
      sendChat: async (prompt: string, isEditorCodeAnalysis?: boolean, metadata?: ChatPromptMetadata) => {
        await sendPrompt(prompt, isEditorCodeAnalysis, metadata)
      },
      submitCurrentInput: async () => {
        await handleSend()
      },
      focusInput: (options?: { highlight?: boolean }) => {
        textareaRef.current?.focus()
        if (!options?.highlight) return
        // One-shot "spotlight" (light circling the border, then a fading glow)
        // so the user sees where the focus went. Restarted on every call.
        const box = aiChatRef.current?.querySelector('[data-id="remix-ai-prompt-area"]') as HTMLElement | null
        if (!box) return
        box.classList.remove('ai-input-spotlight')
        void box.offsetWidth // reflow, so re-adding the class restarts the animation
        box.classList.add('ai-input-spotlight')
        const done = (e: AnimationEvent) => {
          if (e.target !== box || e.animationName !== 'ai-spot-glow') return
          box.classList.remove('ai-input-spotlight')
          box.removeEventListener('animationend', done)
        }
        box.addEventListener('animationend', done)
      },
      addAssistantMessage: (text: string) => {
        if (!text) return
        setMessages(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', content: text, timestamp: Date.now(), sentiment: 'none' }])
      },
      clearChat: () => {
        setMessages([])
        setRunModel(null)
      },
      getHistory: () => messages
    }),
    [sendPrompt, handleSend, messages]
  )
  const chatHistoryRef = useRef<HTMLElement | null>(null)

  // Detect manual user scrolling. The history list is re-mounted when AI mode,
  useEffect(() => {
    let lastScrollTop = 0
    const handleScroll = (event: Event) => {
      const node = historyRef.current
      if (!node || event.target !== node) return
      const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight
      // Any upward move stops following the stream; reaching the bottom resumes it
      if (node.scrollTop < lastScrollTop - 2 && distanceFromBottom > 8) {
        userHasScrolledRef.current = true
      } else if (distanceFromBottom < 30) {
        userHasScrolledRef.current = false
      }
      setShowJumpToLatest(distanceFromBottom > 30)
      lastScrollTop = node.scrollTop
    }

    document.addEventListener('scroll', handleScroll, true)
    return () => document.removeEventListener('scroll', handleScroll, true)
  }, [])

  const jumpToLatest = useCallback(() => {
    const node = historyRef.current
    if (!node) return
    userHasScrolledRef.current = false
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
  }, [])

  const maximizePanel = async () => {
    await props.plugin.call('layout', 'maximiseRightSidePanel')
  }

  const recalcModelOpt = useCallback(() => {
    const modelBtn: any = modelBtnRef.current
    const menu = menuRef.current
    const container = aiChatRef.current
    if (!modelBtn || !menu || !container) return

    // Opens above or below the whole input box, not just the button inside it.
    const box = modelBtn.closest('[data-id="remix-ai-prompt-area"]') || modelBtn
    const boxRect = box.getBoundingClientRect()
    const btnRect = { top: boxRect.top, bottom: boxRect.bottom }
    const containerRect = container.getBoundingClientRect()
    const GAP = 8

    // Room available on each side of the button, bounded by the chat container.
    const spaceAbove = btnRect.top - containerRect.top - GAP
    const spaceBelow = containerRect.bottom - btnRect.bottom - GAP

    // The button sits at the bottom of the panel, so prefer opening above it;
    const openAbove = spaceAbove >= spaceBelow
    const maxHeight = Math.max(160, openAbove ? spaceAbove : spaceBelow)

    // A fixed width anchored to the input box's right edge (not the panel's:
    // in AI mode the panel is full-width while the box is centred), so a
    // provider with longer descriptions wraps instead of widening the menu.
    const right = window.innerWidth - boxRect.right
    const width = Math.min(320, boxRect.width)

    // Anchor by the edge nearest the button, NOT by measured menu height. When
    if (openAbove) {
      setModelOpt({ bottom: window.innerHeight - (btnRect.top - GAP), right, width, maxHeight })
    } else {
      setModelOpt({ top: btnRect.bottom + GAP, right, width, maxHeight })
    }
  }, [])
  useEffect(() => {
    if (showModelSelector) {
      requestAnimationFrame(recalcModelOpt)
    }
  }, [showModelSelector, recalcModelOpt])

  useEffect(() => {
    if (!showModelSelector) return

    let frame: number | null = null
    const onResize = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(recalcModelOpt)
    }

    window.addEventListener('resize', onResize)
    // Also catches side-panel splitter drags (window resize won't fire then)
    const ro = new ResizeObserver(onResize)
    if (aiChatRef.current) ro.observe(aiChatRef.current)

    return () => {
      window.removeEventListener('resize', onResize)
      ro.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [showModelSelector, recalcModelOpt])

  // Minimum dwell for the thinking indicator. Each raise pushes the deadline
  // out, so rapid true/false bursts between tool calls read as one indicator
  // instead of a strobe; it clears only once the model has stopped AND the
  // dwell has elapsed.
  useEffect(() => {
    if (isThinking) {
      thinkingHoldUntilRef.current = Date.now() + THINKING_MIN_VISIBLE_MS
      setThinkingVisible(true)
      return
    }
    if (!thinkingVisible) return
    const remaining = Math.max(0, thinkingHoldUntilRef.current - Date.now())
    const timer = setTimeout(() => setThinkingVisible(false), remaining)
    return () => clearTimeout(timer)
  }, [isThinking, thinkingVisible])

  const autoAcceptBannerEl = hitlAutoAccept && pendingApprovals.length === 0 && (
    <div
      className="hitl-auto-accept-banner"
      data-id="hitl-auto-accept-banner"
    >
      <span className="hitl-auto-accept-banner__text">
        <i className="fas fa-bolt"></i>Auto-accept on
      </span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        onClick={toggleHitlAutoAccept}
        className="hitl-auto-accept-banner__btn"
        data-id="hitl-auto-accept-disable"
      >
        Turn off
      </button>
    </div>
  )

  // Pending approvals: one card docked between the chat and the input, never
  // inside the scroll area. Several pending: "1 of 3" and the bulk actions.
  const renderApprovalDock = (onReview: (approval: ToolApprovalRequest) => void) => {
    if (pendingApprovals.length === 0) return null
    const count = pendingApprovals.length
    const index = Math.min(approvalIndex, count - 1)
    const approval = pendingApprovals[index]
    const nav = count > 1 && (
      <div className="ai-approval-nav">
        <button type="button" className="ai-approval-icon-btn" aria-label="Previous change" onClick={() => setApprovalIndex((index + count - 1) % count)}>
          <i className="fas fa-chevron-left"></i>
        </button>
        <span>{index + 1} of {count}</span>
        <button type="button" className="ai-approval-icon-btn" aria-label="Next change" onClick={() => setApprovalIndex((index + 1) % count)}>
          <i className="fas fa-chevron-right"></i>
        </button>
        <span className="flex-grow-1"></span>
        <button type="button" className="ai-approval-link" onClick={handleRejectAll} data-id="reject-all-changes">Reject all</button>
        <button type="button" className="ai-approval-link ai-approval-link-ai" onClick={handleApproveAll} data-id="approve-all-changes">Accept all</button>
      </div>
    )
    return (
      <div className="ai-approval-dock" data-id="ai-approval-dock">
        {approval.category === 'screen_capture' ? (
          <>
            {nav}
            <ScreenCaptureConsentCard
              key={approval.requestId}
              request={approval}
              modelName={selectedModel?.displayName}
              onDecide={(scope) => handleScreenCaptureDecision(approval, scope)}
            />
          </>
        ) : (
          <ToolApprovalModal
            key={approval.requestId}
            request={approval}
            nav={nav}
            onApprove={(options) => handleApproveToolAction(approval, options)}
            onReject={() => handleRejectToolAction(approval)}
            onReviewChanges={() => onReview(approval)}
            isReviewing={reviewingApprovals.has(approval.requestId)}
          />
        )}
      </div>
    )
  }

  const jumpToLatestEl = showJumpToLatest && messages.length > 0 && (
    <button type="button" className="ai-jump-latest" onClick={jumpToLatest} title="Jump to the latest message" data-id="ai-jump-to-latest">
      <i className="fas fa-arrow-down"></i>
      <span>Latest</span>
      {isStreaming && <span className="ai-jump-latest-dot"></span>}
    </button>
  )

  const currentConversationTitle = props.conversations?.find(c => c.id === props.currentConversationId)?.title
  const headerChatTitle = (currentConversationTitle && currentConversationTitle !== 'New Conversation')
    ? currentConversationTitle
    : messages.find(m => m.role === 'user')?.content

  // When maximized, the chat body below is portaled into the placeholder host
  // that RemixAIAssistant registers in the center/main panel (see
  // apps/remix-ide/src/app/plugins/remix-ai-assistant.tsx) — same component
  // instance, same hooks/state/refs, just physically relocated in the DOM.
  const [maximizedHost, setMaximizedHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (props.isMaximized) {
      setMaximizedHost(document.getElementById('ai-chat-maximized-host'))
    }
  }, [props.isMaximized])

  return (
    props.isInitializing ? (
      <div
        className="d-flex flex-column w-100 h-100 ai-assistant-startup"
        ref={aiChatRef}
        data-theme={themeTracker && themeTracker?.name.toLowerCase()}
      >
        <div className="ai-assistant-startup__body">
          <div className="ai-assistant-startup__logo">
            <i className="fa fa-spinner fa-spin fa-2x" aria-hidden="true"></i>
          </div>
          <div className="ai-assistant-startup__title">Starting Remix AI Assistant</div>
          <div className="ai-assistant-startup__subtitle">Loading chat history...</div>
          <div data-id="remix-ai-assistant-loading"></div>
        </div>
      </div>
    ) : (() => {
      // Strips (cooldown / notice / auto-selected model) and the prompt sit under
      // the messages: inside the chat column in AI mode (so one background spans
      // header to prompt, and the history sidebar gets the full height), below the
      // whole panel when docked.
      const stripsEl = (
        <>
          {claudeBridge && !claudeBridge.enabled && !claudePromoDismissed && (
            <div className="rai-panel-strip">
              <div className="rai-claude-promo" data-id="claude-promo">
                <i className="fas fa-plug rai-claude-promo__icon"></i>
                <span className="rai-claude-promo__text"><b>Have a Claude plan?</b> Let Claude build in Remix.</span>
                <button type="button" className="btn btn-sm rai-claude-promo__btn" data-id="claude-promo-open" onClick={openClaudeWizard}>Set up</button>
                <button type="button" className="rai-claude-promo__close" aria-label="Dismiss" data-id="claude-promo-dismiss" onClick={dismissClaudePromo}><i className="fas fa-xmark"></i></button>
              </div>
            </div>
          )}
          {cooldownDisplay && (
            <CooldownBanner
              display={cooldownDisplay}
              onDismiss={() => {
                dismissedCooldownKeyRef.current = `${cooldownDisplay.code}:${cooldownDisplay.expiresAt ?? ''}`
                setCooldownDisplay(null)
              }}
            />
          )}
          {chatNotice && (
            <div className="rai-panel-strip">
              <ChatNoticeStrip
                notice={chatNotice}
                onAction={(action) => { void handleChatNoticeAction(action) }}
                onDismiss={dismissChatNotice}
              />
            </div>
          )}
          {runModel && (
            <div className="rai-panel-strip">
              <div
                className="rai-run-model"
                data-id="remix-ai-run-model"
                title={isAutoModelId(selectedModel?.id) ? `Auto selected ${runModel} for this answer` : `${selectedModel?.displayName} was unavailable — ${runModel} answered instead`}
              >
                <img
                  src={themeTracker?.name.toLowerCase() === 'dark' ? assistantAvatar : assitantAvatarLight}
                  alt=""
                  className="rai-run-model__icon"
                />
                <span className="rai-run-model__text">Using <span className="rai-run-model__name">{runModelLabel}</span></span>
              </div>
            </div>
          )}
        </>
      )
      const promptEl = (
        <AiChatPromptArea
          themeTracker={themeTracker}
          showHistorySidebar={props.showHistorySidebar || false}
          isMaximized={props.isMaximized}
          modelOpt={modelOpt}
          menuRef={menuRef}
          assistantChoice={assistantChoice}
          setAssistantChoice={setAssistantChoice}
          mcpEnabled={mcpEnabled}
          mcpEnhanced={mcpEnhanced}
          setMcpEnhanced={setMcpEnhanced}
          availableModels={availableModels}
          selectedModel={selectedModel}
          handleModelSelection={handleModelSelection}
          onLockedModelClick={handleLockedModelClick}
          upgradePillState={pillStates.upgrade}
          buyCreditsPillState={pillStates.buyCredits}
          onBuyCreditsClick={handleBuyCreditsClick}
          input={input}
          setInput={setInput}
          isStreaming={isStreaming}
          handleSend={handleSend}
          stopRequest={stopRequest}
          handleSetModel={handleSetModel}
          handleGenerateWorkspace={handleGenerateWorkspace}
          dispatchActivity={dispatchActivity as any}
          modelBtnRef={modelBtnRef}
          textareaRef={textareaRef}
          maximizePanel={maximizePanel}
          showModelSelector={showModelSelector}
          setShowModelSelector={setShowModelSelector}
          selectedModelId={selectedModelId}
          handleOllamaModelSelection={handleOllamaModelSelection}
          selectedOllamaModel={selectedOllamaModel}
          ollamaModels={ollamaModels}
          messages={messages}
          handleLoadSkills={handleLoadSkills}
          handleOpenSettings={handleOpenSettings}
          handleLoadAuditChecklist={handleLoadAuditChecklist}
          handleGasOptimisationAudit={handleGasOptimisationAudit}
          usingOwnApiKey={usingOwnApiKey}
          byokKeyPresence={byokKeyPresence}
          onAddApiKeyClick={handleOpenApiKeySettings}
          aiRoute={aiRouteStatus.route}
          aiRouteReady={aiRouteStatus.ready || !!claudeBridge?.chatActive}
          claudeBridgeCard={claudeBridgeCard}
          hideModelList={!!claudeBridge?.enabled}
          overrideModelName={claudeBridge?.chatActive ? 'Claude Code' : undefined}
          modelDegradedDetail={selectedModelDegradedDetail}
          isAuthenticated={isAuthenticated}
          onSignIn={handleSignIn}
          hasAuditorPermission={hasAuditorPermission}
          hasSkillsPermission={hasSkillsPermission}
          onUpgradeRequired={handleFeatureUpgradeRequired}
          getRequiredPlanName={getRequiredPlanName}
          cheapModelsOnly={cheapModelsOnly}
          hasCheapModels={hasCheapModels}
          onToggleCheapModels={handleToggleCheapModels}
          attachments={attachmentState.attachments}
          attachmentErrors={attachmentState.errors}
          onAddFiles={attachmentState.addFiles}
          onRemoveAttachment={attachmentState.remove}
          onDismissAttachmentErrors={attachmentState.dismissErrors}
          onCaptureScreenshot={handleCaptureScreenshot}
          supportsVision={modelSupportsVision(selectedModel || undefined)}
          usedCommands={usedCommands}
          onCommandUsed={handleCommandUsed}
          tipDismissed={tipDismissedFor === (props.currentConversationId ?? null)}
          onDismissTip={() => setTipDismissedFor(props.currentConversationId ?? null)}
        />
      )
      // Rendered into <body>: it's a modal, and stays mounted across the chat/console switch and AI mode
      const claudeWizardEl = (
        <ClaudeConnectWizard
          open={claudeWizardOpen}
          status={claudeBridge}
          activity={claudeActivity}
          onClose={() => setClaudeWizardOpen(false)}
          onWatch={watchClaude}
          onEnable={enableClaudeBridge}
          onApprovals={setClaudeApprovals}
          onSignIn={handleSignIn}
          onUpgrade={openClaudePlans}
        />
      )
      // Claude mode: the whole panel is the console of the user's Claude; the Remix AI chat is off
      const claudeConsoleBody = claudeMode && (
        <div
          className={`ai-root d-flex flex-row w-100 h-100 ${props.isMaximized ? 'ai-mode' : ''}`}
          ref={aiChatRef}
          style={{ overflow: 'hidden' }}
          data-theme={themeTracker && themeTracker?.name.toLowerCase()}
        >
          <ClaudeConsole
            status={claudeBridge}
            activity={claudeActivity}
            highlightKey={claudeHighlight}
            isMaximized={props.isMaximized}
            settings={claudeBridgeCard}
            onPause={(paused) => { props.plugin.call('remixAI', 'setClaudeBridgePaused' as any, paused).catch(() => {}) }}
            onClear={() => { props.plugin.call('remixAI', 'clearClaudeBridgeActivity' as any).catch(() => {}) }}
            onFollow={(on) => { props.plugin.call('remixAI', 'setClaudeFollow' as any, on).catch(() => {}) }}
            onOpenTarget={(target) => { props.plugin.call('remixAI', 'openClaudeActivityTarget' as any, target).catch(() => {}) }}
            onRemoveInbox={(id) => { props.plugin.call('remixAI', 'removeClaudeInboxItem' as any, id).catch(() => {}) }}
            onTurnOff={disableClaudeBridge}
            onOpenGuide={openClaudeWizard}
            onExitAIMode={props.isMaximized ? () => props.plugin.restorePanel() : undefined}
          />
        </div>
      )
      const dockedHistoryOpen = !props.isMaximized && !!props.showHistorySidebar && !!props.conversations
      const chatBody = claudeConsoleBody || (
        <div
          className={`ai-root d-flex flex-row w-100 h-100 ${props.isMaximized ? 'ai-mode' : ''}`}
          ref={aiChatRef}
          style={{ overflow: 'hidden' }}
          data-theme={themeTracker && themeTracker?.name.toLowerCase()}
          data-was-loading={wasInitializingRef.current ? 'true' : undefined}
          onFocus={(e) => {
            if ((e.target as HTMLElement).id === 'remix-ai-prompt-input') props.plugin.notifyChatEngaged()
          }}
          onPointerDownCapture={() => props.plugin.notifyChatEngaged()}
        >
          {/* One main column in both modes: content, then strips + prompt, so the
              empty-chat gradient is painted once, header to prompt. */}
          <div
            className={`ai-chat-main d-flex flex-column flex-grow-1 ${messages.length === 0 && !dockedHistoryOpen ? 'ai-assistant-bg' : ''}`}
            style={{ overflow: 'hidden', minHeight: 0, minWidth: 0 }}
          >
            <div className="d-flex flex-grow-1" style={{ overflow: 'hidden', minHeight: 0 }}>
              {props.isMaximized ? (
                <div className={`d-flex flex-column flex-grow-1 always-show ai-mode-column ${messages.length === 0 ? '' : 'ai-chat-area-flat'}`} style={{ overflow: 'hidden', minHeight: 0, minWidth: 0 }} data-theme={themeTracker && themeTracker?.name.toLowerCase()}>
                  <ChatHistoryHeading
                    onNewChat={props.onNewConversation || (() => {})}
                    onToggleHistory={props.onToggleHistorySidebar || (() => {})}
                    showHistorySidebar={props.showHistorySidebar || false}
                    archiveChat={props.onArchiveConversation || (() => {})}
                    currentConversationId={props.currentConversationId}
                    showButton
                    theme={themeTracker?.name}
                    chatTitle={headerChatTitle}
                    isAiChatMaximized={props.isMaximized}
                    onExitAIMode={() => props.plugin.restorePanel()}
                    showChangesPanel={showChangesPanel}
                    onToggleChanges={toggleChangesPanel}
                    changesCount={reviewableApprovals.length + changedFiles.length}
                  />
                  <section id="remix-ai-chat-history" className="d-flex flex-column py-2 ai-chat-history" style={{ flex: 1, overflow: 'auto', minHeight: 0 }} ref={chatHistoryRef}>
                    <div data-id="remix-ai-assistant-ready"></div>
                    {/* hidden hook for E2E tests: data-streaming="true|false" */}
                    <div
                      data-id="remix-ai-streaming"
                      className='d-none'
                      data-streaming={isStreaming ? 'true' : 'false'}
                    ></div>
                    <ChatHistoryComponent
                      messages={messages}
                      isStreaming={isStreaming}
                      showThinking={thinkingVisible}
                      sendPrompt={sendPrompt}
                      recordFeedback={recordFeedback}
                      historyRef={historyRef}
                      theme={themeTracker?.name}
                      plugin={props.plugin}
                      handleGenerateWorkspace={handleGenerateWorkspace}
                      handleLoadSkills={handleLoadSkills}
                      allowedMcps={modelAccess.allowedMcps}
                      onDappReviewAcceptAll={handleDappReviewAcceptAll}
                      onDappReviewRevertAll={handleDappReviewRevertAll}
                      onDappReviewViewDiff={handleDappReviewViewDiff}
                      fileChangesByMessage={fileChangesByMessage}
                      onOpenFileChange={openFileChange}
                      onUiComponentAnswered={handleUiComponentAnswered}
                      pendingApprovalCount={pendingApprovals.length}
                    />
                    {jumpToLatestEl}
                  </section>
                  {renderApprovalDock((approval) => openChangesPanel({ kind: 'pending', requestId: approval.requestId }))}
                  {autoAcceptBannerEl}
                </div>
              ) : (
              /* Non-Maximized Mode: Toggle between the changes list, history view and chat view */
                showChangesPanel && props.isMaximized === false ? (
                  <div className="d-flex flex-column flex-grow-1 ai-history-view-bg nonMaximizedMode" style={{ overflow: 'hidden', minHeight: 0 }} data-theme={themeTracker && themeTracker?.name.toLowerCase()}>
                    <AIPanelBackButton onClick={closeChangesPanel} dataId="ai-changes-back-to-chat-btn" />
                    <div className="flex-grow-1 d-flex" style={{ overflow: 'hidden', minHeight: 0 }}>
                      <AIChangesPanel
                        docked
                        pendingApprovals={pendingApprovals}
                        changedFiles={changedFiles}
                        selection={null}
                        currentWorkspace={changesWorkspace}
                        staleKeys={staleChangeKeys}
                        onSelect={openChangeInEditor}
                        onAccept={acceptChangeFromPanel}
                        onReject={rejectChangeFromPanel}
                        onOpenInEditor={openChangedFileInEditor}
                        onClose={closeChangesPanel}
                        theme={themeTracker?.name}
                      />
                    </div>
                    {autoAcceptBannerEl}
                  </div>
                ) : props.showHistorySidebar && props.isMaximized === false && props.conversations ? (
                  <div className="d-flex flex-column flex-grow-1 ai-history-view-bg nonMaximizedMode" style={{ overflow: 'hidden', minHeight: 0 }} data-theme={themeTracker && themeTracker?.name.toLowerCase()}>
                    {/* The archived list has its own back row, to the chat history */}
                    {!showArchivedConversations && <AIPanelBackButton onClick={props.onToggleHistorySidebar || (() => {})} dataId="chat-history-back-btn" />}
                    {/* Chat history content */}
                    <div className="flex-grow-1" style={{ overflow: 'hidden', minHeight: 0 }}>
                      <ChatHistorySidebar
                        conversations={props.conversations}
                        currentConversationId={props.currentConversationId || null}
                        showArchived={showArchivedConversations}
                        onLoadConversation={async (id) => {
                          await props.onLoadConversation?.(id)
                          // Opening an archived conversation unarchives it: show the chat history next time
                          setShowArchivedConversations(false)
                          // Close sidebar after loading conversation in non-maximized mode
                          await props.onToggleHistorySidebar?.()
                        }}
                        onArchiveConversation={props.onArchiveConversation || (async (id: string) => {})}
                        onDeleteConversation={props.onDeleteConversation || (async (id: string) => {})}
                        onDeleteAllConversations={props.onDeleteAllConversations}
                        onToggleArchived={() => setShowArchivedConversations(!showArchivedConversations)}
                        onClose={props.onToggleHistorySidebar || (() => {})}
                        onSearch={props.onSearch}
                        isFloating={false}
                        isMaximized={false}
                        theme={themeTracker?.name}
                      />
                    </div>
                    {autoAcceptBannerEl}
                  </div>
                ) : (
                  /* Show chat area when sidebar is closed */
                  <div className={`d-flex flex-column flex-grow-1 sideBarIsClosed ${messages.length === 0 ? '' : 'ai-chat-area-flat'}`} style={{ overflow: 'hidden', minHeight: 0 }} data-theme={themeTracker && themeTracker?.name.toLowerCase()}>
                    <ChatHistoryHeading
                      onNewChat={props.onNewConversation || (() => {})}
                      onToggleHistory={props.onToggleHistorySidebar || (() => {})}
                      showHistorySidebar={props.showHistorySidebar || false}
                      archiveChat={props.onArchiveConversation || (() => {})}
                      currentConversationId={props.currentConversationId}
                      showButton
                      theme={themeTracker?.name}
                      chatTitle={headerChatTitle}
                      isAiChatMaximized={props.isMaximized}
                      showChangesPanel={showChangesPanel}
                      onToggleChanges={toggleChangesPanel}
                      changesCount={reviewableApprovals.length + changedFiles.length}
                    />
                    <section id="remix-ai-chat-history" className="d-flex flex-column py-2 ai-chat-history" style={{ flex: 1, overflow: 'auto', minHeight: 0 }} ref={chatHistoryRef}>
                      <div data-id="remix-ai-assistant-ready"></div>
                      {/* hidden hook for E2E tests: data-streaming="true|false" */}
                      <div
                        data-id="remix-ai-streaming"
                        className='d-none'
                        data-streaming={isStreaming ? 'true' : 'false'}
                      ></div>
                      <ChatHistoryComponent
                        messages={messages}
                        isStreaming={isStreaming}
                        showThinking={thinkingVisible}
                        sendPrompt={sendPrompt}
                        recordFeedback={recordFeedback}
                        historyRef={historyRef}
                        theme={themeTracker?.name}
                        plugin={props.plugin}
                        handleGenerateWorkspace={handleGenerateWorkspace}
                        handleLoadSkills={handleLoadSkills}
                        allowedMcps={modelAccess.allowedMcps}
                        onDappReviewAcceptAll={handleDappReviewAcceptAll}
                        onDappReviewRevertAll={handleDappReviewRevertAll}
                        onDappReviewViewDiff={handleDappReviewViewDiff}
                        fileChangesByMessage={fileChangesByMessage}
                        onOpenFileChange={openFileChange}
                        onUiComponentAnswered={handleUiComponentAnswered}
                        pendingApprovalCount={pendingApprovals.length}
                      />
                      {jumpToLatestEl}
                    </section>
                    {renderApprovalDock(handleReviewChanges)}
                    {autoAcceptBannerEl}
                  </div>
                )
              )}
            </div>
            {/* Docked history view takes the full height: hide (not unmount) the prompt */}
            <div className={`d-flex flex-column flex-shrink-0 ${dockedHistoryOpen ? 'd-none' : ''}`}>
              {stripsEl}
              {promptEl}
            </div>
          </div>
          {/* Maximized Mode: history sidebar on the right of the chat, under the header's history toggle */}
          {props.isMaximized && props.showHistorySidebar && props.conversations && (
            <ChatHistorySidebar
              conversations={props.conversations}
              currentConversationId={props.currentConversationId || null}
              showArchived={showArchivedConversations}
              onLoadConversation={async (id) => {
                await props.onLoadConversation?.(id)
                setShowArchivedConversations(false)
              }}
              onArchiveConversation={props.onArchiveConversation || (async (id: string) => {})}
              onDeleteConversation={props.onDeleteConversation || (async (id: string) => {})}
              onDeleteAllConversations={props.onDeleteAllConversations}
              onToggleArchived={() => setShowArchivedConversations(!showArchivedConversations)}
              onClose={props.onToggleHistorySidebar || (() => {})}
              onSearch={props.onSearch}
              isFloating={false}
              isMaximized={true}
              theme={themeTracker?.name}
            />
          )}
          {props.isMaximized && showChangesPanel && (
            <AIChangesPanel
              pendingApprovals={pendingApprovals}
              changedFiles={changedFiles}
              selection={changesSelection}
              currentWorkspace={changesWorkspace}
              staleKeys={staleChangeKeys}
              onSelect={setChangesSelection}
              onAccept={acceptChangeFromPanel}
              onReject={rejectChangeFromPanel}
              onOpenInEditor={openChangedFileInEditor}
              onClose={closeChangesPanel}
              theme={themeTracker?.name}
            />
          )}

          {/* API Key Error Toast */}
          {apiKeyError && (
            <div
              className="position-fixed bottom-0 start-50 translate-middle-x mb-5 p-3 bg-danger text-white rounded shadow"
              style={{ zIndex: 9999, maxWidth: '400px' }}
            >
              <div className="d-flex align-items-start">
                <i className="fas fa-exclamation-triangle me-2 mt-1"></i>
                <div className="flex-grow-1">
                  <strong>{apiKeyError.errorType === 'authentication_failed' ? 'API Key Authentication Failed' : 'API Key Error'}</strong>
                  <p className="mb-2 small">{apiKeyError.message}</p>
                  {apiKeyError.canFallbackToProxy && (
                    <button
                      className="btn btn-sm btn-light me-2"
                      onClick={async () => {
                        try {
                          await props.plugin.call('remixAI', 'fallbackToProxy')
                          setApiKeyError(null)
                          setUsingOwnApiKey(false)
                        } catch (error) {
                          remixAILogger.error('Failed to fallback to proxy:', error)
                        }
                      }}
                    >
                      <i className="fas fa-server me-1"></i>
                    Switch to Proxy
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-outline-light"
                    onClick={() => setApiKeyError(null)}
                  >
                  Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}

        </div>
      )
      return (
        <>
          {props.isMaximized && maximizedHost ? createPortal(chatBody, maximizedHost) : chatBody}
          {/* Outside the chat/console switch so the wizard keeps its step when Claude mode turns on */}
          {createPortal(claudeWizardEl, document.body)}
        </>
      )
    })()
  )
})
