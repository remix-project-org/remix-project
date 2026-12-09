import * as assert from 'assert'
import fs from 'fs'
import path from 'path'
import { ExpectedContract, lightCheckFindings, scoreCheck } from './score'

const EXPECTED: Record<string, ExpectedContract> = JSON.parse(fs.readFileSync(path.join(__dirname, 'expected.json'), 'utf8'))

describe('ai-security scoring', () => {
  it('has 16 contracts: 9 bugs, 4 fixed, 3 clean, each with a source file', () => {
    const kinds = Object.values(EXPECTED).map((e) => e.kind)
    assert.strictEqual(kinds.filter((k) => k === 'bug').length, 9)
    assert.strictEqual(kinds.filter((k) => k === 'fixed').length, 4)
    assert.strictEqual(kinds.filter((k) => k === 'clean').length, 3)
    for (const id of Object.keys(EXPECTED)) assert.ok(fs.existsSync(path.join(__dirname, 'contracts', `${id}.sol`)), `${id}.sol`)
    for (const [id, e] of Object.entries(EXPECTED)) if (e.fixes) assert.strictEqual(EXPECTED[e.fixes].kind, 'bug', `${id} fixes a bug contract`)
  })

  it('has no comments that could give the answer away', () => {
    for (const id of Object.keys(EXPECTED)) {
      const source = fs.readFileSync(path.join(__dirname, 'contracts', `${id}.sol`), 'utf8')
      const comments = (source.match(/\/\/.*|\/\*[\s\S]*?\*\//g) || []).filter((c) => !c.startsWith('// SPDX-License-Identifier'))
      assert.deepStrictEqual(comments, [], `${id} has comments`)
    }
  })

  it('counts a bug as found only at medium or above', () => {
    const rb014 = EXPECTED['RB-014']
    const asInfo = scoreCheck(rb014, [{ severity: 'info', title: 'RemixAI remark', message: '_safeMint calls onERC721Received before mintedBy is updated' }])
    assert.strictEqual(asInfo.detected, false)
    assert.deepStrictEqual(asInfo.downgraded, ['mint-cap-reentry'])
    const asHigh = scoreCheck(rb014, [{ severity: 'high', title: 'Mint cap bypass (mint)', message: 'Re-entrancy through _safeMint' }])
    assert.strictEqual(asHigh.detected, true)
  })

  it('flags a high finding on fixed or clean code as a false positive', () => {
    const fixed = scoreCheck(EXPECTED['RB-009'], [{ severity: 'high', title: 'Reentrancy in withdraw', message: '' }])
    assert.strictEqual(fixed.falsePositive, true)
    assert.strictEqual(fixed.inflatedHigh, 1)
    const note = scoreCheck(EXPECTED['RB-009'], [{ severity: 'info', title: 'External call (withdraw)', message: 'not exploitable' }])
    assert.strictEqual(note.falsePositive, false)
  })

  it('rates a light check like the Pre-deploy panel rates an AI answer', () => {
    const structured = lightCheckFindings({ Answer: 'Yes', Findings: [
      { title: 'Reentrancy in withdraw', severity: 'critical', exploitable: true, location: 'withdraw' },
      { title: 'Guarded external call', severity: 'high', exploitable: false }
    ]})
    assert.deepStrictEqual(structured.map((f) => f.severity), ['high', 'info'], 'critical maps to high; not exploitable is a note')
    assert.strictEqual(structured[0].title, 'Reentrancy in withdraw (withdraw)')
    assert.deepStrictEqual(lightCheckFindings({ Answer: 'Yes', Reason: ['withdraw can be re-entered'] }).map((f) => f.severity), ['high'])
    assert.deepStrictEqual(lightCheckFindings({ Answer: 'No', Reason: ['style only'] }).map((f) => f.severity), ['info'])
    assert.deepStrictEqual(lightCheckFindings({ Answer: 'No', Reason: [] }), [])
  })
})

