import fs from 'fs'
import path from 'path'

/**
 * Summarises ai-security results per model:
 *
 *   npx ts-node tests/benchmarks/ai-security/aggregate.ts [results/2026-11-30.jsonl …]
 *
 * With no arguments it reads every file in results/.
 */

const RESULTS_DIR = path.join(__dirname, 'results')
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : (fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(RESULTS_DIR, f)) : [])

const rows: any[] = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
if (!rows.length) {
  console.log('No results yet.')
  process.exit(0)
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}% (${n}/${d})` : '–')

const byModel = new Map<string, any[]>()
// Rows from before SEC_CHECK existed are pre-deploy checks.
for (const row of rows) {
  const key = `${row.check || 'pre-deploy'} · ${row.model}`
  byModel.set(key, [...(byModel.get(key) || []), row])
}

const table = [...byModel.entries()].map(([model, all]) => {
  const scored = all.filter((r) => r.score)
  const bugs = scored.filter((r) => r.kind === 'bug')
  const fixed = scored.filter((r) => r.kind === 'fixed')
  const clean = scored.filter((r) => r.kind === 'clean')
  const served = [...new Set(scored.map((r) => r.servedModel || 'unknown'))]
  return {
    'check · model': model,
    runs: all.length,
    errors: all.filter((r) => r.status === 'error' || r.status === 'failed').length,
    'compile failed': all.filter((r) => r.status === 'compile-failed').length,
    'answered by': served.join(', '),
    'bugs found': pct(bugs.filter((r) => r.score.detected).length, bugs.length),
    'seen but not flagged': bugs.filter((r) => r.score.downgraded.length).length,
    'fixed flagged high': pct(fixed.filter((r) => r.score.falsePositive).length, fixed.length),
    'clean flagged high': pct(clean.filter((r) => r.score.falsePositive).length, clean.length),
    'extra highs / run': scored.length ? (scored.reduce((n, r) => n + r.score.inflatedHigh, 0) / scored.length).toFixed(2) : '–'
  }
})

console.table(table)

// Per-contract misses, for the bugs that were never found.
const misses = rows.filter((r) => r.kind === 'bug' && r.score && !r.score.detected)
if (misses.length) {
  console.log('\nMissed bugs:')
  for (const r of misses) console.log(`  ${r.contract} · ${r.model} · run ${r.run}: found [${r.score.found.join(', ')}], seen as low/info [${r.score.downgraded.join(', ')}]`)
}
