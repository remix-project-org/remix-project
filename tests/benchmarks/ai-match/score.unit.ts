import * as assert from 'assert'
import fs from 'fs'
import path from 'path'
import { scoreMatch, staleKeyPaths } from './score'

const KEY: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(__dirname, 'expected.json'), 'utf8'))
const SECURITY: Record<string, { kind: string }> = JSON.parse(fs.readFileSync(path.join(__dirname, '../ai-security/expected.json'), 'utf8'))

describe('ai-match scoring', () => {
  it('has a key for exactly the bug contracts of the ai-security set', () => {
    const bugs = Object.keys(SECURITY).filter((id) => SECURITY[id].kind === 'bug').sort()
    assert.deepStrictEqual(Object.keys(KEY).sort(), bugs)
  })

  it('counts a hit when any covering category is picked, and where it ranked', () => {
    assert.deepStrictEqual(scoreMatch(['Basics::Math'], ['Defi::Staking', 'Basics::Math']), { hit: true, rank: 2, picks: 2 })
    assert.deepStrictEqual(scoreMatch(['Basics::Math'], ['Defi::Staking']), { hit: false, rank: null, picks: 1 })
    assert.deepStrictEqual(scoreMatch(undefined, ['Defi::Staking']), { hit: null, rank: null, picks: 1 }, 'fixed and clean: picks only')
  })

  it('flags answer-key paths the checklist no longer has', () => {
    assert.deepStrictEqual(staleKeyPaths({ a: ['Basics::Math', 'Gone'] }, ['Basics::Math']), ['Gone'])
  })
})
