'use strict'

import { CompilerInput, Source, CompilerInputOptions, Language } from './types'

const DEFAULT_OUTPUT_SELECTION: CompilerInput['settings']['outputSelection'] = {
  '*': {
    '': ['ast'],
    '*': ['abi', 'metadata', 'devdoc', 'userdoc', 'storageLayout', 'evm.legacyAssembly', 'evm.bytecode', 'evm.deployedBytecode', 'evm.methodIdentifiers', 'evm.gasEstimates', 'evm.assembly']
  }
}

export default (sources: Source, opts: CompilerInputOptions): string => {
  const o: CompilerInput = {
    language: 'Solidity',
    sources: sources,
    settings: {
      optimizer: {
        enabled: opts.optimize === true,
        runs: opts.runs > -1 ? opts.runs : 200
      },
      libraries: opts.libraries,
      outputSelection: DEFAULT_OUTPUT_SELECTION,
      remappings: opts.remappings || [],
      viaIR: opts.viaIR ? opts.viaIR : undefined
    }
  }
  if (opts.evmVersion) {
    if (opts.evmVersion.toLowerCase() == 'default') {
      opts.evmVersion = null
    } else {
      o.settings.evmVersion = opts.evmVersion
    }
  }
  if (opts.language) {
    o.language = opts.language
  }
  if (opts.language === 'Yul' && o.settings.optimizer.enabled) {
    if (!o.settings.optimizer.details) { o.settings.optimizer.details = {} }
    o.settings.optimizer.details.yul = true
  }
  if (o.language === 'Yul' && o.settings && o.settings.remappings) {
    delete o.settings.remappings
  }
  return JSON.stringify(o)
}

export const Languages = ['Solidity', 'Yul']

export function getValidLanguage (val: string): Language {
  if (val !== undefined && val !== null && val) {
    const lang = val.slice(0, 1).toUpperCase() + val.slice(1).toLowerCase()
    return Languages.indexOf(lang) > -1 ? lang as Language : null
  }
  return null
}

/**
 * Compiler input from a user's config file, plus remappings.txt. Builds a copy:
 * the config is kept in compiler state and reused by every compile, so editing
 * it in place made its remappings grow on each run. A config without
 * outputSelection gets Remix's default, or solc compiles and returns no contracts.
 */
export function compilerInputForConfigFile(sources: Source, opts, remappings: string[] = []): string
{
  const settings = { ...(opts.settings || {}) }
  if (!settings.outputSelection) settings.outputSelection = DEFAULT_OUTPUT_SELECTION
  if (opts.language === 'Yul') delete settings.remappings
  else if (remappings.length) settings.remappings = Array.from(new Set([...(settings.remappings || []), ...remappings]))
  return JSON.stringify({ ...opts, settings, sources })
}
