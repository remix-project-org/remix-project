'use strict'

import { ICompletions,
  IParams, ChatEntry, AIRequestType, IRemoteModel } from './types/types'
import { ModelType } from './types/constants'
import { InsertionParams, CompletionParams, GenerationParams, AssistantParams, AIModel, ANONYMOUS_FALLBACK_MODELS, ANONYMOUS_PLACEHOLDER_MODEL, OLLAMA_MODEL, getModelById, parseAIModelsFromPermissions, modelKey, parseModelKey, findModel, BEDROCK_API_KEY_SETTING, OPENROUTER_API_KEY_SETTING, BYOK_API_KEY_SETTINGS, isBedrockModel, applyBedrockByokPolicy, applyByokKeyPolicy, modelTransportProvider, byokKeyState, modelSupportsVision, ollamaModelSupportsVision, parseOpenRouterModels, FREE_ROUTER_MODEL_ID } from './types/models'
import { buildChatPrompt } from './prompts/promptBuilder'
import { RemoteInferencer } from './inferencers/remote/remoteInference'
import { OllamaInferencer } from './inferencers/local/ollamaInferencer'
import { MCPInferencer } from './inferencers/mcp/mcpInferencer'
import { DeepAgentInferencer } from './inferencers/deepagent/DeepAgentInferencer'
import { RemixMCPServer, createRemixMCPServer, ContractSkeletonExtractor } from './remix-mcp-server'
import { isOllamaAvailable, getBestAvailableModel, listModels, discoverOllamaHost, resetOllamaHostOnSettingsChange, getModelCapabilities, modelSupportsTools, modelSupportsThinking, listToolCapableModels } from './inferencers/local/ollama'
import { FIMModelManager, FIMModelConfig, FIM_MODEL_CONFIGS } from './inferencers/local/fimModelConfig'
import { ChatHistory } from './prompts/chat'
import { ChatCommandParser } from './helpers/chatCommandParser'
import { mcpDefaultServersConfig, mcpBasicServersConfig, mcpWebSearchServersConfig } from './config/mcpDefaultServers'
import { ChatHistoryStorageManager } from './storage/storageManager'
import { IndexedDBChatHistoryBackend } from './storage/indexedDBBackend'
import { WeightedToolSelector, IChatMessage } from './services/weightedToolSelector'
import { remixAILogger, setRemixAILoggingEnabled, isRemixAILoggingEnabled } from './helpers/logger'
import { generateStructured } from './helpers/structuredOutput'
import { enumerateSelectableChecklistPaths, collectChecklistLeaves, isChecklistLeaf, buildAuditTaxonomy, renderTaxonomyBlock, parseLooseJson, normalizeChecklistPath, filterAuditMatches, AUDIT_MAX_MATCHES } from './helpers/auditTaxonomy'
import { buildAuditMatchSchema, buildAuditMatchPrompt, trimSkeleton } from './helpers/auditMatchSchema'
import { modelSupportsCodeGeneration, modelSupportsToolCalling, isAutoModelId, isCheapModel, modelVendor, MODEL_SECTIONS } from './types/models'
import { SecurityCheckSchema, GeneratedFileSchema, GeneratedProjectSchema, WorkspaceEditSchema } from './types/schemas'
export {
  ChatCommandParser,
  ModelType, ICompletions, IParams, IRemoteModel, buildChatPrompt,
  RemoteInferencer, OllamaInferencer, MCPInferencer, DeepAgentInferencer, RemixMCPServer, isOllamaAvailable, getBestAvailableModel, listModels, discoverOllamaHost,
  getModelCapabilities, modelSupportsTools, modelSupportsThinking, listToolCapableModels,
  FIMModelManager, FIMModelConfig, FIM_MODEL_CONFIGS, createRemixMCPServer,
  InsertionParams, CompletionParams, GenerationParams, AssistantParams,
  ChatEntry, AIRequestType, ChatHistory, resetOllamaHostOnSettingsChange,
  mcpDefaultServersConfig, mcpBasicServersConfig, mcpWebSearchServersConfig,
  AIModel, ANONYMOUS_FALLBACK_MODELS, ANONYMOUS_PLACEHOLDER_MODEL, OLLAMA_MODEL, getModelById, parseAIModelsFromPermissions, modelKey, parseModelKey, findModel, BEDROCK_API_KEY_SETTING, OPENROUTER_API_KEY_SETTING, BYOK_API_KEY_SETTINGS, isBedrockModel, applyBedrockByokPolicy, applyByokKeyPolicy, modelTransportProvider, byokKeyState, modelSupportsVision, ollamaModelSupportsVision, parseOpenRouterModels, FREE_ROUTER_MODEL_ID,
  ChatHistoryStorageManager, IndexedDBChatHistoryBackend,
  WeightedToolSelector, IChatMessage,
  remixAILogger, setRemixAILoggingEnabled, isRemixAILoggingEnabled,
  generateStructured, SecurityCheckSchema, GeneratedFileSchema, GeneratedProjectSchema, WorkspaceEditSchema,
  enumerateSelectableChecklistPaths, collectChecklistLeaves, isChecklistLeaf, buildAuditTaxonomy,
  renderTaxonomyBlock, parseLooseJson, normalizeChecklistPath, filterAuditMatches, AUDIT_MAX_MATCHES,
  buildAuditMatchSchema, buildAuditMatchPrompt, trimSkeleton, ContractSkeletonExtractor,
  modelSupportsCodeGeneration, modelSupportsToolCalling, isAutoModelId, isCheapModel, modelVendor, MODEL_SECTIONS
}

// The user's bearer header for calls to Remix-hosted services (AI proxy, MCP gateway).
export { getRemixAuthHeader } from './inferencers/auth'

export type { AuditChecklistNode, AuditTaxonomyEntry, AuditMatch, AuditMatchConfidence, AuditMatchContract, AuditMatchRequest, AuditMatchResult } from './helpers/auditTaxonomy'
export type { ByokKeyState, ModelSection } from './types/models'
export * from './types/types'
export * from './types/mcp'
export * from './helpers/streamHandler'
export * from './helpers/apiKeyValidator'
export * from './helpers/logger'
export * from './helpers/modelTelemetry'
export { getDriftStats, resetDriftStats, getBaselines, isModelDegraded } from './helpers/driftMonitor'
export type { DriftStats, ModelBaseline } from './helpers/driftMonitor'
export { getDriftMode, DRIFT_MODE_STORAGE_KEY } from './helpers/driftActions'
export type { DriftMode } from './helpers/driftActions'
export * from './helpers/conversationTitle'
export * from './helpers/checklistAudit'
export { isProviderRefusal } from './inferencers/deepagent/ApiErrorHandler'
export * from './helpers/multimodal'
export * from './helpers/domCapture'
export * from './agents/codeExplainAgent'
export * from './agents/completionAgent'
export * from './agents/securityAgent'
export * from './agents/lightSecurityCheck'
export * from './agents/contractAgent'
export * from './agents/workspaceAgent'
export * from './storage'
export * from './state/assistant-machine'
export * from './state/ai-error'
export * from './inferencers/deepagent'
export { onDeepAgentApiKeysChanged, onApiKeysChange } from './inferencers/deepagent/deepAgentSettingsEvents'
export * from './types/deepagent'
export * from './types/humanInTheLoop'
export * from './remix-mcp-server/prompts/quickDappTheGraphPrompts'
export * from './remix-mcp-server/prompts/quickDappZkPrompts'
export { fetchAndSimplifyFigmaDesign } from './remix-mcp-server/handlers/DAppGeneratorHandler'
export { runSlitherScan } from './remix-mcp-server/handlers/CodeAnalysisHandler'
export type { FigmaDesignResult, FigmaDesignSuccess } from './remix-mcp-server/handlers/DAppGeneratorHandler'
export * from './remix-mcp-server/prompts/quickDappNoirPrompts'
export * from './helpers/maintenance'
