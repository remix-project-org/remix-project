/**
 * Workspace template tools: list the templates of the "Create workspace" dialog
 * and create a workspace from one, without driving the dialog through the UI.
 * The catalogue comes from the dialog itself (templateexplorermodal.getTemplates),
 * so the AI always offers exactly what the user would see there.
 */
import { Plugin } from '@remixproject/engine'
import { IMCPToolResult } from '../../types/mcp'
import { BaseToolHandler } from '../registry/RemixToolRegistry'
import { ToolCategory, RemixToolDefinition } from '../types/mcpTools'

interface TemplateItem {
  value: string
  displayName?: string
  description?: string
  tagList?: string[]
  opts?: Record<string, any>
}

interface TemplateGroup {
  name: string
  items: TemplateItem[]
}

export interface WorkspaceTemplateEntry {
  template: string
  name: string
  group: string
  description: string
  tags: string[]
  /** Option keys the template accepts, e.g. mintable or upgradeable=uups. */
  options: string[]
  /** Script/CI templates that also fit into an existing workspace. */
  scripts: boolean
}

/** Templates the dialog offers that are not a plain template (the AI-generated one is the AI itself). */
const EXCLUDED_TEMPLATES = new Set(['remixAiTemplate'])
const SCRIPT_GROUPS = /github actions|contract verification|arkiv|generic zkp|create2/i
const CREATE_TIMEOUT_MS = 60_000
const ADD_CONFIRM_TIMEOUT_MS = 15_000
const MAX_LISTED_FILES = 40
/** Internal folders that would only crowd the file list (.github and friends stay visible). */
export const HIDDEN_DIRS = new Set(['.git', '.deps', '.states', '.remix', 'node_modules', 'artifacts'])

/** One entry per template value; variants that only differ in options are merged. */
export function flattenTemplates(groups: TemplateGroup[]): WorkspaceTemplateEntry[] {
  const byValue = new Map<string, WorkspaceTemplateEntry>()
  for (const group of groups || []) {
    for (const item of group?.items || []) {
      if (!item?.value || EXCLUDED_TEMPLATES.has(item.value)) continue
      let entry = byValue.get(item.value)
      if (!entry) {
        entry = {
          template: item.value,
          name: (item.displayName || item.value).replace(/^UUPS\s+/, ''),
          group: group.name.replace(/\s+Proxy$/, ''),
          description: item.description?.endsWith(':') ? '' : (item.description || ''),
          tags: [],
          options: [],
          scripts: SCRIPT_GROUPS.test(group.name)
        }
        byValue.set(item.value, entry)
      }
      if (!entry.description && item.description && !item.description.endsWith(':')) entry.description = item.description
      for (const tag of item.tagList || []) if (!entry.tags.includes(tag)) entry.tags.push(tag)
      for (const [key, value] of Object.entries(item.opts || {})) {
        const option = value === true ? key : `${key}=${value}`
        if (!entry.options.includes(option)) entry.options.push(option)
      }
    }
  }
  return Array.from(byValue.values())
}

async function loadTemplates(plugin: Plugin): Promise<WorkspaceTemplateEntry[]> {
  const groups = await plugin.call('templateexplorermodal' as any, 'getTemplates')
  return flattenTemplates(groups)
}

function matches(entry: WorkspaceTemplateEntry, search: string): boolean {
  const haystack = [entry.template, entry.name, entry.group, entry.description, ...entry.tags].join(' ').toLowerCase()
  return search.toLowerCase().split(/\s+/).filter(Boolean).every(word => haystack.includes(word))
}

/** Turn {mintable: true, upgradeable: 'uups'} or ['mintable', 'upgradeable=uups'] into template opts. */
export function normalizeTemplateOptions(entry: WorkspaceTemplateEntry, options: any): { opts: Record<string, any> | null, error?: string } {
  if (!options || (typeof options === 'object' && Object.keys(options).length === 0)) return { opts: null }
  const pairs: [string, any][] = Array.isArray(options)
    ? options.map((o: string) => {
      const [k, v] = String(o).split('=')
      return [k.trim(), v === undefined ? true : v.trim()] as [string, any]
    })
    : Object.entries(options)
  const allowed = new Map(entry.options.map(o => [o.split('=')[0], o.includes('=') ? o.split('=')[1] : true]))
  const opts: Record<string, any> = {}
  for (const [key, value] of pairs) {
    if (!allowed.has(key)) {
      return { opts: null, error: `Template ${entry.template} has no option "${key}". Options: ${entry.options.join(', ') || 'none'}.` }
    }
    if (value === false || value === 'false') continue
    opts[key] = allowed.get(key) === true ? true : (value === true ? allowed.get(key) : value)
  }
  return { opts: Object.keys(opts).length ? opts : null }
}

export async function listFiles(plugin: Plugin): Promise<string[]> {
  const files: string[] = []
  const walk = async (dir: string) => {
    if (files.length >= MAX_LISTED_FILES) return
    const entries = await plugin.call('fileManager', 'readdir', dir).catch(() => ({}))
    for (const [path, info] of Object.entries<any>(entries || {})) {
      if (files.length >= MAX_LISTED_FILES) return
      const name = path.split('/').pop() || ''
      if (HIDDEN_DIRS.has(name)) continue
      if (info?.isDirectory) await walk(path)
      else files.push(path)
    }
  }
  await walk('/')
  return files
}

export class ListWorkspaceTemplatesHandler extends BaseToolHandler {
  name = 'list_workspace_templates'
  description = 'List the Remix workspace templates (the same catalogue as the "Create workspace" dialog): OpenZeppelin ERC20/721/1155 with options such as mintable/burnable/pausable/upgradeable, Gnosis Safe, ZK (Circom, Noir), DeFi, governance, account abstraction, Uniswap V4, Chainlink, CI/script templates and more. Use this instead of opening the dialog, show the user the options in chat, then call create_workspace.'
  inputSchema = {
    type: 'object',
    properties: {
      search: { type: 'string', description: 'Optional words to filter by name, group, tag or description, e.g. "erc20", "zkp", "defi".' }
    },
    required: []
  }

  getPermissions(): string[] {
    return ['workspace:read']
  }

  validate(): boolean | string {
    return true
  }

  async execute(args: { search?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const all = await loadTemplates(plugin)
      const list = args?.search ? all.filter(e => matches(e, args.search)) : all
      if (!list.length) return this.createSuccessResult(`No template matches "${args.search}". Call without search to see all ${all.length}.`)
      const lines: string[] = []
      let group = ''
      for (const e of list) {
        if (e.group !== group) {
          group = e.group
          lines.push(`\n${group}${e.scripts ? ' (scripts; can also be added to the current workspace)' : ''}:`)
        }
        lines.push(`- ${e.template}: ${e.name}${e.description ? ` — ${e.description}` : ''}${e.options.length ? ` [options: ${e.options.join(', ')}]` : ''}`)
      }
      lines.push('\nCreate one with create_workspace { template, name?, options? }. Git clone, IPFS/URL import and an empty workspace are also possible: ask the user.')
      return this.createSuccessResult(lines.join('\n').trim())
    } catch (error) {
      return this.createErrorResult(`Could not load the workspace templates: ${error?.message || error}`)
    }
  }
}

export class CreateWorkspaceHandler extends BaseToolHandler {
  name = 'create_workspace'
  description = 'Create a new Remix workspace from a template (see list_workspace_templates) and switch to it. Options like mintable/burnable/pausable/upgradeable apply to OpenZeppelin templates. Set addToCurrentWorkspace to add a script/CI template\'s files to the open workspace instead of creating a new one. Returns the workspace name and its files.'
  inputSchema = {
    type: 'object',
    properties: {
      template: { type: 'string', description: 'Template id from list_workspace_templates, e.g. "ozerc20", "gnosisSafeMultisig", "remixDefault", or "blank" for an empty workspace.' },
      name: { type: 'string', description: 'Workspace name. Defaults to the template name; made unique if it exists.' },
      options: {
        type: 'object',
        description: 'Template options, e.g. { "mintable": true, "pausable": true } or { "upgradeable": "uups" }.',
        additionalProperties: true
      },
      addToCurrentWorkspace: { type: 'boolean', description: 'Add the template files to the current workspace instead of creating a new one.' }
    },
    required: ['template']
  }

  getPermissions(): string[] {
    return ['workspace:create']
  }

  validate(args: { template: string }): boolean | string {
    return this.validateRequired(args, ['template'])
  }

  async execute(args: { template: string, name?: string, options?: any, addToCurrentWorkspace?: boolean }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const all = await loadTemplates(plugin)
      const blank = args.template === 'blank' || args.template === 'empty'
      const entry = blank
        ? { template: 'blank', name: 'Blank', group: 'Generic', description: '', tags: [], options: [], scripts: false }
        : all.find(e => e.template === args.template) || all.find(e => e.template.toLowerCase() === String(args.template).toLowerCase())
      if (!entry) {
        const close = all.filter(e => matches(e, String(args.template))).map(e => e.template).slice(0, 6)
        return this.createErrorResult(`Unknown template "${args.template}".${close.length ? ` Did you mean: ${close.join(', ')}?` : ''} Call list_workspace_templates for the ids.`)
      }
      const { opts, error } = normalizeTemplateOptions(entry, args.options)
      if (error) return this.createErrorResult(error)

      if (args.addToCurrentWorkspace) {
        if (blank) return this.createErrorResult('A blank template has no files to add.')
        const before = new Set(await listFiles(plugin))
        // The callback is skipped when the files already exist, so fall back to a short wait.
        const confirmed = await new Promise<boolean>((resolve, reject) => {
          const timer = setTimeout(() => resolve(false), ADD_CONFIRM_TIMEOUT_MS)
          plugin.call('templateexplorermodal' as any, 'addArtefactsToWorkspace', entry.template, opts || {}, false, (err: Error) => {
            clearTimeout(timer)
            if (err) reject(err)
            else resolve(true)
          }).catch(reject)
        })
        const current = await plugin.call('filePanel', 'getCurrentWorkspace').catch(() => null)
        const addedFiles = (await listFiles(plugin)).filter(f => !before.has(f))
        return this.createSuccessResult({
          success: true,
          workspace: current?.name,
          template: entry.template,
          options: opts || {},
          addedFiles,
          ...(confirmed && addedFiles.length ? {} : { note: 'No new files: the template files may already be in this workspace.' })
        })
      }

      const wanted = String(args.name || entry.name).trim().replace(/[\\/:*?"<>|]/g, '-') || entry.name
      const taken = await plugin.call('filePanel', 'workspaceExists', wanted).catch(() => false)
      const name = taken ? await plugin.call('filePanel', 'getAvailableWorkspaceName', wanted).catch(() => `${wanted} - 1`) : wanted
      await Promise.race([
        plugin.call('filePanel', 'createWorkspace', name, blank ? 'remixDefault' : entry.template, blank, opts),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timed out creating the workspace')), CREATE_TIMEOUT_MS))
      ])
      return this.createSuccessResult({ success: true, workspace: name, template: entry.template, options: opts || {}, files: await listFiles(plugin) })
    } catch (error) {
      return this.createErrorResult(`Creating the workspace failed: ${error?.message || error}`)
    }
  }
}

export function createWorkspaceTemplateTools(): RemixToolDefinition[] {
  const list = new ListWorkspaceTemplatesHandler()
  const create = new CreateWorkspaceHandler()
  return [
    { name: list.name, description: list.description, inputSchema: list.inputSchema, category: ToolCategory.WORKSPACE, permissions: list.getPermissions(), handler: list },
    { name: create.name, description: create.description, inputSchema: create.inputSchema, category: ToolCategory.WORKSPACE, permissions: create.getPermissions(), handler: create }
  ]
}
