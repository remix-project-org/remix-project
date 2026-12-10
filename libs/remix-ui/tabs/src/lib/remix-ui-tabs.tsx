import { fileDecoration, FileDecorationIcons } from '@remix-ui/file-decorators'
import { CustomTooltip, isQuickDappRemixVMIdentifier, normalizeQuickDappEnvironment, scrollIntoContainer } from '@remix-ui/helper'
import { Plugin } from '@remixproject/engine'

import React, { useState, useRef, useEffect, useReducer, useContext, useCallback } from 'react' // eslint-disable-line
import { FormattedMessage } from 'react-intl'
import { Tab, Tabs, TabList, TabPanel } from 'react-tabs'
import './remix-ui-tabs.css'
// import { QuickDappBanner } from './components/QuickDappBanner' // Removed: functionality now covered by FAB
import { QuickDappContractSelector, QuickDappFigmaPreparationResult, QuickDappSetupOptions } from '@remix-ui/quick-dapp-v2'
import { DeployedContract } from '@remix-ui/run-tab-deployed-contracts'
// AIRequestForm import removed — DApp creation now goes through AI Assistant chatPipe
import { values } from 'lodash'
import { AppContext } from '@remix-ui/app'
import { useAuth } from '@remix-ui/app'
import { TrackingContext } from '@remix-ide/tracking'
import { desktopConnectionType, Features } from '@remix-api'
import isElectron from 'is-electron'
import { CompileDropdown, RunScriptDropdown, EmptyDropdown, AmpSqlDropdown } from '@remix-ui/tabs'
// eslint-disable-next-line @nrwl/nx/enforce-module-boundaries
import TabProxy from 'apps/remix-ide/src/app/panels/tab-proxy'
import { Modal } from 'react-bootstrap'

/* eslint-disable-next-line */
export interface TabsUIProps {
  tabs: Array<Tab>
  plugin: TabProxy
  onSelect: (index: number) => void
  onClose: (index: number) => void
  onReorder?: (fromIndex: number, toIndex: number) => void
  onZoomOut: () => void
  onZoomIn: () => void
  onReady: (api: any) => void
  themeQuality: string
  maximize: boolean
  isDebugging?: boolean
  canRunScenario: boolean
}

export interface Tab {
  id: string
  icon: string
  iconClass: string
  name: string
  title: string
  tooltip: string
  show: boolean
}
export interface TabsUIApi {
  activateTab: (name: string) => void
  active: () => string
}
interface ITabsState {
  selectedIndex: number
  fileDecorations: fileDecoration[]
  currentExt: string
  name: string
}
interface ITabsAction {
  type: string
  payload: any
  ext?: string
  name?: string
}

const initialTabsState: ITabsState = {
  selectedIndex: -1,
  fileDecorations: [],
  currentExt: '',
  name: ''
}

const REMIX_VM_DAPP_WORKSPACE_MESSAGE = 'Creating another DApp from a DApp workspace is not supported with Remix VM. Switch to a persistent network, deploy the contract there, and try again.'

interface QuickDappStartSetup {
  contracts: DeployedContract[]
  primaryContract: DeployedContract
  matchingContractAddresses: string[]
  environmentId: string
  fixedFrontendMode?: 'inline' | 'workspace'
  sourceFileName: string
}

interface QuickDappNoContractsNotice {
  sourceFileName: string
  environmentName: string
}

const getCurrentQuickDappEnvironment = async (plugin: TabProxy): Promise<string> => {
  const provider = await plugin.call('blockchain', 'getProvider') as string
  if (isQuickDappRemixVMIdentifier(provider)) {
    return normalizeQuickDappEnvironment(provider)
  }

  const chainId = await plugin.call('blockchain', 'sendRpc', 'eth_chainId') as string
  if (!chainId) throw new Error('Could not resolve the current execution environment')
  return normalizeQuickDappEnvironment(chainId)
}

const tabsReducer = (state: ITabsState, action: ITabsAction) => {
  switch (action.type) {
  case 'SELECT_INDEX':
    return {
      ...state,
      currentExt: action.ext,
      selectedIndex: action.payload,
      name: action.name
    }
  case 'SET_FILE_DECORATIONS':
    return {
      ...state,
      fileDecorations: action.payload as fileDecoration[]
    }
  default:
    return state
  }
}
const PlayExtList = ['js', 'ts', 'sol', 'circom', 'vy', 'nr', 'yul', 'sql', 'subgraph']

// a childless component: react-tabs rewrites the children of every element inside TabList, which breaks the tooltip
const NewFileButton = ({ onClick }: { onClick: () => void }) => (
  <CustomTooltip placement="bottom" tooltipId="overlay-tooltip-new-file" tooltipText={<FormattedMessage id="remixUiTabs.newFile" />}>
    <span data-id="tabsNewFile" className="btn fas fa-plus text-dark d-flex p-2 ms-1 zoom-icon-btn" onClick={onClick}></span>
  </CustomTooltip>
)

export const TabsUI = (props: TabsUIProps) => {

  const [tabsState, dispatch] = useReducer(tabsReducer, initialTabsState)
  const currentIndexRef = useRef(-1)
  const tabsRef = useRef({})
  const tabsElement = useRef(null)
  const [ai_switch, setAI_switch] = useState<boolean>(true)
  const [bannerVisible, setBannerVisible] = useState<boolean>(true)
  const [quickDappStartSetup, setQuickDappStartSetup] = useState<QuickDappStartSetup | null>(null)
  const [quickDappNoContractsNotice, setQuickDappNoContractsNotice] = useState<QuickDappNoContractsNotice | null>(null)
  const draggedIndexRef = useRef<number>(-1)
  const [dropTarget, setDropTarget] = useState<{ index: number, side: 'before' | 'after' } | null>(null)
  const tabs = useRef(props.tabs)
  tabs.current = props.tabs // we do this to pass the tabs list to the onReady callbacks
  const appContext = useContext(AppContext)
  const { features } = useAuth()
  const { trackMatomoEvent } = useContext(TrackingContext)
  const canRunScenario = props.canRunScenario

  const compileSeq = useRef(0)
  const compileWatchdog = useRef<number | null>(null)
  const settledSeqRef = useRef<number>(0)

  const [compileState, setCompileState] = useState<'idle' | 'compiling' | 'compiled'>('idle')

  const isVegaVisualization = tabsState.name && tabsState.name.indexOf('amp/vega-specs/') !== -1 && tabsState.currentExt === 'json'

  useEffect(() => {
    if (props.tabs[tabsState.selectedIndex] && props.tabs[tabsState.selectedIndex].show) {
      // scroll only the tab strip; scrollIntoView would also scroll the host page when embedded in an iframe
      scrollIntoContainer(tabsRef.current[tabsState.selectedIndex], {
        behavior: 'smooth',
        block: 'nearest',
        inline: 'nearest'
      })
    }
  }, [tabsState.selectedIndex])

  useEffect(() => {
    // Removed pluginIsClosed listener as the event is no longer emitted
  }, [])

  // Toggle the copilot in editor when clicked to update in status bar
  useEffect(() => {
    const run = async () => {
      props.plugin.on('settings', 'copilotChoiceUpdated', async (isChecked) => {
        setAI_switch(isChecked)
      })
    }
    if (tabsState.currentExt === 'sol') run()
  }, [tabsState.currentExt])

  const getAI = async () => {
    try {
      const init_state = await props.plugin.call('settings', 'getCopilotSetting')
      if (init_state === undefined || init_state === null) {
        await props.plugin.call('settings', 'updateCopilotChoice', ai_switch)
        return ai_switch
      }
      return init_state
    } catch (e) {
      return false
    }
  }

  const getFileDecorationClasses = (tab: any) => {
    const fileDecoration = tabsState.fileDecorations.find((fileDecoration: fileDecoration) => {
      if (`${fileDecoration.workspace.name}/${fileDecoration.path}` === tab.name) return true
    })
    return fileDecoration && fileDecoration.fileStateLabelClass
  }

  const getFileDecorationIcons = (tab: any) => {
    return <FileDecorationIcons file={{ path: tab.name }} fileDecorations={tabsState.fileDecorations} />
  }

  const resetTabDrag = () => {
    draggedIndexRef.current = -1
    setDropTarget(null)
  }

  const handleTabDragStart = (event: React.DragEvent, index: number) => {
    draggedIndexRef.current = index
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', props.tabs[index].name) // required by Firefox to start the drag
  }

  const getDropSide = (event: React.DragEvent): 'before' | 'after' => {
    const rect = event.currentTarget.getBoundingClientRect()
    return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  }

  const handleTabDragOver = (event: React.DragEvent, index: number) => {
    if (draggedIndexRef.current < 0) return // not a tab being dragged (e.g. a file from the OS)
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const side = getDropSide(event)
    setDropTarget((current) => current && current.index === index && current.side === side ? current : { index, side })
  }

  const handleTabDrop = (event: React.DragEvent, index: number) => {
    const from = draggedIndexRef.current
    if (from < 0) return
    event.preventDefault()
    let to = getDropSide(event) === 'after' ? index + 1 : index
    if (from < to) to -= 1
    moveTab(from, to)
  }

  // the empty header space after the last tab moves the dragged tab to the end
  const isOverStrip = (event: React.DragEvent) =>
    !(event.target as HTMLElement).closest('.tab') && !!tabsElement.current && event.clientX > tabsElement.current.getBoundingClientRect().left

  const handleStripDragOver = (event: React.DragEvent) => {
    if (draggedIndexRef.current < 0 || !isOverStrip(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    let lastVisible = props.tabs.length - 1
    while (lastVisible > 0 && !props.tabs[lastVisible].show) lastVisible--
    setDropTarget((current) => current && current.index === lastVisible && current.side === 'after' ? current : { index: lastVisible, side: 'after' })
  }

  const handleStripDrop = (event: React.DragEvent) => {
    const from = draggedIndexRef.current
    if (from < 0 || !isOverStrip(event)) return
    event.preventDefault()
    moveTab(from, props.tabs.length - 1)
  }

  const moveTab = (from: number, to: number) => {
    resetTabDrag()
    if (to === from) return

    // selection is index based: keep the active tab highlighted at its new position
    const activeName = active()
    const reordered = [...props.tabs]
    reordered.splice(to, 0, reordered.splice(from, 1)[0])
    const newActiveIndex = reordered.findIndex((tab) => tab.name === activeName)
    if (newActiveIndex > -1) {
      currentIndexRef.current = newActiveIndex
      dispatch({ type: 'SELECT_INDEX', payload: newActiveIndex, ext: getExt(activeName), name: activeName })
    }
    props.onReorder(from, to)
  }

  const renderTab = (tab: Tab, index) => {
    const classNameImg = 'my-1 me-1 text-dark ' + tab.iconClass
    const classNameTab = 'nav-item nav-link d-flex justify-content-center align-items-center px-2 py-1 tab' + (index === currentIndexRef.current ? ' active' : '')
    const invert = props.themeQuality === 'dark' ? 'invert(1)' : 'invert(0)'

    const handleTabMouseDown = (event: React.MouseEvent, tabIndex: number) => {
      if (event.button === 1) {
        event.preventDefault()
        event.stopPropagation()
        props.onClose(tabIndex)
      }
    }

    const dropClass = dropTarget && dropTarget.index === index ? ` tab-drop-${dropTarget.side}` : ''
    const draggingClass = draggedIndexRef.current === index ? ' tab-dragging' : ''

    return (
      <CustomTooltip tooltipId="tabsActive" tooltipText={tab.tooltip} tooltipClasses="text-nowrap" placement="bottom-start">
        <div
          ref={(el) => {
            tabsRef.current[index] = el
          }}
          className={classNameTab + dropClass + draggingClass}
          data-id={index === currentIndexRef.current ? 'tab-active' : ''}
          data-path={tab.name}
          draggable={!!props.onReorder}
          onDragStart={(event) => handleTabDragStart(event, index)}
          onDragOver={(event) => handleTabDragOver(event, index)}
          onDrop={(event) => handleTabDrop(event, index)}
          onDragEnd={resetTabDrag}
          onMouseDown={(event) => handleTabMouseDown(event, index)}
        >
          {tab.icon ? <img className="my-1 me-1 iconImage" src={tab.icon} /> : <i className={classNameImg}></i>}
          <span className={`title-tabs ${getFileDecorationClasses(tab)}`}>{tab.title}</span>
          {getFileDecorationIcons(tab)}
          <span
            className="close-tabs"
            data-id={`close_${tab.name}`}
            onClick={(event) => {
              props.onClose(index)
              event.stopPropagation()
            }}
          >
            <i className="text-dark fas fa-times"></i>
          </span>
        </div>
      </CustomTooltip>
    )
  }

  const active = () => {
    if (currentIndexRef.current < 0) return ''
    if (!tabs.current[currentIndexRef.current]) return ''
    return tabs.current[currentIndexRef.current].name
  }

  const activateTab = (name: string) => {
    const index = tabs.current.findIndex((tab) => tab.name === name)
    currentIndexRef.current = index
    const ext = getExt(name)
    props.plugin.emit('extChanged', ext)
    dispatch({ type: 'SELECT_INDEX', payload: index, ext: getExt(name), name })
  }

  const setFileDecorations = (fileStates: fileDecoration[]) => {
    getAI().then(value => setAI_switch(value)).catch(error => console.log(error))
    dispatch({ type: 'SET_FILE_DECORATIONS', payload: fileStates })
  }

  const transformScroll = (event) => {
    if (!event.deltaY) {
      return
    }

    event.currentTarget.scrollLeft += event.deltaY + event.deltaX
    event.preventDefault()
  }

  useEffect(() => {
    props.onReady({
      activateTab,
      active,
      setFileDecorations
    })
    return () => {
      if (tabsElement.current) tabsElement.current.removeEventListener('wheel', transformScroll)
    }
  }, [])

  const getExt = (path) => {
    const root = path.split('#')[0].split('?')[0]
    const ext = root.indexOf('.') !== -1 ? /[^.]+$/.exec(root) : null
    if (ext) return ext[0].toLowerCase()
    else return ''
  }

  useEffect(() => {
    setCompileState('idle')
  }, [tabsState.selectedIndex])

  useEffect(() => {
    if (!props.plugin || tabsState.selectedIndex < 0) return

    const currentPath = props.tabs[tabsState.selectedIndex]?.name
    if (!currentPath) return

    const listener = (path: string) => {
      if (currentPath.endsWith(path)) {
        setCompileState('idle')
      }
    }

    props.plugin.on('editor', 'contentChanged', listener)

    return () => {
      props.plugin.off('editor', 'contentChanged')
    }
  }, [tabsState.selectedIndex, props.plugin, props.tabs])

  const handleCompileAndPublish = async (storageType: 'ipfs' | 'swarm') => {
    setCompileState('compiling')

    await props.plugin.call('manager', 'activatePlugin', 'solidity')
    await props.plugin.call('menuicons', 'select', 'solidity')
    try {
      await props.plugin.call('solidity', 'compile', active().substr(active().indexOf('/') + 1, active().length))
      trackMatomoEvent?.({
        category: 'editor',
        action: 'publishFromEditor',
        name: storageType,
        isClick: true
      })

      setTimeout(async () => {
        let buttonId
        if (storageType === 'ipfs') {
          buttonId = 'publishOnIpfs'
        } else {
          buttonId = 'publishOnSwarm'
        }

        const buttonToClick = document.getElementById(buttonId)

        if (buttonToClick) {
          buttonToClick.click()
        } else {
          await props.plugin.call('notification', 'toast', `Compilation failed, skipping 'Publish'.`)
          await props.plugin.call('manager', 'activatePlugin', 'solidity')
          await props.plugin.call('menuicons', 'select', 'solidity')
        }
      }, 500)

    } catch (e) {
      console.error(e)
      await props.plugin.call('notification', 'toast', `Compilation failed, skipping 'Publish'.`)
      await props.plugin.call('manager', 'activatePlugin', 'solidity')
      await props.plugin.call('menuicons', 'select', 'solidity')
    }

    setCompileState('idle')
  }

  const handleRunScript = async (runnerKey: string) => {
    if (runnerKey === 'new_script') {
      try {
        const path = 'scripts'
        let newScriptPath = `${path}/new_script.ts`
        let counter = 1

        while (await props.plugin.call('fileManager', 'exists', newScriptPath)) {
          newScriptPath = `${path}/new_script_${counter}.ts`
          counter++
        }

        const boilerplateContent = `// This script can be used to deploy and interact with your contracts.
//
// See the Remix documentation for more examples:
// https://remix-ide.readthedocs.io/en/latest/running_js_scripts.html

(async () => {
    try {
        console.log('Running script...')
    } catch (e) {
        console.error(e.message)
    }
})()`

        await props.plugin.call('fileManager', 'writeFile', newScriptPath, boilerplateContent)
        trackMatomoEvent?.({
          category: 'editor',
          action: 'runScript',
          name: 'new_script',
          isClick: true
        })
      } catch (e) {
        console.error(e)
        props.plugin.call('notification', 'toast', `Error creating new script: ${e.message}`)
      }
      return
    }

    const path = active().substr(active().indexOf('/') + 1)
    if (!path || !PlayExtList.includes(getExt(path))) {
      props.plugin.call('notification', 'toast', 'A runnable file (.js, .ts) must be selected.')
      return
    }

    try {
      setCompileState('compiling')

      const configurations = await props.plugin.call('scriptRunnerBridge', 'getConfigurations')

      const selectedConfig = configurations.find(c => c.name === runnerKey)
      if (!selectedConfig) {
        throw new Error(`Runner configuration "${runnerKey}" not found.`)
      }

      await props.plugin.call('scriptRunnerBridge', 'selectScriptRunner', selectedConfig)

      const content = await props.plugin.call('fileManager', 'readFile', path)
      await props.plugin.call('scriptRunnerBridge', 'execute', content, path)

      setCompileState('compiled')
      trackMatomoEvent?.({
        category: 'editor',
        action: 'runScriptWithEnv',
        name: runnerKey,
        isClick: true
      })
    } catch (e) {
      console.error(e)
      props.plugin.call('notification', 'toast', `Error running script: ${e.message}`)
      setCompileState('idle')
    }
  }

  const waitForFreshCompilationResult = async (
    mySeq: number,
    targetPath: string,
    startMs: number,
    maxWaitMs = 1500,
    intervalMs = 120
  ) => {
    const norm = (p: string) => p.replace(/^\/+/, '')
    const fileName = norm(targetPath).split('/').pop() || norm(targetPath)

    const hasFile = (res: any) => {
      if (!res) return false
      const byContracts =
        res.contracts && typeof res.contracts === 'object' &&
        Object.keys(res.contracts).some(k => k.endsWith(fileName) || norm(k) === norm(targetPath))
      const bySources =
        res.sources && typeof res.sources === 'object' &&
        Object.keys(res.sources).some(k => k.endsWith(fileName) || norm(k) === norm(targetPath))
      return byContracts || bySources
    }

    let last: any = null
    const until = startMs + maxWaitMs
    while (Date.now() < until) {
      if (mySeq !== compileSeq.current) return null
      try {
        const res = await props.plugin.call('solidity', 'getCompilationResult')
        last = res
        const ts = (res && (res.timestamp || res.timeStamp || res.time || res.generatedAt)) || null
        const isFreshTime = typeof ts === 'number' ? ts >= startMs : true
        if (res && hasFile(res) && isFreshTime) return res
      } catch { }
      await new Promise(r => setTimeout(r, intervalMs))
    }
    return last
  }

  const attachCompilationListener = (compilerName: string, mySeq: number, path: string, startedAt: number) => {
    try { props.plugin.off(compilerName, 'compilationFinished') } catch { }

    const onFinished = async (_success: boolean) => {
      if (mySeq !== compileSeq.current || settledSeqRef.current === mySeq) return

      if (compileWatchdog.current) {
        clearTimeout(compileWatchdog.current)
        compileWatchdog.current = null
      }

      const fresh = await waitForFreshCompilationResult(mySeq, path, startedAt)

      if (!fresh) {
        setCompileState('idle')
        await props.plugin.call('manager', 'activatePlugin', 'solidity')
        await props.plugin.call('menuicons', 'select', 'solidity')
      } else {
        const errs = Array.isArray(fresh.errors) ? fresh.errors.filter((e: any) => (e.severity || e.type) === 'error') : []
        if (errs.length > 0) {
          setCompileState('idle')
          await props.plugin.call('manager', 'activatePlugin', 'solidity')
          await props.plugin.call('menuicons', 'select', 'solidity')
        } else {
          setCompileState('compiled')
        }
      }
      settledSeqRef.current = mySeq
      try { props.plugin.off(compilerName, 'compilationFinished') } catch { }
    }
    props.plugin.on(compilerName, 'compilationFinished', onFinished)
  }

  const handleRunScenario = async () => {
    try {
      const currentFile = await props.plugin.call('fileManager', 'getCurrentFile')
      if (!currentFile) {
        await props.plugin.call('notification', 'toast', 'No file selected.')
        return
      }
      setCompileState('compiling')
      await props.plugin.call('udappTransactions', 'runScenario', currentFile)
      setCompileState('compiled')
    } catch (error) {
      console.error('Error running scenario:', error)
      await props.plugin.call('notification', 'toast', `Error running scenario: ${error.message}`)
      setCompileState('idle')
    }
  }

  const handleCompileClick = async () => {
    if (canRunScenario) {
      await handleRunScenario()
      return
    }

    setCompileState('compiling')
    trackMatomoEvent?.({
      category: 'editor',
      action: 'clickRunFromEditor',
      name: tabsState.currentExt,
      isClick: true
    })

    try {
      const activePathRaw = active()
      if (!activePathRaw || activePathRaw.indexOf('/') === -1) {
        setCompileState('idle')
        props.plugin.call('notification', 'toast', 'No file selected.')
        return
      }
      const path = activePathRaw.substr(activePathRaw.indexOf('/') + 1)

      if (tabsState.currentExt === 'js' || tabsState.currentExt === 'ts') {
        try {
          const content = await props.plugin.call('fileManager', 'readFile', path)
          await props.plugin.call('scriptRunnerBridge', 'execute', content, path)
          setCompileState('compiled')
        } catch (e) {
          console.error(e)
          props.plugin.call('notification', 'toast', `Script error: ${e.message}`)
          setCompileState('idle')
        }
        return
      }

      if (tabsState.currentExt === 'sql') {
        try {
          const content = await props.plugin.call('fileManager', 'readFile', path)
          const authToken: string | undefined = await props.plugin.call('config', 'getEnv', 'AMP_QUERY_TOKEN');
          const baseUrl: string | undefined = await props.plugin.call('config', 'getEnv', 'AMP_QUERY_URL');
          // Perform the Amp query
          props.plugin.call('notification', 'toast', 'Performing the query...')
          const data = await props.plugin.call('amp', 'performAmpQuery', content, baseUrl, authToken)
          const result = {
            query: content,
            data
          }
          const resultPath = `./amp/results/query-${Date.now()}.json`
          await props.plugin.call('fileManager', 'writeFile', resultPath, JSON.stringify(result, null, '\t'))
          props.plugin.call('notification', 'toast', `Query done. Result has been added to ${resultPath}`)
          setCompileState('compiled')
        } catch (e) {
          console.error(e)
          props.plugin.call('notification', 'toast', `SQL error: ${e.message}`)
          setCompileState('idle')
        }
        return
      }

      if (tabsState.currentExt === 'subgraph') {
        try {
          props.plugin.call('notification', 'toast', 'Running subgraph query...')
          await props.plugin.call('thegraph', 'runSubgraphFile', path)
          setCompileState('compiled')
        } catch (e) {
          console.error(e)
          props.plugin.call('notification', 'toast', `Subgraph error: ${e.message}`)
          setCompileState('idle')
        }
        return
      }

      if (isVegaVisualization) {
        try {
          const file = await props.plugin.call('fileManager', 'getCurrentFile')
          await props.plugin.call('vega', 'generateVisualization', file)
        } catch (e) {
          props.plugin.call('terminal', 'log', { type: 'error', value: e.message })
        }
      }

      const compilerName = {
        sol: 'solidity',
        yul: 'solidity',
        vy: 'vyper',
        circom: 'circuit-compiler',
        nr: 'noir-compiler'
      }[tabsState.currentExt]

      if (!compilerName) {
        setCompileState('idle')
        return
      }

      await props.plugin.call('fileManager', 'saveCurrentFile')
      try {
        await props.plugin.call('manager', 'activatePlugin', compilerName)
      } catch (e: any) {
        const isNoir = compilerName === 'noir-compiler'
        const isAlreadyRendered = typeof e.message === 'string' && e.message.includes('already rendered')

        if (isNoir && isAlreadyRendered) {
          console.warn('Noir plugin is already active, skipping activation to proceed with compilation.')
        } else {
          throw e
        }
      }

      const mySeq = ++compileSeq.current
      const startedAt = Date.now()

      attachCompilationListener(compilerName, mySeq, path, startedAt)

      if (compileWatchdog.current) clearTimeout(compileWatchdog.current)
      compileWatchdog.current = window.setTimeout(async () => {
        if (mySeq !== compileSeq.current || settledSeqRef.current === mySeq) return
        const maybe = await props.plugin.call('solidity', 'getCompilationResult').catch(() => null)
        if (maybe) {
          const fresh = await waitForFreshCompilationResult(mySeq, path, startedAt, 400, 120)
          if (fresh) {
            const errs = Array.isArray(fresh.errors) ? fresh.errors.filter((e: any) => (e.severity || e.type) === 'error') : []
            setCompileState(errs.length ? 'idle' : 'compiled')
            if (errs.length) {
              await props.plugin.call('manager', 'activatePlugin', compilerName)
              await props.plugin.call('menuicons', 'select', compilerName)
            }
            settledSeqRef.current = mySeq
            return
          }
        }
        setCompileState('idle')
        await props.plugin.call('manager', 'activatePlugin', compilerName)
        await props.plugin.call('menuicons', 'select', compilerName)
        settledSeqRef.current = mySeq
        try { props.plugin.off(compilerName, 'compilationFinished') } catch { }
      }, 3000)

      if (tabsState.currentExt === 'vy') {
        await props.plugin.call(compilerName, 'vyperCompileCustomAction')
      } else {
        await props.plugin.call(compilerName, 'compile', path).catch((error) => {
          props.plugin.call('notification', 'toast', error.message)
        })
      }

    } catch (e) {
      console.error(e)
      setCompileState('idle')
    }
  }

  const onNotify = (text: string, duration?: number) => {
    props.plugin.call('notification', 'toast', text, duration)
  }

  // Removed: QuickDapp functionality now covered by FAB
  // const handleQuickDappBannerClose = () => {
  //   setBannerVisible(false)
  // }

  const handleQuickDappStartNow = async () => {

    const currentFile = tabsState.name
    const currentFileName = currentFile?.split('/').pop() || ''

    let sourceIsDappWorkspace = false
    try {
      const currentWs = await props.plugin.call('filePanel', 'getCurrentWorkspace')
      sourceIsDappWorkspace = currentWs?.name?.startsWith('dapp-') === true
      if (sourceIsDappWorkspace && isElectron()) {
        props.plugin.call('notification', 'toast',
          'Creating another DApp from a DApp workspace is not supported in Remix Desktop because generation is inline-only.'
        )
        return
      }
      if (sourceIsDappWorkspace) {
        const providerObject = await props.plugin.call('blockchain', 'getProviderObject')
        if (isQuickDappRemixVMIdentifier(providerObject?.name)) {
          console.warn('[QDBinding] workspace.creation.blocked', {
            sourceWorkspace: currentWs?.name,
            targetMode: 'workspace',
            reason: 'remix_vm_from_dapp_workspace'
          })
          try {
            await props.plugin.call('notification', 'toast', REMIX_VM_DAPP_WORKSPACE_MESSAGE)
          } catch (e) { /* best-effort */ }
          return
        }
      }
    } catch (e) { /* proceed if check fails */ }

    const isDesktop = isElectron()
    let instances: DeployedContract[] = []
    try {
      const deployed = await props.plugin.call('udappDeployedContracts', 'getDeployedContracts') || []
      instances = deployed.filter((contract: DeployedContract) => contract?.address && contract?.name)
    } catch (e) {
      console.warn('[QuickDapp] Could not fetch deployed contracts:', e)
      props.plugin.call('notification', 'toast', 'Could not check deployed contracts. Please try again.')
      return
    }

    if (instances.length === 0) {
      let environmentName = 'Current environment'
      try {
        const providerObject = await props.plugin.call('blockchain', 'getProviderObject')
        const providerName = providerObject?.name || ''
        if (providerName.startsWith('vm')) {
          environmentName = 'Remix VM'
        } else {
          const network = await props.plugin.call('network', 'detectNetwork')
          environmentName = network?.name || providerName || environmentName
        }
      } catch (_) { /* keep fallback */ }
      setQuickDappNoContractsNotice({ sourceFileName: currentFileName, environmentName })
      return
    }

    let environmentId: string
    try {
      environmentId = await getCurrentQuickDappEnvironment(props.plugin)
    } catch (_) {
      props.plugin.call('notification', 'toast', 'Could not confirm the current network. Please try again.')
      return
    }

    let matchingInstances: DeployedContract[] = []
    if (currentFileName && instances.length > 0) {
      matchingInstances = instances.filter((inst) => {
        const instFile = inst.contractData?.contract?.file || inst.filePath || ''
        return instFile && instFile.endsWith(currentFileName)
      })
      if (matchingInstances.length === 0) {
        const baseName = currentFileName.replace('.sol', '')
        matchingInstances = instances.filter((inst) =>
          baseName.toLowerCase().includes(inst.name?.toLowerCase())
        )
      }
    }

    const primaryContract = matchingInstances[0] || instances[0]
    setQuickDappStartSetup({
      contracts: instances,
      primaryContract,
      matchingContractAddresses: matchingInstances.map((contract) => contract.address.toLowerCase()),
      environmentId,
      fixedFrontendMode: isDesktop ? 'inline' : sourceIsDappWorkspace ? 'workspace' : undefined,
      sourceFileName: currentFileName
    })
  }

  const handleQuickDappStartConfirm = async (options: QuickDappSetupOptions) => {
    const setup = quickDappStartSetup
    if (!setup) return

    try {
      const currentEnvironment = await getCurrentQuickDappEnvironment(props.plugin)
      if (currentEnvironment !== setup.environmentId) {
        props.plugin.call('notification', 'toast', 'The network changed while QuickDapp setup was open. Switch back or reopen the setup.')
        return
      }

      setQuickDappStartSetup(null)
      const providerObject = await props.plugin.call('blockchain', 'getProviderObject')
      const providerName = providerObject?.name || 'vm-unknown'
      const chainId = setup.environmentId
      let networkName = providerName
      if (!providerName.startsWith('vm')) {
        const network = await props.plugin.call('network', 'detectNetwork')
        networkName = network?.name || providerName
      }

      const frontendMode = setup.fixedFrontendMode || options.frontendMode
      const primary = options.primaryContract
      const additionalContracts = options.additionalContracts
      const design = options.design || (options.figmaContextId ? 'Match the validated Figma design' : 'Modern dark mode single-page DApp using React and Ethers.js')
      const designSummary = options.figmaContextId ? `Figma: ${options.figmaUrl}` : options.design || 'defaults'
      const setupOptionsSummary = [
        `Location: ${frontendMode === 'inline' ? 'Inline' : 'Workspace'}`,
        `Base mini-app: ${options.isBaseMiniApp ? 'Yes' : 'No'}`,
        `Design: ${designSummary}`,
        `Subgraph: ${options.subgraphFilePath || 'None'}`
      ].join(', ')

      const prompt = `I want to create a DApp frontend. The user confirmed all setup options in the QuickDapp UI. Do not ask the setup question again and do not change the confirmed values.

Confirmed contracts:
- Main: ${primary.name} at ${primary.address}
- Additional: ${additionalContracts.length > 0 ? additionalContracts.map((contract) => `${contract.name} at ${contract.address}`).join(', ') : 'None'}

Call generate_dapp now with:
- description: ${JSON.stringify(design)}
- contractName: ${JSON.stringify(primary.name)}
- contractAddress: ${JSON.stringify(primary.address)}
- chainId: ${JSON.stringify(chainId)}
- additionalContracts: ${additionalContracts.length > 0 ? JSON.stringify(additionalContracts.map((contract) => ({ contractName: contract.name, contractAddress: contract.address }))) : 'omit this field'}
- frontendMode: ${JSON.stringify(frontendMode)}
- isBaseMiniApp: ${options.isBaseMiniApp}
- figmaUrl: ${options.figmaUrl ? JSON.stringify(options.figmaUrl) : 'omit this field'}
- figmaContextId: ${options.figmaContextId ? JSON.stringify(options.figmaContextId) : 'omit this field'}
- subgraphFilePath: ${options.subgraphFilePath ? JSON.stringify(options.subgraphFilePath) : 'omit this field'}
- setupOptionsConfirmed: true
- setupOptionsSummary: ${JSON.stringify(setupOptionsSummary)}

For Inline mode, preserve the existing /frontend overwrite confirmation flow.`

      try {
        await props.plugin.call('manager', 'activatePlugin', 'remix-ai-assistant')
      } catch (_) { /* may already be active */ }
      try {
        await props.plugin.call('rightSidePanel', 'focusPanel')
      } catch (_) { /* best-effort */ }
      await props.plugin.call('remixaiassistant' as any, 'chatPipe', prompt, false, {
        source: 'editor-tabs',
        presetId: 'quickdapp-start',
        displayText: `Create a DApp\n${primary.name} · ${networkName} · ${frontendMode === 'inline' ? 'Inline' : 'New workspace'}`
      })
    } catch (error: any) {
      console.error('[QuickDapp] Could not start DApp generation:', error)
      props.plugin.call('notification', 'toast', 'Could not start DApp generation. Please try again.')
    }
  }

  const validateQuickDappStartEnvironment = async (): Promise<string | undefined> => {
    if (!quickDappStartSetup) return 'QuickDapp setup is no longer available. Reopen it and try again.'
    try {
      const currentEnvironment = await getCurrentQuickDappEnvironment(props.plugin)
      if (currentEnvironment !== quickDappStartSetup.environmentId) {
        return 'The network changed while QuickDapp setup was open. Switch back or reopen the setup.'
      }
    } catch (_) {
      return 'Could not confirm the current network. Please try again.'
    }
  }

  useEffect(() => {
    setBannerVisible(true)
  }, [tabsState.selectedIndex])

  // Removed: QuickDapp functionality now covered by FAB
  // const shouldShowQuickDappBanner = (() => {
  //   if (tabsState.currentExt !== 'sol' || !bannerVisible) return false
  //   const quickdappEnabled = appContext?.appConfig?.['quickdapp.enabled']
  //   if (quickdappEnabled === false) return false
  //   return true
  // })()

  let mainLabel = ''
  if (canRunScenario) {
    mainLabel = compileState === 'compiling' ? 'Running...' : 'Run'
  } else if (tabsState.currentExt === 'sql') {
    mainLabel = 'Run SQL'
  } else if (tabsState.currentExt === 'subgraph') {
    mainLabel = compileState === 'compiling' ? 'Running...' : 'Run Query'
  } else if (isVegaVisualization) {
    mainLabel = 'Generate Visualization'
  } else {
    mainLabel = (tabsState.currentExt === 'js' || tabsState.currentExt === 'ts')
      ? (compileState === 'compiling' ? "Run script" :
        compileState === 'compiled' ? "Run script" : "Run script")
      : (compileState === 'compiling' ? "Compiling..." :
        compileState === 'compiled' ? "Compiled" : "Compile")
  }
  let dropDown
  if (tabsState.currentExt === 'js' || tabsState.currentExt === 'ts') {
    dropDown = (
      <><RunScriptDropdown
        onNotify={onNotify}
        plugin={props.plugin}
        onRun={handleRunScript}
        disabled={!(PlayExtList.includes(tabsState.currentExt)) || compileState === 'compiling'}
      />
      </>
    )
  } else if (tabsState.currentExt === 'sol' || tabsState.currentExt === 'yul') {
    dropDown = (
      <>
        <CompileDropdown
          tabPath={active().substr(active().indexOf('/') + 1, active().length)}
          compiledFileName={active()}
          plugin={props.plugin}
          disabled={!(PlayExtList.includes(tabsState.currentExt)) || compileState === 'compiling'}
          onRequestCompileAndPublish={handleCompileAndPublish}
          setCompileState={setCompileState}
        />
      </>
    )
  } else if (tabsState.currentExt === 'sql') {
    dropDown = (
      <>
        <AmpSqlDropdown
          onNotify={onNotify}
          plugin={props.plugin}
          disabled={!(PlayExtList.includes(tabsState.currentExt)) || compileState === 'compiling'}
        />
      </>
    )
  } else {
    dropDown = (
      <>
        <EmptyDropdown />
      </>
    )
  }

  let btnDisabled = compileState === 'compiling' || !PlayExtList.includes(tabsState.currentExt)
  if (isVegaVisualization) {
    btnDisabled = false
  }

  const handleDebugWithRemixAI = async () => {
    try {
      // When debugging is active, ensure AI assistant is always on the right side
      if (props.isDebugging) {
        // First, activate the AI assistant to ensure it's loaded
        await props.plugin.call('manager', 'activatePlugin', 'remixaiassistant')

        // Check if AI assistant is currently active in the left side panel
        const leftPanelActive = await props.plugin.call('sidePanel', 'currentFocus')

        // Check if AI assistant is currently active in the right side panel
        const rightPanelActive = await props.plugin.call('rightSidePanel', 'currentFocus')

        if (leftPanelActive === 'remixaiassistant') {
          // AI is on the left side during debugging - move it to the right side
          const profile = await props.plugin.call('remixaiassistant', 'getProfile')
          await props.plugin.call('sidePanel', 'pinView', profile)
        } else if (rightPanelActive !== 'remixaiassistant') {
          // AI is not on either panel - pin it to the right side
          const profile = await props.plugin.call('remixaiassistant', 'getProfile')
          await props.plugin.call('sidePanel', 'pinView', profile)
        }
      }

      // Show right side panel if it's hidden
      const isPanelHidden = await props.plugin.call('rightSidePanel', 'isPanelHidden')
      if (isPanelHidden) {
        await props.plugin.call('rightSidePanel', 'togglePanel')
      }
      await props.plugin.call('menuicons', 'select', 'remixaiassistant')

      // Wait a bit for the panel to open and then send the debugging prompt
      setTimeout(async () => {
        const message = 'Give me more info about current debugging session'
        await props.plugin.call('remixaiassistant', 'chatPipe', message, false, { source: 'editor-tabs', presetId: 'debug-with-ai' })
      }, 500)
    } catch (err) {
      console.error('Failed to open RemixAI:', err)
    }
  }

  if (canRunScenario) {
    btnDisabled = compileState === 'compiling'
  }
  return (
    <>
      <div
        className={`remix-ui-tabs justify-content-between border-bottom header nav-tabs ${appContext.appState.connectedToDesktop === desktopConnectionType.disabled ? 'd-flex' : 'd-none'
        }`}
        data-id="tabs-component"
        onDragOver={handleStripDragOver}
        onDrop={handleStripDrop}
      >
        <div className="d-flex flex-row" style={{ maxWidth: 'fit-content', width: '99%' }}>
          <div className="d-flex flex-row justify-content-center align-items-center m-1 me-0">
            <div className="d-flex align-items-center m-1">
              {props.isDebugging ? (
                <CustomTooltip
                  placement="bottom"
                  tooltipId="overlay-tooltip-ask-remixai"
                  tooltipText={<span>Ask RemixAI about debugging</span>}
                >
                  <button
                    className="btn btn-ai d-flex align-items-center justify-content-center border-0 px-3 py-1"
                    data-id="ask-remixai-action"
                    style={{
                      fontFamily: "Nunito Sans, sans-serif",
                      fontSize: "11px",
                      fontWeight: 700,
                      lineHeight: "14px",
                      whiteSpace: "nowrap",
                      height: "28px"
                    }}
                    onClick={handleDebugWithRemixAI}
                  >
                    <img src="assets/img/remixAI_small.svg" alt="Remix AI" style={{ width: "16px", height: "16px" }} />
                    <span style={{ lineHeight: "12px", position: "relative", top: "1px" }}>
                      Debug with RemixAI
                    </span>
                  </button>
                </CustomTooltip>
              ) : (
                <>
                  <div className="btn-group" role="group" data-id="compile_group" aria-label="compile group">
                    <CustomTooltip
                      placement="bottom"
                      tooltipId="overlay-tooltip-run-script"
                      tooltipText={
                        <span>
                          {tabsState.currentExt === 'js' || tabsState.currentExt === 'ts' ? (
                            <FormattedMessage id="remixUiTabs.tooltipText1" />
                          ) : tabsState.currentExt === 'sol' || tabsState.currentExt === 'yul' || tabsState.currentExt === 'circom' || tabsState.currentExt === 'vy' ? (
                            <FormattedMessage id="remixUiTabs.tooltipText2" />
                          ) : (
                            <FormattedMessage id="remixUiTabs.tooltipText3" />
                          )}
                        </span>
                      }
                    >
                      <button
                        className="btn btn-primary d-flex align-items-center justify-content-center"
                        data-id="compile-action"
                        style={{
                          padding: "4px 8px",
                          height: "28px",
                          fontFamily: "Nunito Sans, sans-serif",
                          fontSize: "11px",
                          fontWeight: 700,
                          lineHeight: "14px",
                          whiteSpace: "nowrap",
                          borderRadius: "4px 0 0 4px"
                        }}
                        disabled={btnDisabled}
                        onClick={handleCompileClick}
                      >
                        <i className={
                          compileState === 'compiled' ? "fas fa-check"
                            : "fas fa-play"
                        }></i>
                        <span className="ms-2" style={{ lineHeight: "12px", position: "relative", top: "1px" }}>
                          {mainLabel}
                        </span>
                      </button>
                    </CustomTooltip>
                  </div>
                  {dropDown}
                </>
              )}
            </div>
            <div className="d-flex align-items-center" style={{ height: "3em" }}>
              <CustomTooltip placement="bottom" tooltipId="overlay-tooltip-zoom-out" tooltipText={<FormattedMessage id="remixUiTabs.zoomOut" />}>
                <span data-id="tabProxyZoomOut" className="btn fas fa-search-minus text-dark d-flex p-2 zoom-icon-btn" onClick={() => props.onZoomOut()}></span>
              </CustomTooltip>
              <CustomTooltip placement="bottom" tooltipId="overlay-tooltip-run-zoom-in" tooltipText={<FormattedMessage id="remixUiTabs.zoomIn" />}>
                <span data-id="tabProxyZoomIn" className="btn fas fa-search-plus text-dark d-flex p-2 zoom-icon-btn" onClick={() => props.onZoomIn()}></span>
              </CustomTooltip>
            </div>
          </div>
          <Tabs
            className="tab-scroll"
            selectedIndex={tabsState.selectedIndex}
            domRef={(domEl) => {
              if (tabsElement.current) return
              tabsElement.current = domEl
              tabsElement.current.addEventListener('wheel', transformScroll)
            }}
            onSelect={(index) => {
              props.onSelect(index)
              currentIndexRef.current = index
              const ext = getExt(props.tabs[currentIndexRef.current].name)
              props.plugin.emit('extChanged', ext)
              dispatch({
                type: 'SELECT_INDEX',
                payload: index,
                ext: getExt(props.tabs[currentIndexRef.current].name)
              })
              setCompileState('idle')
            }}
          >
            <TabList className="d-flex flex-row align-items-center">
              {props.tabs.map((tab, i) => (
                <Tab className={tab.show ? '' : 'd-none'} key={tab.name} data-id={tab.id}>
                  {renderTab(tab, i)}
                </Tab>
              ))}
              <NewFileButton
                onClick={async () => {
                  trackMatomoEvent?.({
                    category: 'editor',
                    action: 'newFileFromTabs',
                    isClick: true
                  })
                  await props.plugin.call('menuicons', 'select', 'filePanel')
                  await props.plugin.call('filePanel', 'createNewFile')
                }}
              />
              <div style={{ minWidth: '4rem', height: '1rem' }} id="dummyElForLastXVisibility"></div>
            </TabList>
            {props.tabs.map((tab) => (
              <TabPanel className={tab.show ? '' : 'd-none'} key={tab.name}></TabPanel>
            ))}
          </Tabs>

        </div>
      </div>
      {/* Removed: QuickDapp functionality now covered by FAB */}
      {/* {shouldShowQuickDappBanner && (
        <QuickDappBanner
          onClose={handleQuickDappBannerClose}
          onStartNow={handleQuickDappStartNow}
        />
      )} */}
      {quickDappStartSetup && (
        <QuickDappContractSelector
          show
          primaryContract={quickDappStartSetup.primaryContract}
          deployedContracts={quickDappStartSetup.contracts}
          primarySelectable
          matchingContractAddresses={quickDappStartSetup.matchingContractAddresses}
          sourceFileName={quickDappStartSetup.sourceFileName}
          fixedFrontendMode={quickDappStartSetup.fixedFrontendMode}
          onPrepareFigma={async (figmaUrl, figmaToken) => {
            const validationError = await validateQuickDappStartEnvironment()
            if (validationError) return { success: false, message: validationError }
            return await props.plugin.call('quick-dapp-v2' as any, 'prepareFigmaDesign', figmaUrl, figmaToken) as QuickDappFigmaPreparationResult
          }}
          onCancel={() => setQuickDappStartSetup(null)}
          onConfirm={(options) => void handleQuickDappStartConfirm(options)}
        />
      )}
      <Modal
        show={!!quickDappNoContractsNotice}
        onHide={() => setQuickDappNoContractsNotice(null)}
        centered
        data-id="quickDappNoContractsModal"
      >
        <Modal.Header closeButton>
          <Modal.Title>Deploy a contract first</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p className="mb-2">No deployed contracts were found in the current environment.</p>
          <div className="small text-secondary">
            <div>File: {quickDappNoContractsNotice?.sourceFileName || 'Current Solidity file'}</div>
            <div>Environment: {quickDappNoContractsNotice?.environmentName}</div>
          </div>
          <p className="mb-0 mt-3">Compile and deploy a contract, then select Start now again.</p>
        </Modal.Body>
        <Modal.Footer>
          <button type="button" className="btn btn-secondary" onClick={() => setQuickDappNoContractsNotice(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={async () => {
              setQuickDappNoContractsNotice(null)
              try {
                await props.plugin.call('manager', 'activatePlugin', 'udapp')
                await props.plugin.call('sidePanel', 'showContent', 'udapp')
              } catch (_) {
                props.plugin.call('notification', 'toast', 'Could not open Deploy & Run Transactions.')
              }
            }}
            data-id="quickDappOpenDeployRun"
          >
            Open Deploy & Run
          </button>
        </Modal.Footer>
      </Modal>
    </>
  )
}

export default TabsUI
