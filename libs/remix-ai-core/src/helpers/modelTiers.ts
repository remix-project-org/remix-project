/**
 * Model tiering, shared by the chat assistant and the checklist modal.
 *
 * Kept in its own small module rather than in `types/models.ts` so UI packages
 * can import it through a narrow alias without pulling the whole remix-ai-core
 * barrel into their bundle.
 */

import { AIModel, findModel, isAutoModelId, isOpenRouterRouted } from '../types/models'

/**
 * Frontier model lines, grouped by the vendor family they belong to.
 */
export interface FrontierModelFamily {
  family: string
  markers: string[]
}

export const FRONTIER_MODEL_FAMILIES: FrontierModelFamily[] = [
  { family: 'Anthropic', markers: ['sonnet-5']},
  { family: 'OpenAI', markers: ['gpt-5']},
  { family: 'Google', markers: ['gemini-2', 'gemini-3']},
  { family: 'DeepSeek', markers: ['deepseek-v4']},
  { family: 'GLM', markers: ['glm-5']},
  { family: 'Qwen', markers: ['qwen-max', 'qwen3']},
  { family: 'Moonshot', markers: ['kimi-k2']},
  { family: 'MiniMax', markers: ['minimax-m']},
  { family: 'Mistral', markers: ['mistral-large', 'magistral']},
  { family: 'xAI', markers: ['grok-4', 'grok-3']}
]

/** Flat marker list, derived so the families stay the single source of truth. */
export const FRONTIER_MODEL_MARKERS: string[] = FRONTIER_MODEL_FAMILIES.flatMap(entry => entry.markers)

/** Split an id into comparable word tokens: `claude-opus-4.7:beta` -> claude, opus, 4.7, beta. */
function tokenize(slug: string): string[] {
  return slug.split(/[^a-z0-9.]+/).filter(token => token.length > 0)
}

/**
 * Does `slug` name this marker's flagship rather than a cut-down relative?
 */
function matchesMarker(slug: string, marker: string): boolean {
  const normalizedMarker = marker.replace(/[-_.:/]+$/, '')
  if (!normalizedMarker) return false

  const markerTokens = tokenize(normalizedMarker)
  const slugTokens = tokenize(slug)
  if (!markerTokens.length) return false

  const tokenMatches = (markerToken: string, slugToken: string, isLast: boolean): boolean => {
    if (slugToken === undefined) return false
    if (slugToken === markerToken) return true
    if (!isLast || !slugToken.startsWith(markerToken)) return false
    const remainder = slugToken.slice(markerToken.length)
    return /^[0-9.]+$/.test(remainder)
  }

  return slugTokens.some((_, index) =>
    markerTokens.every((token, offset) =>
      tokenMatches(token, slugTokens[index + offset], offset === markerTokens.length - 1)
    )
  )
}

/** Which family a model id belongs to, or null when it is not frontier. */
export function frontierFamilyOf(id: string | undefined | null): string | null {
  if (!id) return null
  // Compare on the slug, so the provider prefix never participates in matching.
  const slug = id.toLowerCase().split('/').pop() || ''
  const match = FRONTIER_MODEL_FAMILIES.find(entry => entry.markers.some(marker => matchesMarker(slug, marker)))
  return match ? match.family : null
}

export function isFrontierModelId(id: string | undefined | null): boolean {
  return frontierFamilyOf(id) !== null
}

/**
 * Premium-tier model identifiers: models that consume significantly more
 * credits per request (Anthropic Opus/Fable, OpenAI GPT-5/o-series, etc.).
 * Mini variants are always excluded.
 */
const HIGH_COST_TOKEN_MARKERS = ['opus', 'fable']
// Slug-level substrings that identify an expensive model family regardless
// of version suffix (e.g. "gpt-5.1", "gpt-5.6-luna:batch", "gpt5-turbo").
const HIGH_COST_SLUG_SUBSTRINGS = ['gpt-5', 'gpt5']

export function isHighCostModelId(id: string | undefined | null): boolean {
  if (!id) return false
  // Strip provider prefix (e.g. "openai/") — keep variant suffix for matching.
  const slug = id.toLowerCase().split('/').pop() || ''
  const tokens = slug.split(/[^a-z0-9]+/).filter(t => t.length > 0)
  // Mini variants are never high-cost regardless of the base name.
  if (tokens.includes('mini')) return false
  // Named families matched at the token level: opus, fable, …
  if (HIGH_COST_TOKEN_MARKERS.some(marker => tokens.includes(marker))) return true
  // GPT-5 family matched as a slug substring (gpt-5.1, gpt-5.6-luna:batch, …).
  if (HIGH_COST_SLUG_SUBSTRINGS.some(sub => slug.includes(sub))) return true
  // OpenAI o-series full models: any token that is exactly "o" + digits.
  if (tokens.some(t => /^o\d+$/.test(t))) return true
  return false
}

/**
 * Did a model other than the selected one serve the request?
 */
export function isSubstituteModel(selectedId: string | undefined | null, servedId: string | undefined | null): boolean {
  if (!selectedId || !servedId) return false
  const slug = (id: string) => (id.toLowerCase().split('/').pop() || '').split(':')[0]
  const selected = slug(selectedId)
  const served = slug(servedId)
  if (!selected || !served || selected === served) return false
  if (served.startsWith(`${selected}-`) || served.startsWith(`${selected}.`)) return false
  if (!selected.endsWith('-latest')) return true
  // A `-latest` alias is served by a versioned model of its family, and vendors
  // put the version anywhere: deepseek-flash-latest → deepseek-v4.1-flash-1017.
  // So every family word must appear, plus at least one version word.
  const vendor = (id: string) => {
    const parts = id.toLowerCase().replace(/^~/, '').split('/')
    return parts.length > 1 ? parts[0] : null
  }
  const selectedVendor = vendor(selectedId)
  const servedVendor = vendor(servedId)
  if (selectedVendor && servedVendor && selectedVendor !== servedVendor) return true
  const family = selected.slice(0, -'-latest'.length).split('-')
  const servedWords = served.split('-')
  return !(family.every(word => servedWords.includes(word)) && servedWords.some(word => /\d/.test(word)))
}

/**
 * Fisher-Yates with an injectable source of randomness.
 */
function shuffled<T>(items: T[], random: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const swap = out[i]
    out[i] = out[j]
    out[j] = swap
  }
  return out
}

/**
 * The frontier models a user can actually pick right now.
 */
export function selectFrontierModels(
  models: AIModel[] | undefined,
  limit = 8,
  random: () => number = Math.random
): AIModel[] {
  if (!Array.isArray(models)) return []
  const eligible = models
    .filter(model => !!model && model.available !== false)
    // OpenRouter only: Bedrock is BYOK-only and Ollama is a local route, so
    // neither is something we can switch a user onto for an audit.
    .filter(model => isOpenRouterRouted(model))
    .filter(model => !isAutoModelId(model.id))
    .filter(model => isFrontierModelId(model.id))

  const byFamily = new Map<string, AIModel[]>()
  eligible.forEach(model => {
    const family = frontierFamilyOf(model.id) as string
    if (!byFamily.has(family)) byFamily.set(family, [])
    byFamily.get(family).push(model)
  })

  // Shuffle each family once, so a second round still cannot repeat a model.
  byFamily.forEach((entries, family) => byFamily.set(family, shuffled(entries, random)))

  // Families in catalogue order, so an unknown-but-frontier family still gets a turn.
  const order = [
    ...FRONTIER_MODEL_FAMILIES.map(entry => entry.family).filter(family => byFamily.has(family)),
    ...Array.from(byFamily.keys()).filter(family => !FRONTIER_MODEL_FAMILIES.some(entry => entry.family === family))
  ]

  const picked: AIModel[] = []
  const cap = Math.max(0, limit)
  for (let round = 0; picked.length < cap; round++) {
    let addedThisRound = false
    for (const family of order) {
      if (picked.length >= cap) break
      const candidate = byFamily.get(family)[round]
      if (!candidate) continue
      picked.push(candidate)
      addedThisRound = true
    }
    if (!addedThisRound) break
  }
  return picked
}

/**
 * The frontier models worth offering *instead of* the current one.
 */
export function frontierAlternativesFor(
  currentModelId: string | undefined | null,
  models: AIModel[] | undefined,
  limit = 8,
  random: () => number = Math.random
): AIModel[] {
  if (!isAutoModelId(currentModelId)) return []
  return selectFrontierModels(models, limit, random)
}

export { isAutoModelId }

/**
 * The catalogue entry for the audit's model. `missing` when the catalogue no
 * longer has it (renamed, removed): the caller says so and uses the chat
 * model. `unavailable` carries the reason to show: the backend's outage
 * message, or the plan limit.
 */
export function resolveAuditModel(models: ReadonlyArray<AIModel>, id: string, provider: string):
  { kind: 'model', model: AIModel } | { kind: 'missing' } | { kind: 'unavailable', message: string } {
  const model = findModel(models, id, provider)
  if (!model) return { kind: 'missing' }
  if (model.available !== false) return { kind: 'model', model }
  const name = model.displayName || model.id
  return {
    kind: 'unavailable',
    message: model.reason === 'model_unavailable'
      ? `${name} is unavailable right now: ${model.unavailableMessage}. Pick another model in the audit window.`
      : `${name} is not available on your plan. Pick another model in the audit window.`
  }
}
