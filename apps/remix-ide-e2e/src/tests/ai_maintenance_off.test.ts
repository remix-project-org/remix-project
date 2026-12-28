'use strict'

import { NightwatchBrowser } from 'nightwatch'
import init from '../helpers/init'

// Maintenance flag off (no `?maintenance=true`, backend flag false): Remix-paid AI, so no key card.
module.exports = {
  '@disabled': false,
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done)
  },

  'Should not ask for an OpenRouter key when maintenance mode is off #group1': function (browser: NightwatchBrowser) {
    browser
      .executeAsync(function (done) {
        (window as any).getRemixAIPlugin.call('auth', 'getAppConfigValue', 'system.maintenance_mode', false).then(done, () => done('error'))
      }, [], (r: any) => { if (r.value !== false) throw new Error('backend maintenance flag is on: this test needs it off, got ' + r.value) })
      .waitForElementVisible('*[data-id=aiReviewModeBtn]', 20000)
      .click('*[data-id=aiReviewModeBtn]')
      .waitForElementVisible('*[data-id=remix-ai-prompt-input]', 20000)
      .pause(1000)
      .execute(function () { return (window as any).getRemixAIPlugin.call('assistantState', 'getAvailableModels').then((m: any[]) => m.some(x => x.id === 'openrouter/free')) }, [], (r: any) => {
        if (r.value === true) throw new Error('OpenRouter free router listed while maintenance is off')
      })
      .waitForElementNotPresent('*[data-id=ai-openrouter-key-card]', 3000)
      .end()
  }
}
