import { ModelSelection } from '../../../types/deepagent'
import { AIModel, isAutoModelId, modelTransportProvider } from '../../../types/models'
import { getModelCatalog } from '../modelParams'
import { isHighCostModelId } from '../../../helpers/modelTiers'

export const OPENROUTER_BACKSTOP_MODELS = [
  '~z-ai/glm-latest',
  // not ~deepseek/deepseek-v4-flash-latest: that alias still serves V4 Flash 0423
  '~deepseek/deepseek-flash-latest'
]

/** Entries in the `models` array: the nearest sibling, then the two backstops. */
const MAX_FALLBACK_MODELS = 3

/** Small/cheap-tier naming, matched on the OpenRouter slug. */
const FAST_TIER_PATTERN = /flash|mini|lite|air|turbo|small|haiku|nano/i

/**
 * `z-ai/glm-5.3` → `z-ai`, `~anthropic/claude-sonnet-latest` → `anthropic`.
 * Slugless ids (Bedrock, ollama) have no vendor.
 */
function vendorOf(modelId: string): string | undefined {
  const id = modelId.startsWith('~') ? modelId.slice(1) : modelId
  const slashAt = id.indexOf('/')
  return slashAt > 0 ? id.slice(0, slashAt).toLowerCase() : undefined
}

function isFastTier(modelId: string): boolean {
  return FAST_TIER_PATTERN.test(modelId)
}

function sharedCapabilities(a: AIModel, b: AIModel): number {
  const theirs = new Set(b.capabilities.map(c => c.toLowerCase()))
  return a.capabilities.reduce((n, c) => n + (theirs.has(c.toLowerCase()) ? 1 : 0), 0)
}

/**
 * How well `candidate` stands in for `target`. Only the ordering matters — the
 * weights say which likenesses we are least willing to trade away:
 */
function similarity(target: AIModel, candidate: AIModel): number {
  let score = 0

  const targetVendor = vendorOf(target.id)
  if (targetVendor && targetVendor === vendorOf(candidate.id)) score += 4
  if (isFastTier(target.id) === isFastTier(candidate.id)) score += 3
  if (target.category === candidate.category) score += 2
  if (target.supportsReasoning !== undefined && target.supportsReasoning === candidate.supportsReasoning) score += 1
  score += Math.min(sharedCapabilities(target, candidate), 2)

  const want = target.contextWindow
  const have = candidate.contextWindow
  if (want && have) {
    if (have >= want) score += 2
    else if (have >= want / 2) score += 1
    else score -= 2
  }

  return score
}

/** `openrouter/…` is OpenRouter's namespace for its meta-models, all routers. */
function isOpenRouterRouterId(modelId: string): boolean {
  return modelId.toLowerCase().startsWith('openrouter/')
}

/**
 * Whether a catalogue row can serve as an OpenRouter fallback at all. The
 */
function isRoutableFallback(candidate: AIModel, targetId: string): boolean {
  if (candidate.id === targetId) return false
  if (modelTransportProvider(candidate) !== 'openrouter') return false
  // OpenRouter's own routers (`auto`, `auto-beta`, `free`, `fusion`, …) never
  // go in the list: nesting one is circular, and under `auto-beta` it is a
  // hard 400 — "The decisions router cannot be combined with another router
  // model". Plain models and `~…-latest` aliases are accepted.
  if (isAutoModelId(candidate.id) || isOpenRouterRouterId(candidate.id)) return false
  // Gated or key-hungry rows fail the same way for this user as the model we
  // are falling back *from*, so they buy nothing.
  if (candidate.available === false) return false
  if (candidate.requireAPIKey) return false
  if (isHighCostModelId(candidate.id)) return false
  return true
}

/**
 * The OpenRouter `models` list for a selection. The picked model is NOT in
 * here — it travels in the `model` field and stays the primary; this array is
 * only the sequence OpenRouter walks when that one cannot be served.
 *
 * A concrete pick only falls back within its own vendor. With a `models` list
 * present OpenRouter often serves a list entry instead of `model`, so the
 * cross-vendor backstops meant every Claude pick was answered by GLM. Auto has
 * no vendor of its own and keeps its closest models plus the backstops.
 */
export function openrouterFallbackModels(
  selection: Pick<ModelSelection, 'provider' | 'modelId'>,
  catalog: ReadonlyArray<AIModel> = getModelCatalog()
): string[] {
  const isAuto = isAutoModelId(selection.modelId) || isOpenRouterRouterId(selection.modelId)
  const vendor = vendorOf(selection.modelId)
  const sameVendor = (id: string) => isAuto || (!!vendor && vendorOf(id) === vendor)
  // Dropped when the user picked a backstop itself, which frees a slot for one
  // more sibling rather than shortening the chain.
  const backstops = OPENROUTER_BACKSTOP_MODELS.filter(id => id !== selection.modelId && sameVendor(id))
  const target = catalog.find(m => m.id === selection.modelId)
  // A free pick must never fall through to a paid model on the user's own key, nor a paid pick to a free one (rate-limited, may not serve tools).
  if (target?.free) return []

  const similar = target
    ? catalog
      .filter(candidate => !candidate.free && isRoutableFallback(candidate, target.id) && sameVendor(candidate.id))
      .map(candidate => ({ id: candidate.id, score: similarity(target, candidate), sortOrder: candidate.sortOrder }))
      // Ties break on the backend's own ordering hint, which already ranks by
      // how much we want a model used.
      .sort((a, b) => b.score - a.score || a.sortOrder - b.sortOrder)
      .filter(entry => !backstops.includes(entry.id))
      .slice(0, MAX_FALLBACK_MODELS - backstops.length)
      .map(entry => entry.id)
    : []

  return [...similar, ...backstops]
}
