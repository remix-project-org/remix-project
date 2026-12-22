// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.20;

contract Vesting {
    error Locked(uint256 until);

    uint256 private unlockAt;
    uint256 private claims;

    constructor() {
        unlockAt = block.timestamp + 1 days;
    }

    function claim() external {
        _checkUnlocked();
        claims += 1;
    }

    function _checkUnlocked() internal view {
        if (block.timestamp < unlockAt) revert Locked(unlockAt);
    }
}
