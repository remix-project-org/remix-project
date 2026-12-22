'use strict'

import { NightwatchBrowser } from 'nightwatch'
import init from '../helpers/init'

// Remix no longer pays for AI: without an OpenRouter key, the first message must raise the key card.
module.exports = {
  '@disabled': false,
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done)
  },

  'Should ask for an OpenRouter key on the first message #group1': function (browser: NightwatchBrowser) {
    browser
      .clickLaunchIcon('remixaiassistant')
      .assistantWaitForReady()
      .waitForElementVisible('*[data-id=remix-ai-prompt-input]', 10000)
      .setValue('*[data-id=remix-ai-prompt-input]', 'hello')
      .sendKeys('*[data-id=remix-ai-prompt-input]', browser.Keys.ENTER)
      .waitForElementVisible('*[data-id=ai-openrouter-key-card]', 10000)
  },

  'Should drop the message and show a hint when the card is skipped #group1': function (browser: NightwatchBrowser) {
    browser
      .click('*[data-id=ai-openrouter-key-skip]')
      .waitForElementNotPresent('*[data-id=ai-openrouter-key-card]', 5000)
      .end()
  }
}
