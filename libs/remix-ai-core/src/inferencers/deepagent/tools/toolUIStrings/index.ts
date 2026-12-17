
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
  const name = formattedName.charAt(0).toUpperCase() + formattedName.slice(1)
  // No label of its own: name what it acts on, in full, so the step says what happened.
  const details = Object.entries(input)
    .filter(([key, value]) => !BULKY_ARGS.has(key) && (typeof value === 'string' || typeof value === 'number') && String(value).trim())
    .map(([, value]) => String(value).trim())
  return details.length ? `${name}: ${details.join(' · ')}` : name
}

/** Arguments that carry whole documents (file contents, UI trees), not something a step label names. */
const BULKY_ARGS = new Set(['content', 'contents', 'code', 'source', 'sources', 'tree', 'data', 'payload', 'messages', 'old_string', 'new_string', 'files'])

export { ToolUIStringRegistry, truncateAddress, formatToolName } from './types'
