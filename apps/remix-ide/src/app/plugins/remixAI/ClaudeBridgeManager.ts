import { remixAILogger, shouldRequireApproval, getToolMetadata, type ToolApprovalRequest } from '@remix/remix-ai-core'
import type { RemixMCPServer } from '@remix/remix-ai-core'

/**
 * Browser end of the "Bring your own Claude" bridge.
 *
 * Holds a WebSocket to the Remix API relay (`mcp-gateway` /ide/browser). The
 * relay forwards MCP requests coming from the user's own agent (Claude Code,
 * via the local `@remix-project/claude-bridge` channel or the remote HTTP MCP
 * endpoint) to this tab, where they run through the in-browser RemixMCPServer
 * — the same tools RemixAI uses. Risky tools go through the IDE's normal
 * approval cards first. When "route chat" is on, prompts typed in the AI panel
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
  userId: string | null
  feature: string | null
  error: string | null
  relayUrl: string
  agentRelayUrl: string
  httpMcpUrl: string
  lastActivity: { tool: string; at: number; ok: boolean } | null
  toolCalls: number
}

export interface ClaudeBridgeManagerDeps {
  plugin: {
    emit: (event: string, ...args: any[]) => void
    call: (plugin: string, method: string, ...args: any[]) => Promise<any>
  }
  getRemixMCPServer: () => RemixMCPServer | undefined
  getToken: () => Promise<string | null>
  mcpBaseUrl: () => string
}

const LS_ENABLED = 'remix.claudeBridge.enabled'
const LS_ROUTE = 'remix.claudeBridge.routeChat'
const APPROVAL_TIMEOUT_MS = 5 * 60_000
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
const BRIDGE_TOOL_NAMES = new Set(BRIDGE_TOOLS.map(t => t.name))
const BRIDGE_SAFE_TOOLS = new Set(['workspace_snapshot'])

const ok = (payload: any) => ({ content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }], isError: false })
const fail = (message: string) => ({ content: [{ type: 'text', text: `Error: ${message}` }], isError: true })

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

export class ClaudeBridgeManager {
  private ws: WebSocket | null = null
  private enabled = false
  private routeChat = true
  private state: ClaudeBridgeState = 'off'
  private bridgeToken: string | null = null
  private tokenExpiresInDays: number | null = null
  private agents: ClaudeBridgeAgent[] = []
  private grants: ClaudeBridgeGrant[] = []
  private userId: string | null = null
  private feature: string | null = null
  private error: string | null = null
  private lastActivity: ClaudeBridgeStatus['lastActivity'] = null
  private toolCalls = 0
  private reconnectTimer: any = null
  private backoff = 1000
  private activeChat: { chatId: string; text: string; startedAt: number } | null = null
  private approvals = new Map<string, { resolve: (approved: boolean) => void; timer: any }>()
  /** request_id -> Claude Code's permission prompt mirrored as an IDE approval card. */
  private agentPermissions = new Map<string, string>()
  /** Tools the user just allowed via Claude Code's own permission prompt; skips a second IDE prompt. */
  private preApproved = new Map<string, number>()

  constructor(private deps: ClaudeBridgeManagerDeps) {
    this.enabled = lsGet(LS_ENABLED, false)
    this.routeChat = lsGet(LS_ROUTE, true)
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

  rotateToken() {
    this.send({ type: 'rotate_token' })
  }

  revokeGrant(grantId: string) {
    this.grants = this.grants.filter(g => g.id !== grantId)
    this.changed()
    this.send({ type: 'revoke_grant', grantId })
  }

  /** Chat goes to the user's agent instead of hosted models. */
  isChatRouteActive(): boolean {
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
      userId: this.userId,
      feature: this.feature,
      error: this.error,
      relayUrl: `${wsBase}/ide/browser`,
      agentRelayUrl: `${wsBase}/ide/agent`,
      httpMcpUrl: `${base}/ide/mcp`,
      lastActivity: this.lastActivity,
      toolCalls: this.toolCalls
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
    this.send({ type: 'chat', chatId, text: prompt, meta })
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
    case 'grants':
      this.grants = Array.isArray(msg.grants) ? msg.grants : []
      this.changed()
      break
    case 'rpc': {
      const response = await this.handleRpc(msg.message, msg.source)
      this.send({ type: 'rpc_result', id: msg.id, response })
      break
    }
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
      if (msg.code === 'feature_required') this.setState('forbidden', msg.message)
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
    if (BRIDGE_SAFE_TOOLS.has(toolName)) return true
    if (!shouldRequireApproval(toolName, 'ask_risky')) return true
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

  private async handleRpc(message: any, source?: string): Promise<any> {
    const id = message?.id
    const server = this.deps.getRemixMCPServer()
    if (!server) return { jsonrpc: '2.0', id, error: { code: -32603, message: 'Remix tools are still loading, retry in a moment.' } }
    try {
      if (message.method === 'tools/list') {
        const res: any = await server.handleMessage(message)
        const tools = [...(res?.result?.tools || []).filter((t: any) => !BRIDGE_TOOL_NAMES.has(t.name)), ...BRIDGE_TOOLS]
        return { jsonrpc: '2.0', id, result: { tools } }
      }
      if (message.method !== 'tools/call') {
        const res: any = await server.handleMessage(message)
        return { jsonrpc: '2.0', ...res, id }
      }

      const name: string = message.params?.name
      const args = message.params?.arguments || {}
      const inChat = !!this.activeChat
      if (inChat) this.deps.plugin.emit('onToolCall', { toolName: name, toolInput: args, status: 'start' })
      let result: any
      try {
        const approved = await this.requireApproval(name, args)
        if (!approved) {
          result = fail(`The user declined ${name} in the Remix IDE. Do not retry it unless they ask.`)
        } else if (BRIDGE_TOOL_NAMES.has(name)) {
          result = await this.runBridgeTool(name, args)
        } else {
          const res: any = await server.handleMessage({ id, method: 'tools/call', params: { name, arguments: args } } as any)
          result = res?.error ? fail(res.error.message) : res?.result
        }
      } finally {
        if (inChat) this.deps.plugin.emit('onToolCall', { toolName: name, toolInput: args, status: 'end' })
      }
      this.toolCalls++
      this.lastActivity = { tool: name, at: Date.now(), ok: !result?.isError }
      this.changed()
      remixAILogger.log('[ClaudeBridge] tool', name, 'from', source, result?.isError ? 'failed' : 'ok')
      return { jsonrpc: '2.0', id, result }
    } catch (e: any) {
      return { jsonrpc: '2.0', id, result: fail(e?.message || String(e)) }
    }
  }

  private async runBridgeTool(name: string, args: any) {
    const fm = (method: string, ...a: any[]) => this.deps.plugin.call('fileManager', method, ...a)
    switch (name) {
    case 'file_write': {
      if (typeof args.path !== 'string' || typeof args.content !== 'string') return fail('path and content are required strings')
      await this.writeFile(args.path, args.content)
      return ok({ success: true, path: args.path, bytes: args.content.length })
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
