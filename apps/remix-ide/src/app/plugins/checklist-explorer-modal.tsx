/* eslint-disable @nrwl/nx/enforce-module-boundaries */
import React from 'react'
import { AppAction, appActionTypes } from '@remix-ui/app'
import { PluginViewWrapper } from '@remix-ui/helper'
import { Plugin } from '@remixproject/engine'
import { EventEmitter } from 'events'
import * as packageJson from '../../../../../package.json'
import { RemixUiChecklistExplorerModal } from 'libs/remix-ui/checklist-explorer-modal/src/lib/remix-ui-checklist-explorer-modal'

const pluginProfile = {
  name: 'checklistexplorermodal',
  displayName: 'Checklist Explorer Modal',
  description: 'Audit Checklist Explorer Modal',
  methods: ['openAudit'],
  events: [],
  maintainedBy: 'Remix',
  kind: 'checklistexplorermodal',
  location: 'none',
  version: packageJson.version,
  permission: true,
  documentation: ''
}

export class ChecklistExplorerModalPlugin extends Plugin {
  element: HTMLDivElement
  dispatch: React.Dispatch<any> = () => { }
  event: EventEmitter
  appStateDispatch: React.Dispatch<AppAction> = () => { }
  /** The contract openAudit was asked to audit; the window preselects it over the focused file. */
  auditTarget?: string

  constructor() {
    super(pluginProfile)
    this.element = document.createElement('div')
    this.element.setAttribute('id', 'checklist-explorer-modal')
    this.dispatch = () => { }
    this.event = new EventEmitter()
  }

  async onActivation(): Promise<void> { }

  onDeactivation(): void { }

  setDispatch(dispatch: React.Dispatch<any>) {
    this.dispatch = dispatch
    this.renderComponent()
  }

  setAppStateDispatch(appStateDispatch: React.Dispatch<AppAction>) {
    this.appStateDispatch = appStateDispatch
  }

  /**
   * The one Full Security Audit flow. Every "Full Security Audit" button opens
   * the audit window (AI match, audit model, then the harness), so no entry
   * point skips a step the others take.
   */
  async openAudit(file?: string) {
    this.auditTarget = file
    try {
      if (await this.call('rightSidePanel' as any, 'isPanelHidden')) await this.call('rightSidePanel' as any, 'togglePanel')
      await this.call('menuicons' as any, 'select', 'remixaiassistant')
      await this.call('remixaiassistant' as any, 'newConversation')
    } catch (e) { /* assistant panel unavailable: the audit window still opens */ }
    this.appStateDispatch({ type: appActionTypes.showChecklistModal, payload: 'audit' })
  }

  /**
   * Close the modal. Uses two mechanisms for reliability:
   * 1. Plugin's own dispatch → sets isOpen:false in PluginViewWrapper state → modal renders null
   * 2. appStateDispatch → removes the plugin from the DOM entirely
   */
  closeModal() {
    this.auditTarget = undefined
    // Primary: update the plugin's own React state via PluginViewWrapper
    this.dispatch({ ...this, isOpen: false })
    // Secondary: remove from DOM via appState (works once setAppStateDispatch has been called)
    try {
      this.appStateDispatch({ type: appActionTypes.showChecklistModal, payload: false })
    } catch (_) { /* appStateDispatch may not be set yet */ }
  }

  render() {
    return (
      <div id="inner-remix-checklist-explorer-modal">
        <PluginViewWrapper plugin={this} useAppContext={true} />
      </div>
    )
  }

  renderComponent() {
    this.dispatch({ ...this, isOpen: true })
  }

  updateComponent(state: any, appState?: any) {
    const isOpen = state.isOpen !== false
    const mode = appState?.showChecklistModal === 'audit' ? 'audit' : 'checklist'
    return (
      <RemixUiChecklistExplorerModal
        isOpen={isOpen}
        onClose={() => this.closeModal()}
        plugin={this}
        mode={mode}
      />
    )
  }
}