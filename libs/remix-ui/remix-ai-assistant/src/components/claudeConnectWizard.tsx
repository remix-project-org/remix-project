import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CopyLine, PLUGIN_INSTALL_CMD, PLUGIN_MARKETPLACE_CMD, PLUGIN_MARKETPLACE_REPO, type ClaudeBridgeUiStatus } from './claudeBridgeCard'
import type { ClaudeActivityUi } from './claudeActivityStrip'

type StepId = 'welcome' | 'account' | 'app' | 'connect' | 'permissions' | 'try'
type ClaudeApp = 'desktop' | 'code'

const STEPS: { id: StepId; label: string }[] = [
  { id: 'account', label: 'Remix' },
  { id: 'app', label: 'Claude app' },
  { id: 'connect', label: 'Connect' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'try', label: 'First task' }
]

const LS_APP = 'remix.claudeWizard.app'

// Claude Code registers as "Claude Code (plugin:remix:remix)" with a localhost redirect; Claude Desktop / claude.ai as "Claude" on claude.ai
const appOf = (name?: string | null, host?: string | null): ClaudeApp => {
  if (/claude[\s-]?code/i.test(name || '')) return 'code'
  if (/^claude(\.ai)?$/i.test((name || '').trim())) return 'desktop'
  return /^(localhost|127\.|\[::1\])/.test(host || '') ? 'code' : 'desktop'
}
const APP_NAME: Record<ClaudeApp, string> = { code: 'Claude Code', desktop: 'Claude' }

const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

type LinkState =
  | { kind: 'live'; via: 'call' | 'request' | 'agent' } // reached Remix since the wizard opened
  | { kind: 'new' } // finished sign-in since the wizard opened
  | { kind: 'linked'; lastUsedAt: number } // authorized earlier, not heard from yet
  | { kind: 'none' }

/** What we actually know about the chosen Claude app, strongest evidence first. */
function linkState(app: ClaudeApp, status: ClaudeBridgeUiStatus | null, activity: ClaudeActivityUi | null, since: number): LinkState {
  const grants = (status?.grants || []).filter(g => appOf(g.clientName, g.redirectHost) === app)
  if ((activity?.items || []).some(i => i.startedAt >= since && appOf(i.client) === app)) return { kind: 'live', via: 'call' }
  if ((status?.seen || []).some(x => x.at >= since && appOf(x.client) === app)) return { kind: 'live', via: 'request' }
  if (app === 'code' && (status?.agents || []).some(a => a.connectedAt >= since)) return { kind: 'live', via: 'agent' }
  if (grants.some(g => g.createdAt >= since)) return { kind: 'new' }
  if (grants.length) return { kind: 'linked', lastUsedAt: Math.max(...grants.map(g => g.lastUsedAt)) }
  if (app === 'code' && (status?.agents || []).length) return { kind: 'live', via: 'agent' }
  return { kind: 'none' }
}

const FIRST_TASKS = [
  'Write an ERC-20 token called RemixToken with tests, compile it and deploy it on Remix VM',
  'Audit the contract I have open and write a report',
  'Build a simple web frontend for my contract'
]

interface Props {
  open: boolean
  status: ClaudeBridgeUiStatus | null
  activity: ClaudeActivityUi | null
  onClose: () => void
  /** Finish: close and show Claude's activity in the AI panel. */
  onWatch: () => void
  onEnable: () => void
  onApprovals: (mode: 'auto' | 'always') => void
  onSignIn: () => void
  onUpgrade: () => void
}

function Check({ state, title, children, dataId }: { state: 'ok' | 'wait' | 'todo' | 'fail'; title: React.ReactNode; children?: React.ReactNode; dataId?: string }) {
  return (
    <div className={`rcw-check rcw-check--${state}`} data-id={dataId} data-state={state}>
      <span className="rcw-check-icon">
        {state === 'ok' && <i className="fas fa-check"></i>}
        {state === 'wait' && <i className="fas fa-circle-notch fa-spin"></i>}
        {state === 'todo' && <i className="far fa-circle"></i>}
        {state === 'fail' && <i className="fas fa-exclamation"></i>}
      </span>
      <div className="rcw-check-body">
        <div className="rcw-check-title">{title}</div>
        {children && <div className="rcw-check-text">{children}</div>}
      </div>
    </div>
  )
}

function Num({ n, title, children }: { n: number; title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="rcw-num">
      <span className="rcw-num-badge">{n}</span>
      <div className="rcw-num-body">
        <div className="rcw-num-title">{title}</div>
        {children && <div className="mt-1">{children}</div>}
      </div>
    </li>
  )
}

/** Full-screen, step-by-step setup for "Use your own Claude". Every step confirms itself from live bridge status. */
export function ClaudeConnectWizard({ open, status, activity, onClose, onWatch, onEnable, onApprovals, onSignIn, onUpgrade }: Props) {
  const [step, setStep] = useState<StepId>('welcome')
  const [app, setApp] = useState<ClaudeApp | null>(() => {
    try { return (window.localStorage.getItem(LS_APP) as ClaudeApp) || null } catch { return null }
  })
  const openedAt = useRef(Date.now())
  const tryAt = useRef(Date.now())

  useEffect(() => {
    if (!open) return
    openedAt.current = Date.now()
    setStep('welcome')
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useEffect(() => {
    // Entering the account step is the user's go-ahead: switch the bridge on
    if (open && step === 'account' && !status?.enabled) onEnable()
    if (step === 'try') tryAt.current = Date.now()
  }, [open, step])

  if (!open) return null

  const state = status?.state || 'off'
  const ready = !!status?.enabled && state === 'connected'
  const since = openedAt.current - 5_000
  const chosen: ClaudeApp = app || 'desktop'
  const link = linkState(chosen, status, activity, since)
  const connected = link.kind !== 'none'
  const firstActions = (activity?.items || []).filter(i => i.startedAt >= tryAt.current - 2_000)
  const latestAction = firstActions[firstActions.length - 1]
  const appName = APP_NAME[chosen]
  const stepIndex = STEPS.findIndex(s => s.id === step)

  const go = (id: StepId) => setStep(id)
  const pickApp = (a: ClaudeApp) => {
    setApp(a)
    try { window.localStorage.setItem(LS_APP, a) } catch { /* private mode */ }
    go('connect')
  }

  let body: React.ReactNode
  let footer: React.ReactNode

  if (step === 'welcome') {
    body = (
      <div className="rcw-hero" data-id="claude-wizard-welcome">
        <div className="rcw-hero-logo"><i className="fas fa-plug"></i></div>
        <h2 className="rcw-h1">Use your own Claude in Remix</h2>
        <p className="rcw-lead">Claude Desktop, claude.ai or Claude Code works directly in this IDE, on your own Claude plan. You ask, Claude writes, compiles, tests and deploys, and you watch every step here.</p>
        <div className="rcw-features">
          <div className="rcw-feature"><i className="fas fa-file-code"></i><b>Your files</b><span>Claude edits the contracts in this workspace</span></div>
          <div className="rcw-feature"><i className="fas fa-hammer"></i><b>Real tools</b><span>Same compiler, Remix VM, debugger and scanners</span></div>
          <div className="rcw-feature"><i className="fas fa-eye"></i><b>Live view</b><span>Follow along and pause it in the AI panel</span></div>
        </div>
        <div className="rcw-needs"><i className="fas fa-circle-info me-1"></i>You need a Remix plan with <b>Your own Claude</b> and a Claude account. Setup takes about 2 minutes.</div>
      </div>
    )
    footer = <button type="button" className="btn rcw-primary" data-id="claude-wizard-start" onClick={() => go('account')}>Let's go<i className="fas fa-arrow-right ms-2"></i></button>
  } else if (step === 'account') {
    const signedOut = state === 'signed-out'
    const forbidden = state === 'forbidden'
    const pending = !status?.enabled || state === 'connecting' || state === 'off'
    body = (
      <>
        <h3 className="rcw-h2">Remix is getting ready for Claude</h3>
        <p className="rcw-p">We check your account and open a secure channel for Claude to this tab.</p>
        <div className="rcw-checks" data-id="claude-wizard-account">
          <Check dataId="claude-wizard-check-signin" state={signedOut ? 'fail' : pending ? 'wait' : 'ok'} title="Signed in to Remix">
            {signedOut && <button type="button" className="btn btn-sm rcw-primary mt-1" data-id="claude-wizard-signin" onClick={onSignIn}>Sign in</button>}
          </Check>
          <Check dataId="claude-wizard-check-plan" state={forbidden ? 'fail' : signedOut ? 'todo' : pending ? 'wait' : 'ok'} title={<>Your plan includes <b>Your own Claude</b></>}>
            {forbidden && <>It's part of the <b>Remix + Claude</b> plan. <button type="button" className="btn btn-sm rcw-primary ms-1" data-id="claude-wizard-upgrade" onClick={onUpgrade}>See plans</button></>}
          </Check>
          <Check dataId="claude-wizard-check-ready" state={ready ? 'ok' : state === 'error' ? 'fail' : signedOut || forbidden ? 'todo' : 'wait'} title="Remix is ready for Claude">
            {state === 'error' && <>{status?.error || 'Connection problem.'} <button type="button" className="btn btn-link btn-sm p-0" onClick={onEnable}>Try again</button></>}
          </Check>
        </div>
      </>
    )
    footer = <button type="button" className="btn rcw-primary" data-id="claude-wizard-next" disabled={!ready} onClick={() => go('app')}>Next<i className="fas fa-arrow-right ms-2"></i></button>
  } else if (step === 'app') {
    body = (
      <>
        <h3 className="rcw-h2">Which Claude do you use?</h3>
        <p className="rcw-p">Pick the one you want to drive Remix with. You can connect the other one later too.</p>
        <div className="rcw-apps">
          <button type="button" className={`rcw-app${app === 'desktop' ? ' rcw-app--last' : ''}`} data-id="claude-wizard-app-desktop" onClick={() => pickApp('desktop')}>
            <i className="fas fa-comments"></i>
            <b>Claude Desktop or claude.ai</b>
            <span>Chat with Claude in the app or in your browser</span>
          </button>
          <button type="button" className={`rcw-app${app === 'code' ? ' rcw-app--last' : ''}`} data-id="claude-wizard-app-code" onClick={() => pickApp('code')}>
            <i className="fas fa-terminal"></i>
            <b>Claude Code</b>
            <span>In your terminal, VS Code or the Claude app's Code tab</span>
          </button>
        </div>
        <div className="rcw-needs"><i className="fas fa-circle-info me-1"></i>No Claude yet? <a href="https://claude.ai/download" target="_blank" rel="noreferrer">Get Claude</a></div>
      </>
    )
    footer = null
  } else if (step === 'connect') {
    body = (
      <>
        <h3 className="rcw-h2">Add Remix to {app === 'code' ? 'Claude Code' : 'Claude'}</h3>
        <p className="rcw-p">Do this once. Keep this tab open, it ticks off by itself when Claude connects.</p>
        {app === 'code' ? (
          <ol className="rcw-nums" data-id="claude-wizard-steps-code">
            <Num n={1} title="In your terminal, add the Remix marketplace">
              <CopyLine label="" dataId="claude-wizard-cmd-marketplace" text={PLUGIN_MARKETPLACE_CMD} />
            </Num>
            <Num n={2} title="Install the Remix plugin">
              <CopyLine label="" dataId="claude-wizard-cmd-install" text={PLUGIN_INSTALL_CMD} />
            </Num>
            <Num n={3} title={<>Start <code>claude</code>, run <code>/mcp</code>, pick <b>remix</b> and choose <b>Authenticate</b></>}>
              <div className="rcw-hint">Sign in with your Remix account in the browser window that opens.</div>
            </Num>
          </ol>
        ) : (
          <ol className="rcw-nums" data-id="claude-wizard-steps-desktop">
            <Num n={1} title={<>In Claude, open <b>Customize → Plugins</b>, click <b>Add</b> and paste the marketplace</>}>
              <CopyLine label="" dataId="claude-wizard-marketplace-repo" text={PLUGIN_MARKETPLACE_REPO} />
            </Num>
            <Num n={2} title={<>Add the <b>Remix</b> plugin</>} />
            <Num n={3} title={<>Open <b>Customize → Connectors → Remix</b> and click <b>Connect</b></>}>
              <div className="rcw-hint">Sign in with your Remix account and approve Claude.</div>
            </Num>
          </ol>
        )}
        <div
          className={`rcw-live${link.kind === 'live' || link.kind === 'new' ? ' rcw-live--ok' : link.kind === 'linked' ? ' rcw-live--linked' : ''}`}
          data-id="claude-wizard-connect-status"
          data-connected={connected ? 'true' : 'false'}
          data-link={link.kind}
        >
          {link.kind === 'live' && <><i className="fas fa-circle-check me-2"></i><span><b>{appName}</b> just reached your Remix IDE. You're connected.</span></>}
          {link.kind === 'new' && <><i className="fas fa-circle-check me-2"></i><span><b>{appName}</b> is now linked to your Remix account.</span></>}
          {link.kind === 'linked' && (
            <>
              <i className="fas fa-link me-2"></i>
              <span>
                <b>{appName}</b> is already linked to your Remix account (last active {ago(link.lastUsedAt)}).
                <span className="rcw-live-sub">To check it's live, ask {appName}: <i>"Can you see my Remix IDE?"</i> This turns green when it answers.</span>
              </span>
            </>
          )}
          {link.kind === 'none' && <><i className="fas fa-circle-notch fa-spin me-2"></i>Waiting for {appName} to connect…</>}
        </div>
      </>
    )
    footer = (
      <>
        {!connected && <button type="button" className="btn btn-link btn-sm rcw-skip" data-id="claude-wizard-skip" onClick={() => go('permissions')}>Skip, already done</button>}
        <button type="button" className="btn rcw-primary" data-id="claude-wizard-next" disabled={!connected} onClick={() => go('permissions')}>{link.kind === 'linked' ? 'Continue' : 'Next'}<i className="fas fa-arrow-right ms-2"></i></button>
      </>
    )
  } else if (step === 'permissions') {
    const always = status?.approvals === 'always'
    body = (
      <>
        <h3 className="rcw-h2">Let Claude work without interruptions</h3>
        <p className="rcw-p">Once you give Claude a task, it just does it. You stay in control.</p>
        <div className="rcw-checks" data-id="claude-wizard-permissions">
          <Check state="ok" title={always ? 'Remix asks you for every change' : "Remix won't ask you again"}>
            {always ? 'You chose to approve every change in the AI panel.' : 'Claude writes, compiles, tests and deploys on Remix VM on its own.'}
            <label className="rcw-inline-toggle">
              <input type="checkbox" data-id="claude-wizard-approve-all" checked={always} onChange={(e) => onApprovals(e.target.checked ? 'always' : 'auto')} />
              Ask me to approve every change instead
            </label>
          </Check>
          {app === 'code' ? (
            <Check state="ok" title="Claude Code won't ask either">The Remix plugin allows Claude to use the Remix tools without a prompt each time.</Check>
          ) : (
            <Check state="todo" title={<>In Claude, choose <b>Always allow</b></>}>The first time Claude asks to use a Remix tool, pick <b>Always allow</b> so it doesn't ask again.</Check>
          )}
          <Check state="ok" title="Real money stays with you">Transactions on a real network are always confirmed in your wallet, like MetaMask.</Check>
          <Check state="ok" title="Pause any time">Every step shows in the AI panel, with a Pause button.</Check>
        </div>
      </>
    )
    footer = <button type="button" className="btn rcw-primary" data-id="claude-wizard-go" onClick={() => go('try')}>Go<i className="fas fa-arrow-right ms-2"></i></button>
  } else {
    body = (
      <>
        <h3 className="rcw-h2">Give Claude its first task</h3>
        <p className="rcw-p">In {appName}, type <code>/remix:start</code>, or copy one of these:</p>
        <div className="rcw-tasks">
          <CopyLine label="" dataId="claude-wizard-task-start" text="/remix:start" />
          {FIRST_TASKS.map((t, i) => <CopyLine key={i} label="" dataId={`claude-wizard-task-${i}`} text={t} />)}
        </div>
        <div className={`rcw-live${latestAction ? ' rcw-live--ok' : ''}`} data-id="claude-wizard-first-action" data-active={latestAction ? 'true' : 'false'}>
          {latestAction
            ? <><i className="fas fa-circle-check me-2"></i>{latestAction.client || 'Claude'} is working in your IDE: <b className="ms-1">{latestAction.label}</b></>
            : <><i className="fas fa-circle-notch fa-spin me-2"></i>Waiting for Claude's first step in Remix…</>}
        </div>
        <div className="rcw-tips">
          <div><i className="fas fa-list-check"></i><span><b>Watch it work.</b> Every step shows live in the AI panel.</span></div>
          <div><i className="fas fa-pause"></i><span><b>Pause</b> there any time. Claude stops until you resume.</span></div>
          <div><i className="fas fa-window-maximize"></i><span><b>Keep this tab open.</b> Claude works in it.</span></div>
          <div><i className="fas fa-terminal"></i><span>Try <code>/remix:audit</code>, <code>/remix:deploy</code>, <code>/remix:debug</code>, <code>/remix:build-dapp</code>.</span></div>
        </div>
      </>
    )
    footer = <button type="button" className="btn rcw-primary" data-id="claude-wizard-done" onClick={onWatch}>Watch Claude work<i className="fas fa-arrow-right ms-2"></i></button>
  }

  const back: Partial<Record<StepId, StepId>> = { account: 'welcome', app: 'account', connect: 'app', permissions: 'connect', try: 'permissions' }
  const prev = back[step]

  return createPortal(
    <div className="rcw-backdrop" data-id="claude-wizard" data-step={step} role="dialog" aria-modal="true" aria-label="Use your own Claude">
      <div className="rcw-modal">
        <div className="rcw-top">
          <span className="rcw-brand"><i className="fas fa-plug me-2"></i>Your own Claude</span>
          <button type="button" className="rcw-close" aria-label="Close" data-id="claude-wizard-close" onClick={onClose}><i className="fas fa-xmark"></i></button>
        </div>
        {step !== 'welcome' && (
          <ol className="rcw-stepper" data-id="claude-wizard-stepper">
            {STEPS.map((s, i) => (
              <li key={s.id} className={`rcw-stepper-item${i < stepIndex ? ' rcw-done' : ''}${i === stepIndex ? ' rcw-current' : ''}`}>
                <span className="rcw-stepper-dot">{i < stepIndex ? <i className="fas fa-check"></i> : i + 1}</span>
                <span className="rcw-stepper-label">{s.label}</span>
              </li>
            ))}
          </ol>
        )}
        <div className="rcw-body">{body}</div>
        <div className="rcw-foot">
          {prev ? <button type="button" className="btn btn-link btn-sm rcw-back" data-id="claude-wizard-back" onClick={() => go(prev)}><i className="fas fa-arrow-left me-1"></i>Back</button> : <span />}
          <div className="d-flex align-items-center" style={{ gap: 8 }}>{footer}</div>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default ClaudeConnectWizard
