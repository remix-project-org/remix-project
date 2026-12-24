import { AIModel, findModel, isAutoModelId, modelTransportProvider } from '../../types/models'
import { ModelTransport, ModelSelection } from '../../types/deepagent'
import { remixAILogger } from '../../helpers/logger'

/**
 * How a model must be *driven* — the counterpart to the catalogue's
 * "may this model be used at all".
 *
 * Previously every provider was handed the same `DAPP_MAX_TOKENS` (65536)
 * and `temperature: 0.7`, which over-requests on models that cap output
 * far lower and was dropped entirely on the Bedrock path. These values now
 * come from the backend catalogue (`AIModel.maxOutputTokens` et al), with
 * per-provider fallbacks for older payloads that don't advertise them.
 */
export interface ResolvedModelParams {
  maxOutputTokens: number
  temperature: number
  topP?: number
  contextWindow?: number
  supportsReasoning?: boolean
}

/**
 * Per-provider fallbacks, used ONLY when the backend advertised nothing for
 * the model. Deliberately conservative: over-requesting output tokens is a
 * hard 400 on several providers, while under-requesting merely truncates a
 * response the agent can continue. Once `/permissions` carries
 * `max_output_tokens` these are never consulted.
 *
 * These are provider-level, not model-level — no model ids on the client.
 */
export const PROVIDER_PARAM_DEFAULTS: Record<ModelTransport, ResolvedModelParams> = {
  openrouter: { maxOutputTokens: 32768, temperature: 0.7 },
  bedrock: { maxOutputTokens: 8192, temperature: 0.7 },
  ollama: { maxOutputTokens: 8192, temperature: 0.7 }
}

let catalog: ReadonlyArray<AIModel> = []

export function setModelCatalog(models: ReadonlyArray<AIModel> | null | undefined): void {
  if (!Array.isArray(models)) return
  catalog = models
}

export function getModelCatalog(): ReadonlyArray<AIModel> {
  return catalog
}

/** The catalogue row backing a selection, if the catalogue has loaded. */
export function lookupCatalogEntry(selection: Pick<ModelSelection, 'provider' | 'modelId'>): AIModel | undefined {
  if (!catalog.length) return undefined
  return findModel(catalog, selection.modelId, selection.provider) ?? findModel(catalog, selection.modelId)
}

/**
 * OpenRouter's own limits per model id (its public models list), the reference
 * when the Remix catalogue sends none: the catalogue rows carry no window, and
 * guessing either cut answers short or over-requested on small models.
 */
let openRouterLimits = new Map<string, { contextWindow?: number, maxOutputTokens?: number }>()

const positive = (n: unknown): number | undefined => (typeof n === 'number' && n > 0 ? n : undefined)

export function setOpenRouterLimits(models: ReadonlyArray<{ id?: string, context_length?: number | null, top_provider?: { context_length?: number | null, max_completion_tokens?: number | null } | null }> | null | undefined): void {
  if (!Array.isArray(models)) return
  openRouterLimits = new Map(models.filter(m => typeof m?.id === 'string').map(m => [m.id as string, {
    contextWindow: positive(m.top_provider?.context_length) ?? positive(m.context_length),
    maxOutputTokens: positive(m.top_provider?.max_completion_tokens)
  }]))
}

let openRouterModelsLoad: Promise<any[]> | null = null

/** OpenRouter's public model rows, fetched once (no key needed); a failure is retried on the next call. */
export function loadOpenRouterModels(): Promise<any[]> {
  return (openRouterModelsLoad ??= fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15_000) })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then(body => {
      setOpenRouterLimits(body?.data)
      return Array.isArray(body?.data) ? body.data : []
    })
    .catch(e => {
      openRouterModelsLoad = null
      remixAILogger.warn('[modelParams] could not load OpenRouter models', e)
      return []
    }))
}

/** Loads OpenRouter's limits once; a failure only means the defaults below are used. */
export function syncOpenRouterLimits(): Promise<void> {
  return loadOpenRouterModels().then(() => undefined)
}

export function resolveModelParams(
  selection: ModelSelection,
  requestedMaxTokens?: number,
  entry: AIModel | undefined = lookupCatalogEntry(selection)
): ResolvedModelParams {
  const transport = entry
    ? modelTransportProvider(entry)
    : (selection.routeProvider ?? selection.provider)
  const defaults = PROVIDER_PARAM_DEFAULTS[transport as ModelTransport] ?? PROVIDER_PARAM_DEFAULTS.openrouter

  // Auto names no real model: OpenRouter's numbers for it say nothing about where a request lands.
  const autoRouted = isAutoModelId(selection.modelId)
  const reference = transport === 'openrouter' && !autoRouted ? openRouterLimits.get(selection.modelId) : undefined
  const contextWindow = entry?.contextWindow ?? reference?.contextWindow ?? defaults.contextWindow
  let maxOutputTokens = entry?.maxOutputTokens ?? reference?.maxOutputTokens ?? defaults.maxOutputTokens
  // The model's own output limit, as is; only the caller's ceiling lowers it.
  if (requestedMaxTokens && requestedMaxTokens > 0) {
    maxOutputTokens = Math.min(maxOutputTokens, requestedMaxTokens)
  }

  const resolved: ResolvedModelParams = {
    maxOutputTokens,
    temperature: entry?.temperature ?? defaults.temperature,
    topP: entry?.topP ?? defaults.topP,
    contextWindow,
    supportsReasoning: entry?.supportsReasoning ?? defaults.supportsReasoning
  }

  if (!entry) {
    remixAILogger.log(
      `[modelParams] no catalogue entry for ${selection.provider}:${selection.modelId} — using ${transport} defaults`,
      resolved
    )
  }
  return resolved
}
