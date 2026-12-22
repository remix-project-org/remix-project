/**
 * Harness-driven checklist audit.
 */

import { CHECKLIST_PASS_TASK, OPEN_ENDED_PASS_TASK } from '../inferencers/deepagent/prompts/system/lightPrompts'

/** Prefix of generative-UI actions the chat routes to the harness instead of the model. */
export const HARNESS_ACTION_PREFIX = 'remix_harness:'

/** Above this many items a checklist is audited in batches, merged into one report. */
export const CHECKLIST_BATCH_SIZE = 15

/** Reports sent to one summary call; more are summarized in groups first, so the prompt stays inside the context window. */
export const SUMMARY_GROUP_SIZE = 8

/** Checklists audited at the same time. */
export const CHECKLIST_AUDIT_CONCURRENCY = 6

/** The whole-contract pass every run adds beside its checklists, for exploits no checklist names. */
export const OPEN_ENDED_PASS = 'open_ended'

export interface ChecklistAuditJob {
  contract: string
  /** The audited .sol file. */
  file: string
  /** Folder holding the checklist files, e.g. audits/<Contract>. */
  checklistDir: string
  /** Checklist file names without .md. */
  checklists: string[]
  run: string
  /** The model requested for the audit (the chat model), for report headers when the served one is unknown. */
  model?: string
  /** Why the contract did not compile, when it did not. */
  compileError?: string
}

/**
 * A model answer, with the model that actually served it when the provider
 * says so, and `truncated` when it stopped at the output limit.
 */
export type AuditAnswer = string | { text: string, model?: string, truncated?: boolean }

export interface ChecklistAuditIO {
  readFile: (path: string) => Promise<string>
  writeFile: (path: string, content: string) => Promise<void>
  exists: (path: string) => Promise<boolean>
  /** One fresh-context audit of a checklist (or batch of it); returns the report body. Errors with `fatal: true` are never retried on fewer items. */
  audit: (task: string) => Promise<AuditAnswer>
  /** Builds summary.md from the open-ended report and every checklist report. */
  summarize: (reports: string) => Promise<AuditAnswer>
  progress?: (event: AuditProgressEvent) => void
}

/**
 * One step of a run, for a progress view that shows every pass in one place.
 * `summary` is the pass name of the summary.md step.
 */
export type AuditProgressEvent =
  | { pass: string, state: 'running' | 'done' | 'failed', detail?: string }
  | { stopped: string }

export interface ChecklistAuditResult {
  done: string[]
  failed: { checklist: string, error: string }[]
  /** Set only when every pass of the job has a report and summary.md was written. */
  summaryPath?: string
}

export const runFolder = (job: ChecklistAuditJob): string => `audit_reports/${job.contract}/${job.run}`
// The open-ended report is named apart so the modal's resume count stays a count of checklist reports.
export const reportPath = (job: ChecklistAuditJob, pass: string): string =>
  `${runFolder(job)}/${pass === OPEN_ENDED_PASS ? 'open_ended_audit_report.md' : `${pass}_security_audit_report.md`}`
/** Every pass of a run: the open-ended one, then the checklists. */
export const auditPasses = (job: ChecklistAuditJob): string[] => [OPEN_ENDED_PASS, ...job.checklists.filter(c => c !== OPEN_ENDED_PASS)]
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
    // Names become file paths: a saved job may only point inside audits/ and name plain files.
    const safeName = (c: unknown) => typeof c === 'string' && /^[^/\\]+$/.test(c) && c !== '.' && c !== '..'
    const valid = job?.contract === match[1] && job?.run === match[2] && typeof job.file === 'string' &&
      typeof job.checklistDir === 'string' && /^audits\/[A-Za-z0-9_-]+$/.test(job.checklistDir) && Array.isArray(job.checklists) && job.checklists.every(safeName)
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
  `${CHECKLIST_PASS_TASK}\n\nCHECKLIST: ${checklist}` + (partial ? ' (one part of a larger checklist; answer only the items below)' : '') +
  `\n\n${items.join('---\n')}`

/** The answer's text; the serving model, if reported, is added to `served`. */
const answerText = (answer: AuditAnswer, served: Set<string>): string => {
  if (typeof answer === 'string') return answer.trim()
  if (answer?.model) served.add(answer.model)
  // A cut-off report is not a report: fail it, so a checklist batch is split and retried.
  if (answer?.truncated) throw new Error('the answer was cut off at the output limit')
  return (answer?.text ?? '').trim()
}

/**
 * Items a checklist answer covered, counted by their Status lines (each item
 * must have one). Counting catches a report that skipped items even when the
 * provider did not say it was cut off.
 */
export const answeredItems = (body: string): number => (body.match(/\bstatus\s*:/gi) || []).length

/** The "Model:" line, written by the harness: the models that served the calls, else the one requested. */
const modelLine = (job: ChecklistAuditJob, served: Set<string>): string =>
  served.size ? `Model: ${Array.from(served).join(', ')}\n\n` : job.model ? `Model: ${job.model} (requested; the provider did not report the served model)\n\n` : ''

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)) || 'unknown error'

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await run(queue.shift() as T)
  }))
}

/**
 * Audit `only` (default: the open-ended pass and every checklist of the job)
 * and write summary.md once all of the job's reports exist. A checklist whose report is already on disk
 * is skipped, so a resumed or retried run only redoes what is missing.
 */
export async function runChecklistAudit(job: ChecklistAuditJob, io: ChecklistAuditIO, only?: string[]): Promise<ChecklistAuditResult> {
  const result: ChecklistAuditResult = { done: [], failed: []}
  const passes = auditPasses(job)
  const targets = only ? passes.filter(c => only.includes(c)) : passes
  await io.writeFile(jobPath(job), JSON.stringify(job, null, 2))
  const pending: string[] = []
  for (const pass of passes) {
    // Reported in an earlier run: shown as done, never redone.
    if (await io.exists(reportPath(job, pass))) {
      if (targets.includes(pass)) result.done.push(pass)
      io.progress?.({ pass, state: 'done', detail: 'already reported' })
    } else if (targets.includes(pass)) pending.push(pass)
  }

  /** Audit some items; a failed pass on several items is halved and retried, down to one item. */
  const auditItems = async (checklist: string, items: string[], partial: boolean, served: Set<string>): Promise<string[]> => {
    try {
      const body = answerText(await io.audit(checklistTask(checklist, items, partial)), served)
      if (!body) throw new Error('empty answer')
      // Only real items carry a Status box; a file with none is sent whole and not counted.
      const expected = items.every(item => item.includes('**Status:**')) ? items.length : 0
      const answered = answeredItems(body)
      if (answered < expected) throw new Error(`answered ${answered} of ${expected} items`)
      return [body]
    } catch (e) {
      // Credit, auth and abort errors fail the same way on any size; splitting would only multiply them.
      if (items.length < 2 || (e as any)?.fatal) throw e
      const mid = Math.ceil(items.length / 2)
      return [...await auditItems(checklist, items.slice(0, mid), true, served), ...await auditItems(checklist, items.slice(mid), true, served)]
    }
  }

  /** The open-ended pass is one call over the whole contract: there are no items to split. */
  const auditOpenEnded = async (served: Set<string>): Promise<string[]> => {
    const body = answerText(await io.audit(OPEN_ENDED_PASS_TASK), served)
    if (!body) throw new Error('empty answer')
    return [body]
  }

  // Set by the first credit, auth or abort error: the passes not started yet are skipped, not called.
  let stopped: string | null = null

  const auditOne = async (checklist: string) => {
    if (stopped) {
      result.failed.push({ checklist, error: `not started: ${stopped}` })
      io.progress?.({ pass: checklist, state: 'failed', detail: 'not started' })
      return
    }
    io.progress?.({ pass: checklist, state: 'running' })
    try {
      const parts: string[] = []
      const served = new Set<string>()
      if (checklist === OPEN_ENDED_PASS) parts.push(...await auditOpenEnded(served))
      else {
        const batches = splitChecklistItems(await io.readFile(`${job.checklistDir}/${checklist}.md`))
        for (const batch of batches) parts.push(...await auditItems(checklist, batch, batches.length > 1, served))
      }
      const title = checklist === OPEN_ENDED_PASS ? 'Open-ended pass' : checklist
      const header = `# Security Audit Report — ${title}\n\n` + modelLine(job, served) +
        `Contract: ${job.contract} (${job.file})\n\n`
      const path = reportPath(job, checklist)
      await io.writeFile(path, header + parts.join('\n\n'))
      if (!(await io.exists(path))) throw new Error('the report was not found on disk after writing it')
      result.done.push(checklist)
      io.progress?.({ pass: checklist, state: 'done', detail: path })
    } catch (e) {
      result.failed.push({ checklist, error: errorText(e) })
      io.progress?.({ pass: checklist, state: 'failed', detail: errorText(e) })
      if ((e as any)?.fatal && !stopped) {
        stopped = errorText(e)
        io.progress?.({ stopped })
      }
    }
  }

  // The first call alone writes the provider's prompt cache for the shared
  // contract prefix; the parallel ones after it read from that cache. The
  // first one is a checklist so the long open-ended pass starts in the pool.
  const warm = pending.find(c => c !== OPEN_ENDED_PASS) ?? pending[0]
  if (warm) await auditOne(warm)
  await pool(pending.filter(c => c !== warm), CHECKLIST_AUDIT_CONCURRENCY, auditOne)

  for (const pass of passes) {
    if (!(await io.exists(reportPath(job, pass)))) return result
  }
  io.progress?.({ pass: 'summary', state: 'running' })
  try {
    const reports = await Promise.all(passes.map(async c => `## ${reportPath(job, c)}\n\n${await io.readFile(reportPath(job, c))}`))
    const served = new Set<string>()
    const summarizeAll = async (parts: string[]): Promise<string> => {
      if (parts.length <= SUMMARY_GROUP_SIZE) return answerText(await io.summarize(parts.join('\n\n---\n\n')), served)
      const groups: string[][] = []
      for (let i = 0; i < parts.length; i += SUMMARY_GROUP_SIZE) groups.push(parts.slice(i, i + SUMMARY_GROUP_SIZE))
      const partials = await Promise.all(groups.map(async g => answerText(await io.summarize(g.join('\n\n---\n\n')), served)))
      return summarizeAll(partials.map((s, i) => `## Part ${i + 1} of ${partials.length}\n\n${s}`))
    }
    const summary = await summarizeAll(reports)
    if (!summary) throw new Error('empty summary')
    const path = summaryPath(job)
    await io.writeFile(path, `# Audit Summary — ${job.contract}\n\n` + modelLine(job, served) + summary)
    if (!(await io.exists(path))) throw new Error('summary.md was not found on disk after writing it')
    result.summaryPath = path
    io.progress?.({ pass: 'summary', state: 'done', detail: path })
  } catch (e) {
    result.failed.push({ checklist: 'summary', error: errorText(e) })
    io.progress?.({ pass: 'summary', state: 'failed', detail: errorText(e) })
  }
  return result
}
