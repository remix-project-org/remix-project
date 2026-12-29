/**
 * Maintenance mode: Remix stops paying for AI, so every request runs on the user's own
 * OpenRouter key. The backend switches it with `system.maintenance_mode` (app config); a link can
 * also turn it on with `?maintenance=true`, never off.
 */
export const MAINTENANCE_CONFIG_KEY = 'system.maintenance_mode'

let maintenance = false

export function isMaintenanceMode(): boolean {
  return maintenance
}

export function setMaintenanceMode(on: boolean): void {
  maintenance = !!on
}

/** The app config as the backend sends it: an object, or a list of `{ key, value }` entries. */
export function maintenanceFromConfig(config: unknown): boolean {
  if (Array.isArray(config)) return config.some((e: any) => e?.key === MAINTENANCE_CONFIG_KEY && e?.value === true)
  return (config as any)?.[MAINTENANCE_CONFIG_KEY] === true
}

/** Forces the flag on in a config; a falsy `forced` returns the config untouched. */
export function withMaintenanceOverride<T>(config: T, forced: boolean): T {
  if (!forced) return config
  if (Array.isArray(config)) {
    return [...config.filter((e: any) => e?.key !== MAINTENANCE_CONFIG_KEY), { key: MAINTENANCE_CONFIG_KEY, value: true }] as unknown as T
  }
  return { ...(config as object), [MAINTENANCE_CONFIG_KEY]: true } as T
}

const OVERRIDE_STORAGE_KEY = 'remix_maintenance_override'

/** `?maintenance=true` turns it on for this tab session; the session remembers it. A link never turns it off. */
export function maintenanceOverrideFromUrl(param: unknown, storage?: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  try {
    if (param === 'true' || param === true) {
      storage?.setItem(OVERRIDE_STORAGE_KEY, 'true')
      return true
    }
    return storage?.getItem(OVERRIDE_STORAGE_KEY) === 'true'
  } catch {
    return param === 'true' || param === true
  }
}

const LAST_KNOWN_STORAGE_KEY = 'remix_maintenance_last'

/** What the backend last said, so a slow or failed config load does not turn Remix-paid AI back on. */
export function rememberMaintenance(on: boolean, storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): void {
  try {
    if (on) storage?.setItem(LAST_KNOWN_STORAGE_KEY, 'true')
    else storage?.removeItem(LAST_KNOWN_STORAGE_KEY)
  } catch { /* storage unavailable: the next config load decides */ }
}

export function lastKnownMaintenance(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    return storage?.getItem(LAST_KNOWN_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}
