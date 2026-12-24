import { remixAILogger } from '../../../helpers/logger'
import { modelCallbacks } from '../../../helpers/modelTelemetry'
import { SDK_MAX_RETRIES } from '../retryTransport'
import { RemixChatOpenRouter } from './remixOpenRouter'
import { openrouterFallbackModels } from './fallbackModels'
import { ProviderAdapter } from './types'

/** OpenRouter needs these to report `usage.cost` and stream reasoning back. */
const OPENROUTER_MODEL_KWARGS = {
  usage: { include: true },
  include_reasoning: true,
  cache_enabled: true
}
const OPENROUTER_PROVIDER_PREFERENCES = { allow_fallbacks: true }

/**
 * Compress the prompt server-side when it would otherwise overflow the model's
 * context window.
 *
 * This matters most in auto mode: `openrouter/auto` picks the model per
 * request, so the client cannot know the window in advance, and a long agent
 * transcript aimed at a small-context model is a hard 400 rather than a
 * degraded answer. The plugin is a no-op when the prompt already fits.
 *
 * Note it compresses the *prompt* only — the output budget still has to fit
 * inside the window on its own, which `resolveModelParams` handles.
 */
const OPENROUTER_PLUGINS = [{ id: 'context-compression' }]

export const openrouterAdapter: ProviderAdapter = {
  id: 'openrouter',
  capabilities: { tools: true, streaming: true, reasoning: true, vision: true, injectableFetch: false },
  async create({ selection, params, userApiKeys, label }) {
    // Remix no longer pays for requests: the user's own key is the only route.
    if (!userApiKeys?.openrouterApiKey) throw new Error('An OpenRouter API key is required. Add one under Settings → RemixAI Assistant.')
    remixAILogger.log(`[ModelFactory] OpenRouter ${selection.modelId} maxTokens=${params.maxOutputTokens}`)

    // Observed Nov 2026: with `models` present, /chat/completions routinely serves a list entry
    // rather than `model`, even when `model` is listed first. Pinned calls opt out.
    const fallbackModels = selection.fallbacks === false ? [] : openrouterFallbackModels(selection)
    remixAILogger.log(`[ModelFactory] OpenRouter fallback chain: ${fallbackModels.join(' → ')}`)

    const common = {
      model: selection.modelId,
      maxTokens: params.maxOutputTokens,
      // The SDK takes no custom fetch, so it carries the retry budget itself.
      maxRetries: SDK_MAX_RETRIES,
      callbacks: modelCallbacks(label),
      plugins: OPENROUTER_PLUGINS,
      provider: selection.hostOrder?.length ? { ...OPENROUTER_PROVIDER_PREFERENCES, order: selection.hostOrder } : OPENROUTER_PROVIDER_PREFERENCES,
      ...(fallbackModels.length > 0 ? { models: fallbackModels } : {}),
      modelKwargs: OPENROUTER_MODEL_KWARGS
    }

    return new RemixChatOpenRouter({
      ...common,
      apiKey: userApiKeys.openrouterApiKey,
      siteUrl: 'app.remix.live'
    })
  }
}
