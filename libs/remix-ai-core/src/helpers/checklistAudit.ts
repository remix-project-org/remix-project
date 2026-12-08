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
  /** One fresh-context audit of a checklist (or batch of it); returns the report body. */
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

/**
 * Split a checklist file into batches of at most `size` items. Items are the
 * blocks the modal writes, each ending with a `---` rule and carrying a
 * Status box; the title and any category headings travel with the item after them.
 */
export function splitChecklistItems(markdown: string, size = CHECKLIST_BATCH_SIZE): string[] {
  const items = markdown.split(/^---[ \t]*$/m).filter(part => part.includes('**Status:**'))
  if (items.length <= size) return [markdown]
  const batches: string[] = []
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size).join('---\n'))
  return batches
}

const checklistTask = (job: ChecklistAuditJob, checklist: string, items: string, batch: number, batches: number): string =>
  `CHECKLIST: ${checklist}` + (batches > 1 ? ` (part ${batch + 1} of ${batches}; answer only the items below)` : '') +
  `\n\n${items}`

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
  const pending: string[] = []
  for (const checklist of targets) {
    if (await io.exists(reportPath(job, checklist))) result.done.push(checklist)
    else pending.push(checklist)
  }

  const auditOne = async (checklist: string) => {
    try {
      const batches = splitChecklistItems(await io.readFile(`${job.checklistDir}/${checklist}.md`))
      const parts: string[] = []
      for (let i = 0; i < batches.length; i++) {
        const body = (await io.audit(checklistTask(job, checklist, batches[i], i, batches.length)))?.trim()
        if (!body) throw new Error(batches.length > 1 ? `empty answer for part ${i + 1} of ${batches.length}` : 'empty answer')
        parts.push(body)
      }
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
