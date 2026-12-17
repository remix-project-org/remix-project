import { aiIsVulnerable, remixModuleKey, remixSeverity, slitherNativeSeverity, slitherSeverity, solhintSeverity } from './severity'
import { Position, Range, RawFinding, Severity } from './types'
import { isDependencyPath, SlitherReport } from '@remix/remix-ai-core/slither'

// Shared with the AI audit's slither_scan tool, so both send and read Slither the same way.
export { relativePath, relativeImports, parseSlitherAnalysis, isDependencyPath } from '@remix/remix-ai-core/slither'
export type { SlitherDetector, SlitherReport } from '@remix/remix-ai-core/slither'

/** Converts a solc byte offset into a 0-based line/column in `content`. */
export function offsetToPosition (content: string, byteOffset: number): Position {
  let line = 0
  let column = 0
  let bytes = 0
  for (const char of content) {
    if (bytes >= byteOffset) break
    const code = char.codePointAt(0)
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (char === '\n') {
      line++
      column = 0
    } else {
      column++
    }
  }
  return { line, column }
}

export function offsetsToRange (content: string, start: number, length: number): Range | undefined {
  if (content === undefined || isNaN(start) || start < 0) return undefined
  return { start: offsetToPosition(content, start), end: offsetToPosition(content, start + Math.max(length, 0)) }
}

type Sources = Record<string, { content?: string }>
type CompiledSources = Record<string, { id?: number }>

/** Source file name for a solc source index, using the ids in the compilation output. */
export function sourceNameForIndex (index: number, compiledSources: CompiledSources): string | undefined {
  const names = Object.keys(compiledSources || {})
  return names.find((name) => compiledSources[name]?.id === index) ?? names[index]
}

/** Parses a solc "start:length:fileIndex" location. */
export function rangeFromSrc (src: string, sources: Sources, compiledSources: CompiledSources): { file?: string, range?: Range } {
  if (!src) return {}
  const [start, length, index] = src.split(':').map((n) => parseInt(n))
  const file = sourceNameForIndex(index, compiledSources)
  if (!file) return {}
  return { file, range: offsetsToRange(sources?.[file]?.content, start, length) }
}

export interface CompilerError {
  severity: 'error' | 'warning' | 'info'
  type?: string
  message: string
  formattedMessage?: string
  sourceLocation?: { file: string, start: number, end: number }
}

export function compilerMessages (errors: CompilerError[], sources: Sources): { errors: RawFinding[], warnings: RawFinding[] } {
  const result = { errors: [] as RawFinding[], warnings: [] as RawFinding[] }
  for (const error of errors || []) {
    if (error.severity === 'info') continue
    const location = error.sourceLocation
    const finding: RawFinding = {
      source: 'compiler',
      severity: error.severity === 'error' ? 'high' : 'low',
      rule: error.type,
      title: error.type || (error.severity === 'error' ? 'Error' : 'Warning'),
      message: error.message,
      file: location?.file,
      range: location ? offsetsToRange(sources?.[location.file]?.content, location.start, location.end - location.start) : undefined,
      nativeSeverity: error.severity
    }
    if (error.severity === 'error') result.errors.push(finding)
    else result.warnings.push(finding)
  }
  return result
}

export interface RemixAnalysisReport {
  name: string
  report: { warning: string, location?: string, more?: string, error?: string }[]
}

export function remixFindings (reports: RemixAnalysisReport[], sources: Sources, compiledSources: CompiledSources): RawFinding[] {
  const findings: RawFinding[] = []
  for (const result of reports || []) {
    for (const item of result.report || []) {
      if (item.error) continue // internal error in an analyzer module, not a finding
      const { file, range } = rangeFromSrc(item.location, sources, compiledSources)
      findings.push({
        source: 'remix',
        severity: remixSeverity(result.name),
        rule: remixModuleKey(result.name),
        title: result.name.replace(/:\s*$/, ''),
        message: stripHtml(item.warning),
        file,
        range
      })
    }
  }
  return findings
}

export interface SolhintHint {
  type: string
  line: number // 0-based
  column: number // 1-based (solhint)
  message: string
  ruleId: string
}

export function solhintFindings (hints: SolhintHint[], file: string): RawFinding[] {
  return (hints || []).map((hint) => {
    const column = Math.max((hint.column || 1) - 1, 0)
    return {
      source: 'solhint',
      severity: solhintSeverity(hint.type),
      rule: hint.ruleId,
      title: hint.ruleId,
      message: hint.message,
      file,
      range: { start: { line: hint.line, column }, end: { line: hint.line, column } },
      nativeSeverity: hint.type
    }
  })
}

/**
 * Findings of a Slither report. The service compiles the sources under `src/`, so that prefix is
 * removed to get back the workspace path. A clean run has no `detectors`.
 */
export function slitherFindings (report: SlitherReport): RawFinding[] {
  return (report?.results?.detectors || []).map((item) => {
    const mapping = item.elements?.find((e) => e.source_mapping)?.source_mapping
    let range: Range | undefined
    if (mapping?.lines?.length) {
      const first = mapping.lines[0] - 1
      const last = mapping.lines[mapping.lines.length - 1] - 1
      range = {
        start: { line: first, column: Math.max((mapping.starting_column || 1) - 1, 0) },
        end: { line: last, column: Math.max((mapping.ending_column || 1) - 1, 0) }
      }
    }
    return {
      source: 'slither',
      severity: slitherSeverity(item.impact),
      rule: item.check,
      title: item.check,
      message: (item.description || '').trim(),
      file: mapping ? mapping.filename_relative.replace(/^src\//, '') : undefined,
      range,
      nativeSeverity: slitherNativeSeverity(item.impact, item.confidence)
    }
  })
}

export interface AiSecurityFinding {
  title: string
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info'
  exploitable: boolean
  location?: string
}

export interface AiSecurityAnswer {
  Answer: string
  Reason?: string[]
  Suggestion?: string[] | string
  Findings?: AiSecurityFinding[]
  /** the model that answered */
  Model?: string
}

const AI_SEVERITY: Record<AiSecurityFinding['severity'], Severity> = { critical: 'high', high: 'high', medium: 'medium', low: 'low', info: 'info' }

/** The tag shown next to an AI finding: its own wording, plus the model that answered. */
function aiTag (wording: string, model?: string): string {
  return model ? `${wording} · ${model}` : wording
}

/**
 * Severity comes from each finding, not from the Yes/No answer: a "Yes" whose issues are all
 * guarded is a note, and a "No" still shows the remarks the model made.
 */
export function aiFindings (answer: AiSecurityAnswer, file: string): RawFinding[] {
  if (!answer) return []
  const structured = (answer.Findings || []).filter((f) => f && f.title && f.title.trim())
  if (structured.length) {
    return structured.map((f) => ({
      source: 'ai',
      // an issue the model itself calls unexploitable is a note, whatever it rated it
      severity: f.exploitable ? (AI_SEVERITY[f.severity] || 'medium') : 'info',
      title: f.location ? `${f.title} (${f.location})` : f.title,
      message: f.exploitable ? f.title : `${f.title}\n\nRemixAI judged this not exploitable in the code as written.`,
      file,
      nativeSeverity: aiTag(f.exploitable ? f.severity : `${f.severity}, not exploitable`, answer.Model)
    }))
  }

  // answers without per-issue findings (older model output, the free-text fallback)
  const list = (items: string[]) => items.filter(Boolean).map((item) => `• ${item}`).join('\n')
  if (!aiIsVulnerable(answer.Answer)) {
    return (answer.Reason || []).filter((reason) => reason && reason.trim()).map((reason) => ({
      source: 'ai',
      severity: 'info',
      title: 'RemixAI remark',
      message: reason.trim(),
      file,
      nativeSeverity: aiTag(answer.Answer, answer.Model)
    }))
  }
  const reasons = list(answer.Reason || [])
  const suggestions = list(Array.isArray(answer.Suggestion) ? answer.Suggestion : [answer.Suggestion])
  // a structured "Yes" that lists no findings gives nothing to rate a major issue on
  const unbacked = Array.isArray(answer.Findings)
  return [{
    source: 'ai',
    severity: unbacked ? 'medium' : 'high',
    title: 'RemixAI flagged a possible major vulnerability',
    message: [
      reasons || 'RemixAI gave no details. Run a full security audit to see what it found.',
      suggestions && `Suggestions:\n${suggestions}`
    ].filter(Boolean).join('\n\n'),
    file,
    nativeSeverity: aiTag(answer.Answer, answer.Model)
  }]
}

/** Splits findings into the user's own code and dependencies. */
export function withoutDependencies (findings: RawFinding[]): { own: RawFinding[], dependencyCount: number } {
  const own = findings.filter((f) => !isDependencyPath(f.file))
  return { own, dependencyCount: findings.length - own.length }
}

export function stripHtml (text: string): string {
  return (text || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+\n/g, '\n').trim()
}
