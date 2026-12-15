/**
 * Draws on top of the IDE to show the user where something is: an outline
 * around one element and a short caption beside it, one step at a time.
 *
 * Display only: it never clicks, types or changes the page, and the overlay
 * ignores the mouse, so the user can keep working underneath it. Captions come
 * from the model, so they are set with textContent and never parsed as HTML.
 */

export interface PointerStep {
  el: Element
  caption?: string
}

export interface PointerOptions {
  /** How long each step stays on screen. */
  msPerStep?: number
  /** Dim the rest of the screen (tours); off for quick flashes. */
  dim?: boolean
  /**
   * Keep the last step on screen until it is cleared, replaced or the user
   * presses Escape. Talking takes as long as it takes, so a timer would cut it off.
   */
  holdLast?: boolean
}

/** A held highlight still goes away on its own after this long. */
const MAX_HOLD_MS = 10 * 60 * 1000

const ROOT_ID = 'remix-ai-pointer'
const MAX_CAPTION = 240
const PAD = 6

let runId = 0
/** A tour the model asked for; quick flashes must not cut it short. */
let tourActive = false
/** The run whose steps are on screen. */
let owner = 0

function ensureStyles(): void {
  if (document.getElementById(`${ROOT_ID}-style`)) return
  const style = document.createElement('style')
  style.id = `${ROOT_ID}-style`
  style.textContent = `
@keyframes remixAiPointerPulse { 0% { box-shadow: 0 0 0 0 rgba(255, 193, 7, .65) } 70% { box-shadow: 0 0 0 10px rgba(255, 193, 7, 0) } 100% { box-shadow: 0 0 0 0 rgba(255, 193, 7, 0) } }
#${ROOT_ID} { position: fixed; inset: 0; pointer-events: none; z-index: 2147483000; }
#${ROOT_ID} .rp-box { position: fixed; border: 3px solid #ffc107; border-radius: 8px; animation: remixAiPointerPulse 1.4s ease-out infinite; transition: all .25s ease; }
#${ROOT_ID}.rp-dim .rp-box { box-shadow: 0 0 0 9999px rgba(0, 0, 0, .6); animation: none; }
#${ROOT_ID} .rp-cap { position: fixed; max-width: 320px; padding: 8px 12px; border-radius: 8px; background: #ffc107; color: #212529; font: 500 13px/1.4 system-ui, -apple-system, sans-serif; box-shadow: 0 4px 16px rgba(0, 0, 0, .3); white-space: pre-wrap; transition: all .25s ease; }
#${ROOT_ID} .rp-step { display: block; font-size: 11px; opacity: .7; margin-top: 4px; }
`
  document.head.appendChild(style)
}

function root(dim: boolean): HTMLElement {
  let el = document.getElementById(ROOT_ID)
  if (!el) {
    el = document.createElement('div')
    el.id = ROOT_ID
    el.setAttribute('aria-live', 'polite')
    el.setAttribute('data-ai-user-only', '')
    document.body.appendChild(el)
  }
  el.className = dim ? 'rp-dim' : ''
  return el
}

/** True when the element takes up space on screen, so outlining it means something. */
export function isShown(el: Element): boolean {
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return false
  const style = window.getComputedStyle(el)
  return style.visibility !== 'hidden' && style.display !== 'none'
}

function place(container: HTMLElement, step: PointerStep, label: string | null): void {
  container.textContent = ''
  const r = step.el.getBoundingClientRect()
  const box = document.createElement('div')
  box.className = 'rp-box'
  box.style.left = `${r.left - PAD}px`
  box.style.top = `${r.top - PAD}px`
  box.style.width = `${r.width + PAD * 2}px`
  box.style.height = `${r.height + PAD * 2}px`
  container.appendChild(box)

  const text = (step.caption || '').trim().slice(0, MAX_CAPTION)
  if (!text && !label) return
  const cap = document.createElement('div')
  cap.className = 'rp-cap'
  cap.textContent = text
  if (label) {
    const n = document.createElement('span')
    n.className = 'rp-step'
    n.textContent = label
    cap.appendChild(n)
  }
  container.appendChild(cap)
  // Right of the element when there is room, else below, else above.
  const vw = window.innerWidth
  const vh = window.innerHeight
  const cw = Math.min(320, cap.offsetWidth || 320)
  const ch = cap.offsetHeight || 40
  let left = r.right + PAD + 12
  let topPx = r.top
  if (left + cw > vw - 8) {
    left = Math.max(8, Math.min(r.left, vw - cw - 8))
    topPx = r.bottom + PAD + 10
    if (topPx + ch > vh - 8) topPx = Math.max(8, r.top - PAD - 10 - ch)
  }
  cap.style.left = `${left}px`
  cap.style.top = `${Math.max(8, Math.min(topPx, vh - ch - 8))}px`
}

/** True when something else (a dialog, a popup) sits on top of the element's centre. */
export function isCovered(el: Element): boolean {
  const r = el.getBoundingClientRect()
  const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1)
  const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1)
  const top = document.elementFromPoint(x, y)
  return !!top && top !== el && !el.contains(top) && !top.contains(el)
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Wait until the time is up, another call takes over, or the user presses Escape. */
function hold(ms: number, id: number): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      clearInterval(poll)
      window.removeEventListener('keydown', onKey, true)
      resolve()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { runId++; done() } }
    const timer = setTimeout(done, ms)
    const poll = setInterval(() => { if (id !== runId) done() }, 250)
    window.addEventListener('keydown', onKey, true)
  })
}

/** Remove whatever is drawn and stop a running sequence. */
export function clearPointer(): void {
  runId++
  tourActive = false
  document.getElementById(ROOT_ID)?.remove()
}

/**
 * Show the steps one after the other. Resolves when the last step has been on
 * screen for its time, or early when another call takes over.
 */
export async function pointAt(steps: PointerStep[], opts: PointerOptions = {}): Promise<void> {
  if (typeof document === 'undefined' || !steps.length) return
  const id = ++runId
  const ms = Math.min(Math.max(opts.msPerStep ?? 4000, 800), 20000)
  ensureStyles()
  const container = root(!!opts.dim)
  owner = id
  // What the model asked to show is not cut short by follow-along flashes
  tourActive = !!opts.dim || steps.length > 1 || !!opts.holdLast
  let current: () => void = () => {}
  const onMove = () => current()
  window.addEventListener('resize', onMove)
  window.addEventListener('scroll', onMove, true)
  try {
    for (let i = 0; i < steps.length; i++) {
      if (id !== runId) return
      const step = steps[i]
      if (!step.el.isConnected) continue
      ;(step.el as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      const label = steps.length > 1 ? `${i + 1} of ${steps.length}` : null
      current = () => place(container, step, label)
      current()
      const last = i === steps.length - 1
      await hold(last && opts.holdLast ? MAX_HOLD_MS : ms, id)
    }
  } finally {
    window.removeEventListener('resize', onMove)
    window.removeEventListener('scroll', onMove, true)
    // A newer call owns the overlay once it draws; otherwise (done, Escape) this run removes it
    if (owner === id) {
      container.remove()
      tourActive = false
      owner = 0
    }
  }
}

/** A short highlight with no dimming, for "this is where it happened". */
export function flashElement(el: Element, caption?: string, ms = 2500): void {
  if (typeof document === 'undefined' || tourActive || !el || !isShown(el)) return
  void pointAt([{ el, caption }], { msPerStep: ms, dim: false })
}
