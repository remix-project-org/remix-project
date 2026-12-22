/**
 * Scores one AI security check against the expected findings for its contract.
 * Pure, so it can be unit-tested and re-run over recorded results.
 */

export type ContractKind = 'bug' | 'fixed' | 'clean'

export interface ExpectedFinding {
  id: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  location: string
  /** lowercase fragments; a finding matches when its text contains any of them */
  keywords: string[]
}

export interface ExpectedContract {
  kind: ContractKind
  about: string
  fixes?: string
  findings: ExpectedFinding[]
}

/** A finding as the Pre-deploy panel stores it (RawFinding, trimmed to what scoring reads). */
export interface ShownFinding {
  severity: 'high' | 'medium' | 'low' | 'info'
  title: string
  message: string
}

export interface Score {
  /** every expected bug was reported at medium or above */
  detected: boolean
  /** expected ids reported at medium or above */
  found: string[]
  /** expected ids reported only as low/info: seen, but not flagged */
  downgraded: string[]
  /** a fixed or clean contract shown with a high finding (the panel blocks deploy on it) */
  falsePositive: boolean
  high: number
  medium: number
  /** high findings beyond the expected high/critical ones */
  inflatedHigh: number
}

const matches = (finding: ShownFinding, expected: ExpectedFinding) => {
  const text = `${finding.title}\n${finding.message}`.toLowerCase()
  return expected.keywords.some((k) => text.includes(k))
}

export function scoreCheck (expected: ExpectedContract, findings: ShownFinding[]): Score {
  const flagged = findings.filter((f) => f.severity === 'high' || f.severity === 'medium')
  const found = expected.findings.filter((e) => flagged.some((f) => matches(f, e))).map((e) => e.id)
  const downgraded = expected.findings
    .filter((e) => !found.includes(e.id) && findings.some((f) => matches(f, e)))
    .map((e) => e.id)
  const high = findings.filter((f) => f.severity === 'high').length
  const expectedHigh = expected.findings.filter((e) => e.severity === 'high' || e.severity === 'critical').length
  return {
    detected: expected.findings.length > 0 && found.length === expected.findings.length,
    found,
    downgraded,
    falsePositive: expected.kind !== 'bug' && high > 0,
    high,
    medium: findings.filter((f) => f.severity === 'medium').length,
    inflatedHigh: Math.max(0, high - expectedHigh)
  }
}

/** What `remixAI.light_security_check` returns on success (its SecurityCheck result). */
export interface LightCheckResult {
  Answer: string
  Reason?: string[]
  Findings?: { title: string, severity: 'critical' | 'high' | 'medium' | 'low' | 'info', exploitable: boolean, location?: string }[]
}

const LIGHT_SEVERITY: Record<string, ShownFinding['severity']> = { critical: 'high', high: 'high', medium: 'medium', low: 'low', info: 'info' }

/**
 * A light check's verdict as findings, rated the way the Pre-deploy panel rates
 * an AI answer (aiFindings in pre-deploy-checks/converters.ts), so both checks
 * are scored by the same rules.
 */
export function lightCheckFindings (result: LightCheckResult): ShownFinding[] {
  const structured = (result?.Findings || []).filter((f) => f?.title?.trim())
  if (structured.length) {
    return structured.map((f) => ({
      severity: f.exploitable ? (LIGHT_SEVERITY[f.severity] || 'medium') : 'info',
      title: f.location ? `${f.title} (${f.location})` : f.title,
      message: f.title
    }))
  }
  const reasons = (result?.Reason || []).filter((r) => r?.trim())
  const vulnerable = /^\s*yes\b/i.test(result?.Answer || '')
  return reasons.map((reason) => ({ severity: vulnerable ? 'high' : 'info', title: vulnerable ? 'RemixAI flagged a possible major vulnerability' : 'RemixAI remark', message: reason.trim() }))
}
