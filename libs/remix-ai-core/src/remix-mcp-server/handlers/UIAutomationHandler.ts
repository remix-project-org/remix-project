import { Plugin } from '@remixproject/engine'
import { IMCPToolResult } from '../../types/mcp'
import { RemixToolDefinition, ToolCategory } from '../types/mcpTools'
import { BaseToolHandler } from '../registry/RemixToolRegistry'
import { remixAILogger } from '../../helpers/logger'
import { screenshotBuffer, screenshotMarker } from '../../inferencers/deepagent/visionBuffer'
import { screenshotConsent } from '../../inferencers/deepagent/screenshotConsent'
import { captureElementPng, defaultCaptureTarget, findOpenOverlay, annotatePngWithMarks, ElementMark, thumbnailDataUrl, previewDataUrl, downscaleDataUrl, MODEL_MAX_EDGE } from '../../helpers/domCapture'
import remixUiMap from '../context/remixUiMap.json'
import { pointAt, clearPointer, isShown, isCovered, PointerStep } from '../../helpers/screenPointer'

/**
 * Lets the assistant see and drive the Remix IDE surface the user is looking at.
 *
 * This works because the assistant is a `ViewPlugin`, not an iframe: remix-ai-core
 * runs on the main thread in the same document as the editor, the panels, the
 * terminal and the icon bar. So these handlers can touch `document` directly.
 *
 * Two things it deliberately cannot do:
 *  - Cross-origin iframe plugins (every "native" plugin) are opaque. They are
 *    invisible to `inspect_ui` and rasterize blank in a screenshot.
 *  - Monaco renders imperfectly through DOM rasterization; read the file instead
 *    of screenshotting the editor.
 */

// ---------------------------------------------------------------------------
// Element ref registry
// ---------------------------------------------------------------------------

/**
 * CSS selectors the model invents are brittle and unverifiable. Instead
 * `inspect_ui` hands out short refs (`e12`) that the automation tools resolve
 * back to the exact node that was described. A ref pointing at a node that has
 * since been detached fails loudly rather than clicking the wrong thing.
 */
const elementRefs = new Map<string, Element>()
let refCounter = 0

function resetRefs(): void {
  // Dropped wholesale on every snapshot, so the map never outlives one turn
  // and cannot pin detached nodes in memory.
  elementRefs.clear()
  refCounter = 0
}

function registerRef(el: Element): string {
  const ref = `e${++refCounter}`
  elementRefs.set(ref, el)
  return ref
}

const USER_ONLY_SELECTOR = [
  '[data-ai-user-only]',
  '.tool-approval-card',
  '.tool-approval-card__btn',
  '.hitl-pending-summary',
  '[data-id="ai-diff-actions"]',
  '[data-id="hitl-auto-accept-banner"]'
].join(',')

function isUserOnly(el: Element): boolean {
  try {
    return !!el.closest(USER_ONLY_SELECTOR)
  } catch {
    return true
  }
}

function resolveRef(ref: string): Element | null {
  const el = elementRefs.get(ref)
  if (!el || !el.isConnected || isUserOnly(el)) {
    elementRefs.delete(ref)
    return null
  }
  return el
}

const STALE_REF_HINT = 'Call inspect_ui again to get fresh refs — the UI has changed since the snapshot.'

// ---------------------------------------------------------------------------
// DOM snapshot
// ---------------------------------------------------------------------------

const MAX_SNAPSHOT_NODES = 900
const MAX_TEXT_LEN = 100

const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'OPTION'])
// Compared against an upper-cased tag name: SVG elements keep their authored
// case in `tagName` ("svg", "path"), unlike HTML elements which are always
// upper-case. Matching naively would walk into every Font Awesome icon.
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH', 'DEFS', 'BR', 'HR'])

const isSkippedTag = (el: Element): boolean => SKIPPED_TAGS.has((el.tagName || '').toUpperCase())

const TAG_TO_ROLE: Record<string, string> = {
  A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox',
  IMG: 'image', UL: 'list', OL: 'list', LI: 'listitem', TABLE: 'table',
  H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
  IFRAME: 'iframe', LABEL: 'label', FORM: 'form', NAV: 'navigation'
}

function isVisible(el: Element, style: CSSStyleDeclaration): boolean {
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return false
  // Fully scrolled out of the viewport in either direction.
  if (rect.bottom < 0 || rect.right < 0) return false
  if (rect.top > window.innerHeight || rect.left > window.innerWidth) return false
  return true
}

function roleOf(el: Element): string {
  const explicit = el.getAttribute('role')
  if (explicit) return explicit
  const tag = el.tagName
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type
    if (type === 'checkbox') return 'checkbox'
    if (type === 'radio') return 'radio'
    if (type === 'button' || type === 'submit') return 'button'
    return 'textbox'
  }
  return TAG_TO_ROLE[tag] || tag.toLowerCase()
}

function ownText(el: Element): string {
  let text = ''
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent
  }
  return text.replace(/\s+/g, ' ').trim()
}

function accessibleName(el: Element): string {
  const label = el.getAttribute('aria-label')
  if (label) return label.trim()

  const labelledBy = el.getAttribute('aria-labelledby')
  if (labelledBy) {
    const target = document.getElementById(labelledBy)
    if (target) return (target.textContent || '').replace(/\s+/g, ' ').trim()
  }

  const title = el.getAttribute('title')
  if (title) return title.trim()

  const alt = el.getAttribute('alt')
  if (alt) return alt.trim()

  const placeholder = el.getAttribute('placeholder')
  if (placeholder) return placeholder.trim()

  const own = ownText(el)
  if (own) return own

  // Buttons and links are often just an icon plus a nested label.
  if (INTERACTIVE_TAGS.has(el.tagName) || el.getAttribute('role')) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim()
  }
  return ''
}

/**
 * `parentIsPointer` is the computed `cursor` of the nearest ancestor, needed
 * because `cursor` is an inherited property: without it every icon and label
 * inside a clickable row also looks clickable, and one row yields five refs.
 * Only the outermost element of a pointer subtree is claimed.
 */
function isInteractive(el: Element, style: CSSStyleDeclaration, parentIsPointer: boolean): boolean {
  if (INTERACTIVE_TAGS.has(el.tagName)) return true
  if (el.hasAttribute('onclick')) return true
  if ((el as HTMLElement).isContentEditable) return true
  const role = el.getAttribute('role')
  if (role && ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'switch', 'option', 'combobox', 'textbox'].includes(role)) return true
  const tabIndex = el.getAttribute('tabindex')
  if (tabIndex && tabIndex !== '-1') return true

  // React attaches nothing to the node itself when a container owns the
  // handler. The file explorer is the extreme case: every row is a plain <li>
  // and a single `onClick` on the virtuoso wrapper walks up from `event.target`
  // looking for `data-path`. None of the signals above fire, so before this
  // check the whole file tree came back with zero refs — the model could read
  // the file names and had no way to click any of them.
  if (el.hasAttribute('data-path')) return true

  // The general form of the same problem: a div styled as clickable. The
  // stylesheet uses `cursor: pointer` to tell the user it is actionable, which
  // is the same thing the model needs to know.
  if (style.cursor === 'pointer' && !parentIsPointer) return true

  return false
}

interface SnapshotLine {
  depth: number
  text: string
}

const SENSITIVE_FIELD_RE = /key|token|secret|passw|private|mnemonic|seed|credential/i

function isSensitiveField(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') return true
  const hints = [el.name, el.id, el.getAttribute('data-id'), el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('autocomplete')]
  return hints.some((hint) => !!hint && SENSITIVE_FIELD_RE.test(hint))
}

function describe(el: Element, interactive: boolean): string {
  const parts: string[] = [roleOf(el)]

  // A row claimed through `data-path` or `cursor: pointer` usually carries its
  // label in a nested span, so `accessibleName` finds nothing on the node
  // itself. Falling back to the subtree text is what makes such a row readable
  // as `listitem "1_Storage.sol"` rather than an anonymous `listitem`.
  let name = accessibleName(el)
  if (!name && interactive) name = (el.textContent || '').replace(/\s+/g, ' ').trim()
  name = name.slice(0, MAX_TEXT_LEN)
  if (name) parts.push(JSON.stringify(name))

  if (interactive) parts.push(isUserOnly(el) ? '(user-only control — cannot be clicked or typed into)' : `[ref=${registerRef(el)}]`)

  const dataId = el.getAttribute('data-id')
  if (dataId) parts.push(`data-id=${dataId}`)

  // The explorer addresses rows by workspace-relative path; surfacing it saves
  // the model from parsing it back out of the data-id.
  const dataPath = el.getAttribute('data-path')
  if (dataPath) parts.push(`path=${JSON.stringify(dataPath)}`)

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (el.value) parts.push(isSensitiveField(el) ? 'value=<redacted>' : `value=${JSON.stringify(el.value.slice(0, MAX_TEXT_LEN))}`)
    if (el.disabled) parts.push('disabled')
  }
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    parts.push(el.checked ? 'checked' : 'unchecked')
  }
  if (el instanceof HTMLButtonElement && el.disabled) parts.push('disabled')
  if (el.getAttribute('aria-selected') === 'true') parts.push('selected')
  if (el.getAttribute('aria-expanded')) parts.push(`expanded=${el.getAttribute('aria-expanded')}`)
  if (el.tagName === 'IFRAME') parts.push('(cross-origin plugin — contents not visible)')

  return parts.join(' ')
}

function snapshot(root: Element): { lines: SnapshotLine[]; truncated: boolean } {
  const lines: SnapshotLine[] = []
  let truncated = false

  // `isRoot` bypasses the visibility gate for the starting node. A scoping
  // container can legitimately have a zero-size box (display:contents, a
  // wrapper whose children are absolutely positioned) while everything inside
  // it is on screen — bailing there would silently return an empty tree.
  const walk = (el: Element, depth: number, isRoot = false, parentIsPointer = false): void => {
    if (lines.length >= MAX_SNAPSHOT_NODES) {
      truncated = true
      return
    }
    if (isSkippedTag(el)) return

    // Resolved once and shared: `isVisible` and `isInteractive` both need it,
    // and `getComputedStyle` is the expensive call in this walk.
    let style: CSSStyleDeclaration
    try {
      style = window.getComputedStyle(el)
    } catch {
      return
    }
    if (!isRoot && !isVisible(el, style)) return

    // One malformed node must not lose the whole snapshot.
    let interactive = false
    let name = ''
    try {
      interactive = isInteractive(el, style, parentIsPointer)
      name = accessibleName(el)
    } catch { /* treat as an unnamed, non-interactive container */ }

    // Keep interactive nodes always; keep plain containers only when they
    // contribute a name the model can anchor on.
    const worthEmitting = !isRoot &&
      (interactive || (name.length > 0 && el.children.length === 0) || roleOf(el) === 'heading')

    let childDepth = depth
    if (worthEmitting) {
      try {
        lines.push({ depth, text: describe(el, interactive) })
        childDepth = depth + 1
      } catch { /* skip this node, keep walking */ }
    }

    // An interactive node's own label is already captured; don't re-walk into
    // its icon spans and produce a wall of noise.
    if (interactive && (el.textContent || '').length < MAX_TEXT_LEN) return

    const childParentIsPointer = parentIsPointer || style.cursor === 'pointer'
    for (const child of Array.from(el.children)) walk(child, childDepth, false, childParentIsPointer)
  }

  walk(root, 0, true)
  return { lines, truncated }
}

function requireDom(): string | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return 'No DOM available in this context — UI tools only work in the browser/desktop IDE.'
  }
  return null
}

/** ` "Title"` of an open dialog, for labels; empty when it has none. */
function overlayTitle(overlay: Element): string {
  const titleEl = overlay.querySelector('.modal-title, [id$="-title"], h1, h2, h3, h4, h5, h6')
  const title = (titleEl?.textContent || overlay.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()
  return title ? ` "${title.slice(0, MAX_TEXT_LEN)}"` : ''
}

function ideRoot(): Element {
  // Modals are portalled onto <body>, outside the shell, and block the IDE
  // behind them — while one is open it is the only thing that can be used.
  const overlay = findOpenOverlay()
  if (overlay) return overlay

  // The app shell rendered by remix-app.tsx — top bar, icon bar, both side
  // panels, the main panel and the status bar, without the document-level
  // portals hanging off <body>.
  return document.querySelector('[data-id="remixIdeShell"]') ||
    document.querySelector('[data-id="remixIDE"]') ||
    document.getElementById('main-panel')?.parentElement ||
    document.body
}

/**
 * Resolves a model-supplied selector. Models routinely pass prose ("the side
 * panel") rather than CSS, and `querySelector` throws a DOMException on those
 * rather than returning null — so the syntax error is reported as such instead
 * of surfacing as an opaque tool failure.
 */
function resolveScope(selector?: string): { root?: Element; error?: string } {
  if (!selector) return { root: ideRoot() }
  try {
    const root = document.querySelector(selector)
    if (!root) return { error: `No element matches selector "${selector}". Omit \`selector\` to snapshot the whole IDE.` }
    return { root }
  } catch {
    return { error: `"${selector}" is not a valid CSS selector. Use a CSS selector such as '#side-panel' or '[data-id="remixIdeSidePanel"]', or omit it to snapshot the whole IDE.` }
  }
}

// ---------------------------------------------------------------------------
// inspect_ui
// ---------------------------------------------------------------------------

interface InspectUIArgs { selector?: string }

export class InspectUIHandler extends BaseToolHandler {
  name = 'inspect_ui'
  description = 'Take a structured text snapshot of what is currently visible in the Remix IDE: roles, labels, data-ids, values and a [ref=eN] handle for every interactive element. Call this before clicking or typing — click_element and type_into_element only accept refs from the most recent snapshot. Cheap: prefer this over capture_ui_screenshot unless the visual appearance itself matters. For where a feature lives in general, call get_ui_map first — it is static and answers most "where is X" questions without a snapshot. Note that the file explorer tree is virtualised: only the rows currently scrolled into view exist, so a file you cannot see here is not missing — use open_file instead of hunting for it.'
  inputSchema = {
    type: 'object',
    properties: {
      selector: {
        type: 'string',
        description: 'Optional CSS selector to scope the snapshot (e.g. "#side-panel"). Defaults to the whole IDE.'
      }
    },
    required: []
  }

  getPermissions(): string[] { return ['ui:read'] }

  async execute(args: InspectUIArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const domError = requireDom()
    if (domError) return this.createErrorResult(domError)

    try {
      const { root, error } = resolveScope(args?.selector)
      if (error) return this.createErrorResult(error)

      resetRefs()
      const { lines, truncated } = snapshot(root)

      if (lines.length === 0) {
        return this.createSuccessResult(
          `UI snapshot of ${args?.selector || 'the Remix IDE'} is empty — nothing inside it is currently visible. ` +
          'The panel may be collapsed, or the content may live in a cross-origin plugin iframe, which cannot be inspected. ' +
          'Try get_ui_state to see which panels are open.'
        )
      }

      const body = lines.map((l) => `${'  '.repeat(l.depth)}- ${l.text}`).join('\n')
      const overlay = !args?.selector && findOpenOverlay()
      const overlayNote = overlay
        ? `An open dialog${overlayTitle(overlay)} covers the IDE, so this snapshot shows only the dialog. Fill it in, confirm or close it to reach the rest of the interface. `
        : ''
      const header = `${overlayNote}UI snapshot (${lines.length} nodes, ${elementRefs.size} interactive refs)${truncated ? ' — TRUNCATED, narrow the scope with `selector`' : ''}. ` +
        'A capture_ui_screenshot taken now will badge these refs onto the image:'
      return this.createSuccessResult(`${header}\n${body}`)
    } catch (e: any) {
      remixAILogger.error('[inspect_ui] failed', e)
      return this.createErrorResult(`Failed to inspect the UI: ${e?.message || e?.name || String(e)}`)
    }
  }
}

// ---------------------------------------------------------------------------
// get_ui_map
// ---------------------------------------------------------------------------

export class GetUIMapHandler extends BaseToolHandler {
  name = 'get_ui_map'
  description = 'Return the map of the Remix IDE interface: which panel owns which capability, the plugin call that drives it, and the data-id of every significant control. Read this FIRST when a request involves finding or operating a feature in the UI — it is static, so it costs one call and saves guessing selectors or hunting through inspect_ui output. Pair it with get_ui_state for what is currently open.'
  inputSchema = {
    type: 'object',
    properties: {
      area: {
        type: 'string',
        description: 'Optional filter: a region id (topBar, iconPanel, sidePanel, mainPanel, rightSidePanel, terminal, statusBar) or a plugin name (solidity, udapp, filePanel, debugger, settings, …). Omit for the whole map.'
      }
    },
    required: []
  }

  getPermissions(): string[] { return ['ui:read'] }

  async execute(args: { area?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    const map = remixUiMap as any
    if (!args?.area) return this.createSuccessResult(map)

    const area = args.area.toLowerCase()
    const region = (map.layout?.regions || []).find((r: any) => r.id?.toLowerCase() === area)
    const panel = (map.panels || []).find(
      (p: any) => p.plugin?.toLowerCase() === area || p.displayName?.toLowerCase() === area
    )

    if (!region && !panel) {
      const known = [
        ...(map.layout?.regions || []).map((r: any) => r.id),
        ...(map.panels || []).map((p: any) => p.plugin)
      ].join(', ')
      return this.createErrorResult(`No UI area named "${args.area}". Known areas: ${known}.`)
    }

    return this.createSuccessResult({
      conventions: map.conventions,
      ...(region ? { region } : {}),
      ...(panel ? { panel } : {})
    })
  }
}

// ---------------------------------------------------------------------------
// get_ui_state
// ---------------------------------------------------------------------------

export class GetUIStateHandler extends BaseToolHandler {
  name = 'get_ui_state'
  description = 'Report which parts of the Remix IDE are currently open: the focused side-panel and right-panel plugins, whether panels are hidden or maximized, the terminal state, the active file and the open editor tabs. Use this for "what am I looking at" questions — it is cheaper and more reliable than a screenshot. get_ui_map describes what each panel is for; this reports which of them are open right now.'
  inputSchema = { type: 'object', properties: {}, required: []}

  getPermissions(): string[] { return ['ui:read'] }

  async execute(args: any, plugin: Plugin): Promise<IMCPToolResult> {
    const state: Record<string, any> = {}

    const safeCall = async (target: string, method: string, ...params: any[]) => {
      try {
        return await plugin.call(target as any, method as any, ...params)
      } catch {
        return undefined
      }
    }

    state.sidePanel = {
      activePlugin: await safeCall('sidePanel', 'currentFocus'),
      hidden: await safeCall('sidePanel', 'isPanelHidden')
    }
    state.rightSidePanel = {
      activePlugin: await safeCall('rightSidePanel', 'currentFocus'),
      maximized: await safeCall('rightSidePanel', 'isRightSidePanelMaximized')
    }
    state.layout = await safeCall('layout', 'getLayoutState')
    state.currentFile = await safeCall('fileManager', 'getCurrentFile')
    // fileManager only records files opened through it; one the editor switched
    // to by itself (an accepted RemixAI diff) is current yet missing from the map
    const opened = Object.keys((await safeCall('fileManager', 'getOpenedFiles')) || {})
    if (state.currentFile && !opened.includes(state.currentFile)) opened.unshift(state.currentFile)
    state.openFiles = opened

    const iconState = await safeCall('menuicons', 'getPluginState')
    if (iconState) state.iconBar = iconState

    if (typeof document !== 'undefined') {
      state.theme = document.documentElement.getAttribute('data-bs-theme') ||
        document.documentElement.getAttribute('data-theme') || undefined
      state.viewport = { width: window.innerWidth, height: window.innerHeight }
    }

    return this.createSuccessResult(state)
  }
}

// ---------------------------------------------------------------------------
// capture_ui_screenshot
// ---------------------------------------------------------------------------

interface CaptureArgs { selector?: string; ref?: string; reason?: string; marks?: boolean }

/**
 * Badges past this point stop helping: the image turns into a wall of numbers
 * and the boxes underneath become unreadable. The refs left unbadged are still
 * in the `inspect_ui` snapshot, so nothing is lost — narrow the capture with
 * `ref`/`selector` to badge a dense region.
 */
const MAX_MARKS = 60

/** Below this an element is too small to carry a legible badge. */
const MIN_MARK_EDGE = 8

/**
 * Collects the live `inspect_ui` refs that fall inside the captured region.
 *
 * Returned in ref order, so the numbering the model reads in the image runs in
 * the same order as the snapshot it already has.
 */
function marksInRegion(origin: DOMRect): { marks: ElementMark[]; total: number } {
  const marks: ElementMark[] = []
  let total = 0

  for (const [ref, el] of elementRefs) {
    if (!el.isConnected) continue
    const rect = el.getBoundingClientRect()
    if (rect.width < MIN_MARK_EDGE || rect.height < MIN_MARK_EDGE) continue
    // Intersection, not containment: a control clipped by the region's edge is
    // still worth badging.
    if (rect.right < origin.left || rect.bottom < origin.top) continue
    if (rect.left > origin.right || rect.top > origin.bottom) continue

    total++
    if (marks.length >= MAX_MARKS) continue

    marks.push({
      // The badge is the ref without its `e` prefix — `e12` draws as `12` —
      // so reading a number off the image is enough to call click_element.
      label: ref.replace(/^e/, ''),
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    })
  }

  return { marks, total }
}

export class CaptureUIScreenshotHandler extends BaseToolHandler {
  name = 'capture_ui_screenshot'
  description = 'Render what is currently on screen in the Remix IDE to an image and attach it to the conversation so you can look at it. Use only when the visual appearance matters (layout, colours, a rendered DApp, a chart) — for structure and labels use inspect_ui instead, which is far cheaper. If you ran inspect_ui first, every interactive element is outlined and badged with its ref number, so you can act on what you see: the badge reading 12 is ref "e12" for click_element. Cross-origin plugin iframes render blank and the code editor renders imperfectly.'
  inputSchema = {
    type: 'object',
    properties: {
      selector: {
        type: 'string',
        description: 'Optional CSS selector to capture just one region (e.g. "#side-panel"). Defaults to the whole IDE window.'
      },
      ref: {
        type: 'string',
        description: 'Optional element ref from the latest inspect_ui snapshot (e.g. "e12") to capture just that element. Use this instead of guessing a selector for something the snapshot already identified.'
      },
      reason: {
        type: 'string',
        description: 'Short note on what you are trying to see. Shown to the user.'
      },
      marks: {
        type: 'boolean',
        description: 'Draw the numbered ref badges. Default true. Set false when the raw appearance is what matters — judging a DApp\'s design, reading a chart — and the overlay would get in the way.'
      }
    },
    required: []
  }

  getPermissions(): string[] { return ['ui:read'] }

  async execute(args: CaptureArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const domError = requireDom()
    if (domError) return this.createErrorResult(domError)

    // ToolApprovalGate is where consent is actually obtained. This is the
    // backstop: the tool is registered unconditionally, so a call path that
    // bypassed the gate must fail closed rather than quietly photograph the
    // user's screen.
    if (!screenshotConsent.isAllowed()) {
      remixAILogger.warn('[capture_ui_screenshot] blocked — no consent on record')
      return this.createErrorResult(
        'Screen capture was not approved by the user. Use inspect_ui or get_ui_state to read the interface instead.'
      )
    }

    try {
      let target: HTMLElement
      let label: string

      if (args?.ref) {
        const el = resolveRef(args.ref)
        if (!el) return this.createErrorResult(`Unknown or stale ref "${args.ref}". ${STALE_REF_HINT}`)
        target = el as HTMLElement
        label = `${args.ref} (${describe(el, true)})`
      } else {
        const { root, error } = args?.selector ? resolveScope(args.selector) : { root: defaultCaptureTarget(), error: undefined }
        if (error) return this.createErrorResult(error)
        target = root as HTMLElement
        const overlay = !args?.selector && findOpenOverlay()
        label = args?.selector || (overlay ? `the open dialog${overlayTitle(overlay)}` : 'the Remix IDE')
      }

      const origin = target.getBoundingClientRect()
      const capture = await captureElementPng(target)
      let { dataUrl } = capture
      const { width, height, degraded } = capture

      // Set of marks: the badges are the bridge between seeing and acting. The
      // model can only draw on refs it already holds, so a capture taken before
      // any inspect_ui simply comes back plain.
      let drawn = 0
      let skipped = 0
      if (args?.marks !== false) {
        const { marks, total } = marksInRegion(origin)
        if (marks.length > 0) {
          const annotated = await annotatePngWithMarks(dataUrl, origin, marks)
          dataUrl = annotated.dataUrl
          drawn = annotated.drawn
          skipped = total - drawn
        }
      }

      const capturedAt = Date.now()
      // The capture is rasterized at the screen's pixel ratio so the copy the
      // user opens is sharp; the model's copy is capped, since every vision
      // model downsamples past MODEL_MAX_EDGE anyway.
      const forModel = await downscaleDataUrl(dataUrl, MODEL_MAX_EDGE)
      const id = screenshotBuffer.put({
        dataUrl: forModel.dataUrl,
        width: forModel.width,
        height: forModel.height,
        label,
        capturedAt
      })

      // Show the user what the model is about to look at: a thumbnail for the
      // chat bubble, plus a full-view JPEG to open from it. Neither reaches
      // IndexedDB at full size — `stripAttachmentPayloads` drops the latter.
      try {
        const [thumbnail, preview] = await Promise.all([
          thumbnailDataUrl(dataUrl),
          previewDataUrl(dataUrl)
        ])
        if (thumbnail) {
          plugin.emit('aiScreenshotCaptured', {
            id,
            thumbnailDataUrl: thumbnail,
            previewDataUrl: preview,
            width,
            height,
            label,
            capturedAt,
            reason: args?.reason
          })
        }
      } catch (e) {
        // The user losing the receipt is bad; the capture failing because of
        // it would be worse.
        remixAILogger.warn('[capture_ui_screenshot] could not publish the preview', e)
      }

      const marksNote = drawn > 0
        ? ` ${drawn} interactive element(s) are outlined and badged with their ref number — the badge reading 12 is ref "e12", which click_element and type_into_element accept. The badges are only valid until the next inspect_ui.` +
          (skipped > 0 ? ` ${skipped} further ref(s) in view were left unbadged to keep the image readable — capture a narrower region with \`ref\` or \`selector\` to badge those.` : '')
        : (args?.marks === false
          ? ''
          : ' No ref badges were drawn — run inspect_ui first if you need to act on what you see.')

      return this.createSuccessResult(
        `Screenshot of ${label} captured (${width}×${height}).` +
        (degraded ? ' Some images could not be inlined and render blank.' : '') +
        marksNote +
        ` The image follows this message. ${screenshotMarker(id)}`
      )
    } catch (e: any) {
      remixAILogger.error('[capture_ui_screenshot] failed', e)
      return this.createErrorResult(`Failed to capture the UI: ${e?.message || e}`)
    }
  }
}

// ---------------------------------------------------------------------------
// click_element
// ---------------------------------------------------------------------------

function dispatchMouseSequence(el: Element): void {
  const rect = el.getBoundingClientRect()
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    button: 0
  }
  el.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1, isPrimary: true }))
  el.dispatchEvent(new MouseEvent('mousedown', init))
  el.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1, isPrimary: true }))
  el.dispatchEvent(new MouseEvent('mouseup', init))
  el.dispatchEvent(new MouseEvent('click', init))
}

interface ClickArgs { ref: string }

export class ClickElementHandler extends BaseToolHandler {
  name = 'click_element'
  description = 'Click an element in the Remix IDE by the [ref=eN] handle returned by inspect_ui. Prefer a dedicated tool or plugin API when one exists — only click when there is no other way to reach the behaviour. Always call inspect_ui first; refs from an older snapshot are rejected.'
  inputSchema = {
    type: 'object',
    properties: {
      ref: { type: 'string', description: 'Element ref from the latest inspect_ui snapshot, e.g. "e12".' }
    },
    required: ['ref']
  }

  getPermissions(): string[] { return ['ui:interact'] }

  validate(args: ClickArgs): boolean | string {
    return this.validateRequired(args, ['ref'])
  }

  async execute(args: ClickArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const domError = requireDom()
    if (domError) return this.createErrorResult(domError)

    const el = resolveRef(args.ref)
    if (!el) return this.createErrorResult(`Unknown or stale ref "${args.ref}". ${STALE_REF_HINT}`)

    if ((el as HTMLButtonElement).disabled) {
      return this.createErrorResult(`Element ${args.ref} (${describe(el, false)}) is disabled and cannot be clicked.`)
    }

    try {
      el.scrollIntoView({ block: 'center', inline: 'center' })
      if (typeof (el as HTMLElement).focus === 'function') (el as HTMLElement).focus()
      dispatchMouseSequence(el)
      return this.createSuccessResult(`Clicked ${describe(el, false)}. Call inspect_ui again to see the result — refs are now stale.`)
    } catch (e: any) {
      return this.createErrorResult(`Failed to click ${args.ref}: ${e?.message || e}`)
    }
  }
}

// ---------------------------------------------------------------------------
// type_into_element
// ---------------------------------------------------------------------------

/**
 * React tracks input values on the DOM node and skips `onChange` when it sees
 * a value it thinks it already set. Writing through the prototype's native
 * setter defeats that tracking, which is the only way a synthetic edit reaches
 * a controlled component.
 */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) setter.call(el, value)
  else el.value = value
}

interface TypeArgs { ref: string; text: string; clear?: boolean; submit?: boolean }

export class TypeIntoElementHandler extends BaseToolHandler {
  name = 'type_into_element'
  description = 'Type text into an input, textarea or contenteditable in the Remix IDE, addressed by the [ref=eN] handle from inspect_ui. Fires the events React needs, so controlled inputs update correctly. Never use this to edit source files — use the file tools for that.'
  inputSchema = {
    type: 'object',
    properties: {
      ref: { type: 'string', description: 'Element ref from the latest inspect_ui snapshot, e.g. "e12".' },
      text: { type: 'string', description: 'Text to enter.' },
      clear: { type: 'boolean', description: 'Replace the existing value instead of appending. Defaults to true.' },
      submit: { type: 'boolean', description: 'Press Enter afterwards. Defaults to false.' }
    },
    required: ['ref', 'text']
  }

  getPermissions(): string[] { return ['ui:interact'] }

  validate(args: TypeArgs): boolean | string {
    const required = this.validateRequired(args, ['ref', 'text'])
    if (required !== true) return required
    return this.validateTypes(args, { ref: 'string', text: 'string' })
  }

  async execute(args: TypeArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const domError = requireDom()
    if (domError) return this.createErrorResult(domError)

    const el = resolveRef(args.ref)
    if (!el) return this.createErrorResult(`Unknown or stale ref "${args.ref}". ${STALE_REF_HINT}`)

    const clear = args.clear !== false

    try {
      el.scrollIntoView({ block: 'center' })
      ;(el as HTMLElement).focus()

      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.disabled || el.readOnly) {
          return this.createErrorResult(`Element ${args.ref} is disabled or read-only.`)
        }
        setNativeValue(el, clear ? args.text : el.value + args.text)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      } else if ((el as HTMLElement).isContentEditable) {
        if (clear) (el as HTMLElement).textContent = ''
        ;(el as HTMLElement).textContent += args.text
        el.dispatchEvent(new InputEvent('input', { bubbles: true }))
      } else {
        return this.createErrorResult(`Element ${args.ref} (${describe(el, false)}) is not a text field.`)
      }

      if (args.submit) {
        const keyInit = { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13 } as any
        el.dispatchEvent(new KeyboardEvent('keydown', keyInit))
        el.dispatchEvent(new KeyboardEvent('keyup', keyInit))
      }

      return this.createSuccessResult(`Typed into ${describe(el, false)}.${args.submit ? ' Pressed Enter.' : ''} Call inspect_ui again to see the result.`)
    } catch (e: any) {
      return this.createErrorResult(`Failed to type into ${args.ref}: ${e?.message || e}`)
    }
  }
}

// ---------------------------------------------------------------------------
// scroll_element
// ---------------------------------------------------------------------------

function scrollableAncestor(el: Element): HTMLElement | null {
  let node: Element | null = el
  while (node && node !== document.documentElement) {
    const h = node as HTMLElement
    const oy = window.getComputedStyle(h).overflowY
    if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && h.scrollHeight > h.clientHeight + 1) return h
    node = node.parentElement
  }
  return null
}

function inViewport(el: Element): boolean {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
}

interface ScrollArgs { ref?: string; selector?: string; deltaY?: number }

export class ScrollElementHandler extends BaseToolHandler {
  name = 'scroll_element'
  description = 'Scroll an element of the Remix IDE into view, or scroll a scrollable container by a pixel delta. Useful when inspect_ui reports content is out of the viewport.'
  inputSchema = {
    type: 'object',
    properties: {
      ref: { type: 'string', description: 'Element ref from the latest inspect_ui snapshot.' },
      selector: { type: 'string', description: 'CSS selector, as an alternative to ref.' },
      deltaY: { type: 'number', description: 'Pixels to scroll the container by. Omit to just scroll the element into view.' }
    },
    required: []
  }

  getPermissions(): string[] { return ['ui:read'] }

  async execute(args: ScrollArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const domError = requireDom()
    if (domError) return this.createErrorResult(domError)

    let el: Element | null = null
    if (args.ref) {
      el = resolveRef(args.ref)
      if (!el) return this.createErrorResult(`Unknown or stale ref "${args.ref}". ${STALE_REF_HINT}`)
    } else if (args.selector) {
      const { root, error } = resolveScope(args.selector)
      if (error) return this.createErrorResult(error)
      el = root
    } else {
      return this.createErrorResult('Provide either a ref from inspect_ui or a CSS selector.')
    }

    if (typeof args.deltaY === 'number') {
      // The element handed in is often a child of the panel that actually scrolls
      const box = scrollableAncestor(el)
      if (!box) return this.createErrorResult(`Nothing scrolled: ${describe(el, false)} is not inside a scrollable area.`)
      const before = box.scrollTop
      box.scrollBy({ top: args.deltaY, behavior: 'instant' as ScrollBehavior })
      const moved = box.scrollTop - before
      if (Math.abs(moved) < 1) {
        return this.createErrorResult(`Nothing scrolled: ${describe(box, false)} is already at its ${args.deltaY > 0 ? 'bottom' : 'top'}.`)
      }
      return this.createSuccessResult(`Scrolled ${describe(box, false)} by ${Math.round(moved)}px. Call inspect_ui again to see what is visible now.`)
    }

    el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
    if (!inViewport(el)) {
      return this.createErrorResult(`${describe(el, false)} is still not visible after scrolling (it may be hidden or in a collapsed panel).`)
    }
    return this.createSuccessResult(`Scrolled ${describe(el, false)} into view.`)
  }
}

// ---------------------------------------------------------------------------
// open_file
// ---------------------------------------------------------------------------

/** The explorer keys rows on the workspace-relative path, without a leading slash. */
function treeRowPath(path: string): string {
  return path.replace(/^\.?\//, '').replace(/^\/+/, '')
}

/**
 * Scrolls the explorer row for `path` into view if it happens to be mounted.
 *
 * Best effort by design: the tree is virtualised with react-virtuoso, so rows
 * outside the scroll viewport do not exist in the DOM at all. Opening the file
 * is what actually reveals it — `currentFileChanged` makes the explorer expand
 * the parent folders and select the row — and this is only the final nudge.
 */
function scrollTreeRowIntoView(path: string): void {
  const rel = treeRowPath(path)
  // The value goes inside a quoted attribute selector, so only the quote and
  // the backslash need escaping — CSS.escape would escape it as an identifier,
  // which is the wrong grammar here.
  const escape = (v: string) => v.replace(/["\\]/g, '\\$&')

  for (const candidate of [rel, `/${rel}`]) {
    const row = document.querySelector(`[data-id="treeViewLitreeViewItem${escape(candidate)}"]`)
    if (row) {
      row.scrollIntoView({ block: 'center' })
      return
    }
  }
}

interface OpenFileArgs { path: string; reveal?: boolean }

export class OpenFileHandler extends BaseToolHandler {
  name = 'open_file'
  description = 'Open a file in the Remix editor so the user can actually see it on screen, and select it in the file explorer. This is the correct tool for "open X", "show me X" or "take me to X" — file_read only returns the contents to you and changes nothing on screen. Do not try to reach a file by clicking the explorer: the tree is virtualised, so any file outside the visible scroll area is absent from the DOM and inspect_ui cannot return a ref for it.'
  inputSchema = {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Workspace-relative path of the file, e.g. "contracts/1_Storage.sol". Use directory_list or grep_file first if you only know part of the name.'
      },
      reveal: {
        type: 'boolean',
        description: 'Also focus the File explorer panel so the selected file is visible in the tree. Defaults to true.'
      }
    },
    required: ['path']
  }

  getPermissions(): string[] { return ['file:read', 'ui:interact'] }

  validate(args: OpenFileArgs): boolean | string {
    const required = this.validateRequired(args, ['path'])
    if (required !== true) return required
    return this.validateTypes(args, { path: 'string' })
  }

  async execute(args: OpenFileArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const path = args.path.trim()

    try {
      const exists = await plugin.call('fileManager', 'exists', path)
      if (!exists) {
        return this.createErrorResult(
          `No file at "${path}". Paths are workspace-relative (e.g. "contracts/1_Storage.sol") — call directory_list to see what is there.`
        )
      }
    } catch (e: any) {
      return this.createErrorResult(`Could not check "${path}": ${e?.message || e}`)
    }

    try {
      // Opens it in the editor and emits `currentFileChanged`, which is what
      // makes the explorer expand the parent folders and highlight the row.
      await plugin.call('fileManager', 'open', path)
    } catch (e: any) {
      return this.createErrorResult(`Failed to open "${path}": ${e?.message || e}`)
    }

    let revealed = false
    if (args.reveal !== false) {
      try {
        // Activates the plugin and reveals its panel in one step; a no-op when
        // the explorer is already the focused side panel.
        await plugin.call('menuicons', 'select', 'filePanel')
        revealed = true
      } catch {
        // The user keeps whatever panel they were on; the file is still open.
      }
    }

    if (typeof document !== 'undefined') {
      try {
        scrollTreeRowIntoView(path)
      } catch { /* cosmetic only */ }
    }

    return this.createSuccessResult(
      `Opened "${path}" in the editor${revealed ? ' and focused the File explorer' : ''}. It is now the active file on screen.`
    )
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// show_on_screen
// ---------------------------------------------------------------------------

interface ShowStepArg { data_id?: string; ref?: string; panel?: string; caption?: string }
interface ShowArgs { steps?: ShowStepArg[]; seconds_per_step?: number; dim?: boolean; clear?: boolean; hold?: boolean }

const MAX_SHOW_STEPS = 12
const DATA_ID_RE = /^[A-Za-z0-9_\-.:]{1,120}$/
const PANEL_RE = /^[A-Za-z0-9_\-]{1,60}$/

export class ShowOnScreenHandler extends BaseToolHandler {
  name = 'show_on_screen'
  description = 'Point things out to the user in the Remix IDE: outline an element and show a short caption beside it, one step after the other, like a highlighter. Use it while explaining or teaching ("this is where your deployed contract appears"), and when you did something the user may not follow. Display only: it never clicks or changes anything. Address an element by data_id (from get_ui_map, e.g. "compile-action", "terminalJournal", "verticalIconsKindudapp"), by ref from inspect_ui, or by panel (a side-panel plugin name such as solidity, udapp, filePanel, debugger: the panel is opened and outlined). Fails, and shows nothing, when an element does not exist or is not visible right now: that also tells you whether a control is on screen. Returns right away while the steps play; the last step stays until you replace or clear it.'
  inputSchema = {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        maxItems: MAX_SHOW_STEPS,
        description: 'What to show, in order. Each step: one of data_id, ref or panel (data_id or ref wins over panel; panel alone outlines the whole panel), plus a caption of one or two short sentences in plain text.',
        items: {
          type: 'object',
          properties: {
            data_id: { type: 'string', description: 'data-id of the element, as listed by get_ui_map.' },
            ref: { type: 'string', description: 'Element ref from the latest inspect_ui, e.g. "e12".' },
            panel: { type: 'string', description: 'Side-panel plugin to open first, e.g. "udapp".' },
            caption: { type: 'string', description: 'What the user is looking at, in plain text (no HTML or markdown).' }
          }
        }
      },
      seconds_per_step: { type: 'number', description: 'Seconds each step of a tour stays on screen before the next one (1 to 20, default 6).' },
      hold: { type: 'boolean', description: 'Keep the last (or only) step on screen until you call show_on_screen again, call it with clear: true, or the user presses Esc. Default true: you may talk about it as long as you need. Set false for a quick timed highlight.' },
      dim: { type: 'boolean', description: 'Dim the rest of the screen to focus attention (default true for several steps, false for one).' },
      clear: { type: 'boolean', description: 'Remove anything currently shown and stop.' }
    }
  }

  getPermissions(): string[] { return ['ui:read'] }

  validate(args: ShowArgs): boolean | string {
    if (args?.clear) return true
    if (!Array.isArray(args?.steps) || args.steps.length === 0) return 'Give steps (at least one), or clear: true.'
    if (args.steps.length > MAX_SHOW_STEPS) return `At most ${MAX_SHOW_STEPS} steps per call.`
    for (const step of args.steps) {
      if (!step || (!step.data_id && !step.ref && !step.panel)) return 'Each step needs data_id, ref or panel.'
      if (step.data_id && !DATA_ID_RE.test(step.data_id)) return `Invalid data_id "${step.data_id}".`
      if (step.panel && !PANEL_RE.test(step.panel)) return `Invalid panel "${step.panel}".`
    }
    return true
  }

  async execute(args: ShowArgs, plugin: Plugin): Promise<IMCPToolResult> {
    const domError = requireDom()
    if (domError) return this.createErrorResult(domError)
    if (args.clear) {
      clearPointer()
      return this.createSuccessResult('Cleared.')
    }

    const steps: PointerStep[] = []
    const missing: string[] = []
    for (const step of args.steps || []) {
      if (step.panel) {
        try {
          await plugin.call('menuicons', 'select', step.panel)
          await new Promise(resolve => setTimeout(resolve, 300)) // let the panel render
        } catch { /* not a panel here */ }
      }
      let el: Element | null = null
      let what = ''
      if (step.ref) {
        el = resolveRef(step.ref)
        what = `ref ${step.ref}`
      } else if (step.data_id) {
        el = document.querySelector(`[data-id="${CSS.escape(step.data_id)}"]`)
        what = `data_id ${step.data_id}`
      } else if (step.panel) {
        el = document.querySelector('[data-id="remixIdeSidePanel"]') || document.getElementById('side-panel')
        what = `panel ${step.panel}`
      }
      if (el && isUserOnly(el)) el = null
      if (!el || !isShown(el)) {
        missing.push(what + (el ? ' (not visible: open its panel first, e.g. with panel)' : ' (not found)'))
        continue
      }
      ;(el as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      if (isCovered(el)) {
        missing.push(what + ' (covered by a dialog or popup: ask the user to close it)')
        continue
      }
      steps.push({ el, caption: step.caption })
    }

    if (missing.length) {
      // Showing part of a tour would make the narration point at things that are not there
      return this.createErrorResult(`Nothing was shown. Not on screen right now: ${missing.join('; ')}. The IDE changes with context (some controls only appear in certain states): check with inspect_ui or get_ui_state, open the right panel, then call again.`)
    }
    const seconds = Math.min(Math.max(Number(args.seconds_per_step) || 6, 1), 20)
    const dim = typeof args.dim === 'boolean' ? args.dim : steps.length > 1
    const holdLast = args.hold !== false
    void pointAt(steps, { msPerStep: seconds * 1000, dim, holdLast }).catch((e) => remixAILogger.warn('[show_on_screen] failed', e))
    const timed = holdLast ? steps.length - 1 : steps.length
    return this.createSuccessResult(
      `Showing ${steps.length} step(s) to the user` +
      (timed > 0 ? `, ${seconds} s each` : '') +
      (holdLast ? '. The last one stays until you replace or clear it (or the user presses Esc).' : '.')
    )
  }
}

/**
 * These tools operate on the screen the user is looking at *right now*, so they
 * belong to the main agent rather than a subagent: the element refs handed out
 * by `inspect_ui` are only useful to whoever is going to click them, and a
 * delegated round-trip just adds a turn between seeing and acting.
 * `DeepAgentInferencer` reads this list to attach them directly.
 */
export const UI_AUTOMATION_TOOL_NAMES = [
  'get_ui_map',
  'inspect_ui',
  'get_ui_state',
  'capture_ui_screenshot',
  'open_file',
  'click_element',
  'type_into_element',
  'scroll_element',
  'show_on_screen'
] as const

export function createUIAutomationTools(): RemixToolDefinition[] {
  const handlers = [
    new GetUIMapHandler(),
    new InspectUIHandler(),
    new GetUIStateHandler(),
    new CaptureUIScreenshotHandler(),
    new OpenFileHandler(),
    new ClickElementHandler(),
    new TypeIntoElementHandler(),
    new ScrollElementHandler(),
    new ShowOnScreenHandler()
  ]

  return handlers.map((handler) => ({
    name: handler.name,
    description: handler.description,
    inputSchema: handler.inputSchema,
    category: ToolCategory.UI,
    permissions: handler.getPermissions(),
    handler
  }))
}
