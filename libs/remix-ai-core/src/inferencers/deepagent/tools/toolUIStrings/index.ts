
import { ToolUIStringRegistry, formatToolName } from './types'
import { fileToolStrings } from './fileToolStrings'
import { compilationToolStrings } from './compilationToolStrings'
import { deploymentToolStrings } from './deploymentToolStrings'
import { debuggingToolStrings } from './debuggingToolStrings'
import { utilityToolStrings } from './utilityToolStrings'
import { uiToolStrings } from './uiToolStrings'

// Merge all tool string registries
const toolStringRegistry: ToolUIStringRegistry = {
  ...fileToolStrings,
  ...compilationToolStrings,
  ...deploymentToolStrings,
  ...debuggingToolStrings,
  ...utilityToolStrings,
  ...uiToolStrings
}

export function resolveToolUIString(toolName: string, toolInput?: Record<string, any>): string {
  const input = toolInput || {}
  // MCP file tools and the deepagents built-ins name the path `path` or
  // `file_path`; the label resolvers read `filePath`.
  const args: Record<string, any> = { ...input, filePath: input.filePath ?? input.file_path ?? input.path }

  if (toolName === 'call_tool' && args.toolName) {
    return resolveToolUIString(args.toolName, args.arguments)
  }

  const resolver = toolStringRegistry[toolName]
  if (resolver) {
    return resolver(args)
  }
  const formattedName = formatToolName(toolName)
  return `${formattedName.charAt(0).toUpperCase() + formattedName.slice(1)}...`
}

export { ToolUIStringRegistry, getFileName, truncateAddress, formatToolName } from './types'
