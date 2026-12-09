import fs from 'fs'
import path from 'path'
import { expect, type Page } from '@playwright/test'
import { compile, converse, exists, findFiles, ideCall, send, waitForIdle, writeFile } from './harness'

/**
 * The AI tasks priced in the Plan & Credits panel. Each one is driven the way
 * a user triggers it, on a fixed fixture, with a "done" check that only holds
 * when the task actually produced its result — a run that fails still costs
 * credits, and the success rate is reported next to the cost.
 */

const REPO = path.resolve(__dirname, '../../..')
const TEMPLATES = path.join(REPO, 'libs/remix-ws-templates/src/templates')
const FIXTURES = path.join(__dirname, 'fixtures')

const read = (file: string) => fs.readFileSync(file, 'utf8')

export interface Fixture {
  /** Contract name, also used for file and report paths. */
  name: string
  source: string
}

export interface Workflow {
  id: string
  /** What the panel calls it, e.g. "gas audit (simple contract)". */
  title: string
  fixtures: Fixture[]
  /** Per-run time budget; audits and dapp generation are long. */
  timeoutMs: number
  /** Runs the task; resolves true when it produced its result. */
  run(page: Page, fixture: Fixture): Promise<boolean>
}

const template = (dir: string, file: string): Fixture => ({
  name: path.basename(file, '.sol').replace(/^\d+_/, ''),
  source: read(path.join(TEMPLATES, dir, 'contracts', file))
})

const SIMPLE = [template('remixDefault', '1_Storage.sol'), template('remixDefault', '2_Owner.sol'), template('remixDefault', '3_Ballot.sol')]
const COMPLEX = [template('lendingProtocol', 'LendingPool.sol'), template('derivativesProtocol', 'PerpetualMarket.sol'), template('ammDex', 'ConstantProductAMM.sol')]

/** Writes the fixture to contracts/<name>.sol and opens it, so UI actions target it. */
async function place(page: Page, fixture: Fixture): Promise<string> {
  const file = `contracts/${fixture.name}.sol`
  await writeFile(page, file, fixture.source)
  await ideCall(page, 'fileManager', 'open', file)
  return file
}

/** Compiles through the compiler tab, which is what the deploy panel reads from. */
async function compileInUi(page: Page): Promise<void> {
  await page.locator('[data-id="verticalIconsKindsolidity"]').click()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
}

function runId(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `run-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export const WORKFLOWS: Workflow[] = [
  {
    id: 'gas-audit-simple',
    title: 'gas audit (simple contract)',
    fixtures: SIMPLE,
    timeoutMs: 20 * 60_000,
    async run(page, fixture) {
      const file = await place(page, fixture)
      // The gas optimizer asks which file and which areas before it starts.
      return converse(page, '/gas-audit', [
        `Optimize ${file}. Cover all areas and do not ask further questions.`,
        'Yes, go ahead with all of them and write the report.'
      ], async () => (await findFiles(page, 'audit_reports', /gas_audit_report.*\.md$/)).length > 0)
    }
  },
  {
    id: 'gas-audit-complex',
    title: 'gas audit (complex contract)',
    fixtures: COMPLEX,
    timeoutMs: 30 * 60_000,
    async run(page, fixture) {
      const file = await place(page, fixture)
      return converse(page, '/gas-audit', [
        `Optimize ${file}. Cover all areas and do not ask further questions.`,
        'Yes, go ahead with all of them and write the report.'
      ], async () => (await findFiles(page, 'audit_reports', /gas_audit_report.*\.md$/)).length > 0)
    }
  },
  {
    id: 'full-security-audit',
    title: 'full security audit (2 checklists)',
    fixtures: COMPLEX,
    timeoutMs: 30 * 60_000,
    async run(page, fixture) {
      const file = await place(page, fixture)
      // The checklist files the audit window writes; writing them is not an AI step.
      const dir = `audits/${fixture.name}`
      const checklists = ['access-control', 'reentrancy']
      for (const checklist of checklists) {
        await writeFile(page, `${dir}/${checklist}.md`, read(path.join(FIXTURES, 'checklists', `${checklist}.md`)))
      }
      await compile(page, file)
      // The harness the audit window starts: one pass per checklist plus the
      // open-ended pass (MEASURED_AUDIT_PASSES in ai-task-costs.ts), then summary.md. It resolves when the run ends.
      const result = await ideCall(page, 'remixAI', 'run_checklist_audit', {
        contract: fixture.name,
        file,
        checklistDir: dir,
        checklists,
        run: runId(),
        model: await ideCall(page, 'remixAI', 'getSelectedModel')
      })
      return !!result?.summaryPath
    }
  },
  {
    id: 'frontend-generation',
    title: 'frontend generation',
    fixtures: [SIMPLE[0]],
    timeoutMs: 30 * 60_000,
    async run(page, fixture) {
      await place(page, fixture)
      await compileInUi(page)
      await page.locator('[data-id="verticalIconsKindudapp"]').click()
      await page.locator('[data-id="deployButton"]').click()
      await expect(page.locator('[data-shared="universalDappUiInstance"]').first()).toBeVisible({ timeout: 60_000 })

      const deployed: any[] = await ideCall(page, 'udappDeployedContracts', 'getDeployedContracts')
      const contract = deployed[deployed.length - 1]
      const address = contract?.address ?? contract?.contractAddress
      const provider = await ideCall(page, 'blockchain', 'getProviderObject')
      const environmentId = String(provider?.name ?? 'vm').toLowerCase()
      const workspacesBefore = await workspaceNames(page)

      // The bottom bar's "setup confirmed" prompt, with default options.
      const design = 'Modern dark mode single-page DApp using React and Ethers.js'
      const prompt = `I want to create a DApp frontend. The user confirmed all setup options in the QuickDapp UI. Do not ask the setup question again and do not change the confirmed values.

Confirmed contracts:
- Main: ${fixture.name} at ${address}
- Additional: None

Call generate_dapp now with:
- description: ${JSON.stringify(design)}
- contractName: ${JSON.stringify(fixture.name)}
- contractAddress: ${JSON.stringify(address)}
- chainId: ${JSON.stringify(environmentId)}
- additionalContracts: omit this field
- frontendMode: "workspace"
- isBaseMiniApp: false
- figmaUrl: omit this field
- figmaContextId: omit this field
- subgraphFilePath: omit this field
- setupOptionsConfirmed: true
- setupOptionsSummary: ${JSON.stringify('Location: Workspace, Base mini-app: No, Design: defaults, Subgraph: None')}`
      await ideCall(page, 'remixaiassistant', 'chatPipe', prompt, false, { source: 'bottom-bar', presetId: 'quickdapp-start' })
      await waitForIdle(page, { timeoutMs: 28 * 60_000 })

      const created = (await workspaceNames(page)).filter((name) => name.startsWith('dapp-') && !workspacesBefore.includes(name))
      return created.length > 0
    }
  },
  {
    id: 'contract-generation-agent',
    title: 'contract generation',
    fixtures: [{ name: 'BenchCollection', source: '' }],
    timeoutMs: 15 * 60_000,
    async run(page, fixture) {
      const file = `contracts/${fixture.name}.sol`
      await send(page, `Create an ERC721 NFT contract named ${fixture.name} with symbol BNCH, a max supply of 1000, owner-only minting and burnable tokens, using OpenZeppelin. Write it to ${file}. Do not ask questions.`)
      await waitForIdle(page)
      return (await exists(page, file)) && (await compile(page, file)).length === 0
    }
  },
  {
    id: 'contract-generation-generate',
    title: 'contract generation (/generate)',
    fixtures: [{ name: 'BenchCollection', source: '' }],
    timeoutMs: 10 * 60_000,
    async run(page, fixture) {
      const before = await workspaceNames(page)
      await send(page, `/generate an ERC721 NFT contract named ${fixture.name} with symbol BNCH, max supply 1000, owner-only minting, burnable, using OpenZeppelin`)
      // /generate is one structured call (plus compile-and-fix retries), not a
      // streamed agent turn, so the streaming flag never turns on and
      // waitForIdle would return while it is still working. Wait for its
      // actual result instead: the new workspace it writes the contracts to.
      const deadline = Date.now() + 8 * 60_000
      while (Date.now() < deadline) {
        const created = (await workspaceNames(page)).filter((name) => !before.includes(name))
        if (created.length > 0) {
          // On failure /generate creates the workspace, then deletes it again
          // without waiting — only count one that is still there a bit later.
          await page.waitForTimeout(5000)
          const kept = (await workspaceNames(page)).some((name) => created.includes(name))
          const chat = await page.locator('[data-id="ai-response-chat-bubble-section"]').last().innerText().catch(() => '')
          if (kept && !/Failed to generate secure code|Max attempts reached/.test(chat)) return true
        }
        // Its own give-up messages (contractAgent.writeContracts).
        const chat = await page.locator('[data-id="ai-response-chat-bubble-section"]').last().innerText().catch(() => '')
        if (/Max attempts reached|No payload|Failed to generate secure code|might not be supported/.test(chat)) return false
        await page.waitForTimeout(3000)
      }
      return false
    }
  },
  {
    id: 'explain-contract',
    title: 'contract explanation',
    fixtures: [SIMPLE[2]],
    timeoutMs: 5 * 60_000,
    async run(page, fixture) {
      const file = await place(page, fixture)
      await ideCall(page, 'remixAI', 'chatPipe', 'code_explaining', `File: ${file}\n\n${fixture.source}\n\nExplain briefly the snippet above!`, undefined, `Explain the code of ${file}`, { source: 'bottom-bar', presetId: 'explain-contract' })
      await waitForIdle(page)
      const reply = await page.locator('[data-id="ai-response-chat-bubble-section"]').last().innerText().catch(() => '')
      return reply.trim().length > 50
    }
  },
  {
    id: 'autofill-inputs',
    title: 'deploy-input autofill',
    fixtures: [{ name: 'ParamTest', source: read(path.join(FIXTURES, 'ParamTest.sol')) }],
    timeoutMs: 5 * 60_000,
    async run(page, fixture) {
      await place(page, fixture)
      await compileInUi(page)
      await expect(page.locator('[data-id="compiledContracts"]')).toBeVisible({ timeout: 30_000 })
      await page.locator('[data-id="verticalIconsKindudapp"]').click()
      await page.locator('[data-id="deploy-auto-fill-with-ai"]').click()
      try {
        await expect.poll(
          async () => (await page.locator('[data-id="constructorInput0"]').inputValue()).trim().length,
          { timeout: 180_000, intervals: [2000, 3000, 5000]}
        ).toBeGreaterThan(0)
        return true
      } catch {
        return false
      }
    }
  },
  {
    id: 'fix-compile-error',
    title: 'compile error fix',
    fixtures: [{ name: 'FaultyStorage', source: read(path.join(FIXTURES, 'FaultyStorage.sol')) }],
    timeoutMs: 10 * 60_000,
    async run(page, fixture) {
      const file = await place(page, fixture)
      await compileInUi(page)
      await page.locator('[data-id="ask-remix-ai-button"]').first().click({ timeout: 30_000 })
      await waitForIdle(page)
      // If the agent only explained the error, ask for the fix once.
      if ((await compile(page, file)).length > 0) {
        await send(page, `Fix the error in ${file} now.`)
        await waitForIdle(page)
      }
      return (await compile(page, file)).length === 0
    }
  },
  {
    id: 'explain-compile-error',
    title: 'compile error explanation',
    fixtures: [
      { name: 'FaultyStorage', source: read(path.join(FIXTURES, 'FaultyStorage.sol')) },
      { name: 'TypeMismatch', source: read(path.join(FIXTURES, 'TypeMismatch.sol')) }
    ],
    timeoutMs: 5 * 60_000,
    async run(page, fixture) {
      await place(page, fixture)
      await compileInUi(page)
      // One turn of the compiler's ask-AI button; fix-compile-error measures the follow-up fix.
      await page.locator('[data-id="ask-remix-ai-button"]').first().click({ timeout: 30_000 })
      await waitForIdle(page)
      const reply = await page.locator('[data-id="ai-response-chat-bubble-section"]').last().innerText().catch(() => '')
      return EXPLAINS_ERROR[fixture.name].every((pattern) => pattern.test(reply))
    }
  },
  {
    id: 'explain-failed-transaction',
    title: 'failed transaction explanation',
    // Each reverts without a message, so the cause has to be found in the trace.
    fixtures: ['Budget', 'Vesting', 'Batch'].map((name) => ({ name, source: read(path.join(FIXTURES, 'reverts', `${name}.sol`)) })),
    timeoutMs: 10 * 60_000,
    async run(page, fixture) {
      await place(page, fixture)
      await compileInUi(page)
      await page.locator('[data-id="verticalIconsKindudapp"]').click()
      await page.locator('[data-id="deployButton"]').click()
      const instance = page.locator('[data-id="deployedContractItem-0"]')
      await expect(instance).toBeVisible({ timeout: 60_000 })
      if (!(await page.locator('[data-id="btnLowLevel-0"]').isVisible().catch(() => false))) await instance.click()
      // Each fixture has one function, so it is row 0; the VM mines the reverting call.
      await page.locator('[data-id="btnExecute-0-0"]').click({ timeout: 30_000 })
      const debugButtons = page.locator('[data-shared="txLoggerDebugButton"]')
      await expect.poll(() => debugButtons.count(), { timeout: 60_000 }).toBeGreaterThan(1)
      await debugButtons.last().click()
      await expect(page.locator('[data-id="callTraceHeader"]')).toBeVisible({ timeout: 60_000 })
      // The editor tabs' "Debug with RemixAI" button.
      await page.locator('[data-id="ask-remixai-action"]').click({ timeout: 30_000 })
      await waitForIdle(page)
      const reply = await page.locator('[data-id="ai-response-chat-bubble-section"]').last().innerText().catch(() => '')
      return EXPLAINS_REVERT[fixture.name].every((pattern) => pattern.test(reply))
    }
  },
  {
    id: 'audit-audience-rewrite',
    title: 'audit rewrite for a reader',
    // One run per reader: the most and the least technical rewrite.
    fixtures: [{ name: 'developers', source: '' }, { name: 'decision_makers', source: '' }],
    timeoutMs: 10 * 60_000,
    async run(page, fixture) {
      // A finished run of LendingPool, so only the rewrite is metered, not the audit.
      const contract = 'LendingPool'
      const run = runId()
      const folder = `audit_reports/${contract}/${run}`
      for (const name of ['summary.md', 'open_ended_audit_report.md', 'access-control_security_audit_report.md', 'reentrancy_security_audit_report.md']) {
        await writeFile(page, `${folder}/${name}`, read(path.join(FIXTURES, 'audit-run', name)))
      }
      await writeFile(page, `${folder}/audit-job.json`, JSON.stringify({
        contract, file: `contracts/${contract}.sol`, checklistDir: `audits/${contract}`, checklists: ['access-control', 'reentrancy'], run
      }))
      // The audience picker's own action, as the chat sends it on submit.
      await ideCall(page, 'remixAI', 'checklistAuditAction', 'remix_harness:' + JSON.stringify({ op: 'audience', key: `${contract}/${run}` }), { audience: fixture.name })
      const target = `${folder}/summary_${fixture.name}.md`
      if (!(await exists(page, target))) return false
      // Every finding of summary.md must survive the rewrite.
      const text = (await ideCall<string>(page, 'fileManager', 'readFile', target)).toLowerCase()
      return AUDIT_FINDING_MARKERS.every((wordings) => wordings.some((w) => text.includes(w)))
    }
  }
]

/** What a correct explanation of each fixture's compiler error has to name. */
const EXPLAINS_ERROR: Record<string, RegExp[]> = {
  FaultyStorage: [/dddum/, /undeclared|not declared|not defined|does not exist|unknown/i],
  TypeMismatch: [/string/i, /uint256|uint\b/i, /convert|conversion|type/i]
}

/** What a correct explanation of each fixture's revert has to name: the failing code and the cause. */
const EXPLAINS_REVERT: Record<string, RegExp[]> = {
  Budget: [/settle/, /underflow|overflow|0x11|arithmetic|panic|limit\s*-\s*spent|negative/i],
  Vesting: [/claim|_checkUnlocked/, /Locked|unlockAt|not (yet )?unlocked|timestamp|too early|1 day/i],
  Batch: [/_validate|process/, /zero|amount > 0|amount is 0|index 1|second (element|amount|item)/i]
}

/** For each finding in fixtures/audit-run/summary.md, wordings a faithful rewrite uses at least one of. */
const AUDIT_FINDING_MARKERS = [
  ['inflation', 'first deposit', 'first-deposit', 'first supplier'],
  ['liquidat'],
  ['accrueinterest', 'lastaccrual', 'idle', 'nobody borrow', 'no borrow'],
  ['timelock', 'time lock', 'time-lock', 'without warning', 'delay']
]

async function workspaceNames(page: Page): Promise<string[]> {
  const workspaces: any[] = await ideCall(page, 'filePanel', 'getWorkspaces').catch(() => [])
  return (workspaces || []).map((w: any) => (typeof w === 'string' ? w : w?.name)).filter(Boolean)
}
