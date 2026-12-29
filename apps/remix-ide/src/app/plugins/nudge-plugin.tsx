import { Plugin } from '@remixproject/engine'
import React from 'react'
import { PluginViewWrapper } from '@remix-ui/helper'
import { NudgeEngine, all, any } from '@remix-project/remix-lib'
import { PRO_DEMOS } from '@remix-ui/modal-help'
import { isMigrationHandoff, isMigrationPromptSnoozed, parseMigrationConfig, shouldPromptMigration } from '@remix-ui/domain-migration'
import type { NudgeRule, NudgeAction, SerializedNudgeRule } from '@remix-project/remix-lib'
import type { BillingLocale } from '@remix-ui/plan-manager'
import { trackMatomoEvent as baseTrackMatomoEvent, NudgeEvent, MatomoEvent, Features, PendingCheckout } from '@remix-api'
import * as packageJson from '../../../../../package.json'
import './nudge-widget.css'
import axios from 'axios'
import { isMaintenanceMode } from '@remix/remix-ai-core'
import {
  COMPLETION_NUDGE_KINDS, CompletionPromoModal, buildCompletionNudge, completionCta,
  type CompletionNudge, type CompletionNudgeKind
} from './completion-nudge'

declare global {
  interface Window { __IS_E2E_TEST__?: boolean }
}

/* ─── Inline SVG icons (avoids FA version issues) ─── */
const MCP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><circle cx="4.5" cy="4.5" r="2"/><circle cx="19.5" cy="4.5" r="2"/><circle cx="4.5" cy="19.5" r="2"/><circle cx="19.5" cy="19.5" r="2"/><line x1="6.3" y1="6.3" x2="10" y2="10"/><line x1="17.7" y1="6.3" x2="14" y2="10"/><line x1="6.3" y1="17.7" x2="10" y2="14"/><line x1="17.7" y1="17.7" x2="14" y2="14"/></svg>`

const CLAUDE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" fill="currentColor"><path d="M164.4 404.5L265.1 348L266.8 343.1L265.1 340.4L260.2 340.4L243.4 339.4L185.9 337.8L136 335.7L87.7 333.1L75.5 330.5L64.1 315.5L65.3 308L75.5 301.1L90.2 302.4C109.1 303.7 136.1 305.5 171.2 308L206.4 310.1L258.6 315.5L266.9 315.5L268.1 312.1L265.3 310L263.1 307.9L212.8 273.8L158.4 237.8L129.9 217.1L114.5 206.6L106.7 196.8L103.3 175.3L117.3 159.9L136.1 161.2L140.9 162.5L159.9 177.2L200.6 208.7L253.7 247.8L261.5 254.3L264.6 252.1L265 250.5L261.5 244.7L232.6 192.5L201.8 139.4L188.1 117.4L184.5 104.2C183.2 98.8 182.3 94.2 182.3 88.7L198.2 67.1L207 64.3L228.2 67.1L237.1 74.9L250.3 105.1L271.7 152.6L304.9 217.2L314.6 236.4L319.8 254.2L321.7 259.6L325.1 259.6L325.1 256.5L327.8 220.1L332.8 175.4L337.7 117.9L339.4 101.7L347.4 82.3L363.3 71.8L375.7 77.7L385.9 92.4L384.5 101.9L378.4 141.4L366.5 203.3L358.7 244.8L363.2 244.8L368.4 239.6L389.4 211.8L424.6 167.7L440.1 150.2L458.2 130.9L469.8 121.7L491.8 121.7L508 145.8L500.7 170.7L478 199.4L459.2 223.8L432.2 260.1L415.4 289.1L417 291.4L421 291L481.9 278L514.8 272.1L554.1 265.4L571.9 273.7L573.8 282.1L566.8 299.3L524.8 309.7L475.6 319.5L402.3 336.8L401.4 337.5L402.4 338.8L435.4 341.9L449.5 342.7L484.1 342.7L548.5 347.5L565.3 358.6L575.4 372.2L573.7 382.6L547.8 395.8C532.3 392.1 493.4 382.9 431.2 368.1L403.2 361.1L399.3 361.1L399.3 363.4L422.6 386.2L465.3 424.8L518.8 474.6L521.5 486.9L514.6 496.6L507.3 495.6L460.3 460.2L442.2 444.3L401.1 409.7L398.4 409.7L398.4 413.3L407.9 427.2L457.9 502.4L460.5 525.4L456.9 532.9L443.9 537.4L429.7 534.8L400.4 493.7L370.2 447.4L345.8 405.9L342.8 407.6L328.4 562.4L321.7 570.3L306.2 576.2L293.2 566.4L286.3 550.5L293.2 519L301.5 477.9L308.2 445.2L314.3 404.6L317.9 391.1L317.7 390.2L314.7 390.6L284.1 432.6L237.6 495.5L200.8 534.9L192 538.4L176.7 530.5L178.1 516.4L186.6 503.8L237.5 439L268.2 398.8L288 375.6L287.9 372.2L286.7 372.2L151.4 460L127.3 463.1L116.9 453.4L118.2 437.5L123.1 432.3L163.8 404.3L163.7 404.4L163.7 404.5z"/></svg>`

/* ─── Helpers ─── */

/**
 * Countries we run regional pricing for. Paddle prices in the local currency,
 * so the nudge can quote a real local amount instead of the USD list price.
 */
const REGIONAL_PRICING_COUNTRIES: Record<string, string> = {
  NG: 'Nigeria',
  IN: 'India'
}

/**
 * Resolve whether a feature is enabled in an `auth.getAllPermissions()`
 * response. Tolerates both the array shape (`[{ feature_name, allowed }]`)
 * and the object/map shape (`{ 'ai:auditor': { is_enabled } }`).
 */
function hasPermFeature(permissions: any, name: string): boolean {
  if (!permissions) return false
  const f = permissions.features
  if (Array.isArray(f)) {
    const hit = f.find((p: any) => p?.feature_name === name)
    return hit?.allowed === true || hit?.is_enabled === true
  }
  if (f && typeof f === 'object') {
    const v = f[name]
    if (typeof v === 'boolean') return v
    if (v && typeof v === 'object') return v.allowed === true || v.is_enabled === true
  }
  return false
}

/** Find a nudge target: data-id first, then data-assist-btn, then element id. */
function findAnchor(elementId?: string): HTMLElement | null {
  if (!elementId) return null
  return (
    document.querySelector(`[data-id="${elementId}"]`) ||
    document.querySelector(`[data-assist-btn="${elementId}"]`) ||
    document.getElementById(elementId)
  ) as HTMLElement | null
}

const PERMANENT_DISMISS_KEY = 'remix_nudge_dismissed_permanent'
const AI_MODE_INTRO_ID = 'ai-mode-intro'
/** How many times each callout has actually been on screen, keyed by rule id */
const CALLOUT_VIEWS_KEY = 'remix_nudge_callout_views'
/** A callout ignored this many times (e.g. reloaded away) stops coming back */
const MAX_CALLOUT_VIEWS = 3
/** Set the first time the user enters AI mode; ends the AI button's attention animation */
const AI_MODE_TRIED_KEY = 'remix_ai_mode_tried'
const AI_MODE_BUTTON_ANCHOR = 'aiReviewModeBtn'

/* Free plan → open plan pricing (on every load, and again during heavy AI chat use) */
const PLANS_ON_LOAD_ID = 'free-plan-open-plans-on-load'
const PLANS_ON_AI_USAGE_ID = 'free-plan-open-plans-ai-usage'
const AI_HEAVY_USAGE_EVENT = 'ai:chat_heavy_usage'
/** Free-plan users see plan pricing again after this many AI chat messages… */
const AI_USAGE_PLANS_EVERY = 10
/** …but never sooner than this after plan pricing was last on screen (persisted across reloads) */
const AI_USAGE_PLANS_COOLDOWN_MS = 30 * 60_000
const PLANS_LAST_SHOWN_AT_KEY = 'remix_plans_last_shown_at'

/* AI code completion — pill next to the copilot toggle + explainer per state, repeated on a cooldown */
const COMPLETION_PROMO_PREFIX = 'completion-promo-'
const COMPLETION_BLOCKED_EVENT_PREFIX = 'ai:completion_blocked:'
const TYPING_PAUSED_EVENT = 'editor:typing_paused'
/** The explainer waits for this many separate edits in a code file… */
const COMPLETION_PROMO_MIN_EDITS = 3
/** …and then for the user to stop typing this long, so it never lands mid-keystroke */
const COMPLETION_PROMO_PAUSE_MS = 3500
/** Kinds whose pill the user hid with its ×, for this browser session */
const COMPLETION_PILL_HIDDEN_KEY = 'remix_completion_nudge_hidden'
/** When each kind's explainer was last on screen ({ kind: epoch ms }) */
const COMPLETION_PROMO_LAST_SHOWN_KEY = 'remix_completion_promo_last_shown'
/** While the problem lasts, the explainer comes back at most once per session and no sooner than this */
const COMPLETION_PROMO_COOLDOWN_MS = 3 * 24 * 60 * 60_000
/** Files the editor offers inline completion for (mirrors the bottom bar) */
const COMPLETION_FILE_EXTENSIONS = ['sol', 'vy', 'circom', 'js', 'ts']

/* ─── Plugin profile ─── */

const profile = {
  name: 'nudgePlugin',
  displayName: 'Nudge Plugin',
  description: 'Contextual feature discovery widget — surfaces tips, CTAs, and hints based on user context',
  methods: ['dismiss', 'dismissPermanent', 'addRule', 'addRules', 'fire', 'clearActive', 'getBanner', 'dismissBanner', 'getCompletionNudge', 'completionNudgeAction', 'dismissCompletionNudge'],
  events: ['nudgeTriggered', 'nudgeDismissed', 'nudgeBannerChanged', 'completionNudgeChanged'],
  icon: '',
  location: 'none',
  version: packageJson.version,
  maintainedBy: 'Remix'
}

/* ─── State shape ─── */

export interface NudgePluginState {
    activeNudge: NudgeRule | null
    queue: NudgeRule[]
    animateOut: boolean
    /** Map of element‑id → decoration style for the hint layer */
    decorations: Map<string, NudgeDecoration>
    /** Active anchored callout (type:'callout'), shown independently of the widget queue */
    callout: NudgeRule | null
    /** AI completion explainer currently on screen */
    completionPromo: { kind: CompletionNudgeKind; onFreePlan: boolean } | null
}

export interface NudgeDecoration {
    elementId: string
    style: 'pulse' | 'glow' | 'badge'
    tooltip?: string
    nudgeId: string
    color?: string // CSS color override
}

/* ─── Plugin class ─── */

export class NudgePlugin extends Plugin {
  dispatch: React.Dispatch<any> = () => { }
  engine_: NudgeEngine
  private state: NudgePluginState
  debug: boolean
  // Epoch ms until which the "Running low on credits" nudge is suppressed
  // (set right after an upgrade so a freshly-paid user isn't warned).
  private _suppressLowCreditsUntil = 0
  // Plan label shown in the post-upgrade celebration nudge (e.g. "Remix Pro").
  private _upgradedPlanLabel = 'Remix Pro'
  // After a successful upgrade, the help guide to open once the plan-manager
  // panel closes (so it doesn't fight the still-open checkout panel).
  private _pendingPlanGuide: string | null = null
  // Last billing locale turned into engine facts — the plan manager replays a
  // cached locale on activation and again once a live preview lands.
  private _billingLocaleSignature = ''
  // Latest resolved billing locale — lets plan copy quote the local price.
  private _billingLocale: BillingLocale | null = null
  // A country-specific pricing offer is live, so the generic free-plan upsell
  // stands down (same audience, weaker copy).
  private _regionalOfferActive = false
  private _activeBanner: NudgeRule | null = null
  // AI chat messages sent by a free-plan user since plan pricing was last auto-opened.
  private _freePlanChatCount = 0
  // Plan-manager panel state, so an auto-open never stacks on (or re-opens
  // right after) a panel the user already has / just had in front of them.
  private _planManagerOpen = false
  private _planManagerOpenedAt = 0
  // AI code completion nudge inputs: the copilot toggle and why remixAI
  // refused the last completion (signed-out is read from the auth facts).
  private _copilotOn = true
  private _completionStatus: string | null = null
  private _completionNudge: CompletionNudge | null = null
  private _completionEdits = 0
  private _typingPauseTimer: ReturnType<typeof setTimeout> | null = null

  // Type-safe tracker defaulting to NudgeEvent
  private trackMatomoEvent = <T extends MatomoEvent = NudgeEvent>(event: T) => {
    baseTrackMatomoEvent(this, event)
  }

  constructor(options?: { debug?: boolean }) {
    super(profile)
    this.debug = options?.debug || false
    this.engine_ = new NudgeEngine({ debug: this.debug })
    this.state = {
      activeNudge: null,
      queue: [],
      animateOut: false,
      decorations: new Map(),
      callout: null,
      completionPromo: null
    }
  }

  private log(...args: any[]): void {
    if (this.debug) console.log(...args)
  }

  private warn(...args: any[]): void {
    if (this.debug) console.warn(...args)
  }

  /* ─── Lifecycle ─── */

  async onActivation(): Promise<void> {
    // Skip all nudge logic during E2E tests — nudges overlay UI and block selectors
    if (window.__IS_E2E_TEST__) return

    // Subscribe to nudge triggers from the engine
    this.engine_.onNudge((rule) => {
      if (rule.id.startsWith(COMPLETION_PROMO_PREFIX)) {
        this._showCompletionPromo(rule)
      } else if (rule.id === PLANS_ON_LOAD_ID || rule.id === PLANS_ON_AI_USAGE_ID) {
        this._autoOpenPlans(rule)
      } else if (rule.action.autoTrigger && rule.action.actionTarget) {
        // Announcement-style nudges that open their own rich UI instead of
        // rendering one of the built-in cards.
        this._invokeTarget(rule.action.actionTarget)
      } else if (rule.action.type === 'banner') {
        this._activeBanner = rule
        this.emit('nudgeBannerChanged', rule)
      } else if (rule.action.type === 'hint') {
        this._handleHint(rule)
      } else if (rule.action.type === 'callout') {
        this._showCallout(rule)
      } else if (rule.action.type === 'widget' || rule.action.type === 'toast' || rule.action.type === 'modal') {
        this._enqueue(rule)
      }
      this.emit('nudgeTriggered', { id: rule.id, action: rule.action })
      this.trackMatomoEvent({ category: 'nudge', action: 'triggered', name: rule.id, isClick: false })
    })

    this._setupBuiltinRules()
    this._setupEventListeners()
    this._setupDidYouKnowTips()
    this.renderComponent()
    // Animate the switcher's AI button once the topbar has rendered it
    const start = Date.now()
    const waitForSwitcher = () => {
      if (findAnchor(AI_MODE_BUTTON_ANCHOR)) return this._syncAiModeAttention()
      if (Date.now() - start < 30_000) setTimeout(waitForSwitcher, 1000)
    }
    setTimeout(waitForSwitcher, 1000)
  }

  onDeactivation(): void {
    // NudgeEngine has no teardown needed
  }

  /* ─── Event listeners — bridge plugin events into the nudge engine ─── */

  private _setupEventListeners(): void {
    // Auth state changes
    this.on('auth', 'authStateChanged', (state: { isAuthenticated: boolean; isNewUser?: boolean; isFreshLogin?: boolean }) => {
      if (state?.isAuthenticated) {
        this._setAuthState(true)
        this._checkBetaMembership({ isNewUser: state.isNewUser, isFreshLogin: !!state.isFreshLogin })
      } else {
        this._setAuthState(false)
      }
    })

    // Check current auth state (auth may have already emitted before we started listening)
    this._checkInitialAuthState()

    // Fetch registration mode / app config on activation so we can fire config events
    this._fetchConfigEvents()

    // Solidity file opened in editor
    this.on('fileManager', 'currentFileChanged', (file: string) => {
      if (file && file.endsWith('.sol')) {
        this.engine_.fire('editor:solidity_active')
      }
    })

    // Contract compiled successfully
    this.on('solidity', 'compilationFinished', (_fileName: string, _source: any, _languageVersion: string, data: any) => {
      // Only fire if compilation has no errors
      if (data && (!data.errors || data.errors.every((e: any) => e.severity !== 'error'))) {
        this.engine_.fire('contract:compiled')
      }
    })

    // Contract deployed or interacted with
    // Using 'blockchain' plugin directly — 'udapp' newTransaction only fires after RunTabUI mounts
    this.on('blockchain', 'transactionExecuted', (_error: any, _from: string, to: string) => {

      this.engine_.fire('contract:deployed')

    })

    // Workspace dropdown opened
    this.on('filePanel', 'setWorkspace', (workspace: { name: string }) => {
      if (workspace.name !== 'default_workspace')
        this.engine_.fire('workspace:switched')
    })

    // AI chat panel opened
    this.on('sidePanel', 'focusChanged', (name: string) => {
      if (name === 'remixaiassistant') {
        this.engine_.fire('ai:chat_opened')
      }
    })

    // User reached for the docked RemixAI chat (focus or press inside it)
    this.on('remixaiassistant', 'chatEngaged', () => {
      this.engine_.fire('ai:chat_engaged')
    })

    // Entering AI mode (switcher, maximize button or the callout itself) means
    // the user has found it: close the intro callout, stop the AI button's
    // attention animation, and never show either again.
    this.on('remixaiassistant', 'aiModeChanged', (active: boolean) => {
      if (!active) return
      try { localStorage.setItem(AI_MODE_TRIED_KEY, 'true') } catch { }
      if (this.state.callout?.id === AI_MODE_INTRO_ID) this._closeCallout()
      this._retireRule(AI_MODE_INTRO_ID)
      this._syncAiModeAttention()
    })

    // AI model changed
    this.on('remixAI', 'modelChanged', (modelId: string) => {
      this.engine_.fire('ai:model_changed')
    })

    // Inline completion refused / working again (see remixAI.withCompletionGate)
    this.on('remixAI', 'completionStatusChanged', (status: string | null) => {
      this._completionStatus = status || null
      this._syncCompletionNudge()
    })
    this.call('remixAI' as any, 'getCompletionStatus')
      .then((status: string | null) => { this._completionStatus = status || null; this._syncCompletionNudge() })
      .catch(() => { /* remixAI not active yet — the event above catches up */ })

    // Switching AI copilot off is the user saying "no completions" — no nudging either.
    this.on('settings', 'copilotChoiceUpdated', (isOn: boolean) => {
      this._copilotOn = !!isOn
      this._syncCompletionNudge()
    })
    this.call('settings', 'getCopilotSetting')
      .then((isOn: boolean) => { this._copilotOn = isOn ?? true; this._syncCompletionNudge() })
      .catch(() => { })

    // Typing in a code file while completion is unavailable → explainer at the next pause
    this.on('editor', 'contentChanged', (file: string) => this._onEditorTyping(file))

    // User sent a chat message
    this.on('remixAI', 'chatMessageSent', () => {
      this.engine_.fire('ai:chat_message')
      this._countFreePlanChat()
      // Fire a real-time auth check event for unauthenticated nudges
      // (can't rely on accumulated 'user:not_logged_in' — it fires on load before auth resolves)
      this.call('auth' as any, 'isAuthenticated').then((isAuth: boolean) => {
        if (!isAuth) this.engine_.fire('ai:chat_while_logged_out')
      }).catch(() => {})
    })

    // User requested code explanation (right-click → "Explain")
    this.on('remixAI', 'codeExplainRequested', () => {
      this.engine_.fire('ai:code_explain')
    })

    // User requested error explanation
    this.on('remixAI', 'errorExplainRequested', () => {
      this.engine_.fire('ai:error_explain')
    })

    // User ran a vulnerability / security check
    this.on('remixAI', 'vulnerabilityCheckRequested', () => {
      this.engine_.fire('ai:security_check')
    })

    // AI-generated workspace created
    this.on('remixAI', 'workspaceGenerated', () => {
      this.engine_.fire('ai:workspace_generated')
    })

    // MCP toggled on/off
    this.on('remixAI', 'mcpEnabled', () => {
      this.engine_.fire('ai:mcp_enabled')
    })
    this.on('remixAI', 'mcpDisabled', () => {
      this.engine_.fire('ai:mcp_disabled')
    })

    // Git operations
    this.on('dgitApi' as any, 'commit', () => {
      this.engine_.fire('git:committed')
    })
    this.on('dgitApi' as any, 'clone', () => {
      this.engine_.fire('git:cloned')
    })
    this.on('dgitApi' as any, 'init', () => {
      this.engine_.fire('git:initialized')
    })

    // File saved
    this.on('fileManager', 'fileSaved', (path: string) => {
      this.engine_.fire('file:saved')
    })

    this.on('planManager', 'pendingCheckoutsChanged', (items: PendingCheckout[]) => {
      if (Array.isArray(items) && items.length > 0) {
        this.engine_.fire('user:unfinished_checkout')
      } else {
        this.engine_.unfire('user:unfinished_checkout')
      }
    })

    // Visitor's billing country, resolved by Paddle's price preview (replayed
    // from cache on activation, refreshed once a live preview lands).
    this.on('planManager' as any, 'billingLocaleResolved', (locale: BillingLocale) => {
      this._applyBillingLocale(locale)
    })

    // Plan purchased — user is no longer on free plan, retire the upgrade nudge
    this.on('planManager' as any, 'purchaseConfirmed', (info?: { intent?: string; label?: string }) => {
      if (info?.intent === 'payment_method') {
        this.engine_.unfire('user:payment_past_due')
        this.engine_.disableRule('payment-past-due')
        return
      }
      this.engine_.unfire('user:on_free_plan')
      this.engine_.disableRule('free-plan-upgrade')
      this.engine_.disableRule('regional-pricing-offer')
      this.engine_.disableRule(PLANS_ON_LOAD_ID)
      this.engine_.disableRule(PLANS_ON_AI_USAGE_ID)

      // Only celebrate / suppress for an actual plan upgrade (not top-ups,
      // cancellations or reactivations).
      if (info?.intent && info.intent !== 'subscription') return

      this._suppressLowCreditsUntil = Date.now() + 60_000
      this.engine_.unfire('user:credits_low')
      this.engine_.disableRule('credits-low-topup')

      // Celebrate the upgrade and point at the newly unlocked features. The
      // rule is (re)registered with the resolved plan name baked in, then fired.
      const planLabel = (info?.label || 'Pro').replace(/\s*\+.*$/, '') // strip any "+ N add-ons"
      this._upgradedPlanLabel = /^remix/i.test(planLabel) ? planLabel : `Remix ${planLabel}`
      this.engine_.fire('user:plan_upgraded')

      const planLower = planLabel.toLowerCase()
      if (/pro/.test(planLower)) {
        this._pendingPlanGuide = 'pro-guide'
      } else if (/starter/.test(planLower)) {
        this._pendingPlanGuide = 'starter-guide'
      } else {
        this.call('auth' as any, 'refreshPermissions')
          .then(() => this.call('auth' as any, 'getAllPermissions'))
          .then((perms: any) => {
            this._pendingPlanGuide = hasPermFeature(perms, Features.AI_AUDITOR)
              ? 'pro-guide'
              : hasPermFeature(perms, Features.AI_SOLCODER)
                ? 'starter-guide'
                : null
          })
          .catch(() => { /* permissions unavailable — skip the guide */ })
      }
    })

    this.on('planManager' as any, 'checkoutResultChanged', (result: any) => {
      if (!result) this._openPendingPlanGuide()
    })

    // …or when the user closes the plan panel outright after an upgrade.
    this.on('planManager' as any, 'closed', () => {
      this._planManagerOpen = false
      this._openPendingPlanGuide()
    })

    this.on('planManager' as any, 'opened', () => {
      this._planManagerOpen = true
      this._planManagerOpenedAt = Date.now()
      this._markPlansShown()
    })

    // Credits updated — check if balance is low and nudge to top up
    this.on('auth' as any, 'creditsUpdated', async (credits: any) => {
      this.engine_.fire('user:credits_updated')
      // Don't warn about low credits right after an upgrade (see above).
      if (Date.now() < this._suppressLowCreditsUntil) return
      const balance = typeof credits?.balance === 'number' ? credits.balance : (credits ?? 0)
      const permissions = await this.call('auth' as any, 'getAllPermissions')
      // Users with quotas already have included AI usage — the low-balance
      // nudge only makes sense for pure pay-as-you-go users with no quota.
      // Hidden quotas (is_visible === false, e.g. free security checks) are
      // not general-purpose included usage, so they don't count here.
      const hasQuotas = Array.isArray(permissions?.quotas) &&
        permissions.quotas.some((q: any) => q && q.is_visible !== false)
      if (!hasQuotas && balance <= 10000) {
        this.engine_.fire('user:credits_low')
      }
    })
  }

  private async _fetchConfigEvents(): Promise<void> {
    try {
      const appConfig = await this.call('auth' as any, 'getAppConfig')
      this.log('[NudgePlugin] App config:', appConfig)

      const getConfigValue = (key: string): any => {
        if (Array.isArray(appConfig)) {
          const item = appConfig.find((entry: any) => entry?.key === key)
          return item?.value
        }
        return appConfig?.[key]
      }

      // Prefer unified access policy from app config, with legacy fallback support.
      let accessPolicy = getConfigValue('auth.access_policy')
      if (!accessPolicy) accessPolicy = getConfigValue('auth.registration_mode')
      if (!accessPolicy) accessPolicy = await this.call('auth' as any, 'getRegistrationMode')

      this.log('[NudgePlugin] Access policy:', accessPolicy)
      if (accessPolicy === 'open') {
        this.engine_.fire('config:registration_open')
      } else if (accessPolicy === 'invite_required' || accessPolicy === 'invite_only') {
        this.engine_.fire('config:invite_only')
      }

      if (getConfigValue('auth.sign_in_button_mode') !== 'hidden') {
        this.engine_.fire('config:login_enabled')
        this._syncCompletionNudge()
      }

      // Domain migration — only prompt on an origin that is actually being
      // retired, and only if the user hasn't snoozed it or already arrived
      // here from the handoff link with the wizard open.
      const migration = parseMigrationConfig(getConfigValue)
      if (shouldPromptMigration(migration) && !isMigrationPromptSnoozed(migration.toDomain) && !isMigrationHandoff()) {
        this.log('[NudgePlugin] Migration required ->', migration.toDomain)
        this.engine_.fire('config:migration_required')
      }
    } catch {
      // Auth plugin may not be ready yet — config events won't fire, which is fine
    }
  }

  private async _checkInitialAuthState(): Promise<void> {
    try {
      const isAuth = await this.call('auth' as any, 'isAuthenticated')
      if (isAuth) {
        this._setAuthState(true)
        this._checkBetaMembership()
      } else {
        this._setAuthState(false)
      }
    } catch {
      // Auth not ready yet — we'll catch it via the event listener
    }
  }

  private _openPendingPlanGuide(): void {
    const topic = this._pendingPlanGuide
    if (!topic) return
    this._pendingPlanGuide = null
    this.call('helpPlugin' as any, 'showModal', topic).catch(() => { /* help plugin unavailable */ })
  }

  private _aiUsagePlansRule(): NudgeRule {
    return {
      id: PLANS_ON_AI_USAGE_ID,
      condition: all('user:logged_in', 'user:on_free_plan', 'user:can_see_plans', AI_HEAVY_USAGE_EVENT),
      action: {
        type: 'modal',
        autoTrigger: true,
        actionTarget: 'planManager::open::plans',
        title: 'Plans',
        message: 'Open plan pricing for free-plan users who use AI chat a lot.'
      },
      showOnce: false,
      priority: 15
    }
  }

  /**
   * Count AI chat messages from a free-plan user and, every
   * AI_USAGE_PLANS_EVERY messages (cooldown permitting), pulse
   * AI_HEAVY_USAGE_EVENT so the plans screen opens again.
   */
  private _countFreePlanChat(): void {
    if (!this.engine_.has('user:on_free_plan')) return
    this._freePlanChatCount++
    if (this._freePlanChatCount < AI_USAGE_PLANS_EVERY) return
    if (Date.now() - this._getPlansLastShownAt() < AI_USAGE_PLANS_COOLDOWN_MS) return
    this._freePlanChatCount = 0
    // Guard registrations are one-shot, so re-arm the rule before each pulse.
    this.engine_.addRule(this._aiUsagePlansRule())
    this.engine_.fire(AI_HEAVY_USAGE_EVENT)
    this.engine_.unfire(AI_HEAVY_USAGE_EVENT)
  }

  /** Open plan pricing for a free-plan user without trampling whatever is on screen. */
  private async _autoOpenPlans(rule: NudgeRule): Promise<void> {
    const onLoad = rule.id === PLANS_ON_LOAD_ID
    // Already looking at it, or (on load) already saw it this session, e.g.
    // by signing in through the plan manager.
    if (this._planManagerOpen || (onLoad && this._planManagerOpenedAt > 0)) return
    if (this._isBlockingModalOpen()) {
      // Mid-session, don't interrupt another dialog; the next burst of chat
      // retries. On load, wait for the welcome / migration dialogs to clear.
      if (!onLoad) return
      if (!(await this._waitForModalsToClose())) return
      if (this._planManagerOpen || this._planManagerOpenedAt > 0) return
    }
    // The user may have upgraded or signed out while we waited.
    if (!this.engine_.has('user:logged_in') || !this.engine_.has('user:on_free_plan')) return
    this._markPlansShown()
    await this._invokeTarget(rule.action.actionTarget)
  }

  private _markPlansShown(): void {
    try { localStorage.setItem(PLANS_LAST_SHOWN_AT_KEY, String(Date.now())) } catch { }
  }

  private _getPlansLastShownAt(): number {
    try {
      return Number(localStorage.getItem(PLANS_LAST_SHOWN_AT_KEY)) || 0
    } catch {
      return 0
    }
  }

  private _isBlockingModalOpen(): boolean {
    try {
      const dialogs = Array.from(document.querySelectorAll('.modal')) as HTMLElement[]
      if (dialogs.some(d => getComputedStyle(d).display !== 'none')) return true
      if (document.querySelector('.pm-backdrop, .skills-explorer-modal-background, .checklist-explorer-modal-background')) return true
    } catch { /* DOM not ready / unavailable — treat as "no modal" */ }
    return false
  }

  private _waitForModalsToClose(timeoutMs = 5 * 60_000): Promise<boolean> {
    return new Promise(resolve => {
      const start = Date.now()
      const tick = () => {
        if (!this._isBlockingModalOpen()) return resolve(true)
        if (Date.now() - start > timeoutMs) return resolve(false)
        setTimeout(tick, 500)
      }
      setTimeout(tick, 2500)
    })
  }

  private async _maybeShowFreeWelcome({ isNewUser, isFreshLogin }: { isNewUser?: boolean; isFreshLogin?: boolean }): Promise<void> {
    // Only ever on a real login/registration event, never a session restore.
    if (!isFreshLogin) return
    if (isNewUser === false) return

    let key = 'remix:free-welcome-shown'
    try {
      const user = await this.call('auth' as any, 'getUser')
      if (user?.sub) key = `remix:free-welcome-shown:${user.sub}`
    } catch { /* no user id available — fall back to the shared key */ }

    try {
      if (localStorage.getItem(key)) {
        this.log('[NudgePlugin] free welcome already shown for', key)
        return
      }
    } catch {
      return // storage blocked — don't risk repeating the popup every load
    }

    this.log('[NudgePlugin] free welcome: waiting for modals to close', { isNewUser, isFreshLogin })
    const clear = await this._waitForModalsToClose()
    if (!clear) return // still blocked after the cap — retry on a later session

    this.call('helpPlugin' as any, 'showModal', 'free-guide')
      .then(() => { try { localStorage.setItem(key, '1') } catch { /* storage blocked */ } })
      .catch(() => { /* help plugin unavailable — retry next session */ })
  }

  private _setAuthState(isAuthenticated: boolean): void {
    if (isAuthenticated) {
      this.engine_.unfire('user:not_logged_in')
      this.engine_.fire('user:logged_in')
      this._syncCompletionNudge()
      return
    }

    this.engine_.unfire('user:logged_in')
    // Plan facts belong to the signed-out account; the next sign-in re-checks them.
    this.engine_.unfire('user:on_free_plan')
    this.engine_.unfire('user:can_see_plans')
    this._freePlanChatCount = 0
    this.engine_.fire('user:not_logged_in')
    this._syncCompletionNudge()
  }

  private async _checkBetaMembership(opts: { isNewUser?: boolean; isFreshLogin?: boolean } = {}): Promise<void> {
    try {
      const permissions = await this.call('auth' as any, 'getAllPermissions')
      this.log('User permissions:', permissions)
      const groups = permissions?.feature_groups || []
      const betaGroup = groups.find((g: any) => g.name === 'beta')
      if (betaGroup) {
        // Surface the farewell modal if their beta is wrapping up.
        // Fire-and-forget — failures (helpPlugin not ready, storage
        // blocked, etc.) shouldn't break the nudge flow.
        this._maybeShowBetaFarewell(betaGroup).catch(() => {})
      } else {
        // Non-beta logged-in user — check if they're on the free plan
        // and show an upgrade nudge with live discount copy.
        this._checkFreePlanNudge().catch(() => {})
        // Renewal failed → prompt to update the payment method (recovers
        // involuntary churn; most failures are `not_enough_balance`).
        this._checkPastDueNudge().catch(() => {})
        // First registration only: introduce the free features via the help guide.
        this._maybeShowFreeWelcome(opts).catch(() => {})
      }
    } catch {
      // Permissions not available — skip beta check
    }
  }

  /**
   * Subscribed user whose renewal failed (`past_due`): Paddle keeps retrying
   * for a while and then cancels, so prompt them to update their payment
   * method in-app. The action opens Paddle's update-payment-method checkout.
   */
  private async _checkPastDueNudge(): Promise<void> {
    try {
      const billingApi = await this.call('auth' as any, 'getBillingApi')
      const resp = await billingApi.getSubscription()
      const sub = resp?.data?.subscription
      if (sub?.status !== 'past_due') return
      const planName: string = sub.planName || 'your plan'
      this.log('[NudgePlugin] subscription past_due — prompting payment method update', sub.planSlug)
      this.engine_.addRule({
        id: 'payment-past-due',
        condition: 'user:payment_past_due',
        action: {
          type: 'widget',
          position: 'right',
          hidePermanentDismiss: true,
          title: 'Your renewal payment failed',
          message: `We couldn't charge your payment method for ${planName}. Update it to keep your monthly AI credits and paid features — we'll retry right away.`,
          actionLabel: 'Update payment method',
          actionTarget: 'planManager::updatePaymentMethod',
          icon: 'fas fa-credit-card',
          widgetColor: '#ef4444',
          widgetBg: 'rgba(239, 68, 68, 0.1)'
        },
        showOnce: 'session',
        priority: 21
      })
      this.engine_.fire('user:payment_past_due')
    } catch (err) {
      this.log('[NudgePlugin] _checkPastDueNudge failed', err)
    }
  }

  /**
   * Checks whether the authenticated, non-beta user is on the free plan.
   * If so, fetches the live plan catalog to build a rich upgrade nudge
   * (with real discount copy when available), registers the rule, and
   * fires the `user:on_free_plan` engine event.
   */
  private async _checkFreePlanNudge(): Promise<void> {
    this.log('[NudgePlugin] _checkFreePlanNudge: start')
    try {
      // 1. Check if user has Pro plan (not Starter, not Beta)
      const permissions = await this.call('auth' as any, 'getAllPermissions').catch(() => null)

      // Check for "pro" feature group
      const hasProGroup = permissions?.feature_groups?.some?.((g: any) => g.name === 'pro')

      if (hasProGroup) {
        this.log('[NudgePlugin] _checkFreePlanNudge: user has Pro plan, skipping nudge')
        return
      }

      // Check for Pro-specific features (ai:auditor is Pro-only)
      const hasProFeature = permissions?.features?.['ai:auditor']?.is_enabled === true

      if (hasProFeature) {
        this.log('[NudgePlugin] _checkFreePlanNudge: user has Pro features, skipping nudge')
        return
      }

      // 2. Does the user already have an active paid subscription?
      const billingApi = await this.call('auth' as any, 'getBillingApi')
      this.log('[NudgePlugin] _checkFreePlanNudge: billingApi resolved', billingApi)
      const subResp = await billingApi.getSubscription()
      this.log('[NudgePlugin] _checkFreePlanNudge: subscription response', subResp)
      const subData = subResp?.data
      const sub = subData?.subscription
      // subData.hasActiveSubscription is the authoritative flag; fall back to
      // checking the nested subscription.status for API variants that omit it.
      if (subData?.hasActiveSubscription || (sub && ['active', 'trialing', 'past_due'].includes(sub.status))) {
        this.log('[NudgePlugin] _checkFreePlanNudge: user has active subscription, skipping nudge', sub?.status)
        return
      }
      this.log('[NudgePlugin] _checkFreePlanNudge: no active subscription, proceeding', subData)

      // 2. Fetch plan catalog to derive the copy. Lead with the cheapest paid
      // plan — every paid plan has the same features, only the monthly
      // credits differ — and quote the visitor's local price when Paddle has
      // resolved it (USD list price otherwise).
      let title = 'Get monthly AI credits'
      let message = 'Every paid plan includes the Security Auditor and Gas Saver AI agents, front-end hosting for your contracts, and 70+ web3 AI skills — plus fresh AI credits every month.'

      try {
        const productsApi = await this.call('auth' as any, 'getProductsApi')
        this.log('[NudgePlugin] _checkFreePlanNudge: productsApi resolved')
        const catalogResp = await productsApi.getAvailableProducts({ type: 'subscription_plan' })
        this.log('[NudgePlugin] _checkFreePlanNudge: catalog response', catalogResp)
        const plans: any[] = (catalogResp.data?.data ?? [])
          .filter((p: any) => (p.price_cents ?? 0) > 0)
          .sort((a: any, b: any) => a.price_cents - b.price_cents)
        this.log('[NudgePlugin] _checkFreePlanNudge: paid plans', plans)
        const cheapest = plans[0]

        if (cheapest) {
          const monthlyCredits = plans
            .map((p: any) => Number(p.display?.monthly_credits ?? p.credits_per_month) || 0)
            .filter((n: number) => n > 0)
          const compact = (n: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
          const creditsLabel = monthlyCredits.length > 1
            ? `+${compact(Math.min(...monthlyCredits))} to +${compact(Math.max(...monthlyCredits))}`
            : monthlyCredits.length === 1 ? `+${compact(monthlyCredits[0])}` : null

          const localPrice = this._billingLocale?.lowestPlanPrice ?? null
          const isIntroOffer = !!localPrice && !!this._billingLocale?.lowestPlanIsIntroOffer
          let priceLabel = localPrice ?? `$${(cheapest.price_cents / 100).toFixed(2)}`

          // Intro discount on the cheapest plan (USD path only — the localized
          // price already has a percentage intro offer folded in).
          const introDiscount = !localPrice && Array.isArray(cheapest.intro_discounts) ? cheapest.intro_discounts[0] : null
          let offerPrefix = isIntroOffer ? 'Launch offer: ' : ''
          if (introDiscount) {
            const isPct = introDiscount.discount_type === 'percentage'
            const dc = isPct
              ? Math.max(0, Math.floor(cheapest.price_cents * (1 - (Number(introDiscount.amount) || 0) / 100)))
              : Math.max(0, cheapest.price_cents - Math.round((Number(introDiscount.amount) || 0) * 100))
            if (dc < cheapest.price_cents) {
              priceLabel = `$${(dc / 100).toFixed(2)}`
              offerPrefix = 'Launch offer: '
            }
          }

          title = offerPrefix ? `${offerPrefix}plans from ${priceLabel}/month` : `Paid plans from ${priceLabel}/month`
          message = creditsLabel
            ? `Get ${creditsLabel} AI credits every month, plus the Security Auditor and Gas Saver AI agents, front-end hosting and 70+ web3 AI skills on every paid plan.`
            : message
          this.log('[NudgePlugin] _checkFreePlanNudge: copy built', { title, message, localPrice, introDiscount })
        }
      } catch (err) {
        this.log('[NudgePlugin] _checkFreePlanNudge: catalog fetch failed', err)
        // Catalog unavailable — fall through with generic copy.
      }

      // 3. Register the rule (dynamic copy baked in) and fire the trigger.
      this.log('[NudgePlugin] _checkFreePlanNudge: registering rule and firing user:on_free_plan', { title, message })
      // Backend switch for the plans surface — gates auto-opening plan pricing.
      if (hasPermFeature(permissions, Features.UI_SHOW_PLANS)) this.engine_.fire('user:can_see_plans')
      this.engine_.addRule({
        id: 'free-plan-upgrade',
        condition: 'user:on_free_plan',
        action: {
          type: 'banner',
          position: 'right',
          hidePermanentDismiss: true,
          title,
          message,
          actionLabel: 'See Plans',
          actionTarget: 'planManager::open::plans',
          icon: 'fas fa-arrow-up-right-dots',
          widgetColor: '#8b5cf6',
          widgetBg: 'rgba(139, 92, 246, 0.1)',
        },
        showOnce: 'session',
        priority: 13,
        enabled: !this._regionalOfferActive
      })
      this.engine_.fire('user:on_free_plan')
      this.log('[NudgePlugin] _checkFreePlanNudge: done')
    } catch (err) {
      this.log('[NudgePlugin] _checkFreePlanNudge: outer error', err)
      // Auth or billing API unavailable — skip silently.
    }
  }

  /**
   * Turn the resolved billing country into engine facts: a generic
   * `user:country_<cc>` event any rule can target, plus a regional-pricing
   * nudge (with the real local price when Paddle gave us one) for the
   * countries we run local rates in.
   */
  private _applyBillingLocale(locale: BillingLocale | null | undefined): void {
    const countryCode = locale?.countryCode?.toUpperCase()
    if (!locale || !countryCode) return
    this._billingLocale = locale

    const signature = `${countryCode}|${locale.currencyCode}|${locale.lowestPlanPrice ?? ''}|${locale.lowestPlanIsIntroOffer}`
    if (signature === this._billingLocaleSignature) return
    this._billingLocaleSignature = signature
    this.log('[NudgePlugin] billing locale', locale)

    const country = REGIONAL_PRICING_COUNTRIES[countryCode]
    if (country) {
      const billedIn = locale.currencyCode && locale.currencyCode !== 'USD'
        ? `, billed in ${locale.currencyCode}`
        : ''
      const message = locale.lowestPlanPrice
        ? locale.lowestPlanIsIntroOffer
          ? `Paid plans start at ${locale.lowestPlanPrice}/month with the current launch offer${billedIn}.`
          : `Paid plans start at ${locale.lowestPlanPrice}/month in ${country}${billedIn}.`
        : `We now have rates tailored to ${country} — see what your plan costs here.`
      this.engine_.addRule({
        id: 'regional-pricing-offer',
        // Only upsell people it can help: anonymous visitors, or signed-in
        // users confirmed to be on the free plan. Paid and beta users never
        // get either fact, so they never see it.
        condition: all(
          `user:country_${countryCode.toLowerCase()}`,
          any('user:not_logged_in', 'user:on_free_plan')
        ),
        action: {
          type: 'banner',
          position: 'right',
          title: `Special rates for ${country}`,
          message,
          actionLabel: 'See Plans',
          actionTarget: 'planManager::open::plans',
          icon: 'fas fa-tags',
          widgetColor: '#2fbfb1',
          widgetBg: 'rgba(47, 191, 177, 0.1)'
        },
        showOnce: 'session',
        priority: 14
      })
      this._regionalOfferActive = true
      this.engine_.disableRule('free-plan-upgrade')
    }

    // Fire last so the rule above is registered before the engine evaluates.
    this.engine_.fire(`user:country_${countryCode.toLowerCase()}`)
  }

  /**
   * Auto-open the farewell modal when a beta tester is within the
   * configured threshold of their `expires_at`. Honours per-expiry
   * localStorage dismissal ("Remind me later" timestamp / "never").
   */ private async _maybeShowBetaFarewell(betaGroup: { expires_at?: string | null }): Promise<void> {
    const expiresAt = betaGroup?.expires_at
    if (!expiresAt) return
    const expiresMs = Date.parse(expiresAt)
    if (Number.isNaN(expiresMs)) return

    const THRESHOLD_DAYS = 14
    const msUntilExpiry = expiresMs - Date.now()
    const daysUntilExpiry = msUntilExpiry / (1000 * 60 * 60 * 24)

    // Window: from THRESHOLD_DAYS before expiry up to 30 days after.
    // Past-expiry users keep seeing it for a while so they can still
    // claim their reward; we cap the trailing window so the prompt
    // doesn't haunt them indefinitely.
    if (daysUntilExpiry > THRESHOLD_DAYS) return
    if (daysUntilExpiry < -30) return

    try {
      const key = `remix:beta-farewell:${expiresAt}`
      const stored = localStorage.getItem(key)
      if (stored === 'never') return
      if (stored) {
        const remindAt = Date.parse(stored)
        if (!Number.isNaN(remindAt) && remindAt > Date.now()) return
      }
    } catch { /* storage unavailable \u2014 fall through and show */ }

    try {
      await this.call('helpPlugin' as any, 'showModal', 'beta-farewell')
    } catch { /* helpPlugin not registered \u2014 nothing to do */ }
  }

  /* ─── Built-in rules ─── */

  private _setupBuiltinRules(): void {

    /* ─── Domain migration ─── */

    // Announced once per session while this origin is being retired. The
    // workspace menu keeps a permanent entry point, so this only needs to be a
    // reminder rather than something the user must act on immediately.
    this.engine_.addRule({
      id: 'domain-migration-announce',
      condition: all('config:migration_required', 'lifecycle:APP_LOADED'),
      action: {
        type: 'modal',
        autoTrigger: true,
        actionTarget: 'helpPlugin::showModal::domain-migration',
        title: 'Remix is moving',
        message: 'Move your Workspaces to the new domain.'
      },
      showOnce: 'session',
      priority: 100
    })

    /* ─── Unauthenticated nudges ─── */

    // Sign up prompt — shown to unauthenticated users when registration is open
    /*
    this.engine_.addRule({
      id: 'nudge-sign-up',
      condition: all('user:not_logged_in', 'config:registration_open', 'config:login_enabled'),
      action: {
        type: 'widget',
        title: 'Unlock the Full Experience',
        message: 'Create a free account to access AI code assistance, Cloud Workspaces, premium models, and more.',
        actionLabel: 'Sign Up',
        actionTarget: 'membershipRequest::showRequestForm::beta',
        icon: 'fas fa-user-plus',
        widgetColor: '#3498db',
        widgetBg: 'rgba(52, 152, 219, 0.1)'
      },
      showOnce: true,
      priority: 12
    })

    // Beta invite prompt — shown when registration is invite-only
    this.engine_.addRule({
      id: 'nudge-join-beta',
      condition: all('user:not_logged_in', 'config:invite_only', 'config:login_enabled'),
      action: {
        type: 'widget',
        title: 'Join the Beta Program',
        message: 'Get early access to advanced AI models, Cloud Workspaces, MCP Integrations, and QuickDApp — free for Beta Testers.',
        actionLabel: 'Apply for Access',
        actionTarget: 'membershipRequest::showRequestForm::beta',
        icon: 'fas fa-rocket',
        widgetColor: '#2fbfb1',
        widgetBg: 'rgba(47, 191, 177, 0.08)'
      },
      showOnce: true,
      priority: 11
    })
    */

    /* ─── Authenticated — contextual feature discovery ─── */

    // Premium AI models — triggers when user opens the AI chat
    this.engine_.addRule({
      id: 'try-opus-model',
      condition: all('user:logged_in', 'ai:chat_opened'),
      action: {
        type: 'banner',
        title: 'Try a Premium Model',
        message: 'You have access to Claude Opus — it excels at complex Solidity patterns and audits.',
        actionLabel: 'Learn More',
        actionTarget: 'helpPlugin::showModal::beta-info',
        icon: CLAUDE_SVG,
        widgetColor: '#7289da',
        widgetBg: 'rgba(114, 137, 218, 0.1)'
      },
      showOnce: 'session',
      priority: 10
    })

    // Cloud Workspaces — triggers when user switches workspaces
    this.engine_.addRule({
      id: 'try-cloud-workspaces',
      condition: all('user:logged_in', 'workspace:switched'),
      action: {
        type: 'banner',
        title: 'Try Cloud Workspaces',
        message: 'Your projects are only stored locally. Enable cloud sync to access them from any device, anytime.',
        actionLabel: 'Learn More',
        actionTarget: 'helpPlugin::showModal::cloud',
        icon: 'fas fa-cloud-upload-alt',
        widgetColor: '#1abc9c',
        widgetBg: 'rgba(26, 188, 156, 0.1)'
      },
      showOnce: 'session',
      priority: 9
    })

    // Cloud Workspaces — persistent nudge for local-only users
    this.engine_.addRule({
      id: 'try-cloud-toggle',
      condition: all('user:logged_in', 'workspace:local_only', 'lifecycle:APP_LOADED'),
      action: {
        type: 'banner',
        title: 'Cloud Workspaces',
        message: 'Your projects are only stored locally. Enable cloud sync to access them anywhere.',
        actionLabel: 'Learn More',
        actionTarget: 'helpPlugin::showModal::cloud',
        icon: 'fas fa-cloud-upload-alt'
      },
      showOnce: true,
      priority: 5
    })

    // Solidity-specific hint — when editing a .sol file, suggest the AI for help
    this.engine_.addRule({
      id: 'hint-ai-for-solidity',
      condition: all('user:logged_in', 'editor:solidity_active'),
      action: {
        type: 'banner',
        title: 'RemixAI Knows Solidity',
        message: 'Ask RemixAI to explain, audit, or optimize your contract. It understands your project context through MCP.',
        actionLabel: 'Learn More',
        actionTarget: 'helpPlugin::showModal::mcp',
        icon: 'fas fa-robot',
        widgetColor: '#27ae60',
        widgetBg: 'rgba(39, 174, 96, 0.08)'
      },
      showOnce: true,
      priority: 6
    })

    // Deployment nudge — after deploying a contract, suggest QuickDapp
    this.engine_.addRule({
      id: 'quickdapp-after-deploy',
      condition: all('user:logged_in', 'contract:deployed'),
      action: {
        type: 'banner',
        title: 'Build a DApp from This',
        message: 'You just deployed a contract — now generate a dApp to get an instant front-end to interact with it.',
        actionLabel: 'Learn More',
        actionTarget: 'helpPlugin::showModal::quickdapp',
        icon: 'fas fa-magic',
        widgetColor: '#9b59b6',
        widgetBg: 'rgba(155, 89, 182, 0.08)'
      },
      showOnce: 'session',
      priority: 8
    })

    /* ─── Credits low — encourage top-up ─── */

    this.engine_.addRule({
      id: 'credits-low-topup',
      condition: 'user:credits_low',
      action: {
        type: 'widget',
        position: 'right',
        hidePermanentDismiss: true,
        title: 'Running Low on AI Credits',
        message: 'Your credit balance is getting low. Top up now to keep using AI features without interruption.',
        actionLabel: 'Top Up Credits',
        actionTarget: 'planManager::open::topup',
        icon: 'fas fa-bolt',
        widgetColor: '#f59e0b',
        widgetBg: 'rgba(245, 158, 11, 0.1)'
      },
      showOnce: 'session',
      priority: 16
    })

    /* ─── AI code completion — explainer per blocked state (cooldown-paced) ─── */

    // Fires at a pause in typing while completion is unavailable (signed out,
    // out of credits, …). The persistent pill in the editor's bottom bar is
    // driven separately by _syncCompletionNudge.
    for (const kind of COMPLETION_NUDGE_KINDS) this.engine_.addRule(this._completionPromoRule(kind))

    /* ─── Unauthenticated AI nudges — show login prompt after AI engagement ─── */

    // User chatted but isn't logged in — nudge to sign up for better models
    this.engine_.addRule({
      id: 'signup-after-chat',
      condition: all('ai:chat_while_logged_out', 'config:invite_only'),
      action: {
        type: 'banner',
        title: 'Unlock Premium AI Models',
        message: 'You\'re using the free tier. Sign up to access Claude Opus, GPT-4, and MCP-powered tools for deeper contract analysis.',
        actionLabel: 'Sign Up Free',
        actionTarget: 'membershipRequest::showRequestForm::beta',
        icon: CLAUDE_SVG,
        widgetColor: '#7289da',
        widgetBg: 'rgba(114, 137, 218, 0.1)'
      },
      showOnce: true,
      priority: 13
    })

    /* ─── Authenticated — AI engagement nudges ─── */

    // After AI generates a workspace, suggest cloud sync
    this.engine_.addRule({
      id: 'cloud-after-ai-workspace',
      condition: all('user:logged_in', 'ai:workspace_generated'),
      action: {
        type: 'banner',
        title: 'Save This to the Cloud',
        message: 'Your AI-generated workspace is local only. Did you know you can sync it to the cloud and access it from anywhere?',
        actionLabel: 'Learn More',
        actionTarget: 'helpPlugin::showModal::cloud',
        icon: 'fas fa-cloud-upload-alt',
        widgetColor: '#1abc9c',
        widgetBg: 'rgba(26, 188, 156, 0.1)'
      },
      showOnce: true,
      priority: 8
    })

    // After chatting a few times, hint about code explain shortcut
    this.engine_.addRule({
      id: 'hint-code-explain',
      condition: all('user:logged_in', 'ai:chat_message', 'editor:solidity_active'),
      action: {
        type: 'banner',
        title: 'Quick Tip: Explain Code',
        message: 'Right-click any code and select "Explain this" — RemixAI will break it down for you instantly.',
        actionLabel: 'Got It',
        actionTarget: '',
        icon: 'fas fa-lightbulb',
        widgetColor: '#f39c12',
        widgetBg: 'rgba(243, 156, 18, 0.08)'
      },
      showOnce: true,
      priority: 5
    })

    // After plan upgrade
    this.engine_.addRule({
      id: 'plan-upgraded-welcome',
      condition: 'user:plan_upgraded',
      action: {
        type: 'widget',
        position: 'right',
        hidePermanentDismiss: true,
        title: `You're on ${this._upgradedPlanLabel}!`,
        message: 'Your upgrade is live — your monthly AI credits, the Security Auditor and Gas Saver agents, and all AI skills are unlocked. Open the AI assistant to put them to work.',
        actionLabel: 'Open AI Assistant',
        actionTarget: 'menuicons::select::remixaiassistant',
        icon: 'fas fa-circle-check',
        widgetColor: '#2fbfb1',
        widgetBg: 'rgba(47, 191, 177, 0.1)'
      },
      showOnce: 'session',
      priority: 20
    })

    // unfinished checkout nudge
    this.engine_.addRule({
      id: 'unfinished-checkout',
      condition: 'user:unfinished_checkout',
      action: {
        type: 'widget',
        position: 'right',
        hidePermanentDismiss: true,
        title: 'Complete Your Upgrade',
        message: 'You have an unfinished checkout. Pick up right where you left off — your order is saved.',
        actionLabel: 'Complete Checkout',
        actionTarget: 'planManager::open',
        icon: 'fas fa-bag-shopping',
        widgetColor: '#f6ae5c',
        widgetBg: 'rgba(246, 174, 92, 0.1)'
      },
      showOnce: false,
      priority: 20
    })

    // Promote plans with random PRO_DEMOS content
    // Select a random demo to feature
    const randomDemo = PRO_DEMOS[Math.floor(Math.random() * PRO_DEMOS.length)]
    this.engine_.addRule({
      id: 'promote-plans',
      condition: 'app:time-to-promote-plans',
      action: {
        type: 'modal',
        position: 'right',
        hidePermanentDismiss: true,
        title: randomDemo.name,
        message: randomDemo.desc + '\n' + randomDemo.mockReply,
        actionLabel: 'Upgrade Plan',
        actionTarget: 'planManager::open::plans',
        icon: 'fas fa-circle-check',
        widgetColor: randomDemo.color,
        widgetBg: `rgba(${parseInt(randomDemo.color.slice(1, 3), 16)}, ${parseInt(randomDemo.color.slice(3, 5), 16)}, ${parseInt(randomDemo.color.slice(5, 7), 16)}, 0.1)`
      },
      showOnce: false,
      priority: 20
    })

    /* ─── Free plan — open plan pricing ─── */

    // Every load (session restore or sign-in), land free-plan users on the
    // plans screen. Handled by _autoOpenPlans (waits out other dialogs).
    this.engine_.addRule({
      id: PLANS_ON_LOAD_ID,
      condition: all('user:logged_in', 'user:on_free_plan', 'user:can_see_plans', 'lifecycle:APP_LOADED'),
      action: {
        type: 'modal',
        autoTrigger: true,
        actionTarget: 'planManager::open::plans',
        title: 'Plans',
        message: 'Open plan pricing for free-plan users on load.'
      },
      showOnce: 'session',
      priority: 15
    })

    // Heavy AI chat use on the free plan — pulsed by _countFreePlanChat.
    this.engine_.addRule(this._aiUsagePlansRule())

    /* ─── AI / Code modes announcement ─── */

    // Callout under the topbar AI/Code switcher, when the user reaches for the
    // docked chat. At most once per session, and only retired by the user
    // (close, "Got it", "Try AI mode", or entering AI mode by any route — see
    // the aiModeChanged listener). A session where it couldn't show (modal,
    // no switcher on screen) doesn't count; one where it showed but was
    // ignored does, up to MAX_CALLOUT_VIEWS (see _showCallout).
    // Older builds recorded it as shown for good the moment it triggered;
    // drop that record so those users get it again.
    if (!this._isPermanentlyDismissed(AI_MODE_INTRO_ID)) this.engine_.resetShown(AI_MODE_INTRO_ID)
    this.engine_.addRule({
      id: AI_MODE_INTRO_ID,
      condition: any('ai:chat_engaged', 'ai:chat_message'),
      action: {
        type: 'callout',
        anchor: 'aiModeSwitcher',
        badge: 'New',
        title: 'Meet AI mode',
        message: 'Build by chatting. Plan, generate and review your project with RemixAI in one focused view, then switch to Code to take over.',
        actionLabel: 'Try AI mode',
        actionTarget: 'remixaiassistant::maximizePanel',
        secondaryLabel: 'Got it'
      },
      showOnce: 'session',
      enabled: !this._isPermanentlyDismissed(AI_MODE_INTRO_ID),
      priority: 30
    })

    /* ─── Hint decorations (pulsating dots / glows on UI elements) ─── */

  }

  /* ─── Did You Know Tips (migrated from status bar) ─── */

  private async _setupDidYouKnowTips(): Promise<void> {
    try {
      const response = await axios.get('https://raw.githubusercontent.com/remix-project-org/remix-dynamics/main/ide/tips.json')
      const tips = response.data
      if (!Array.isArray(tips) || tips.length === 0) return

      // Pick a random tip
      const randomTip = tips[Math.floor(Math.random() * tips.length)]

      // Add a rule to show the tip as a banner only after significant user actions
      // Very low priority ensures all important nudges show first
      this.engine_.addRule({
        id: 'did-you-know-tip',
        condition: any('contract:deployed', 'git:committed', 'ai:workspace_generated'),
        action: {
          type: 'banner',
          position: 'right',
          title: 'Did You Know?',
          message: randomTip,
          icon: 'fa-solid fa-lightbulb',
          widgetColor: '#22c55e',
          widgetBg: 'rgba(34, 197, 94, 0.1)'
        },
        showOnce: 'session',
        priority: 1
      })
    } catch (error) {
      this.log('[NudgePlugin] Failed to fetch did you know tips:', error)
      // Silently fail - tips are not critical
    }
  }

  /* ─── Public methods (callable by other plugins) ─── */

  /** Fire a context event into the nudge engine */
  fire(eventId: string): void {
    this.engine_.fire(eventId)
  }

  /** Add a rule programmatically from another plugin */
  addRule(rule: NudgeRule): void {
    this.engine_.addRule(rule)
  }

  /** Add multiple rules */
  addRules(rules: NudgeRule[]): void {
    this.engine_.addRules(rules)
  }

  /** Dismiss the currently active nudge (X button / session only) */
  dismiss(): void {
    if (!this.state.activeNudge) return
    const id = this.state.activeNudge.id
    this.state = { ...this.state, animateOut: true }
    this.renderComponent()
    this.emit('nudgeDismissed', { id, permanent: false })
    this.trackMatomoEvent({ category: 'nudge', action: 'dismissed', name: id, isClick: true })
    setTimeout(() => {
      this._dequeueNext()
    }, 300)
  }

  /** Permanently dismiss the active nudge (never show again) */
  dismissPermanent(): void {
    if (!this.state.activeNudge) return
    const id = this.state.activeNudge.id
    this.engine_.disableRule(id)
    this.state = { ...this.state, animateOut: true }
    this.renderComponent()
    this.emit('nudgeDismissed', { id, permanent: true })
    this.trackMatomoEvent({ category: 'nudge', action: 'dismissedPermanent', name: id, isClick: true })
    this._persistPermanentDismiss(id)
    setTimeout(() => {
      this._dequeueNext()
    }, 300)
  }

  /** Return the currently active banner nudge (null if none). */
  getBanner(): NudgeRule | null {
    return this._activeBanner
  }

  /** Dismiss the banner nudge — hides it and marks it shown via the engine. */
  dismissBanner(): void {
    if (!this._activeBanner) return
    const id = this._activeBanner.id
    this._activeBanner = null
    this.emit('nudgeBannerChanged', null)
    this.emit('nudgeDismissed', { id, permanent: false })
    this.trackMatomoEvent({ category: 'nudge', action: 'dismissed', name: id, isClick: true })
  }

  /** Clear all active nudges and queue */
  clearActive(): void {
    this.state = {
      ...this.state,
      activeNudge: null,
      queue: [],
      animateOut: false,
      decorations: new Map(),
      callout: null,
      completionPromo: null
    }
    this.renderComponent()
  }

  /* ─── AI code completion nudge ─── */

  /** Pill state for the editor's bottom bar (null = nothing to show). */
  getCompletionNudge(): CompletionNudge | null {
    return this._completionNudge
  }

  /** Pill clicked — go straight to the fix (sign up, top up, …). */
  async completionNudgeAction(): Promise<void> {
    const kind = this._completionNudge?.kind
    if (!kind) return
    this.trackMatomoEvent({ category: 'nudge', action: 'ctaClicked', name: `completion-pill-${kind}`, isClick: true })
    await this._runCompletionCta(kind, 'primary')
  }

  /** Pill ×: hide it for this browser session (the copilot toggle turns it off for good). */
  dismissCompletionNudge(): void {
    const kind = this._completionNudge?.kind
    if (!kind) return
    this.trackMatomoEvent({ category: 'nudge', action: 'dismissed', name: `completion-pill-${kind}`, isClick: true })
    try {
      const hidden: string[] = JSON.parse(sessionStorage.getItem(COMPLETION_PILL_HIDDEN_KEY) || '[]')
      if (!hidden.includes(kind)) sessionStorage.setItem(COMPLETION_PILL_HIDDEN_KEY, JSON.stringify([...hidden, kind]))
    } catch { }
    this._syncCompletionNudge()
  }

  private _isCompletionPillHidden(kind: CompletionNudgeKind): boolean {
    try {
      return (JSON.parse(sessionStorage.getItem(COMPLETION_PILL_HIDDEN_KEY) || '[]') as string[]).includes(kind)
    } catch {
      return false
    }
  }

  /** Which completion problem the user has right now, if any. */
  private _computeCompletionKind(): CompletionNudgeKind | null {
    if (!this._copilotOn) return null
    // Maintenance mode: Remix completion is off, so there is nothing to sign in, top up or upgrade for.
    if (isMaintenanceMode()) return null
    // The editor never even asks for completions when signed out, so this one
    // comes from the auth facts rather than from a refused request.
    if (this.engine_.has('user:not_logged_in')) return this.engine_.has('config:login_enabled') ? 'signin' : null
    if (!this.engine_.has('user:logged_in')) return null
    switch (this._completionStatus) {
    case 'insufficient-credits': return 'credits'
    case 'email-unverified': return 'verify-email'
    case 'feature-required': return 'upgrade'
    default: return null
    }
  }

  /** Recompute the completion nudge from its inputs and publish changes. */
  private _syncCompletionNudge(): void {
    const kind = this._computeCompletionKind()
    // Engine facts follow the real state (a hidden pill doesn't make the problem go away)…
    for (const k of COMPLETION_NUDGE_KINDS) {
      const eventId = COMPLETION_BLOCKED_EVENT_PREFIX + k
      if (k === kind && !this.engine_.has(eventId)) this.engine_.fire(eventId)
      else if (k !== kind && this.engine_.has(eventId)) this.engine_.unfire(eventId)
    }
    // …the pill also respects the user's "hide for now".
    const visibleKind = kind && !this._isCompletionPillHidden(kind) ? kind : null
    if (visibleKind === (this._completionNudge?.kind ?? null)) return

    this._completionNudge = visibleKind ? buildCompletionNudge(visibleKind) : null
    this._completionEdits = 0
    if (this._typingPauseTimer) clearTimeout(this._typingPauseTimer)
    // Signed in / topped up / switched copilot off while the explainer was open
    if (this.state.completionPromo && this.state.completionPromo.kind !== kind) this._closeCompletionPromo()
    if (visibleKind) {
      this.trackMatomoEvent({ category: 'nudge', action: 'triggered', name: `completion-pill-${visibleKind}`, isClick: false })
    }
    this.emit('completionNudgeChanged', this._completionNudge)
  }

  /**
   * contentChanged is debounced by the editor (~500ms), so each call is one
   * burst of typing. After a few of them, wait for a real pause before
   * pulsing TYPING_PAUSED_EVENT — the explainer must never land mid-keystroke.
   */
  private _onEditorTyping(file: string): void {
    if (!this._completionNudge || this.state.completionPromo) return
    const ext = file?.split('.').pop()?.toLowerCase()
    if (!ext || !COMPLETION_FILE_EXTENSIONS.includes(ext)) return
    this._completionEdits++
    if (this._typingPauseTimer) clearTimeout(this._typingPauseTimer)
    if (this._completionEdits < COMPLETION_PROMO_MIN_EDITS) return
    this._typingPauseTimer = setTimeout(() => {
      this._typingPauseTimer = null
      this.engine_.fire(TYPING_PAUSED_EVENT)
      this.engine_.unfire(TYPING_PAUSED_EVENT)
    }, COMPLETION_PROMO_PAUSE_MS)
  }

  private _completionPromoRule(kind: CompletionNudgeKind): NudgeRule {
    return {
      id: COMPLETION_PROMO_PREFIX + kind,
      condition: all(COMPLETION_BLOCKED_EVENT_PREFIX + kind, TYPING_PAUSED_EVENT),
      action: {
        type: 'modal',
        title: 'AI code completion',
        message: `Explain AI code completion (${kind}) at a pause in typing.`
      },
      // Re-shown across sessions, paced by COMPLETION_PROMO_COOLDOWN_MS (see _showCompletionPromo)
      showOnce: 'session',
      priority: 25
    }
  }

  private _getCompletionPromoLastShown(kind: CompletionNudgeKind): number {
    try {
      return Number(JSON.parse(localStorage.getItem(COMPLETION_PROMO_LAST_SHOWN_KEY) || '{}')[kind]) || 0
    } catch {
      return 0
    }
  }

  private _markCompletionPromoShown(kind: CompletionNudgeKind): void {
    try {
      const shown = JSON.parse(localStorage.getItem(COMPLETION_PROMO_LAST_SHOWN_KEY) || '{}')
      shown[kind] = Date.now()
      localStorage.setItem(COMPLETION_PROMO_LAST_SHOWN_KEY, JSON.stringify(shown))
    } catch { }
  }

  private _showCompletionPromo(rule: NudgeRule): void {
    const kind = rule.id.slice(COMPLETION_PROMO_PREFIX.length) as CompletionNudgeKind
    // Shown recently — skip it for the rest of this session (the pill stays).
    if (Date.now() - this._getCompletionPromoLastShown(kind) < COMPLETION_PROMO_COOLDOWN_MS) return
    const busy = this._planManagerOpen
      || !!this.state.completionPromo
      || this.state.activeNudge?.action.type === 'modal'
      || this._isBlockingModalOpen()
    if (busy || this._completionNudge?.kind !== kind) {
      // Not a good moment (or the pill was hidden) — it hasn't really been
      // seen, so re-arm it for a later pause. Deferred: the pause pulse is
      // still fired while this callback runs and would re-trigger it at once.
      setTimeout(() => {
        this.engine_.resetShown(rule.id)
        this.engine_.addRule(this._completionPromoRule(kind))
      }, 0)
      return
    }
    this.state = { ...this.state, completionPromo: { kind, onFreePlan: this.engine_.has('user:on_free_plan') } }
    this._markCompletionPromoShown(kind)
    this.renderComponent()
  }

  private _closeCompletionPromo(): void {
    if (!this.state.completionPromo) return
    this.state = { ...this.state, completionPromo: null }
    this.renderComponent()
  }

  async handleCompletionPromoAction(which: 'primary' | 'secondary'): Promise<void> {
    const promo = this.state.completionPromo
    if (!promo) return
    this.trackMatomoEvent({ category: 'nudge', action: 'ctaClicked', name: COMPLETION_PROMO_PREFIX + promo.kind, value: which, isClick: true })
    this._closeCompletionPromo()
    await this._runCompletionCta(promo.kind, which)
  }

  dismissCompletionPromo(): void {
    const promo = this.state.completionPromo
    if (!promo) return
    this.trackMatomoEvent({ category: 'nudge', action: 'dismissed', name: COMPLETION_PROMO_PREFIX + promo.kind, isClick: true })
    this._closeCompletionPromo()
  }

  private async _runCompletionCta(kind: CompletionNudgeKind, which: 'primary' | 'secondary'): Promise<void> {
    const intent = completionCta(kind, which, this.engine_.has('user:on_free_plan'))
    if (!intent) return
    try {
      await this.call('planManager' as any, 'open', intent)
    } catch (e) {
      this.warn('[NudgePlugin] Failed to open planManager for completion nudge:', e)
    }
  }

  /* ─── CTA handler ─── */

  async handleAction(target: string): Promise<void> {
    const activeId = this.state.activeNudge?.id || 'unknown'
    this.trackMatomoEvent({ category: 'nudge', action: 'ctaClicked', name: activeId, value: target, isClick: true })
    await this._invokeTarget(target)
    this.dismiss()
  }

  /** Route a 'pluginName::method::arg1::arg2' target to a plugin call. */
  private async _invokeTarget(target: string): Promise<void> {
    const parts = target.split('::')
    if (parts.length < 2) return
    const [pluginName, method, ...args] = parts
    try {
      await this.call(pluginName as any, method as any, ...args)
    } catch (e) {
      this.warn(`[NudgePlugin] Failed to call ${pluginName}.${method}:`, e)
    }
  }

  /* ─── Queue management ─── */

  private _enqueue(rule: NudgeRule): void {
    if (this._isPermanentlyDismissed(rule.id)) return

    if (this.state.activeNudge) {
      // Insert into queue sorted by priority (higher first)
      const queue = [...this.state.queue, rule].sort(
        (a, b) => (b.priority ?? 0) - (a.priority ?? 0)
      )
      this.state = { ...this.state, queue }
    } else {
      this.state = { ...this.state, activeNudge: rule, animateOut: false }
    }
    this.renderComponent()
  }

  private _dequeueNext(): void {
    const [next, ...rest] = this.state.queue
    this.state = {
      ...this.state,
      activeNudge: next || null,
      queue: rest,
      animateOut: false
    }
    this.renderComponent()
  }

  private _isPermanentlyDismissed(id: string): boolean {
    try {
      const raw = localStorage.getItem(PERMANENT_DISMISS_KEY)
      const dismissed: string[] = raw ? JSON.parse(raw) : []
      return dismissed.includes(id)
    } catch {
      return false
    }
  }

  private _persistPermanentDismiss(id: string): void {
    try {
      const raw = localStorage.getItem(PERMANENT_DISMISS_KEY)
      const dismissed: string[] = raw ? JSON.parse(raw) : []
      if (!dismissed.includes(id)) {
        dismissed.push(id)
        localStorage.setItem(PERMANENT_DISMISS_KEY, JSON.stringify(dismissed))
      }
    } catch { }
  }

  /** Stop a rule for good, whether or not it has been shown yet. */
  private _retireRule(id: string): void {
    this.engine_.disableRule(id)
    this._persistPermanentDismiss(id)
  }

  /* ─── Callout management (anchored popover, type:'callout') ─── */

  private async _showCallout(rule: NudgeRule): Promise<void> {
    if (this._isPermanentlyDismissed(rule.id)) return
    if (this._getCalloutViews(rule.id) >= MAX_CALLOUT_VIEWS) return
    // Don't pop over a sign-in / plans / migration dialog
    if (this._isBlockingModalOpen() && !(await this._waitForModalsToClose())) return
    // Nothing to point at (e.g. desktop app without the topbar)
    const anchor = findAnchor(rule.action.anchor)
    if (!anchor || anchor.getBoundingClientRect().width === 0) return
    if (rule.id === AI_MODE_INTRO_ID) {
      // Already in AI mode: the announcement is moot
      const aiModeActive = await this.call('remixaiassistant' as any, 'isAIModeActive').catch(() => false)
      if (aiModeActive) return this._retireRule(rule.id)
    }
    // Only a callout that actually made it on screen counts as a view
    this._countCalloutView(rule.id)
    this.state = { ...this.state, callout: rule }
    this.renderComponent()
  }

  private _getCalloutViews(id: string): number {
    try {
      const views = JSON.parse(localStorage.getItem(CALLOUT_VIEWS_KEY) || '{}')
      return Number(views[id]) || 0
    } catch {
      return 0
    }
  }

  private _countCalloutView(id: string): void {
    try {
      const views = JSON.parse(localStorage.getItem(CALLOUT_VIEWS_KEY) || '{}')
      views[id] = (Number(views[id]) || 0) + 1
      localStorage.setItem(CALLOUT_VIEWS_KEY, JSON.stringify(views))
    } catch { }
  }

  private _closeCallout(): void {
    if (!this.state.callout) return
    this.state = { ...this.state, callout: null }
    this.renderComponent()
  }

  async handleCalloutAction(target: string): Promise<void> {
    const id = this.state.callout?.id || 'unknown'
    this.trackMatomoEvent({ category: 'nudge', action: 'ctaClicked', name: id, value: target, isClick: true })
    this._closeCallout()
    if (target) await this._invokeTarget(target)
  }

  dismissCallout(): void {
    const id = this.state.callout?.id
    if (!id) return
    this.trackMatomoEvent({ category: 'nudge', action: 'dismissed', name: id, isClick: true })
    this._closeCallout()
    this._retireRule(id)
  }

  /**
   * Until the user has entered AI mode once, the switcher's AI button plays a
   * short idle animation (CSS on [data-nudge-attention], see nudge-widget.css).
   * Independent of the intro callout: closing that doesn't stop it. An
   * attribute rather than a class so the topbar's re-renders leave it alone.
   */
  private _syncAiModeAttention(): void {
    let tried = false
    try { tried = localStorage.getItem(AI_MODE_TRIED_KEY) === 'true' } catch { }
    const button = findAnchor(AI_MODE_BUTTON_ANCHOR)
    if (!button) return
    if (tried) button.removeAttribute('data-nudge-attention')
    else button.setAttribute('data-nudge-attention', 'true')
  }

  /* ─── Hint / decoration management ─── */

  private _handleHint(rule: NudgeRule): void {
    if (!rule.action.actionTarget) return
    const decoration: NudgeDecoration = {
      elementId: rule.action.actionTarget,
      style: rule.action.hintStyle || 'pulse',
      tooltip: rule.action.message,
      nudgeId: rule.id,
      color: rule.action.hintColor
    }
    const decorations = new Map(this.state.decorations)
    decorations.set(rule.action.actionTarget, decoration)
    this.state = { ...this.state, decorations }
    this.renderComponent()
  }

  /** Remove a decoration (e.g. after user interacts with the decorated element) */
  removeDecoration(elementId: string): void {
    const decorations = new Map(this.state.decorations)
    decorations.delete(elementId)
    this.state = { ...this.state, decorations }
    this.renderComponent()
  }

  /* ─── Rendering ─── */

  setDispatch(dispatch: React.Dispatch<any>): void {
    this.dispatch = dispatch
    this.renderComponent()
  }

  renderComponent(): void {
    this.dispatch({
      state: this.state,
      plugin: this
    })
  }

  updateComponent(dispatchState: { state: NudgePluginState; plugin: NudgePlugin }): JSX.Element {
    return (
      <NudgeWidgetUI
        state={dispatchState.state}
        onAction={(target) => this.handleAction(target)}
        onDismiss={() => this.dismiss()}
        onDismissPermanent={() => this.dismissPermanent()}
        onDecorationClick={(elementId) => this.removeDecoration(elementId)}
        onCalloutAction={(target) => this.handleCalloutAction(target)}
        onCalloutDismiss={() => this.dismissCallout()}
        onCompletionPromoAction={(which) => this.handleCompletionPromoAction(which)}
        onCompletionPromoDismiss={() => this.dismissCompletionPromo()}
      />
    )
  }

  render(): JSX.Element {
    if (window.__IS_E2E_TEST__) return <></>
    return (
      <div id="nudge-widget-container">
        <PluginViewWrapper plugin={this} />
      </div>
    )
  }
}

/* ─── Pure React UI Component: Widget ─── */

interface NudgeWidgetUIProps {
    state: NudgePluginState
    onAction: (target: string) => void
    onDismiss: () => void
    onDismissPermanent: () => void
    onDecorationClick: (elementId: string) => void
    onCalloutAction: (target: string) => void
    onCalloutDismiss: () => void
    onCompletionPromoAction: (which: 'primary' | 'secondary') => void
    onCompletionPromoDismiss: () => void
}

function NudgeWidgetUI({ state, onAction, onDismiss, onDismissPermanent, onDecorationClick, onCalloutAction, onCalloutDismiss, onCompletionPromoAction, onCompletionPromoDismiss }: NudgeWidgetUIProps) {
  const nudge = state.activeNudge

  return (
    <>
      {/* Modal backdrop for modal-type nudges */}
      {nudge && nudge.action.type === 'modal' && (
        <div className="nudge-modal-backdrop" onClick={onDismiss} />
      )}

      {/* Corner widget or modal for active nudges */}
      {nudge && nudge.action.type !== 'hint' && (
        <div
          className={`nudge-widget${
            nudge.action.type === 'modal' ? ' nudge-widget--modal' : ''
          }${nudge.action.position === 'right' ? ' nudge-widget--right' : ''}${
            state.animateOut ? ' nudge-widget--out' : ''
          }`}
          data-id="nudge-widget"
          style={{
            ...(nudge.action.widgetColor ? { '--nw-accent': nudge.action.widgetColor } as React.CSSProperties : {}),
            ...(nudge.action.widgetBg ? { '--nw-bg': nudge.action.widgetBg } as React.CSSProperties : {})
          }}
        >
          {(nudge.action.dismissable !== false) && (
            <button
              className="nudge-widget-close"
              onClick={(e) => { e.stopPropagation(); onDismiss() }}
              title="Dismiss"
            >
              <i className="fas fa-times"></i>
            </button>
          )}

          <div
            className="nudge-widget-body"
            onClick={() => onAction(nudge.action.actionTarget || '')}
          >
            {nudge.action.icon && (
              <div className="nudge-widget-illustration">
                <div className="nudge-widget-icon-wrap">
                  {nudge.action.icon.trim().startsWith('<svg')
                    ? <span dangerouslySetInnerHTML={{ __html: nudge.action.icon }} />
                    : <i className={nudge.action.icon}></i>
                  }
                </div>
              </div>
            )}

            {nudge.action.title && (
              <h6 className="nudge-widget-title">{nudge.action.title}</h6>
            )}
            {/* Render HTML for modal nudges, plain text for others */}
            {nudge.action.type === 'modal' ? (
              <div
                className="nudge-widget-desc nudge-widget-desc--html"
                dangerouslySetInnerHTML={{ __html: nudge.action.message }}
              />
            ) : (
              <p className="nudge-widget-desc">{nudge.action.message}</p>
            )}

            {nudge.action.actionLabel && (
              <span className="nudge-widget-cta">
                {nudge.action.actionLabel} <i className="fas fa-chevron-right"></i>
              </span>
            )}
          </div>

          {(nudge.action.dismissable !== false) && !nudge.action.hidePermanentDismiss && (
            <button
              className="nudge-widget-never"
              onClick={(e) => { e.stopPropagation(); onDismissPermanent() }}
            >
              Don&apos;t show this again
            </button>
          )}
        </div>
      )}

      {/* Anchored callout (type:'callout') */}
      {state.callout && (
        <NudgeCallout rule={state.callout} onAction={onCalloutAction} onDismiss={onCalloutDismiss} />
      )}

      {/* AI code completion explainer */}
      {state.completionPromo && (
        <CompletionPromoModal
          kind={state.completionPromo.kind}
          onFreePlan={state.completionPromo.onFreePlan}
          onAction={onCompletionPromoAction}
          onClose={onCompletionPromoDismiss}
        />
      )}

      {/* Decorations layer for hint-type nudges */}
      {state.decorations.size > 0 && (
        <NudgeDecorations
          decorations={state.decorations}
          onClick={onDecorationClick}
        />
      )}
    </>
  )
}

/* ─── Nudge Decorations (pulsating dots, glowing borders, tooltips) ─── */

interface NudgeDecorationsProps {
    decorations: Map<string, NudgeDecoration>
    onClick: (elementId: string) => void
}

function NudgeDecorations({ decorations, onClick }: NudgeDecorationsProps) {
  return (
    <>
      {[...decorations.values()].map((dec) => (
        <NudgeDecorationOverlay key={dec.elementId} decoration={dec} onClick={onClick} />
      ))}
    </>
  )
}

function NudgeDecorationOverlay({ decoration, onClick }: { decoration: NudgeDecoration; onClick: (id: string) => void }) {
  const [pos, setPos] = React.useState<{ top: number; left: number; width: number; height: number } | null>(null)
  const [showTooltip, setShowTooltip] = React.useState(false)

  React.useEffect(() => {
    const el = findAnchor(decoration.elementId)
    if (!el) return

    const update = () => {
      const rect = el.getBoundingClientRect()
      setPos({ top: rect.top, left: rect.left, width: rect.width, height: rect.height })
    }
    update()

    // Re-position on scroll/resize
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)

    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [decoration.elementId])

  if (!pos) return null

  const colorStyle = decoration.color ? { '--nudge-color': decoration.color } as React.CSSProperties : {}

  return (
    <div
      className={`nudge-decoration nudge-decoration--${decoration.style}`}
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        width: pos.width,
        height: pos.height,
        pointerEvents: 'none',
        zIndex: 8999,
        ...colorStyle
      }}
    >
      {/* Pulsating dot indicator */}
      {decoration.style === 'pulse' && (
        <div
          className="nudge-pulse-dot"
          style={{ pointerEvents: 'auto', ...(decoration.color ? { background: decoration.color } : {}) }}
          onMouseEnter={() => setShowTooltip(true)}
          onMouseLeave={() => setShowTooltip(false)}
          onClick={() => onClick(decoration.elementId)}
        />
      )}

      {/* Tooltip */}
      {showTooltip && decoration.tooltip && (
        <div className="nudge-tooltip">
          {decoration.tooltip}
        </div>
      )}
    </div>
  )
}

/* ─── Anchored callout (coach mark under a UI element) ─── */

const CALLOUT_GAP = 10 // px between the anchor and the callout (room for the arrow)
const CALLOUT_WIDTH = 300
const CALLOUT_MARGIN = 12 // min distance from the viewport edges

function NudgeCallout({ rule, onAction, onDismiss }: { rule: NudgeRule; onAction: (target: string) => void; onDismiss: () => void }) {
  const [pos, setPos] = React.useState<{ top: number; left: number; arrowLeft: number } | null>(null)
  const { action } = rule

  React.useEffect(() => {
    const el = findAnchor(action.anchor)
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width === 0) return setPos(null)
      const center = rect.left + rect.width / 2
      // Centered under the anchor, clamped to the viewport; the arrow keeps
      // pointing at the anchor's center.
      const left = Math.min(
        Math.max(center - CALLOUT_WIDTH / 2, CALLOUT_MARGIN),
        window.innerWidth - CALLOUT_WIDTH - CALLOUT_MARGIN
      )
      setPos({ top: rect.bottom + CALLOUT_GAP, left, arrowLeft: center - left })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [action.anchor])

  if (!pos) return null

  return (
    <div
      className="nudge-callout"
      role="dialog"
      aria-label={action.title}
      data-id="nudge-callout"
      style={{ top: pos.top, left: pos.left, width: CALLOUT_WIDTH, '--nc-arrow-left': `${pos.arrowLeft}px` } as React.CSSProperties}
    >
      <button className="nudge-callout-close" onClick={onDismiss} title="Dismiss" data-id="nudge-callout-close">
        <i className="fas fa-times"></i>
      </button>
      {action.badge && <span className="nudge-callout-badge">{action.badge}</span>}
      {action.title && <h6 className="nudge-callout-title">{action.title}</h6>}
      <p className="nudge-callout-desc">{action.message}</p>
      <div className="nudge-callout-actions">
        {action.secondaryLabel && (
          <button className="btn btn-sm btn-link text-decoration-none nudge-callout-secondary" onClick={onDismiss} data-id="nudge-callout-secondary">
            {action.secondaryLabel}
          </button>
        )}
        {action.actionLabel && (
          <button className="btn btn-ai nudge-callout-primary" onClick={() => onAction(action.actionTarget || '')} data-id="nudge-callout-primary">
            <img src="assets/img/remixAI_small.svg" alt="" className="nudge-callout-ai-icon" />
            <span>{action.actionLabel}</span>
          </button>
        )}
      </div>
    </div>
  )
}
