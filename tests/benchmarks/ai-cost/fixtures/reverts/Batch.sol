// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.20;

contract Batch {
    uint256[] private amounts;
    uint256 private total;

    constructor() {
        amounts.push(4);
        amounts.push(0);
        amounts.push(7);
    }

    function process() external {
        for (uint256 i = 0; i < amounts.length; i++) {
            total += _validate(amounts[i]);
        }
    }

    function _validate(uint256 amount) internal pure returns (uint256) {
        require(amount > 0);
        return amount;
    }
}
