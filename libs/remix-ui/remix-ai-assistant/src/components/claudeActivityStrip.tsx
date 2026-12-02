import React, { useEffect, useRef, useState } from 'react'

/** Mirrors ClaudeActivityState from remixAIPlugin's ClaudeBridgeManager. */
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
}

export interface ClaudeActivityUi {
  items: ClaudeActivityUiItem[]
  working: boolean
  paused: boolean
  sessionStartedAt: number | null
}

interface Props {
  activity: ClaudeActivityUi | null
  onPause: (paused: boolean) => void
  onClear: () => void
  /** The user asked to watch Claude (top bar, end of the wizard): show a waiting state even before the first step. */
  watching?: boolean
  /** Changes each time the user asks to see the activity; the strip scrolls into view and flashes. */
  highlightKey?: number
  onStopWatching?: () => void
  onOpenGuide?: () => void
}

const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

const StatusIcon = ({ status }: { status: ClaudeActivityUiItem['status'] }) => {
  if (status === 'running') return <i className="fas fa-circle-notch fa-spin rai-ca-icon text-info"></i>
  if (status === 'ok') return <i className="fas fa-check rai-ca-icon text-success"></i>
  if (status === 'paused') return <i className="fas fa-pause rai-ca-icon text-warning"></i>
  return <i className="fas fa-xmark rai-ca-icon text-danger"></i>
}

/** "Claude is working" strip above the prompt: a live timeline of what the user's Claude does in the IDE. */
export function ClaudeActivityStrip({ activity, onPause, onClear, watching, highlightKey, onStopWatching, onOpenGuide }: Props) {
  const [expanded, setExpanded] = useState(true)
  const [, setTick] = useState(0)
  const [flash, setFlash] = useState(false)
  const listRef = useRef<HTMLOListElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const items = (activity?.items || []).filter(i => !activity?.sessionStartedAt || i.startedAt >= activity.sessionStartedAt)
  const running = items.some(i => i.status === 'running')
  const working = !!activity?.working || running
  const paused = !!activity?.paused

  // Durations and the idle state change with time, not only with events
  useEffect(() => {
    if (!items.length) return
    const t = setInterval(() => setTick(x => x + 1), working ? 1000 : 10_000)
    return () => clearInterval(t)
  }, [items.length, working])

  useEffect(() => {
    if (expanded && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [items.length, items[items.length - 1]?.status, expanded])

  useEffect(() => {
    if (!highlightKey) return
    setExpanded(true)
    setFlash(true)
    // Wait a frame: the strip may only render now that `watching` is set
    requestAnimationFrame(() => rootRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
    const t = setTimeout(() => setFlash(false), 1600)
    return () => clearTimeout(t)
  }, [highlightKey])

  if (!items.length && !paused) {
    if (!watching) return null
    return (
      <div className="rai-panel-strip" ref={rootRef}>
        <div className={`rai-ca rai-ca--waiting${flash ? ' rai-ca--flash' : ''}`} data-id="claude-activity" data-state="waiting">
          <div className="rai-ca-head">
            <div className="rai-ca-headbtn">
              <span className="rai-ca-dot" aria-hidden="true"></span>
              <span className="rai-ca-titles">
                <span className="rai-ca-title" data-id="claude-activity-title">Waiting for Claude…</span>
                <span className="rai-ca-sub">Ask Claude to do something in Remix. Each step shows up here live.</span>
              </span>
            </div>
            {onStopWatching && (
              <button type="button" className="btn btn-sm rai-ca-clear" title="Hide" data-id="claude-activity-hide" onClick={onStopWatching}>
                <i className="fas fa-xmark"></i>
              </button>
            )}
          </div>
          <div className="rai-ca-note rai-ca-note--hint" data-id="claude-activity-waiting">
            Try: <code>/remix:start</code> or <i>"Create an ERC-20 token in Remix and compile it"</i>
            {onOpenGuide && <> · <button type="button" className="btn btn-link btn-sm p-0 rai-ca-link" data-id="claude-activity-guide" onClick={onOpenGuide}>Setup guide</button></>}
          </div>
        </div>
      </div>
    )
  }

  const current = [...items].reverse().find(i => i.status === 'running') || items[items.length - 1]
  const client = current?.client || 'Claude'
  const steps = items.filter(i => i.status !== 'paused').length
  const failed = items.filter(i => i.status === 'error').length
  const first = items[0]
  const last = items[items.length - 1]
  const span = first ? (working ? Date.now() : (last.endedAt || last.startedAt)) - first.startedAt : 0

  let title: string
  if (paused) title = `${client} is paused`
  else if (working) title = `${client} is working in your IDE`
  else title = `${client} finished`

  return (
    <div className="rai-panel-strip" ref={rootRef}>
      <div className={`rai-ca${working && !paused ? ' rai-ca--working' : ''}${paused ? ' rai-ca--paused' : ''}${flash ? ' rai-ca--flash' : ''}`} data-id="claude-activity" data-state={paused ? 'paused' : working ? 'working' : 'idle'}>
        <div className="rai-ca-head">
          <button type="button" className="rai-ca-headbtn" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} data-id="claude-activity-toggle">
            <span className="rai-ca-dot" aria-hidden="true"></span>
            <span className="rai-ca-titles">
              <span className="rai-ca-title" data-id="claude-activity-title">{title}</span>
              <span className="rai-ca-sub">
                {current && working && !paused ? <span data-id="claude-activity-current">{current.label}</span> : (
                  <>{steps} step{steps === 1 ? '' : 's'}{failed ? ` · ${failed} failed` : ''}{span > 1000 ? ` · ${duration(span)}` : ''}</>
                )}
              </span>
            </span>
            <i className={`fas fa-chevron-${expanded ? 'down' : 'up'} rai-ca-chev`}></i>
          </button>
          <button
            type="button"
            className={`btn btn-sm rai-ca-pause${paused ? ' rai-ca-pause--resume' : ''}`}
            data-id="claude-activity-pause"
            title={paused ? 'Let Claude continue' : 'Stop Claude from using Remix until you resume'}
            onClick={() => onPause(!paused)}
          >
            <i className={`fas fa-${paused ? 'play' : 'pause'} me-1`}></i>{paused ? 'Resume' : 'Pause'}
          </button>
          {!working && !paused && (
            <button type="button" className="btn btn-sm rai-ca-clear" title="Clear" data-id="claude-activity-clear" onClick={onClear}>
              <i className="fas fa-xmark"></i>
            </button>
          )}
        </div>
        {paused && (
          <div className="rai-ca-note" data-id="claude-activity-paused-note">Claude can't use Remix while paused. Press Resume, then tell Claude to continue.</div>
        )}
        {expanded && items.length > 0 && (
          <ol className="rai-ca-list" ref={listRef} data-id="claude-activity-list">
            {items.map(i => (
              <li key={i.id} className={`rai-ca-item rai-ca-item--${i.status}`} data-id="claude-activity-item" data-tool={i.tool} data-status={i.status}>
                <StatusIcon status={i.status} />
                <span className="rai-ca-label">
                  <span>{i.label}</span>
                  {i.detail && i.detail !== i.label && <span className="rai-ca-detail" title={i.detail}>{i.detail}</span>}
                  {i.status === 'error' && i.error && <span className="rai-ca-error" title={i.error}>{i.error}</span>}
                </span>
                <span className="rai-ca-time">{i.status === 'running' ? duration(Date.now() - i.startedAt) : i.endedAt && i.endedAt - i.startedAt >= 1000 ? duration(i.endedAt - i.startedAt) : ''}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

export default ClaudeActivityStrip
