/**
 * Audit checklist tools: list the Cyfrin audit checklist categories and save the
 * chosen ones for a contract, exactly like the "Audit checklists" dialog does
 * (same catalogue, same audits/<Contract>/<category>.md files, same run ids), so
 * an AI can prepare an audit from chat without driving the dialog.
 */
import { Plugin } from '@remixproject/engine'
import { IMCPToolResult } from '../../types/mcp'
import { BaseToolHandler } from '../registry/RemixToolRegistry'
import { ToolCategory, RemixToolDefinition } from '../types/mcpTools'
import {
  AUDIT_CHECKLIST_URL,
  AuditChecklistNode,
  categoryFileToken,
  checklistLabel,
  computeLoadedCategories,
  countChecklistItems,
  deriveContractName,
  enumerateSelectableChecklistPaths,
  filterAuditMatches,
  latestRunFolder,
  newAuditRunId,
  renderChecklistMarkdown,
  unfinishedRunProgress
} from '../../helpers/auditTaxonomy'

const CATALOG_TTL_MS = 60 * 60 * 1000
let catalogCache: { data: AuditChecklistNode[], at: number } | null = null

async function loadChecklistCatalog(): Promise<AuditChecklistNode[]> {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.data
  const response = await fetch(AUDIT_CHECKLIST_URL)
  if (!response.ok) throw new Error(`checklist download failed (HTTP ${response.status})`)
  const data = await response.json()
  if (!Array.isArray(data)) throw new Error('unexpected checklist format')
  catalogCache = { data, at: Date.now() }
  return data
}

async function listDir(plugin: Plugin, dir: string): Promise<string[]> {
  try {
    return Object.keys(await plugin.call('fileManager', 'readdir', dir) || {})
  } catch (e) {
    return []
  }
}

/** Deployable contract names in a file, from the last compilation (empty when not compiled). */
async function deployableNames(plugin: Plugin, file: string): Promise<string[]> {
  try {
    const result = await plugin.call('solidity' as any, 'getCompilationResult')
    const contracts = result?.data?.contracts?.[file] || {}
    const definitions = result?.data?.sources?.[file]?.ast?.nodes?.filter((n: any) => n.nodeType === 'ContractDefinition') || []
    return Object.keys(contracts).filter(name => {
      if (!contracts[name]?.evm?.bytecode?.object) return false
      const definition = definitions.find((n: any) => n.name === name)
      return !(definition?.contractKind === 'library' || definition?.abstract === true)
    })
  } catch (e) {
    return []
  }
}

/** The audits/<Contract>/ folder name the dialog would pick for this file. */
async function resolveContract(plugin: Plugin, file: string, contract?: string): Promise<string> {
  const names = contract ? [contract] : await deployableNames(plugin, file)
  const existing = [...await listDir(plugin, 'audits'), ...await listDir(plugin, 'audit_reports')]
  return deriveContractName(file, { [file]: names }, existing)
}

async function currentSolidityFile(plugin: Plugin): Promise<string> {
  try {
    const file = await plugin.call('fileManager', 'getCurrentFile')
    return typeof file === 'string' && file.endsWith('.sol') ? file : ''
  } catch (e) {
    return ''
  }
}

async function unfinishedRun(plugin: Plugin, contract: string): Promise<{ run: string, reportsDone: number } | null> {
  const dir = `audit_reports/${contract}`
  const run = latestRunFolder(await listDir(plugin, dir))
  if (!run) return null
  const progress = unfinishedRunProgress(await listDir(plugin, `${dir}/${run}`))
  return progress ? { run, reportsDone: progress.reportsDone } : null
}

export class ListAuditChecklistsHandler extends BaseToolHandler {
  name = 'list_audit_checklists'
  description = 'List the audit checklist categories (Cyfrin audit checklist, the same as the "Audit checklists" dialog) with their item counts, e.g. Reentrancy, Access Control, Oracle, Front-running. With a Solidity file it also shows which checklists are already saved for that contract and any unfinished audit run. Use this instead of opening the dialog: suggest the categories that fit the contract in chat, then call save_audit_checklists.'
  inputSchema = {
    type: 'object',
    properties: {
      file: { type: 'string', description: 'Optional Solidity file to audit, e.g. contracts/Token.sol. Defaults to the file in focus.' }
    },
    required: []
  }

  getPermissions(): string[] {
    return ['file:read']
  }

  validate(): boolean | string {
    return true
  }

  async execute(args: { file?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const data = await loadChecklistCatalog()
      const lines: string[] = []
      let group = ''
      let row: string[] = []
      const flush = () => { if (row.length) lines.push(`${group}: ${row.join(', ')}`) }
      for (const path of enumerateSelectableChecklistPaths(data)) {
        const main = path.split('::')[0]
        if (main !== group) {
          flush()
          group = main
          row = []
        }
        row.push(`${checklistLabel(path)} (${countChecklistItems(data, path)})`)
      }
      flush()

      const file = args?.file || await currentSolidityFile(plugin)
      if (file) {
        const contract = await resolveContract(plugin, file)
        const saved = Array.from(computeLoadedCategories(data, await listDir(plugin, `audits/${contract}`))).map(checklistLabel)
        lines.push('', `Contract ${contract} (${file}): ${saved.length ? `already saved in audits/${contract}/: ${saved.join(', ')}` : 'no checklists saved yet'}.`)
        const run = await unfinishedRun(plugin, contract)
        if (run) lines.push(`Unfinished audit run ${run.run} (${run.reportsDone} checklist report${run.reportsDone === 1 ? '' : 's'} done); resume it with RUN ${run.run} and RESUME yes.`)
      }
      lines.push('', 'Format: Group: Category (items). Pass categories as "Group::Category" or just the category name to save_audit_checklists.')
      return this.createSuccessResult(lines.join('\n'))
    } catch (error) {
      return this.createErrorResult(`Could not load the audit checklists: ${error?.message || error}`)
    }
  }
}

export class SaveAuditChecklistsHandler extends BaseToolHandler {
  name = 'save_audit_checklists'
  description = 'Save audit checklists for a Solidity contract, like the "Audit checklists" dialog: writes one markdown checklist per category to audits/<Contract>/ and returns the CONTRACT, FILE, CHECKLISTS and RUN values to start the checklist audit with. Category names come from list_audit_checklists.'
  inputSchema = {
    type: 'object',
    properties: {
      file: { type: 'string', description: 'Solidity file to audit, e.g. contracts/Token.sol. Defaults to the file in focus.' },
      categories: {
        type: 'array',
        items: { type: 'string' },
        description: 'Checklist categories, e.g. ["Attacker\'s Mindset::Reentrancy Attack", "Access Control", "Front-running"].'
      },
      contract: { type: 'string', description: 'Optional contract name for the audits/<Contract>/ folder. Defaults to the main deployable contract in the file.' }
    },
    required: ['categories']
  }

  getPermissions(): string[] {
    return ['file:write']
  }

  validate(args: { categories: string[] }): boolean | string {
    if (!Array.isArray(args?.categories) || !args.categories.length) return 'categories must be a non-empty array'
    return true
  }

  async execute(args: { file?: string, categories: string[], contract?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const file = args.file || await currentSolidityFile(plugin)
      if (!file) return this.createErrorResult('No Solidity file given and none is open. Pass file, e.g. contracts/Token.sol.')
      if (!file.endsWith('.sol')) return this.createErrorResult(`${file} is not a Solidity file.`)
      if (!await plugin.call('fileManager', 'exists', file)) return this.createErrorResult(`${file} does not exist in the workspace.`)

      const data = await loadChecklistCatalog()
      const allowed = enumerateSelectableChecklistPaths(data)
      const { matches, discarded } = filterAuditMatches({ matches: args.categories.map(path => ({ path })) }, allowed, allowed.length)
      if (!matches.length) {
        return this.createErrorResult(`None of these categories exist: ${discarded.join(', ')}. Call list_audit_checklists for the names.`)
      }

      const contract = await resolveContract(plugin, file, args.contract)
      const dir = `audits/${contract}`
      for (const folder of ['audits', dir]) {
        if (!await plugin.call('fileManager', 'exists', folder)) await plugin.call('fileManager', 'mkdir', folder)
      }
      const written: string[] = []
      let items = 0
      for (const { path } of matches) {
        const content = renderChecklistMarkdown(data, path, { contractName: contract, file })
        if (!content) continue
        await plugin.call('fileManager', 'writeFile', `${dir}/${categoryFileToken(path)}.md`, content)
        written.push(checklistLabel(path))
        items += countChecklistItems(data, path)
      }

      const scope = Array.from(computeLoadedCategories(data, await listDir(plugin, dir))).map(checklistLabel)
      return this.createSuccessResult({
        saved: written,
        items,
        ...(discarded.length ? { unknownCategories: discarded } : {}),
        audit: {
          CONTRACT: contract,
          FILE: file,
          CHECKLISTS: `${dir}/ (${scope.join(', ')})`,
          RUN: newAuditRunId()
        },
        next: 'To audit now, run the Remix checklist audit with these values verbatim (Remix AI: Comprehensive_Auditor subagent; Claude Code: the Remix audit workflow).'
      })
    } catch (error) {
      return this.createErrorResult(`Saving the checklists failed: ${error?.message || error}`)
    }
  }
}

export function createAuditChecklistTools(): RemixToolDefinition[] {
  const list = new ListAuditChecklistsHandler()
  const save = new SaveAuditChecklistsHandler()
  return [
    { name: list.name, description: list.description, inputSchema: list.inputSchema, category: ToolCategory.ANALYSIS, permissions: list.getPermissions(), handler: list },
    { name: save.name, description: save.description, inputSchema: save.inputSchema, category: ToolCategory.ANALYSIS, permissions: save.getPermissions(), handler: save }
  ]
}
