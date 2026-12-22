import React, { useState, useEffect, useContext } from 'react'
import { useAuth } from '../../../app/src/lib/remix-app/context/auth-context'
import { AppContext } from '../../../app/src/lib/remix-app/context/context'
import { CustomTooltip } from '@remix-ui/helper'
import { LoginModal } from './modals/login-modal'
import { startSignInFlow } from './start-sign-in'
import { UserBadge } from './user-badge'
import { UserMenuCompact } from './user-menu-compact'
import { UserMenuFull } from './user-menu-full'
import { AuthProviderType } from '@remix-ui/app'
import { QueryParams } from '@remix-project/remix-lib'

interface LoginButtonProps {
  className?: string
  showCredits?: boolean
  variant?: 'button' | 'badge' | 'compact'
  signInDataId?: string
  plugin?: any
  cloneGitRepository?: () => void
  publishToGist?: () => void
  /**
   * Where the signed-out "Sign In" button leads. `plans` opens the Plan &
   * Credits panel (sign-in prompt + plan catalog) so every sign-in attempt
   * also sees the plans; `modal` goes straight to the provider picker.
   */
  signInTarget?: 'modal' | 'plans'
}

export const LoginButton: React.FC<LoginButtonProps> = ({
  className = '',
  showCredits = true,
  variant = 'button',
  signInDataId = 'login-button',
  plugin,
  cloneGitRepository,
  publishToGist,
  signInTarget = 'modal'
}) => {
  const appContext = useContext(AppContext)
  const { isAuthenticated, user, credits, logout, login } = useAuth()
  const [showModal, setShowModal] = useState(false)
  const [themes, setThemes] = useState<Array<{ name: string; quality: string }>>([])
  const [currentTheme, setCurrentTheme] = useState<string>('')
  const signInButtonMode = appContext?.appConfig?.['auth.sign_in_button_mode'] || 'hidden'
  const isMaintenanceMode = appContext?.appConfig?.['system.maintenance_mode'] === true
  const isDesktopApp = typeof window !== 'undefined' && (window as any).electronAPI !== undefined

  useEffect(() => {
    if (plugin && typeof plugin.call === 'function') {
      (async () => {
        try {
          const themeModule = await plugin.call('theme', 'getThemes')
          if (themeModule) {
            setThemes(themeModule)
          }
          const active = await plugin.call('theme', 'currentTheme')
          if (active) {
            setCurrentTheme(active.name)
          }
        } catch (err) {
          console.log('[LoginButton] Theme module not available:', err)
        }
      })()
    }
  }, [plugin])

  useEffect(() => {
    if (isDesktopApp || isAuthenticated) return

    const params = new QueryParams().get() as Record<string, string>
    if (params.desktop_auth) {
      setShowModal(true)
    }
  }, [isDesktopApp, isAuthenticated])

  const handleSignIn = async () => {
    if (signInTarget === 'plans' && plugin && typeof plugin.call === 'function') {
      try {
        await plugin.call('planManager', 'open', { reason: 'sign-in', initialSection: 'plans' })
        plugin.call('matomo', 'trackEvent', 'auth', 'openPlansFromSignIn', 'Sign In', undefined).catch(() => {})
        return
      } catch (err) {
        console.warn('[LoginButton] Plan manager unavailable, falling back to login modal:', err)
      }
    }
    await startSignInFlow(plugin, () => setShowModal(true), 'Sign In')
  }

  const pollForCurrentTheme = async () => {
    const active = await plugin.call('theme', 'currentTheme')
    if (active) {
      setCurrentTheme(active.name)
    }
  }

  const handleLogout = async () => {
    await logout()
    if (plugin && typeof plugin.call === 'function') {
      plugin.call('matomo', 'trackEvent', 'auth', 'logout', 'Sign Out', undefined).catch(() => {})
    }
  }

  const handleManageAccounts = () => {
    // Open the Settings tab on the account section. The legacy `account`
    // overlay plugin was removed when Plan Manager became the sole billing
    // surface; profile/credits/connected-accounts still live in Settings.
    if (plugin && typeof plugin.call === 'function') {
      plugin.call('matomo', 'trackEvent', 'userMenu', 'manageAccounts', 'Manage Accounts', undefined).catch(() => {})
      ;(async () => {
        try {
          const isActive = await plugin.call('manager', 'isActive', 'settings')
          if (!isActive) await plugin.call('manager', 'activatePlugin', 'settings')
          await plugin.call('tabs', 'focus', 'settings')
          try { await plugin.call('settings', 'showSection', 'account') } catch { /* optional API */ }
        } catch (err) {
          console.error('[LoginButton] Failed to open Settings:', err)
        }
      })()
    }
  }

  const formatAddress = (address: string) => {
    if (!address) return ''
    return `${address.substring(0, 6)}...${address.substring(address.length - 4)}`
  }

  const getProviderDisplayName = (provider: string) => {
    const providerNames: Record<string, string> = {
      'google': 'Google',
      'github': 'GitHub',
      'apple': 'Apple',
      'discord': 'Discord',
      'coinbase': 'Coinbase Wallet',
      'siwe': 'Ethereum',
      'base': 'Base'
    }
    return providerNames[provider] || provider
  }

  const getUserDisplayName = () => {
    if (!user) return 'Unknown'
    if (user.name) return user.name
    if (user.email) return user.email
    if (user.address) return formatAddress(user.address)
    return user.sub
  }

  const handleThemeChange = async (themeName: string) => {
    if (plugin && typeof plugin.call === 'function') {
      try {
        await plugin.call('theme', 'switchTheme', themeName)
        setCurrentTheme(themeName)
      } catch (err) {
        console.error('[LoginButton] Failed to switch theme:', err)
      }
    }
  }

  if (!isAuthenticated) {
    if (signInButtonMode === 'hidden') return null

    if (isMaintenanceMode) {
      return (
        <CustomTooltip placement="bottom" tooltipText="Logins are at the moment not available as Remix is in maintenance mode, we are expecting to be fully operational in a few minutes.">
          <span>
            <button
              className={`btn btn-sm btn-primary ${className}`}
              style={{ whiteSpace: 'nowrap' }}
              disabled
              data-id={signInDataId}
            >
              <span className="d-inline-flex align-items-center">
                <span className="me-1">Sign In</span>
              </span>
            </button>
          </span>
        </CustomTooltip>
      )
    }

    return (
      <>
        <button
          className={`btn btn-sm btn-primary ${className}`}
          style={{ whiteSpace: 'nowrap' }}
          onClick={handleSignIn}
          data-id={signInDataId}
        >
          <span className="d-inline-flex align-items-center">
            <span className="me-1">Sign In</span>
            {false && signInButtonMode === 'beta' && (
              <span className="ms-2 user-menu-compact-beta-tag">BETA</span>
            )}
          </span>
        </button>
        {showModal && <LoginModal onClose={() => setShowModal(false)} plugin={plugin} />}
      </>
    )
  }

  if (isMaintenanceMode) {
    return (
      <CustomTooltip placement="bottom" tooltipText="Logins are at the moment not available as Remix is in maintenance mode, we are expecting to be fully operational in a few minutes.">
        <span>
          <button
            className={`btn btn-sm btn-primary ${className}`}
            style={{ whiteSpace: 'nowrap' }}
            disabled
            data-id={signInDataId}
          >
            <span className="d-inline-flex align-items-center">
              <span className="me-1">Sign In</span>
            </span>
          </button>
        </span>
      </CustomTooltip>
    )
  }

  if (variant === 'badge') {
    return (
      <UserBadge
        user={user!}
        credits={credits}
        showCredits={showCredits}
        className={className}
        onLogout={handleLogout}
        formatAddress={formatAddress}
        getProviderDisplayName={getProviderDisplayName}
        getUserDisplayName={getUserDisplayName}
      />
    )
  }

  if (variant === 'compact') {
    return (
      <UserMenuCompact
        user={user!}
        credits={credits}
        showCredits={showCredits}
        className={className}
        onLogout={handleLogout}
        onManageAccounts={handleManageAccounts}
        getProviderDisplayName={getProviderDisplayName}
        getUserDisplayName={getUserDisplayName}
        themes={themes}
        currentTheme={currentTheme}
        onThemeChange={handleThemeChange}
        plugin={plugin}
        cloneGitRepository={cloneGitRepository}
        publishToGist={publishToGist}
        pollForCurrentTheme={pollForCurrentTheme}
      />
    )
  }

  return (
    <UserMenuFull
      user={user!}
      credits={credits}
      showCredits={showCredits}
      className={className}
      onLogout={handleLogout}
      formatAddress={formatAddress}
      getProviderDisplayName={getProviderDisplayName}
      getUserDisplayName={getUserDisplayName}
    />
  )
}
