import { getValidLanguage, compilerInputForConfigFile } from '../src/compiler/compiler-input'
import { Language } from '../src/compiler/types'

describe('compiler-input', () => {
  test('getValidLanguage', () => {
    const correctYul: Language = 'Yul'
    const correctSolidity: Language = 'Solidity'

    const yulUpperCase = 'Yul'
    const yulLowerCase = 'yul'

    const solidityUpperCase = 'Solidity'
    const solidityLowerCase = 'solidity'

    expect(getValidLanguage(yulLowerCase)).toBe(correctYul)
    expect(getValidLanguage(yulUpperCase)).toBe(correctYul)
    expect(getValidLanguage(solidityUpperCase)).toBe(correctSolidity)
    expect(getValidLanguage(solidityLowerCase)).toBe(correctSolidity)
    expect(getValidLanguage(null)).toBe(null)
    expect(getValidLanguage(undefined)).toBe(null)
    expect(getValidLanguage('')).toBe(null)
    expect(getValidLanguage('A')).toBe(null)
    expect(getValidLanguage('Something')).toBe(null)
  })
})

describe('compilerInputForConfigFile', () => {
  const sources = { 'contracts/A.sol': { content: 'contract A {}' } }

  test('adds remappings.txt without changing the stored config', () => {
    const config = { language: 'Solidity', settings: { viaIR: true, remappings: ['a/=lib/a/'] } }
    const first = JSON.parse(compilerInputForConfigFile(sources, config, ['@oz/=lib/oz/']))
    const second = JSON.parse(compilerInputForConfigFile(sources, config, ['@oz/=lib/oz/']))
    expect(first.settings.remappings).toEqual(['a/=lib/a/', '@oz/=lib/oz/'])
    expect(second.settings.remappings).toEqual(first.settings.remappings)
    expect(config.settings.remappings).toEqual(['a/=lib/a/'])
    expect((config as any).sources).toBeUndefined()
    expect(first.settings.viaIR).toBe(true)
    expect(first.sources).toEqual(sources)
  })

  test('a config without outputSelection still asks solc for contracts', () => {
    const input = JSON.parse(compilerInputForConfigFile(sources, { language: 'Solidity', settings: { optimizer: { enabled: true, runs: 200 } } }))
    expect(input.settings.outputSelection['*']['*']).toContain('evm.bytecode')
    const custom = { '*': { '*': ['abi'] } }
    expect(JSON.parse(compilerInputForConfigFile(sources, { language: 'Solidity', settings: { outputSelection: custom } })).settings.outputSelection).toEqual(custom)
  })

  test('Yul drops remappings', () => {
    const input = JSON.parse(compilerInputForConfigFile(sources, { language: 'Yul', settings: { remappings: ['a/=b/'] } }, ['c/=d/']))
    expect(input.settings.remappings).toBeUndefined()
  })
})
