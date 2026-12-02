import React, { useCallback, useEffect, useState } from 'react'
import { CustomTooltip } from '@remix-ui/helper'

interface ClaudePillStatus {
  enabled: boolean
  state: string
  working?: boolean
  paused?: boolean
  agents?: unknown[]
  grants?: { lastUsedAt: number }[]
}

const RECENT_MS = 10 * 60_000

/** Top-bar entry point for "Use your own Claude": opens the setup guide, then shows live status. */
export function ClaudeBridgePill({ plugin }: { plugin: any }) {
  const [status, setStatus] = useState<ClaudePillStatus | null>(null)

  useEffect(() => {
    let cancelled = false
    const onStatus = (s: ClaudePillStatus) => { if (!cancelled) setStatus(s) }
    const attach = async () => {
      // remixAI may activate after the top bar
      for (let i = 0; i < 20 && !cancelled; i++) {
        try {
          if (await plugin.call('manager', 'isActive', 'remixAI')) {
            plugin.on('remixAI', 'claudeBridgeStatusChanged', onStatus)
            onStatus(await plugin.call('remixAI', 'getClaudeBridgeStatus'))
            return
          }
        } catch { /* not ready yet */ }
        await new Promise(r => setTimeout(r, 1500))
      }
    }
    attach()
    return () => {
      cancelled = true
      try { plugin.off('remixAI', 'claudeBridgeStatusChanged') } catch { /* not attached */ }
    }
  }, [plugin])

  const ready = !!status?.enabled && status.state === 'connected'
  const active = ready && (!!status?.agents?.length || !!status?.grants?.some(g => Date.now() - g.lastUsedAt < RECENT_MS))
  const linked = ready && !!status?.grants?.length
  let mode: 'promo' | 'linked' | 'active' | 'working' | 'paused' = 'promo'
  if (ready && status?.paused) mode = 'paused'
  else if (ready && status?.working) mode = 'working'
  else if (active) mode = 'active'
  else if (linked) mode = 'linked'

  // Once a Claude app is linked the pill leads to what Claude is doing; the setup guide stays one click away from there
  const open = useCallback(() => {
    plugin.call('remixAI', mode === 'promo' ? 'openClaudeWizard' : 'showClaudeActivity').catch(() => {})
    plugin.call('matomo', 'trackEvent', 'topbar', 'claudeBridge', 'pillClicked', mode).catch(() => {})
  }, [plugin, mode])

  const label = { promo: 'Use your own Claude', linked: 'Claude linked', active: 'Claude active', working: 'Claude is working…', paused: 'Claude paused' }[mode]
  const tip = {
    promo: 'Drive Remix with your Claude plan: step-by-step setup',
    linked: 'A Claude app is linked but hasn\'t used Remix in the last few minutes. Click to see Claude\'s activity.',
    active: 'Claude used Remix in the last few minutes. Click to see what it did.',
    working: 'Claude is working in your IDE. Follow along in the AI panel.',
    paused: 'Claude is paused. Resume it in the AI panel.'
  }[mode]

  return (
    <CustomTooltip placement="bottom" tooltipText={tip}>
      <span className={`claude-pill claude-pill--${mode} d-flex align-items-center ms-3`} onClick={open} data-id="claude-bridge-pill" data-mode={mode}>
        {mode === 'promo' ? <i className="fas fa-plug me-1"></i> : <span className="claude-pill-dot me-1"></span>}
        <span>{label}</span>
      </span>
    </CustomTooltip>
  )
}
