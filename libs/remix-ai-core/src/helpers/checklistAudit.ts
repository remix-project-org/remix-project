/**
 * Harness-driven checklist audit.
 */

/** Prefix of generative-UI actions the chat routes to the harness instead of the model. */
export const HARNESS_ACTION_PREFIX = 'remix_harness:'

/** Above this many items a checklist is audited in batches, merged into one report. */
export const CHECKLIST_BATCH_SIZE = 15

/** Checklists audited at the same time. */
export const CHECKLIST_AUDIT_CONCURRENCY = 3

export interface ChecklistAuditJob {
  contract: string
  /** The audited .sol file. */
  file: string
  /** Folder holding the checklist files, e.g. audits/<Contract>. */
  checklistDir: string
  /** Checklist file names without .md. */
  checklists: string[]
  run: string
  model?: string
  /** Why the contract did not compile, when it did not. */
  compileError?: string
}

export interface ChecklistAuditIO {
  readFile: (path: string) => Promise<string>
  writeFile: (path: string, content: string) => Promise<void>
  exists: (path: string) => Promise<boolean>
  /** One fresh-context audit of a checklist (or batch of it); returns the report body. Errors with `fatal: true` are never retried on fewer items. */
  audit: (task: string) => Promise<string>
  /** Builds summary.md from every checklist report. */
  summarize: (reports: string) => Promise<string>
  progress?: (message: string) => void
}

export interface ChecklistAuditResult {
  done: string[]
  failed: { checklist: string, error: string }[]
  /** Set only when every checklist of the job has a report and summary.md was written. */
  summaryPath?: string
}

export const runFolder = (job: ChecklistAuditJob): string => `audit_reports/${job.contract}/${job.run}`
export const reportPath = (job: ChecklistAuditJob, checklist: string): string => `${runFolder(job)}/${checklist}_security_audit_report.md`
export const summaryPath = (job: ChecklistAuditJob): string => `${runFolder(job)}/summary.md`
/** The job saved in its run folder, so retry and audience buttons still work after a reload. */
export const jobPath = (job: Pick<ChecklistAuditJob, 'contract' | 'run'>): string => `${runFolder(job as ChecklistAuditJob)}/audit-job.json`
export const jobKey = (job: Pick<ChecklistAuditJob, 'contract' | 'run'>): string => `${job.contract}/${job.run}`

/**
 * Load a job from its run folder by `<contract>/<run>` key. A button carries
 * only this key; everything the run does comes from the saved file, so a
 * model-made button can at most re-run an audit the user already has on disk.
 */
export async function loadChecklistAuditJob(key: string, io: Pick<ChecklistAuditIO, 'readFile' | 'exists'>): Promise<ChecklistAuditJob | null> {
  // Same alphabet as the contract folder names auditTaxonomy writes.
  const match = /^([A-Za-z0-9_-]+)\/(run-\d{4}-\d{2}-\d{2}-\d{6})$/.exec(String(key))
  if (!match) return null
  const path = jobPath({ contract: match[1], run: match[2] })
  try {
    if (!(await io.exists(path))) return null
    const job = JSON.parse(await io.readFile(path))
    const valid = job?.contract === match[1] && job?.run === match[2] && typeof job.file === 'string' &&
      typeof job.checklistDir === 'string' && Array.isArray(job.checklists) && job.checklists.every((c: unknown) => typeof c === 'string')
    return valid ? job : null
  } catch (e) {
    return null
  }
}

/**
 * Split a checklist file into batches of at most `size` items. Items are the
 * blocks the modal writes, each ending with a `---` rule and carrying a
 * Status box; the title and any category headings travel with the item after them.
 * A file with no recognisable items is one batch holding the whole file.
 */
export function splitChecklistItems(markdown: string, size = CHECKLIST_BATCH_SIZE): string[][] {
  const items = markdown.split(/^---[ \t]*$/m).filter(part => part.includes('**Status:**'))
  if (items.length <= size) return [items.length ? items : [markdown]]
  const batches: string[][] = []
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size))
  return batches
}

const checklistTask = (checklist: string, items: string[], partial: boolean): string =>
  `CHECKLIST: ${checklist}` + (partial ? ' (one part of a larger checklist; answer only the items below)' : '') +
  `\n\n${items.join('---\n')}`

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)) || 'unknown error'

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await run(queue.shift() as T)
  }))
}

/**
 * Audit `only` (default: every checklist of the job) and write summary.md once
 * all of the job's reports exist. A checklist whose report is already on disk
 * is skipped, so a resumed or retried run only redoes what is missing.
 */
export async function runChecklistAudit(job: ChecklistAuditJob, io: ChecklistAuditIO, only?: string[]): Promise<ChecklistAuditResult> {
  const result: ChecklistAuditResult = { done: [], failed: []}
  const targets = only ? job.checklists.filter(c => only.includes(c)) : job.checklists
  await io.writeFile(jobPath(job), JSON.stringify(job, null, 2))
  const pending: string[] = []
  for (const checklist of targets) {
    if (await io.exists(reportPath(job, checklist))) result.done.push(checklist)
    else pending.push(checklist)
  }

  /** Audit some items; a failed pass on several items is halved and retried, down to one item. */
  const auditItems = async (checklist: string, items: string[], partial: boolean): Promise<string[]> => {
    try {
      const body = (await io.audit(checklistTask(checklist, items, partial)))?.trim()
      if (!body) throw new Error('empty answer')
      return [body]
    } catch (e) {
      // Credit, auth and abort errors fail the same way on any size; splitting would only multiply them.
      if (items.length < 2 || (e as any)?.fatal) throw e
      const mid = Math.ceil(items.length / 2)
      return [...await auditItems(checklist, items.slice(0, mid), true), ...await auditItems(checklist, items.slice(mid), true)]
    }
  }

  const auditOne = async (checklist: string) => {
    try {
      const batches = splitChecklistItems(await io.readFile(`${job.checklistDir}/${checklist}.md`))
      const parts: string[] = []
      for (const batch of batches) parts.push(...await auditItems(checklist, batch, batches.length > 1))
      const header = `# Security Audit Report — ${checklist}\n\n` + (job.model ? `Model: ${job.model}\n\n` : '') +
        `Contract: ${job.contract} (${job.file})\n\n`
      const path = reportPath(job, checklist)
      await io.writeFile(path, header + parts.join('\n\n'))
      if (!(await io.exists(path))) throw new Error('the report was not found on disk after writing it')
      result.done.push(checklist)
      io.progress?.(`Wrote \`${path}\` (${result.done.length} of ${job.checklists.length}).`)
    } catch (e) {
      result.failed.push({ checklist, error: errorText(e) })
      io.progress?.(`Checklist \`${checklist}\` failed: ${errorText(e)}`)
    }
  }

  // The first call alone writes the provider's prompt cache for the shared
  // contract prefix; the parallel ones after it read from that cache.
  if (pending.length) await auditOne(pending[0])
  await pool(pending.slice(1), CHECKLIST_AUDIT_CONCURRENCY, auditOne)

  for (const checklist of job.checklists) {
    if (!(await io.exists(reportPath(job, checklist)))) return result
  }
  try {
    const reports = await Promise.all(job.checklists.map(async c => `## ${c}\n\n${await io.readFile(reportPath(job, c))}`))
    const summary = (await io.summarize(reports.join('\n\n---\n\n')))?.trim()
    if (!summary) throw new Error('empty summary')
    const path = summaryPath(job)
    await io.writeFile(path, `# Audit Summary — ${job.contract}\n\n` + (job.model ? `Model: ${job.model}\n\n` : '') + summary)
    if (!(await io.exists(path))) throw new Error('summary.md was not found on disk after writing it')
    result.summaryPath = path
  } catch (e) {
    result.failed.push({ checklist: 'summary', error: errorText(e) })
  }
  return result
}
