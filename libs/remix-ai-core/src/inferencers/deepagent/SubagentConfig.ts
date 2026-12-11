import { SubAgent, CompiledSubAgent, createDeepAgent } from 'deepagents'
import type { DynamicStructuredTool } from '@langchain/core/tools'
import type { AgentMiddleware } from 'langchain'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import {
  FRONTEND_SPECIALIST_SUBAGENT_PROMPT,
  ETHERSCAN_SUBAGENT_PROMPT,
  THEGRAPH_SUBAGENT_PROMPT,
  ALCHEMY_SUBAGENT_PROMPT,
  GAS_OPTIMIZER_SUBAGENT_PROMPT,
  COMPREHENSIVE_AUDITOR_SUBAGENT_PROMPT,
  CONVERSION_UTILITIES_SUBAGENT_PROMPT,
  DEBUG_SPECIALIST_SUBAGENT_PROMPT,
  WEB_SEARCH_SUBAGENT_PROMPT,
  CIRCLE_SUBAGENT_PROMPT,
  QUICKDAPP_SPECIALIST_SUBAGENT_PROMPT,
  CONTRACT_RUNNER_PROMPT,
  CONTRACT_COMPILER_PROMPT,
  CONTRACT_CLASSIFIER_PROMPT,
  REMIX_VISION_SUBAGENT_PROMPT,
  SOLIDITY_CODE_GENERATION_PROMPT
} from './prompts/system/lightPrompts'
import {
  getBasicFileToolsForGasOptimizer,
  getDebugToolsForDebugSpecialist,
  getSolidityToolsForSolidityEngineer,
  getWebSearchToolsForWebSearchSpecialist,
  getConversionToolsForConversionSpecialist,
  getEtherscanToolsForEtherscanSpecialist,
  getAlchemyToolsForAlchemySpecialist,
  getTheGraphToolsForTheGraphSpecialist,
  getCircleToolsForCircleSpecialist,
  getFileOperationTools,
  getFileOperationToolsForAuditor,
  getToolForClassifierSpecialist,
  getQuickDappToolsForQuickDappSpecialist,
  getToolForSolidityCompiler,
  getToolsForDeployer,
  getSecurityToolsForSecurityAuditor,
  getUIToolsForVisionSpecialist
} from './helpers/subagentToolFilters'
import { Features } from '@remix-api'
import { remixAILogger } from '../../helpers/logger'
import { RemixVisionMiddleware } from './visionMiddleware'
import { RemixTurnAttachmentsMiddleware } from './turnAttachments'

export interface SubagentConfigItem {
  name: string
  systemPrompt: string
  model: BaseChatModel
  tools: DynamicStructuredTool[]
  backend?: any
  description?: string | undefined
}

export async function buildSubagentConfigs(
  tools: DynamicStructuredTool[],
  model: BaseChatModel,
  filesystemBackend: any,
  /** Fresh per subagent: the drift monitor keeps per-agent loop state. */
  createMonitorMiddleware: () => AgentMiddleware[] = () => [],
): Promise<(SubAgent | CompiledSubAgent)[]> {
  // Check permissions
  const plugin = filesystemBackend.plugin
  const hasFeature = async (feature: string): Promise<boolean> => {
    try {
      return !!(await plugin.call('assistantState', 'hasFeature', feature))
    } catch {
      return false
    }
  }

  const hasAuditorPermission = await hasFeature(Features.AI_AUDITOR)
  const hasTheGraphPermission = await hasFeature(Features.MCP_THEGRAPH)
  const hasEtherscanPermission = await hasFeature(Features.MCP_ETHERSCAN)
  const hasAlchemyPermission = await hasFeature(Features.MCP_ALCHEMY)
  const hasWebSearchPermission = await hasFeature(Features.MCP_WEB_SEARCH)
  const hasCirclePermission = await hasFeature(Features.MCP_CIRCLE)
  const hasOZpermission = await hasFeature(Features.MCP_OPENZEPPELIN)
  const hasQuickdappPermission = await hasFeature(Features.DAPP_QUICKDAPP)

  const etherscanTools = getEtherscanToolsForEtherscanSpecialist(tools)
  const theGraphTools = getTheGraphToolsForTheGraphSpecialist(tools)
  const alchemyTools = getAlchemyToolsForAlchemySpecialist(tools)
  const circleTools = getCircleToolsForCircleSpecialist(tools)
  const basicFileTools = getBasicFileToolsForGasOptimizer(tools)
  const fileOperationTools = getFileOperationTools(tools)
  const renderUiTools = tools.filter(tool => tool.name === 'render_ui')
  const securityTools = [...getSecurityToolsForSecurityAuditor(tools), ...getFileOperationToolsForAuditor(tools), ...renderUiTools]
  const debugTools = getDebugToolsForDebugSpecialist(tools)
  const solidityTools = [...getSolidityToolsForSolidityEngineer(tools), ...fileOperationTools]
  const webSearchTools = getWebSearchToolsForWebSearchSpecialist(tools)
  const conversionTools = getConversionToolsForConversionSpecialist(tools)
  const classifierTools = getToolForClassifierSpecialist(tools)
  const quickDappTools = getQuickDappToolsForQuickDappSpecialist(tools)
  const solidityCompilerTools = getToolForSolidityCompiler(tools)
  const deployerTools = getToolsForDeployer(tools)
  const uiTools = getUIToolsForVisionSpecialist(tools)

  const modelAny = model as any
  const agents: (SubAgent | CompiledSubAgent)[] = [
    // Always available
    {
      name: 'Solidity_Compiler',
      systemPrompt: CONTRACT_COMPILER_PROMPT,
      model,
      tools: solidityCompilerTools,
      description: CONTRACT_COMPILER_PROMPT
    },
    {
      name: 'Contract_Runner',
      systemPrompt: CONTRACT_RUNNER_PROMPT,
      model,
      tools: deployerTools,
      description: CONTRACT_RUNNER_PROMPT
    },

    {
      name: 'Debug_Specialist',
      systemPrompt: DEBUG_SPECIALIST_SUBAGENT_PROMPT,
      model: modelAny,
      tools: debugTools,
      description: 'Specializes in debugging and troubleshooting smart contract issues.'
    },
    {
      name: 'Conversion_Utilities_Specialist',
      systemPrompt: CONVERSION_UTILITIES_SUBAGENT_PROMPT,
      model: modelAny,
      tools: conversionTools,
      description: 'Specializes in providing conversion utilities for various data formats.'
    }
  ]

  // The UI tools only work in a browser/desktop document, so the subagent is
  // only offered where they were actually registered. Announcing it in a
  // headless context would invite the main agent to delegate into a dead end.
  if (uiTools.length > 0) {
    agents.push({
      name: 'Remix_Vision',
      systemPrompt: REMIX_VISION_SUBAGENT_PROMPT,
      model,
      tools: uiTools,
      description: 'Sees and operates the Remix IDE interface. Delegate here for anything about what is on the user\'s screen — "what am I looking at", "why is this panel showing an error", "where do I find X", reading a rendered view — for putting a file on screen ("open X", "show me X", "take me to X"), and for driving the UI directly (clicking a button, filling a field, switching panels). The only agent that can change what the user sees; no other agent can see or touch the interface.'
    })
  }

  // dapp:quickdapp permission required
  if (hasQuickdappPermission) {
    agents.push({
      name: 'QuickDapp_Specialist',
      systemPrompt: QUICKDAPP_SPECIALIST_SUBAGENT_PROMPT,
      model,
      tools: quickDappTools,
      description: 'Used for all QuickDapp/DApp frontend generation and update requests. Direct chat DApp updates must be delegated here so list_dapps/update_dapp are used instead of current-workspace file inspection. STATELESS: this specialist has NO memory of any earlier call to it, even earlier in the same conversation. When delegating a user\'s reply to setup questions this specialist previously asked (e.g. Location/DApp Description/Design answers for a ZK or Noir circuit dapp), your description MUST re-include the full original request verbatim - including any *_CONTEXT_JSON block (ZK_CONTEXT_JSON, NOIR_CONTEXT_JSON, etc.) and circuit/contract identifiers - plus the user\'s new reply. Never pass just the user\'s latest short reply on its own; that erases the circuit/dapp identity and produces a generic, unrelated dapp.'
    })
  }

  // ai:auditor permission required
  if (hasAuditorPermission) {
    agents.push(
      {
        name: 'Gas_Optimizer',
        systemPrompt: GAS_OPTIMIZER_SUBAGENT_PROMPT,
        model,
        tools: basicFileTools,
        description: 'Specializes in optimizing gas usage in smart contracts.',
        skills: ['/skills/solidity-gas-optimization']
      },
      {
        name: 'Contract_Classifier',
        systemPrompt: CONTRACT_CLASSIFIER_PROMPT,
        model,
        tools: classifierTools,
        description: 'Specializes in analyzing and classifying smart contract features and architectural patterns for targeted analysis.'
      },
      {
        systemPrompt: COMPREHENSIVE_AUDITOR_SUBAGENT_PROMPT,
        model,
        tools: securityTools,
        name: 'Comprehensive_Auditor',
        description: 'Used for ALL security audit and contract review requests — any ask to audit a contract, review it against checklists, or produce an audit report MUST be delegated here, never done directly. It is the only agent that can start the audit harness (start_checklist_audit), which runs every checklist pass and writes the reports; an audit done without it is not verified. If the contract is not compiled, have it compiled first, then delegate again. STATELESS: it has no memory of earlier calls, so your description must carry CONTRACT, FILE and RUN (when continuing a run) verbatim, plus the audience name when the user asks for a rewrite. An audience rewrite is also its job — never produce or decline that file yourself, and never report on it from a directory listing: delegate and let it write summary_<slug>.md.',
      }
    )
  }

  if (hasWebSearchPermission) {
    agents.push(
      {
        name: 'Web_Search_Specialist',
        systemPrompt: WEB_SEARCH_SUBAGENT_PROMPT,
        model,
        tools: webSearchTools,
        description: 'Specializes in searching and retrieving information from web sources.'
      }
    )
  }

  if (hasCirclePermission) {
    agents.push({
      name: 'Circle_Specialist',
      systemPrompt: CIRCLE_SUBAGENT_PROMPT,
      model,
      tools: circleTools,
      description: 'Specializes in Circle product documentation, APIs, and development resources.'
    })
  }

  if (hasEtherscanPermission) {
    agents.push(
      {
        name: 'Etherscan_Specialist',
        systemPrompt: ETHERSCAN_SUBAGENT_PROMPT,
        model,
        tools: etherscanTools,
        description: 'Specializes in analyzing and retrieving data from the Etherscan blockchain explorer.'
      }
    )
  }

  if (hasTheGraphPermission) {
    agents.push(
      {
        name: 'TheGraph_Specialist',
        systemPrompt: THEGRAPH_SUBAGENT_PROMPT,
        model,
        tools: theGraphTools,
        description: 'Specializes in analyzing and retrieving data from TheGraph decentralized query protocol.'
      }
    )
  }

  if (hasAlchemyPermission) {
    agents.push(
      {
        name: 'Alchemy_Specialist',
        systemPrompt: ALCHEMY_SUBAGENT_PROMPT,
        model,
        tools: alchemyTools,
        description: 'Specializes in analyzing and retrieving data from the Alchemy blockchain infrastructure.'
      }
    )
  }
  if (hasOZpermission) {
    agents.push(
      {
        name: 'Advanced_Solidity_Developer',
        systemPrompt: SOLIDITY_CODE_GENERATION_PROMPT,
        model,
        tools: solidityTools,
        description: 'Specializes in writing solidity code using openzeppelin libraries. Always pass the current solidity configuration to this subagent. When asked to generate solidity code, always start with the Advanced_Solidity_Developer subagent.'
      }
    )
  }

  // deepagents gives a custom subagent only its own middleware, never the main
  // agent's. Without these a subagent sees neither the user's attachments nor
  // the screenshots it takes itself (those arrive as markers in tool results).
  const multimodalMiddleware = [new RemixTurnAttachmentsMiddleware(), new RemixVisionMiddleware()]
  for (const agent of agents) {
    if ('runnable' in agent) continue
    agent.middleware = [...(agent.middleware ?? []), ...multimodalMiddleware, ...createMonitorMiddleware()]
  }

  remixAILogger.log('[SubagentConfig] ' + agents.map((a: any) => `${a.name}=${a.model?.model ?? '?'}`).join(' '))

  return agents
}
