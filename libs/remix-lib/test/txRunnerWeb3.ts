'use strict'
import tape from 'tape'
import { makeError } from 'ethers'
import { TxRunnerWeb3 } from '../src/execution/txRunnerWeb3'
import { Registry } from '../src/registry'

Registry.getInstance().put({ name: 'config', api: { getUnpersistedProperty: () => false, get: () => false } })

// Fake plugin api: a non mainnet network, a provider whose gas estimation works,
// and a signer whose sendTransaction fails with the given error.
function createRunner (sendError) {
  const calls = { gasEstimationPrompt: []}
  const provider = {
    estimateGas: async () => BigInt(21000),
    getSigner: async () => ({
      sendTransaction: async () => { throw sendError }
    })
  }
  const api: any = {
    emit: () => {},
    call: async (plugin, method, ...args) => {
      if (plugin === 'network' && method === 'detectNetwork') return { name: 'sepolia', id: '11155111' }
      if (plugin === 'blockchain' && method === 'getWeb3') return provider
      if (plugin === 'blockchain' && method === 'getProvider') return 'walletconnect'
      if (plugin === 'udappDeploy' && method === 'getGasEstimationPrompt') {
        calls.gasEstimationPrompt.push(args[0])
        return args[0]
      }
      if (plugin === 'notification' && method === 'modal') return args[0].cancelFn()
      throw new Error(`unexpected call ${plugin}.${method}`)
    }
  }
  return { runner: new TxRunnerWeb3(api), calls }
}

const txArgs: any = { from: '0x5B38Da6a701c568545dCfcB03FcB875f56beddC4', to: null, data: '0x00', value: '0', gasLimit: '0x0' }

tape('TxRunnerWeb3 - surfaces an ethers v6 error whose "error" field is an object', async function (t) {
  // what ethers v6 throws when a WalletConnect request expires
  const sendError = makeError('could not coalesce error', 'UNKNOWN_ERROR', {
    error: { code: 5000, message: 'Request expired. Please try again.' },
    payload: { method: 'eth_sendTransaction' }
  })
  const { runner, calls } = createRunner(sendError)
  try {
    await runner.runInNode(txArgs)
    t.fail('runInNode should reject')
  } catch (e) {
    t.notOk(e instanceof TypeError, `no TypeError from the error handler (got: ${e.message})`)
    t.equal(calls.gasEstimationPrompt.length, 1, 'the failure is shown to the user')
    const shown = calls.gasEstimationPrompt[0] || ''
    t.ok(shown.includes('Request expired'), 'shown message contains the real error')
    t.notOk(shown.includes('[object Object]'), 'shown message has no [object Object]')
    t.notOk(sendError.message.includes('[object Object]'), 'error message has no [object Object]')
  }
  t.end()
})

tape('TxRunnerWeb3 - keeps the "Invalid JSON RPC response" handling for string errors', async function (t) {
  const sendError: any = new Error('send failed')
  sendError.error = 'Invalid JSON RPC response: ""'
  const { runner, calls } = createRunner(sendError)
  try {
    await runner.runInNode(txArgs)
    t.fail('runInNode should reject')
  } catch (e) {
    t.ok(e.message.startsWith('Gas estimation failed because of an unknown internal error'), 'legacy message is kept')
    t.equal(calls.gasEstimationPrompt.length, 0, 'no gas estimation prompt')
  }
  t.end()
})
