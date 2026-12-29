import { Plugin } from '@remixproject/engine'
import { QueryParams } from '@remix-project/remix-lib'
import { Registry } from '@remix-project/remix-lib'
import { isNative } from '../../remixAppManager'

// Settings that must never be sourced from URL parameters.
// A link carrying one of these names could otherwise substitute its own
// token/endpoint and have git, Etherscan, Swarm, etc. use it silently.
// The user's own AI keys: also never handed to a non-native plugin that asks for them by name.
export const SECRET_SETTINGS = new Set([
  'settings/deepagent-openrouter-api-key',
  'settings/deepagent-bedrock-bearer-token',
])

/** True when the plugin currently making a request may not read this setting. */
export function isSecretHiddenFromCaller(name: string, from?: string): boolean {
  return SECRET_SETTINGS.has(name) && !!from && !isNative(from)
}

const URL_PARAM_DENYLIST = new Set([
  ...SECRET_SETTINGS,
  'settings/gist-access-token',
  'settings/github-user-name',
  'settings/github-email',
  'settings/thegraph-access-token',
  'settings/zkverify-api-key',
  'settings/swarm-private-bee-address',
  'etherscan-access-token',
])

const profile = {
  name: 'config',
  displayName: 'Config',
  description: 'Config',
  methods: ['getAppParameter', 'setAppParameter', 'getEnv'],
  events: ['configChanged']
}

export class ConfigPlugin extends Plugin {
  constructor () {
    super(profile)
  }

  getAppParameter (name: string) {
    if (isSecretHiddenFromCaller(name, this.currentRequest?.from)) return undefined
    const config = Registry.getInstance().get('config').api
    if (!URL_PARAM_DENYLIST.has(name)) {
      const queryParams = new QueryParams()
      const params = queryParams.get()
      const urlValue = params[name]
      if (urlValue !== undefined) {
        if (urlValue === 'true') return true
        if (urlValue === 'false') return false
        return urlValue
      }
    }
    const param = config.get(name) || config.get('settings/' + name)
    if (param === 'true') return true
    if (param === 'false') return false
    return param
  }

  setAppParameter (name: string, value: any) {
    const config = Registry.getInstance().get('config').api
    config.set(name, value)
  }

  async getEnv (key: string): Promise<string | undefined> {
    const env: string = await this.call('fileManager', 'readFile', '.env')
    let value
    env.split('\n').forEach((line: string) => {
      const [envKey, envValue] = line.split('=');
      if (envKey === key) {
        value = envValue;
      }
    })
    return value
  }
}
