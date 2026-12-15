
import { ToolUIStringRegistry } from './types'

export const utilityToolStrings: ToolUIStringRegistry = {
  dapp_create: (args) =>
    args.name ? `Creating DApp ${args.name}` : 'Creating DApp...',

  dapp_update: (args) =>
    args.name ? `Updating DApp ${args.name}` : 'Updating DApp...',

  dapp_list: () =>
    'Listing DApps...',

  dapp_get_status: () =>
    'Getting DApp status...',

  dapp_open: (args) =>
    args.name ? `Opening DApp ${args.name}` : 'Opening DApp...',

  dapp_navigate: () =>
    'Navigating in DApp...',

  get_skill: (args) =>
    args.name ? `Getting skill ${args.name}` : 'Getting skill...',

  list_skills: () =>
    'Listing available skills...',

  wei_to_ether: (args) =>
    args.wei ? `Converting ${args.wei} wei to ether` : 'Converting Wei to Ether...',

  ether_to_wei: (args) =>
    args.ether ? `Converting ${args.ether} ether to wei` : 'Converting Ether to Wei...',

  decimal_to_hex: (args) =>
    args.decimal ? `Converting ${args.decimal} to hex` : 'Converting decimal to hex...',

  hex_to_decimal: (args) =>
    args.hex ? `Converting ${args.hex} to decimal` : 'Converting hex to decimal...',

  timestamp_to_date: () =>
    'Converting timestamp to date...',

  chartjs_generate: (args) =>
    args.chartType ? `Generating ${args.chartType}` : 'Generating chart...',

  tutorials_list: () =>
    'Listing tutorials...',

  list_workspace_templates: () =>
    'Listing workspace templates...',

  create_workspace: (args: any) =>
    args?.addToCurrentWorkspace ? `Adding ${args?.template || 'template'} files...` : `Creating ${args?.name || args?.template || 'a'} workspace...`,

  list_audit_checklists: () =>
    'Listing audit checklists...',

  save_audit_checklists: (args: any) => {
    const n = Array.isArray(args?.categories) ? args.categories.length : 0
    return n ? `Saving ${n} audit checklist${n === 1 ? '' : 's'}...` : 'Saving audit checklists...'
  },

  list_workspaces: () =>
    'Listing workspaces...',

  switch_workspace: (args: any) =>
    `Switching to workspace ${args?.name || ''}...`,

  search_workspace: (args: any) =>
    `Searching the workspace for "${args?.query || ''}"...`,

  git_status: () =>
    'Checking git status...',

  git_init: () =>
    'Initializing git repository...',

  git_commit: (args: any) =>
    `Committing: ${(args?.message || '').split('\n')[0]}...`,

  git_checkout: (args: any) =>
    args?.create ? `Creating branch ${args?.branch || ''}...` : `Switching to branch ${args?.branch || ''}...`,

  git_push: (args: any) =>
    `Pushing${args?.branch ? ` ${args.branch}` : ''} to ${args?.remote || 'remote'}...`,

  git_pull: (args: any) =>
    `Pulling${args?.branch ? ` ${args.branch}` : ''} from ${args?.remote || 'remote'}...`,

  run_unit_tests: (args: any) =>
    `Running unit tests in ${args?.path || 'tests'}...`,

  tutorials: (args) =>
    args.tutorial ? `Starting tutorial ${args.tutorial}` : 'Starting tutorial...',

  start_tutorial: (args) =>
    args.tutorial ? `Starting tutorial ${args.tutorial}` : 'Starting tutorial...',

  get_foundry_hardhat_info: () =>
    'Getting Foundry/Hardhat info...',

  amp_dataset_manifest: () =>
    'Getting AMP dataset manifest...',

  get_tool_schema: (args) =>
    args.toolName ? `Getting schema for ${args.toolName}` : 'Getting tool schema...',

  write_todos: () =>
    'Updating task list...',

  task: (args) => {
    if (!args.subagent_type) return 'Running subagent...'
    const what = typeof args.description === 'string' ? args.description.trim().split('\n')[0] : ''
    return `Running ${args.subagent_type}${what ? `: ${what.length > 80 ? `${what.slice(0, 80)}…` : what}` : ''}`
  },

  web_search: (args) =>
    args.query ? `Searching web: ${args.query}` : 'Searching web...'
}
