/**
 * Slither helpers shared by the pre-deploy checks panel and the AI audit's
 * slither_scan tool: how the sources are sent to the hosted Slither service
 * and how its answer is read.
 *
 * Remix runs Slither on the compiled sources with every import made relative.
 * It does not load a repo's slither.config.json, remappings or foundry.toml.
 */

import { getRemixAuthHeader } from '../inferencers/auth'

export interface SlitherDetector {
  check: string
  impact: string
  confidence: string
  description: string
  elements?: {
    type?: string
    name?: string
    source_mapping?: { start: number, length: number, filename_relative: string, lines?: number[], starting_column?: number, ending_column?: number }
  }[]
}

/** Slither's own JSON report (`slither --json`), as returned by the hosted Slither service. */
export interface SlitherReport {
  success: boolean
  error?: string | null
  results?: { detectors?: SlitherDetector[] }
}

/** The relative import path (`./x.sol`, `../a/b.sol`) from the file `from` to the file `to`. */
export function relativePath (from: string, to: string): string {
  const fromDir = from.split('/').slice(0, -1)
  const target = to.split('/')
  let common = 0
  while (common < fromDir.length && common < target.length - 1 && fromDir[common] === target[common]) common++
  const up = fromDir.length - common
  return (up ? '../'.repeat(up) : './') + target.slice(common).join('/')
}

/**
 * The sources with every non-relative import (`@openzeppelin/...`, `contracts/B.sol`) rewritten to a
 * relative path. The Slither service writes the sources under `src/` and builds them with Foundry
 * without remappings, so only relative imports resolve there. Each import's resolved path and position
 * come from the compiled AST; only the quoted path changes, so line numbers stay the same.
 */
export function relativeImports (sources: Record<string, { content: string }>, astSources: Record<string, { ast?: any }> = {}): Record<string, { content: string }> {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const out: Record<string, { content: string }> = {}
  for (const [path, { content }] of Object.entries(sources)) {
    const imports = (astSources[path]?.ast?.nodes || [])
      .filter((node) => node.nodeType === 'ImportDirective' && node.absolutePath && node.file && !node.file.startsWith('.'))
      .map((node) => ({ node, start: Number(node.src.split(':')[0]), length: Number(node.src.split(':')[1]) }))
      .sort((a, b) => b.start - a.start)
    if (!imports.length) {
      out[path] = { content }
      continue
    }
    // solc positions are byte offsets: edit the UTF-8 bytes, last import first so earlier offsets hold
    let bytes = encoder.encode(content)
    for (const { node, start, length } of imports) {
      const statement = decoder.decode(bytes.slice(start, start + length))
      const rewritten = statement.replace(/(["'])([^"']*)\1/, (match, quote, file) => file === node.file ? `${quote}${relativePath(path, node.absolutePath)}${quote}` : match)
      bytes = new Uint8Array([...bytes.slice(0, start), ...encoder.encode(rewritten), ...bytes.slice(start + length)])
    }
    out[path] = { content: decoder.decode(bytes) }
  }
  return out
}

/**
 * The `analysis` field of the Slither service's answer. When Slither can't compile the sources the
 * service still answers, with Slither's console log in place of the JSON report: that becomes a
 * failed report whose error is the compiler's first specific message.
 */
export function parseSlitherAnalysis (analysis: string | SlitherReport): SlitherReport {
  if (typeof analysis !== 'string') return analysis
  try {
    return JSON.parse(analysis)
  } catch (e) {
    return { success: false, error: slitherLogError(analysis) }
  }
}

function slitherLogError (log: string): string {
  for (const line of log.split('\n')) {
    const match = line.replace(/^stderr:\s*/, '').match(/^(\w*Error)(?: \(\d+\))?:\s*(.+)$/)
    if (!match || /^Compiler run failed/.test(match[2])) continue
    const message = match[2].replace(/\/tmp\/slither-sandbox-[^/\s"]*\/?/g, '').replace(/\bsrc\//g, '').replace(/\s*Searched the following locations:.*$/, '')
    return `Slither could not compile the contract: ${message}`
  }
  return 'Slither could not compile the contract'
}

/** Imported packages (npm, GitHub, Foundry libs): their findings are not the user's to fix. */
export function isDependencyPath (path?: string): boolean {
  if (!path) return false
  return path.startsWith('.deps/') || path.includes('/.deps/') || path.includes('node_modules/') ||
    path.startsWith('lib/forge-std/') || /^(@|https?:\/\/|github\.com\/|npm:)/.test(path)
}

/**
 * What the Slither service is sent for a compiled file. The version is the
 * compiler's current one, as the pre-deploy panel sends it: a stored build's
 * `languageversion` is only the word 'soljson'.
 */
export function slitherRequest (compilation: { source: { sources: Record<string, { content: string }> }, data?: any }, currentVersion: string): { sources: Record<string, { content: string }>, version: string } {
  return { sources: relativeImports(compilation.source.sources, compilation.data?.sources), version: currentVersion }
}

/** A hung service would hold the audit (and its run lock) forever. */
export const SLITHER_TIMEOUT_MS = 120_000

/**
 * Send sources to the hosted Slither service and read its answer. Rejects only
 * when the service can't be reached, refuses or times out. The MCP gateway only
 * lets signed-in users run Slither, so the user's token goes with every request.
 */
export async function runSlitherService (url: string, sources: Record<string, { content: string }>, version: string): Promise<SlitherReport> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getRemixAuthHeader() },
    body: JSON.stringify({ sources, version }),
    signal: AbortSignal.timeout(SLITHER_TIMEOUT_MS)
  })
  if (response.status === 401) throw new Error('sign in to Remix to run Slither')
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const { analysis } = await response.json()
  return parseSlitherAnalysis(analysis)
}

export interface SlitherBriefFinding {
  check: string
  impact: string
  confidence: string
  /** `file:L12-20`, or the file alone when Slither gave no lines. */
  location?: string
  description: string
}

const IMPACT_ORDER = ['High', 'Medium', 'Low', 'Informational', 'Optimization']
const CONFIDENCE_ORDER = ['High', 'Medium', 'Low']
const rank = (order: string[], value: string) => { const i = order.indexOf(value); return i === -1 ? order.length : i }

/**
 * The in-scope findings of a report, most severe first, each cut to one short
 * line of description. Dependencies are left out and only counted, so a model
 * reads a list it can act on instead of Slither's raw JSON.
 */
export function slitherBrief (report: SlitherReport, max = 30): { findings: SlitherBriefFinding[], dependencyCount: number, omitted: number } {
  const all = (report?.results?.detectors || []).map((item) => {
    const mapping = item.elements?.find((e) => e.source_mapping)?.source_mapping
    const file = mapping?.filename_relative?.replace(/^src\//, '')
    const lines = mapping?.lines?.length ? `:L${mapping.lines[0]}${mapping.lines.length > 1 ? `-${mapping.lines[mapping.lines.length - 1]}` : ''}` : ''
    const description = (item.description || '').trim().split('\n')[0].slice(0, 300)
    return { check: item.check, impact: item.impact, confidence: item.confidence, location: file ? file + lines : undefined, description, file }
  })
  const own = all.filter((f) => !isDependencyPath(f.file))
  own.sort((a, b) => rank(IMPACT_ORDER, a.impact) - rank(IMPACT_ORDER, b.impact) || rank(CONFIDENCE_ORDER, a.confidence) - rank(CONFIDENCE_ORDER, b.confidence))
  return {
    findings: own.slice(0, max).map(({ file, ...rest }) => rest),
    dependencyCount: all.length - own.length,
    omitted: Math.max(own.length - max, 0)
  }
}
