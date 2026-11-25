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
  onUpgrade: () => void
}

const DEFAULT_AGENT_URL = 'wss://tokens.staging.remix.live/mcp/ide/agent'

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

export function ClaudeBridgeCard({ status, onEnable, onDisable, onRouteChat, onRotateToken, onUpgrade }: Props) {
  const [showSetup, setShowSetup] = useState(false)
  const enabled = !!status?.enabled
  const state = status?.state || 'off'
  const channelAgent = status?.agents.find(a => a.channels)
  const anyAgent = status?.agents[0]
  const token = status?.bridgeToken || ''
  const urlEnv = status && status.agentRelayUrl !== DEFAULT_AGENT_URL ? ` --env REMIX_BRIDGE_URL=${status.agentRelayUrl}` : ''
  const setupOpen = showSetup || (state === 'connected' && !anyAgent)

  let line: React.ReactNode
  if (!enabled) line = <>Drive this workspace from Claude Code on your computer, using your own Claude plan.</>
  else if (state === 'connecting') line = <><i className="fas fa-spinner fa-spin me-1"></i>Connecting to Remix…</>
  else if (state === 'signed-out') line = <>Sign in to Remix to connect Claude Code.</>
  else if (state === 'forbidden') line = <>The Claude Code bridge is part of the <b>Remix + Claude Code</b> plan.</>
  else if (state === 'error') line = <span className="text-warning">{status?.error || 'Connection problem'}</span>
  else if (channelAgent) line = <><span className="text-success">●</span> Claude Code connected{channelAgent.cwd ? <> · <span title={channelAgent.cwd}>{channelAgent.cwd.split(/[\\/]/).pop()}</span></> : null}</>
  else if (anyAgent) line = <><span className="text-success">●</span> {anyAgent.client} connected (tools only)</>
  else line = <><span className="text-warning">●</span> Waiting for Claude Code…</>

  return (
    <div className="rai-claude-bridge border-bottom px-3 py-2" data-id="claude-bridge-card" onClick={(e) => e.stopPropagation()}>
      <div className="d-flex align-items-center justify-content-between">
        <div className="d-flex align-items-center" style={{ gap: 8 }}>
          <i className="fas fa-terminal"></i>
          <span className="fw-bold small">Claude Code</span>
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
            {setupOpen ? 'Hide setup' : 'Setup / connect another terminal'}
          </button>
          {setupOpen && token && (
            <div className="mt-2" data-id="claude-bridge-setup">
              <CopyLine
                label="1. Add Remix to Claude Code (once)"
                dataId="claude-bridge-cmd-add"
                text={`claude mcp add remix --env REMIX_BRIDGE_TOKEN=${token}${urlEnv} -- npx -y @remix-project/claude-bridge`}
              />
              <CopyLine
                label="2. Start Claude Code with the Remix channel (chat from this panel)"
                dataId="claude-bridge-cmd-run"
                text="claude --dangerously-load-development-channels server:remix"
              />
              <CopyLine
                label="Tools only, no install (Claude Code, Cursor, any MCP client)"
                dataId="claude-bridge-cmd-http"
                text={`claude mcp add --transport http remix ${status.httpMcpUrl} --header "Authorization: Bearer ${token}"`}
              />
              <div className="small text-muted d-flex justify-content-between align-items-center">
                <span>Token valid {status.tokenExpiresInDays ?? 30} days. Keep it private.</span>
                <button type="button" className="btn btn-link btn-sm p-0 small" data-id="claude-bridge-rotate" onClick={onRotateToken}>New token</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default ClaudeBridgeCard
