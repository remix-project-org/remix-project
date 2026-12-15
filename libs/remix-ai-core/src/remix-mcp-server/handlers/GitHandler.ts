/**
 * Git for the open workspace, through the same dgitApi the Git panel uses:
 * status, init, commit, branch checkout/creation, push and pull.
 */
import { Plugin } from '@remixproject/engine'
import { IMCPToolResult } from '../../types/mcp'
import { BaseToolHandler } from '../registry/RemixToolRegistry'
import { ToolCategory, RemixToolDefinition } from '../types/mcpTools'

type StatusRow = [string, number, number, number]
interface Remote { name: string, url: string }

const SETTINGS_HINT = 'Ask the user to set their GitHub username and email (and a GitHub token to push or pull private repos) in Remix: Settings → GitHub, or in the Git panel.'

/** isomorphic-git statusMatrix row → what the Git panel would show; null when unchanged. */
export function describeStatus([, head, workdir, stage]: StatusRow): string | null {
  const key = `${head}${workdir}${stage}`
  switch (key) {
  case '111': return null
  case '020': return 'untracked'
  case '022': return 'added'
  case '023': return 'added, modified since'
  case '121': return 'modified'
  case '122': return 'modified, staged'
  case '123': return 'modified, staged, modified since'
  case '101': return 'deleted'
  case '100': return 'deleted, staged'
  case '120': return 'deleted, staged (file still on disk)'
  case '110': return 'staged for removal (file still on disk)'
  default: return `changed (${key})`
  }
}

async function isGitRepo(plugin: Plugin): Promise<boolean> {
  const current = (await plugin.call('filePanel', 'getCurrentWorkspace'))?.name
  const ws = ((await plugin.call('filePanel', 'getWorkspacesForPlugin')) || []).find((w: any) => w.name === current)
  if (ws?.isGitRepo) return true
  return !!(await plugin.call('fileManager', 'exists', '.git').catch(() => false))
}

async function changes(plugin: Plugin): Promise<{ path: string, state: string }[]> {
  const rows: StatusRow[] = (await plugin.call('dgitApi', 'status', { ref: 'HEAD', filepaths: ['.'] as string[] } as any)) || []
  return rows.map(r => ({ path: r[0], state: describeStatus(r) })).filter(r => r.state)
}

async function currentBranch(plugin: Plugin): Promise<string> {
  const b = await plugin.call('dgitApi', 'currentbranch' as any).catch(() => null)
  return b?.name || ''
}

async function pickRemote(plugin: Plugin, name?: string): Promise<Remote | null> {
  const remotes: Remote[] = (await plugin.call('dgitApi', 'remotes').catch(() => [])) || []
  if (name) return remotes.find(r => r.name === name) || null
  return remotes.find(r => r.name === 'origin') || remotes[0] || null
}

abstract class GitTool extends BaseToolHandler {
  protected async requireRepo(plugin: Plugin): Promise<string | null> {
    return (await isGitRepo(plugin)) ? null : 'This workspace is not a git repository. Call git_init to make it one (or clone a repository instead).'
  }
}

export class GitStatusHandler extends GitTool {
  name = 'git_status'
  description = 'Git status of the open workspace, as the Git panel shows it: current branch, local branches, remotes, changed files and the latest commits. Tells you when the workspace is not a git repository yet.'
  inputSchema = {
    type: 'object',
    properties: { commits: { type: 'number', description: 'How many recent commits to include (default 5)' } }
  }

  getPermissions(): string[] {
    return ['file:read']
  }

  async execute(args: { commits?: number }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const notRepo = await this.requireRepo(plugin)
      if (notRepo) return this.createSuccessResult(notRepo)
      const [branch, branches, remotes, changed, log] = await Promise.all([
        currentBranch(plugin),
        plugin.call('dgitApi', 'branches' as any).catch(() => []),
        plugin.call('dgitApi', 'remotes').catch(() => []),
        changes(plugin),
        plugin.call('dgitApi', 'log', { ref: 'HEAD', depth: Math.max(1, Math.min(args?.commits || 5, 30)) } as any).catch(() => [])
      ])
      const lines = [
        `Branch: ${branch || '(detached or no commits yet)'}`,
        `Local branches: ${((branches as any[]) || []).filter(b => !b?.remote?.name).map(b => b.name).join(', ') || '-'}`,
        `Remotes: ${((remotes as Remote[]) || []).map(r => `${r.name} ${r.url}`).join(', ') || 'none'}`,
        changed.length ? `Changes (${changed.length}):\n${changed.slice(0, 100).map(c => `  ${c.state}: ${c.path}`).join('\n')}${changed.length > 100 ? `\n  … ${changed.length - 100} more` : ''}` : 'Working tree clean.',
        ((log as any[]) || []).length ? `Recent commits:\n${(log as any[]).map(c => `  ${c.oid.slice(0, 7)} ${(c.commit?.message || '').split('\n')[0]} (${c.commit?.author?.name || '?'})`).join('\n')}` : 'No commits yet.'
      ]
      return this.createSuccessResult(lines.join('\n'))
    } catch (error) {
      return this.createErrorResult(`git status failed: ${error?.message || error}`)
    }
  }
}

export class GitInitHandler extends GitTool {
  name = 'git_init'
  description = 'Make the open workspace a git repository (Remix\'s "Initialize as git repo"). Default branch main.'
  inputSchema = { type: 'object', properties: { defaultBranch: { type: 'string', description: 'Default branch name (default main)' } } }

  getPermissions(): string[] {
    return ['file:write']
  }

  async execute(args: { defaultBranch?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      if (await isGitRepo(plugin)) return this.createSuccessResult('Already a git repository. Use git_status.')
      await plugin.call('dgitApi', 'init', { defaultBranch: args?.defaultBranch || 'main' } as any)
      return this.createSuccessResult(`Initialized a git repository on branch ${args?.defaultBranch || 'main'}. Commit with git_commit.`)
    } catch (error) {
      return this.createErrorResult(`git init failed: ${error?.message || error}`)
    }
  }
}

export class GitCommitHandler extends GitTool {
  name = 'git_commit'
  description = 'Stage and commit changes in the open workspace. Without files, commits every change (new, modified and deleted files), like "commit all" in the Git panel. The author is the GitHub name/email from the user\'s Remix settings.'
  inputSchema = {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Commit message' },
      files: { type: 'array', items: { type: 'string' }, description: 'Only commit these paths (default: all changes)' }
    },
    required: ['message']
  }

  getPermissions(): string[] {
    return ['file:write']
  }

  validate(args: { message: string }): boolean | string {
    return this.validateRequired(args, ['message'])
  }

  async execute(args: { message: string, files?: string[] }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const notRepo = await this.requireRepo(plugin)
      if (notRepo) return this.createErrorResult(notRepo)
      const [name, email] = await Promise.all([
        plugin.call('config' as any, 'getAppParameter' as any, 'settings/github-user-name'),
        plugin.call('config' as any, 'getAppParameter' as any, 'settings/github-email')
      ])
      if (!name || !email) return this.createErrorResult(`No commit author is set. ${SETTINGS_HINT}`)

      const wanted = args.files?.length ? new Set(args.files.map(f => f.replace(/^\.?\//, ''))) : null
      const pending = (await changes(plugin)).filter(c => !wanted || wanted.has(c.path))
      if (wanted) {
        const unknown = [...wanted].filter(f => !pending.some(c => c.path === f))
        if (unknown.length) return this.createErrorResult(`No changes to commit in: ${unknown.join(', ')}. Call git_status to see what changed.`)
      }
      if (!pending.length) return this.createSuccessResult('Nothing to commit: the working tree is clean.')

      for (const c of pending) {
        if (c.state.startsWith('deleted')) await plugin.call('dgitApi', 'rm', { filepath: c.path } as any)
        else await plugin.call('dgitApi', 'add', { filepath: c.path } as any)
      }
      const sha: string = await plugin.call('dgitApi', 'commit', { author: { name, email }, message: args.message } as any)
      return this.createSuccessResult({ success: true, commit: (sha || '').slice(0, 7), branch: await currentBranch(plugin), files: pending.map(c => c.path) })
    } catch (error) {
      return this.createErrorResult(`git commit failed: ${error?.message || error}`)
    }
  }
}

export class GitCheckoutHandler extends GitTool {
  name = 'git_checkout'
  description = 'Switch the open workspace to another branch, or create a new branch from the current one and switch to it (create: true). git_status lists the branches.'
  inputSchema = {
    type: 'object',
    properties: {
      branch: { type: 'string', description: 'Branch name' },
      create: { type: 'boolean', description: 'Create the branch first (default false)' }
    },
    required: ['branch']
  }

  getPermissions(): string[] {
    return ['file:write']
  }

  validate(args: { branch: string }): boolean | string {
    return this.validateRequired(args, ['branch'])
  }

  async execute(args: { branch: string, create?: boolean }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const notRepo = await this.requireRepo(plugin)
      if (notRepo) return this.createErrorResult(notRepo)
      const branches: any[] = (await plugin.call('dgitApi', 'branches' as any).catch(() => [])) || []
      const exists = branches.some(b => b.name === args.branch && !b?.remote?.name)
      if (args.create) {
        if (exists) return this.createErrorResult(`Branch "${args.branch}" already exists; call git_checkout without create to switch to it.`)
        await plugin.call('dgitApi', 'branch', { ref: args.branch, checkout: true, refresh: true } as any)
      } else {
        if (!exists && !branches.some(b => b.name === args.branch)) {
          return this.createErrorResult(`No branch "${args.branch}". Branches: ${branches.map(b => b.name).join(', ') || 'none'}. Use create: true to make it.`)
        }
        const dirty = (await changes(plugin)).filter(c => c.state !== 'untracked')
        if (dirty.length) return this.createErrorResult(`There are uncommitted changes (${dirty.map(c => c.path).slice(0, 5).join(', ')}${dirty.length > 5 ? ', …' : ''}). Commit them with git_commit first, or ask the user.`)
        await plugin.call('dgitApi', 'checkout', { ref: args.branch, refresh: true } as any)
      }
      return this.createSuccessResult(`${args.create ? 'Created and switched to' : 'Switched to'} branch ${args.branch}.`)
    } catch (error) {
      return this.createErrorResult(`git checkout failed: ${error?.message || error}`)
    }
  }
}

abstract class GitSyncHandler extends GitTool {
  inputSchema = {
    type: 'object',
    properties: {
      remote: { type: 'string', description: 'Remote name (default origin, or the only remote)' },
      branch: { type: 'string', description: 'Branch (default: the current branch)' }
    }
  }

  getPermissions(): string[] {
    return ['file:write']
  }

  protected async target(plugin: Plugin, args: { remote?: string, branch?: string }): Promise<{ remote: Remote, ref: { name: string, remote: Remote } } | string> {
    const notRepo = await this.requireRepo(plugin)
    if (notRepo) return notRepo
    const remote = await pickRemote(plugin, args?.remote)
    if (!remote) return args?.remote ? `No remote named "${args.remote}". Call git_status for the remotes.` : 'This repository has no remote. The user can add one in the Git panel (Remotes).'
    const branch = args?.branch || await currentBranch(plugin)
    if (!branch) return 'No current branch (no commits yet?). Commit first with git_commit.'
    return { remote, ref: { name: branch, remote } }
  }

  protected explain(error: any, verb: string): string {
    const msg = String(error?.message || error)
    if (/401|403|auth|credential|permission/i.test(msg)) return `${verb} was refused by the remote (${msg}). ${SETTINGS_HINT}`
    return `${verb} failed: ${msg}`
  }
}

export class GitPushHandler extends GitSyncHandler {
  name = 'git_push'
  description = 'Push the current branch (or the given one) to its remote, like Push in the Git panel. Uses the GitHub token from the user\'s Remix settings. Tell the user before pushing.'

  async execute(args: { remote?: string, branch?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const t = await this.target(plugin, args)
      if (typeof t === 'string') return this.createErrorResult(t)
      await plugin.call('dgitApi', 'push', { remote: t.remote, ref: t.ref } as any)
      return this.createSuccessResult(`Pushed ${t.ref.name} to ${t.remote.name} (${t.remote.url}).`)
    } catch (error) {
      return this.createErrorResult(this.explain(error, 'Push'))
    }
  }
}

export class GitPullHandler extends GitSyncHandler {
  name = 'git_pull'
  description = 'Pull the current branch (or the given one) from its remote into the workspace, like Pull in the Git panel.'

  async execute(args: { remote?: string, branch?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      const t = await this.target(plugin, args)
      if (typeof t === 'string') return this.createErrorResult(t)
      await plugin.call('dgitApi', 'pull', { remote: t.remote, ref: t.ref } as any)
      return this.createSuccessResult(`Pulled ${t.ref.name} from ${t.remote.name}. Call git_status to see the latest commits.`)
    } catch (error) {
      return this.createErrorResult(this.explain(error, 'Pull'))
    }
  }
}

export function createGitTools(): RemixToolDefinition[] {
  return [new GitStatusHandler(), new GitInitHandler(), new GitCommitHandler(), new GitCheckoutHandler(), new GitPushHandler(), new GitPullHandler()].map(h => ({
    name: h.name,
    description: h.description,
    inputSchema: h.inputSchema,
    category: ToolCategory.GIT,
    permissions: h.getPermissions(),
    handler: h
  }))
}
