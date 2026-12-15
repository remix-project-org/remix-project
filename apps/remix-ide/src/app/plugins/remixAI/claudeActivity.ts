/** One tool call made by the user's Claude, as shown in the AI panel timeline. */
export interface ClaudeActivityItem {
  id: string
  tool: string
  label: string
  detail?: string
  status: 'running' | 'ok' | 'error' | 'paused'
  error?: string
  client?: string
  startedAt: number
  endedAt?: number
  /** Where this step happens in the IDE: clicking it (or Follow Claude) goes there. */
  target?: ClaudeActivityTarget
  /** A transaction on a real network: the user has to confirm it in their wallet. */
  needsWallet?: boolean
}

export interface ClaudeActivityTarget { file?: string; panel?: string }

/** A finished working session, kept so the Claude console can show what happened earlier. */
export interface ClaudeSessionSummary {
  id: string
  client: string
  startedAt: number
  endedAt: number
  steps: number
  failed: number
  items: Pick<ClaudeActivityItem, 'id' | 'tool' | 'label' | 'detail' | 'status' | 'target'>[]
}

/** Something the user sent to Claude from the IDE ("Ask AI" buttons in Claude mode). */
export interface ClaudeInboxItem {
  id: string
  title: string
  text: string
  source?: string
  at: number
  /** When Claude received it (attached to a tool result or read with remix_inbox). */
  deliveredAt?: number
}

export interface ClaudeActivityState {
  items: ClaudeActivityItem[]
  working: boolean
  paused: boolean
  sessionStartedAt: number | null
  sessions: ClaudeSessionSummary[]
  inbox: ClaudeInboxItem[]
  follow: boolean
}

const base = (p: unknown) => typeof p === 'string' && p ? p.split('/').pop() || p : ''
const short = (s: unknown, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}
const envName = (e: unknown) => {
  const s = String(e || '')
  if (/^vm-/i.test(s)) return 'Remix VM'
  if (/injected|metamask/i.test(s)) return 'your wallet'
  return s || 'the environment'
}

/** Plain-language label for a tool call, e.g. "Compiling Token.sol". */
export function describeToolCall(tool: string, args: any = {}): { label: string; detail?: string } {
  const a = args || {}
  const file = a.path || a.filePath || a.file || a.fileName
  switch (tool) {
  case 'file_write': return { label: `Writing ${base(file) || 'a file'}`, detail: file }
  case 'file_replace': return { label: `Editing ${base(file) || 'a file'}`, detail: file }
  case 'workspace_write_files': {
    const paths = Object.keys(a.files || {})
    return { label: `Writing ${paths.length} file${paths.length === 1 ? '' : 's'}`, detail: paths.slice(0, 4).join(', ') + (paths.length > 4 ? '…' : '') }
  }
  case 'file_read': case 'read_file_chunk': return { label: `Reading ${base(file) || 'a file'}`, detail: file }
  case 'file_delete': return { label: `Deleting ${base(file) || 'a file'}`, detail: file }
  case 'file_move': return { label: `Moving ${base(a.from || a.source || file)}`, detail: [a.from || a.source, a.to || a.destination].filter(Boolean).join(' → ') }
  case 'file_copy': return { label: `Copying ${base(a.from || a.source || file)}` }
  case 'file_exists': return { label: `Checking ${base(file) || 'a file'}` }
  case 'directory_list': return { label: `Looking at ${a.path && a.path !== '/' ? a.path : 'the workspace'}` }
  case 'grep_file': return { label: `Searching for “${short(a.pattern || a.query, 30)}”` }
  case 'workspace_snapshot': return { label: 'Reading the workspace' }
  case 'open_file': return { label: `Opening ${base(file)}`, detail: file }
  case 'solidity_compile': return { label: `Compiling ${base(file) || 'contracts'}`, detail: file }
  case 'foundry_compile': return { label: 'Compiling with Foundry' }
  case 'hardhat_compile': return { label: 'Compiling with Hardhat' }
  case 'get_compilation_result': case 'get_compilation_result_sources_by_file_path': return { label: 'Checking compile results' }
  case 'set_compiler_config': return { label: `Setting compiler${a.version ? ` to ${short(a.version, 24)}` : ''}` }
  case 'deploy_contract': return { label: `Deploying ${a.contractName || 'a contract'}`, detail: a.contractName ? `${a.contractName}${a.file ? ` from ${base(a.file)}` : ''}` : undefined }
  case 'call_contract': return { label: `Calling ${a.methodName || a.functionName || 'a function'}${a.contractName ? ` on ${a.contractName}` : ''}` }
  case 'send_transaction': return { label: 'Sending a transaction', detail: a.to }
  case 'simulate_transaction': return { label: 'Simulating a transaction' }
  case 'run_script': return { label: `Running ${base(file) || 'a script'}`, detail: file }
  case 'set_execution_environment': return { label: `Switching to ${envName(a.environment || a.provider)}` }
  case 'get_deployed_contracts': return { label: 'Checking deployed contracts' }
  case 'get_user_accounts': case 'get_account_balance': case 'set_selected_account': return { label: 'Checking accounts' }
  case 'start_debug_session': return { label: 'Starting the debugger', detail: a.txHash }
  case 'slither_scan': return { label: `Running a security scan${file ? ` on ${base(file)}` : ''}` }
  case 'remix_dapp': return { label: a.action === 'help' ? 'Looking up DApp tools' : 'Building the DApp', detail: a.action }
  case 'generate_dapp': case 'generate_graph_dapp': case 'generate_zk_dapp': case 'generate_noir_zk_dapp': case 'update_dapp': return { label: 'Building the DApp' }
  case 'click_element': return { label: 'Clicking in the IDE', detail: short(a.selector || a.dataId || a.target, 50) }
  case 'type_into_element': return { label: 'Typing in the IDE' }
  case 'capture_ui_screenshot': return { label: 'Taking a screenshot of the IDE' }
  case 'get_ui_map': case 'inspect_ui': case 'get_ui_state': return { label: 'Looking at the IDE' }
  case 'show_on_screen': return { label: args?.clear ? 'Clearing the highlights' : 'Pointing something out', detail: Array.isArray(args?.steps) ? String(args.steps[0]?.caption || '').slice(0, 80) : undefined }
  case 'remix_skill': case 'remix_skills_list': case 'remix_guide': return { label: 'Reading Remix know-how' }
  case 'switch_model': return { label: 'Switching the AI model' }
  case 'remix_inbox': return { label: 'Reading what you sent' }
  case 'list_workspace_templates': return { label: 'Looking up workspace templates', detail: a.search }
  case 'create_workspace': return a.addToCurrentWorkspace
    ? { label: `Adding ${a.template || 'template'} files to the workspace` }
    : { label: `Creating workspace ${a.name || a.template || ''}`.trim(), detail: a.template }
  case 'list_audit_checklists': return { label: 'Looking up audit checklists', detail: file }
  case 'save_audit_checklists': {
    const n = Array.isArray(a.categories) ? a.categories.length : 0
    return { label: n ? `Saving ${n} audit checklist${n === 1 ? '' : 's'}` : 'Saving audit checklists', detail: file }
  }
  case 'list_workspaces': return { label: 'Listing workspaces' }
  case 'switch_workspace': return { label: `Switching to workspace ${a.name || ''}`.trim() }
  case 'search_workspace': return { label: 'Searching the workspace', detail: short(a.query, 50) }
  case 'git_status': return { label: 'Checking git status' }
  case 'git_init': return { label: 'Initializing a git repository' }
  case 'git_commit': return { label: 'Committing changes', detail: short((a.message || '').split('\n')[0], 60) }
  case 'git_checkout': return { label: a.create ? `Creating branch ${a.branch || ''}`.trim() : `Switching to branch ${a.branch || ''}`.trim() }
  case 'git_push': return { label: 'Pushing to the remote', detail: a.branch }
  case 'git_pull': return { label: 'Pulling from the remote', detail: a.branch }
  case 'run_unit_tests': return { label: 'Running unit tests', detail: a.path }
  default: {
    const svc = describeServiceCall(tool, a)
    if (svc) return svc
    return { label: tool.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()) }
  }
  }
}

const SERVICE_LABELS: Record<string, string> = { etherscan: 'Etherscan', thegraph: 'The Graph', sourcify: 'Sourcify', alchemy: 'Alchemy' }
const SERVICE_TOOL_LABELS: Record<string, string> = {
  etherscan_contract_getabi: 'Fetching a contract ABI from Etherscan',
  etherscan_account_balance: 'Checking a balance on Etherscan',
  etherscan_account_txlist: 'Reading transaction history on Etherscan',
  etherscan_account_tokentx: 'Reading token transfers on Etherscan',
  etherscan_contract_getcontractcreation: 'Looking up who deployed a contract',
  etherscan_gastracker_gasoracle: 'Checking gas prices',
  etherscan_token_tokeninfo: 'Looking up token info on Etherscan',
  etherscan_proxy_eth_getTransactionReceipt: 'Reading a transaction receipt',
  thegraph_token_balances: 'Reading token balances from The Graph',
  thegraph_subgraph_query: 'Querying a subgraph',
  thegraph_dex_pools: 'Looking up DEX pools',
  sourcify_get_contract: 'Looking up a contract on Sourcify',
  sourcify_verify_contract: 'Verifying a contract on Sourcify',
  sourcify_check_job_status: 'Checking the verification status',
  alchemy_fetchTokenPriceBySymbol: 'Checking token prices'
}

/** Blockchain data lookups that the Remix gateway answers for Claude (Etherscan, The Graph, …). */
function describeServiceCall(tool: string, a: any): { label: string; detail?: string } | undefined {
  const svc = SERVICE_LABELS[tool.split('_')[0]]
  if (!svc) return undefined
  const subject = a.address || a.contractaddress || a.contractaddresses || a.txhash || (Array.isArray(a.symbols) ? a.symbols.join(', ') : a.symbols)
  const chain = a.chainid || a.chainId || a.chain || a.network
  const detail = [short(String(subject || ''), 46), chain && String(chain) !== '1' && chain !== 'mainnet' ? `chain ${chain}` : ''].filter(Boolean).join(' · ') || undefined
  return { label: SERVICE_TOOL_LABELS[tool] || `Looking up on ${svc}`, detail: SERVICE_TOOL_LABELS[tool] ? detail : [tool, detail].filter(Boolean).join(' · ') }
}

const PANEL_OF: Record<string, string> = {
  solidity_compile: 'solidity', set_compiler_config: 'solidity', get_compilation_result: 'solidity',
  deploy_contract: 'udapp', call_contract: 'udapp', send_transaction: 'udapp', simulate_transaction: 'udapp',
  set_execution_environment: 'udapp', get_deployed_contracts: 'udapp', get_user_accounts: 'udapp', set_selected_account: 'udapp',
  start_debug_session: 'debugger',
  create_workspace: 'filePanel', switch_workspace: 'filePanel',
  git_init: 'dgit', git_commit: 'dgit', git_checkout: 'dgit', git_push: 'dgit', git_pull: 'dgit',
  generate_dapp: 'quick-dapp-v2', generate_graph_dapp: 'quick-dapp-v2', generate_zk_dapp: 'quick-dapp-v2', generate_noir_zk_dapp: 'quick-dapp-v2', update_dapp: 'quick-dapp-v2'
}
/** Steps whose file is worth showing in the editor; reads are too frequent to follow. */
const FILE_FOLLOW_TOOLS = new Set(['file_write', 'file_replace', 'open_file', 'solidity_compile', 'run_script'])
/** Steps that can send a transaction, so a real network asks for a wallet confirmation. */
export const TX_TOOLS = new Set(['deploy_contract', 'call_contract', 'send_transaction', 'run_script'])

/** Where a step happens in the IDE: the file it changes and/or the plugin panel it uses. */
export function activityTarget(tool: string, args: any = {}): ClaudeActivityTarget | undefined {
  const a = args || {}
  const file = a.path || a.filePath || a.file || a.fileName
  const target: ClaudeActivityTarget = {}
  if (typeof file === 'string' && file && (FILE_FOLLOW_TOOLS.has(tool) || /^file_|read_file/.test(tool))) target.file = file
  if (tool === 'workspace_write_files') {
    const first = Object.keys(a.files || {})[0]
    if (first) target.file = first
  }
  if (PANEL_OF[tool]) target.panel = PANEL_OF[tool]
  return target.file || target.panel ? target : undefined
}

/** Follow Claude opens files Claude changes, not every file it reads. */
export function followsFile(tool: string) {
  return FILE_FOLLOW_TOOLS.has(tool) || tool === 'workspace_write_files'
}
