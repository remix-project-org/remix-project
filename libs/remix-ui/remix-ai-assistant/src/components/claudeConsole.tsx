import React, { useEffect, useRef, useState } from 'react'
import { ToggleSwitch } from '@remix-ui/toggle'
import { grantAppLabel, RECENT_MS, type ClaudeBridgeUiStatus } from './claudeBridgeCard'

/** Mirrors ClaudeActivityState from remixAIPlugin's ClaudeBridgeManager. */
export interface ClaudeActivityTargetUi { file?: string; panel?: string }

export interface ClaudeActivityUiItem {
  id: string
  tool: string
  label: string
  detail?: string
  status: 'running' | 'ok' | 'error' | 'paused'
  error?: string
  client?: string
  startedAt: number
  endedAt?: number
  target?: ClaudeActivityTargetUi
  needsWallet?: boolean
}

export interface ClaudeSessionUi {
  id: string
  client: string
  startedAt: number
  endedAt: number
  steps: number
  failed: number
  items: Pick<ClaudeActivityUiItem, 'id' | 'tool' | 'label' | 'detail' | 'status' | 'target'>[]
}

export interface ClaudeInboxUiItem {
  id: string
  title: string
  text: string
  source?: string
  at: number
  deliveredAt?: number
}

export interface ClaudeActivityUi {
  items: ClaudeActivityUiItem[]
  working: boolean
  paused: boolean
  sessionStartedAt: number | null
  sessions?: ClaudeSessionUi[]
  inbox?: ClaudeInboxUiItem[]
  follow?: boolean
}

interface Props {
  status: ClaudeBridgeUiStatus | null
  activity: ClaudeActivityUi | null
  /** Changes each time the user asks to see Claude (top bar, wizard): the console flashes. */
  highlightKey?: number
  isMaximized?: boolean
  /** Connection details and connected apps (the Claude bridge card). */
  settings: React.ReactNode
  onPause: (paused: boolean) => void
  onClear: () => void
  onFollow: (on: boolean) => void
  onOpenTarget: (target: ClaudeActivityTargetUi) => void
  onRemoveInbox: (id: string) => void
  onTurnOff: () => void
  onOpenGuide: () => void
  onExitAIMode?: () => void
}

const PANEL_NAMES: Record<string, string> = {
  solidity: 'Solidity compiler',
  udapp: 'Deploy & Run',
  debugger: 'Debugger',
  'quick-dapp-v2': 'QuickDapp'
}

/** Delivered "Send to Claude" items leave the tray after a while. */
const INBOX_KEEP_MS = 15 * 60_000

const friendlyClient = (c?: string) => {
  if (!c) return c
  if (/^claude[-_ ]?code/i.test(c)) return 'Claude Code'
  if (/^claude[-_ ]?(desktop|ai)?$/i.test(c)) return 'Claude'
  return c
}

const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

const when = (t: number) => {
  const d = new Date(t)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? `Today ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

const targetTitle = (t?: ClaudeActivityTargetUi) => {
  if (!t) return undefined
  if (t.file) return `Open ${t.file}`
  if (t.panel) return `Show ${PANEL_NAMES[t.panel] || t.panel}`
}

const StatusIcon = ({ status, wallet }: { status: ClaudeActivityUiItem['status']; wallet?: boolean }) => {
  if (status === 'running' && wallet) return <i className="fas fa-wallet rcc-icon text-warning"></i>
  if (status === 'running') return <i className="fas fa-circle-notch fa-spin rcc-icon rcc-icon--run"></i>
  if (status === 'ok') return <i className="fas fa-check rcc-icon text-success"></i>
  if (status === 'paused') return <i className="fas fa-pause rcc-icon text-warning"></i>
  return <i className="fas fa-xmark rcc-icon text-danger"></i>
}

function Step({ item, onOpen, now }: { item: Partial<ClaudeActivityUiItem> & Pick<ClaudeActivityUiItem, 'id' | 'tool' | 'label' | 'status'>; onOpen: (t: ClaudeActivityTargetUi) => void; now?: number }) {
  const title = targetTitle(item.target)
  const time = item.status === 'running' && item.startedAt && now
    ? duration(now - item.startedAt)
    : item.endedAt && item.startedAt && item.endedAt - item.startedAt >= 1000 ? duration(item.endedAt - item.startedAt) : ''
  const body = (
    <>
      <StatusIcon status={item.status} wallet={item.needsWallet} />
      <span className="rcc-step-label">
        <span className="rcc-step-main">{item.label}</span>
        {item.needsWallet && item.status === 'running' && <span className="rcc-step-wallet">Waiting for you to confirm in your wallet</span>}
        {item.detail && item.detail !== item.label && <span className="rcc-step-detail" title={item.detail}>{item.detail}</span>}
        {item.status === 'error' && item.error && <span className="rcc-step-error" title={item.error}>{item.error}</span>}
      </span>
      {time && <span className="rcc-step-time">{time}</span>}
      {title && <i className="fas fa-arrow-up-right-from-square rcc-step-go" aria-hidden="true"></i>}
    </>
  )
  return (
    <li className={`rcc-step rcc-step--${item.status}${item.needsWallet && item.status === 'running' ? ' rcc-step--wallet' : ''}`} data-id="claude-activity-item" data-tool={item.tool} data-status={item.status}>
      {title ? (
        <button type="button" className="rcc-step-btn" title={title} data-id="claude-activity-open" onClick={() => item.target && onOpen(item.target)}>{body}</button>
      ) : <div className="rcc-step-btn rcc-step-btn--static">{body}</div>}
    </li>
  )
}

function Section({ title, count, open, onToggle, dataId, children }: { title: string; count?: number; open: boolean; onToggle: () => void; dataId: string; children: React.ReactNode }) {
  return (
    <div className="rcc-section" data-id={dataId}>
      <button type="button" className="rcc-section-head" aria-expanded={open} onClick={onToggle} data-id={`${dataId}-toggle`}>
        <i className={`fas fa-chevron-${open ? 'down' : 'right'} rcc-section-chev`}></i>
        <span>{title}</span>
        {count !== undefined && count > 0 && <span className="rcc-count">{count}</span>}
      </button>
      {open && <div className="rcc-section-body">{children}</div>}
    </div>
  )
}

/**
 * Claude mode: the AI panel is the console of the user's own Claude. No Remix AI chat here; the user
 * talks to Claude in Claude, watches it work here, and sends things from Remix with "Send to Claude".
 */
export function ClaudeConsole(props: Props) {
  const { status, activity, highlightKey } = props
  const [, setTick] = useState(0)
  const [flash, setFlash] = useState(false)
  const [confirmOff, setConfirmOff] = useState<null | 'off' | 'credits'>(null)
  const [showSessions, setShowSessions] = useState(false)
  const [openSession, setOpenSession] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  const all = activity?.items || []
  const items = all.filter(i => !activity?.sessionStartedAt || i.startedAt >= activity.sessionStartedAt)
  const running = items.filter(i => i.status === 'running')
  const working = !!activity?.working || running.length > 0
  const paused = !!activity?.paused
  const walletItem = running.find(i => i.needsWallet)
  const inbox = (activity?.inbox || []).filter(i => !i.deliveredAt || Date.now() - i.deliveredAt < INBOX_KEEP_MS)
  const pendingInbox = inbox.filter(i => !i.deliveredAt)
  const sessions = activity?.sessions || []
  const follow = activity?.follow !== false

  const state = status?.state || 'connecting'
  const agent = status?.agents?.[0]
  const recentGrant = (status?.grants || []).find(g => Date.now() - g.lastUsedAt < RECENT_MS)
  const latestClient = [...items].reverse().find(i => i.client)?.client
  const client = friendlyClient(latestClient || agent?.client) || (recentGrant ? grantAppLabel(recentGrant) : 'Claude')
  const everConnected = !!(agent || status?.grants?.length || status?.seen?.length || sessions.length || items.length)

  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), working ? 1000 : 15_000)
    return () => clearInterval(t)
  }, [working])

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [items.length, items[items.length - 1]?.status])

  useEffect(() => {
    if (!highlightKey) return
    setFlash(true)
    const t = setTimeout(() => setFlash(false), 1600)
    return () => clearTimeout(t)
  }, [highlightKey])

  let headline: string
  let sub: React.ReactNode
  let tone: 'working' | 'paused' | 'idle' | 'warn' = 'idle'
  if (state === 'signed-out') { headline = 'Sign in to use Claude mode'; tone = 'warn'; sub = 'Claude works in Remix through your Remix account.' }
  else if (state === 'forbidden') { headline = 'Claude mode needs a plan'; tone = 'warn'; sub = 'Using your own Claude is part of the Remix + Claude plan.' }
  else if (state === 'error') { headline = 'Connection problem'; tone = 'warn'; sub = status?.error || 'Remix will keep trying to reconnect.' }
  else if (state === 'connecting' || state === 'off') { headline = 'Connecting Claude mode…'; sub = 'Linking this tab to your Remix account.' }
  else if (walletItem) { headline = `${client} needs you`; tone = 'warn'; sub = 'Confirm the transaction in your wallet.' }
  else if (paused) { headline = `${client} is paused`; tone = 'paused'; sub = 'Claude can\'t use Remix until you resume.' }
  else if (working) { headline = `${client} is working`; tone = 'working'; sub = <span data-id="claude-activity-current">{running[running.length - 1]?.label || items[items.length - 1]?.label}</span> }
  else if (items.length) { headline = `${client} finished`; sub = 'Waiting for your next request in Claude.' }
  else { headline = everConnected ? `${client} is in charge` : 'Waiting for Claude…'; sub = 'Talk to Claude in Claude. Its work in Remix shows up here.' }

  const steps = items.filter(i => i.status !== 'paused').length
  const failed = items.filter(i => i.status === 'error').length
  const first = items[0]
  const last = items[items.length - 1]
  const span = first ? (working ? Date.now() : (last.endedAt || last.startedAt)) - first.startedAt : 0

  return (
    <div className={`rcc${props.isMaximized ? ' rcc--wide' : ''}`} data-id="claude-console" data-state={tone}>
      <div className={`rcc-head rcc-head--${tone}${flash ? ' rcc-head--flash' : ''}`} data-id="claude-activity" data-state={paused ? 'paused' : working ? 'working' : items.length ? 'idle' : 'waiting'}>
        <div className="rcc-head-row">
          <span className="rcc-mode"><i className="fas fa-plug me-1"></i>Claude mode</span>
          <span className="rcc-head-actions">
            {state === 'connected' && (
              <button
                type="button"
                className={`btn btn-sm rcc-pause${paused ? ' rcc-pause--resume' : ''}`}
                data-id="claude-activity-pause"
                title={paused ? 'Let Claude continue' : 'Stop Claude from using Remix until you resume'}
                onClick={() => props.onPause(!paused)}
              >
                <i className={`fas fa-${paused ? 'play' : 'pause'} me-1`}></i>{paused ? 'Resume' : 'Pause'}
              </button>
            )}
            {props.onExitAIMode && (
              <button type="button" className="btn btn-sm rcc-iconbtn" title="Back to the side panel" data-id="claude-console-exit-ai-mode" onClick={props.onExitAIMode}>
                <i className="fas fa-down-left-and-up-right-to-center"></i>
              </button>
            )}
          </span>
        </div>
        <div className="rcc-status">
          <span className="rcc-dot" aria-hidden="true"></span>
          <span className="rcc-titles">
            <span className="rcc-title" data-id="claude-activity-title">{headline}</span>
            <span className="rcc-sub">{sub}</span>
          </span>
        </div>
        {state === 'connected' && (
          <div className="rcc-head-row rcc-head-row--opts">
            <span title="Open the files Claude writes and the panels it uses (compiler, Deploy & Run…) as it works">
              <ToggleSwitch id="claude-console-follow" size="sm" tone="ai" label="Follow Claude" isOn={follow} onClick={() => props.onFollow(!follow)} />
            </span>
            {items.length > 0 && !working && (
              <button type="button" className="btn btn-link btn-sm rcc-link" data-id="claude-activity-clear" onClick={props.onClear}>Clear</button>
            )}
          </div>
        )}
        {state === 'signed-out' || state === 'forbidden' ? (
          <button type="button" className="btn btn-sm rcc-primary mt-2" data-id="claude-console-fix" onClick={props.onOpenGuide}>
            {state === 'signed-out' ? 'Sign in' : 'See plans'}
          </button>
        ) : null}
      </div>

      {walletItem && (
        <div className="rcc-banner rcc-banner--wallet" data-id="claude-console-wallet">
          <i className="fas fa-wallet"></i>
          <span><b>Confirm in your wallet.</b> {client} sent a transaction ({walletItem.label.toLowerCase()}). Check your wallet extension.</span>
        </div>
      )}

      {inbox.length > 0 && (
        <div className="rcc-inbox" data-id="claude-inbox">
          <div className="rcc-inbox-head">
            <i className="fas fa-paper-plane me-1"></i>Sent to Claude
            {pendingInbox.length > 0 && <span className="rcc-count">{pendingInbox.length}</span>}
          </div>
          {inbox.slice(-4).reverse().map(i => (
            <div key={i.id} className="rcc-inbox-item" data-id="claude-inbox-item" data-delivered={i.deliveredAt ? 'true' : 'false'}>
              <span className="rcc-inbox-text">
                <span className="rcc-inbox-title" title={i.text}>{i.title}</span>
                <span className="rcc-inbox-meta">
                  {i.deliveredAt ? <><i className="fas fa-check-double text-success me-1"></i>Claude has it</> : <><i className="far fa-clock me-1"></i>Waiting for Claude</>}
                  {i.source ? ` · from ${i.source}` : ''}
                </span>
              </span>
              {!i.deliveredAt && (
                <button type="button" className="btn btn-sm rcc-iconbtn" title="Don't send" data-id="claude-inbox-remove" onClick={() => props.onRemoveInbox(i.id)}>
                  <i className="fas fa-xmark"></i>
                </button>
              )}
            </div>
          ))}
          {pendingInbox.length > 0 && (
            <div className="rcc-inbox-hint" data-id="claude-inbox-hint">
              {working ? 'Claude sees it with its next step in Remix.' : <>Claude isn't working right now. In Claude, say <b>"look at what I sent from Remix"</b>.</>}
            </div>
          )}
        </div>
      )}

      <div className="rcc-timeline" ref={listRef} data-id="claude-activity-list">
        {items.length > 0 ? (
          <>
            <div className="rcc-timeline-head">
              This session · {steps} step{steps === 1 ? '' : 's'}{failed ? ` · ${failed} failed` : ''}{span > 1000 ? ` · ${duration(span)}` : ''}
            </div>
            <ol className="rcc-steps">
              {items.map(i => <Step key={i.id} item={i} onOpen={props.onOpenTarget} now={Date.now()} />)}
            </ol>
          </>
        ) : (
          <div className="rcc-empty" data-id="claude-activity-waiting">
            <div className="rcc-empty-icon"><i className="fas fa-wand-magic-sparkles"></i></div>
            <div className="rcc-empty-title">Your Claude drives Remix</div>
            <ol className="rcc-howto">
              <li><span className="rcc-howto-n">1</span><span>Open <b>Claude</b> (Desktop, claude.ai or Claude Code).</span></li>
              <li><span className="rcc-howto-n">2</span><span>Type <code>/remix:start</code>, or ask for something: <i>"Create an ERC-20 token in Remix and compile it"</i>.</span></li>
              <li><span className="rcc-howto-n">3</span><span>Watch every step here. Use <b>Ask AI</b> buttons in Remix to send errors or code to Claude.</span></li>
            </ol>
            <button type="button" className="btn btn-link btn-sm rcc-link" data-id="claude-activity-guide" onClick={props.onOpenGuide}>
              {everConnected ? 'Open the setup guide' : 'Not connected yet? Set up step by step'}
            </button>
          </div>
        )}
      </div>

      <div className="rcc-sections">
        {sessions.length > 0 && (
          <Section title="Earlier sessions" count={sessions.length} open={showSessions} onToggle={() => setShowSessions(!showSessions)} dataId="claude-sessions">
            {sessions.map(s => (
              <div key={s.id} className="rcc-session" data-id="claude-session">
                <button type="button" className="rcc-session-head" onClick={() => setOpenSession(openSession === s.id ? null : s.id)} aria-expanded={openSession === s.id}>
                  <span className="rcc-session-when">{when(s.startedAt)}</span>
                  <span className="rcc-session-meta">{friendlyClient(s.client)} · {s.steps} step{s.steps === 1 ? '' : 's'}{s.failed ? ` · ${s.failed} failed` : ''}</span>
                </button>
                {openSession === s.id && (
                  <ol className="rcc-steps rcc-steps--past">
                    {s.items.map(i => <Step key={i.id} item={i} onOpen={props.onOpenTarget} />)}
                  </ol>
                )}
              </div>
            ))}
          </Section>
        )}
        <Section title="Connection & settings" open={showSettings} onToggle={() => setShowSettings(!showSettings)} dataId="claude-settings">
          {props.settings}
        </Section>
      </div>

      <div className="rcc-foot">
        {confirmOff ? (
          <div className="rcc-confirm" data-id="claude-console-confirm-off">
            <div className="rcc-confirm-text">
              {confirmOff === 'credits'
                ? <>Claude stops working in Remix and the <b>Remix AI chat</b> comes back, using your Remix AI credits.</>
                : <>Claude loses access to this IDE until you turn Claude mode on again. The Remix AI chat comes back.</>}
            </div>
            <div className="rcc-confirm-actions">
              <button type="button" className="btn btn-sm rcc-danger" data-id="claude-console-turn-off-confirm" onClick={() => { setConfirmOff(null); props.onTurnOff() }}>Turn off Claude mode</button>
              <button type="button" className="btn btn-sm btn-link rcc-link" data-id="claude-console-turn-off-cancel" onClick={() => setConfirmOff(null)}>Cancel</button>
            </div>
          </div>
        ) : (
          <>
            <button type="button" className="btn btn-link btn-sm rcc-link" data-id="claude-console-use-credits" onClick={() => setConfirmOff('credits')}>
              Out of Claude usage? Use Remix AI
            </button>
            <button type="button" className="btn btn-sm rcc-off" data-id="claude-console-turn-off" onClick={() => setConfirmOff('off')}>
              <i className="fas fa-power-off me-1"></i>Turn off
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export default ClaudeConsole
