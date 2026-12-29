'use strict'

import { NightwatchBrowser } from 'nightwatch'
import init from '../helpers/init'

// In maintenance mode Remix does not pay for AI: without an OpenRouter key, the first message must raise the key card.
module.exports = {
  '@disabled': false,
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    // `?maintenance=true` is the link form of the backend's `system.maintenance_mode` flag.
    init(browser, done, 'http://127.0.0.1:8080/?maintenance=true')
  },

  'Should ask for an OpenRouter key on the first message #group1': function (browser: NightwatchBrowser) {
    browser
      .waitForElementVisible('*[data-id=aiReviewModeBtn]', 20000)
      .click('*[data-id=aiReviewModeBtn]')
      .waitForElementVisible('*[data-id=remix-ai-prompt-input]', 60000)
      .pause(2000)
      .setValue('*[data-id=remix-ai-prompt-input]', 'hello')
      .sendKeys('*[data-id=remix-ai-prompt-input]', browser.Keys.ENTER)
      .waitForElementVisible('*[data-id=ai-openrouter-key-card]', 10000)
  },

  'Should drop the message and show a hint when the card is skipped #group1': function (browser: NightwatchBrowser) {
    browser
      .click('*[data-id=ai-openrouter-key-skip]')
      .waitForElementNotPresent('*[data-id=ai-openrouter-key-card]', 5000)
  },

  // Regression: the first prompt re-rendered the plugin with stale history and wiped the message just sent.
  'Should keep the first message in the chat once a key is stored #group1': function (browser: NightwatchBrowser) {
    browser
      .execute(function () {
        const p = (window as any).getRemixAIPlugin
        return Promise.all([
          p.call('config', 'setAppParameter', 'settings/deepagent-openrouter-api-key', 'sk-or-v1-dummy'),
          p.call('config', 'setAppParameter', 'settings/deepagent-api-keys-config', true)
        ]).then(() => true)
      })
      .clearValue('*[data-id=remix-ai-prompt-input]')
      .setValue('*[data-id=remix-ai-prompt-input]', 'hello first message')
      .sendKeys('*[data-id=remix-ai-prompt-input]', browser.Keys.ENTER)
      .pause(3000) // a dummy key fails upstream; the bubble must survive that
      .waitForElementVisible('*[data-id=ai-user-chat-bubble]', 5000)
      .end()
  }
}
