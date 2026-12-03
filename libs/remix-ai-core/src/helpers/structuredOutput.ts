import { z } from 'zod'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { BaseMessage, HumanMessage } from '@langchain/core/messages'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import { remixAILogger } from './logger'
import { parseLooseJson } from './auditTaxonomy'

/**
 * Models that answered a forced tool call (`tool_choice` 'tool'/'any') with a
 * 400, e.g. Claude Sonnet 5.5: every provider OpenRouter tried refused it.
 */
const rejectsForcedToolChoice = new Set<string>()

function modelKey(model: BaseChatModel): string {
  const m = model as any
  return String(m.model ?? m.modelName ?? m.modelId ?? '')
}

function httpStatus(error: any): number | undefined {
  const status = error?.status ?? error?.response?.status
  return typeof status === 'number' ? status : undefined
}

/** OpenRouter's message is just "Provider returned error"; the reason is in `error.metadata.raw`. */
function isForcedToolChoiceRejection(error: any): boolean {
  let text = String(error?.message ?? '')
  try {
    text += JSON.stringify(error?.error ?? error?.response?.data ?? '')
  } catch { /* circular: the message alone */ }
  return /tool_choice/i.test(text) && /not supported/i.test(text)
}

/** Structured output without tool calling: the schema goes in the prompt and the reply is parsed as JSON. */
async function invokeForJsonText(model: BaseChatModel, schema: z.ZodType<any>, messages: BaseMessage[], name: string): Promise<unknown> {
  const jsonSchema = JSON.stringify(toJsonSchema(schema as any))
  const reply = await model.invoke([
    ...messages,
    new HumanMessage(`Reply with ONLY a JSON object for "${name}" that matches this JSON schema. No prose, no markdown fences.\n${jsonSchema}`)
  ])
  const text = typeof reply.content === 'string'
    ? reply.content
    : reply.content.map((part: any) => (part?.type === 'text' ? part.text : '')).join('')
  const parsed = parseLooseJson(text)
  if (parsed === null) throw new Error('The reply was not valid JSON')
  return parsed
}

export type StructuredMethod = 'functionCalling' | 'jsonSchema' | 'jsonMode'

export interface StructuredOutputOptions {
  /** Tool/schema name surfaced to the provider. */
  name?: string
  /**
   * Enforcement mechanism. 'functionCalling' (default) works across all
   * providers Remix uses; 'jsonSchema' enables strict json-schema mode on
   * OpenAI/Anthropic.
   */
  method?: StructuredMethod
  /** How many repair re-prompts to attempt on validation failure (default 1). */
  maxRepairs?: number
}

/**
 * Generate schema-constrained output from a LangChain chat model.
 *
 * Uses `model.withStructuredOutput(schema)` — the provider constrains the model
 * (via tool-calling or json-schema) to the shape, and LangChain parses it. If
 * parsing/validation still fails, we run a bounded repair loop: re-invoke with
 * the validation error appended, asking for a value that matches the schema.
 * This mirrors the single-retry philosophy already used for tool-input schema
 * mismatches in `DeepAgentInferencer` (see its runAgent retry).
 *
 * Throws the last validation error if every attempt fails — callers decide how
 * to surface that (fallback message, retry, etc.).
 */
export async function generateStructured<T>(
  model: BaseChatModel,
  schema: z.ZodType<T>,
  messages: BaseMessage[],
  opts: StructuredOutputOptions = {}
): Promise<T> {
  const { name = 'extract', method, maxRepairs = 1 } = opts

  // Cast: withStructuredOutput's overloads are picky about zod version generics;
  // the runtime behaviour is identical.
  const structured = (model as any).withStructuredOutput(schema, {
    name,
    ...(method ? { method } : {})
  })

  const runningMessages: BaseMessage[] = [...messages]
  let lastError: unknown
  const key = modelKey(model)
  let asText = !!key && rejectsForcedToolChoice.has(key)

  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    try {
      const raw = asText ? await invokeForJsonText(model, schema, runningMessages, name) : await structured.invoke(runningMessages)
      // Double-validate: some providers return loosely-typed objects.
      return schema.parse(raw)
    } catch (error: any) {
      lastError = error
      if (!asText && isForcedToolChoiceRejection(error)) {
        // Not a repair: the same request in a form the model accepts.
        remixAILogger.warn(`[structuredOutput] "${name}": the model refuses a forced tool call, asking for JSON text instead`)
        if (key) rejectsForcedToolChoice.add(key)
        asText = true
        attempt--
        continue
      }
      // A provider error (4xx/5xx) is not fixed by re-prompting.
      if (attempt === maxRepairs || httpStatus(error)) break
      const detail = error?.message ? String(error.message) : String(error)
      remixAILogger.warn(`[structuredOutput] "${name}" attempt ${attempt + 1} failed, repairing:`, detail)
      runningMessages.push(
        new HumanMessage(
          `Your previous response did not match the required schema (${detail}). ` +
          'Reply again with ONLY a value that strictly matches the schema — no prose, no markdown fences.'
        )
      )
    }
  }

  remixAILogger.error(`[structuredOutput] "${name}" failed after ${maxRepairs + 1} attempt(s)`, lastError)
  throw lastError
}
