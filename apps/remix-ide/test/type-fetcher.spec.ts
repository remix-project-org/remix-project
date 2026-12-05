import * as assert from 'assert'
import { afterEach, describe, it } from 'mocha'
import { startTypeLoadingProcess } from '../src/app/editor/type-fetcher'

const cdnBase = 'https://cdn.jsdelivr.net/npm/'
const virtualBase = 'file:///node_modules/'
const declaration = 'export declare const value: number'

describe('package type loading', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  function mockCdn(files: Record<string, string>) {
    const requests: string[] = []
    globalThis.fetch = async (input) => {
      const url = String(input)
      assert.ok(url.startsWith(cdnBase))
      const path = url.slice(cdnBase.length)
      requests.push(path)
      const content = files[path]
      return content === undefined ? new Response(null, { status: 404 }) : new Response(content)
    }
    return requests
  }

  it('uses the first available declaration and stops probing', async () => {
    const requests = mockCdn({
      'example/package.json': JSON.stringify({ exports: { '.': './dist/index.js' } }),
      'example/dist/index.d.ts': declaration,
      'example/dist/index.ts': 'export const value = 2'
    })

    const result = await startTypeLoadingProcess('example')

    assert.ok(result)
    assert.strictEqual(result.mainVirtualPath, `${virtualBase}example/dist/index.d.ts`)
    assert.deepStrictEqual(requests, ['example/package.json', 'example/dist/index.d.ts'])
  })

  it('maps a versioned package subpath to the second candidate when the first is missing', async () => {
    const source = 'export const value = 2'
    const requests = mockCdn({
      'example@1.2.3/package.json': JSON.stringify({ exports: { './feature': './dist/feature.js' } }),
      'example@1.2.3/dist/feature.ts': source
    })

    const result = await startTypeLoadingProcess('example@1.2.3')

    assert.ok(result)
    assert.deepStrictEqual(result.subpathMap, { 'example/feature': 'example@1.2.3/dist/feature.ts' })
    assert.deepStrictEqual(result.libs, [{ filePath: `${virtualBase}example@1.2.3/dist/feature.ts`, content: source }])
    assert.deepStrictEqual(requests, ['example@1.2.3/package.json', 'example@1.2.3/dist/feature.d.ts', 'example@1.2.3/dist/feature.ts'])
  })

  it('loads the third candidate and resolves imports relative to the selected declaration', async () => {
    const requests = mockCdn({
      'example/package.json': JSON.stringify({ exports: { '.': { import: './dist/index.js' } } }),
      'example/dist/index/index.d.ts': 'export { value } from "./values"',
      'example/dist/index/values.d.ts': `${declaration}\nimport './index.d.ts'`
    })

    const result = await startTypeLoadingProcess('example')

    assert.ok(result)
    assert.strictEqual(result.mainVirtualPath, `${virtualBase}example/dist/index/index.d.ts`)
    assert.deepStrictEqual(result.subpathMap, { example: 'example/dist/index/index.d.ts' })
    assert.deepStrictEqual(result.libs.map(lib => lib.filePath), [
      `${virtualBase}example/dist/index/index.d.ts`,
      `${virtualBase}example/dist/index/values.d.ts`
    ])
    assert.deepStrictEqual(requests, [
      'example/package.json', 'example/dist/index.d.ts', 'example/dist/index.ts',
      'example/dist/index/index.d.ts', 'example/dist/index/values.d.ts'
    ])
  })

  it('exhausts the candidates before trying @types and records only successful paths', async () => {
    const requests = mockCdn({
      'example/package.json': JSON.stringify({ exports: { '.': './dist/index.js' } }),
      '@types/example/package.json': JSON.stringify({ types: './index.d.ts' }),
      '@types/example/index.d.ts': declaration
    })

    const result = await startTypeLoadingProcess('example')

    assert.ok(result)
    assert.strictEqual(result.mainVirtualPath, '')
    assert.deepStrictEqual(result.subpathMap, { '@types/example': '@types/example/index.d.ts' })
    assert.deepStrictEqual(requests, [
      'example/package.json', 'example/dist/index.d.ts', 'example/dist/index.ts',
      'example/dist/index/index.d.ts', 'example/dist/index/index.ts',
      '@types/example/package.json', '@types/example/index.d.ts'
    ])
  })

  it('returns no mappings when neither package provides a declaration', async () => {
    mockCdn({
      'example/package.json': JSON.stringify({ exports: { '.': './dist/index.js' } }),
      '@types/example/package.json': JSON.stringify({ types: './index.d.ts' })
    })

    const result = await startTypeLoadingProcess('example')

    assert.deepStrictEqual(result, { mainVirtualPath: '', libs: [], subpathMap: {} })
  })

  it('omits a missing export when another export has an explicit declaration', async () => {
    const requests = mockCdn({
      'example/package.json': JSON.stringify({ exports: { '.': { types: './index.d.mts' }, './missing': './missing.js' } }),
      'example/index.d.mts': declaration
    })

    const result = await startTypeLoadingProcess('example')

    assert.ok(result)
    assert.deepStrictEqual(result.subpathMap, { example: 'example/index.d.mts' })
    assert.ok(!requests.includes('@types/example/package.json'))
  })

  it('shares candidate requests across exports that resolve to the same file', async () => {
    const requests = mockCdn({
      'example/package.json': JSON.stringify({ exports: { '.': './dist/index.js', './feature': './dist/index.js' } }),
      'example/dist/index/index.ts': 'export const value = 2'
    })

    const result = await startTypeLoadingProcess('example')

    assert.ok(result)
    assert.deepStrictEqual(result.subpathMap, {
      example: 'example/dist/index/index.ts',
      'example/feature': 'example/dist/index/index.ts'
    })
    assert.deepStrictEqual(requests, [
      'example/package.json', 'example/dist/index.d.ts', 'example/dist/index.ts',
      'example/dist/index/index.d.ts', 'example/dist/index/index.ts'
    ])
  })
})
