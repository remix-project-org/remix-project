import fs from 'fs'
import path from 'path'

/**
 * Summarises ai-match results per model:
 *
 *   npx ts-node tests/benchmarks/ai-match/aggregate.ts [results/2026-12-09.jsonl …]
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
const avg = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : '–')

const byModel = new Map<string, any[]>()
for (const row of rows) byModel.set(row.model, [...(byModel.get(row.model) || []), row])

console.table([...byModel.entries()].map(([model, all]) => {
  const scored = all.filter((r) => r.score)
  const bugs = scored.filter((r) => r.score.hit !== null)
  const others = scored.filter((r) => r.score.hit === null)
  return {
    model,
    runs: all.length,
    errors: all.filter((r) => r.status === 'error').length,
    'bug category picked': pct(bugs.filter((r) => r.score.hit).length, bugs.length),
    'avg rank of hit': avg(bugs.filter((r) => r.score.rank).map((r) => r.score.rank)),
    'picks / bug contract': avg(bugs.map((r) => r.score.picks)),
    'picks / fixed or clean': avg(others.map((r) => r.score.picks)),
    'median ms': [...scored.map((r) => r.durationMs)].sort((a, b) => a - b)[Math.floor(scored.length / 2)] ?? '–'
  }
}))

const misses = rows.filter((r) => r.score?.hit === false)
if (misses.length) {
  console.log('\nMissed bug categories:')
  for (const r of misses) console.log(`  ${r.contract} · ${r.model} · run ${r.run}: picked [${r.picked.join(', ')}]`)
}
