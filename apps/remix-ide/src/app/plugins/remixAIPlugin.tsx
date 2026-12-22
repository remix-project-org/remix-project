import * as packageJson from '../../../../../package.json'
import { Plugin } from '@remixproject/engine';
import { trackMatomoEvent, Features, ChatPromptMetadata } from '@remix-api'
import { remixAILogger, isRemixAILoggingEnabled, getDriftStats, resetDriftStats, getBaselines, getModelCallStats, RemoteInferencer, IRemoteModel, IParams, GenerationParams, AssistantParams, CodeExplainAgent, SecurityAgent, CompletionParams, OllamaInferencer } from '@remix/remix-ai-core';
import { CodeCompletionAgent, ContractAgent, workspaceAgent, IContextType, mcpDefaultServersConfig, mcpBasicServersConfig, mcpWebSearchServersConfig } from '@remix/remix-ai-core';
import { MCPInferencer, DeepAgentInferencer, onApiKeysChange, DeepAgentErrorType } from '@remix/remix-ai-core';
import { IMCPServer, IMCPConnectionStatus } from '@remix/remix-ai-core';
import { RemixMCPServer, createRemixMCPServer } from '@remix/remix-ai-core';
import { AIModel, isBedrockModel, BEDROCK_API_KEY_SETTING } from '@remix/remix-ai-core';
import { aiErrorFromException, parseAIErrorEnvelope, isInsufficientCreditsError, isProviderRefusal, type AIError } from '@remix/remix-ai-core';
import { runLightSecurityCheck, LIGHT_SECURITY_CHECK_DEFAULT_MODEL, type LightSecurityCheckOutcome, type LightSecurityCheckMode } from '@remix/remix-ai-core';
import { AUDIT_MAX_MATCHES, buildAuditMatchSchema, buildAuditMatchPrompt, filterAuditMatches, parseLooseJson, AUDIT_CATEGORY_MATCH_PROMPT } from '@remix/remix-ai-core';
import type { AuditMatchRequest, AuditMatchResult } from '@remix/remix-ai-core';
import { runChecklistAudit, loadChecklistAuditJob, jobKey, auditPasses, OPEN_ENDED_PASS, runFolder, reportPath, summaryPath, HARNESS_ACTION_PREFIX, ContractSkeletonExtractor, runSlitherScan, AUDIT_PASS_PROMPT, AUDIT_SUMMARY_PROMPT, AUDIT_AUDIENCE_PROMPT } from '@remix/remix-ai-core';
import type { ChecklistAuditJob, ChecklistAuditResult } from '@remix/remix-ai-core';
import { AUDIT_REPORT_AUDIENCES, auditMessageId } from '@remix/remix-ai-core/audit-taxonomy';
import { isDependencyPath } from '@remix/remix-ai-core/slither';
import axios from 'axios';
import { endpointUrls } from "@remix-endpoints-helper"
import { Registry } from '@remix-project/remix-lib'
import { DeepAgentEventBridge, MCPServerManager, PermissionChecker, ModelManager, DeepAgentManager, ChatRequestBuffer, ApiKeySettingsHelper } from './remixAI'

const profile = {
  name: 'remixAI',
  displayName: 'RemixAI',
  methods: ['code_generation', 'code_completion', 'setContextFiles', 'basic_prompt',
    "answer", "code_explaining", "generateWorkspace", "fixWorspaceErrors",
    "code_insertion", "error_explaining", "vulnerability_check", 'light_security_check', 'generate',
    "initialize", 'chatPipe', 'ProcessChatRequestBuffer', 'isChatRequestPending',
    'resetChatRequestBuffer', 'setAssistantThrId',
    'getAssistantThrId', 'getAssistantProvider', 'setAssistantProvider', 'setModel', 'setOllamaModel',
    'getSelectedModel', 'getModelAccess', 'getOllamaModels',
    'addMCPServer', 'removeMCPServer', 'getMCPConnectionStatus', 'getMCPResources', 'getMCPTools', 'executeMCPTool',
    'enableMCPEnhancement', 'disableMCPEnhancement', 'isMCPEnabled', 'getIMCPServers',
    'enableDeepAgent', 'disableDeepAgent', 'isDeepAgentEnabled',
    'setDeepAgentThread',
    'respondToToolApproval',
    'clearCaches', 'cancelRequest',
    'getAllowedModels', 'setModelAccess',
    'isUsingOwnApiKey', 'getApiKeyStatus', 'fallbackToProxy',
    'getRouteStatus', 'audit_category_match', 'run_checklist_audit', 'start_checklist_audit', 'checklistAuditAction', 'getCompletionStatus'
  ],
  events: [
    'modelChanged',
    'chatMessageSent', 'chatPipeRequested',
    'codeExplainRequested', 'errorExplainRequested', 'vulnerabilityCheckRequested',
    'codeCompletionUsed', 'completionStatusChanged', 'workspaceGenerated',
    'mcpEnabled', 'mcpDisabled', 'mcpServersLoaded',
    'apiKeyModeChanged', 'onApiKeyError',
    'routeStatusChanged',
    // DeepAgent streaming events
    'onStreamResult', 'onStreamComplete', 'onThinking',
    'onToolCall', 'onSubagentStart', 'onSubagentComplete',
    'onTaskStart', 'onTaskComplete', 'onTodoUpdate',
    'onTodoError', 'onAgentError', 'onApiError',
    'onToolApprovalRequired', 'onToolApprovalCancelled', 'ollamaModelDiscovered',
    'aiScreenshotCaptured', 'onAIFileChanged',
    'onInactivityTimeout', 'onModelUsed',
    'onStreamReplace', 'onModelDegraded', 'onTokenUsage',
    'requestCancelled'
  ],
  icon: 'assets/img/remix-logo-blue.png',
  description: 'RemixAI provides AI services to Remix Web3.',
  kind: '',
  location: 'none',
  documentation: 'https://remix-ide.readthedocs.io/en/latest/ai.html',
  version: packageJson.version,
  maintainedBy: 'Remix'
}

/** Why inline completion is not running right now; null means it is. */
export type CompletionBlockReason = 'auth-required' | 'insufficient-credits' | 'email-unverified' | 'feature-required'

/** After a credits/plan refusal, stop hitting /ai/completion on every keystroke and only probe again after this. */
const COMPLETION_BLOCK_RETRY_MS = 5 * 60_000

// add Plugin<any, CustomRemixApi>
export class RemixAIPlugin extends Plugin {
  aiIsActivated:boolean = false
  remoteInferencer:RemoteInferencer | OllamaInferencer | MCPInferencer = null
  isInferencing: boolean = false
  chatRequestBuffer: ChatRequestBuffer<any> = null
  codeExpAgent: CodeExplainAgent | null = null
  securityAgent: SecurityAgent | null = null
  contractor: ContractAgent | null = null
  workspaceAgent: workspaceAgent | null = null
  modelAccess: any
  // Model selection is API-driven — sourced from /permissions via the
  // assistantState plugin. Starts null; the activation hook subscribes
  // to `assistantState.stateChanged` and populates with the row flagged
  // `is_default: true`. Never substitute a literal model id here.
  selectedModel: AIModel | null = null
  selectedModelId: string = ''
  assistantThreadId: string = ''
  useRemoteInferencer:boolean = true
  completionAgent: CodeCompletionAgent | null = null
  mcpServers: IMCPServer[] = []
  mcpInferencer: MCPInferencer | null = null
  mcpEnabled: boolean = false
  remixMCPServer: RemixMCPServer | null = null
  deepAgentInferencer: DeepAgentInferencer | null = null

  /**
   * Bound bearer-token provider for MCPInferencer / MCPClient. Returns
   * the user's current JWT (refreshed on every call) or null when the
   * user is anonymous. We pass the bound function — not the raw
   * `this.call` — so MCPClient stays plugin-engine-agnostic.
   */
  public readonly getMcpAuthToken = async (): Promise<string | null> => {
    try {
      const token = await this.call('auth' as any, 'getToken')
      return typeof token === 'string' && token.length > 0 ? token : null
    } catch {
      return null
    }
  }
  deepAgentEnabled: boolean = false
  private pendingDeepAgentThreadId: string | null = null
  private completionBlock: CompletionBlockReason | null = null
  private completionBlockedUntil = 0

  // Extracted helper modules
  private eventBridge: DeepAgentEventBridge
  private mcpManager: MCPServerManager
  private permissionChecker: PermissionChecker
  private modelManager: ModelManager
  private deepAgentManager: DeepAgentManager

  constructor() {
    super(profile)
    this.eventBridge = new DeepAgentEventBridge()
    this.mcpManager = new MCPServerManager(this as any)
    this.permissionChecker = new PermissionChecker(this as any)
    this.deepAgentEnabled = true

    this.modelManager = new ModelManager({
      plugin: this as any,
      eventBridge: this.eventBridge,
      setupDeepAgentEventListeners: () => this.setupDeepAgentEventListeners()
    })
    this.deepAgentManager = new DeepAgentManager({
      plugin: this as any,
      eventBridge: this.eventBridge,
      mcpManager: this.mcpManager,
      setupDeepAgentEventListeners: () => this.setupDeepAgentEventListeners()
    })
    // Set up MCP manager deps after all managers are created
    this.mcpManager.setDeps({
      plugin: this as any,
      permissionChecker: this.permissionChecker,
      setModel: (modelId: string, provider?: string) => this.modelManager.setModel(modelId, [], provider),
      reinitializeDeepAgent: () => this.deepAgentManager.reinitialize()
    })

    // Listen for API key settings changes and reinitialize DeepAgent
    onApiKeysChange(() => {
      remixAILogger.log('[RemixAI Plugin] API keys changed, reinitializing DeepAgent...')
      if (this.deepAgentEnabled) {
        this.deepAgentManager.reinitialize()
      }
    })
  }

  private setupDeepAgentEventListeners() {
    if (!this.deepAgentInferencer) return
    this.eventBridge.setupListeners(this.deepAgentInferencer, this as any)
  }

  /**
   * Single source of truth for diagnosing "why did this request go to
    * solcoder/remote?". Emits a tagged debug log group with every prereq
   * we evaluate in the routing decision plus the current lifecycle
   * state for DeepAgent / MCP / model selection.
   *
   * NOTE: investigation only — does not change behavior.
   */
  public traceRouteDecision(stage: string, extra: Record<string, any> = {}): void {
    try {
      const card = {
        stage,
        timestamp: new Date().toISOString(),
        chosenRoute:
          this.mcpEnabled && !!this.mcpInferencer
            ? 'mcp'
            : (this.deepAgentEnabled && !!this.deepAgentInferencer ? 'deepagent' : 'remote'),
        mcp: {
          mcpEnabled: this.mcpEnabled,
          hasMcpInferencer: !!this.mcpInferencer,
          mcpServersCount: this.mcpServers?.length ?? 0,
          hasRemixMCPServer: !!this.remixMCPServer
        },
        deepAgent: {
          deepAgentEnabled: this.deepAgentEnabled,
          hasDeepAgentInferencer: !!this.deepAgentInferencer,
          pendingThreadId: this.pendingDeepAgentThreadId
        },
        model: {
          selectedModelId: this.selectedModelId,
          selectedProvider: this.selectedModel?.provider ?? null,
          requiredFeature: this.selectedModel?.requiredFeature ?? null,
          available: this.selectedModel?.available ?? null
        },
        remote: {
          hasRemoteInferencer: !!this.remoteInferencer
        },
        extra
      }
      remixAILogger.group(`[route-trace][${stage}] chosen=${card.chosenRoute}`)
      remixAILogger.log(card)
      if (card.chosenRoute === 'remote') {
        // Make the fallback impossible to miss — also dump a stack
        // snippet so we can see who is calling us.
        remixAILogger.warn('[route-trace][SOLCODER-FALLBACK] DeepAgent/MCP unavailable, falling back to remote (solcoder).')
        remixAILogger.warn('[route-trace][SOLCODER-FALLBACK] reason flags:', {
          mcpEnabledButNoInferencer: this.mcpEnabled && !this.mcpInferencer,
          deepAgentEnabledButNoInferencer: this.deepAgentEnabled && !this.deepAgentInferencer,
          deepAgentDisabled: !this.deepAgentEnabled,
          mcpDisabled: !this.mcpEnabled
        })
        try { throw new Error('route-trace stack') } catch (e: any) {
          remixAILogger.warn('[route-trace][SOLCODER-FALLBACK] stack:\n' + (e?.stack || '').split('\n').slice(0, 12).join('\n'))
        }
      }
      remixAILogger.groupEnd()
    } catch { /* logging must never throw */ }
  }

  /**
   * Tag every transition that toggles DeepAgent on/off so we can
   * reconstruct, from the console, why a later request fell back to
   * solcoder. `reason` is a short label, `extra` should include the
   * key state values (selectedModel, hasRemixMCPServer, error).
   */
  public traceDeepAgentLifecycle(event: string, reason: string, extra: Record<string, any> = {}): void {
    try {
      remixAILogger.log('[deepagent-lifecycle]', {
        event,
        reason,
        deepAgentEnabled: this.deepAgentEnabled,
        hasDeepAgentInferencer: !!this.deepAgentInferencer,
        selectedModelId: this.selectedModelId,
        selectedProvider: this.selectedModel?.provider ?? null,
        hasRemixMCPServer: !!this.remixMCPServer,
        hasMcpInferencer: !!this.mcpInferencer,
        mcpEnabled: this.mcpEnabled,
        timestamp: new Date().toISOString(),
        extra
      })
    } catch { /* logging must never throw */ }
  }

  // ─── Route status (UI readiness signal) ─────────────────────────────
  // The UI shows a small badge / disables input based on this. It is
  // recomputed whenever the underlying state changes; `publishRouteStatus`
  // is called from every code path that mutates a relevant field.
  private _lastRouteStatus: string | null = null

  /**
   * Compute the current chat route status for the UI:
   *  - 'initializing': prereqs are still settling (no selectedModel yet, or
   *    DeepAgent is enabled but its inferencer hasn't been built yet).
   *  - 'agent'       : DeepAgent path is live (subagents + tools).
   *  - 'tools'       : MCP-only path is live (tools, no subagents).
   *  - 'chat'        : plain remote/ollama path (no tools, no subagents).
   */
  public getRouteStatus(): {
    route: 'initializing' | 'agent' | 'tools' | 'chat'
    ready: boolean
    details: Record<string, any>
    } {
    const hasModel = !!(this.selectedModel && this.selectedModelId)
    const hasDeepAgent = !!(this.deepAgentEnabled && this.deepAgentInferencer)
    const hasMcp = !!(this.mcpEnabled && this.mcpInferencer)
    // DeepAgent prereqs known to the plugin: model + remixMCPServer + flag.
    // If the flag is on and we have the prereqs but the inferencer isn't
    // built yet, treat the route as "initializing" instead of falling back
    // to 'chat' — this is the window where the UI should hold the user back.
    const deepAgentSettling = this.deepAgentEnabled && !!this.remixMCPServer && hasModel && !this.deepAgentInferencer
    let route: 'initializing' | 'agent' | 'tools' | 'chat'
    if (!hasModel || deepAgentSettling) {
      route = 'initializing'
    } else if (hasDeepAgent) {
      route = 'agent'
    } else if (hasMcp) {
      route = 'tools'
    } else {
      route = 'chat'
    }
    return {
      route,
      ready: route !== 'initializing',
      details: {
        deepAgentEnabled: this.deepAgentEnabled,
        hasDeepAgentInferencer: !!this.deepAgentInferencer,
        mcpEnabled: this.mcpEnabled,
        hasMcpInferencer: !!this.mcpInferencer,
        hasRemixMCPServer: !!this.remixMCPServer,
        selectedModelId: this.selectedModelId,
        selectedProvider: this.selectedModel?.provider ?? null
      }
    }
  }

  /**
   * Recompute the route status and emit `routeStatusChanged` if it changed.
   * Safe to call from any lifecycle hook; no-op if status is unchanged.
   */
  public publishRouteStatus(): void {
    try {
      const status = this.getRouteStatus()
      const key = `${status.route}|${status.ready}`
      if (key !== this._lastRouteStatus) {
        this._lastRouteStatus = key
        this.emit('routeStatusChanged', status)
      }
    } catch { /* never throw */ }
  }

  private async getLocalizedMessage(key: string): Promise<string> {
    try {
      const locale = await this.call('locale', 'currentLocale')
      return locale.messages[key] || key
    } catch (error) {
      remixAILogger.warn('Failed to get localized message for key:', key, error)
      return key
    }
  }

  public getAllowedModels(): string[] {
    if (this.modelAccess) {
      return this.modelAccess.allowedModels
    }
    return []
  }

  public setModelAccess(modelAccess: any): void {
    this.modelAccess = modelAccess
  }

  async onActivation(): Promise<void> {
    // DevTools handle on the drift / model telemetry, debug sessions only.
    if (isRemixAILoggingEnabled() && typeof window !== 'undefined') {
      (window as any).__remixAI = { getDriftStats, resetDriftStats, getBaselines, getModelCallStats }
    }
    const { hasBasicMcp, hasWebSearch } = await this.checkMCPAccess()
    let mcpPermissionSyncInFlight = false

    // Resolve the initial model from /permissions — NO client-side defaults
    // and NO beta-user hardcode. The backend's `is_default: true` row wins.
    // If permissions haven't loaded yet, subscribe and wait; downstream
    // calls (DeepAgent enable, completion, etc.) all gate on `selectedModel`.
    const applyDefaultFromState = async (): Promise<void> => {
      try {
        const def: AIModel | null = await this.call('assistantState' as any, 'getDefaultModel')
        // The anonymous placeholder (id: '__signin__') is marked
        // `available: false` — it exists only so the picker can render a
        // "Sign in" row. The plugin must NEVER commit to it; otherwise
        // we end up sending `model: "__signin__"` to the backend.
        if (!def || !def.id || def.available === false) {
          remixAILogger.log('[RemixAI Plugin] /permissions has no usable default model yet — waiting for stateChanged', { id: def?.id, available: def?.available })
          return
        }
        // Bedrock is BYOK-only: without the user's own bearer token there is no
        if (isBedrockModel(def)) {
          let bedrockKey: any = ''
          try {
            bedrockKey = await this.call('settings' as any, 'get', `settings/${BEDROCK_API_KEY_SETTING}`)
          } catch { /* settings unavailable — treat as no key */ }
          if (!(bedrockKey && String(bedrockKey).trim())) {
            remixAILogger.log('[RemixAI Plugin] Skipping Bedrock default model — BYOK-only and no key stored', { id: def.id })
            return
          }
        }
        // Re-apply when:
        //   - we don't have a selection yet, OR
        //   - the current selection is the anonymous placeholder / an
        //     unavailable row (e.g. permissions just flipped from anon
        //     → authed and we still hold '__signin__').
        // Don't clobber a real user pick.
        const currentIsUsable = !!this.selectedModel && this.selectedModel.available !== false
        if (this.selectedModelId && currentIsUsable) {
          return
        }
        remixAILogger.log('[RemixAI Plugin] Initial/refreshed default model from /permissions:', def.provider, def.id)
        this.selectedModel = def
        this.selectedModelId = def.id
        this.emit('modelChanged', def.id)
        // Push the new selection through the standard setModel flow so
        // GenerationParams/CompletionParams pick up the provider+model
        // and DeepAgent (if enabled) reinitialises.
        try {
          await this.setModel(def.id, def.provider)
        } catch (e) {
          remixAILogger.warn('[RemixAI Plugin] setModel failed during initial /permissions resolution', e)
        }
        // If DeepAgent is intended-on but wasn't initialised at startup
        // because selectedModel was null, do it now.
        if (this.deepAgentEnabled && !this.deepAgentInferencer && this.remixMCPServer) {
          try {
            await this.deepAgentManager.enable()
          } catch (e) {
            remixAILogger.warn('[RemixAI Plugin] deferred DeepAgent enable failed', e)
          }
        }
      } catch (e) {
        remixAILogger.warn('[RemixAI Plugin] assistantState.getDefaultModel failed', e)
      }
    }

    // Auth can flip before /permissions has fully hydrated in assistantState.
    // When that happens, refreshMCPServersOnAuthChange() may run with a stale
    // snapshot and keep the default-only server set. Re-run the MCP refresh
    // once permissions are definitively ready so mcp:basicExternal is applied
    // without requiring a hard reload.
    const syncMcpServersFromReadyPermissions = async (snap?: any): Promise<void> => {
      if (mcpPermissionSyncInFlight) return

      const permissionsState = snap?.permissionsState
      const isAuthenticated = !!snap?.isAuthenticated

      // Only run once the permissions payload is ready for an authenticated user.
      if (!isAuthenticated || permissionsState !== 'ready') return

      mcpPermissionSyncInFlight = true
      try {
        await this.refreshMCPServersOnAuthChange({ isAuthenticated: true })
      } catch (e) {
        remixAILogger.warn('[RemixAI Plugin] MCP sync from ready permissions failed', e)
      } finally {
        mcpPermissionSyncInFlight = false
      }
    }

    await applyDefaultFromState()
    this.on('assistantState' as any, 'stateChanged', (snap: any) => {
      void applyDefaultFromState()
      void syncMcpServersFromReadyPermissions(snap)
      if (this.completionBlock === 'email-unverified' && snap?.gateReason !== 'email-unverified') this.setCompletionBlock(null)
    })

    // A top-up (or monthly refill) lifts the completion credit block right away
    // instead of waiting for the retry window.
    this.on('auth' as any, 'creditsUpdated', (credits: any) => {
      const balance = typeof credits?.balance === 'number' ? credits.balance : 0
      if (this.completionBlock === 'insufficient-credits' && balance > 0) this.setCompletionBlock(null)
    })

    // Listen for tool-approval responses forwarded by the assistant UI as engine events.
    // The UI cannot use plugin.call() here because remixAI's request queue is busy with
    // the in-flight answer() call that is awaiting this very approval.
    this.on('remixaiassistant' as any, 'toolApprovalResponse', (response: { requestId: string; approved: boolean; modifiedArgs?: Record<string, any>; timedOut?: boolean }) => {
      this.deepAgentManager.respondToToolApproval(response)
    })

    // Listen for Stop requests forwarded by the assistant UI as engine events.
    // Same reason as toolApprovalResponse above: the UI cannot use plugin.call()
    // because remixAI's request queue is busy with the in-flight answer() call.
    // We deliberately do NOT await cancelRequest() here — the synchronous abort
    // inside it (currentAbortController.abort()) runs immediately during event
    // dispatch, which lets the queued answer() unwind and drain the queue; the
    // subsequent reinitialize() runs detached and the next turn gates on
    // DeepAgentManager.awaitReady().
    this.on('remixaiassistant' as any, 'stopRequested', (historyMessages?: Array<{ role: 'user' | 'assistant'; content: string }>) => {
      void this.cancelRequest(historyMessages)
    })
    // The chat's Stop while an audit runs: cancel the run's model calls.
    this.on('remixaiassistant' as any, 'harnessStopRequested', () => {
      this.auditAborts.forEach(controller => controller.abort())
    })

    await this.initialize()
    this.completionAgent = new CodeCompletionAgent(this)
    this.securityAgent = new SecurityAgent(this)
    this.codeExpAgent = new CodeExplainAgent(this)
    this.contractor = ContractAgent.getInstance(this)
    this.workspaceAgent = workspaceAgent.getInstance(this)

    // Web Search MUST be gated on `mcp:web-search` — see PermissionChecker.
    // Including it unconditionally fires an anonymous request to /web-search
    // and the gateway returns 401, polluting the console and flagging the
    // session. The post-login `refreshMCPServersOnAuthChange` flow re-adds it
    // once permissions hydrate.
    this.mcpServers = [
      ...mcpDefaultServersConfig.defaultServers,
      ...(hasBasicMcp ? mcpBasicServersConfig.defaultServers : []),
      ...(hasWebSearch ? mcpWebSearchServersConfig.defaultServers : [])
    ]

    // Initialize MCP inferencer if we have servers and remixMCPServer exists
    if (this.mcpServers.length > 0 && this.remixMCPServer) {
      this.mcpInferencer = new MCPInferencer(this.mcpServers, undefined, undefined, this.remixMCPServer, this.remoteInferencer, this.getMcpAuthToken);
      this.mcpInferencer.event.on('mcpServerConnected', (serverName: string) => {
        remixAILogger.log(`[RemixAI Plugin] MCP server connected: ${serverName}`);
      });
      this.mcpInferencer.event.on('mcpServerError', (serverName: string, error: Error) => {
        remixAILogger.error(`[RemixAI Plugin] MCP server error (${serverName}):`, error);
      });

      // Connect to enabled servers for status tracking
      const enabledServers = this.mcpServers.filter((s: IMCPServer) => s.enabled);
      if (enabledServers.length > 0) {
        const waitPromise = this.waitForMCPServersReady();
        await this.mcpInferencer.connectAllServers();
        remixAILogger.log('[RemixAI Plugin] connectAllServers() completed, now waiting for all servers to fully connect...');

        // Wait for all connection events to be received
        await waitPromise;
        remixAILogger.log('[RemixAI Plugin] All MCP servers fully connected');
        this.emit('mcpServersLoaded');
      }
    }

    // Listen to auth state changes to refresh MCP servers based on user permissions
    this.on('auth', 'authStateChanged', async (authState: any) => {
      // New account / new entitlements — re-evaluate completion from scratch.
      this.setCompletionBlock(null)
      await this.refreshMCPServersOnAuthChange(authState);
    });

    const allTools = await this.mcpInferencer?.getAllTools();
    remixAILogger.log('[RemixAI Plugin] MCP tools available after wait:', allTools);

    this.traceDeepAgentLifecycle('onActivation:preInitCheck', 'evaluating prereqs before constructing DeepAgentInferencer', {
      deepAgentEnabled: this.deepAgentEnabled,
      hasRemixMCPServer: !!this.remixMCPServer,
      hasSelectedModel: !!this.selectedModel,
      selectedModelId: this.selectedModelId,
      willInitialize: !!(this.deepAgentEnabled && this.remixMCPServer && this.selectedModel && this.selectedModelId)
    })
    if (this.deepAgentEnabled && this.remixMCPServer && this.selectedModel && this.selectedModelId) {
      try {
        remixAILogger.log('[RemixAI Plugin] Initializing DeepAgent with mcpInferencer:', !!this.mcpInferencer);
        remixAILogger.log('[RemixAI Plugin] Using model for DeepAgent:', this.selectedModel.provider, this.selectedModelId);

        // Read user API keys from settings using helper
        const apiKeyHelper = new ApiKeySettingsHelper(this)
        const userApiKeys = await apiKeyHelper.getUserApiKeysConfig()
        if (userApiKeys?.useOwnKeys) {
          remixAILogger.log('[RemixAI Plugin] Using user-provided API keys for DeepAgent')
        }

        // Solcoder fallback disabled: DeepAgent errors surface to the user
        // instead of silently retrying against the remote (solcoder) path.
        const fallbackInferencer = null

        // Clean up old instance if it exists
        if (this.deepAgentInferencer && typeof this.deepAgentInferencer.cleanup === 'function') {
          this.deepAgentInferencer.cleanup()
        }

        this.deepAgentInferencer = new DeepAgentInferencer(
          this,
          this.remixMCPServer.tools,
          {
            memoryBackend: (localStorage.getItem('deepagent_memory_backend') as 'state' | 'store') || 'store',
            enableSubagents: true,
            enablePlanning: true,
            userApiKeys
          },
          fallbackInferencer,
          this.mcpInferencer, // Pass MCPInferencer to gather external MCP client tools
          // routeProvider must travel with the selection: branded rows (Claude
          // via OpenRouter, etc.) carry the vendor as `provider` and the actual
          // transport as `routeProvider`, which is what ModelFactory dials.
          { provider: this.selectedModel.provider, modelId: this.selectedModelId, routeProvider: this.selectedModel.routeProvider } // Pass selected model
        )
        await this.deepAgentInferencer.initialize()
        // Set up DeepAgent event listeners for streaming (once only)
        this.setupDeepAgentEventListeners();

        // Push allowed models directly to avoid re-entrant deadlock
        ;(this.deepAgentInferencer as any).setAllowedModels(this.getAllowedModels() || [])

        remixAILogger.log('[RemixAI Plugin] DeepAgent initialized successfully')

        // Apply pending thread_id if setDeepAgentThread was called before init completed
        if (this.pendingDeepAgentThreadId) {
          this.deepAgentInferencer.setSessionThreadId(this.pendingDeepAgentThreadId)
          this.pendingDeepAgentThreadId = null
        }
      } catch (error) {
        remixAILogger.error('[RemixAI Plugin] Failed to initialize DeepAgent:', error)
        this.deepAgentEnabled = false
        this.deepAgentInferencer = null
        this.deepAgentManager.markBuildFailed()
        this.traceDeepAgentLifecycle('onActivation:initFailed', 'caught error during DeepAgentInferencer construction/initialize', {
          errorMessage: (error as any)?.message,
          errorStack: ((error as any)?.stack || '').split('\n').slice(0, 8).join('\n')
        })
      }
    } else {
      this.traceDeepAgentLifecycle('onActivation:initSkipped', 'prereqs missing — DeepAgent not constructed at activation', {
        deepAgentEnabled: this.deepAgentEnabled,
        hasRemixMCPServer: !!this.remixMCPServer,
        hasSelectedModel: !!this.selectedModel,
        selectedModelId: this.selectedModelId
      })
    }
    this.publishRouteStatus()
  }

  async initialize(remoteModel?:IRemoteModel){
    this.remoteInferencer = new RemoteInferencer(remoteModel?.apiUrl, remoteModel?.completionUrl)
    this.remoteInferencer.event.on('onInference', () => {
      this.isInferencing = true
    })
    this.remoteInferencer.event.on('onInferenceDone', () => {
      this.isInferencing = false
    })
    // The chat/completion path classifies its own failures. Only the agent
    // path was wired to react to them, so an unusable model picked up here
    // stayed selected and failed every following prompt too.
    this.remoteInferencer.event.on('onApiError', (data: any) => {
      this.emit('onApiError', data)
      if (data?.type === DeepAgentErrorType.TOOL_USE_UNSUPPORTED) {
        void this.handleUnsupportedModel(data?.originalError)
      }
    })

    // Only push the model to the inference layer once /permissions has
    // resolved one. Without an id the picker is empty and downstream
    // setModel would throw — we let the assistantState subscription do it.
    if (this.selectedModelId) {
      await this.setModel(this.selectedModelId, this.selectedModel?.provider)
    } else {
      remixAILogger.log('[RemixAI Plugin] initialize: no selectedModelId yet, deferring setModel until /permissions loads')
    }

    this.aiIsActivated = true

    this.on('blockchain', 'transactionExecuted', async () => {
      this.clearCaches()
    })
    this.on('web3Provider', 'transactionBroadcasted', (txhash) => {
      this.clearCaches()
    });

    (window as any).getRemixAIPlugin = this

    // initialize the remix MCP server
    this.remixMCPServer = await createRemixMCPServer(this)

    return true
  }

  /**
   * Wrap an AI inferencer call with the assistant-state lifecycle:
   *   - `requireReady({feature})` — opens planManager with the right reason
   *      when the user is anonymous, unverified, feature-gated or in cooldown.
   *      Returns `null` from the AI method when the gate refuses.
   *   - `reportRequestStarted` before the call.
   *   - `reportRequestSucceeded` on success.
   *   - `reportError(parsedAIError)` on failure (then re-throws).
   *
   * `assistantState` calls are individually try/catch-wrapped so the legacy
   * path keeps working when the plugin is disabled (e.g. tests).
   */
  private getSelectedModelRequiredFeature(): string | undefined {
    const feature = this.selectedModel?.requiredFeature
    return feature && feature.length > 0 ? feature : undefined
  }

  /**
   * `/solcoder` (the remote chat route) only serves openai / mistralai /
   * anthropic. Anything else (openrouter, bedrock, ollama) comes back as
   * PROVIDER_NOT_SPECIFIED, which tells the user nothing, so fail with the
   * real reason instead: the agent that serves these models is not running.
   */
  private remoteRouteServes(provider: string | undefined): boolean {
    return provider === 'openai' || provider === 'mistralai' || provider === 'anthropic'
  }

  private assertRemoteRouteServes(params: IParams): void {
    const provider = params?.provider ?? this.selectedModel?.provider
    if (this.remoteRouteServes(provider)) return
    const error: any = new Error('The AI agent could not start. Please try again, or reload Remix if it keeps happening.')
    error.aiError = { code: 'AGENT_UNAVAILABLE', message: error.message, status: 0, details: { provider, model: this.selectedModelId } }
    throw error
  }

  private async withAssistantGate<T>(feature: string | undefined, run: () => Promise<T>): Promise<T | null> {
    try {
      const ready = feature
        ? await this.call('assistantState' as any, 'requireReady', { feature })
        : await this.call('assistantState' as any, 'requireReady')
      if (!ready) return null
    } catch { /* assistantState not active — fall through */ }
    try { await this.call('assistantState' as any, 'reportRequestStarted') } catch { /* noop */ }
    try {
      const result = await run()
      try { await this.call('assistantState' as any, 'reportRequestSucceeded') } catch { /* noop */ }
      return result
    } catch (e: any) {
      const aiError = this.toAIError(e)
      try { await this.call('assistantState' as any, 'reportError', aiError) } catch { /* noop */ }
      void this.openTopUpOnCreditError(aiError)
      // Stamp the parsed envelope on the thrown error so the UI catch
      // block (and any other consumer) doesn't need to re-parse the raw
      // response. Critical for inferencer paths that throw plain Errors
      // (MCP tool failures, SSE error frames, network down) — without
      // this the UI saw `error.message` and showed nothing useful.
      try {
        if (e && typeof e === 'object') {
          ;(e as any).aiError = aiError
          // Also synthesise the .response.data.error shape that legacy
          // catch sites look for, so they don't accidentally swallow
          // the error as "no envelope, ignore".
          if (!(e as any).response) (e as any).response = { status: aiError.status, data: { error: aiError } }
          else if (!(e as any).response.data) (e as any).response.data = { error: aiError }
          else if (!(e as any).response.data.error) (e as any).response.data.error = aiError
        }
      } catch { /* defensive — never let stamping crash error propagation */ }
      throw e
    }
  }

  private toAIError(e: any): AIError {
    const status = e?.response?.status ?? e?.status ?? 0
    const responseBody = e?.response?.data ?? e?.data
    // Only run parseAIErrorEnvelope on an actual response body. If we
    // don't have one (e.g. plain Error from langchain with the body
    // stringified into .message as "403 {json}"), aiErrorFromException
    // is the right tool — it knows how to peel that wrapper apart.
    return responseBody && typeof responseBody === 'object'
      ? parseAIErrorEnvelope(responseBody, status)
      : aiErrorFromException(e)
  }

  /** Why inline completion is currently refused (null = available). */
  getCompletionStatus(): CompletionBlockReason | null {
    return this.completionBlock
  }

  private setCompletionBlock(reason: CompletionBlockReason | null): void {
    this.completionBlockedUntil = reason ? Date.now() + COMPLETION_BLOCK_RETRY_MS : 0
    if (this.completionBlock === reason) return
    this.completionBlock = reason
    this.emit('completionStatusChanged', reason)
  }

  /**
   * Gate for inline completion. Unlike withAssistantGate it runs on
   * keystrokes, so it never opens the plan manager and never raises a chat
   * notice. Refusals the user can fix (signed out, out of credits, unverified
   * email, plan) are published as `completionStatusChanged` for the nudge
   * plugin to surface, and repeats are answered locally (null) instead of
   * re-hitting /ai/completion on every keystroke.
   */
  private async withCompletionGate<T>(run: () => Promise<T>): Promise<T | null> {
    // Local models: no account, credits or plan involved.
    if (this.remoteInferencer instanceof OllamaInferencer) return run()
    if (this.completionBlock && this.completionBlock !== 'auth-required' && Date.now() < this.completionBlockedUntil) return null
    let snap: any = null
    try { snap = await this.call('assistantState' as any, 'getSnapshot') } catch { /* assistantState not active */ }
    if (snap && !snap.isAuthenticated) {
      this.setCompletionBlock('auth-required')
      return null
    }
    if (snap?.gateReason === 'email-unverified') {
      this.setCompletionBlock('email-unverified')
      return null
    }
    try { await this.call('assistantState' as any, 'reportRequestStarted') } catch { /* noop */ }
    try {
      const result = await run()
      try { await this.call('assistantState' as any, 'reportRequestSucceeded') } catch { /* noop */ }
      this.setCompletionBlock(null)
      return result
    } catch (e: any) {
      const aiError = this.toAIError(e)
      const reason: CompletionBlockReason | null = isInsufficientCreditsError(aiError)
        ? 'insufficient-credits'
        : aiError.code === 'FEATURE_DENIED'
          ? 'feature-required'
          : aiError.code === 'EMAIL_NOT_VERIFIED' ? 'email-unverified' : null
      if (reason) {
        // Deliberately not reported to assistantState: that would raise a chat
        // notice (or, for FEATURE_DENIED, gate the chat on 'ai:completion')
        // from a keystroke. The completion nudge owns this state.
        this.setCompletionBlock(reason)
        return null
      }
      // Rate limits / server errors keep feeding the shared cooldown state.
      try { await this.call('assistantState' as any, 'reportError', aiError) } catch { /* noop */ }
      throw e
    }
  }

  async basic_prompt(prompt: string) {
    const option = { ...GenerationParams }
    option.stream = false
    option.stream_result = false
    option.return_stream_response = false
    try {
      return await (this.deepAgentInferencer?.basic_inference(prompt) ?? this.remoteInferencer.basic_prompt(prompt, option))
    } catch (e) {
      void this.openTopUpOnCreditError(aiErrorFromException(e))
      throw e
    }
  }

  private async openTopUpOnCreditError(aiError: AIError): Promise<void> {
    if (!isInsufficientCreditsError(aiError)) return
    try {
      await this.call('planManager' as any, 'open', { reason: 'quota-exhausted', initialSection: 'topup' })
    } catch (e) {
      remixAILogger.warn('[RemixAI Plugin] failed to open planManager for credit error', e)
    }
  }

  /**
   * Match a contract against the audit checklist taxonomy, for the checklist
   * modal's "AI match" button.
   *
   * The taxonomy travels in from the UI because it is fetched from a
   * third-party repo at runtime — nothing here hardcodes a category name, so an
   * upstream rename needs no code change. Only plain JSON crosses the plugin
   * boundary: the zod schema is built here, next to the model, because
   * `plugin.call` serializes its arguments.
   *
   * Returns null when the assistant gate refuses (anonymous user, missing
   * feature, cooldown) — planManager has already surfaced that to the user, so
   * the caller should treat null as "do nothing", not as an error.
   */
  async audit_category_match(request: AuditMatchRequest): Promise<AuditMatchResult | null> {
    return this.withAssistantGate(Features.AI_AUDITOR, async () => {
      const allowedPaths = (request?.taxonomy ?? []).map(t => t?.path).filter(Boolean)
      if (allowedPaths.length === 0) throw new Error('No audit categories supplied')
      if (!request?.contract?.skeleton?.trim()) throw new Error('No contract source to analyse')

      const maxMatches = Math.min(Math.max(request.maxMatches ?? AUDIT_MAX_MATCHES, 1), AUDIT_MAX_MATCHES)
      const { system, human } = buildAuditMatchPrompt({ ...request, maxMatches })
      this.traceRouteDecision('audit_category_match', { paths: allowedPaths.length })

      if (this.deepAgentEnabled && this.deepAgentInferencer) {
        await this.deepAgentManager.awaitReady()
        // The awaited rebuild may have torn the inferencer down; see answer().
        if (this.deepAgentInferencer) {
          try {
            const schema = buildAuditMatchSchema(allowedPaths, maxMatches)
            const raw: any = await this.deepAgentInferencer.structured_inference(
              schema, human, `${AUDIT_CATEGORY_MATCH_PROMPT}\n\n${system}`, { name: 'audit_category_match' }
            )
            return {
              ...filterAuditMatches(raw, allowedPaths, maxMatches),
              skippedReason: raw?.skipped_reason,
              source: 'structured' as const
            }
          } catch (e) {
            if (!this.remoteRouteServes(this.selectedModel?.provider)) throw e
            remixAILogger.warn('[RemixAI Plugin] structured audit_category_match failed, falling back to a free-form reply', e)
          }
        }
      }

      // Fallback for models without usable structured output: ask for raw JSON
      // and run it through the same membership filter.
      const option = { ...GenerationParams, stream: false, stream_result: false, return_stream_response: false }
      const text = await this.remoteInferencer.basic_prompt(
        `${AUDIT_CATEGORY_MATCH_PROMPT}\n\n${system}\n\n${human}\n\nReturn ONLY a JSON object of the form {"matches":[{"path":"","confidence":"high|medium|low","reason":""}]}. No prose, no markdown fences.`,
        option
      )
      const parsed: any = parseLooseJson(typeof text === 'string' ? text : String(text ?? ''))
      if (!parsed) throw new Error('The AI reply was not valid JSON')
      return {
        ...filterAuditMatches(parsed, allowedPaths, maxMatches),
        skippedReason: parsed?.skipped_reason,
        source: 'loose' as const
      }
    })
  }

  /**
   * Run a checklist audit from the harness: one fresh-context pass per
   * checklist, each verified on disk, summary.md last. Progress, per-checklist
   * retry buttons and the audience picker are posted to the chat. `only`
   * re-audits just those checklists of a known job (a retry).
   */
  /**
   * Start a run and return at once. The engine runs one remixAI request at a
   * time, so a caller awaiting a whole run would hold every other remixAI call
   * (chat answers included) behind it for up to an hour.
   */
  start_checklist_audit(job: ChecklistAuditJob, only?: string[]): boolean {
    void this.run_checklist_audit(job, only)
    return true
  }

  async run_checklist_audit(job: ChecklistAuditJob, only?: string[]): Promise<ChecklistAuditResult | null> {
    const key = jobKey(job)
    // A run in progress has no summary.md yet, so the modal offers to resume it;
    // a second runner on the same folder would pay for every pass twice.
    if (this.runningAudits.has(key)) {
      this.auditNote(job, 'Already running: its progress continues here.')
      return null
    }
    this.runningAudits.add(key)
    const abort = new AbortController()
    this.auditAborts.set(key, abort)
    const run = this.auditRun(job)
    run.outcome = undefined
    // A retry or resume continues the run: the last stop no longer applies.
    run.stopNote = undefined
    run.card = undefined
    this.showAuditRun(job)

    const result = await this.withAssistantGate(Features.AI_AUDITOR, async () => {
      // Slither can take up to two minutes before the first pass starts: show that step too.
      run.stage = job.compileError ? undefined : 'Running Slither'
      this.showAuditRun(job)
      const context = await this.checklistAuditContext(job).finally(() => { run.stage = undefined })
      return runChecklistAudit(job, {
        readFile: path => this.call('fileManager', 'readFile', path),
        writeFile: async (path, content) => { await this.call('fileManager', 'writeFile', path, content) },
        exists: path => this.call('fileManager', 'exists', path),
        audit: task => this.auditInference(AUDIT_PASS_PROMPT, context, task, abort.signal).catch(e => {
          // Stopped by the user: end the run, nothing to report.
          if (abort.signal.aborted) throw Object.assign(new Error('stopped by you'), { fatal: true })
          // The provider refuses security-audit content (e.g. OpenAI's cyber policy): every pass on
          // this model would get the same answer, and it is not an account problem to report.
          if (isProviderRefusal(e)) {
            throw Object.assign(new Error(`${job.model || 'This model'} refused the audit under its provider's content policy. Pick another model (for example a Claude model) in the chat, then Retry.`), { fatal: true })
          }
          // Fewer items will not fix these, so the runner must not split on them.
          const status = e?.status ?? e?.response?.status
          if (e && typeof e === 'object' && (isInsufficientCreditsError(this.toAIError(e)) || status === 401 || status === 403 || e.name === 'AbortError')) {
            e.fatal = true
            // Passes catch their own errors, so report the stopping one: an outage then greys the model out in the pickers.
            void this.call('assistantState' as any, 'reportError', this.toAIError(e)).catch(() => { /* noop */ })
          }
          throw e
        }),
        summarize: reports => this.auditInference(AUDIT_SUMMARY_PROMPT, `CONTRACT: ${job.contract} (${job.file})`, reports, abort.signal),
        progress: event => {
          if ('stopped' in event) run.stopNote = abort.signal.aborted ? 'You stopped the audit. Retry below, or Resume in the audit window, continues where it stopped.' : `Stopped: ${event.stopped}`
          else run.passes.set(event.pass, { state: event.state, detail: event.detail })
          this.showAuditRun(job)
        }
      }, only)
    }).catch(e => {
      run.outcome = `**The audit of \`${job.contract}\` could not run:** ${e?.message || e}`
      return null
    }).finally(() => {
      this.runningAudits.delete(key)
      this.auditAborts.delete(key)
    })

    if (result?.summaryPath) {
      run.outcome = `**Audit finished:** \`${result.summaryPath}\``
      run.card = {
        title: 'Rewrite the audit for another reader?',
        tree: {
          type: 'stack',
          direction: 'column',
          gap: 2,
          children: [
            {
              type: 'form',
              action: HARNESS_ACTION_PREFIX + JSON.stringify({ op: 'audience', key }),
              submitLabel: 'Write it',
              children: [{ type: 'radio_group', name: 'audience', label: 'Reader', required: true, options: AUDIT_REPORT_AUDIENCES.map(a => ({ label: a.label, value: a.slug })) }]
            },
            // Always a way out, outside the form so the required choice does not block it.
            // In a row so it keeps its own size, like Write it (a column stretches its children).
            { type: 'stack', direction: 'row', children: [{ type: 'button', style: 'secondary', label: 'Skip', action: HARNESS_ACTION_PREFIX + JSON.stringify({ op: 'dismiss', key }) }]}
          ]
        }
      }
    } else if (result) {
      run.outcome = `**The audit of \`${job.contract}\` is not complete:** ${result.failed.length} step${result.failed.length === 1 ? '' : 's'} failed, so summary.md was not written.`
      run.card = {
        title: 'Retry',
        tree: {
          // A row (wrapping) keeps each button its own size; a column would stretch them.
          type: 'stack',
          direction: 'row',
          gap: 1,
          // A stopped run (credits, auth) gets one button: the run skips every pass already reported.
          children: [
            ...(result.failed.some(f => f.error.startsWith('not started:'))
              ? [{ type: 'button', style: 'primary', label: `Retry the ${result.failed.length} remaining passes`, action: HARNESS_ACTION_PREFIX + JSON.stringify({ op: 'retry', key }) }]
              : [
                // One click for every failed pass: a retry with no checklist redoes all the missing reports.
                ...(result.failed.length > 1 ? [{ type: 'button', style: 'primary', label: `Retry all ${result.failed.length} failed`, action: HARNESS_ACTION_PREFIX + JSON.stringify({ op: 'retry', key }) }] : []),
                ...result.failed.map(f => ({
                  type: 'button',
                  style: result.failed.length > 1 ? 'secondary' : 'primary',
                  label: f.checklist === 'summary' ? 'Retry the summary' : f.checklist === OPEN_ENDED_PASS ? 'Retry the open-ended pass' : `Retry ${f.checklist}`,
                  action: HARNESS_ACTION_PREFIX + JSON.stringify({ op: 'retry', key, checklist: f.checklist })
                }))
              ]),
            // Always a way out; the modal's Resume still finishes the run later.
            { type: 'button', style: 'secondary', label: 'Not now', action: HARNESS_ACTION_PREFIX + JSON.stringify({ op: 'dismiss', key }) }
          ]
        }
      }
    }
    this.showAuditRun(job)
    return result
  }

  /** Each run's progress message: every pass with its state, notes, then the outcome and its buttons. */
  private auditRuns = new Map<string, { passes: Map<string, { state: 'pending' | 'running' | 'done' | 'failed', detail?: string }>, notes: string[], stopNote?: string, stage?: string, outcome?: string, card?: any }>()

  private auditRun(job: ChecklistAuditJob) {
    const key = jobKey(job)
    let run = this.auditRuns.get(key)
    if (!run) {
      run = { passes: new Map([...auditPasses(job), 'summary'].map(pass => [pass, { state: 'pending' as const }])), notes: []}
      if (job.compileError) run.notes.push(`\`${job.file}\` did not compile (${job.compileError}): source-level audit, no Slither.`)
      this.auditRuns.set(key, run)
    }
    return run
  }

  private auditNote(job: ChecklistAuditJob, note: string) {
    this.auditRun(job).notes.push(note)
    this.showAuditRun(job)
  }

  private showAuditRun(job: ChecklistAuditJob) {
    const run = this.auditRun(job)
    // 📄, not ✅: a finished pass means its report is written, not that the contract passed it.
    const icon = { pending: '⬜', running: '●', done: '📄', failed: '❌' }
    const name = (pass: string) => pass === OPEN_ENDED_PASS ? 'Open-ended pass' : pass === 'summary' ? 'summary.md' : pass
    // <ins> survives the chat's markdown sanitizer; the chat colours it like its working dots.
    const lines = [...run.passes].map(([pass, { state, detail }]) => state === 'running'
      ? `- <ins>${icon.running} ${name(pass)}</ins>`
      : state === 'done'
        // Highlighted, and a link: the chat opens the report in the editor (#remix-open: links).
        ? `- ${icon.done} **[${name(pass)}](#remix-open:${encodeURIComponent(pass === 'summary' ? summaryPath(job) : reportPath(job, pass))})**`
        : `- ${icon[state]} ${name(pass)}${state === 'failed' && detail ? `: ${detail}` : ''}`)
    const head = `**Auditing \`${job.contract}\`**: ${job.checklists.length} checklist${job.checklists.length === 1 ? '' : 's'} and an open-ended pass, into \`${runFolder(job)}/\``
    const stage = run.stage ? [`- <ins>${icon.running} ${run.stage}</ins>`] : []
    const working = this.runningAudits.has(jobKey(job))
    // While the run goes, say that the list below is live.
    const legend = working ? ['Each line updates as its pass runs', ''] : []
    const text = [head, '', ...legend, ...stage, ...lines, ...[...run.notes, ...(run.stopNote ? [run.stopNote] : [])].map(note => `- ⚠️ ${note}`), ...(run.outcome ? ['', run.outcome] : [])].join('\n')
    void this.call('remixaiassistant' as any, 'handleExternalMessage', text, run.card, auditMessageId(job.contract, job.run), working).catch(() => { /* assistant panel unavailable */ })
  }

  private runningAudits = new Set<string>()
  private auditAborts = new Map<string, AbortController>()

  /** A click on a retry button or the audience picker posted by run_checklist_audit. */
  async checklistAuditAction(action: string, data?: Record<string, any>): Promise<void> {
    let parsed: { op?: string, key?: string, checklist?: string }
    try { parsed = JSON.parse(String(action).slice(HARNESS_ACTION_PREFIX.length)) } catch (e) { return }
    // Opting out: the chat removes the card itself and never sends this; kept for older cards.
    if (parsed?.op === 'dismiss') return
    // The job comes from its run folder, never from the button itself.
    const job = await loadChecklistAuditJob(parsed?.key, {
      readFile: path => this.call('fileManager', 'readFile', path),
      exists: path => this.call('fileManager', 'exists', path)
    })
    if (!job) {
      void this.call('remixaiassistant' as any, 'handleExternalMessage', `That audit run is no longer in the workspace (\`audit_reports/${parsed?.key}\`), so it cannot be continued.`).catch(() => { /* panel unavailable */ })
      return
    }
    // Not awaited: this is a remixAI request, and the engine would hold every other one behind the run.
    if (parsed.op === 'retry') {
      void this.run_checklist_audit(job, parsed.checklist ? [parsed.checklist] : undefined)
    } else if (parsed.op === 'audience') {
      const audience = AUDIT_REPORT_AUDIENCES.find(a => a.slug === data?.audience)
      if (audience) void this.writeAuditAudience(job, audience)
    }
  }

  /** The prefix every pass shares: the contract with its imports, then Slither. */
  private async checklistAuditContext(job: ChecklistAuditJob): Promise<string> {
    let sources: Record<string, { content: string }> = {}
    try {
      const abstract: any = await this.call('compilerArtefacts' as any, 'getCompilerAbstract', job.file)
      sources = abstract?.source?.sources || {}
    } catch (e) { /* not compiled — the file alone below */ }
    if (!sources[job.file]) sources = { ...sources, [job.file]: { content: await this.call('fileManager', 'readFile', job.file) } }
    // Package imports (OpenZeppelin & co.) go in as declarations only; the audited file and workspace imports stay whole.
    // shortcut: a package is recognised by its path; upgrade if bodies of package code ever matter to a checklist.
    const code = Object.entries(sources).map(([path, s]) => {
      const content = s?.content ?? ''
      if (path === job.file) return `### ${path} (under audit)\n\`\`\`solidity\n${content}\n\`\`\``
      if (!isDependencyPath(path)) return `### ${path} (import)\n\`\`\`solidity\n${content}\n\`\`\``
      return `### ${path} (package import, declarations only)\n\`\`\`solidity\n${ContractSkeletonExtractor.skeletonToString(ContractSkeletonExtractor.extractSkeleton(content))}\n\`\`\``
    }).join('\n\n')

    let slither = `Not run: the contract did not compile (${job.compileError}).`
    if (!job.compileError) {
      const scan = await runSlitherScan(this as any, job.file)
      if (scan.ok === false) {
        slither = `Slither failed: ${scan.error}`
        // Said right away, not only in the run's message: the audit goes on without static analysis.
        void this.call('notification' as any, 'toast', `Slither failed on ${job.file}: ${scan.error}. The audit continues without static analysis.`).catch(() => { /* notifications unavailable */ })
        this.auditNote(job, `Slither failed: ${scan.error}. The audit continues without static analysis (Remix runs Slither on the compiled sources with imports made relative; the repo's slither.config.json, remappings and foundry.toml are not used).`)
      } else {
        const { findings, dependencyCount, omitted } = scan.brief
        slither = findings.length
          ? findings.map(f => `- **${f.impact}** (confidence ${f.confidence}) \`${f.check}\`${f.location ? ` at ${f.location}` : ''}: ${f.description}`).join('\n')
          : 'No findings in the project files.'
        if (omitted) slither += `\n- ${omitted} lower-ranked findings not listed.`
        if (dependencyCount) slither += `\n- ${dependencyCount} findings in imported packages not listed.`
      }
    }
    return `CONTRACT: ${job.contract}\nFILE: ${job.file}\n\n## Source\n\n${code}\n\n## Slither results\n\n${slither}`
  }

  private async writeAuditAudience(job: ChecklistAuditJob, audience: { label: string, slug: string }): Promise<void> {
    const path = `${runFolder(job)}/summary_${audience.slug}.md`
    // Busy like a run: the run's message shows its working dots, and no retry starts meanwhile.
    const key = jobKey(job)
    this.runningAudits.add(key)
    this.showAuditRun(job)
    await this.withAssistantGate(Features.AI_AUDITOR, async () => {
      const reports = await Promise.all([summaryPath(job), ...auditPasses(job).map(c => reportPath(job, c))]
        .map(async p => `## ${p}\n\n${await this.call('fileManager', 'readFile', p)}`))
      const text = (await this.auditInference(AUDIT_AUDIENCE_PROMPT, reports.join('\n\n---\n\n'), `Write the version for: ${audience.label}`)).text?.trim()
      if (!text) throw new Error('empty answer')
      await this.call('fileManager', 'writeFile', path, text)
      if (!(await this.call('fileManager', 'exists', path))) throw new Error('the file was not found on disk after writing it')
      this.auditNote(job, `Wrote \`${path}\`.`)
    }).catch(e => { this.auditNote(job, `Could not write \`${path}\`: ${e?.message || e}`) })
      .finally(() => {
        this.runningAudits.delete(key)
        this.showAuditRun(job)
      })
  }

  /** One tool-free audit call: DeepAgent with prompt caching, or the remote inferencer. */
  private async auditInference(systemPrompt: string, context: string, task: string, signal?: AbortSignal): Promise<{ text: string, model?: string, truncated?: boolean }> {
    if (this.deepAgentEnabled && this.deepAgentInferencer) {
      await this.deepAgentManager.awaitReady()
      // The awaited rebuild may have torn the inferencer down; see answer().
      if (this.deepAgentInferencer) return this.deepAgentInferencer.audit_inference(systemPrompt, context, task, signal)
    }
    const option = { ...GenerationParams, stream: false, stream_result: false, return_stream_response: false }
    const text = await this.remoteInferencer.basic_prompt(`${systemPrompt}\n\n${context}\n\n${task}`, option)
    return { text: typeof text === 'string' ? text : String(text ?? '') }
  }

  async code_generation(prompt: string, params: IParams=CompletionParams): Promise<any> {
    return this.withAssistantGate(this.getSelectedModelRequiredFeature(), async () => {
      this.traceRouteDecision('code_generation', { promptLen: prompt?.length ?? 0 })
      // Explicit MCP toggle wins over DeepAgent — the user opted in to the
      // MCP-enriched solcoder path and that's what they expect to run.
      if (this.mcpEnabled && this.mcpInferencer){
        return this.mcpInferencer.code_generation(prompt, params)
      } else if (this.deepAgentEnabled && this.deepAgentInferencer) {
        await this.deepAgentManager.awaitReady()
        // See answer(): the awaited rebuild may have left no inferencer.
        if (!this.deepAgentInferencer) return await this.remoteInferencer.code_generation(prompt, params)
        return this.deepAgentInferencer.code_generation(prompt, params)
      } else {
        return await this.remoteInferencer.code_generation(prompt, params)
      }
    })
  }

  async code_completion(prompt: string, promptAfter: string, params:IParams=CompletionParams): Promise<any> {
    this.emit('codeCompletionUsed')
    return this.withCompletionGate(async () => {
      if (this.completionAgent.indexer == null || this.completionAgent.indexer == undefined) await this.completionAgent.indexWorkspace()
      // Deliberately no routing here: inline completion does not go through
      // OpenRouter. It hits the `/ai/completion` proxy, which pins Codestral
      // server-side and rejects `provider: 'openrouter'` outright with
      // PROVIDER_NOT_SPECIFIED. RemoteInferencer.completionRouting() sets the
      // provider that endpoint actually accepts.
      const currentFileName = await this.call('fileManager', 'getCurrentFile')
      const contextfiles = await this.completionAgent.getContextFiles(prompt)
      return await this.remoteInferencer.code_completion(prompt, promptAfter, contextfiles, currentFileName, params)
    })
  }

  async answer(prompt: string, params: IParams=GenerationParams): Promise<any> {
    this.emit('chatMessageSent')
    const result = await this.withAssistantGate(this.getSelectedModelRequiredFeature(), async () => {
      this.traceRouteDecision('answer', { promptLen: prompt?.length ?? 0 })
      let newPrompt = await this.codeExpAgent.chatCommand(prompt)
      // add workspace context
      newPrompt = !this.workspaceAgent.ctxFiles ? newPrompt : "Using the following context: ```\n" + this.workspaceAgent.ctxFiles + "```\n\n" + newPrompt
      // Retry an agent build that failed earlier before picking a route, so a
      // transient failure doesn't strand the session on the remote route.
      if (!(this.mcpEnabled && this.mcpInferencer)) await this.deepAgentManager.ensureReady()
      // Single source of truth for which backend handled this turn.
      // `/solcoder` = simple chat, `/langchain` = DeepAgent (multi-POST),
      // `mcp` = MCP-enriched solcoder. Without this it's nearly impossible
      // to tell from DevTools which path produced any given error.
      // Explicit MCP toggle wins over DeepAgent — when the user flips the
      // MCP Enhancement checkbox they expect the MCP-enriched solcoder
      // route, not the langchain DeepAgent flow.
      const mcpRouteCheck = this.mcpEnabled && !!this.mcpInferencer
      const deepAgentRouteCheck = this.deepAgentEnabled && !!this.deepAgentInferencer
      const remoteRouteCheck = !!this.remoteInferencer
      const route = mcpRouteCheck
        ? 'mcp'
        : (deepAgentRouteCheck ? 'deepagent' : 'remote')
      const routeFlow = {
        selectedRoute: route,
        checks: [
          {
            step: 1,
            name: 'mcpEnabled && hasMcpInferencer',
            mcpEnabled: this.mcpEnabled,
            hasMcpInferencer: !!this.mcpInferencer,
            passed: mcpRouteCheck
          },
          {
            step: 2,
            name: 'deepAgentEnabled && hasDeepAgentInferencer',
            deepAgentEnabled: this.deepAgentEnabled,
            hasDeepAgentInferencer: !!this.deepAgentInferencer,
            passed: deepAgentRouteCheck
          },
          {
            step: 3,
            name: 'hasRemoteInferencer (fallback)',
            hasRemoteInferencer: remoteRouteCheck,
            passed: remoteRouteCheck
          }
        ],
        prompt: {
          originalLength: prompt?.length ?? 0,
          transformedLength: newPrompt?.length ?? 0,
          workspaceContextChars: this.workspaceAgent?.ctxFiles?.length ?? 0,
          hasWorkspaceContext: !!this.workspaceAgent?.ctxFiles
        },
        model: {
          provider: this.selectedModel?.provider ?? '?',
          id: this.selectedModel?.id ?? '?',
          requestedProvider: params?.provider ?? '?',
          requestedModel: params?.model ?? '?'
        },
        params: {
          stream: !!params?.stream,
          stream_result: !!params?.stream_result,
          return_stream_response: !!params?.return_stream_response,
          threadId: params?.threadId ?? ''
        }
      }
      remixAILogger.log('[answer][route-flow]', routeFlow)
      if (!remoteRouteCheck && route === 'remote') {
        remixAILogger.warn('[answer][route-flow] remote route selected but remoteInferencer is missing')
      }
      if (route === 'deepagent') {
        // If a previous cancelRequest is still rebuilding the inferencer,
        // wait for it to finish so this dispatch lands on the new
        // instance with a clean LangGraph pipe rather than racing the
        // about-to-be-discarded one.
        await this.deepAgentManager.awaitReady()
        // The rebuild we just waited on can end with no inferencer (reinit
        // failed). Re-read the field instead of trusting the route decision
        // taken before the await, so the turn degrades to the remote route
        // rather than throwing on a null.
        if (!this.deepAgentInferencer) {
          remixAILogger.warn('[answer][route-flow] deepAgent unavailable after awaitReady — falling back to remote')
          this.assertRemoteRouteServes(params)
          return await this.remoteInferencer.answer(newPrompt, params)
        }
        remixAILogger.log('[answer][route-flow] dispatch=deepagent.answer')
        return await this.deepAgentInferencer.answer(newPrompt, params, this.workspaceAgent.ctxFiles || '')
      } else if (route === 'mcp'){
        remixAILogger.log('[answer][route-flow] dispatch=mcp.answer')
        return await this.mcpInferencer.answer(prompt, params)
      } else {
        remixAILogger.log('[answer][route-flow] dispatch=remote.answer')
        this.assertRemoteRouteServes(params)
        return await this.remoteInferencer.answer(newPrompt, params)
      }
    })
    if (result && params.terminal_output) this.call('terminal', 'log', { type: 'aitypewriterwarning', value: result })
    return result
  }

  async code_explaining(prompt: string, context: string, params: IParams=GenerationParams): Promise<any> {
    this.emit('codeExplainRequested')
    const result = await this.withAssistantGate(this.getSelectedModelRequiredFeature(), async () => {
      this.traceRouteDecision('code_explaining', { promptLen: prompt?.length ?? 0, contextLen: context?.length ?? 0 })
      // Explicit MCP toggle wins over DeepAgent — see answer() for rationale.
      if (this.deepAgentEnabled && this.deepAgentInferencer) {
        await this.deepAgentManager.awaitReady()
        // See answer(): the awaited rebuild may have left no inferencer.
        if (!this.deepAgentInferencer) return await this.remoteInferencer.code_explaining(prompt, context, params)
        return await this.deepAgentInferencer.code_explaining(prompt, context, params)
      } else {
        return await this.remoteInferencer.code_explaining(prompt, context, params)
      }
    })
    if (result && params.terminal_output) this.call('terminal', 'log', { type: 'aitypewriterwarning', value: result })
    return result
  }

  async error_explaining(prompt: string, params: IParams=GenerationParams): Promise<any> {
    this.emit('errorExplainRequested')
    const result = await this.withAssistantGate(this.getSelectedModelRequiredFeature(), async () => {
      this.traceRouteDecision('error_explaining', { promptLen: prompt?.length ?? 0 })
      let localFilesImports = ""

      // Get local imports from the workspace restrict to 5 most relevant files
      const relevantFiles = this.workspaceAgent.getRelevantLocalFiles(prompt, 5);

      for (const file in relevantFiles) {
        localFilesImports += `\n\nFileName: ${file}\n\n${relevantFiles[file]}`
      }
      localFilesImports = localFilesImports + "\n End of local files imports.\n\n"
      const finalPrompt = localFilesImports ? `Using the following local imports: ${localFilesImports}\n\n` + prompt : prompt
      if (this.deepAgentEnabled && this.deepAgentInferencer) {
        await this.deepAgentManager.awaitReady()
        // See answer(): the awaited rebuild may have left no inferencer.
        if (!this.deepAgentInferencer) return await this.remoteInferencer.error_explaining(finalPrompt, params)
        return await this.deepAgentInferencer.error_explaining(finalPrompt, params)
      }
      return await this.remoteInferencer.error_explaining(finalPrompt, params)
    })
    if (result && params.terminal_output) this.call('terminal', 'log', { type: 'aitypewriterwarning', value: result })
    return result
  }

  async vulnerability_check(prompt: string, params: IParams=GenerationParams): Promise<any> {
    this.emit('vulnerabilityCheckRequested')
    const result = await this.withAssistantGate(this.getSelectedModelRequiredFeature(), async () => {
      // Same routing rationale as error_explaining(): the remote solcoder
      // route rejects the chat selection's transport on accounts without that
      // provider enabled.
      this.traceRouteDecision('vulnerability_check', { promptLen: prompt?.length ?? 0 })
      if (this.deepAgentEnabled && this.deepAgentInferencer) {
        await this.deepAgentManager.awaitReady()
        if (!this.deepAgentInferencer) return await this.remoteInferencer.vulnerability_check(prompt, params)
        return await this.deepAgentInferencer.vulnerability_check(prompt, params)
      }
      return await this.remoteInferencer.vulnerability_check(prompt, params)
    })
    if (result && params.terminal_output) this.call('terminal', 'log', { type: 'aitypewriterwarning', value: result })
    return result
  }

  /**
   * Background security check of a deployed contract (Pre-deploy Checks calls
   * it after each deployment). Unlike vulnerability_check it never goes through
   * the assistant gate: it must not open the plan manager or the top-up dialog,
   * nor put the assistant into an error/cooldown state. Failures come back as a
   * status the caller shows on the deployed contract instead.
   */
  async light_security_check(source: string, fileName: string, contractName?: string, mode: LightSecurityCheckMode = 'deployed'): Promise<LightSecurityCheckOutcome> {
    const modelId = await this.call('auth' as any, 'getAppConfigValue', 'security_check.light_model', LIGHT_SECURITY_CHECK_DEFAULT_MODEL)
      .catch(() => LIGHT_SECURITY_CHECK_DEFAULT_MODEL) || LIGHT_SECURITY_CHECK_DEFAULT_MODEL
    try {
      // No user API keys on purpose: this "free" check always goes through the Remix proxy, where the
      // security_check allowance applies, never through the user's own OpenRouter account.
      const result = await runLightSecurityCheck({ source, fileName, contractName, modelId, mode })
      return { status: 'ok', result, model: modelId }
    } catch (e: any) {
      const aiError = this.toAIError(e)
      const status = aiError.status === 401 || /^(UNAUTHORIZED|AUTH_REQUIRED|TOKEN_EXPIRED|INVALID_TOKEN)$/.test(aiError.code)
        ? 'signin'
        : isInsufficientCreditsError(aiError)
          ? 'exhausted'
          : aiError.code === 'FEATURE_DENIED' || aiError.code === 'PROVIDER_DENIED'
            ? 'unavailable'
            : 'error'
      remixAILogger.warn(`[light_security_check] ${status} (${aiError.code}): ${aiError.message}`)
      return { status, code: aiError.code, message: aiError.message }
    }
  }

  getVulnerabilityReport(file: string): any {
    return this.securityAgent.getReport(file)
  }

  private workspaceGenerationInferencer() {
    if (this.remoteInferencer instanceof OllamaInferencer) return this.remoteInferencer
    if (this.deepAgentInferencer) return this.deepAgentInferencer
    return this.remoteInferencer
  }

  /**
   * Generates a new Remix Web3 workspace based on the provided user prompt, optionally using Retrieval-Augmented Generation (RAG) context.
   * - If `useRag` is `true`, the function fetches additional context from a RAG API and prepends it to the user prompt.
   */
  async generate(prompt: string, params: IParams=AssistantParams, newThreadID:string="", useRag:boolean=false, statusCallback?: (status: string) => Promise<void>): Promise<any> {
    params.stream_result = false // enforce no stream result
    params.threadId = newThreadID
    params.provider = this.selectedModel?.provider ?? 'openrouter'
    params.model = this.selectedModel?.id ?? ''
    useRag = false
    trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'GenerateNewAIWorkspace', isClick: false })
    let userPrompt = ''

    if (useRag) {
      statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.fetchingRAGContext'))
      try {
        let ragContext = ""
        const options = { headers: { 'Content-Type': 'application/json', } }
        const response = await axios.post(endpointUrls.rag, { query: prompt, endpoint:"query" }, options)
        if (response.data) {
          ragContext = response.data.response
          userPrompt = "Using the following context: ```\n\n" + JSON.stringify(ragContext) + "```\n\n" + userPrompt
        } else {
          remixAILogger.log('Invalid response from RAG context API:', response.data)
        }
      } catch (error) {
        remixAILogger.log('RAG context error:', error)
      }
    } else {
      userPrompt = prompt
    }
    await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.generatingNewWorkspace'))
    if (this.deepAgentInferencer) await this.deepAgentManager.awaitReady()
    const result = await this.workspaceGenerationInferencer().generate(userPrompt, params)

    await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.creatingContracts'))
    const genResult = await this.contractor.writeContracts(result, userPrompt, statusCallback)

    if (genResult.includes('No payload')) return genResult
    await this.call('menuicons', 'select', 'filePanel')
    this.emit('workspaceGenerated')
    return genResult
  }

  /**
   * Performs any user action on the entire curren workspace or updates the workspace based on a user prompt,
   * optionally using Retrieval-Augmented Generation (RAG) for additional context.
   *
   */
  async generateWorkspace (userPrompt: string, params: IParams=AssistantParams, newThreadID:string="", useRag:boolean=false, statusCallback?: (status: string) => Promise<void>): Promise<any> {
    params.stream_result = false // enforce no stream result
    params.threadId = newThreadID
    if (!this.selectedModel) {
      throw new Error('[remixAIPlugin.generateWorkspace] No selectedModel — wait for /permissions to load before invoking the workspace agent.')
    }
    params.provider = this.selectedModel.provider
    useRag = false
    trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'WorkspaceAgentEdit', isClick: false })

    await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.performingWorkspaceRequest'))
    if (useRag) {
      await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.fetchingRAGContext'))
      try {
        let ragContext = ""
        const options = { headers: { 'Content-Type': 'application/json', } }
        const response = await axios.post(endpointUrls.rag, { query: userPrompt, endpoint:"query" }, options)
        if (response.data) {
          ragContext = response.data.response
          userPrompt = "Using the following context: ```\n\n" + ragContext + "```\n\n" + userPrompt
        }
        else {
          remixAILogger.log('Invalid response from RAG context API:', response.data)
        }
      } catch (error) {
        remixAILogger.log('RAG context error:', error)
      }
    }
    await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.loadingWorkspaceContext'))
    const files = !this.workspaceAgent.ctxFiles ? await this.workspaceAgent.getCurrentWorkspaceFiles() : this.workspaceAgent.ctxFiles
    userPrompt = "Using the following workspace context: ```\n" + files + "```\n\n" + userPrompt

    await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.generatingWorkspaceUpdates'))
    if (this.deepAgentInferencer) await this.deepAgentManager.awaitReady()
    const result = await this.workspaceGenerationInferencer().generateWorkspace(userPrompt, params)

    await statusCallback?.(await this.getLocalizedMessage('remixApp.ai.status.applyingChanges'))
    const finalResult = (result !== undefined) ? this.workspaceAgent.writeGenerationResults(result, statusCallback) : "### No Changes applied!"
    this.emit('workspaceGenerated')
    return finalResult
  }

  async fixWorspaceErrors(): Promise<any> {
    try {
      return this.contractor.fixWorkspaceCompilationErrors(this.workspaceAgent)
    } catch (error) {
    }
  }

  async code_insertion(msg_pfx: string, msg_sfx: string, params:IParams=CompletionParams): Promise<any> {
    return this.withCompletionGate(async () => {
      if (this.completionAgent.indexer == null || this.completionAgent.indexer == undefined) await this.completionAgent.indexWorkspace()

      // See code_completion(): the `/ai/completion` proxy owns its own routing.
      const currentFileName = await this.call('fileManager', 'getCurrentFile')
      const contextfiles = await this.completionAgent.getContextFiles(msg_pfx)
      return await this.remoteInferencer.code_insertion( msg_pfx, msg_sfx, contextfiles, currentFileName, params)
    })
  }

  async chatPipe(fn, prompt: string, context?: string, pipeMessage?: string, metadata?: ChatPromptMetadata){
    // Gate before we pipe anything to the chat — otherwise the user bubble
    // appears for a request we already know we won't honor (and the
    // downstream null result crashes the chat with "cannot read body").
    try {
      const requiredFeature = this.getSelectedModelRequiredFeature()
      const ready = requiredFeature
        ? await this.call('assistantState' as any, 'requireReady', { feature: requiredFeature })
        : await this.call('assistantState' as any, 'requireReady')
      if (!ready) return
    } catch { /* assistantState not active — fall through to legacy path */ }

    // Attribute the prompt so analytics can group it. Callers should pass
    // explicit provenance; when absent we fall back to the function name so
    // error/code-explain prompts are still distinguishable from user-typed.
    const promptMeta: ChatPromptMetadata = metadata ?? { source: 'remixAI', presetId: fn }

    if (this.chatRequestBuffer == null){
      this.chatRequestBuffer = {
        fn_name: fn,
        prompt: prompt,
        context: context
      }

      if (pipeMessage) this.call('remixaiassistant', 'chatPipe', pipeMessage, false, promptMeta)
      else {
        if (fn === "code_explaining") this.call('remixaiassistant', 'chatPipe',"Explain the current code", false, promptMeta)
        else if (fn === "error_explaining") this.call('remixaiassistant', 'chatPipe', "Fix the error", false, promptMeta)
        else if (fn === "answer") this.call('remixaiassistant', 'chatPipe', "Answer the following question", false, promptMeta)
        else if (fn === "vulnerability_check") this.call('remixaiassistant', 'chatPipe',"Is there any vulnerability in the pasted code?", false, promptMeta)
        else remixAILogger.log("chatRequestBuffer function name not recognized.")
      }
    }
    else {
      remixAILogger.log("chatRequestBuffer is not empty. First process the last request.", this.chatRequestBuffer)
    }
    trackMatomoEvent(this, { category: 'ai', action: 'remixAI', name: 'remixAI_chat', isClick: false })
    this.emit('chatPipeRequested', fn)
  }

  async ProcessChatRequestBuffer(params:IParams=GenerationParams){
    if (this.chatRequestBuffer != null){
      const { fn_name, prompt, context } = this.chatRequestBuffer
      // Only code_explaining takes a context; the others are (prompt, params)
      const result = fn_name === 'code_explaining'
        ? this.code_explaining(prompt, context, params)
        : this[fn_name](prompt, params)
      this.chatRequestBuffer = null
      return result
    }
    else {
      remixAILogger.log("chatRequestBuffer is empty.")
      return ""
    }
  }

  async setContextFiles(context: IContextType) {
    this.workspaceAgent.setCtxFiles(context)
  }

  async setAssistantThrId(newThrId: string){
    this.assistantThreadId = newThrId
    AssistantParams.threadId = newThrId
    GenerationParams.threadId = newThrId
    CompletionParams.threadId = newThrId
  }

  async getAssistantThrId(){
    return this.assistantThreadId
  }

  async getAssistantProvider(){
    // Legacy method for backwards compatibility
    if (!this.selectedModel) {
      throw new Error('[remixAIPlugin.getAssistantProvider] No selectedModel \u2014 /permissions has not resolved a default model yet.')
    }
    return this.selectedModel.provider
  }

  async getSelectedModel(){
    return this.selectedModelId
  }

  async setAssistantProvider(provider: string) {
    return this.modelManager.setAssistantProvider(provider)
  }

  async setModel(modelId: string, provider?: string, allowedModels: string[] = []) {
    return this.modelManager.setModel(modelId, allowedModels, provider)
  }

  async handleUnsupportedModel(originalError?: string): Promise<void> {
    const failed = this.selectedModel
    const failedName = failed?.displayName || this.selectedModelId || 'The selected model'

    const warn = async (message: string, restoredId?: string) => {
      try {
        await this.call('assistantState' as any, 'reportError', {
          code: 'MODEL_TOOLS_UNSUPPORTED',
          message,
          status: 0,
          details: { failedModel: failed?.id, restoredModel: restoredId, originalError }
        })
      } catch (e) {
        remixAILogger.warn('[RemixAI Plugin] reportError(MODEL_TOOLS_UNSUPPORTED) failed', e)
      }
    }

    // Warn first, refine after. The chat reads the notice as soon as the
    // request resolves, which can be before the rollback finishes — without
    // this the user would briefly get the generic "request not sent" fallback
    // instead of the real reason.
    await warn(`${failedName} cannot call tools, which the assistant requires.`)

    let restored: AIModel | null = null
    try {
      restored = await this.modelManager.revertToPreviousModel()
    } catch (e) {
      remixAILogger.warn('[RemixAI Plugin] revert after tool_use_unsupported failed', e)
    }

    await warn(
      restored
        ? `${failedName} cannot call tools, which the assistant requires. Switched back to ${restored.displayName}.`
        : `${failedName} cannot call tools, which the assistant requires. Pick a model that supports tool calling.`,
      restored?.id
    )
  }

  async setOllamaModel(ollamaModelName: string) {
    return this.modelManager.setOllamaModel(ollamaModelName)
  }

  async getModelAccess(): Promise<string[]> {
    const models = await this.permissionChecker.getModelAccess()
    if (models.length > 0) return models
    // No literal fallback. Empty list is a valid signal: the picker will
    // show locked rows and clicking opens the planManager.
    return []
  }

  async getOllamaModels(): Promise<{ name: string; supported: boolean }[]> {
    return this.modelManager.getOllamaModels()
  }

  isChatRequestPending(){
    return this.chatRequestBuffer != null
  }

  resetChatRequestBuffer() {
    this.chatRequestBuffer = null
  }

  // MCP Server Management Methods (delegated to MCPServerManager)
  async addMCPServer(server: IMCPServer): Promise<void> {
    return this.mcpManager.addServer(server)
  }

  async removeMCPServer(serverName: string): Promise<void> {
    return this.mcpManager.removeServer(serverName)
  }

  getMCPConnectionStatus(): IMCPConnectionStatus[] {
    return this.mcpManager.getConnectionStatus()
  }

  async getMCPResources(): Promise<Record<string, any[]>> {
    return this.mcpManager.getResources()
  }

  async getMCPTools(): Promise<Record<string, any[]>> {
    return this.mcpManager.getTools()
  }

  async executeMCPTool(serverName: string, toolName: string, arguments_: Record<string, any>): Promise<any> {
    return this.mcpManager.executeTool(serverName, toolName, arguments_)
  }

  async enableMCPEnhancement(): Promise<void> {
    this.mcpEnabled = true;
    this.emit('mcpEnabled')
    this.publishRouteStatus()

    if (!this.mcpServers || this.mcpServers.length === 0) {
      return;
    }

    if (!this.mcpInferencer) {
      this.mcpInferencer = new MCPInferencer(this.mcpServers, undefined, undefined, this.remixMCPServer, this.remoteInferencer, this.getMcpAuthToken);
      this.mcpInferencer.event.on('mcpServerConnected', (serverName: string) => {
      })
      this.mcpInferencer.event.on('mcpServerError', (serverName: string, error: Error) => {
      })
      this.mcpInferencer.event.on('onInference', () => {
        this.isInferencing = true
      })
      this.mcpInferencer.event.on('onInferenceDone', () => {
        this.isInferencing = false
      })

      await this.mcpInferencer.connectAllServers();
    }

    if (this.deepAgentEnabled && this.remixMCPServer) {
      await this.deepAgentManager.reinitialize()
    }
  }

  async disableMCPEnhancement(): Promise<void> {
    this.mcpEnabled = false;
    this.emit('mcpDisabled')
    this.publishRouteStatus()

    if (this.mcpInferencer) {
      for (const server of this.mcpServers) {
        try {
          await this.mcpInferencer.removeMCPServer(server.name)
        } catch (err) {
        }
      }
      this.mcpInferencer = null
    }

    // Reinitialize DeepAgent without MCP inferencer
    if (this.deepAgentEnabled && this.remixMCPServer) {
      await this.deepAgentManager.reinitialize()
    }
  }

  isMCPEnabled(): boolean {
    return this.mcpEnabled;
  }

  getIMCPServers(): IMCPServer[] {
    return this.mcpServers;
  }

  async enableDeepAgent(): Promise<void> {
    return this.deepAgentManager.enable()
  }

  async disableDeepAgent(): Promise<void> {
    return this.deepAgentManager.disable()
  }

  isDeepAgentEnabled(): boolean {
    return this.deepAgentManager.isEnabled()
  }

  setDeepAgentThread(conversationId: string): void {
    this.deepAgentManager.setThread(conversationId)
  }

  respondToToolApproval(response: { requestId: string; approved: boolean; modifiedArgs?: Record<string, any> }): void {
    this.deepAgentManager.respondToToolApproval(response)
  }

  clearCaches(){
    if (this.mcpInferencer){
      this.mcpInferencer.resetResourceCache()
    }
  }

  async cancelRequest(historyMessages?: Array<{ role: 'user' | 'assistant'; content: string }>): Promise<void> {
    if (this.deepAgentEnabled && this.deepAgentInferencer) {
      // Forward the current chat history so the post-reinit DeepAgent
      // thread can be seeded with the prior turns instead of starting
      // amnesiac. We AWAIT here so that any subsequent answer() dispatch
      // from the UI (e.g. user immediately retypes a new prompt) lands
      // on the rebuilt inferencer rather than racing the old one.
      // See DeepAgentManager.cancelRequest() for details.
      await this.deepAgentManager.cancelRequest(historyMessages)
    } else if (this.mcpEnabled && this.mcpInferencer) {
      this.mcpInferencer.cancelRequest()
    } else if (this.remoteInferencer) {
      (this.remoteInferencer as RemoteInferencer).cancelRequest()
    }
    // Emit requestCancelled event to notify other components (like code analysis popover)
    // that a user-initiated cancellation occurred and the AI is now available again
    this.emit('requestCancelled')
  }

  private async refreshMCPServersOnAuthChange(authState: any): Promise<void> {
    return this.mcpManager.refreshOnAuthChange(authState)
  }

  private async checkMCPAccess(): Promise<{ hasBasicMcp: boolean; hasWebSearch: boolean; isBetaUser: boolean }> {
    return this.permissionChecker.checkMCPAccess()
  }

  private waitForMCPServersReady(timeout: number = 30000): Promise<void> {
    return this.mcpManager.waitForServersReady(timeout)
  }

  private async resetMCPServersToDefault(): Promise<void> {
    return this.mcpManager.resetToDefaultWithReinit()
  }

  async isUsingOwnApiKey(): Promise<boolean> {
    return this.deepAgentManager.isUsingOwnApiKey()
  }

  async getApiKeyStatus(): Promise<{ provider: string; usingOwnKey: boolean }> {
    const usingOwnKey = await this.deepAgentManager.isUsingOwnApiKey()
    return {
      provider: this.selectedModel.provider,
      usingOwnKey
    }
  }

  async fallbackToProxy(): Promise<void> {
    return this.deepAgentManager.fallbackToProxy()
  }
}
