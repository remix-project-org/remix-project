// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.20;

contract Budget {
    uint256 private spent = 5;
    uint256 private limit = 3;
    uint256 private remaining;

    function settle() external {
        remaining = limit - spent;
    }
}
