'use strict'

import { NightwatchBrowser } from 'nightwatch'
import init from '../helpers/init'
import examples from '../examples/example-contracts'

const sources = [
  { 'Untitled.sol': { content: examples.ballot.content } }
]

module.exports = {
  "@disabled": true,
  before: function (browser: NightwatchBrowser, done: VoidFunction) {
    init(browser, done)
  },
  '@sources': function () {
    return sources
  },
  'Add Ballot #group2': function (browser: NightwatchBrowser) {
    browser
      .addFile('Untitled.sol', sources[0]['Untitled.sol'])
  },
  'Deploy Ballot #group1': function (browser: NightwatchBrowser) {
    browser
      .waitForElementVisible('*[data-id="remixIdeIconPanel"]', 10000)
      .clickLaunchIcon('solidity')
      .testContracts('Untitled.sol', sources[0]['Untitled.sol'], ['Ballot'])
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c')
      .createContract('["0x48656c6c6f20576f726c64210000000000000000000000000000000000000000"]')
      .clickInstance(0)
      .clickFunction(0, 0, ['"0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db"'])
      .testFunction('last',
        {
          status: '1 Transaction mined and execution completed',
          'decoded input': { 'address to': '0x4B0897b0513fdC7C541B6d9D7E929C4e5364D2dB' }
        })
  },

  'Call method from Ballot to check return value #group1': function (browser: NightwatchBrowser) {
    browser
      .clickFunction(0, 6)
      // Test in terminal
      .testFunction('last',
        {
          to: 'Ballot.winnerName() 0x692a70D2e424a56D2C6C27aA97D1a86395877b3A',
          'decoded output': { 0: 'bytes32: winnerName_ 0x48656c6c6f20576f726c64210000000000000000000000000000000000000000' }
        })
      // Test in Udapp UI , treeViewDiv0 shows returned value on method click
      .assert.containsText('*[data-id="treeViewDiv0"]', 'bytes32: winnerName_ 0x48656c6c6f20576f726c64210000000000000000000000000000000000000000')
  },

  'Debug Ballot / delegate #group1': function (browser: NightwatchBrowser) {
    browser.pause(500)
      .debugTransaction(1)
      .waitForElementVisible('*[data-id="callTraceHeader"]', 60000)
      .pause(2000)
      .goToVMTraceStep(144)
      .pause(1000)
      .waitForElementContainsText('*[data-id="callTraceHeader"]', 'Step: 144', 60000)
      // Expand solidityState first
      .execute(function () {
        const solidityState = document.querySelector('[data-id="solidityState"]')
        if (solidityState) {
          const firstIcon = solidityState.querySelector('.json-expand-icon')
          if (firstIcon) (firstIcon as any).click()
        }
      })
      .pause(500)
      .checkVariableDebug('soliditystate', stateCheck)
      // Expand solidityLocals
      .execute(function () {
        const solidityLocals = document.querySelector('[data-id="solidityLocals"]')
        if (solidityLocals) {
          const firstIcon = solidityLocals.querySelector('.json-expand-icon')
          if (firstIcon) (firstIcon as any).click()
        }
      })
      .pause(500)
      .checkVariableDebug('soliditylocals', localsCheck)
  },

  'Access Ballot via at address #group1': function (browser: NightwatchBrowser) {
    browser.addFile('ballot.abi', { content: ballotABI })
      .clearDeployedContracts()
      // we are not changing the visibility for not checksummed contracts
      // .addAtAddressInstance('0x692a70D2e424a56D2C6C27aA97D1a86395877b3B', true, false)
      .clickLaunchIcon('filePanel')
      .addAtAddressInstance('0x692a70D2e424a56D2C6C27aA97D1a86395877b3A', true, true)
      .waitForElementVisible({
        locateStrategy: 'xpath',
        selector: "//*[@id='instance0x692a70D2e424a56D2C6C27aA97D1a86395877b3A']"
      })
      .clickInstance(0)
      .clickFunction(0, 1, ['"0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db"'])
      .testFunction('last',
        {
          status: '0 Transaction mined but execution failed',
          'decoded input': { 'address to': '0x4B0897b0513fdC7C541B6d9D7E929C4e5364D2dB' }
        })
  },

  'Compile with remappings set in remappings.txt file #group1': function (browser: NightwatchBrowser) {
    browser
      .clickLaunchIcon('filePanel')
      .clickWorkspaceDropdown()
      .pause(2000)
      .click('*[data-id="workspacecreate"]')
      .waitForElementVisible('*[data-id="template-explorer-modal-react"]')
      .waitForElementVisible('*[data-id="template-explorer-template-container"]')
      .click('*[data-id="template-explorer-template-container"]')
      .waitForElementPresent('*[data-id="template-card-remixDefault-0"]')
      .click('*[data-id="template-card-remixDefault-0"]')
      .waitForElementVisible('*[data-id="workspace-details-section"]')
      .waitForElementVisible('*[data-id="workspace-name-input"]')
      .setValue('*[data-id="workspace-name-input"]', 'workspace_remix_default')
      .pause(1000)
      .click('*[data-id="validateWorkspaceButton"]')
      .frameParent()
      .waitForElementVisible('*[data-id="treeViewLitreeViewItemcontracts"]', 60000)
      .addFile('contracts/lib/storage/src/Storage.sol', { content: storageContract })
      .addFile('remappings.txt', { content: 'storage=contracts/lib/storage/src' })
      .addFile('contracts/Retriever.sol', { content: retrieverContract })
      .verifyContracts(['Retriever', 'Storage'])
  },

  'Deploy and use Ballot using external web3  #group2': function (browser: NightwatchBrowser) {
    browser
      .openFile('Untitled.sol')
      .clickLaunchIcon('udapp')
      .connectToExternalHttpProvider('http://localhost:8545', 'Custom')
      .clickLaunchIcon('solidity')
      .clickLaunchIcon('udapp')
      .createContract('["0x48656c6c6f20576f726c64210000000000000000000000000000000000000000"]')
      .clickInstance(0)
      .click('*[data-id="terminalClearConsole"]')
      .clickFunction(0, 0, ['0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c'])
      .journalLastChildIncludes('Ballot.delegate(address)')
      .journalLastChildIncludes('data:0x5c1...a733c')
  },

  'Call method from Ballot to check return value using external web3  #group2': function (browser: NightwatchBrowser) {
    browser
      .clickFunction(0, 6)
      // Test in terminal
      .journalLastChildIncludes('Ballot.winnerName()')
      .testFunction('last',
        {
          'decoded output': { 0: 'bytes32: winnerName_ 0x48656c6c6f20576f726c64210000000000000000000000000000000000000000' }
        })
      // Test in Udapp UI , treeViewDiv0 shows returned value on method click
      .assert.containsText('*[data-id="treeViewDiv0"]', 'bytes32: winnerName_ 0x48656c6c6f20576f726c64210000000000000000000000000000000000000000')
  },

  'Compile Ballot using config file  #group2': function (browser: NightwatchBrowser) {
    browser
      .openFile('remix.config.json')
      .setEditorValue(configFile)
      .pause(1000)
      .clickLaunchIcon('solidity')
      .waitForElementVisible('*[data-id="scConfigExpander"]')
      .click('*[data-id="scConfigExpander"]')
      .waitForElementVisible('*[data-id="scFileConfiguration"]', 10000)
      .click('*[data-id="scFileConfiguration"]')
      .openFile('Untitled.sol')
      .click('[data-id="compile-action"]')
      .verifyContracts(['Ballot'], { wait: 2000, runs: '300' })
  },

  'Compile and deploy sample yul file  #group2': function (browser: NightwatchBrowser) {
    browser
      .addFile('sample.yul', { content: yulSample })
      .clickLaunchIcon('solidity')
      .waitForElementVisible('*[data-id="scConfigExpander"]')
      .click('*[data-id="scFileConfiguration"]') // switch the configuration file off
      .waitForElementVisible('#compilerLanguageSelector', 10000)
      .setCompilerLanguage('Yul')
      .waitForElementContainsText('[data-id="compiledContracts"]', 'Contract', 65000)
      .clickLaunchIcon('udapp')
      .createContract('')
      .waitForElementPresent('[data-id="deployedContractItem-1"]')
      .journalLastChildIncludes('Contract.(constructor)')
      // .journalLastChildIncludes('data: 0x602...0565b')
      .journalLastChildIncludes('data:0x00') // This can be removed some time once YUL returns correct bytecode
      .end()
  },

  'Should verify workspace-specific VM state isolation #group1': function (browser: NightwatchBrowser) {
    // This test verifies PR #7895 - each workspace should have its own independent blockchain state
    browser
      // Create first workspace
      .clickLaunchIcon('filePanel')
      .clickWorkspaceDropdown()
      .pause(2000)
      .click('*[data-id="workspacecreate"]')
      .waitForElementVisible('*[data-id="template-explorer-modal-react"]')
      .waitForElementVisible('*[data-id="template-explorer-template-container"]')
      .click('*[data-id="template-explorer-template-container"]')
      .waitForElementPresent('*[data-id="template-card-remixDefault-0"]')
      .click('*[data-id="template-card-remixDefault-0"]')
      .waitForElementVisible('*[data-id="workspace-details-section"]')
      .waitForElementVisible('*[data-id="workspace-name-input"]')
      .setValue('*[data-id="workspace-name-input"]', 'workspace_state_test_1')
      .pause(1000)
      .click('*[data-id="validateWorkspaceButton"]')
      .pause(2000)
      .currentWorkspaceIs('workspace_state_test_1')

      // Deploy a contract in first workspace
      .addFile('Ballot.sol', sources[0]['Untitled.sol'])
      .verifyContracts(['Ballot'])
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c')
      .createContract('["0x48656c6c6f20576f726c64210000000000000000000000000000000000000000"]')
      .pause(2000)

      // Verify block number is 1 in first workspace's state.json
      .clickLaunchIcon('filePanel')
      .click('*[data-id="treeViewDivDraggableItem.states/vm-osaka/state.json"]')
      .pause(1000)
      .getEditorValue((content) => {
        browser.assert.ok(content.includes('"latestBlockNumber": "0x1"'), `Block number should be 1 in first workspace. Content: ${content.substring(0, 500)}`)
      })

      // Create second workspace
      .clickLaunchIcon('filePanel')
      .clickWorkspaceDropdown()
      .pause(2000)
      .click('*[data-id="workspacecreate"]')
      .waitForElementVisible('*[data-id="template-explorer-modal-react"]')
      .waitForElementVisible('*[data-id="template-explorer-template-container"]')
      .click('*[data-id="template-explorer-template-container"]')
      .waitForElementPresent('*[data-id="template-card-remixDefault-0"]')
      .click('*[data-id="template-card-remixDefault-0"]')
      .waitForElementVisible('*[data-id="workspace-details-section"]')
      .waitForElementVisible('*[data-id="workspace-name-input"]')
      .setValue('*[data-id="workspace-name-input"]', 'workspace_state_test_2')
      .pause(1000)
      .click('*[data-id="validateWorkspaceButton"]')
      .pause(2000)
      .currentWorkspaceIs('workspace_state_test_2')

      // Deploy a contract in second workspace
      .addFile('Ballot.sol', sources[0]['Untitled.sol'])
      .clickLaunchIcon('solidity')
      .click('*[data-id="compilerContainerCompileBtn"]')
      .pause(3000) // let the recompile settle
      .verifyContracts(['Ballot'], { wait: 1000, version: null, runs: null }) // skip the details check, this test only needs the compiled contract
      .clickLaunchIcon('udapp')
      .selectAccount('0xCA35b7d915458EF540aDe6068dFe2F44E8fa733c')
      .createContract('["0x48656c6c6f20576f726c64210000000000000000000000000000000000000000"]')
      .pause(2000)

      // Verify block number is ALSO 1 in second workspace's state.json (not 2)
      .clickLaunchIcon('filePanel')
      .click('*[data-id="treeViewDivDraggableItem.states/vm-osaka/state.json"]')
      .pause(1000)
      .getEditorValue((content) => {
        browser.assert.ok(content.includes('"latestBlockNumber": "0x1"'), 'Block number should be 1 in second workspace, NOT 2 - each workspace should have independent blockchain state')
      })
      .end()
  }
}

const localsCheck = {
  to: {
    value: '0x4B0897B0513FDC7C541B6D9D7E929C4E5364D2DB',
    type: 'address'
  }
}

const stateCheck = {
  chairperson: {
    value: '0xCA35B7D915458EF540ADE6068DFE2F44E8FA733C',
    type: 'address',
    constant: false,
    immutable: false
  },
  voters: {
    value: {
      '000000000000000000000000ca35b7d915458ef540ade6068dfe2f44e8fa733c': {
        value: {
          weight: {
            value: '1',
            type: 'uint256'
          },
          voted: {
            value: false,
            type: 'bool'
          },
          delegate: {
            value: '0x0000000000000000000000000000000000000000',
            type: 'address'
          },
          vote: {
            value: '0',
            type: 'uint256'
          }
        },
        type: 'struct Ballot.Voter'
      }
    },
    type: 'mapping(address => struct Ballot.Voter)',
    constant: false,
    immutable: false
  },
  proposals: {
    value: [
      {
        value: {
          name: {
            value: '0x48656C6C6F20576F726C64210000000000000000000000000000000000000000',
            type: 'bytes32'
          },
          voteCount: {
            value: '0',
            type: 'uint256'
          }
        },
        type: 'struct Ballot.Proposal'
      }
    ],
    length: '0x1',
    type: 'struct Ballot.Proposal[]',
    constant: false,
    immutable: false
  }
}

const ballotABI = `[
{
  "inputs": [
    {
      "internalType": "bytes32[]",
      "name": "proposalNames",
      "type": "bytes32[]"
    }
  ],
  "payable": false,
  "stateMutability": "nonpayable",
  "type": "constructor"
},
{
  "constant": true,
  "inputs": [],
  "name": "chairperson",
  "outputs": [
    {
      "internalType": "address",
      "name": "",
      "type": "address"
    }
  ],
  "payable": false,
  "stateMutability": "view",
  "type": "function"
},
{
  "constant": false,
  "inputs": [
    {
      "internalType": "address",
      "name": "to",
      "type": "address"
    }
  ],
  "name": "delegate",
  "outputs": [],
  "payable": false,
  "stateMutability": "nonpayable",
  "type": "function"
},
{
  "constant": false,
  "inputs": [
    {
      "internalType": "address",
      "name": "voter",
      "type": "address"
    }
  ],
  "name": "giveRightToVote",
  "outputs": [],
  "payable": false,
  "stateMutability": "nonpayable",
  "type": "function"
},
{
  "constant": true,
  "inputs": [
    {
      "internalType": "uint256",
      "name": "",
      "type": "uint256"
    }
  ],
  "name": "proposals",
  "outputs": [
    {
      "internalType": "bytes32",
      "name": "name",
      "type": "bytes32"
    },
    {
      "internalType": "uint256",
      "name": "voteCount",
      "type": "uint256"
    }
  ],
  "payable": false,
  "stateMutability": "view",
  "type": "function"
},
{
  "constant": false,
  "inputs": [
    {
      "internalType": "uint256",
      "name": "proposal",
      "type": "uint256"
    }
  ],
  "name": "vote",
  "outputs": [],
  "payable": false,
  "stateMutability": "nonpayable",
  "type": "function"
},
{
  "constant": true,
  "inputs": [
    {
      "internalType": "address",
      "name": "",
      "type": "address"
    }
  ],
  "name": "voters",
  "outputs": [
    {
      "internalType": "uint256",
      "name": "weight",
      "type": "uint256"
    },
    {
      "internalType": "bool",
      "name": "voted",
      "type": "bool"
    },
    {
      "internalType": "address",
      "name": "delegate",
      "type": "address"
    },
    {
      "internalType": "uint256",
      "name": "vote",
      "type": "uint256"
    }
  ],
  "payable": false,
  "stateMutability": "view",
  "type": "function"
},
{
  "constant": true,
  "inputs": [],
  "name": "winnerName",
  "outputs": [
    {
      "internalType": "bytes32",
      "name": "winnerName_",
      "type": "bytes32"
    }
  ],
  "payable": false,
  "stateMutability": "view",
  "type": "function"
},
{
  "constant": true,
  "inputs": [],
  "name": "winningProposal",
  "outputs": [
    {
      "internalType": "uint256",
      "name": "winningProposal_",
      "type": "uint256"
    }
  ],
  "payable": false,
  "stateMutability": "view",
  "type": "function"
}
]`

const configFile = `
{
	"solidity-compiler": {
	"language": "Solidity",
	"settings": {
		"optimizer": {
			"enabled": true,
			"runs": 300
		},
		"outputSelection": {
			"*": {
			"": ["ast"],
      "*": ["abi", "metadata", "devdoc", "userdoc", "storageLayout", "evm.legacyAssembly", "evm.bytecode", "evm.deployedBytecode", "evm.methodIdentifiers", "evm.gasEstimates", "evm.assembly"]
        }
			}
		}
	}
}
`

const yulSample = `
object "Contract" {
  code {
      function power(base, exponent) -> result
      {
          result := 1
          for { let i := 0 } lt(i, exponent) { i := add(i, 1) }
          {
              result := mul(result, base)
          }
      }
  }
}
`

const storageContract = `
pragma solidity >=0.8.2 <0.9.0;

contract Storage {

    uint256 public number;

    function store(uint256 num) public {
        number = num;
    }
}
`

const retrieverContract = `
pragma solidity >=0.8.2 <0.9.0;

import "storage/Storage.sol";

contract Retriever is Storage {

    function retrieve() public view returns (uint256){
        return number;
    }
}
`
