// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface ILegacyToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract PayoutPool {
    ILegacyToken public immutable token;
    mapping(address => uint256) public credits;

    constructor(ILegacyToken _token) {
        token = _token;
    }

    function fund(uint256 amount) external {
        token.transferFrom(msg.sender, address(this), amount);
        credits[msg.sender] += amount;
    }

    function claim(uint256 amount) external {
        require(credits[msg.sender] >= amount, "insufficient credits");
        credits[msg.sender] -= amount;
        token.transfer(msg.sender, amount);
    }
}
