/**
 * Everyday workspace tools: list and switch workspaces, and search every file of
 * the open workspace — what the user does from the workspace menu and the search panel.
 */
import { Plugin } from '@remixproject/engine'
import { IMCPToolResult } from '../../types/mcp'
import { BaseToolHandler } from '../registry/RemixToolRegistry'
import { ToolCategory, RemixToolDefinition } from '../types/mcpTools'
import { HIDDEN_DIRS, listFiles } from './WorkspaceTemplatesHandler'

const SWITCH_TIMEOUT_MS = 15_000
const SEARCH_MAX_FILES = 3000
const SEARCH_MAX_FILE_BYTES = 1_000_000
const SEARCH_DEFAULT_RESULTS = 100
const SEARCH_MAX_LINE = 200
const BINARY_FILE = /\.(png|jpe?g|gif|webp|ico|svg|pdf|zip|gz|wasm|zkey|ptau|r1cs|bin|woff2?|ttf|mp4|mp3)$/i

interface WorkspaceInfo { name: string, isGitRepo?: boolean }

async function workspaces(plugin: Plugin): Promise<WorkspaceInfo[]> {
  return (await plugin.call('filePanel', 'getWorkspacesForPlugin')) || []
}

async function currentWorkspace(plugin: Plugin): Promise<string> {
  return (await plugin.call('filePanel', 'getCurrentWorkspace'))?.name || ''
}

/** `*.sol`, `contracts/**`, `**\/*_test.sol` → RegExp over workspace-relative paths. */
export function globToRegExp(glob: string): RegExp {
  let re = ''
  const g = glob.replace(/^\.?\//, '')
  for (let i = 0; i < g.length; i++) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*'
        i++
        if (g[i + 1] === '/') i++
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  // A bare pattern without a slash matches the file name anywhere, like the search panel.
  return new RegExp(g.includes('/') ? `^${re}$` : `(^|/)${re}$`)
}

export class ListWorkspacesHandler extends BaseToolHandler {
  name = 'list_workspaces'
  description = 'List the user\'s Remix workspaces (the workspace menu at the top of the File explorer), marking the open one and git repositories. Use switch_workspace to open another.'
  inputSchema = { type: 'object', properties: {} }

  getPermissions(): string[] {
    return ['workspace:read']
  }

  async execute(_args: any, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const [all, current] = await Promise.all([workspaces(plugin), currentWorkspace(plugin)])
      if (!all.length) return this.createSuccessResult('No workspaces yet. Create one with create_workspace.')
      const lines = all.map(w => `${w.name === current ? '* ' : '  '}${w.name}${w.isGitRepo ? '  [git]' : ''}`)
      return this.createSuccessResult(`${all.length} workspace(s); * = open now:\n${lines.join('\n')}`)
    } catch (error) {
      return this.createErrorResult(`Could not list the workspaces: ${error?.message || error}`)
    }
  }
}

export class SwitchWorkspaceHandler extends BaseToolHandler {
  name = 'switch_workspace'
  description = 'Open another existing workspace, as the workspace menu does. Returns its files. Names come from list_workspaces; to make a new one use create_workspace.'
  inputSchema = {
    type: 'object',
    properties: { name: { type: 'string', description: 'Workspace name, as listed by list_workspaces' } },
    required: ['name']
  }

  getPermissions(): string[] {
    return ['workspace:write']
  }

  validate(args: { name: string }): boolean | string {
    return this.validateRequired(args, ['name'])
  }

  async execute(args: { name: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const all = await workspaces(plugin)
      const wanted = args.name.trim()
      const match = all.find(w => w.name === wanted) || all.find(w => w.name.toLowerCase() === wanted.toLowerCase())
      if (!match) {
        const close = all.filter(w => w.name.toLowerCase().includes(wanted.toLowerCase())).map(w => w.name).slice(0, 5)
        const hint = close.length ? ` Did you mean: ${close.join(', ')}?` : all.length <= 20 ? ` Workspaces: ${all.map(w => w.name).join(', ')}.` : ' Call list_workspaces for the names.'
        return this.createErrorResult(`No workspace named "${wanted}".${hint}`)
      }
      if (await currentWorkspace(plugin) !== match.name) {
        await plugin.call('filePanel', 'switchToWorkspace', { name: match.name, isLocalhost: false })
        const deadline = Date.now() + SWITCH_TIMEOUT_MS
        while (await currentWorkspace(plugin) !== match.name) {
          if (Date.now() > deadline) return this.createErrorResult(`Remix did not open "${match.name}" within ${SWITCH_TIMEOUT_MS / 1000}s.`)
          await new Promise(resolve => setTimeout(resolve, 150))
        }
      }
      return this.createSuccessResult({ success: true, workspace: match.name, git: !!match.isGitRepo, files: await listFiles(plugin) })
    } catch (error) {
      return this.createErrorResult(`Switching workspace failed: ${error?.message || error}`)
    }
  }
}

interface SearchArgs {
  query: string
  regex?: boolean
  ignoreCase?: boolean
  include?: string
  includeDependencies?: boolean
  maxResults?: number
}

export class SearchWorkspaceHandler extends BaseToolHandler {
  name = 'search_workspace'
  description = 'Search every file of the open workspace for text or a regular expression, like the Search panel. Returns "path:line: text" matches. Skips .deps (installed libraries), artifacts and .git unless includeDependencies is set. Use grep_file to search one file with context.'
  inputSchema = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Text to find (or a regular expression with regex: true)' },
      regex: { type: 'boolean', description: 'Treat query as a JavaScript regular expression (default false)' },
      ignoreCase: { type: 'boolean', description: 'Case-insensitive (default true)' },
      include: { type: 'string', description: 'Only files matching this glob, e.g. "*.sol" or "contracts/**"' },
      includeDependencies: { type: 'boolean', description: 'Also search .deps (e.g. OpenZeppelin sources) and artifacts (default false)' },
      maxResults: { type: 'number', description: `Maximum matches returned (default ${SEARCH_DEFAULT_RESULTS})` }
    },
    required: ['query']
  }

  getPermissions(): string[] {
    return ['file:read']
  }

  validate(args: SearchArgs): boolean | string {
    const required = this.validateRequired(args, ['query'])
    if (required !== true) return required
    if (args.regex) {
      try { new RegExp(args.query) } catch (e) { return `Invalid regular expression: ${e.message}` }
    }
    return true
  }

  async execute(args: SearchArgs, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const flags = args.ignoreCase === false ? '' : 'i'
      const pattern = new RegExp(args.regex ? args.query : args.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
      const include = args.include ? globToRegExp(args.include) : null
      const limit = Math.max(1, Math.min(args.maxResults || SEARCH_DEFAULT_RESULTS, 500))
      const skip = args.includeDependencies ? new Set(['.git', 'node_modules']) : HIDDEN_DIRS

      const files: string[] = []
      const walk = async (dir: string) => {
        if (files.length >= SEARCH_MAX_FILES) return
        const entries = await plugin.call('fileManager', 'readdir', dir).catch(() => ({}))
        for (const [path, info] of Object.entries<any>(entries || {})) {
          if (files.length >= SEARCH_MAX_FILES) return
          if (skip.has(path.split('/').pop() || '')) continue
          if (info?.isDirectory) await walk(path)
          else if (!BINARY_FILE.test(path) && (!include || include.test(path.replace(/^\//, '')))) files.push(path)
        }
      }
      await walk('/')

      const matches: string[] = []
      const matchedFiles = new Set<string>()
      let total = 0
      for (const file of files) {
        const content: string = await plugin.call('fileManager', 'readFile', file).catch(() => '')
        if (typeof content !== 'string' || !content || content.length > SEARCH_MAX_FILE_BYTES) continue
        const lines = content.split('\n')
        for (let i = 0; i < lines.length; i++) {
          if (!pattern.test(lines[i])) continue
          total++
          matchedFiles.add(file)
          if (matches.length < limit) {
            const text = lines[i].trim()
            matches.push(`${file.replace(/^\//, '')}:${i + 1}: ${text.length > SEARCH_MAX_LINE ? text.slice(0, SEARCH_MAX_LINE) + '…' : text}`)
          }
        }
      }

      const scope = `${files.length} file(s)${files.length >= SEARCH_MAX_FILES ? ' (file limit reached)' : ''}${args.includeDependencies ? ' incl. dependencies' : ''}`
      if (!total) return this.createSuccessResult(`No matches for ${args.regex ? '/' + args.query + '/' : `"${args.query}"`} in ${scope}.`)
      const more = total > matches.length ? `\n… ${total - matches.length} more; narrow with include or a more specific query.` : ''
      return this.createSuccessResult(`${total} match(es) in ${matchedFiles.size} file(s), searched ${scope}:\n${matches.join('\n')}${more}`)
    } catch (error) {
      return this.createErrorResult(`Search failed: ${error?.message || error}`)
    }
  }
}

export function createWorkspaceManagementTools(): RemixToolDefinition[] {
  return [new ListWorkspacesHandler(), new SwitchWorkspaceHandler(), new SearchWorkspaceHandler()].map(h => ({
    name: h.name,
    description: h.description,
    inputSchema: h.inputSchema,
    category: h.name === 'search_workspace' ? ToolCategory.FILE_MANAGEMENT : ToolCategory.WORKSPACE,
    permissions: h.getPermissions(),
    handler: h
  }))
}
