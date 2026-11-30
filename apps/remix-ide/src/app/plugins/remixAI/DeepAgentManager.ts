import { remixAILogger, CONVERSATION_THREAD_PREFIX, DeepAgentInferencer, getBestAvailableModel } from '@remix/remix-ai-core'
import type { IRemixAIPlugin, ToolApprovalResponse } from './types'
import type { DeepAgentEventBridge } from './DeepAgentEventBridge'
import type { MCPServerManager } from './MCPServerManager'
import { ApiKeySettingsHelper } from './ApiKeySettingsHelper'

export interface DeepAgentManagerDeps {
  plugin: IRemixAIPlugin
  eventBridge: DeepAgentEventBridge
  mcpManager: MCPServerManager
  setupDeepAgentEventListeners: () => void
}

export class DeepAgentManager {
  private deps: DeepAgentManagerDeps
  private apiKeyHelper: ApiKeySettingsHelper
  // Tracks an in-flight reinitialize so any subsequent answer()/prompt()
  // dispatch can await the rebuilt inferencer instead of racing the
  // about-to-be-replaced one.
  private reinitPromise: Promise<void> | null = null
  // A background rebuild waiting for the current run to finish (see reinitialize).
  private deferredReinit: Promise<void> | null = null
  private enablePromise: Promise<void> | null = null
  private pendingHistoryMessages: Array<{ role: 'user' | 'assistant'; content: string }> | null = null
  // Set when building the agent failed, as opposed to the user turning it off.
  // A failed build clears deepAgentEnabled, and nothing used to turn it back
  // on, so one transient error (permissions blip, network) sent every later
  // turn to the remote route for the rest of the session.
  private buildFailed = false

  constructor(deps: DeepAgentManagerDeps) {
    this.deps = deps
    this.apiKeyHelper = new ApiKeySettingsHelper(deps.plugin)
  }

  /**
   * Resolves once any pending DeepAgent reinitialization (triggered by
   * cancelRequest / fallbackToProxy / MCP refresh) has finished. Call
   * before dispatching a new turn so the request never lands on the
   * about-to-be-replaced inferencer.
   */
  async awaitReady(): Promise<void> {
    if (this.deferredReinit) {
      try {
        await this.deferredReinit
      } catch { /* logged by reinitialize() */ }
    }
    if (this.reinitPromise) {
      try {
        await this.reinitPromise
      } catch {
        // reinitialize() already logs; swallow so callers can still
        // proceed (they will hit the deepAgentInferencer null-check
        // downstream).
      }
    }
  }

  markBuildFailed(): void {
    this.buildFailed = true
  }

  /**
   * Settle any pending rebuild, then retry a build that failed earlier.
   * Resolves to whether an agent is ready for the next turn.
   */
  async ensureReady(): Promise<boolean> {
    await this.awaitReady()
    const plugin = this.deps.plugin
    if (!plugin.deepAgentInferencer && this.buildFailed && plugin.remixMCPServer) {
      remixAILogger.log('[DeepAgentManager] ensureReady: retrying a failed DeepAgent build')
      try {
        await this.enable()
      } catch { /* logged by doEnable() */ }
    }
    return !!(plugin.deepAgentEnabled && plugin.deepAgentInferencer)
  }

  /**
   * For the Ollama provider, the DeepAgent picker only stores the generic
   * 'ollama' id.
   */
  private async resolveOllamaModelId(provider: string, modelId: string): Promise<string> {
    if (provider !== 'ollama') return modelId
    if (modelId && modelId !== 'ollama') return modelId
    const plugin = this.deps.plugin
    // Prefer the user's explicit Ollama sub-selector pick (or a previously
    // resolved one) over re-running auto-discovery on every reinit.
    const cached = (plugin as any).discoveredOllamaModel
    if (typeof cached === 'string' && cached.length > 0) {
      plugin.emit('ollamaModelDiscovered', cached)
      return cached
    }
    const best = await getBestAvailableModel()
    if (!best) return modelId
    ;(plugin as any).discoveredOllamaModel = best
    plugin.emit('ollamaModelDiscovered', best)
    remixAILogger.log(`[DeepAgentManager] Resolved Ollama model: ${best}`)
    return best
  }

  /**
   * Concurrent calls share one build. applyDefaultFromState() runs on every
   * assistantState change, so after login two calls could both see "no agent",
   * and the slower one (it waits for the MCP servers) replaced the agent the
   * first had already started a run on — orphaning its pending approvals.
   */
  async enable(): Promise<void> {
    if (!this.enablePromise) {
      this.enablePromise = this.doEnable().finally(() => { this.enablePromise = null })
    }
    return this.enablePromise
  }

  private async doEnable(): Promise<void> {
    const plugin = this.deps.plugin

    try {
      if (!plugin.remixMCPServer) {
        throw new Error('RemixMCPServer not initialized')
      }

      remixAILogger.log('[RemixAI Plugin] Enabling DeepAgent (API key handled by proxy)...')

      // Ensure MCP servers are fully ready before creating DeepAgent
      if (plugin.mcpInferencer) {
        await this.deps.mcpManager.waitForServersReady()
      }

      // An agent built and put to work while we waited is never swapped out
      // from under its run; reinitialize() rebuilds it once the run is done.
      if (plugin.deepAgentInferencer?.isRunning()) {
        remixAILogger.log('[DeepAgentManager] enable: an agent is already running — rebuilding after its run instead')
        return this.reinitialize()
      }

      // Create or reinitialize DeepAgentInferencer
      remixAILogger.log('[RemixAI Plugin] Using model for DeepAgent:', plugin.selectedModel.provider, plugin.selectedModelId)
      const userApiKeys = await this.apiKeyHelper.getUserApiKeysConfig()
      if (userApiKeys?.useOwnKeys) {
        remixAILogger.log('[RemixAI Plugin] Using user-provided API keys for DeepAgent')
      }
      const resolvedModelId = await this.resolveOllamaModelId(plugin.selectedModel.provider, plugin.selectedModelId)
      // Solcoder fallback disabled: DeepAgent errors surface to the user
      // instead of silently retrying against the remote (solcoder) path.
      const fallbackInferencer = null

      // Clean up old instance if it exists
      if (plugin.deepAgentInferencer && typeof plugin.deepAgentInferencer.cleanup === 'function') {
        plugin.deepAgentInferencer.cleanup()
      }

      plugin.deepAgentInferencer = new DeepAgentInferencer(
        plugin as any, // Cast to Plugin type
        plugin.remixMCPServer.tools,
        {
          memoryBackend: (localStorage.getItem('deepagent_memory_backend') as 'state' | 'store') || 'store',
          enableSubagents: true,
          enablePlanning: true,
          userApiKeys
        },
        fallbackInferencer,
        plugin.mcpInferencer,
        { provider: plugin.selectedModel.provider, modelId: resolvedModelId, routeProvider: plugin.selectedModel.routeProvider }
      )

      await plugin.deepAgentInferencer.initialize()

      // Set up event listeners (centralized method prevents duplicates)
      this.deps.eventBridge.resetSetup()
      this.deps.setupDeepAgentEventListeners()

      plugin.deepAgentEnabled = true
      this.buildFailed = false

      ;(plugin as any).traceDeepAgentLifecycle?.('manager.enable:success', 'DeepAgentInferencer constructed + initialized', {
        provider: plugin.selectedModel?.provider,
        modelId: plugin.selectedModelId
      })
      ;(plugin as any).publishRouteStatus?.()

      // Store settings
      localStorage.setItem('deepagent_enabled', 'true')

      remixAILogger.log('[RemixAI Plugin] DeepAgent enabled successfully')

      // Apply pending thread_id if setDeepAgentThread was called before init completed
      if (plugin.pendingDeepAgentThreadId) {
        plugin.deepAgentInferencer.setSessionThreadId(plugin.pendingDeepAgentThreadId)
        plugin.pendingDeepAgentThreadId = null
      }
    } catch (error) {
      remixAILogger.error('[RemixAI Plugin] Failed to enable DeepAgent:', error)
      plugin.deepAgentEnabled = false
      plugin.deepAgentInferencer = null
      this.buildFailed = true
      ;(plugin as any).traceDeepAgentLifecycle?.('manager.enable:failed', 'caught error inside DeepAgentManager.enable()', {
        errorMessage: (error as any)?.message,
        errorStack: ((error as any)?.stack || '').split('\n').slice(0, 8).join('\n')
      })
      ;(plugin as any).publishRouteStatus?.()
      throw error
    }
  }

  async disable(): Promise<void> {
    const plugin = this.deps.plugin
    remixAILogger.log('[RemixAI Plugin] Disabling DeepAgent...')

    if (plugin.deepAgentInferencer) {
      // Settle approvals while the bridge still relays, so their cards go too.
      plugin.deepAgentInferencer.cancelPendingApprovals()
      this.deps.eventBridge.teardownListeners(plugin.deepAgentInferencer)
      await plugin.deepAgentInferencer.close()
    }

    plugin.deepAgentEnabled = false
    plugin.deepAgentInferencer = null
    this.buildFailed = false

    ;(plugin as any).traceDeepAgentLifecycle?.('manager.disable', 'DeepAgentManager.disable() called', {})
    ;(plugin as any).publishRouteStatus?.()

    // Store settings
    localStorage.setItem('deepagent_enabled', 'false')

    remixAILogger.log('[RemixAI Plugin] DeepAgent disabled')
  }

  isEnabled(): boolean {
    return this.deps.plugin.deepAgentEnabled
  }

  /**
   * Set DeepAgent thread for an existing conversation.
   * Uses conversationId as part of thread_id so MemorySaver restores that conversation's context.
   * If DeepAgent is not yet initialized, stores the thread_id for later application.
   */
  setThread(conversationId: string): void {
    const plugin = this.deps.plugin
    const threadId = `${CONVERSATION_THREAD_PREFIX}${conversationId}`

    if (plugin.deepAgentInferencer) {
      plugin.deepAgentInferencer.setSessionThreadId(threadId)
      plugin.pendingDeepAgentThreadId = null
      remixAILogger.log('[DeepAgent-Thread] Plugin: thread set for conversation:', conversationId, '->', threadId)
    } else {
      // DeepAgent not yet initialized - store for later
      plugin.pendingDeepAgentThreadId = threadId
      remixAILogger.log('[DeepAgent-Thread] Plugin: thread PENDING (DeepAgent not ready):', conversationId, '->', threadId)
    }
  }

  respondToToolApproval(response: ToolApprovalResponse): void {
    const plugin = this.deps.plugin

    if (plugin.deepAgentInferencer) {
      plugin.deepAgentInferencer.getEventEmitter().emit('onToolApprovalResponse', response)
    }
  }

  async cancelRequest(historyMessages?: Array<{ role: 'user' | 'assistant'; content: string }>): Promise<void> {
    const plugin = this.deps.plugin

    if (plugin.deepAgentInferencer) {
      plugin.deepAgentInferencer.cancelRequest()
      // Stash history on the manager so doReinitialize() seeds it onto the
      // final inferencer regardless of how many rebuilds queue behind us.
      this.pendingHistoryMessages = historyMessages && historyMessages.length > 0 ? historyMessages : null
      // The run was just aborted but may still be unwinding — don't wait for it.
      await this.reinitialize({ force: true })
    }
  }

  async isUsingOwnApiKey(): Promise<boolean> {
    const plugin = this.deps.plugin
    // Keys belong to the transport, not the brand: a Claude row routed through
    // OpenRouter is unlocked by the OpenRouter key, not an Anthropic one. Same
    // resolution order ModelFactory uses.
    const currentProvider = plugin.selectedModel.routeProvider ?? plugin.selectedModel.provider
    return this.apiKeyHelper.isUsingOwnApiKeyForProvider(currentProvider)
  }

  async fallbackToProxy(): Promise<void> {
    const plugin = this.deps.plugin

    try {
      remixAILogger.log('[DeepAgentManager] Falling back to proxy server...')

      // Update setting to disable own keys via helper
      await this.apiKeyHelper.disableOwnApiKeys()

      // Emit event for UI update
      plugin.emit('apiKeyModeChanged', { usingOwnKey: false })

      // Reinitialize DeepAgent with proxy mode
      await this.reinitialize()

      remixAILogger.log('[DeepAgentManager] Successfully fell back to proxy server')
    } catch (error) {
      remixAILogger.error('[DeepAgentManager] Failed to fallback to proxy:', error)
      throw error
    }
  }

  /**
   * Reinitialize DeepAgent with current settings.
   *
   * Rebuilding closes the current inferencer, which kills its run and every
   * approval it is waiting on. Background triggers (API keys, MCP refresh,
   * auth) used to do that in the middle of an audit, so unless `force` is set
   * the rebuild waits for the run to finish. The next turn still gates on it
   * through awaitReady().
   */
  async reinitialize(options: { force?: boolean } = {}): Promise<void> {
    const inferencer = this.deps.plugin.deepAgentInferencer
    if (!options.force && inferencer?.isRunning()) {
      if (!this.deferredReinit) {
        remixAILogger.log('[DeepAgentManager] run in flight — deferring reinitialize until it finishes')
        this.deferredReinit = inferencer.whenIdle().then(() => {
          this.deferredReinit = null
          // A forced rebuild (Stop) may already have replaced it with one built from current settings.
          if (this.deps.plugin.deepAgentInferencer === inferencer) return this.reinitialize()
        })
      }
      // Callers that await (the MCP refresh) must not tear down what the
      // running agent still uses before the rebuild has happened.
      return this.deferredReinit
    }
    const run = (this.reinitPromise ?? Promise.resolve())
      .catch(() => {}) // never let a prior failure break the chain
      .then(() => this.doReinitialize())
    this.reinitPromise = run.finally(() => {
      if (this.reinitPromise === run) this.reinitPromise = null
    })
    return this.reinitPromise
  }

  private async doReinitialize(): Promise<void> {
    console.log('[DeepAgentManager] doReinitialize: starting reinitialization of DeepAgentInferencer')
    const plugin = this.deps.plugin
    const hasSelectedModel = !!(plugin.selectedModel && plugin.selectedModelId)

    ;(plugin as any).traceDeepAgentLifecycle?.('manager.reinitialize:enter', 'reinitialize() entered — evaluating prereqs', {
      hasRemixMCPServer: !!plugin.remixMCPServer,
      hasSelectedModel,
      willProceed: !!(plugin.remixMCPServer && hasSelectedModel)
    })

    if (plugin.remixMCPServer && hasSelectedModel) {
      try {
        remixAILogger.log('[RemixAI Plugin] Reinitializing DeepAgent after MCP server reset...')

        // Clean up old instance first
        if (plugin.deepAgentInferencer) {
          // Settle approvals while the bridge still relays, so their cards go too.
          plugin.deepAgentInferencer.cancelPendingApprovals()
          this.deps.eventBridge.teardownListeners(plugin.deepAgentInferencer)
          await plugin.deepAgentInferencer.close()
        }

        remixAILogger.log('[RemixAI Plugin] Using model for DeepAgent:', plugin.selectedModel.provider, plugin.selectedModelId)
        const userApiKeys = await this.apiKeyHelper.getUserApiKeysConfig()
        if (userApiKeys?.useOwnKeys) {
          remixAILogger.log('[RemixAI Plugin] Using user-provided API keys for DeepAgent (reinitialize)')
        }
        const resolvedModelId = await this.resolveOllamaModelId(plugin.selectedModel.provider, plugin.selectedModelId)
        // Solcoder fallback disabled: DeepAgent errors surface to the user
        // instead of silently retrying against the remote (solcoder) path.
        const fallbackInferencer = null

        // Clean up old instance if it exists
        if (plugin.deepAgentInferencer && typeof plugin.deepAgentInferencer.cleanup === 'function') {
          plugin.deepAgentInferencer.cleanup()
        }

        plugin.deepAgentInferencer = new DeepAgentInferencer(
          plugin as any, // Cast to Plugin type
          plugin.remixMCPServer.tools,
          {
            memoryBackend: (localStorage.getItem('deepagent_memory_backend') as 'state' | 'store') || 'store',
            enableSubagents: true,
            enablePlanning: true,
            userApiKeys
          },
          fallbackInferencer,
          plugin.mcpInferencer,
          { provider: plugin.selectedModel.provider, modelId: resolvedModelId, routeProvider: plugin.selectedModel.routeProvider }
        )
        await plugin.deepAgentInferencer.initialize()
        plugin.deepAgentEnabled = true
        this.buildFailed = false

        ;(plugin as any).traceDeepAgentLifecycle?.('manager.reinitialize:success', 'DeepAgent reinitialized', {
          provider: plugin.selectedModel?.provider,
          modelId: plugin.selectedModelId
        })
        ;(plugin as any).publishRouteStatus?.()

        // Set up event listeners (reset flag first)
        this.deps.eventBridge.resetSetup()
        this.deps.setupDeepAgentEventListeners()

        if (plugin.pendingDeepAgentThreadId) {
          plugin.deepAgentInferencer.setSessionThreadId(plugin.pendingDeepAgentThreadId)
          plugin.pendingDeepAgentThreadId = null
        }

        // Seed any history stashed by cancelRequest onto the final inferencer.
        if (this.pendingHistoryMessages && this.pendingHistoryMessages.length > 0) {
          plugin.deepAgentInferencer.setPendingHistoryMessages(this.pendingHistoryMessages)
          remixAILogger.log('[DeepAgentManager] doReinitialize: seeded pending history messages on new inferencer', this.pendingHistoryMessages.length)
          this.pendingHistoryMessages = null
        }

        remixAILogger.log('[RemixAI Plugin] DeepAgent reinitialized successfully')
      } catch (error) {
        remixAILogger.error('[RemixAI Plugin] Failed to reinitialize DeepAgent:', error)
        console.error('[DeepAgentManager] doReinitialize: caught error', error)
        plugin.deepAgentEnabled = false
        plugin.deepAgentInferencer = null
        this.buildFailed = true
        ;(plugin as any).traceDeepAgentLifecycle?.('manager.reinitialize:failed', 'caught error inside DeepAgentManager.reinitialize()', {
          errorMessage: (error as any)?.message,
          errorStack: ((error as any)?.stack || '').split('\n').slice(0, 8).join('\n')
        })
        ;(plugin as any).publishRouteStatus?.()
      }
    }
  }
}
