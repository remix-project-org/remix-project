import fs from 'fs'
import path from 'path'
import { expect, type Page } from '@playwright/test'
import { test } from '../../helpers/e2e-pool'
import { ideCall, selectModel, signIn, writeFile } from '../ai-cost/harness'
import { ExpectedContract, lightCheckFindings, scoreCheck, ShownFinding } from './score'

/**
 * Regression suite for the Pre-deploy "AI security check": 16 small contracts
 * (9 with one known bug, 4 fixed versions of those bugs, 3 clean OpenZeppelin
 * contracts) checked per model and run. Each run appends a scored row to
 * results/<date>.jsonl; `aggregate.ts` turns them into a table.
 *
 * The contracts are stand-ins modelled on the 23–24 Nov 2026 benchmark, not its
 * original files. Expected findings live in expected.json, never in the
 * sources, so the model is not told the answer.
 *
 *   E2E_POOL_API_KEY=… SEC_MODELS=sonnet-latest,deepseek-flash-latest SEC_RUNS=3 \
 *     npx playwright test tests/benchmarks/ai-security --project=benchmarks --workers=2
 *
 * SEC_MODELS     comma list; `auto` = Auto LLM Mode, anything else is a model-picker search (default: auto)
 * SEC_RUNS       repetitions per contract and model (default: 3)
 * SEC_ONLY       comma list of contract ids, e.g. RB-001,RB-009 (default: all)
 * SEC_GROUP      E2E pool feature group (default: e2e-unlimited-quota)
 * SEC_CHECK      which check runs: pre-deploy (default), deployed (the light check
 *                after a deploy) or pasted (the paste guard). The light checks run on
 *                the model pinned by the `security_check.light_model` config, so
 *                SEC_MODELS is ignored for them.
 */

const MODELS = (process.env.SEC_MODELS || 'auto').split(',').map((m) => m.trim()).filter(Boolean)
const RUNS = Number(process.env.SEC_RUNS || 3)
const ONLY = (process.env.SEC_ONLY || '').split(',').map((c) => c.trim()).filter(Boolean)
const GROUP = process.env.SEC_GROUP || 'e2e-unlimited-quota'
const CHECK = (process.env.SEC_CHECK || 'pre-deploy') as 'pre-deploy' | 'deployed' | 'pasted'
const LIGHT = CHECK !== 'pre-deploy'
const CHECK_TIMEOUT_MS = 5 * 60_000

const EXPECTED: Record<string, ExpectedContract> = JSON.parse(fs.readFileSync(path.join(__dirname, 'expected.json'), 'utf8'))
const CONTRACTS_DIR = path.join(__dirname, 'contracts')
const RESULTS_DIR = path.join(__dirname, 'results')
const RESULTS_FILE = path.join(RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`)

function record(row: Record<string, unknown>): void {
  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  fs.appendFileSync(RESULTS_FILE, JSON.stringify(row) + '\n')
}

/**
 * Runs the checks and waits for an AI result on the file's current content.
 * `run()` returns at once when a run is already going (e.g. the scan started by
 * opening the file), so the state is polled rather than trusted.
 */
async function runAiCheck(page: Page, file: string): Promise<any> {
  await ideCall(page, 'preDeployChecks', 'run', file, { force: true })
  const deadline = Date.now() + CHECK_TIMEOUT_MS
  while (Date.now() < deadline) {
    const state = await ideCall(page, 'preDeployChecks', 'getState', file).catch(() => null)
    const ai = state?.steps?.ai
    if (state?.steps?.compile?.status === 'failed') return { compileFailed: true, state }
    if (ai && ai.status !== 'running' && ai.contentHash === state.currentHash) return { ai, state }
    await page.waitForTimeout(2000)
  }
  throw new Error(`no AI result for ${file} within ${CHECK_TIMEOUT_MS / 1000}s`)
}

test.use({ viewport: { width: 1440, height: 900 } })

for (const id of Object.keys(EXPECTED).filter((c) => ONLY.length === 0 || ONLY.includes(c))) {
  const expected = EXPECTED[id]
  const source = fs.readFileSync(path.join(CONTRACTS_DIR, `${id}.sol`), 'utf8')
  for (const model of LIGHT ? ['pinned'] : MODELS) {
    for (let run = 1; run <= RUNS; run++) {
      test(`ai-security · ${CHECK} · ${id} (${expected.kind}) · ${model} · run ${run}`, async ({ page }) => {
        test.setTimeout(CHECK_TIMEOUT_MS + 10 * 60_000)

        // Only the AI step matters here; the other tools would only slow the run down.
        await page.addInitScript(() => window.localStorage.setItem('preDeployChecks:toggles', JSON.stringify({ analysis: false, slither: false, ai: true, flatten: false })))
        await signIn(page, GROUP)
        const modelLabel = LIGHT ? 'pinned light-check model' : await selectModel(page, model)

        const file = `contracts/${id}.sol`
        await writeFile(page, file, source)
        await ideCall(page, 'fileManager', 'open', file)

        const startedAt = Date.now()
        let row: Record<string, unknown> = { date: new Date().toISOString(), check: CHECK, contract: id, kind: expected.kind, model, modelLabel, run }
        try {
          if (LIGHT) {
            const outcome = await ideCall(page, 'remixAI', 'light_security_check', source, file, undefined, CHECK)
            const findings = outcome?.status === 'ok' ? lightCheckFindings(outcome.result) : []
            row = {
              ...row,
              status: outcome?.status === 'ok' ? 'ok' : 'error',
              note: outcome?.status === 'ok' ? undefined : `${outcome?.status}: ${outcome?.message ?? ''}`,
              servedModel: outcome?.model ?? null,
              answer: outcome?.result?.Answer ?? null,
              findings,
              score: outcome?.status === 'ok' ? scoreCheck(expected, findings) : undefined,
              durationMs: Date.now() - startedAt
            }
            record(row)
            expect(row.status, `light check result for ${id}`).not.toBe('error')
            return
          }
          const result = await runAiCheck(page, file)
          if (result.compileFailed) {
            row = { ...row, status: 'compile-failed', durationMs: Date.now() - startedAt }
          } else {
            const findings: ShownFinding[] = (result.ai.findings || []).map((f: any) => ({ severity: f.severity, title: f.title, message: f.message }))
            const answer = result.ai.data?.answer
            row = {
              ...row,
              status: result.ai.status,
              note: result.ai.note,
              servedModel: answer?.Model ?? null,
              answer: answer?.Answer ?? null,
              findings,
              score: scoreCheck(expected, findings),
              durationMs: Date.now() - startedAt
            }
          }
        } catch (error: any) {
          row = { ...row, status: 'error', error: String(error?.message ?? error), durationMs: Date.now() - startedAt }
        }
        record(row)
        expect(row.status, `check result for ${id}`).not.toBe('error')
      })
    }
  }
}
