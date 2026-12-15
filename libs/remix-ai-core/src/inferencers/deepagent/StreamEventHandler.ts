import { remixAILogger } from '../../helpers/logger'
import EventEmitter from 'events'
import { InactivityTimeoutManager } from './InactivityTimeoutManager'
import { INACTIVITY_TIMEOUT_MS } from './constants'
import { resolveToolUIString } from './tools/toolUIStrings'
import { LeakStreamGuard } from '../../helpers/driftMonitor'

interface SubagentInfo {
  name: string
  startTime: number
}

export interface TokenUsageState {
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalCacheCreationTokens: number
  turnCount: number
}

export interface StreamProcessingResult {
  fullResponse: string
  finalMessageFromChain: string
  tokenUsage: TokenUsageState
}

/**
 * A tool's arguments from an `on_tool_start` event. LangChain sends either the
 * argument object itself or `{ input: '<json>' }`; reading only the second
 * shape left every structured tool without arguments, so its label fell back
 * to the generic "Reading file...".
 */
export function parseToolInput(raw: any): Record<string, any> {
  const value = typeof raw?.input === 'string' ? raw.input : raw
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' ? value : {}
}

export class StreamEventHandler {
  private event: EventEmitter
  private inactivityTimeout: InactivityTimeoutManager
  private activeSubagents: Map<string, SubagentInfo> = new Map()
  private subagentRootRuns: Map<string, string> = new Map()
  private previousRunId: string | null = null
  private streamError: any | null = null
  private isIntermediatePhase = true
  private inThinking = false
  private pendingTurnSeparator = false
  /** Model the provider actually served this run — `auto` resolves per request. */
  private resolvedModel: string | null = null
  private hasEmittedVisibleContent = false
  private leakGuard = new LeakStreamGuard()
  /** What the latest main-agent model run put on screen, so a retry can take it back. */
  private lastMainRun: { runId: string; text: string; visibleBefore: boolean } | null = null
  private retractionPending = false
  private retractedText = ''
  private tokenUsage: TokenUsageState = {
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheCreationTokens: 0,
    turnCount: 0
  }
  private getThreadId: () => string

  constructor(eventEmitter: EventEmitter, threadIdGetter: () => string) {
    this.event = eventEmitter
    this.getThreadId = threadIdGetter
    this.inactivityTimeout = new InactivityTimeoutManager(INACTIVITY_TIMEOUT_MS, () => {
      remixAILogger.warn('[DeepAgent] No activity for 10 seconds, handling timeout...')
      this.event.emit('onInactivityTimeout', {
        message: 'No response received for 10 seconds',
        timestamp: Date.now(),
        threadId: this.getThreadId()
      })
    })
  }

  startInactivityTracking(): void {
    this.inactivityTimeout.reset()
  }

  /**
   * Asks for the latest main-agent run's text to be taken back off the
   * screen, because a retry of that model call is about to start. Applied
   * when the retry's first event arrives rather than now: the stream is
   * processed asynchronously, so chunks of the run being retracted may still
   * be on their way.
   */
  requestRetraction(): void {
    this.retractionPending = true
  }

  /** The retry failed before producing anything; keep the original text. */
  cancelRetraction(): void {
    this.retractionPending = false
  }

  /** Text taken back since the last call, for the caller's own transcript. */
  consumeRetractedText(): string {
    const text = this.retractedText
    this.retractedText = ''
    return text
  }

  private applyPendingRetraction(runId: string): void {
    if (!this.retractionPending || !this.lastMainRun || this.lastMainRun.runId === runId) return
    this.retractionPending = false
    const { text, visibleBefore } = this.lastMainRun
    this.lastMainRun = null
    if (!text) return
    this.retractedText += text
    this.hasEmittedVisibleContent = visibleBefore
    this.event.emit('onStreamReplace', { remove: text, threadId: this.getThreadId() })
  }

  /** First error seen on the stream during this run, if any. */
  getStreamError(): any | null {
    return this.streamError
  }

  private recordStreamError(eventType: string, event: any): void {
    const error = event?.data?.error ?? event?.data?.output ?? null
    remixAILogger.error(`[StreamEventHandler] ${eventType}`, error ?? event)
    if (this.streamError) return

    if (error) {
      this.streamError = error
      return
    }

    // An error event with no payload still means a node failed. Recording
    // nothing here is why runs surfaced as a bare `Error: Abort` with
    // "graph aborted with no recorded node error" — the cause was known
    // (which node, which event) and thrown away. Synthesize one instead.
    const name = event?.name ?? event?.metadata?.langgraph_node ?? 'unknown node'
    const runId = event?.run_id ? ` (run ${event.run_id})` : ''
    this.streamError = new Error(`${eventType} in ${name}${runId} — the provider reported no error detail`)
  }

  stopInactivityTracking(): void {
    this.inactivityTimeout.clear()
  }

  reset(): void {
    this.activeSubagents.clear()
    this.subagentRootRuns.clear()
    this.previousRunId = null
    this.streamError = null
    this.isIntermediatePhase = true
    this.inThinking = false
    this.pendingTurnSeparator = false
    this.hasEmittedVisibleContent = false
    this.leakGuard.reset()
    this.lastMainRun = null
    this.retractionPending = false
    this.retractedText = ''
    this.resolvedModel = null
    this.tokenUsage = {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
      turnCount: 0
    }
    this.inactivityTimeout.clear()
  }

  processEvent(event: any): { content: string; finalMessage?: string } {
    // Reset inactivity timeout on any activity
    this.inactivityTimeout.reset()

    const eventType = event.event
    const metadata = event.metadata || {}
    const checkpoint_ns = metadata.langgraph_checkpoint_ns || ''
    const agent_name = metadata.lc_agent_name || ''
    // deepagents stamps `ls_agent_type: 'subagent'` on the config it invokes a
    // subagent with, and langchain-core promotes that configurable onto the
    // metadata of every run beneath it — so it is the authoritative marker.
    // The namespace heuristic stays as a fallback in case the marker moves: it
    // needs BOTH a tools namespace AND a populated agent name, which keeps main
    // agent events passing through tool-related nodes from matching.
    const is_subagent =
      metadata.ls_agent_type === 'subagent' ||
      (checkpoint_ns.includes('tools:') && agent_name.trim().length > 0)

    if (is_subagent) {
      remixAILogger.log(`[StreamEventHandler] Stream event from subagent detected: ${eventType} (agent: ${agent_name})`, event)
    }

    if (!is_subagent && (eventType === 'on_chat_model_stream' || eventType === 'on_chat_model_end')) {
      this.noteResolvedModel(event)
    }

    switch (eventType) {
    case 'on_chain_start':
      return { content: this.handleChainStart(event, is_subagent, agent_name, checkpoint_ns) }

    case 'on_chain_end':
      return this.handleChainEnd(event, is_subagent)

    case 'on_chat_model_stream':
      return { content: this.handleChatModelStream(event, is_subagent, agent_name) }

    case 'on_chat_model_end':
      return { content: this.handleChatModelEnd(event, is_subagent, agent_name) }

    case 'on_tool_start':
      return { content: this.handleToolStart(event) }

    case 'on_tool_end':
      return { content: this.handleToolEnd(event) }

    // LangGraph answers a node failure by aborting the graph, and the error
    // that escapes `streamEvents` is a bare `Error("Abort")` — the real cause
    // only ever appears on these events. Keep the first one so runAgent can
    // report it instead of the meaningless abort.
    case 'on_chat_model_error':
    case 'on_tool_error':
    case 'on_chain_error':
      this.recordStreamError(eventType, event)
      return { content: '' }

    default:
      return { content: '' }
    }
  }

  private noteResolvedModel(event: any): void {
    const payload = event?.data?.chunk ?? event?.data?.output
    const metadata =
      payload?.response_metadata ??
      payload?.kwargs?.response_metadata ??
      payload?.lc_kwargs?.response_metadata

    const model = metadata?.model_name || metadata?.model
    if (!model || typeof model !== 'string' || model === this.resolvedModel) return

    this.resolvedModel = model
    remixAILogger.log('[StreamEventHandler] Model serving this run:', model)
    this.event.emit('onModelUsed', { model, threadId: this.getThreadId() })
  }

  /**
   * Identifies one subagent invocation.
   */
  private subagentKey(checkpointNs: string, agentName: string): string {
    const segments = checkpointNs.split('|')
    const toolsIndex = segments.findIndex(segment => segment.startsWith('tools:'))
    const prefix = toolsIndex === -1 ? checkpointNs : segments.slice(0, toolsIndex + 1).join('|')
    return `${prefix}::${agentName}`
  }

  /**
   * The task a subagent was given. deepagents seeds a subagent with the task
   * description as its first human message — there is no `input.task` field,
   * which is why every subagent used to report the 'Processing...' fallback.
   */
  private subagentTask(event: any): string {
    const messages = event?.data?.input?.messages
    const first = Array.isArray(messages) ? messages[0] : undefined
    const content = first?.content ?? first?.kwargs?.content

    if (typeof content === 'string' && content.trim()) return content
    if (Array.isArray(content)) {
      const text = content
        .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
        .map((part: any) => part.text)
        .join('')
        .trim()
      if (text) return text
    }
    return 'Processing...'
  }

  private handleChainStart(event: any, is_subagent: boolean, agent_name: string, checkpoint_ns: string): string {
    const runName = event.name || ''
    const tags = event.tags || []

    if (is_subagent && agent_name) {
      const key = this.subagentKey(checkpoint_ns, agent_name)
      if (!this.activeSubagents.has(key)) {
        remixAILogger.log(`[StreamEventHandler] Subagent execution started: ${agent_name} (run_id: ${event.run_id})`, event)
        this.activeSubagents.set(key, { name: agent_name, startTime: Date.now() })
        this.subagentRootRuns.set(event.run_id, key)

        this.event.emit('onSubagentStart', {
          id: event.run_id,
          name: agent_name,
          task: this.subagentTask(event),
          status: 'running',
          threadId: this.getThreadId()
        })
      }
    }

    if (runName.includes('plan') || tags.includes('planning')) {
      remixAILogger.log(`[StreamEventHandler] Planning phase started (run_id: ${event.run_id})`)
      this.event.emit('onTaskStart', {
        id: event.run_id,
        name: event.name || 'Planning',
        status: 'started',
        threadId: this.getThreadId()
      })
    }

    if (runName === 'final_response' || tags.includes('final')) {
      this.isIntermediatePhase = false
    }

    return ''
  }

  private handleChainEnd(event: any, _is_subagent: boolean): { content: string; finalMessage?: string } {
    const subagentKey = this.subagentRootRuns.get(event.run_id)
    const subagent = subagentKey ? this.activeSubagents.get(subagentKey) : undefined
    if (subagent && subagentKey) {
      remixAILogger.log(`[StreamEventHandler] Subagent completed: ${subagent.name} (run_id: ${event.run_id})`)
      const duration = Date.now() - subagent.startTime

      this.event.emit('onSubagentComplete', {
        id: event.run_id,
        name: subagent.name,
        status: 'completed',
        duration,
        threadId: this.getThreadId()
      })
      this.activeSubagents.delete(subagentKey)
      this.subagentRootRuns.delete(event.run_id)
    }

    // Check for final message
    const output = event.data?.output
    let finalMessage: string | undefined
    if (output?.messages && output.messages.length > 0) {
      const lastMessage = output.messages[output.messages.length - 1]
      // Only the agent's own words are an answer. When a run is stopped, the
      // last chain to finish may end on a tool result ("Successfully wrote to
      // …") or on the request itself, and either was shown as the reply.
      const role = lastMessage?._getType?.() ?? lastMessage?.type ?? lastMessage?.role
      const isAgentMessage = role === 'ai' || role === 'assistant'
      if (isAgentMessage && lastMessage.content && typeof lastMessage.content === 'string') {
        finalMessage = lastMessage.content
      }
    }

    return { content: '', finalMessage }
  }

  private setThinking(isThinking: boolean, content = '', is_subagent = false, agent_name = ''): void {
    if (!isThinking && !this.inThinking) return
    this.inThinking = isThinking
    if (!isThinking) remixAILogger.log('[StreamEventHandler] Thinking phase ended')
    this.event.emit('onThinking', {
      isThinking,
      content,
      isSubagent: is_subagent,
      subagentName: agent_name,
      threadId: this.getThreadId()
    })
  }

  private extractReasoningDelta(chunk: any): string {
    const kwargs =
      chunk?.additional_kwargs ??
      chunk?.message?.additional_kwargs ??
      chunk?.kwargs?.additional_kwargs ??
      {}

    const direct =
      kwargs.reasoning_content ??
      kwargs.reasoning ??
      chunk?.thinking ??
      chunk?.message?.thinking

    if (typeof direct === 'string' && direct.length > 0) return direct

    const details = kwargs.reasoning_details
    if (Array.isArray(details)) {
      const text = details
        .map((d: any) => (typeof d === 'string' ? d : d?.text ?? d?.summary ?? ''))
        .join('')
      if (text.length > 0) return text
    }

    // Anthropic-style array content: the reasoning text lives in the block.
    const rawContent = chunk?.content ?? chunk?.message?.content
    if (Array.isArray(rawContent)) {
      const text = rawContent
        .filter((item: any) => item?.type === 'thinking' || item?.type === 'reasoning')
        .map((item: any) => item?.thinking ?? item?.text ?? '')
        .join('')
      if (text.length > 0) return text
    }

    return ''
  }

  private handleChatModelStream(event: any, is_subagent: boolean, agent_name: string): string {
    const chunk = event.data?.chunk
    const reasoningContent = this.extractReasoningDelta(chunk)

    const rawContent = chunk?.content ?? chunk?.message?.content ?? chunk?.text ?? ''
    const contentStr = typeof rawContent === 'string' ? rawContent : ''
    const isThinkingContent = contentStr.includes('<think>') || contentStr.startsWith('<think')
    const hasEndThinkTag = contentStr.includes('</think>')

    // Detect thinking blocks in array content (Anthropic, etc.)
    const hasThinkingBlock = Array.isArray(rawContent) && rawContent.some(
      (item: any) => item?.type === 'thinking' || item?.type === 'reasoning'
    )

    const isReasoningChunk = (reasoningContent && reasoningContent !== '') || (isThinkingContent && !hasEndThinkTag) || hasThinkingBlock

    if (isReasoningChunk) {
      if (!this.inThinking) {
        remixAILogger.log('[StreamEventHandler] Thinking phase detected', {
          hasReasoningContent: !!reasoningContent,
          isThinkingContent,
          hasThinkingBlock,
          contentPreview: contentStr.substring(0, 100)
        })
      }
      this.setThinking(true, reasoningContent || contentStr, is_subagent, agent_name)
    } else if (this.inThinking && (hasEndThinkTag || (contentStr.length > 0))) {
      this.setThinking(false)
    }

    // Suppress thinking text from being emitted as regular chat content.
    if (this.inThinking) return ''
    if (!rawContent) return ''

    let deltaContent = ''
    if (typeof rawContent === 'string') {
      deltaContent = rawContent
    } else if (Array.isArray(rawContent) && rawContent.length > 0) {
      if (rawContent[0]?.text) {
        deltaContent = rawContent[0].text
      } else if (typeof rawContent[0] === 'string') {
        deltaContent = rawContent[0]
      }
    }

    if (!deltaContent) return ''

    const currentRunId = event.run_id
    if (!is_subagent) this.applyPendingRetraction(currentRunId)
    if (this.previousRunId !== null && this.previousRunId !== currentRunId) {
      // Log token usage when run_id changes (new agent turn)
      remixAILogger.log(`[DeepAgent-Tokens] Run ID changed: ${this.previousRunId} → ${currentRunId}`)
      this.pendingTurnSeparator = true
    }
    this.previousRunId = currentRunId

    return this.emitDelta(this.leakGuard.push(currentRunId, deltaContent), event, is_subagent, agent_name)
  }

  /** Emits answer text to the UI; every visible chunk goes through here. */
  private emitDelta(deltaContent: string, event: any, is_subagent: boolean, agent_name: string): string {
    if (!deltaContent) return ''

    if (!is_subagent && this.lastMainRun?.runId !== event.run_id) {
      this.lastMainRun = { runId: event.run_id, text: '', visibleBefore: this.hasEmittedVisibleContent }
    }

    if (!deltaContent.trim()) {
      if (!this.hasEmittedVisibleContent) return ''
    } else {
      if (this.pendingTurnSeparator && this.hasEmittedVisibleContent) {
        deltaContent = '\n \n---\n' + deltaContent
      }
      this.pendingTurnSeparator = false
      this.hasEmittedVisibleContent = true
    }

    if (!is_subagent && this.lastMainRun) this.lastMainRun.text += deltaContent

    if (is_subagent) {
      this.event.emit('onStreamResult', {
        content: deltaContent,
        isIntermediate: this.isIntermediatePhase,
        source: event.metadata?.langgraph_node || 'agent',
        isSubagent: true,
        subagentName: agent_name,
        threadId: this.getThreadId()
      })
    } else {
      this.event.emit('onStreamResult', {
        content: deltaContent,
        isIntermediate: this.isIntermediatePhase,
        source: event.metadata?.langgraph_node || 'agent',
        isSubagent: false,
        subagentName: '',
        threadId: this.getThreadId()
      })
    }

    return deltaContent
  }

  private handleChatModelEnd(event: any, is_subagent: boolean, agent_name: string): string {
    // The model spoke — whatever it was reasoning about is settled.
    this.setThinking(false)
    // A retry that only called tools still replaces the attempt before it.
    if (!is_subagent) this.applyPendingRetraction(event.run_id)
    // Whatever the leak guard was still holding back for this run is safe now.
    const flushed = this.emitDelta(this.leakGuard.flush(event.run_id), event, is_subagent, agent_name)

    const output = event.data?.output
    if (!output) return flushed

    const usageMetadata = output.usage_metadata || output.response_metadata?.usage
    if (!usageMetadata) return flushed

    const inputTokens = usageMetadata.input_tokens || usageMetadata.prompt_tokens || 0
    const outputTokens = usageMetadata.output_tokens || usageMetadata.completion_tokens || 0
    const totalTokens = usageMetadata.total_tokens || (inputTokens + outputTokens)

    // Extract cached token information (Anthropic-specific fields)
    let cacheReadInputTokens = usageMetadata.cache_read_input_tokens || 0
    cacheReadInputTokens = cacheReadInputTokens === 0 ? usageMetadata.input_token_details?.cache_read || 0 : cacheReadInputTokens
    let cacheCreationInputTokens = usageMetadata.cache_creation_input_tokens || 0
    cacheCreationInputTokens = cacheCreationInputTokens === 0 ? usageMetadata.input_token_details?.cache_creation || 0 : cacheCreationInputTokens

    // Update cumulative counts
    this.tokenUsage.totalInputTokens += inputTokens
    this.tokenUsage.totalOutputTokens += outputTokens
    this.tokenUsage.totalCacheReadTokens += cacheReadInputTokens
    this.tokenUsage.totalCacheCreationTokens += cacheCreationInputTokens
    this.tokenUsage.turnCount++

    remixAILogger.log(`[DeepAgent-Tokens]   Turn ${this.tokenUsage.turnCount} completed | run_id: ${event.run_id}`)
    remixAILogger.log(`[DeepAgent-Tokens]   Input (cache + no cache):  ${inputTokens} tokens `)
    remixAILogger.log(`[DeepAgent-Tokens]   Input (no cache):  ${inputTokens - cacheReadInputTokens} tokens`)
    remixAILogger.log(`[DeepAgent-Tokens]   Output: ${outputTokens} tokens`)
    remixAILogger.log(`[DeepAgent-Tokens]   Cache Read: ${cacheReadInputTokens} tokens`)
    remixAILogger.log(`[DeepAgent-Tokens]   Cache Creation: ${cacheCreationInputTokens} tokens`)
    remixAILogger.log(`[DeepAgent-Tokens]   Total:  ${totalTokens} tokens`)
    remixAILogger.log(`[DeepAgent-Tokens]   Cumulative: ${this.tokenUsage.totalInputTokens} in / ${this.tokenUsage.totalOutputTokens} out / ${this.tokenUsage.totalCacheReadTokens} cache-read / ${this.tokenUsage.totalCacheCreationTokens} cache-creation`)

    // Emit token usage event for UI tracking
    this.event.emit('onTokenUsage', {
      runId: event.run_id,
      inputTokens,
      outputTokens,
      totalTokens,
      cacheReadInputTokens,
      cacheCreationInputTokens,
      cumulativeInputTokens: this.tokenUsage.totalInputTokens,
      cumulativeOutputTokens: this.tokenUsage.totalOutputTokens,
      cumulativeCacheReadTokens: this.tokenUsage.totalCacheReadTokens,
      cumulativeCacheCreationTokens: this.tokenUsage.totalCacheCreationTokens,
      turnCount: this.tokenUsage.turnCount,
      timestamp: Date.now(),
      agentName: agent_name || 'main',
      isSubagent: is_subagent,
      threadId: this.getThreadId()
    })

    return flushed
  }

  private handleToolStart(event: any): string {
    this.setThinking(false)
    const toolName = event.name
    const toolInput = parseToolInput(event.data?.input)
    const toolUIString = resolveToolUIString(toolName, toolInput)
    remixAILogger.log('[StreamEventHandler] Tool call started:', toolName, toolInput, '| UI:', toolUIString)
    this.event.emit('onToolCall', { toolName, toolInput, toolUIString, status: 'start', threadId: this.getThreadId() })

    remixAILogger.log('[StreamEventHandler] Checking for todo updates in tool input...', toolInput.todos)
    if (toolName === 'write_todos' && toolInput?.todos) {
      const todos = toolInput.todos
      // Find the current todo being executed (first in_progress, or first pending if none in progress)
      let currentTodoIndex = todos.findIndex((t: any) => t.status === 'in_progress')
      if (currentTodoIndex === -1) {
        const allCompleted = todos.every((t: any) => t.status === 'completed')
        if (allCompleted) {
          currentTodoIndex = todos.length - 1
        } else {
          currentTodoIndex = todos.findIndex((t: any) => t.status === 'pending')
        }
      }

      const currentTodoContent = currentTodoIndex >= 0 ? (todos[currentTodoIndex]?.content || todos[currentTodoIndex]?.task) : undefined

      remixAILogger.log('[StreamEventHandler] Todo list updated:', todos, 'Current index:', currentTodoIndex, 'Current todo:', currentTodoContent)

      this.event.emit('onTodoUpdate', {
        todos: todos,
        currentTodoIndex: currentTodoIndex,
        timestamp: Date.now(),
        threadId: this.getThreadId()
      })
    }

    return ''
  }

  private handleToolEnd(event: any): string {
    const toolName = event.name
    remixAILogger.log('[StreamEventHandler] Tool call ended:', toolName)
    this.event.emit('onToolCall', { toolName, toolInput: {}, toolUIString: '', status: 'end', threadId: this.getThreadId() })
    return ''
  }

  getTokenUsage(): TokenUsageState {
    return { ...this.tokenUsage }
  }

  logTokenSummary(): void {
    if (this.tokenUsage.turnCount > 0) {
      remixAILogger.log(`[DeepAgent-Tokens] ═══════════════════════════════════════`)
      remixAILogger.log(`[DeepAgent-Tokens]   Request Complete - Token Summary`)
      remixAILogger.log(`[DeepAgent-Tokens]   Total Turns:   ${this.tokenUsage.turnCount}`)
      remixAILogger.log(`[DeepAgent-Tokens]   Total Input (cache + no cache):   ${this.tokenUsage.totalInputTokens} tokens`)
      remixAILogger.log(`[DeepAgent-Tokens]   Total Input (no cache):   ${this.tokenUsage.totalInputTokens - this.tokenUsage.totalCacheReadTokens} tokens`)
      remixAILogger.log(`[DeepAgent-Tokens]   Total Output:  ${this.tokenUsage.totalOutputTokens} tokens`)
      remixAILogger.log(`[DeepAgent-Tokens]   Cache Read:    ${this.tokenUsage.totalCacheReadTokens} tokens`)
      remixAILogger.log(`[DeepAgent-Tokens]   Cache Creation: ${this.tokenUsage.totalCacheCreationTokens} tokens`)
      remixAILogger.log(`[DeepAgent-Tokens]   Grand Total:   ${this.tokenUsage.totalInputTokens + this.tokenUsage.totalOutputTokens} tokens`)
      remixAILogger.log(`[DeepAgent-Tokens] ═══════════════════════════════════════`)
    }
  }
}
