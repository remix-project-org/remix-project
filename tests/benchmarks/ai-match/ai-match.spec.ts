import fs from 'fs'
import path from 'path'
import { expect } from '@playwright/test'
import { test } from '../../helpers/e2e-pool'
import { ideCall, selectModel, signIn } from '../ai-cost/harness'
import { buildAuditTaxonomy, enumerateSelectableChecklistPaths } from '../../../libs/remix-ai-core/src/helpers/auditTaxonomy'
import { ContractSkeletonExtractor } from '../../../libs/remix-ai-core/src/remix-mcp-server/handlers/helpers/ContractClassifier'
import { scoreMatch, staleKeyPaths } from './score'

/**
 * AI match benchmark: does the audit window's "AI match" pick the checklist
 * categories that cover a contract's known bug? It reuses the 16 ai-security
 * contracts; expected.json maps each bug contract to the categories that
 * cover its bug. Each run appends a scored row to results/<date>.jsonl.
 *
 *   E2E_POOL_API_KEY=… MATCH_MODELS=auto,sonnet-latest MATCH_RUNS=3 \
 *     npx playwright test tests/benchmarks/ai-match --project=benchmarks --workers=2
 *
 * MATCH_MODELS   comma list; `auto` = Auto LLM Mode, anything else is a model-picker search (default: auto)
 * MATCH_RUNS     repetitions per contract and model (default: 3)
 * MATCH_ONLY     comma list of contract ids (default: all 16)
 * MATCH_GROUP    E2E pool feature group (default: e2e-unlimited-quota)
 */

const MODELS = (process.env.MATCH_MODELS || 'auto').split(',').map((m) => m.trim()).filter(Boolean)
const RUNS = Number(process.env.MATCH_RUNS || 3)
const ONLY = (process.env.MATCH_ONLY || '').split(',').map((c) => c.trim()).filter(Boolean)
const GROUP = process.env.MATCH_GROUP || 'e2e-unlimited-quota'
// What the audit window asks for (remix-ui-checklist-explorer-modal.tsx).
const CHECKLIST_URL = 'https://raw.githubusercontent.com/Cyfrin/audit-checklist/main/checklist.json'
const MAX_MATCHES = 12

const KEY: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(__dirname, 'expected.json'), 'utf8'))
const SECURITY_DIR = path.join(__dirname, '../ai-security')
const CONTRACTS: Record<string, { kind: string }> = JSON.parse(fs.readFileSync(path.join(SECURITY_DIR, 'expected.json'), 'utf8'))
const RESULTS_DIR = path.join(__dirname, 'results')
const RESULTS_FILE = path.join(RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`)

let checklist: Promise<any[]> | null = null
const loadChecklist = () => (checklist ??= fetch(CHECKLIST_URL).then((r) => {
  if (!r.ok) throw new Error(`checklist HTTP ${r.status}`)
  return r.json()
}))

function record(row: Record<string, unknown>): void {
  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  fs.appendFileSync(RESULTS_FILE, JSON.stringify(row) + '\n')
}

test.use({ viewport: { width: 1440, height: 900 } })

for (const id of Object.keys(CONTRACTS).filter((c) => ONLY.length === 0 || ONLY.includes(c))) {
  const source = fs.readFileSync(path.join(SECURITY_DIR, 'contracts', `${id}.sol`), 'utf8')
  for (const model of MODELS) {
    for (let run = 1; run <= RUNS; run++) {
      test(`ai-match · ${id} (${CONTRACTS[id].kind}) · ${model} · run ${run}`, async ({ page }) => {
        test.setTimeout(10 * 60_000)
        const data = await loadChecklist()
        const stale = staleKeyPaths(KEY, enumerateSelectableChecklistPaths(data))
        expect(stale, 'answer-key categories missing from the checklist (upstream rename?)').toEqual([])

        await signIn(page, GROUP)
        const modelLabel = await selectModel(page, model)
        const file = `contracts/${id}.sol`
        const startedAt = Date.now()
        let row: Record<string, unknown> = { date: new Date().toISOString(), contract: id, kind: CONTRACTS[id].kind, model, modelLabel, run }
        try {
          // The same request the audit window sends: the contract skeleton and the whole taxonomy.
          const result = await ideCall(page, 'remixAI', 'audit_category_match', {
            contract: { path: file, skeleton: ContractSkeletonExtractor.skeletonToString(ContractSkeletonExtractor.extractSkeleton(source)), contractNames: [] },
            taxonomy: buildAuditTaxonomy(data),
            maxMatches: MAX_MATCHES
          })
          if (!result) throw new Error('the assistant gate refused the request')
          const picked: string[] = (result.matches || []).map((m: any) => m.path)
          row = { ...row, status: 'ok', picked, discarded: result.discarded, source: result.source, score: scoreMatch(KEY[id], picked), durationMs: Date.now() - startedAt }
        } catch (error: any) {
          row = { ...row, status: 'error', error: String(error?.message ?? error), durationMs: Date.now() - startedAt }
        }
        record(row)
        expect(row.status, `match result for ${id}`).not.toBe('error')
      })
    }
  }
}
