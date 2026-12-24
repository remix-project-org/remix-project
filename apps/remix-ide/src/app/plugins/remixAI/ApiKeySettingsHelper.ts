import { remixAILogger, IUserApiKeyConfig } from '@remix/remix-ai-core'

export interface IPluginWithCalls {
  call(plugin: string, method: string, ...args: any[]): Promise<any>
}

/**
 * Shared helper for API key settings management.
 * Used by both ModelManager and DeepAgentManager to avoid code duplication.
 */
export class ApiKeySettingsHelper {
  private plugin: IPluginWithCalls

  constructor(plugin: IPluginWithCalls) {
    this.plugin = plugin
  }

  /**
   * Get a setting value via plugin call
   */
  async getSetting(key: string): Promise<string | boolean> {
    try {
      const value = await this.plugin.call('settings' as any, 'get', `settings/${key}`)
      return value !== undefined ? value : ''
    } catch (error) {
      remixAILogger.warn('[ApiKeySettingsHelper] Failed to read setting:', key, error)
      return ''
    }
  }

  /**
   * Set a setting value via plugin call
   */
  async setSetting(key: string, value: string | boolean): Promise<void> {
    try {
      await this.plugin.call('config' as any, 'setAppParameter', `settings/${key}`, value)
    } catch (error) {
      remixAILogger.warn('[ApiKeySettingsHelper] Failed to write setting:', key, error)
    }
  }

  /**
   * Get the complete user API keys configuration
   */
  async getUserApiKeysConfig(): Promise<IUserApiKeyConfig | undefined> {
    try {
      // Remix no longer pays for requests, so any stored key is used as is:
      // no plan permission, no opt-in switch.
      const [
        openrouterApiKey,
        bedrockBearerToken
      ] = await Promise.all([
        this.getSetting('deepagent-openrouter-api-key'),
        this.getSetting('deepagent-bedrock-bearer-token')
      ])

      remixAILogger.log('[ApiKeySettingsHelper] Reading API keys from settings:', {
        hasOpenrouterKey: !!openrouterApiKey,
        hasBedrockKey: !!bedrockBearerToken
      })

      if (!openrouterApiKey && !bedrockBearerToken) return undefined

      return {
        useOwnKeys: true,
        openrouterApiKey: String(openrouterApiKey || ''),
        bedrockBearerToken: String(bedrockBearerToken || '')
      }
    } catch (error) {
      remixAILogger.warn('[ApiKeySettingsHelper] Failed to read user API keys config:', error)
      return undefined
    }
  }

  /**
   * Check if using own API key for a specific provider
   */
  async isUsingOwnApiKeyForProvider(provider: string): Promise<boolean> {
    try {
      // Bedrock is always own-key: it has no proxy route, so a stored token is
      // the only way it runs, independent of the proxy-vs-own-key toggle.
      if (provider === 'bedrock') {
        return !!(await this.getSetting('deepagent-bedrock-bearer-token'))
      }

      let apiKey: string | boolean = ''
      switch (provider) {
      case 'openrouter':
        apiKey = await this.getSetting('deepagent-openrouter-api-key')
        break
      default:
        return false
      }
      return !!apiKey
    } catch (error) {
      remixAILogger.warn('[ApiKeySettingsHelper] Failed to check if using own API key:', error)
      return false
    }
  }

  /**
   * Disable own API keys (for fallback to proxy)
   */
  async disableOwnApiKeys(): Promise<void> {
    await this.setSetting('deepagent-api-keys-config', false)
  }
}
