/**
 * Solidity unit tests (remix-tests) through the Solidity Unit Testing plugin, without driving its panel.
 */
import { Plugin } from '@remixproject/engine'
import { IMCPToolResult } from '../../types/mcp'
import { BaseToolHandler } from '../registry/RemixToolRegistry'
import { ToolCategory, RemixToolDefinition } from '../types/mcpTools'

const PLUGIN = 'solidityUnitTesting'
const MAX_FILES = 20

interface TestEvent { type: string, value?: string, context?: string, errMsg?: string, expected?: any, returned?: any, time?: number }
interface FileResult { totalPassing?: number, totalFailing?: number, totalTime?: number, tests?: TestEvent[] }

// Switching workspace resets the Remix VM; a run that starts mid-reset gets the old, destroyed provider.
const VM_RESETTING = /provider destroyed|VM environment was reset|VM is not ready|reading 'getSigner'/i
const errorText = (error: any): string => Array.isArray(error) ? error.map((e: any) => e?.formattedMessage || e?.message || String(e)).join('\n') : (error?.message || String(error))

async function runFile(plugin: Plugin, file: string): Promise<FileResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await plugin.call(PLUGIN as any, 'testFromPath' as any, file)
    } catch (error) {
      if (attempt >= 2 || !VM_RESETTING.test(errorText(error))) throw error
      await new Promise(resolve => setTimeout(resolve, 1500))
    }
  }
}

const show = (v: unknown): string => typeof v === 'bigint' ? v.toString() : typeof v === 'string' ? v : JSON.stringify(v, (_k, x) => typeof x === 'bigint' ? x.toString() : x)

async function findTestFiles(plugin: Plugin, dir: string, out: string[]): Promise<void> {
  if (out.length >= MAX_FILES) return
  const entries: Record<string, { isDirectory: boolean }> = (await plugin.call('fileManager', 'readdir', dir).catch(() => ({}))) || {}
  for (const [path, info] of Object.entries(entries)) {
    if (out.length >= MAX_FILES) return
    if (info.isDirectory) await findTestFiles(plugin, path, out)
    else if (path.endsWith('_test.sol')) out.push(path)
  }
}

export class RunUnitTestsHandler extends BaseToolHandler {
  name = 'run_unit_tests'
  description = 'Run Solidity unit tests (remix-tests, files named *_test.sol importing "remix_tests.sol") in the Remix VM, like the Solidity Unit Testing panel. Give a test file or a folder (default: the "tests" folder). Returns pass/fail per test, with the failure message and expected/returned values. Compiles with the current compiler settings.'
  inputSchema = {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'A *_test.sol file or a folder containing them (default: tests)' }
    }
  }

  getPermissions(): string[] {
    return ['compile']
  }

  async execute(args: { path?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    const target = (args?.path || 'tests').replace(/^\.?\//, '').replace(/\/$/, '')
    try {
      if (!(await plugin.call('fileManager', 'exists', target))) {
        return this.createErrorResult(`"${target}" does not exist. Unit test files are *_test.sol files (usually in tests/); create one with write_file, importing "remix_tests.sol" and the contract under test.`)
      }
      const files: string[] = []
      if (await plugin.call('fileManager', 'isFile', target)) files.push(target)
      else await findTestFiles(plugin, target, files)
      if (!files.length) return this.createErrorResult(`No *_test.sol files in ${target}/. Create one with write_file (import "remix_tests.sol"; contract with functions using Assert.*).`)

      if (!(await plugin.call('manager', 'isActive', PLUGIN))) await plugin.call('manager', 'activatePlugin', PLUGIN)

      let passing = 0
      let failing = 0
      const report: string[] = []
      for (const file of files) {
        try {
          const r = await runFile(plugin, file)
          passing += r?.totalPassing || 0
          failing += r?.totalFailing || 0
          report.push(`${file}: ${r?.totalPassing || 0} passing, ${r?.totalFailing || 0} failing${r?.totalTime != null ? ` (${Number(r.totalTime).toFixed(2)}s)` : ''}`)
          for (const t of r?.tests || []) {
            if (t.type === 'testPass') report.push(`  ✓ ${t.context ? `${t.context}: ` : ''}${t.value}`)
            else if (t.type === 'testFailure') {
              const detail = t.expected !== undefined || t.returned !== undefined ? ` (expected ${show(t.expected)}, got ${show(t.returned)})` : ''
              report.push(`  ✗ ${t.context ? `${t.context}: ` : ''}${t.value}: ${t.errMsg || 'failed'}${detail}`)
            }
          }
        } catch (error) {
          failing++
          const msg = errorText(error)
          report.push(`${file}: could not run (compilation or setup error):\n${msg.slice(0, 4000)}`)
        }
      }
      const head = `${passing} passing, ${failing} failing across ${files.length} file${files.length === 1 ? '' : 's'}${files.length >= MAX_FILES ? ` (first ${MAX_FILES} only)` : ''}.`
      return this.createSuccessResult(`${head}\n${report.join('\n')}`)
    } catch (error) {
      return this.createErrorResult(`Running unit tests failed: ${error?.message || error}`)
    }
  }
}

export function createUnitTestTools(): RemixToolDefinition[] {
  const h = new RunUnitTestsHandler()
  return [{ name: h.name, description: h.description, inputSchema: h.inputSchema, category: ToolCategory.TESTING, permissions: h.getPermissions(), handler: h }]
}
