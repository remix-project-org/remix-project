import { remixAILogger, shouldRequireApproval, isConsentTool, getToolMetadata, screenshotConsent, screenshotBuffer, SCREENSHOT_MARKER_RE, SCREEN_CAPTURE_SETTING, type ToolApprovalRequest, REMIX_BRIDGE_PLAYBOOK, REMIX_BRIDGE_KNOWHOW_VERSION, listRemixBridgePrompts, getRemixBridgePrompt, REMIX_BRIDGE_PROMPTS, mapRemixAgentRequest, flashElement } from '@remix/remix-ai-core'
import type { RemixMCPServer } from '@remix/remix-ai-core'
import { describeToolCall, activityTarget, followsFile, TX_TOOLS, type ClaudeActivityItem, type ClaudeActivityState, type ClaudeActivityTarget, type ClaudeInboxItem, type ClaudeSessionSummary } from './claudeActivity'

/**
 * Browser end of the "Bring your own Claude" bridge.
 *
 * Holds a WebSocket to the Remix API relay (`mcp-gateway` /ide/browser). The
 * relay forwards MCP requests coming from the user's own agent (Claude Code,
 * via the local `@remix-project/claude-bridge` channel or the remote HTTP MCP
 * endpoint) to this tab, where they run through the in-browser RemixMCPServer
 * — the same tools RemixAI uses. By default Claude works without further
 * prompts in Remix; with approvals set to 'always' each change goes through
 * the IDE's normal approval cards first. When "route chat" is on, prompts typed in the AI panel
 * are sent to the agent instead of Remix's hosted models, and its replies are
 * streamed back into the chat.
 */

export type ClaudeBridgeState = 'off' | 'connecting' | 'connected' | 'signed-out' | 'forbidden' | 'error'

export interface ClaudeBridgeAgent {
  id: string
  client: string
  version?: string
  channels: boolean
  cwd?: string
  connectedAt: number
}

/** An app connected through OAuth (Claude Desktop, claude.ai, …); revocable from the IDE. */
export interface ClaudeBridgeGrant {
  id: string
  clientName: string
  redirectHost: string
  createdAt: number
  lastUsedAt: number
}

export interface ClaudeBridgeStatus {
  enabled: boolean
  state: ClaudeBridgeState
  routeChat: boolean
  chatActive: boolean
  bridgeToken: string | null
  tokenExpiresInDays: number | null
  agents: ClaudeBridgeAgent[]
  grants: ClaudeBridgeGrant[]
  /** Grants with a disconnect request in flight. */
  revokingGrants: string[]
  grantError: string | null
  userId: string | null
  feature: string | null
  error: string | null
  relayUrl: string
  agentRelayUrl: string
  httpMcpUrl: string
  lastActivity: { tool: string; at: number; ok: boolean } | null
  toolCalls: number
  /** 'auto': Claude works without prompts in Remix (wallets still confirm real transactions); 'always': ask for every change. */
  approvals: ClaudeBridgeApprovals
  /** Claude made a tool call in the last few seconds or one is running. */
  working: boolean
  paused: boolean
  /** Set when an entry point (top bar, home tab) asked to open the connect wizard. */
  wizardRequestedAt: number | null
  activityRequestedAt: number | null
  /** Claude apps that reached Remix through the gateway since this tab connected (latest first). */
  seen: ClaudeBridgeSeen[]
}

export interface ClaudeBridgeSeen { client: string; grantId: string | null; at: number }

export type ClaudeBridgeApprovals = 'auto' | 'always'

export interface ClaudeBridgeManagerDeps {
  plugin: {
    emit: (event: string, ...args: any[]) => void
    call: (plugin: string, method: string, ...args: any[]) => Promise<any>
  }
  getRemixMCPServer: () => RemixMCPServer | undefined
  getToken: () => Promise<string | null>
  mcpBaseUrl: () => string
  /** Bring the Claude console into view when Claude starts working. */
  revealConsole?: () => Promise<void>
}

const LS_ENABLED = 'remix.claudeBridge.enabled'
const LS_ROUTE = 'remix.claudeBridge.routeChat'
const LS_APPROVALS = 'remix.claudeBridge.approvals'
const LS_FOLLOW = 'remix.claudeBridge.follow'
const LS_SESSIONS = 'remix.claudeBridge.sessions'
const SESSIONS_MAX = 10
const SESSION_ITEMS_MAX = 60
const INBOX_MAX = 20
const INBOX_TEXT_MAX = 20_000
/** A transaction step still running after this long on a wallet provider is waiting for the user to confirm. */
const WALLET_WAIT_MS = 1500
const APPROVAL_TIMEOUT_MS = 5 * 60_000
const ACTIVITY_MAX = 100
/** Calls this close together belong to one working session. */
const ACTIVITY_SESSION_GAP_MS = 10 * 60_000
const WORKING_WINDOW_MS = 15_000
const PREAPPROVAL_TTL_MS = 60_000
const SNAPSHOT_MAX_FILES = 400
const SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024
const SNAPSHOT_SKIP = new Set(['.deps', 'node_modules', '.git', 'artifacts', 'cache', 'out', '.states'])

/** Tools this bridge adds on top of RemixMCPServer: whole-file writes and bulk sync for local agents. */
const BRIDGE_TOOLS = [
  {
    name: 'file_write',
    description: 'Create or overwrite a file in the current Remix workspace with the given content. Parent folders are created as needed.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative path, e.g. contracts/Token.sol' },
        content: { type: 'string', description: 'Full new file content' }
      },
      required: ['path', 'content']
    }
  },
  {
    name: 'workspace_snapshot',
    description: 'Return every text file of the current Remix workspace (or a sub-folder) as a {path: content} map. Skips .deps, node_modules, artifacts.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Folder to snapshot (default: workspace root)' } }
    }
  },
  {
    name: 'workspace_write_files',
    description: 'Write many files into the current Remix workspace at once ({path: content} map).',
    inputSchema: {
      type: 'object',
      properties: { files: { type: 'object', additionalProperties: { type: 'string' } } },
      required: ['files']
    }
  }
]
/** Read-only helpers RemixAI's own agent has as LangChain tools, plus EthSkills and the DApp proxy. */
const KNOWHOW_TOOLS = [
  {
    name: 'get_current_file',
    description: 'Path of the file currently active in the Remix editor. Use it when the user says "this file" or "my contract".',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_opened_files',
    description: 'Paths of all files open in Remix editor tabs.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_contract_abi',
    description: 'ABI of a contract from the last compilation in Remix (compile first).',
    inputSchema: { type: 'object', properties: { contractName: { type: 'string', description: 'Contract name, e.g. MyToken' } }, required: ['contractName'] }
  },
  {
    name: 'remix_skills_list',
    description: 'List the curated Remix/Ethereum skills (id, name, description): OpenZeppelin, security, gas, testing, Uniswap, Chainlink, ENS, L2s and more. Load one with remix_skill before non-trivial work in that area.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Optional filter on id, name or description' } } }
  },
  {
    name: 'remix_skill',
    description: 'Load a Remix skill by id: returns its SKILL.md guide and the names of its resource files. Pass resource to read one resource file.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Skill id from remix_skills_list' },
        resource: { type: 'string', description: 'Optional resource file name to read instead of the guide' }
      },
      required: ['id']
    }
  },
  {
    name: 'remix_inbox',
    description: 'Things the user sent you from the Remix IDE with "Send to Claude": compile errors, selected code, failed transactions, questions about a line. Call it when the user says "look at what I sent", "this error", "check Remix" or similar. New items are also attached to your next Remix tool result.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'remix_dapp',
    description: 'Remix QuickDapp: generate or update a web frontend (DApp) for deployed contracts. Call with action "help" first to get every action and its parameter schema, then {action, args}.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'help, or one of the DApp tools listed by help (list_dapps, generate_dapp, update_dapp, finalize_dapp_generation, ...)' },
        args: { type: 'object', description: 'Arguments for the action, as described by help' }
      },
      required: ['action']
    }
  }
]
const BRIDGE_TOOL_NAMES = new Set([...BRIDGE_TOOLS, ...KNOWHOW_TOOLS].map(t => t.name))
const BRIDGE_SAFE_TOOLS = new Set(['remix_inbox', 'workspace_snapshot', 'get_current_file', 'get_opened_files', 'get_contract_abi', 'remix_skills_list', 'remix_skill'])
/** Server tools the bridge runs itself, so edits land in the file instead of waiting in an editor diff. */
const BRIDGE_OVERRIDE_TOOLS = new Set(['file_replace'])
/** Large DApp-generator schemas (~5k tokens) are reached through remix_dapp instead of the tool list. */
const DAPP_TOOL_NAMES = new Set(['list_dapps', 'generate_dapp', 'generate_graph_dapp', 'generate_zk_dapp', 'generate_noir_zk_dapp', 'finalize_dapp_generation', 'update_dapp', 'generate_dapp_docs', 'fetch_figma_design'])
const DAPP_SAFE_ACTIONS = new Set(['help', 'list_dapps'])
/** Tools that only make sense for RemixAI's own agent (its chat UI and model picker). */
const REMIX_AGENT_ONLY_TOOLS = new Set(['render_ui', 'list_models', 'switch_model'])
const BRIDGE_RATE_LIMIT_PER_MIN = 600
/** Keeps one tool result well under Claude Code's MCP output limit (~25k tokens). */
const MAX_RESULT_CHARS = 60_000
const UNCAPPED_TOOLS = new Set(['workspace_snapshot'])
const SERVER_WAIT_MS = 15_000

function capResult(result: any, tool: string) {
  const content = result?.content
  if (!Array.isArray(content)) return result
  const total = content.reduce((n: number, c: any) => n + (c?.type === 'text' ? (c.text?.length || 0) : 0), 0)
  if (total <= MAX_RESULT_CHARS) return result
  let budget = MAX_RESULT_CHARS
  const capped = content.map((c: any) => {
    if (c?.type !== 'text' || typeof c.text !== 'string') return c
    const text = c.text.slice(0, Math.max(0, budget))
    budget -= text.length
    return { ...c, text }
  }).filter((c: any) => c?.type !== 'text' || c.text.length)
  const hint = tool === 'file_read' ? 'Use grep_file or read_file_chunk to read the rest.' : 'Narrow the request (smaller range, filter or path) to see the rest.'
  capped.push({ type: 'text', text: `\n[Remix truncated this result: ${total} characters, showing the first ${MAX_RESULT_CHARS}. ${hint}]` })
  return { ...result, content: capped }
}

/**
 * The in-app agent swaps `[remix-screenshot:id]` markers for the picture in its next model call.
 * Claude has no such middleware, so the bridge attaches the image to the tool result itself.
 */
function attachScreenshots(result: any) {
  const content = result?.content
  if (!Array.isArray(content)) return result
  const images: any[] = []
  for (const c of content) {
    if (c?.type !== 'text' || typeof c.text !== 'string') continue
    for (const m of c.text.matchAll(SCREENSHOT_MARKER_RE)) {
      const match = /^data:([^;]+);base64,(.*)$/s.exec(screenshotBuffer.get(m[1])?.dataUrl || '')
      if (match) images.push({ type: 'image', mimeType: match[1], data: match[2] })
    }
  }
  return images.length ? { ...result, content: [...content, ...images]} : result
}

const errText = (e: any) => typeof e === 'string' ? e : e?.message || e?.error || JSON.stringify(e)

const ok = (payload: any) => ({ content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }], isError: false })
const fail = (message: string) => ({ content: [{ type: 'text', text: `Error: ${message}` }], isError: true })
/** "Claude Code (plugin:remix:remix)" → "Claude Code"; unknown → "Claude". */
const clientLabel = (client?: string) => String(client || '').replace(/\s*\(.*\)\s*$/, '').trim() || 'Claude'
const resultText = (result: any) => String((result?.content || []).find((c: any) => c?.type === 'text')?.text || '').replace(/^Error:\s*/, '')

function lsGet(key: string, fallback: boolean): boolean {
  try {
    const v = window.localStorage.getItem(key)
    return v === null ? fallback : v === 'true'
  } catch {
    return fallback
  }
}
function lsSet(key: string, value: boolean) {
  try { window.localStorage.setItem(key, String(value)) } catch { /* private mode */ }
}

const CHAT_ROUTING_ENABLED = false

function lsGetJson<T>(key: string, fallback: T): T {
  try {
    const v = window.localStorage.getItem(key)
    return v ? JSON.parse(v) as T : fallback
  } catch {
    return fallback
  }
}

/** How Claude reads items sent from the IDE, both attached to a tool result and from remix_inbox. */
function inboxMessage(items: ClaudeInboxItem[], attached: boolean): string {
  const head = attached
    ? `📌 The user sent you ${items.length === 1 ? 'something' : `${items.length} things`} from the Remix IDE ("Send to Claude") while you were working. Finish the step you are on, then treat this as their next request:`
    : `The user sent you ${items.length === 1 ? 'this' : `these ${items.length} items`} from the Remix IDE ("Send to Claude"). Treat it as their request:`
  const body = items.map((it, i) => {
    // The title is usually the text's first line: don't repeat it
    const title = it.text.replace(/\s+/g, ' ').startsWith(it.title) ? '' : `${it.title}\n`
    return `${items.length > 1 ? `${i + 1}. ` : ''}${it.source ? `[from ${it.source}] ` : ''}${title}${it.text}`
  }).join('\n\n')
  return `${head}\n\n${body}`
}

export class ClaudeBridgeManager {
  private ws: WebSocket | null = null
  private enabled = false
  private routeChat = true
  private state: ClaudeBridgeState = 'off'
  private bridgeToken: string | null = null
  private tokenExpiresInDays: number | null = null
  private agents: ClaudeBridgeAgent[] = []
  private grants: ClaudeBridgeGrant[] = []
  private seen: ClaudeBridgeSeen[] = []
  private revoking = new Set<string>()
  private grantError: string | null = null
  private userId: string | null = null
  private feature: string | null = null
  private error: string | null = null
  private lastActivity: ClaudeBridgeStatus['lastActivity'] = null
  private toolCalls = 0
  /** Blockchain data lookups the gateway answers itself, keyed by its call id (start → end). */
  private serviceCalls = new Map<string, ClaudeActivityItem>()
  private reconnectTimer: any = null
  private backoff = 1000
  private activeChat: { chatId: string; text: string; startedAt: number } | null = null
  private approvals = new Map<string, { resolve: (approved: boolean) => void; timer: any }>()
  /** request_id -> Claude Code's permission prompt mirrored as an IDE approval card. */
  private agentPermissions = new Map<string, string>()
  /** Tools the user just allowed via Claude Code's own permission prompt; skips a second IDE prompt. */
  private preApproved = new Map<string, number>()
  private approvalMode: ClaudeBridgeApprovals = 'auto'
  private activity: ClaudeActivityItem[] = []
  private paused = false
  private sessionStartedAt: number | null = null
  private lastCallAt = 0
  private workingTimer: any = null
  private wizardRequestedAt: number | null = null
  private activityRequestedAt: number | null = null
  private sessions: ClaudeSessionSummary[] = lsGetJson<ClaudeSessionSummary[]>(LS_SESSIONS, [])
  private inbox: ClaudeInboxItem[] = []
  private follow = lsGet(LS_FOLLOW, true)
  private baseTitle: string | null = null

  constructor(private deps: ClaudeBridgeManagerDeps) {
    this.enabled = lsGet(LS_ENABLED, false)
    this.routeChat = lsGet(LS_ROUTE, true)
    try { if (window.localStorage.getItem(LS_APPROVALS) === 'always') this.approvalMode = 'always' } catch { /* private mode */ }
  }

  // ------------------------------------------------------------------ public

  /** Called once the plugin (and its MCP server) is ready. */
  start() {
    if (this.enabled) void this.connect()
  }

  async enable(): Promise<ClaudeBridgeStatus> {
    this.enabled = true
    lsSet(LS_ENABLED, true)
    await this.connect()
    return this.getStatus()
  }

  disable(): ClaudeBridgeStatus {
    this.enabled = false
    lsSet(LS_ENABLED, false)
    // Lets the gateway tell Claude that the user switched Claude mode off, rather than "no tab open"
    this.send({ type: 'mode_off' })
    this.finishChat('Claude Code bridge was turned off.')
    this.teardown('off')
    return this.getStatus()
  }

  setRouteChat(on: boolean): ClaudeBridgeStatus {
    this.routeChat = !!on
    lsSet(LS_ROUTE, this.routeChat)
    this.changed()
    return this.getStatus()
  }

  setApprovals(mode: ClaudeBridgeApprovals): ClaudeBridgeStatus {
    this.approvalMode = mode === 'always' ? 'always' : 'auto'
    try { window.localStorage.setItem(LS_APPROVALS, this.approvalMode) } catch { /* private mode */ }
    this.changed()
    return this.getStatus()
  }

  /** While paused every tool call is refused with a message telling Claude to wait. */
  setPaused(on: boolean): ClaudeBridgeStatus {
    this.paused = !!on
    this.activityChanged()
    this.changed()
    return this.getStatus()
  }

  getActivity(): ClaudeActivityState {
    return {
      items: this.activity,
      working: this.isWorking(),
      paused: this.paused,
      sessionStartedAt: this.sessionStartedAt,
      sessions: this.sessions,
      inbox: this.inbox,
      follow: this.follow
    }
  }

  clearActivity(): ClaudeActivityState {
    this.archiveSession()
    this.inbox = this.inbox.filter(i => !i.deliveredAt)
    this.activity = this.activity.filter(a => a.status === 'running')
    this.sessionStartedAt = null
    this.activityChanged()
    return this.getActivity()
  }

  /** Follow Claude: the editor and side panel go where Claude works. */
  setFollow(on: boolean): ClaudeActivityState {
    this.follow = !!on
    lsSet(LS_FOLLOW, this.follow)
    this.activityChanged()
    return this.getActivity()
  }

  /** "Send to Claude": queue something for the user's Claude; it reaches Claude with its next Remix call or via remix_inbox. */
  sendToClaude(text: string, meta: { title?: string; source?: string } = {}): ClaudeInboxItem {
    const clean = String(text || '').trim()
    const firstLine = clean.split('\n').find(l => l.trim()) || 'Request from Remix'
    const item: ClaudeInboxItem = {
      id: `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      title: (meta.title || firstLine).replace(/\s+/g, ' ').slice(0, 120),
      text: clean.slice(0, INBOX_TEXT_MAX),
      source: meta.source,
      at: Date.now()
    }
    this.inbox = [...this.inbox, item].slice(-INBOX_MAX)
    this.activityChanged()
    return item
  }

  removeInboxItem(id: string): ClaudeActivityState {
    this.inbox = this.inbox.filter(i => i.id !== id)
    this.activityChanged()
    return this.getActivity()
  }

  /** Clicking a step: show its file or plugin panel. */
  async openTarget(target: ClaudeActivityTarget | undefined) {
    if (!target) return
    if (target.panel) await this.showPanel(target.panel, true)
    if (target.file) await this.deps.plugin.call('fileManager', 'open', target.file).catch(() => {})
  }

  requestWizard(): ClaudeBridgeStatus {
    this.wizardRequestedAt = Date.now()
    this.deps.plugin.emit('claudeBridgeWizardRequested')
    this.changed()
    return this.getStatus()
  }

  /** Asks the AI panel to bring the activity timeline into view (top bar pill, end of the wizard). */
  requestActivity(): ClaudeBridgeStatus {
    this.activityRequestedAt = Date.now()
    this.deps.plugin.emit('claudeBridgeActivityRequested')
    this.changed()
    return this.getStatus()
  }

  rotateToken() {
    this.send({ type: 'rotate_token' })
  }

  revokeGrant(grantId: string) {
    // Keep the row until the gateway confirms, so a failed revoke can't look like it worked
    if (!this.send({ type: 'revoke_grant', grantId })) {
      this.grantError = 'Not connected to Remix right now. Try again in a moment.'
      this.changed()
      return
    }
    this.revoking.add(grantId)
    this.grantError = null
    this.changed()
  }

  /** Chat goes to the user's agent instead of hosted models. */
  isChatRouteActive(): boolean {
    // Experimental (remix-live channels); off until we bring it back
    if (!CHAT_ROUTING_ENABLED) return false
    return this.enabled && this.routeChat && this.state === 'connected' && this.agents.some(a => a.channels)
  }

  getStatus(): ClaudeBridgeStatus {
    const base = this.deps.mcpBaseUrl().replace(/\/+$/, '')
    const wsBase = base.replace(/^http/, 'ws')
    return {
      enabled: this.enabled,
      state: this.state,
      routeChat: this.routeChat,
      chatActive: this.isChatRouteActive(),
      bridgeToken: this.bridgeToken,
      tokenExpiresInDays: this.tokenExpiresInDays,
      agents: this.agents,
      grants: this.grants,
      revokingGrants: [...this.revoking],
      grantError: this.grantError,
      userId: this.userId,
      feature: this.feature,
      error: this.error,
      relayUrl: `${wsBase}/ide/browser`,
      agentRelayUrl: `${wsBase}/ide/agent`,
      httpMcpUrl: `${base}/ide/mcp`,
      lastActivity: this.lastActivity,
      toolCalls: this.toolCalls,
      approvals: this.approvalMode,
      working: this.isWorking(),
      paused: this.paused,
      wizardRequestedAt: this.wizardRequestedAt,
      activityRequestedAt: this.activityRequestedAt,
      seen: this.seen
    }
  }

  /**
   * Send a chat prompt to the agent. Returns '' so the chat UI opens an empty
   * bubble that is filled by onStreamResult/onStreamComplete as replies arrive.
   */
  sendChat(prompt: string, meta: Record<string, any> = {}): string {
    if (this.activeChat) this.finishChat()
    const chatId = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    this.activeChat = { chatId, text: '', startedAt: Date.now() }
    this.send({ type: 'chat', chatId, text: mapRemixAgentRequest(prompt), meta })
    this.deps.plugin.emit('onToolCall', { toolName: 'claude_code', toolUIString: 'Claude Code is working…', status: 'start' })
    return ''
  }

  cancel() {
    if (!this.activeChat) return
    this.send({ type: 'cancel', chatId: this.activeChat.chatId })
    this.activeChat = null
    this.cancelApprovals()
  }

  /** Returns true when the approval belonged to the bridge. */
  respondToToolApproval(response: { requestId: string; approved: boolean }): boolean {
    const local = this.approvals.get(response.requestId)
    if (local) {
      clearTimeout(local.timer)
      this.approvals.delete(response.requestId)
      local.resolve(!!response.approved)
      return true
    }
    const toolName = this.agentPermissions.get(response.requestId)
    if (toolName !== undefined) {
      this.agentPermissions.delete(response.requestId)
      const requestId = response.requestId.replace(/^cbp_/, '')
      this.send({ type: 'permission', request_id: requestId, behavior: response.approved ? 'allow' : 'deny' })
      const bare = toolName.replace(/^mcp__.+?__/, '')
      if (response.approved && bare !== toolName) this.preApproved.set(bare, Date.now() + PREAPPROVAL_TTL_MS)
      return true
    }
    return false
  }

  /** Auth changed (login, logout, token refresh). */
  async onAuthChanged() {
    if (!this.enabled) return
    const token = await this.deps.getToken()
    if (!token) {
      this.teardown('signed-out')
      return
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.state === 'connected') {
      this.send({ type: 'token', token })
    } else {
      this.teardown(this.state)
      await this.connect()
    }
  }

  // ---------------------------------------------------------------- transport

  private async connect() {
    if (!this.enabled) return
    clearTimeout(this.reconnectTimer)
    const token = await this.deps.getToken()
    if (!token) {
      this.setState('signed-out', 'Sign in to Remix to use Claude Code with your workspace.')
      return
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return
    this.setState('connecting', null)
    const ws = new WebSocket(this.getStatus().relayUrl)
    this.ws = ws
    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'hello',
        token,
        info: { app: 'remix-ide', url: window.location.origin, ua: navigator.userAgent.slice(0, 120) }
      }))
    }
    ws.onmessage = (ev) => {
      let msg: any
      try { msg = JSON.parse(String(ev.data)) } catch { return }
      void this.handle(msg)
    }
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      this.ws = null
      this.cancelApprovals()
      if (ev.code === 4401) return this.setState('signed-out', ev.reason || 'Your session expired. Sign in again.')
      if (ev.code === 4403) return this.setState('forbidden', ev.reason || 'Your plan does not include the Claude Code bridge.')
      if (!this.enabled) return
      this.setState('error', 'Disconnected from Remix relay, reconnecting…')
      const wait = this.backoff
      this.backoff = Math.min(this.backoff * 2, 30_000)
      this.reconnectTimer = setTimeout(() => void this.connect(), wait)
    }
    ws.onerror = () => { /* onclose follows */ }
  }

  private teardown(state: ClaudeBridgeState) {
    clearTimeout(this.reconnectTimer)
    const ws = this.ws
    this.ws = null
    this.agents = []
    this.cancelApprovals()
    try { ws?.close(1000, 'bye') } catch { /* already closed */ }
    this.setState(state, null)
  }

  private send(msg: any): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(msg))
    return true
  }

  private setState(state: ClaudeBridgeState, error: string | null) {
    this.state = state
    this.error = error
    this.changed()
  }

  private changed() {
    this.updateTitle()
    this.deps.plugin.emit('claudeBridgeStatusChanged', this.getStatus())
  }

  private async handle(msg: any) {
    switch (msg.type) {
    case 'ready':
      this.backoff = 1000
      this.userId = msg.userId != null ? String(msg.userId) : null
      this.feature = msg.feature || null
      this.bridgeToken = msg.bridgeToken || null
      this.tokenExpiresInDays = msg.tokenExpiresInDays ?? null
      this.agents = msg.agents || []
      this.send({ type: 'focus' })
      this.setState('connected', null)
      break
    case 'token_issued':
      this.bridgeToken = msg.bridgeToken || this.bridgeToken
      this.tokenExpiresInDays = msg.tokenExpiresInDays ?? this.tokenExpiresInDays
      this.changed()
      break
    case 'agents': {
      const hadChannel = this.agents.some(a => a.channels)
      this.agents = msg.agents || []
      if (hadChannel && !this.agents.some(a => a.channels)) this.finishChat('Claude Code disconnected.')
      this.changed()
      break
    }
    case 'client_seen': {
      const at = Number(msg.at) || Date.now()
      const entry: ClaudeBridgeSeen = { client: String(msg.client || 'Claude'), grantId: msg.grantId || null, at }
      this.seen = [entry, ...this.seen.filter(x => (x.grantId || x.client) !== (entry.grantId || entry.client))].slice(0, 20)
      if (entry.grantId) this.grants = this.grants.map(g => g.id === entry.grantId ? { ...g, lastUsedAt: Math.max(g.lastUsedAt, at) } : g)
      this.changed()
      break
    }
    case 'grants':
      this.grants = Array.isArray(msg.grants) ? msg.grants : []
      this.revoking.clear()
      this.changed()
      break
    case 'rpc': {
      const response = await this.handleRpc(msg.message, msg.source, msg.client)
      this.send({ type: 'rpc_result', id: msg.id, response })
      break
    }
    case 'service_call':
      this.handleServiceCall(msg)
      break
    case 'progress':
      if (this.activeChat && msg.chatId === this.activeChat.chatId && msg.text) {
        this.deps.plugin.emit('onToolCall', { toolName: 'claude_code', toolUIString: String(msg.text).slice(0, 140), status: 'start' })
      }
      break
    case 'reply':
      this.handleReply(msg)
      break
    case 'permission_request':
      this.handleAgentPermission(msg)
      break
    case 'permission_resolved': {
      const id = `cbp_${msg.request_id}`
      if (this.agentPermissions.delete(id)) this.deps.plugin.emit('onToolApprovalCancelled', { requestIds: [id]})
      break
    }
    case 'error':
      remixAILogger.warn('[ClaudeBridge] relay error:', msg.message || msg.error)
      if (msg.error === 'revoke_failed') {
        this.grantError = msg.message || 'Could not disconnect this app.'
        this.changed()
      } else if (msg.code === 'feature_required') this.setState('forbidden', msg.message)
      else if (msg.error === 'no_channel_agent') this.finishChat('Claude Code is not connected in channel mode.')
      break
    }
  }

  // ------------------------------------------------------------------- chat

  private handleReply(msg: any) {
    const chat = this.activeChat
    if (msg.error) {
      this.finishChat(msg.error === 'no_channel_agent'
        ? 'No Claude Code session is listening. Start it with `claude --dangerously-load-development-channels server:remix`.'
        : `Claude Code bridge error: ${msg.error}`)
      return
    }
    if (!chat || (msg.chatId && msg.chatId !== chat.chatId)) {
      // Unsolicited message (e.g. Claude finished something the user started in the terminal).
      this.deps.plugin.call('notification', 'toast', `Claude Code: ${String(msg.text).slice(0, 200)}`).catch(() => {})
      return
    }
    const chunk = (chat.text ? '\n\n' : '') + String(msg.text ?? '')
    chat.text += chunk
    this.deps.plugin.emit('onToolCall', { toolName: 'claude_code', status: 'end' })
    this.deps.plugin.emit('onStreamResult', { content: chunk })
    if (msg.final !== false) this.finishChat()
  }

  private finishChat(notice?: string) {
    const chat = this.activeChat
    if (!chat) return
    this.activeChat = null
    if (notice) {
      const chunk = (chat.text ? '\n\n' : '') + `_${notice}_`
      chat.text += chunk
      this.deps.plugin.emit('onStreamResult', { content: chunk })
    }
    this.deps.plugin.emit('onToolCall', { toolName: 'claude_code', status: 'end' })
    this.deps.plugin.emit('onStreamComplete', chat.text)
  }

  // -------------------------------------------------------------- approvals

  private handleAgentPermission(msg: any) {
    const requestId = `cbp_${msg.request_id}`
    const toolName = String(msg.tool_name || 'tool')
    this.agentPermissions.set(requestId, toolName)
    let toolArgs: Record<string, any> = {}
    try { toolArgs = msg.input_preview ? JSON.parse(msg.input_preview) : {} } catch { toolArgs = { input: msg.input_preview } }
    const bare = toolName.replace(/^mcp__.+?__/, '')
    const meta = getToolMetadata(bare)
    const request: ToolApprovalRequest = {
      requestId,
      toolName: `Claude Code · ${toolName}`,
      toolArgs,
      toolDescription: msg.description || `Claude Code wants to run ${toolName}`,
      category: meta.category,
      risk: meta.risk,
      timestamp: Date.now()
    }
    this.surfaceApproval(request)
  }

  private async requireApproval(toolName: string, args: any): Promise<boolean> {
    // The user said "go" when connecting Claude; real transactions are still confirmed in their wallet
    if (this.approvalMode === 'auto') return true
    if (BRIDGE_SAFE_TOOLS.has(toolName)) return true
    if (!shouldRequireApproval(toolName, 'ask_risky') && !isConsentTool(toolName)) return true
    const pre = this.preApproved.get(toolName)
    if (pre && pre > Date.now()) {
      this.preApproved.delete(toolName)
      return true
    }
    const meta = BRIDGE_TOOL_NAMES.has(toolName) ? { category: 'file_write' as const, risk: 'high' as const } : getToolMetadata(toolName)
    const requestId = `cb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const request: ToolApprovalRequest = {
      requestId,
      toolName,
      toolArgs: args || {},
      toolDescription: `Requested by Claude Code (your local agent)`,
      category: meta.category,
      risk: meta.risk,
      timestamp: Date.now()
    }
    if (toolName === 'file_write' && typeof args?.path === 'string') {
      request.filePath = args.path
      request.proposedContent = String(args.content ?? '')
      request.existingContent = await this.deps.plugin.call('fileManager', 'readFile', args.path).catch(() => '')
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.approvals.delete(requestId)
        this.deps.plugin.emit('onToolApprovalCancelled', { requestIds: [requestId]})
        resolve(false)
      }, APPROVAL_TIMEOUT_MS)
      this.approvals.set(requestId, { resolve, timer })
      this.surfaceApproval(request)
    })
  }

  /**
   * Screen capture is a privacy question, so auto mode cannot answer it: it needs the saved
   * "always" setting, or a per-call approval card (approval mode "always", already shown by now).
   */
  private async screenCaptureConsent(): Promise<'granted' | 'never' | 'missing'> {
    const policy = await this.deps.plugin.call('settings' as any, 'get' as any, `settings/${SCREEN_CAPTURE_SETTING}`).catch(() => 'ask')
    if (policy === 'never') return 'never'
    if (policy === 'always' || this.approvalMode !== 'auto') return 'granted'
    return 'missing'
  }

  private surfaceApproval(request: ToolApprovalRequest) {
    request.origin = 'claude-bridge'
    this.deps.plugin.emit('onToolApprovalRequired', request)
    if (!this.activeChat) {
      // Started from the terminal: make sure the user can see the card.
      this.deps.plugin.call('menuicons', 'select', 'remixaiassistant').catch(() => {})
      this.deps.plugin.call('notification', 'toast', `Claude Code wants to run ${request.toolName}. Review it in the RemixAI panel.`).catch(() => {})
    }
  }

  private cancelApprovals() {
    const ids = [...this.approvals.keys(), ...this.agentPermissions.keys()]
    for (const [, a] of this.approvals) { clearTimeout(a.timer); a.resolve(false) }
    this.approvals.clear()
    this.agentPermissions.clear()
    if (ids.length) this.deps.plugin.emit('onToolApprovalCancelled', { requestIds: ids })
  }

  // -------------------------------------------------------------------- rpc

  private async handleRpc(message: any, source?: string, client?: string): Promise<any> {
    const id = message?.id
    // Remix know-how is served without the tool server so it is available as soon as the tab connects
    if (message.method === 'bridge/instructions') {
      return { jsonrpc: '2.0', id, result: { instructions: REMIX_BRIDGE_PLAYBOOK, version: REMIX_BRIDGE_KNOWHOW_VERSION } }
    }
    if (message.method === 'prompts/list') {
      const has = await this.featureChecker()
      return { jsonrpc: '2.0', id, result: { prompts: listRemixBridgePrompts(has) } }
    }
    if (message.method === 'prompts/get') {
      const prompt = getRemixBridgePrompt(message.params?.name, message.params?.arguments || {})
      if (!prompt) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${message.params?.name}` } }
      return { jsonrpc: '2.0', id, result: prompt }
    }
    const server = await this.waitForServer()
    if (!server) return { jsonrpc: '2.0', id, error: { code: -32603, message: 'Remix tools are still loading, retry in a moment.' } }
    try {
      if (message.method === 'tools/list') {
        const res: any = await server.handleMessage(message)
        const hidden = (n: string) => BRIDGE_TOOL_NAMES.has(n) || DAPP_TOOL_NAMES.has(n) || REMIX_AGENT_ONLY_TOOLS.has(n)
        const tools = [...(res?.result?.tools || []).filter((t: any) => !hidden(t.name)), ...BRIDGE_TOOLS, ...KNOWHOW_TOOLS]
        return { jsonrpc: '2.0', id, result: { tools } }
      }
      if (message.method !== 'tools/call') {
        const res: any = await server.handleMessage(message)
        // Remix ranks resources 0–10 internally; MCP clients require priority in 0–1 and reject the whole list otherwise
        if (Array.isArray(res?.result?.resources)) {
          const resources = res.result.resources.map((r: any) => {
            const p = r?.annotations?.priority
            return typeof p === 'number' && p > 1 ? { ...r, annotations: { ...r.annotations, priority: Math.min(p / 10, 1) } } : r
          })
          return { jsonrpc: '2.0', ...res, result: { ...res.result, resources }, id }
        }
        return { jsonrpc: '2.0', ...res, id }
      }

      const name: string = message.params?.name
      const args = message.params?.arguments || {}
      const inChat = !!this.activeChat
      if (inChat) this.deps.plugin.emit('onToolCall', { toolName: name, toolInput: args, status: 'start' })
      // remix_dapp is a proxy: approval and execution follow the DApp tool it names
      const isDapp = name === 'remix_dapp'
      const action: string = isDapp ? String(args.action || '') : name
      const callArgs = isDapp ? (args.args && typeof args.args === 'object' ? args.args : {}) : args
      const item = this.startActivity(isDapp && action !== 'help' ? action : name, isDapp && action !== 'help' ? callArgs : args, clientLabel(client))
      if (this.paused) {
        this.endActivity(item, 'paused')
        return { jsonrpc: '2.0', id, result: fail('The user paused you in the Remix IDE. Stop here, tell them what you were about to do, and wait until they press Resume in the Remix AI panel before using Remix tools again.') }
      }
      let result: any
      try {
        const unknownDapp = isDapp && action !== 'help' && !DAPP_TOOL_NAMES.has(action)
        const approved = unknownDapp || (isDapp && DAPP_SAFE_ACTIONS.has(action)) ? true : await this.requireApproval(action, callArgs)
        if (unknownDapp) {
          result = fail(`Unknown remix_dapp action "${action}". Call remix_dapp with action "help" for the list.`)
        } else if (!approved) {
          result = fail(`The user declined ${action} in the Remix IDE. Do not retry it unless they ask.`)
        } else if (isDapp && action === 'help') {
          result = await this.dappHelp(server)
        } else if (BRIDGE_TOOL_NAMES.has(action) || BRIDGE_OVERRIDE_TOOLS.has(action)) {
          result = await this.runBridgeTool(action, callArgs)
        } else {
          const consent = isConsentTool(action) ? await this.screenCaptureConsent() : 'granted'
          if (consent !== 'granted') {
            result = fail(consent === 'never'
              ? 'The user turned screen capture off for AI in Remix. Use inspect_ui or get_ui_state to read the interface instead.'
              : 'Screen capture needs the user\'s consent and they have not allowed it for Claude. Use inspect_ui or get_ui_state to read the interface instead; if a picture is really needed, ask the user to set "Approve every change" in the Remix AI panel or to allow screen capture always.')
          } else {
            // The handler only captures with consent on record; hold it for exactly this call.
            if (isConsentTool(action)) screenshotConsent.setAllowed(true)
            try {
              const res: any = await server.handleMessage({ id, method: 'tools/call', params: { name: action, arguments: callArgs, sessionId: 'claude-bridge', requestsPerMinute: BRIDGE_RATE_LIMIT_PER_MIN, approvedByCaller: true } } as any)
              result = res?.error ? fail(res.error.message) : res?.result
            } finally {
              if (isConsentTool(action)) screenshotConsent.setAllowed(false)
            }
          }
        }
        if (!UNCAPPED_TOOLS.has(action)) result = capResult(result, action)
        if (isConsentTool(action)) result = attachScreenshots(result)
        if (action !== 'remix_inbox') result = this.attachInbox(result)
      } catch (e) {
        this.endActivity(item, 'error', (e as any)?.message)
        throw e
      } finally {
        if (inChat) this.deps.plugin.emit('onToolCall', { toolName: name, toolInput: args, status: 'end' })
      }
      this.endActivity(item, result?.isError ? 'error' : 'ok', result?.isError ? resultText(result) : undefined)
      this.toolCalls++
      this.lastActivity = { tool: name, at: Date.now(), ok: !result?.isError }
      this.changed()
      remixAILogger.log('[ClaudeBridge] tool', name, 'from', source, result?.isError ? 'failed' : 'ok')
      return { jsonrpc: '2.0', id, result }
    } catch (e: any) {
      return { jsonrpc: '2.0', id, result: fail(e?.message || String(e)) }
    }
  }

  // --------------------------------------------------------------- activity

  /** Etherscan, The Graph, … lookups run on the Remix gateway, which reports them here so the timeline is complete. */
  private handleServiceCall(msg: any) {
    const id = String(msg.id || '')
    const tool = String(msg.tool || '')
    if (!id || !tool) return
    if (msg.phase === 'start') {
      if (this.serviceCalls.size > 50) this.serviceCalls.clear()
      this.serviceCalls.set(id, this.startActivity(tool, msg.args || {}, clientLabel(msg.client)))
      return
    }
    const item = this.serviceCalls.get(id)
    if (!item) return
    this.serviceCalls.delete(id)
    this.endActivity(item, msg.ok ? 'ok' : 'error', msg.ok ? undefined : String(msg.error || ''))
    this.toolCalls++
    this.lastActivity = { tool, at: Date.now(), ok: !!msg.ok }
    this.changed()
  }

  private isWorking(): boolean {
    return this.activity.some(a => a.status === 'running') || Date.now() - this.lastCallAt < WORKING_WINDOW_MS
  }

  private startActivity(tool: string, args: any, client: string): ClaudeActivityItem {
    const now = Date.now()
    const newSession = !this.sessionStartedAt || now - this.lastCallAt > ACTIVITY_SESSION_GAP_MS
    if (newSession) {
      this.archiveSession()
      this.sessionStartedAt = now
      // Make it obvious that Claude took over: bring the Claude console into view
      if (this.deps.revealConsole) this.deps.revealConsole().catch(() => {})
      else this.deps.plugin.call('menuicons', 'select', 'remixaiassistant').catch(() => {})
      this.deps.plugin.call('notification', 'toast', `${client} is working in your IDE. Follow along in the AI panel.`).catch(() => {})
    }
    const { label, detail } = describeToolCall(tool, args)
    const item: ClaudeActivityItem = {
      id: `a${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      tool, label, detail, status: 'running', client, startedAt: now, target: activityTarget(tool, args)
    }
    if (this.follow && item.target?.panel) void this.showPanel(item.target.panel, false).then(() => this.pointOut(item))
    if (TX_TOOLS.has(tool)) void this.watchWallet(item)
    this.lastCallAt = now
    this.activity = [...this.activity, item].slice(-ACTIVITY_MAX)
    this.activityChanged()
    this.changed()
    return item
  }

  private endActivity(item: ClaudeActivityItem, status: ClaudeActivityItem['status'], error?: string) {
    if (item.status !== 'running') return
    this.lastCallAt = Date.now()
    this.activity = this.activity.map(a => a.id === item.id ? { ...a, status, endedAt: Date.now(), error: error ? error.slice(0, 300) : undefined } : a)
    item.status = status
    if (this.follow && status === 'ok' && item.target?.file && followsFile(item.tool)) {
      this.deps.plugin.call('fileManager', 'open', item.target.file).catch(() => {})
      if (!item.target.panel) setTimeout(() => this.pointOut(item, '[data-id="tabs-component"]'), 300)
    }
    if (this.follow && status === 'ok' && TX_TOOLS.has(item.tool) && item.tool !== 'call_contract') {
      setTimeout(() => this.pointOut(item, '[data-id="terminalJournal"]', 'The transaction shows up here.'), 300)
    }
    this.activityChanged()
    // Let the "working" indicator fall back to idle once Claude goes quiet
    clearTimeout(this.workingTimer)
    this.workingTimer = setTimeout(() => { this.activityChanged(); this.changed() }, WORKING_WINDOW_MS + 100)
  }

  private activityChanged() {
    this.updateTitle()
    this.deps.plugin.emit('claudeBridgeActivity', this.getActivity())
  }

  /** Keep the finished session so the console can list it after a new one starts or the timeline is cleared. */
  private archiveSession() {
    const since = this.sessionStartedAt
    if (!since) return
    const items = this.activity.filter(a => a.startedAt >= since && a.status !== 'running')
    if (!items.length) return
    const summary: ClaudeSessionSummary = {
      id: `s${since.toString(36)}`,
      client: items[items.length - 1].client || 'Claude',
      startedAt: items[0].startedAt,
      endedAt: items[items.length - 1].endedAt || items[items.length - 1].startedAt,
      steps: items.filter(i => i.status !== 'paused').length,
      failed: items.filter(i => i.status === 'error').length,
      items: items.slice(-SESSION_ITEMS_MAX).map(({ id, tool, label, detail, status, target }) => ({ id, tool, label, detail, status, target }))
    }
    this.sessions = [summary, ...this.sessions.filter(x => x.id !== summary.id)].slice(0, SESSIONS_MAX)
    try { window.localStorage.setItem(LS_SESSIONS, JSON.stringify(this.sessions)) } catch { /* private mode or full */ }
  }

  private pendingInbox() {
    return this.inbox.filter(i => !i.deliveredAt)
  }

  private takeInbox(): ClaudeInboxItem[] {
    const pending = this.pendingInbox()
    if (!pending.length) return []
    const now = Date.now()
    this.inbox = this.inbox.map(i => i.deliveredAt ? i : { ...i, deliveredAt: now })
    this.activityChanged()
    return pending
  }

  /** New "Send to Claude" items ride along with whatever tool result goes back to Claude next. */
  private attachInbox(result: any) {
    if (!this.pendingInbox().length || !Array.isArray(result?.content)) return result
    const items = this.takeInbox()
    const note = { type: 'text', text: `\n---\n${inboxMessage(items, true)}` }
    const content = [...result.content, note]
    return { ...result, content }
  }

  /** Follow Claude: show the plugin Claude is using, unless that would push the AI chat out of the left panel. */
  /**
   * Follow Claude, made visible: briefly outline where a step happens (its panel's icon,
   * or the given element) with the step's label, so the user can see what Claude touched.
   */
  private pointOut(item: ClaudeActivityItem, selector?: string, caption?: string) {
    if (!this.follow || typeof document === 'undefined' || item.tool.startsWith('get_')) return
    const sel = selector || (item.target?.panel ? `[data-id="verticalIconsKind${CSS.escape(item.target.panel)}"]` : null)
    const el = sel ? document.querySelector(sel) : null
    if (el) flashElement(el, caption || item.label)
  }

  private async showPanel(panel: string, userAsked: boolean) {
    try {
      const left = await this.deps.plugin.call('sidePanel', 'currentFocus')
      if (left === panel) return
      if (!userAsked && left === 'remixaiassistant') return
      if (!(await this.deps.plugin.call('manager', 'isActive', panel))) {
        if (!userAsked) return
        await this.deps.plugin.call('manager', 'activatePlugin', panel)
      }
      await this.deps.plugin.call('menuicons', 'select', panel)
    } catch { /* panel not available */ }
  }

  /** On a wallet provider a transaction that doesn't return quickly is waiting for the user's confirmation. */
  private async watchWallet(item: ClaudeActivityItem) {
    const provider = String(await this.deps.plugin.call('blockchain', 'getProvider').catch(() => '') || '')
    if (!/injected|walletconnect|metamask/i.test(provider)) return
    await new Promise(r => setTimeout(r, WALLET_WAIT_MS))
    if (item.status !== 'running') return
    this.activity = this.activity.map(a => a.id === item.id ? { ...a, needsWallet: true } : a)
    item.needsWallet = true
    this.activityChanged()
    this.deps.plugin.call('notification', 'toast', `${item.client || 'Claude'} needs you: confirm the transaction in your wallet.`).catch(() => {})
  }

  /** The browser tab tells users on another window or screen that Claude is working or needs them. */
  private updateTitle() {
    if (typeof document === 'undefined') return
    if (this.baseTitle === null) this.baseTitle = document.title
    let prefix = ''
    if (this.enabled) {
      if (this.activity.some(a => a.status === 'running' && a.needsWallet)) prefix = '⚠ Confirm in your wallet · '
      else if (this.paused) prefix = '❚❚ Claude paused · '
      else if (this.isWorking()) prefix = '● Claude is working · '
    }
    const next = prefix + this.baseTitle
    if (document.title !== next) document.title = next
  }

  private async waitForServer(): Promise<RemixMCPServer | undefined> {
    const deadline = Date.now() + SERVER_WAIT_MS
    let server = this.deps.getRemixMCPServer()
    while (!server && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 250))
      server = this.deps.getRemixMCPServer()
    }
    return server
  }

  private async featureChecker(): Promise<(feature: string) => boolean> {
    const features = new Set<string>()
    for (const f of new Set(REMIX_BRIDGE_PROMPTS.map(p => p.feature).filter(Boolean))) {
      if (await this.deps.plugin.call('assistantState', 'hasFeature', f).catch(() => false)) features.add(f)
    }
    return (f: string) => features.has(f)
  }

  private async dappHelp(server: RemixMCPServer) {
    const res: any = await server.handleMessage({ id: 'dapp-help', method: 'tools/list' } as any)
    const actions = (res?.result?.tools || [])
      .filter((t: any) => DAPP_TOOL_NAMES.has(t.name))
      .map((t: any) => ({ action: t.name, description: t.description, args: t.inputSchema }))
    return ok({ usage: 'remix_dapp({action: "<action>", args: {...}})', actions })
  }

  private async ethSkills() {
    const api: any = await this.deps.plugin.call('auth', 'getEthSkillsApi').catch(() => null)
    if (!api) throw new Error('Remix skills are not available; make sure you are signed in to Remix.')
    return api
  }

  private async runBridgeTool(name: string, args: any) {
    const fm = (method: string, ...a: any[]) => this.deps.plugin.call('fileManager', method, ...a)
    switch (name) {
    case 'remix_inbox': {
      const pending = this.takeInbox()
      if (pending.length) return ok(inboxMessage(pending, false))
      const recent = this.inbox.slice(-3)
      return ok(recent.length
        ? `Nothing new. Recently sent (already delivered):\n\n${recent.map(i => `- ${i.title}${i.source ? ` (from ${i.source})` : ''}`).join('\n')}`
        : 'Nothing has been sent from Remix. The user can press "Ask AI" / "Send to Claude" buttons in the IDE to send you errors, code or transactions.')
    }
    case 'get_current_file': {
      const file = await fm('getCurrentFile').catch(() => null)
      return ok(file ? { path: file } : { path: null, note: 'No file is open in the editor.' })
    }
    case 'get_opened_files': {
      const opened = await fm('getOpenedFiles').catch(() => null)
      const paths = Array.isArray(opened) ? opened : Object.values(opened || {})
      const current = await fm('getCurrentFile').catch(() => null)
      return ok({ files: paths, current: current || null })
    }
    case 'get_contract_abi': {
      const name = String(args.contractName || '')
      if (!name) return fail('contractName is required')
      const compilation: any = await this.deps.plugin.call('solidity', 'getCompilationResult').catch(() => null)
      const contracts = compilation?.data?.contracts || {}
      for (const [file, fileContracts] of Object.entries<any>(contracts)) {
        if (fileContracts?.[name]) return ok({ contract: name, file, abi: fileContracts[name].abi })
      }
      return fail(compilation ? `Contract ${name} is not in the last compilation result. Compile its file first.` : 'Nothing compiled yet. Run solidity_compile first.')
    }
    case 'remix_skills_list': {
      const res = await (await this.ethSkills()).listSkills()
      if (!res?.ok || !Array.isArray(res.data?.skills)) return fail(`Could not load skills (HTTP ${res?.status}): ${errText(res?.error)}`)
      const q = String(args.query || '').toLowerCase()
      const skills = res.data.skills
        .filter((s: any) => s?.id && s.available !== false)
        .map((s: any) => ({ id: s.id, name: s.name, description: s.description || '' }))
        .filter((s: any) => !q || `${s.id} ${s.name} ${s.description}`.toLowerCase().includes(q))
      return ok({ total: skills.length, skills })
    }
    case 'remix_skill': {
      const skillId = String(args.id || '')
      if (!skillId) return fail('id is required (see remix_skills_list)')
      const res = await (await this.ethSkills()).getSkill(skillId)
      if (!res?.ok || !res.data) return fail(`Skill ${skillId} could not be loaded (HTTP ${res?.status}): ${errText(res?.error)}`)
      const resources: Record<string, string> = res.data.resources || {}
      if (args.resource) {
        const content = resources[args.resource]
        return typeof content === 'string' ? ok(content) : fail(`Skill ${skillId} has no resource "${args.resource}". Available: ${Object.keys(resources).join(', ') || 'none'}`)
      }
      const names = Object.keys(resources)
      return ok(`${res.data.content || ''}${names.length ? `\n\n---\nResource files (read with remix_skill {id: "${skillId}", resource}): ${names.join(', ')}` : ''}`)
    }
    case 'file_write': {
      if (typeof args.path !== 'string' || typeof args.content !== 'string') return fail('path and content are required strings')
      await this.writeFile(args.path, args.content)
      return ok({ success: true, path: args.path, bytes: args.content.length })
    }
    case 'file_replace': {
      if (typeof args.path !== 'string' || typeof args.regEx !== 'string' || typeof args.contentToReplace !== 'string') return fail('path, regEx and contentToReplace are required strings')
      const original = await fm('readFile', args.path).catch(() => null)
      if (typeof original !== 'string') return fail(`File not found: ${args.path}`)
      let re: RegExp
      try { re = new RegExp(args.regEx, 'g') } catch (e: any) { return fail(`Invalid regEx: ${e?.message || e}`) }
      const matches = original.match(re)?.length || 0
      if (!matches) return fail(`regEx matched nothing in ${args.path}; nothing changed. Read the file again and match its exact text.`)
      const next = original.replace(re, args.contentToReplace)
      if (next === original) return fail(`The replacement leaves ${args.path} unchanged.`)
      await this.writeFile(args.path, next)
      return ok({ success: true, path: args.path, replacements: matches })
    }
    case 'workspace_write_files': {
      const files = args.files && typeof args.files === 'object' ? args.files : null
      if (!files) return fail('files must be an object of {path: content}')
      const written: string[] = []
      for (const [p, c] of Object.entries(files)) {
        if (typeof c !== 'string') continue
        await this.writeFile(p, c)
        written.push(p)
      }
      return ok({ success: true, written })
    }
    case 'workspace_snapshot': {
      const root = String(args.path || '').replace(/^\/+|\/+$/g, '')
      const files: Record<string, string> = {}
      let bytes = 0
      let truncated = false
      const walk = async (dir: string) => {
        if (truncated) return
        const entries = (await fm('readdir', dir || '/').catch(() => ({}))) || {}
        for (const [full, info] of Object.entries<any>(entries)) {
          const p = full.replace(/^\/+/, '')
          const base = p.split('/').pop() || ''
          if (info?.isDirectory) {
            if (!SNAPSHOT_SKIP.has(base)) await walk(p)
            continue
          }
          if (Object.keys(files).length >= SNAPSHOT_MAX_FILES || bytes > SNAPSHOT_MAX_BYTES) { truncated = true; return }
          const content = await fm('readFile', p).catch(() => null)
          if (typeof content !== 'string') continue
          files[p] = content
          bytes += content.length
        }
      }
      await walk(root)
      const ws = await this.deps.plugin.call('filePanel', 'getCurrentWorkspace').catch(() => null)
      return ok({ workspace: ws?.name || '', root, count: Object.keys(files).length, truncated, files })
    }
    }
    return fail(`Unknown bridge tool ${name}`)
  }

  private async writeFile(path: string, content: string) {
    const clean = path.replace(/^\/+/, '')
    if (!clean || clean.split('/').includes('..')) throw new Error(`Invalid path: ${path}`)
    const parts = clean.split('/').slice(0, -1)
    let dir = ''
    for (const part of parts) {
      dir = dir ? `${dir}/${part}` : part
      if (!(await this.deps.plugin.call('fileManager', 'exists', dir).catch(() => false))) {
        await this.deps.plugin.call('fileManager', 'mkdir', dir)
      }
    }
    const oldContent = await this.deps.plugin.call('fileManager', 'readFile', clean).catch(() => null)
    await this.deps.plugin.call('fileManager', 'writeFile', clean, content)
    this.deps.plugin.emit('onAIFileChanged', {
      path: clean,
      existed: typeof oldContent === 'string',
      oldContent: typeof oldContent === 'string' ? oldContent : '',
      newContent: content,
      timestamp: Date.now()
    })
  }
}
