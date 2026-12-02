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
}

export interface ClaudeActivityState {
  items: ClaudeActivityItem[]
  working: boolean
  paused: boolean
  sessionStartedAt: number | null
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
  case 'remix_skill': case 'remix_skills_list': case 'remix_guide': return { label: 'Reading Remix know-how' }
  case 'switch_model': return { label: 'Switching the AI model' }
  default: return { label: tool.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()) }
  }
}
