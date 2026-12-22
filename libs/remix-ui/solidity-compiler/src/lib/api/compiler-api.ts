import React from 'react';
import { compile, helper, Source, CompilerInputOptions, compilerInputFactory, CompilerInput, CompilationResult, SourceWithTarget } from '@remix-project/remix-solidity'
import { CompileTabLogic, parseContracts } from '@remix-ui/solidity-compiler' // eslint-disable-line
import { ConfigurationSettings, iSolJsonBinData, execution } from '@remix-project/remix-lib'

export const CompilerApiMixin = (Base) => class extends Base {
  currentFile: string
  compilationDetails: {
    contractMap: {
      file: string
    } | Record<string, any>,
    contractsDetails: Record<string, any>,
    target?: string,
    input?: string
  }
  compileErrors: any
  compileTabLogic: CompileTabLogic
  configurationSettings: ConfigurationSettings
  solJsonBinData: iSolJsonBinData

  onCurrentFileChanged: (fileName: string) => void
  // onResetResults: () => void
  onSetWorkspace: (isLocalhost: boolean, workspaceName: string) => void
  onFileRemoved: (path: string) => void
  onNoFileSelected: () => void
  onThemeChanged: (quality: string) => void
  onCompilationFinished: (compilationDetails: { contractMap: { file: string } | Record<string, any>, contractsDetails: Record<string, any> }) => void
  onSessionSwitched: () => void
  onContentChanged: () => void
  /** Set by the compiler panel: config file + pragma version step of its Compile button, run before every compile */
  beforeCompile?: (fileName: string, options?: { viaIR?: boolean }) => Promise<void>
  onFileClosed: (name: string) => void
  statusChanged: (data: { key: string | number, title?: string, type?: string }) => void

  setSolJsonBinData: (urls: iSolJsonBinData) => void

  initCompilerApi () {
    this.configurationSettings = null

    this._view = {
      warnCompilationSlow: null,
      errorContainer: null,
      contractEl: null
    }

    this.compilationDetails = {
      contractsDetails:{},
      contractMap: {}
    }
    this.data = {
      eventHandlers: {},
      loading: false
    }

    this.compileErrors = {}
    this.compiledFileName = ''
    this.currentFile = ''
  }

  onActivation () {
    this.listenToEvents()
  }

  onDeactivation () {
    this.off('editor', 'contentChanged')

    if (this.data.eventHandlers.onLoadingCompiler) {
      this.compiler.event.unregister('loadingCompiler', this.data.eventHandlers.onLoadingCompiler)
    }

    if (this.data.eventHandlers.onCompilerLoaded) {
      this.compiler.event.unregister('compilerLoaded', this.data.eventHandlers.onCompilerLoaded)
    }

    if (this.data.eventHandlers.onCompilationFinished) {
      this.compiler.event.unregister('compilationFinished', this.data.eventHandlers.onCompilationFinished)
    }

    this.off('filePanel', 'setWorkspace')

    this.off('remixd', 'rootFolderChanged')

    this.off('editor', 'sessionSwitched')

    if (this.data.eventHandlers.onStartingCompilation) {
      this.compileTabLogic.event.off('startingCompilation', this.data.eventHandlers.onStartingCompilation)
    }

    if (this.data.eventHandlers.onRemoveAnnotations) {
      this.compileTabLogic.event.off('removeAnnotations', this.data.eventHandlers.onRemoveAnnotations)
    }

    this.off('fileManager', 'currentFileChanged')

    this.off('fileManager', 'noFileSelected')

    this.off('theme', 'themeChanged')

    if (this.data.eventHandlers.onKeyDown) {
      window.document.removeEventListener('keydown', this.data.eventHandlers.onKeyDown)
    }
  }

  resolveContentAndSave (url) {
    return this.call('contentImport', 'resolveAndSave', url)
  }

  runScriptAfterCompilation (fileName: string) {
    this.call('compileAndRun', 'runScriptAfterCompilation', fileName)
  }

  compileWithHardhat () {
    return this.call('hardhat', 'compile')
  }

  compileWithFoundry () {
    return this.call('foundry', 'compile')
  }

  compileWithTruffle () {
    return this.call('truffle', 'compile')
  }

  logToTerminal (content) {
    return this.call('terminal', 'log', content)
  }

  getCompilationResult () {
    return this.compileTabLogic.compiler.state.lastCompilationResult
  }

  async getCompilerState () {
    return await this.compileTabLogic.getCompilerState()
  }

  /**
   * compile using @arg fileName.
   * The module UI will be updated accordingly to the new compilation result.
   * This function is used by remix-plugin compiler API.
   * @param {string} fileName to compile
   */
  compile (fileName, options?: { viaIR?: boolean }) {
    return this.compileWithPanelSteps(fileName, options)
  }

  // Shared by plugin calls and Ctrl/Cmd+S (compile() is overridden by the plugin to toast the caller).
  async compileWithPanelSteps (fileName, options?: { viaIR?: boolean }) {
    this.currentFile = fileName
    if (this.beforeCompile) await this.beforeCompile(fileName, options)
    let type = 'remix'
    if (await this.getAppParameter('hardhat-compilation')) type = 'hardhat'
    else if (await this.getAppParameter('truffle-compilation')) type = 'truffle'
    else if (await this.getAppParameter('foundry-compilation')) type = 'foundry'
    return this.compileTabLogic.runCompiler(type, fileName)
  }

  compileFile (event) {
    if (event.path.length > 0) {
      this.currentFile = event.path[0]
      this.compileTabLogic.compileFile(event.path[0])
    }
  }

  /**
   * compile using @arg compilationTargets and @arg settings
   * The module UI will *not* be updated, the compilation result is returned
   * This function is used by remix-plugin compiler API.
   * @param {object} map of source files.
   * @param {object} settings {evmVersion, optimize, runs, version, language}
   */
  async compileWithParameters (compilationTargets: Source, settings: CompilerInputOptions) {
    const compilerState = await this.getCompilerState()
    const version = settings.version || compilerState.currentVersion
    const settingsCompile: CompilerInput = JSON.parse(compilerInputFactory(null, settings))
    const res = await compile(
      compilationTargets,
      settingsCompile.settings,
      settings.language,
      version,
      (url, cb) => this.call('contentImport', 'resolveAndSave', url).then((result) => cb(null, result)).catch((error) => cb(error.message)))
    return res
  }

  // This function is used for passing the compiler configuration to 'remix-tests'
  async getCurrentCompilerConfig () {
    const compilerState = await this.getCompilerState()
    const compilerDetails: any = {
      currentVersion: compilerState.currentVersion,
      evmVersion: compilerState.evmVersion,
      optimize: compilerState.optimize,
      runs: compilerState.runs,
      viaIR: !!compilerState.viaIR
    }
    if (this.data.loading) {
      compilerDetails.currentVersion = this.data.loadingUrl
      compilerDetails.isUrl = true
    }
    return compilerDetails
  }

  /**
   * set the compiler configuration
   * This function is used by remix-plugin compiler API.
   * @param {object} settings {evmVersion, optimize, runs, version, language}
   */
  setCompilerConfig (settings) {
    this.configurationSettings = settings
  }

  fileExists (fileName) {
    return this.call('fileManager', 'exists', fileName)
  }

  writeFile (fileName, content) {
    return this.call('fileManager', 'writeFile', fileName, content)
  }

  readFile (fileName) {
    return this.call('fileManager', 'readFile', fileName)
  }

  open (fileName) {
    return this.call('fileManager', 'open', fileName)
  }

  saveCurrentFile () {
    return this.call('fileManager', 'saveCurrentFile')
  }

  resetResults() {
    try {
      this.currentFile = ''
      this.compilationDetails = {
        contractsDetails: {},
        contractMap: {}
      }
      this.statusChanged({ key: 'none' })
    } catch (e) {
      // do nothing
    }
  }

  listenToEvents () {
    this.on('editor', 'contentChanged', () => {
      this.statusChanged({ key: 'edited', title: 'The content has changed, needs recompilation', type: 'info' })
      if (this.onContentChanged) this.onContentChanged()
    })

    this.data.eventHandlers.onLoadingCompiler = (url) => {
      this.data.loading = true
      this.data.loadingUrl = url
      this.statusChanged({ key: 'loading', title: 'Loading compiler...', type: 'info' })
      this.emit('loadingCompiler', url)
    }
    this.compiler.event.register('loadingCompiler', this.data.eventHandlers.onLoadingCompiler)

    this.data.eventHandlers.onCompilerLoaded = (version, license) => {
      this.data.loading = false
      this.statusChanged({ key: 'none' })
      this.emit('compilerLoaded', version, license)
    }
    this.compiler.event.register('compilerLoaded', this.data.eventHandlers.onCompilerLoaded)

    this.data.eventHandlers.onStartingCompilation = () => {
      this.statusChanged({ key: 'loading', title: 'Compiling...', type: 'info' })
    }

    this.data.eventHandlers.onRemoveAnnotations = () => {
      this.call('editor', 'clearAnnotations')
    }

    this.on('filePanel', 'setWorkspace', (workspace) => {
      this.resetResults()
      if (this.onSetWorkspace) this.onSetWorkspace(workspace.isLocalhost, workspace.name)
    })

    this.on('fs', 'workingDirChanged', (path) => {
      this.resetResults()
      if (this.onSetWorkspace) this.onSetWorkspace(true, 'localhost')
    })

    this.on('fileManager', 'fileRemoved', (path) => {
      if (this.onFileRemoved) this.onFileRemoved(path)
    })

    this.on('remixd', 'rootFolderChanged', () => {
      this.resetResults()
      if (this.onSetWorkspace) this.onSetWorkspace(true, 'localhost')
    })

    this.on('editor', 'sessionSwitched', () => {
      if (this.onSessionSwitched) this.onSessionSwitched()
    })

    this.compileTabLogic.event.on('startingCompilation', this.data.eventHandlers.onStartingCompilation)
    this.compileTabLogic.event.on('removeAnnotations', this.data.eventHandlers.onRemoveAnnotations)

    this.data.eventHandlers.onCurrentFileChanged = (name) => {
      this.currentFile = name
      if (this.onCurrentFileChanged) this.onCurrentFileChanged(name)
    }
    this.on('fileManager', 'currentFileChanged', this.data.eventHandlers.onCurrentFileChanged)

    this.data.eventHandlers.onNoFileSelected = () => {
      this.currentFile = ''
      if (this.onNoFileSelected) this.onNoFileSelected()
    }
    this.on('fileManager', 'noFileSelected', this.data.eventHandlers.onNoFileSelected)

    this.data.eventHandlers.onFileClosed = (name: string) => {
      this.onFileClosed(name)
    }

    this.on('fileManager', 'fileClosed', this.data.eventHandlers.onFileClosed)

    this.on('compilerloader', 'jsonBinDataLoaded', (urls: iSolJsonBinData) => {
      try {
        this.setSolJsonBinData(urls)
      } catch (e){
      }
      this.solJsonBinData = urls
    })
    this.call('compilerloader', 'getJsonBinData')

    this.data.eventHandlers.onCompilationFinished = async (success: boolean, data: CompilationResult, source: SourceWithTarget, input: string, version: string) => {
      this.compileErrors = data
      if (success) {
        // forwarding the event to the appManager infra
        this.emit('compilationFinished', source.target, source, 'soljson', data, input, version)
        const hideWarnings = await this.getAppParameter('hideWarnings')
        if (data.errors && data.errors.length > 0 && !hideWarnings) {
          const warningsCount = data.errors.length
          this.statusChanged({
            key: warningsCount,
            title: `Compilation successful with ${warningsCount} warning${warningsCount > 1 ? 's' : ''}`,
            type: 'warning'
          })
        } else this.statusChanged({ key: 'succeed', title: 'Compilation successful', type: 'success' })
      } else {
        // source can be undefined (e.g. a compile fired while moving the compiler between panels)
        this.emit('compilationFailed', source?.target, source, 'soljson', data, input, version)
        this.compileTabLogic.compiler.state.lastCompilationResult = { data, source }
        const count = (data.errors ? data.errors.filter(error => error.severity === 'error').length : 0 + (data.error ? 1 : 0))
        this.statusChanged({ key: count, title: `Compilation failed with ${count} error${count > 1 ? 's' : ''}`, type: 'error' })
      }
      // Store the contracts and Update contract Selection
      if (success) {
        this.compilationDetails = await this.visitsContractApi(source, data)
        this.compilationDetails.input = input
      } else {
        this.compilationDetails = {
          contractMap: {},
          contractsDetails: {},
          target: source ? source.target : null
        }
      }
      if (this.onCompilationFinished) this.onCompilationFinished(this.compilationDetails)
      // set annotations
      if (data.errors) {
        for (const error of data.errors) {
          let pos = helper.getPositionDetails(error.formattedMessage)
          const file = pos.errFile
          if (file) {
            pos = {
              row: pos.errLine,
              column: pos.errCol,
              text: error.formattedMessage,
              type: error.severity
            }
            await this.call('editor', 'addAnnotation', pos, file)
          }
        }
      }
    }
    this.compiler.event.register('compilationFinished', this.data.eventHandlers.onCompilationFinished)

    this.on('foundry', 'compilationFinished', (target, sources, lang, output, version) => {
      const contract = output.contracts[target][Object.keys(output.contracts[target])[0]]
      sources.target = target
      this.data.eventHandlers.onCompilationFinished(true, output, sources, JSON.stringify(contract.metadata), version)
    })

    this.on('hardhat', 'compilationFinished', (target, sources, lang, output, version) => {
      const contract = output.contracts[target][Object.keys(output.contracts[target])[0]]
      sources.target = target
      this.data.eventHandlers.onCompilationFinished(true, output, sources, JSON.stringify(contract.metadata), version)
    })

    // the panel picks its colours from the theme quality (dark / light)
    this.data.eventHandlers.onThemeChanged = (theme) => {
      if (this.onThemeChanged) this.onThemeChanged(theme?.quality)
    }
    this.on('theme', 'themeChanged', this.data.eventHandlers.onThemeChanged)

    // Run the compiler instead of trying to save the website
    this.data.eventHandlers.onKeyDown = async (e) => {
      // ctrl+s or command+s
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.keyCode === 83 && this.currentFile !== '') {
        e.preventDefault()
        if (this.currentFile && (this.currentFile.endsWith('.sol') || this.currentFile.endsWith('.yul'))) {
          this.compileWithPanelSteps(this.currentFile).catch((error) => {
            this.call('notification', 'toast', error.message)
          })
        } else if (this.currentFile && this.currentFile.endsWith('.circom')) {
          await this.call('circuit-compiler', 'compile', this.currentFile)
        } else if (this.currentFile && this.currentFile.endsWith('.vy')) {
          await this.call('vyper', 'vyperCompileCustomAction', this.currentFile)
        }
      }
    }
    window.document.addEventListener('keydown', this.data.eventHandlers.onKeyDown)
  }

  async visitsContractApi (source, data): Promise<{ contractMap: { file: string } | Record<string, any>, contractsDetails: Record<string, any>, target?: string }> {
    return new Promise((resolve) => {
      if (!data.contracts || (data.contracts && Object.keys(data.contracts).length === 0)) {
        return resolve({
          contractMap: {},
          contractsDetails: {},
          target: source.target
        })
      }
      const contractMap = {}
      const contractsDetails = {}

      execution.txHelper.visitContracts(data.contracts, (contract) => {
        contractMap[contract.name] = contract
        contractsDetails[contract.name] = parseContracts(
          contract.name,
          contract.object,
          this.compiler.getSource(contract.file)
        )
      })
      return resolve({
        contractMap,
        contractsDetails,
        target: source.target
      })
    })
  }
}
