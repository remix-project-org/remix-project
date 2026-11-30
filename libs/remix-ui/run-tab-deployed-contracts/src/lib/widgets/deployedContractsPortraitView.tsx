import React, { useContext, useState, useEffect, useRef } from 'react'
import { FormattedMessage } from 'react-intl'
import * as ethJSUtil from '@ethereumjs/util'
import { DeployedContractsAppContext } from '../contexts'
import { DeployedContractItem } from '../components/DeployedContractItem'
import { checkSumWarning, CustomTooltip } from '@remix-ui/helper'
import { loadAddress, AddContractFailReason } from '../actions'
import { looksLikeEnsName, resolveEnsToAddress } from '../ens-contract-names'
import { TrackingContext } from '@remix-ide/tracking'
import { ArkivRetrievePanel } from '../components/ArkivRetrievePanel'

export default function DeployedContractsPortraitView() {
  const { widgetState, dispatch, plugin, themeQuality } = useContext(DeployedContractsAppContext)
  const { trackMatomoEvent } = useContext(TrackingContext)
  const { deployedContracts, showAddDialog, addressInput, showClearAllDialog, loadType, currentFile, collapseAllSignal, highlightAddDialog } = widgetState
  const [enableAtAddress, setEnableAtAddress] = useState(false)
  const [isResolvingEns, setIsResolvingEns] = useState(false)
  const [latestContractAddress, setLatestContractAddress] = useState<string | null>(null)
  const [showScrollButton, setShowScrollButton] = useState(false)
  const [newInstancesCount, setNewInstancesCount] = useState(0)
  const [openKebabMenuAddress, setOpenKebabMenuAddress] = useState<string | null>(null)
  const [showRetrievePanel, setShowRetrievePanel] = useState(false)
  const contractRefsMap = useRef<Map<string, HTMLDivElement>>(new Map())
  const previousContractsLength = useRef(deployedContracts.length)
  const currentObserverRef = useRef<IntersectionObserver | null>(null)

  useEffect(() => {
    if (deployedContracts.length > previousContractsLength.current) {
      if (currentObserverRef.current) {
        currentObserverRef.current.disconnect()
        currentObserverRef.current = null
      }

      const latestContract = deployedContracts[deployedContracts.length - 1]

      setLatestContractAddress(latestContract.address)

      // Wait for DOM to be ready
      setTimeout(() => {
        const element = contractRefsMap.current.get(latestContract.address)
        if (element) {
          const observer = new IntersectionObserver(
            (entries) => {
              const entry = entries[0]
              if (!entry.isIntersecting) {
                setShowScrollButton(true)
                setNewInstancesCount(prev => prev + 1)
              } else {
                setShowScrollButton(false)
                setNewInstancesCount(0)
                observer.disconnect()
                currentObserverRef.current = null
              }
            },
            { threshold: 0.1 }
          )

          observer.observe(element)
          currentObserverRef.current = observer
        }
      }, 100)
    }

    previousContractsLength.current = deployedContracts.length
  }, [deployedContracts.length])

  // Cleanup observer on unmount
  useEffect(() => {
    return () => {
      if (currentObserverRef.current) {
        currentObserverRef.current.disconnect()
      }
    }
  }, [])

  useEffect(() => {
    // Enable button if address is provided and file type is valid
    // Valid types: compiled contracts (.sol, .vy, .lex, .contract) or ABI files (.abi)
    if (!addressInput) {
      setEnableAtAddress(false)
    } else {
      if (['sol', 'vyper', 'lexon', 'contract', 'abi'].includes(loadType)) {
        setEnableAtAddress(true)
      } else {
        setEnableAtAddress(false)
      }
    }
  }, [loadType, addressInput])

  const scrollToLatestContract = () => {
    trackMatomoEvent?.({ category: 'udapp', action: 'scrollToNewInstanceClick', name: 'clicked', isClick: true })
    if (latestContractAddress) {
      const element = contractRefsMap.current.get(latestContractAddress)
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' })
        setShowScrollButton(false)
        setLatestContractAddress(null)
        setNewInstancesCount(0)
      }
    }
  }

  const handleAddClick = () => {
    trackMatomoEvent?.({ category: 'udapp', action: 'addContractButtonClick', name: 'clicked', isClick: true })
    dispatch({ type: 'SHOW_ADD_DIALOG', payload: true })
    dispatch({ type: 'SHOW_CLEAR_ALL_DIALOG', payload: false })
  }

  const handleClearAllClick = async () => {
    trackMatomoEvent?.({ category: 'udapp', action: 'clearAllContractsButtonClick', name: 'clicked', isClick: true })
    const network = await plugin.call('udappEnv', 'getNetwork')
    const chainId = network?.chainId
    const providerName = network?.name === 'VM' ? await plugin.call('udappEnv', 'getSelectedProvider') : chainId
    const isPinnedAvailable = await plugin.call('fileManager', 'exists', `.deploys/pinned-contracts/${providerName}`)

    if (isPinnedAvailable) await plugin.call('fileManager', 'remove', `.deploys/pinned-contracts/${providerName}`)
    dispatch({ type: 'SHOW_CLEAR_ALL_DIALOG', payload: true })
    dispatch({ type: 'SHOW_ADD_DIALOG', payload: false })
  }

  const trackAddContractFailed = (reason: AddContractFailReason) => {
    trackMatomoEvent?.({ category: 'udapp', action: 'addContractFailed', name: reason, isClick: false })
  }

  const handleAddContract = async () => {
    const input = addressInput.trim()
    if (!input) return

    let address = input

    // Resolve ENS name to address if needed
    if (looksLikeEnsName(input)) {
      setIsResolvingEns(true)
      try {
        const network = await plugin.call('udappEnv', 'getNetwork')
        // VM has no ENSIP-11 coin-type records; treat it as mainnet so ENS always resolves.
        const currentChainId = network?.name === 'VM' ? 1 : (network?.chainId ?? 1)
        const resolved = await resolveEnsToAddress(input, currentChainId)
        if (!resolved) {
          trackAddContractFailed('ens_failed')
          await plugin.call('notification', 'toast', `⚠️ Could not resolve ENS name: ${input}`)
          return
        }
        address = ethJSUtil.toChecksumAddress(resolved)
      } catch (e) {
        console.error('ENS resolution failed:', e)
        trackAddContractFailed('ens_failed')
        await plugin.call('notification', 'toast', `⚠️ ENS resolution failed: ${(e as any).message}`)
        return
      } finally {
        setIsResolvingEns(false)
      }
    }

    // Validate address format
    try {
      if (!ethJSUtil.isValidAddress(address)) {
        trackAddContractFailed('invalid_format')
        await plugin.call('notification', 'toast', '⚠️ Invalid address format')
        return
      }

      if (!ethJSUtil.isValidChecksumAddress(address)) {
        await plugin.call('notification', 'toast', checkSumWarning())
        address = ethJSUtil.toChecksumAddress(address)
      }
    } catch (e) {
      console.error('Invalid Address input:', e)
      trackAddContractFailed('invalid_address')
      await plugin.call('notification', 'toast', '⚠️ Invalid address')
      return
    }

    // Load contract at address using the action
    try {
      // Resolves once the instance is added or has failed (for an ABI file,
      // after the confirm modal), so addContractSubmit means it was added.
      const result = await loadAddress(plugin, dispatch, address, currentFile, loadType)
      if (result.added) trackMatomoEvent?.({ category: 'udapp', action: 'addContractSubmit', name: address, isClick: false })
      else trackAddContractFailed(result.reason)
    } catch (e) {
      trackAddContractFailed('error')
      console.error('Error adding contract:', e)
      await plugin.call('notification', 'toast', `⚠️ Error adding contract: ${(e as any).message}`)
    }
  }

  const handleCancelAdd = () => {
    trackMatomoEvent?.({ category: 'udapp', action: 'addContractDialogClose', name: 'cancelled', isClick: true })
    dispatch({ type: 'SHOW_ADD_DIALOG', payload: false })
    dispatch({ type: 'SET_ADDRESS_INPUT', payload: '' })
  }

  const handleConfirmClearAll = async () => {
    trackMatomoEvent?.({ category: 'udapp', action: 'clearAllDialogConfirm', name: 'confirmed', isClick: true })
    const network = await plugin.call('udappEnv', 'getNetwork')
    const chainId = network?.chainId
    // Clear pinned contracts file if it exists
    const isPinnedAvailable = await plugin.call('fileManager', 'exists', `.deploys/pinned-contracts/${chainId}`)
    if (isPinnedAvailable) {
      await plugin.call('fileManager', 'remove', `.deploys/pinned-contracts/${chainId}`)
    }
    dispatch({ type: 'CLEAR_ALL_CONTRACTS', payload: null })
  }

  const handleCancelClearAll = () => {
    trackMatomoEvent?.({ category: 'udapp', action: 'clearAllDialogCancel', name: 'cancelled', isClick: true })
    dispatch({ type: 'SHOW_CLEAR_ALL_DIALOG', payload: false })
  }

  const handleAddressInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value
    trackMatomoEvent?.({ category: 'udapp', action: 'addContractAddressInput', name: value })
    dispatch({ type: 'SET_ADDRESS_INPUT', payload: value })
  }

  return (
    <div className="d-flex flex-column gap-2 text-theme-contrast" data-id="deployedContractsContainer">
      <div className="d-flex align-items-center justify-content-between px-3 py-1">
        <div className='d-flex align-items-center gap-2 text-nowrap'>
          <h6 className="my-auto" style={{ margin: '0px', fontSize: '14px', fontWeight: '700', color: 'var(--bs-emphasis-color)' }}>
            <FormattedMessage id="udapp.deployedContracts" defaultMessage="Deployed Contracts" />
          </h6>
          <span className="text-secondary" data-id="deployedContractsBadge">{deployedContracts.length}</span>
        </div>
        <div className="ms-1 me-1 d-flex align-items-center gap-1">
          <button className="btn btn-primary btn-sm small d-flex align-items-center justify-content-between flex-nowrap" style={{ fontSize: '0.7rem' }} onClick={handleAddClick} data-id="addDeployedContract">
            <i className="fa-solid fa-plus me-1"></i>
            <span className="text-nowrap">Add Contract</span>
          </button>
          <CustomTooltip
            placement="top"
            tooltipId="retrieveFromArkivTooltip"
            tooltipText="Retrieve contracts saved on Arkiv"
          >
            <button
              className="btn btn-sm btn-outline-secondary"
              data-id="retrieveFromArkiv"
              onClick={() => {
                trackMatomoEvent?.({ category: 'udapp', action: 'deployedContractRetrieveArkiv', name: 'clicked', isClick: true })
                setShowRetrievePanel(prev => !prev)
                dispatch({ type: 'SHOW_ADD_DIALOG', payload: false })
                dispatch({ type: 'SHOW_CLEAR_ALL_DIALOG', payload: false })
              }}
              style={{ background: 'none', border: 'none', padding: '2px 6px' }}
            >
              <i className="fas fa-cloud-download-alt text-primary" aria-hidden="true"></i>
            </button>
          </CustomTooltip>
          {deployedContracts.length > 0 && (
            <button
              className="btn btn-outline-danger btn-sm pe-0"
              data-id="clearAllDeployedContracts"
              onClick={handleClearAllClick}
              style={{ background: 'none', border: 'none' }}
            >
              <i className="far fa-trash-alt text-danger" aria-hidden="true"></i>
            </button>
          )}
        </div>
      </div>
      { !showClearAllDialog && deployedContracts.length > 0 && <p className='text-muted px-3 mb-0' style={{ fontSize: '0.8rem' }}>Interact with a deployed contract</p>}
      {/* Arkiv Retrieve Panel */}
      {showRetrievePanel && <ArkivRetrievePanel onClose={() => setShowRetrievePanel(false)} />}
      {/* Add Contract Dialog */}
      {showAddDialog && (
        <div
          className={`m-3 mt-0 p-3 rounded ${highlightAddDialog ? 'contract-highlight-animation' : ''}`}
          data-id="addDeployedContractDialog"
          style={{ backgroundColor: 'var(--custom-onsurface-layer-2)' }}
        >
          <div className="d-flex justify-content-between align-items-center mb-2">
            <p className="mb-0" style={{ color: themeQuality === 'dark' ? 'white' : 'black', fontSize: '0.9rem' }}>
              Add a deployed contract
            </p>
            <button
              className="btn btn-sm"
              onClick={() => {
                trackMatomoEvent?.({ category: 'udapp', action: 'addContractDialogClose', name: 'close_button', isClick: true })
                handleCancelAdd()
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--bs-quaternary)',
                fontSize: '1.5rem',
                lineHeight: 1,
                padding: 0
              }}
            > × </button>
          </div>
          <p style={{ color: 'var(--bs-tertiary)', fontSize: '0.7rem' }} className="mb-2 fw-light">
            <FormattedMessage
              id="udapp.addDeployedContract"
              defaultMessage="Open the contract .abi or compiled .sol file in the code editor and paste the contract address below."
            />
          </p>
          <div className="d-flex align-items-center mb-2">
            <label className="mb-0 me-2" style={{ color: 'var(--bs-tertiary)' }}>
              Contract address or ENS name
            </label>
          </div>
          <div className="position-relative flex-fill">
            <input
              type="text"
              value={addressInput}
              placeholder='0x... or name.eth'
              className="form-control"
              onChange={handleAddressInputChange}
              data-id="deployedContractAddressInput"
              style={{ backgroundColor: 'var(--bs-body-bg)', color: themeQuality === 'dark' ? 'white' : 'black', flex: 1, padding: '0.75rem', paddingRight: '3.5rem', fontSize: '0.75rem' }}
            />
            <button
              className="btn btn-sm btn-primary"
              disabled={!enableAtAddress || isResolvingEns}
              onClick={handleAddContract}
              data-id="addDeployedContractButton"
              style={{ position: 'absolute', right: '0.5rem', top: '50%', transform: 'translateY(-50%)', zIndex: 2, fontSize: '0.65rem', fontWeight: 'bold' }}
            >
              {isResolvingEns ? <i className="fas fa-spinner fa-spin"></i> : 'Add'}
            </button>
          </div>
          {looksLikeEnsName(addressInput) && !isResolvingEns && (
            <small className="text-muted mt-1 d-block" style={{ fontSize: '0.7rem' }}>
              <i className="fas fa-info-circle me-1"></i>ENS name will be resolved on add
            </small>
          )}
        </div>
      )}

      {/* Clear All Confirmation Dialog */}
      {showClearAllDialog && (
        <div className="m-3 mt-0 p-3 rounded" style={{ backgroundColor: 'var(--custom-onsurface-layer-2)' }}>
          <div className="d-flex justify-content-between align-items-center mb-2">
            <p className="mb-0 text-danger text-theme-contrast" style={{ fontSize: '0.9rem' }}>
            Clear all deployed contracts
            </p>
            <button
              className="btn btn-sm"
              onClick={() => {
                trackMatomoEvent?.({ category: 'udapp', action: 'clearAllDialogClose', name: 'close_button', isClick: true })
                handleCancelClearAll()
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--bs-quaternary)',
                fontSize: '1.5rem',
                lineHeight: 1,
                padding: 0
              }}
            > × </button>
          </div>
          <p className="text-sm mb-3">
            <FormattedMessage
              id="udapp.clearAllConfirm"
              defaultMessage="You are about to delete the list of your deployed contracts."
            />
          </p>
          <p className="text-theme-contrast">Do you want to proceed?</p>
          <div className="d-flex justify-content-between align-items-center gap-3">
            <button
              className="btn btn-sm btn-secondary flex-fill"
              onClick={handleCancelClearAll}
              data-id="cancelClearAll"
            >
              <FormattedMessage id="udapp.cancel" defaultMessage="Cancel" />
            </button>
            <button
              className="btn btn-sm btn-danger flex-fill"
              onClick={handleConfirmClearAll}
              data-id="confirmClearAll"
            >
              <FormattedMessage id="udapp.yesClearAll" defaultMessage="Yes, Clear All" />
            </button>
          </div>
        </div>
      )}

      {/* Contract List or Empty State */}
      {deployedContracts.length === 0 && !showClearAllDialog ? (
        <div className="text-muted px-3 pb-3">
          <div className="empty-state-text mb-1">
            <FormattedMessage
              id="udapp.noDeployedContracts"
              defaultMessage="No contracts deployed yet."
            />
          </div>
          <div>
            <FormattedMessage
              id="udapp.orLearnMoreDeploying"
              defaultMessage="Go to the Deploy tab to deploy your first contract."
            />
          </div>
        </div>
      ) : (
        !showClearAllDialog && (
          <div className=''>
            <div className="contracts-list p-2 d-flex flex-column gap-2">
              {deployedContracts.map((contract, index) => (
                <DeployedContractItem
                  key={`${contract.address}-${index}`}
                  contract={contract}
                  index={index}
                  collapseSignal={collapseAllSignal}
                  registerRef={(ref) => {
                    if (ref) {
                      contractRefsMap.current.set(contract.address, ref)
                    }
                  }}
                  isKebabMenuOpen={openKebabMenuAddress === contract.address}
                  onKebabMenuToggle={(isOpen) => {
                    setOpenKebabMenuAddress(isOpen ? contract.address : null)
                  }}
                />
              ))}
            </div>
          </div>
        )
      )}
      {/* Floating scroll button - sticky position */}
      {showScrollButton && latestContractAddress && !showClearAllDialog && (
        <div
          style={{
            position: 'sticky',
            bottom: '10px',
            display: 'flex',
            justifyContent: 'center',
            paddingTop: '10px',
            paddingBottom: '10px',
            pointerEvents: 'none',
            zIndex: 1000
          }}
        >
          <span
            className="badge border p-2 text-secondary floating-scroll-button"
            onClick={scrollToLatestContract}
            data-id="scrollToNewInstance"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)',
              pointerEvents: 'auto',
              fontWeight: 'light',
              backgroundColor: 'var(--custom-onsurface-layer-3)',
              cursor: 'pointer'
            }}
          >
            <i className="fas fa-angle-down"></i> {newInstancesCount} New {newInstancesCount === 1 ? 'Deployment' : 'Deployments'}
          </span>
        </div>
      )}
    </div>
  )
}
