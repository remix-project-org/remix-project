// SPDX-License-Identifier: GPL-3.0
pragma solidity >=0.8.2 <0.9.0;

contract Counter {
    uint256 public count;

    function set(string memory value) public {
        count = value;
    }
}
