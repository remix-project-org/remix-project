import React, { useEffect, useRef, createRef } from 'react'
import { ViewPlugin } from '@remixproject/engine-web'
import * as packageJson from '../../../../../package.json'
import { PluginViewWrapper } from '@remix-ui/helper'
import { ChatMessage, RemixUiRemixAiAssistant, RemixUiRemixAiAssistantHandle, ConversationMetadata } from '@remix-ui/remix-ai-assistant'
import { EventEmitter } from 'events'
import { trackMatomoEvent, ChatPromptMetadata } from '@remix-api'
import { ChatHistory, ChatHistoryStorageManager, IndexedDBChatHistoryBackend, remixAILogger,
  titleFromPrompt, clampTitleWords, needsDerivedTitle, MAX_TITLE_WORDS, UNTITLED_CONVERSATION } from '@remix/remix-ai-core'
import { appActionTypes, AppAction, ChecklistModalState } from '@remix-ui/app'

const CLAUDE_SOURCE_LABELS: Record<string, string> = {
  'editor': 'the editor',
  'editor-fab': 'the editor',
  'fab-button': 'the editor',
  'bottom-bar': 'the bottom bar',
  'compiler': 'the Solidity compiler',
  'compiler-error': 'a compile error',
  'udapp': 'Deploy & Run',
  'run-tab': 'Deploy & Run',
  'home-tab': 'the home tab',
  'quick-dapp': 'QuickDapp',
  'user': 'Remix'
}

const profile = {
  name: 'remixaiassistant',
  displayName: 'RemixAI Assistant',
  icon: 'assets/img/remixai-logoAI.svg',
  description: 'AI code assistant for Remix Web3',
  kind: '',
  location: 'sidePanel',
  documentation: 'https://remix-ide.readthedocs.io/en/latest/ai.html',
  version: packageJson.version,
  maintainedBy: 'Remix',
  permission: true,
  events: ['toolApprovalResponse', 'stopRequested', 'aiModeChanged', 'chatEngaged'],
  methods: ['chatPipe', 'handleExternalMessage', 'getProfile', 'deleteConversation','loadConversations', 'newConversation', 'archiveConversation', 'respondToToolApproval', 'stopRequest', 'submitChatInput', 'refineQueuedConversationTitle', 'maximizePanel', 'restorePanel', 'isAIModeActive', 'focusChatInput']
}

/**
 * Never activated through the plugin manager — a plain profile object used
 * purely as a key into `mainPanel`'s `plugins` dict, so the chat's maximized
 * view has a permanent DOM host to portal into. Because it never goes through
 * `manager.activatePlugin`, it never fires `manager/pluginActivated`, so
 * `tab-proxy.js`/`vertical-icons.tsx` never give it a tab or a rail icon.
 */
const maximizedHostProfile = {
  name: 'remixaiassistant-maximized-host',
  displayName: 'RemixAI Assistant',
  description: 'Maximized host container for RemixAI Assistant (internal, not a real plugin)',
  version: packageJson.version,
  methods: []
}

export class RemixAIAssistant extends ViewPlugin {
  element: HTMLDivElement
  dispatch: React.Dispatch<any> = () => { }
  appStateDispatch: React.Dispatch<AppAction> = () => { }
  queuedMessage: { text: string, isEditorCodeAnalysis?: boolean, timestamp: number, metadata?: ChatPromptMetadata } | null = null
  event: any
  chatRef: React.RefObject<RemixUiRemixAiAssistantHandle>
  history: ChatMessage[] = []
  externalMessage: { text: string, timestamp: number } | null = null
  storageManager: ChatHistoryStorageManager | null = null
  /** Title refinement deferred until the user's own turn has finished. */
  private pendingTitleRefinement: { conversationId: string; prompt: string } | null = null
  currentConversationId: string | null = null
  conversations: ConversationMetadata[] = []
  showHistorySidebar: boolean = false
  isMaximized: boolean = false
  aiModePanelState: { leftHidden: boolean, terminalHidden: boolean } | null = null
  private _initializing: boolean = true
  private _initStarted: boolean = false

  constructor() {
    super(profile)
    this.event = new EventEmitter()
    this.element = document.createElement('div')
    this.element.setAttribute('id', 'remix-ai-assistant')
    this.chatRef = createRef<RemixUiRemixAiAssistantHandle>()
    ;(window as any).remixAIChat = this.chatRef

    // Load sidebar visibility preference
    const sidebarPref = localStorage.getItem('remix-ai-history-sidebar-visible')
    this.showHistorySidebar = sidebarPref === 'true'
  }

  getProfile() {
    return profile
  }

  async onActivation() {
    if (!localStorage.getItem('remixaiassistant_firstload_flag')) {
      this.call('sidePanel', 'pinView', this.profile)
      await this.call('layout', 'maximiseSidePanel')
    }
    localStorage.setItem('remixaiassistant_firstload_flag', '1')

    // Permanent placeholder host in the center/main panel that the chat's
    // maximized view portals into (see maximizePanel()). Registered once,
    // directly, bypassing plugin activation so it never gets a tab/rail icon.
    try {
      await this.call('mainPanel', 'addView', maximizedHostProfile,
        <div id="ai-chat-maximized-host" data-id="ai-chat-maximized-host" style={{ height: '100%', width: '100%' }} />)
    } catch (error) {
      remixAILogger.error('Failed to register AI chat maximized host in mainPanel:', error)
    }

    // Leave AI mode only on explicit user navigation — files opened/edited by
    // the AI agent itself fire the generic fileManager/tabs events too, and must
    // not kick the user out mid-conversation.
    this.on('filePanel', 'fileClickedFromExplorer', () => { this.restorePanel() })
    this.on('search', 'searchResultClicked', () => { this.restorePanel() })
    this.on('tabs', 'switchApp', async (name: string) => {
      if (!this.isMaximized) return
      // File tabs also emit switchApp (with a path); only apps like Home count.
      const target = await this.call('manager', 'getProfile', name).catch(() => null)
      if (target) this.restorePanel()
    })

    // Initialize storage
    try {
      await this.initializeStorage()
    } catch (error) {
      remixAILogger.error('Failed to initialize chat history storage:', error)
    }
  }

  async initializeStorage() {
    this._initStarted = true
    this._initializing = true
    this.renderComponent()
    try {
      //if a timeout is set here the spinner become visible
      // Create IndexedDB backend
      const indexedDBBackend = new IndexedDBChatHistoryBackend()

      // Initialize storage manager with local backend only for now
      // Cloud backend can be added later
      this.storageManager = new ChatHistoryStorageManager(indexedDBBackend)
      await this.storageManager.init()

      // Initialize ChatHistory with storage
      await ChatHistory.init(this.storageManager)

      // Load conversations (populates the sidebar with prior history)
      await this.loadConversations()

      // On page reload we ALWAYS start a fresh conversation rather than
      // restoring the most recent one. Restoring caused two regressions:
      await this.newConversation()

      // Run auto-archive check
      await this.autoArchiveCheck()
    } finally {
      this._initializing = false
      this.renderComponent()
    }
  }

  async loadConversations() {
    if (!this.storageManager) return

    try {
      // Load ALL conversations (both archived and non-archived).
      // The sidebar filters them by the showArchived toggle.
      const allConversations = await this.storageManager.getConversations()

      const emptyNewConversations = allConversations.filter(
        conv => conv.title === UNTITLED_CONVERSATION && conv.messageCount === 0
      )
      const otherConversations = allConversations.filter(
        conv => !(conv.title === UNTITLED_CONVERSATION && conv.messageCount === 0)
      )

      // Purge stale empty "New Conversation" duplicates that accumulate every
      // time the page reloads before the user sends a message.  Prefer the
      // currently active one; fall back to the most-recently accessed (index 0
      // from the already-descending-sorted list).
      if (emptyNewConversations.length > 1) {
        const keepId = (emptyNewConversations.find(c => c.id === this.currentConversationId)
          ?? emptyNewConversations[0]).id
        for (const stale of emptyNewConversations.filter(c => c.id !== keepId)) {
          await this.storageManager.deleteConversation(stale.id)
        }
        const kept = emptyNewConversations.find(c => c.id === keepId)
        emptyNewConversations.length = 0
        if (kept) emptyNewConversations.push(kept)
      }

      this.conversations = [
        ...otherConversations,
        ...(emptyNewConversations.length > 0 ? [emptyNewConversations[0]] : [])
      ]
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'load_conversation', isClick: false })
      // Single source of truth for conversation breadth — loadConversations()
      // runs after every create/delete/archive, so the count is always fresh.
      this.handleActivity('conversation_count', this.conversations.length)
      this.renderComponent()
    } catch (error) {
      remixAILogger.error('Failed to load conversations:', error)
    }
  }

  async newConversation() {
    if (!this.storageManager) return

    try {
      // Reuse an existing untitled empty conversation rather than creating a new
      // DB record on every call.  Multiple page reloads without sending a message
      // were the root cause of "different IDs, same title" in the sidebar.
      const emptyExisting = this.conversations.find(
        c => c.title === UNTITLED_CONVERSATION && c.messageCount === 0
      )
      if (emptyExisting) {
        remixAILogger.log('[DeepAgent-Thread] newConversation → reusing empty conversation:', emptyExisting.id)
        this.currentConversationId = emptyExisting.id
        this.history = []
        ChatHistory.setCurrentConversation(emptyExisting.id)
        ChatHistory.clearHistory()

        // Set DeepAgent thread to this conversation's ID — ensures thread_id matches
        // when loadConversation() is called later with the same conversation ID
        try { await this.call('remixAI', 'setDeepAgentThread', emptyExisting.id) } catch (e) {}

        this.renderComponent()
        return
      }

      const workspace = 'default'
      this.currentConversationId = await ChatHistory.startNewConversation(workspace)
      remixAILogger.log('[DeepAgent-Thread] newConversation → created new conversation:', this.currentConversationId)
      this.history = []
      await this.loadConversations()
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'create_new_conversation', isClick: true })

      // Set DeepAgent thread to this conversation's ID — ensures thread_id matches
      // when loadConversation() is called later with the same conversation ID
      try { await this.call('remixAI', 'setDeepAgentThread', this.currentConversationId) } catch (e) {}

      this.renderComponent()
    } catch (error) {
      remixAILogger.error('Failed to create new conversation:', error)
    }
  }

  async loadConversation(id: string) {
    if (!this.storageManager) return

    try {
      // Load messages from storage
      const messages = await this.storageManager.getMessages(id)
      remixAILogger.log('[DeepAgent-Thread] loadConversation:', id, '| messages loaded:', messages.length)
      this.history = messages
      this.currentConversationId = id

      // Update ChatHistory context
      await ChatHistory.loadConversation(id)

      // Switch DeepAgent thread to this conversation's context
      try { await this.call('remixAI', 'setDeepAgentThread', id) } catch (e) {}

      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'load_conversation', isClick: true })
      this.renderComponent()

      // Backfill a title for conversations saved before titles were inferred,
      // or whose refinement never ran (the tab closed mid-turn, the model was
      // unreachable). Opening one is the natural moment to fix it.
      void this.ensureConversationTitle(id, messages)
    } catch (error) {
      remixAILogger.error('Failed to load conversation:', error)
    }
  }

  async archiveConversation(id: string) {
    if (!this.storageManager) return

    try {
      const conversation = await this.storageManager.getConversation(id)
      if (conversation) {
        await this.storageManager.updateConversation(id, {
          archived: !conversation.archived,
          archivedAt: !conversation.archived ? Date.now() : undefined
        })
        trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'archive_conversation', isClick: true })

        // Reload conversations
        await this.loadConversations()

        // If we archived the current conversation, create a new one, clear AI chat history
        if (id === this.currentConversationId && !conversation.archived) {
          ChatHistory.clearHistory()
          await this.newConversation()
          trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'new_conversation', isClick: false })
        }
      }
    } catch (error) {
      remixAILogger.error('Failed to archive conversation:', error)
    }
  }

  async deleteConversation(id: string) {
    if (!this.storageManager) return

    try {
      await this.storageManager.deleteConversation(id)
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'delete_conversation', isClick: true })
      // Reload conversations
      await this.loadConversations()

      // If we deleted the current conversation, create a new one
      if (id === this.currentConversationId) {
        await this.newConversation()
        trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'create_new_conversation', isClick: false })
      }
    } catch (error) {
      remixAILogger.error('Failed to delete conversation:', error)
    }
  }

  async deleteAllConversations() {
    if (!this.storageManager) return

    try {
      const deletePromises = this.conversations.map(conv =>
        this.storageManager.deleteConversation(conv.id)
      )
      await Promise.all(deletePromises)

      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'delete_all_conversations', isClick: true })

      await this.loadConversations()

      await this.newConversation()
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'create_new_conversation', isClick: false })
    } catch (error) {
      remixAILogger.error('Failed to delete all conversations:', error)
    }
  }

  onFirstPromptSent(conversationId: string, prompt: string) {
    if (!conversationId) return

    const title = titleFromPrompt(prompt)
    const preview = prompt.substring(0, 100)

    // Optimistic in-memory update so the sidebar shows the title immediately.
    // messageCount stays at its current DB value (0) — the actual increment
    // happens once saveBatch completes.  We set it to 1 here only to satisfy
    // the sidebar's `messageCount > 0` visibility filter during streaming.
    this.conversations = this.conversations.map(conv => {
      if (conv.id !== conversationId || conv.messageCount > 0) return conv
      return { ...conv, title, preview, messageCount: 1, updatedAt: Date.now() }
    })
    this.renderComponent()

    // Persist the title to DB immediately so that any loadConversations() call
    // during streaming (e.g. triggered by touchConversation) reads the correct
    // title rather than 'New Conversation', which previously caused the
    // conversation to be mis-classified in the emptyNewConversations filter.
    if (this.storageManager) {
      this.storageManager.updateConversation(conversationId, {
        title,
        preview,
        updatedAt: Date.now()
      }).catch(err => remixAILogger.error('Failed to persist conversation title:', err))
    }

    this.pendingTitleRefinement = { conversationId, prompt }
  }

  private async ensureConversationTitle(id: string, messages: ChatMessage[]): Promise<void> {
    try {
      const conversation = this.conversations.find(c => c.id === id)
      if (!conversation) return

      const firstUserMessage = messages.find(m => m.role === 'user' && typeof m.content === 'string' && m.content.trim())
      if (!firstUserMessage) return
      const prompt = String(firstUserMessage.content)

      const current = (conversation.title || '').trim()
      if (!needsDerivedTitle(current, prompt)) return

      const derived = titleFromPrompt(prompt)
      if (derived && derived !== current) await this.applyConversationTitle(id, derived)
      await this.generateConversationTitle(id, prompt)
    } catch (err) {
      remixAILogger.warn('Failed to backfill conversation title:', err)
    }
  }

  /** Write a title to memory and storage, and repaint the sidebar. */
  private async applyConversationTitle(conversationId: string, title: string): Promise<void> {
    if (!this.conversations.some(c => c.id === conversationId)) return
    this.conversations = this.conversations.map(conv =>
      conv.id === conversationId ? { ...conv, title, updatedAt: Date.now() } : conv
    )
    this.renderComponent()
    if (this.storageManager) {
      await this.storageManager.updateConversation(conversationId, { title, updatedAt: Date.now() })
    }
  }

  async refineQueuedConversationTitle(): Promise<void> {
    const pending = this.pendingTitleRefinement
    if (!pending) return
    this.pendingTitleRefinement = null
    await this.generateConversationTitle(pending.conversationId, pending.prompt)
  }

  private async generateConversationTitle(conversationId: string, prompt: string) {
    // Asked to title nothing, the model answers "Empty Message"
    if (!prompt || !prompt.trim()) return
    try {
      // Chat is driven by the user's own Claude Code: don't spend Remix AI credits on a title
      const bridge = await this.call('remixAI', 'getClaudeBridgeStatus' as any).catch(() => null)
      if (bridge?.chatActive) return
      const titlePrompt =
        `Generate a title of at most ${MAX_TITLE_WORDS} words for a chat that begins with the following user message. ` +
        'Reply with ONLY the title — no quotes, no punctuation at the end, no preamble.\n\n' +
        `User message: ${prompt}`
      const raw = await this.call('remixAI', 'basic_prompt', titlePrompt)
      if (typeof raw !== 'string') return

      const firstLine = raw.split('\n').map(l => l.trim()).find(Boolean) || ''
      const title = clampTitleWords(firstLine)
      if (!title) return

      remixAILogger.log('[RemixAI] Generated conversation title:', title)
      await this.applyConversationTitle(conversationId, title)
    } catch (err) {
      remixAILogger.warn('Failed to generate AI conversation title:', err)
    }
  }

  toggleHistorySidebar() {
    this.showHistorySidebar = !this.showHistorySidebar
    localStorage.setItem('remix-ai-history-sidebar-visible', this.showHistorySidebar.toString())
    this.renderComponent()
  }

  /**
   * Enter "AI mode": the chat is portaled into the center panel (by the React
   * component once `isMaximized` flips) and the tabs bar is hidden. This is the
   * single entry point; the right panel and the topbar react to `aiModeChanged`.
   */
  async maximizePanel() {
    if (this.isMaximized) return
    this.isMaximized = true
    this.renderComponent()
    await this.call('layout', 'showAIChatMaximized', maximizedHostProfile.name)
    // If the chat is docked (and shown) in the left panel, don't leave an empty
    // container there once its content moves to the center.
    try {
      if (await this.call('sidePanel', 'currentFocus') === this.profile.name) {
        await this.call('menuicons', 'select', 'filePanel')
      }
    } catch (e) { /* left panel not available */ }
    // AI mode takes the whole workspace: hide the left panel and the terminal
    // (the right panel hides itself on `aiModeChanged`), remembering which were
    // open so exiting brings back exactly those.
    const leftHidden = await this.call('sidePanel', 'isPanelHidden').catch(() => true)
    const terminalHidden = await this.call('terminal', 'isPanelHidden').catch(() => true)
    this.aiModePanelState = { leftHidden, terminalHidden }
    if (!leftHidden) await this.call('sidePanel', 'togglePanel')
    if (!terminalHidden) await this.call('terminal', 'togglePanel')
    this.emit('aiModeChanged', true)
    trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'maximized', isClick: true })
  }

  async restorePanel() {
    if (!this.isMaximized) return
    this.isMaximized = false
    // History is a side column in AI mode but replaces the whole chat (prompt
    // included) when docked: leave AI mode on the chat, not the history list.
    if (this.showHistorySidebar) {
      this.showHistorySidebar = false
      localStorage.setItem('remix-ai-history-sidebar-visible', 'false')
    }
    this.renderComponent()
    await this.call('layout', 'restoreFromAIChatMaximized')
    // Re-show only what AI mode hid and the user hasn't reopened meanwhile.
    const prev = this.aiModePanelState
    this.aiModePanelState = null
    if (prev) {
      try {
        if (!prev.leftHidden && await this.call('sidePanel', 'isPanelHidden')) await this.call('sidePanel', 'togglePanel')
        if (!prev.terminalHidden && await this.call('terminal', 'isPanelHidden')) await this.call('terminal', 'togglePanel')
      } catch (e) { /* panel not available */ }
    }
    this.emit('aiModeChanged', false)
    trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'restored', isClick: true })
  }

  isAIModeActive() {
    return this.isMaximized
  }

  /** Called by the chat UI when the user reaches for the docked chat (focuses
   *  the input, or presses anywhere in it; the input is disabled while signed
   *  out). Drives the AI-mode intro nudge, which is moot once in AI mode. */
  notifyChatEngaged() {
    if (this.isMaximized) return
    this.emit('chatEngaged')
  }

  /** Focus the prompt. In AI mode (the only case callers use it: RemixAI icons
   *  clicked while the chat is in the center) also spotlight the prompt box. */
  focusChatInput() {
    this.chatRef?.current?.focusInput({ highlight: this.isMaximized })
  }

  /**
   * Forward a tool-approval response from the chat UI to the RemixAIPlugin
   * via an engine event. Done as an event (not a `call`) because the remixAI
   * plugin's incoming-request queue is busy with the in-flight `answer()`
   * call that is itself awaiting this approval — using `call` here deadlocks.
   */
  respondToToolApproval(response: { requestId: string; approved: boolean; modifiedArgs?: Record<string, any>; timedOut?: boolean }): void {
    this.emit('toolApprovalResponse', response)
  }

  /**
   * Forward a Stop request from the chat UI to the RemixAIPlugin via an engine
   * event. Done as an event (not a `call`) because the remixAI plugin's
   * incoming-request queue is busy with the still-running `answer()` call that
   * we are trying to cancel — issuing `call('remixAI', 'cancelRequest')` here
   * would queue behind that answer() and never run, since answer() only
   * finishes once this very cancel aborts its stream (circular wait → deadlock).
   * Engine events bypass the per-plugin request queue and run synchronously.
   */
  stopRequest(historyMessages?: Array<{ role: 'user' | 'assistant'; content: string }>): void {
    this.emit('stopRequested', historyMessages)
  }

  async autoArchiveCheck() {
    if (!this.storageManager) return

    try {
      const threshold = parseInt(localStorage.getItem('remix-ai-chat-archive-threshold') || '30')
      const archivedIds = await this.storageManager.autoArchiveOldConversations(threshold)

      if (archivedIds.length > 0) {
        await this.loadConversations()
      }
    } catch (error) {
      remixAILogger.error('Failed to auto-archive conversations:', error)
    }
  }

  async searchConversations(query: string): Promise<ConversationMetadata[]> {
    if (!query.trim()) return this.conversations
    if (!this.storageManager) return this.conversations

    // Delegate to the storage backend's indexed title+preview search.
    // The previous implementation fell through to a full message-content scan
    // (N sequential getMessages() calls for N conversations) which is O(N·M)
    // and blocks the main thread noticeably with large histories.
    trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'search_conversations', isClick: true })
    return this.storageManager.searchConversations(query)
  }

  onDeactivation() {}

  async makePluginCall(pluginName: string, methodName: string, payload: any) {
    try {
      const result = await this.call(pluginName, methodName, payload)
      return result
    } catch (error) {
      if (pluginName === 'fileManager' && methodName === 'getCurrentFile') {
        await this.call('notification', 'alert', 'No file is open')
        return null
      }
      remixAILogger.error(error)
      return null
    }
  }

  getInitialState() {
    return {
      isInitializing: this._initializing,
      queuedMessage: this.queuedMessage,
      conversations: this.conversations,
      currentConversationId: this.currentConversationId,
      showHistorySidebar: this.showHistorySidebar,
      isMaximized: this.isMaximized
    }
  }

  setAppStateDispatch(appStateDispatch: React.Dispatch<AppAction>) {
    this.appStateDispatch = appStateDispatch
  }

  setDispatch(dispatch: React.Dispatch<any>) {
    this.dispatch = dispatch
    // Safety: if React wired up but initializeStorage was never called
    // (onActivation not triggered), clear the spinner so it doesn't hang.
    if (this._initializing && !this._initStarted) {
      this._initializing = false
    }
    this.renderComponent()
  }

  renderComponent() {
    this.dispatch({
      isInitializing: this._initializing,
      queuedMessage: this.queuedMessage,
      conversations: this.conversations,
      currentConversationId: this.currentConversationId,
      showHistorySidebar: this.showHistorySidebar,
      isMaximized: this.isMaximized
    })
  }

  chatPipe = (message: string, isEditorCodeAnalysis: boolean = false, metadata?: ChatPromptMetadata) => {
    remixAILogger.log('[QuickDapp] chatPipe received, length:', message?.length)
    void this.routeChat(message, isEditorCodeAnalysis, metadata)
  }

  /** In Claude mode every "Ask AI" goes to the user's own Claude; Remix AI chat is off. */
  private async routeChat(message: string, isEditorCodeAnalysis: boolean, metadata?: ChatPromptMetadata) {
    const claudeMode = await this.call('remixAI' as any, 'isClaudeMode').catch(() => false)
    if (claudeMode) {
      const source = CLAUDE_SOURCE_LABELS[metadata?.source || ''] || (metadata?.source ? metadata.source.replace(/[-_]/g, ' ') : 'Remix')
      await this.call('remixAI' as any, 'sendToClaude', message, { source })
      const working = !!(await this.call('remixAI' as any, 'getClaudeBridgeStatus').catch(() => null))?.working
      const copied = await navigator.clipboard?.writeText(message).then(() => true, () => false)
      this.call('notification' as any, 'toast', working
        ? 'Sent to Claude. It sees this with its next step in Remix.'
        : `Sent to Claude. In Claude, say "look at what I sent from Remix"${copied ? ' (also copied to your clipboard)' : ''}.`
      ).catch(() => {})
      return
    }
    this.chatToRemixAI(message, isEditorCodeAnalysis, metadata)
  }

  private chatToRemixAI(message: string, isEditorCodeAnalysis: boolean, metadata?: ChatPromptMetadata) {
    // Show right side panel if it's hidden (not in AI mode: the chat is already
    // shown in the center panel, and showing the panel would leave AI mode)
    if (!this.isMaximized) {
      this.call('rightSidePanel', 'isPanelHidden').then((isPanelHidden) => {
        if (isPanelHidden) {
          this.call('rightSidePanel', 'togglePanel')
        }
      })
    }

    // Navigate back to chat view if the history sidebar is open
    if (this.showHistorySidebar) {
      this.showHistorySidebar = false
      localStorage.setItem('remix-ai-history-sidebar-visible', 'false')
      this.renderComponent()
    }

    // If the inner component is mounted, call it directly
    if (this.chatRef?.current) {
      this.chatRef.current.sendChat(message, isEditorCodeAnalysis, metadata)
      return
    }

    // Otherwise queue it for first render. The provenance metadata rides
    // along so the component can attribute the prompt once it drains the
    // queue (the queued path doesn't go through sendChat/sendPrompt).
    this.queuedMessage = {
      text: message,
      isEditorCodeAnalysis: isEditorCodeAnalysis,
      timestamp: Date.now(),
      metadata
    }
    this.renderComponent()
  }

  handleExternalMessage = (message: string) => {
    if (!message) return
    if (this.chatRef?.current) {
      this.chatRef.current.addAssistantMessage(message)
      return
    }
    // Not mounted yet — queue it; the component drains this on mount.
    this.externalMessage = { text: message, timestamp: Date.now() }
    this.renderComponent()
  }

  async submitChatInput() {
    if (this.chatRef?.current) {
      await this.chatRef.current.submitCurrentInput()
    }
  }

  onReady() {
    remixAILogger.log('RemixAiAssistant onReady')
  }

  render() {
    return (
      <div id="remix-ai-assistant"
        data-id="remix-ai-assistant"
        className="ai-assistant-bg"
      >
        <PluginViewWrapper plugin={this} />
      </div>
    )
  }

  async handleActivity(type: string, payload: any) {
    // IMPORTANT: never interpolate prompt text into the event name/value.
    // Prompt provenance arrives as a small metadata object ({ source,
    // presetId, length }) — only those derived fields are tracked, never the
    // user's actual prompt content.
    const thread = `conversation_id:${this.currentConversationId ?? 'none'}`
    switch (type) {
    case 'prompt_typed':
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'prompt_typed', value: `${payload?.source ?? 'user'}|${thread}`, isClick: true })
      break
    case 'prompt_preset':
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'prompt_preset', value: `${payload?.presetId ?? payload?.source ?? 'unknown'}|${thread}`, isClick: true })
      break
    case 'conversation_size':
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'conversation_size', value: Number(payload) || 0, isClick: false })
      break
    case 'conversation_count':
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'conversation_count', value: Number(payload) || 0, isClick: false })
      break
    case 'promptSend':
      // Retained for dashboard continuity. payload is now { source, length },
      // NOT the raw prompt text.
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'promptSend', value: `${payload?.source ?? 'user'}|${thread}`, isClick: true })
      break
    default:
      trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: `chatting-${type}`, value: typeof payload === 'string' ? payload : undefined, isClick: true })
    }
  }

  updateComponent(state: {
    isInitializing: boolean
    queuedMessage: { text: string, isEditorCodeAnalysis?: boolean, timestamp: number, metadata?: ChatPromptMetadata } | null
    conversations: ConversationMetadata[]
    currentConversationId: string | null
    showHistorySidebar: boolean
    isMaximized: boolean
  }) {
    return (
      <RemixUiRemixAiAssistant
        onActivity={this.handleActivity.bind(this)}
        ref={this.chatRef}
        plugin={this}
        onOpenSkillsModal={() => this.appStateDispatch({ type: appActionTypes.showSkillsModal, payload: true })}
        onOpenChecklistModal={(mode: ChecklistModalState = 'checklist') => this.appStateDispatch({ type: appActionTypes.showChecklistModal, payload: mode })}
        isInitializing={state.isInitializing}
        initialMessages={this.history}
        onMessagesChange={(msgs) => { this.history = msgs }}
        queuedMessage={state.queuedMessage}
        conversations={state.conversations}
        currentConversationId={state.currentConversationId}
        showHistorySidebar={state.showHistorySidebar}
        isMaximized={state.isMaximized}
        onNewConversation={this.newConversation.bind(this)}
        onLoadConversation={this.loadConversation.bind(this)}
        onArchiveConversation={this.archiveConversation.bind(this)}
        onDeleteConversation={this.deleteConversation.bind(this)}
        onDeleteAllConversations={this.deleteAllConversations.bind(this)}
        onToggleHistorySidebar={this.toggleHistorySidebar.bind(this)}
        onSearch={this.searchConversations.bind(this)}
      />
    )
  }

}
