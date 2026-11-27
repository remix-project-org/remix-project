import React, { useState } from 'react'
import { ToggleSwitch } from '@remix-ui/toggle'

/** Mirrors ClaudeBridgeStatus from remixAIPlugin's ClaudeBridgeManager. */
export interface ClaudeBridgeUiStatus {
  enabled: boolean
  state: 'off' | 'connecting' | 'connected' | 'signed-out' | 'forbidden' | 'error'
  routeChat: boolean
  chatActive: boolean
  bridgeToken: string | null
  tokenExpiresInDays: number | null
  agents: { id: string; client: string; version?: string; channels: boolean; cwd?: string; connectedAt: number }[]
  grants?: { id: string; clientName: string; redirectHost: string; createdAt: number; lastUsedAt: number }[]
  error: string | null
  agentRelayUrl: string
  httpMcpUrl: string
  lastActivity: { tool: string; at: number; ok: boolean } | null
  toolCalls: number
}

interface Props {
  status: ClaudeBridgeUiStatus | null
  onEnable: () => void
  onDisable: () => void
  onRouteChat: (on: boolean) => void
  onRotateToken: () => void
  onRevokeGrant: (grantId: string) => void
  onUpgrade: () => void
}

type SetupTab = 'desktop' | 'code'

const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

// Apps used through the connector in the last few minutes count as "connected"
const RECENT_MS = 10 * 60_000

// Plugin marketplace at the repo root; sparse so Claude Code doesn't clone the whole monorepo
const PLUGIN_MARKETPLACE_CMD = 'claude plugin marketplace add remix-project-org/remix-project --sparse .claude-plugin apps/remix-claude-bridge/plugins'

// Tokens are long; show a short form. Copy still uses the full command.
const shortenTokens = (text: string) => text.replace(/rbt_[A-Za-z0-9._-]{16,}/g, (t) => `${t.slice(0, 10)}…${t.slice(-6)}`)

function CopyLine({ label, text, dataId }: { label: string; text: string; dataId: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="mb-2">
      <div className="small text-muted mb-1">{label}</div>
      <div className="d-flex align-items-start" style={{ gap: 6 }}>
        <code
          className="small px-2 py-1 rounded flex-grow-1 border"
          style={{
            wordBreak: 'break-all',
            whiteSpace: 'pre-wrap',
            background: 'var(--bs-body-bg)',
            color: 'var(--bs-body-color)',
            fontSize: '0.72rem'
          }}
          data-id={dataId}
          data-command={text}
          title={text}
        >{shortenTokens(text)}</code>
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary py-0 px-1"
          title="Copy"
          data-id={`${dataId}-copy`}
          onClick={(e) => {
            e.stopPropagation()
            navigator.clipboard?.writeText(text).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            }).catch(() => {})
          }}
        >
          <i className={copied ? 'fas fa-check' : 'far fa-copy'}></i>
        </button>
      </div>
    </div>
  )
}

export function ClaudeBridgeCard({ status, onEnable, onDisable, onRouteChat, onRotateToken, onRevokeGrant, onUpgrade }: Props) {
  const [showSetup, setShowSetup] = useState(false)
  const [tab, setTab] = useState<SetupTab>('desktop')
  const enabled = !!status?.enabled
  const state = status?.state || 'off'
  const channelAgent = status?.agents.find(a => a.channels)
  const anyAgent = status?.agents[0]
  const token = status?.bridgeToken || ''
  const grants = status?.grants || []
  const recentApp = grants.find(g => Date.now() - g.lastUsedAt < RECENT_MS)
  const setupOpen = showSetup || (state === 'connected' && !anyAgent && !grants.length)

  let line: React.ReactNode
  if (!enabled) line = <>Let Claude (Desktop, claude.ai or Claude Code) work in this IDE, using your own Claude plan.</>
  else if (state === 'connecting') line = <><i className="fas fa-spinner fa-spin me-1"></i>Connecting to Remix…</>
  else if (state === 'signed-out') line = <>Sign in to Remix to connect Claude Code.</>
  else if (state === 'forbidden') line = <>The Claude Code bridge is part of the <b>Remix + Claude Code</b> plan.</>
  else if (state === 'error') line = <span className="text-warning">{status?.error || 'Connection problem'}</span>
  else if (channelAgent) line = <><span className="text-success">●</span> Claude Code connected{channelAgent.cwd ? <> · <span title={channelAgent.cwd}>{channelAgent.cwd.split(/[\\/]/).pop()}</span></> : null}</>
  else if (anyAgent) line = <><span className="text-success">●</span> {anyAgent.client} connected (tools only)</>
  else if (recentApp) line = <><span className="text-success">●</span> {recentApp.clientName} connected</>
  else line = <><span className="text-warning">●</span> Waiting for Claude…</>

  return (
    <div className="rai-claude-bridge border-bottom px-3 py-2" data-id="claude-bridge-card" onClick={(e) => e.stopPropagation()}>
      <div className="d-flex align-items-center justify-content-between">
        <div className="d-flex align-items-center" style={{ gap: 8 }}>
          <i className="fas fa-plug"></i>
          <span className="fw-bold small">Your own Claude</span>
          <span className="badge bg-secondary" style={{ fontSize: '0.6rem' }}>YOUR PLAN</span>
        </div>
        <ToggleSwitch
          id="claude-bridge-enable-toggle"
          size="sm"
          tone="ai"
          isOn={enabled}
          onClick={() => (enabled ? onDisable() : onEnable())}
        />
      </div>
      <div className="small mt-1" data-id="claude-bridge-state" data-state={state}>{line}</div>

      {enabled && state === 'forbidden' && (
        <button type="button" className="btn btn-sm btn-primary mt-2" data-id="claude-bridge-upgrade" onClick={onUpgrade}>
          See plans
        </button>
      )}

      {enabled && state === 'connected' && (
        <>
          <div className="mt-2">
            <ToggleSwitch
              id="claude-bridge-route-toggle"
              size="sm"
              tone="ai"
              label="Send chat to Claude Code"
              isOn={!!status?.routeChat}
              disabled={!channelAgent}
              onClick={() => onRouteChat(!status?.routeChat)}
            />
          </div>
          {status?.lastActivity && (
            <div className="small text-muted mt-1" data-id="claude-bridge-activity">
              {status.toolCalls} tool call{status.toolCalls === 1 ? '' : 's'} · last: {status.lastActivity.tool} {status.lastActivity.ok ? '✓' : '✗'}
            </div>
          )}
          <button type="button" className="btn btn-link btn-sm p-0 mt-1 small" data-id="claude-bridge-setup-toggle" onClick={() => setShowSetup(!setupOpen)}>
            {setupOpen ? 'Hide setup' : 'Connect Claude'}
          </button>
          {setupOpen && (
            <div className="btn-group btn-group-sm w-100 mt-2" role="tablist">
              <button type="button" data-id="claude-bridge-tab-desktop" className={`btn ${tab === 'desktop' ? 'btn-secondary' : 'btn-outline-secondary'}`} onClick={() => setTab('desktop')}>Claude Desktop / Web</button>
              <button type="button" data-id="claude-bridge-tab-code" className={`btn ${tab === 'code' ? 'btn-secondary' : 'btn-outline-secondary'}`} onClick={() => setTab('code')}>Claude Code</button>
            </div>
          )}
          {setupOpen && tab === 'desktop' && (
            <div className="mt-2" data-id="claude-bridge-setup-desktop">
              <div className="small mb-2">1. In Claude, open <b>Settings → Connectors → Add custom connector</b>.</div>
              <CopyLine label="2. Name it Remix and paste this URL" dataId="claude-bridge-connector-url" text={status.httpMcpUrl} />
              <div className="small mb-1">3. Click <b>Connect</b> and sign in with your Remix account.</div>
              <div className="small text-muted">Keep this tab open: Claude works in it. Works in Claude Desktop, claude.ai and the Claude mobile app.</div>
            </div>
          )}
          {setupOpen && tab === 'code' && token && (
            <div className="mt-2" data-id="claude-bridge-setup">
              <CopyLine label="1. Add the Remix plugin marketplace (once)" dataId="claude-bridge-cmd-marketplace" text={PLUGIN_MARKETPLACE_CMD} />
              <CopyLine
                label="2. Install the plugin with your token (run it again after New token)"
                dataId="claude-bridge-cmd-install"
                text={`claude plugin install remix-live@remix --config bridge_token=${token}`}
              />
              <CopyLine
                label="3. Start Claude Code with live chat from this panel"
                dataId="claude-bridge-cmd-run"
                text="claude --dangerously-load-development-channels plugin:remix-live@remix"
              />
              <CopyLine label="Your bridge token" dataId="claude-bridge-token" text={token} />
              <CopyLine
                label="Or tools only, no install: add it, then run /mcp in Claude Code to sign in"
                dataId="claude-bridge-cmd-http"
                text={`claude mcp add --transport http remix ${status.httpMcpUrl}`}
              />
              <div className="small text-muted d-flex justify-content-between align-items-center">
                <span>Token valid {status.tokenExpiresInDays ?? 30} days. Keep it private.</span>
                <button type="button" className="btn btn-link btn-sm p-0 small" data-id="claude-bridge-rotate" onClick={onRotateToken}>New token</button>
              </div>
            </div>
          )}
          {grants.length > 0 && (
            <div className="mt-2" data-id="claude-bridge-grants">
              <div className="small text-muted mb-1">Connected apps</div>
              {grants.map(g => (
                <div key={g.id} className="d-flex align-items-center justify-content-between small py-1" data-id="claude-bridge-grant" data-grant={g.id}>
                  <span title={`Connected ${new Date(g.createdAt).toLocaleString()}`}>
                    {Date.now() - g.lastUsedAt < RECENT_MS ? <span className="text-success">● </span> : null}
                    {g.clientName} <span className="text-muted">· {g.redirectHost} · {ago(g.lastUsedAt)}</span>
                  </span>
                  <button type="button" className="btn btn-link btn-sm p-0 small text-danger" data-id="claude-bridge-grant-revoke" onClick={() => onRevokeGrant(g.id)}>Disconnect</button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default ClaudeBridgeCard
