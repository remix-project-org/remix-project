// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts@5.0.2/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts@5.0.2/token/ERC20/utils/SafeERC20.sol";

contract TokenLocker {
    using SafeERC20 for IERC20;

    struct Lock {
        uint256 amount;
        uint256 unlockTime;
    }

    IERC20 public immutable token;
    mapping(address => Lock) public locks;

    constructor(IERC20 _token) {
        token = _token;
    }

    function lock(uint256 amount, uint256 unlockTime) external {
        require(unlockTime > block.timestamp, "unlock in the past");
        require(locks[msg.sender].amount == 0, "already locked");
        locks[msg.sender] = Lock(amount, unlockTime);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    function relock(uint256 newUnlockTime) external {
        require(locks[msg.sender].amount > 0, "no lock");
        require(newUnlockTime > locks[msg.sender].unlockTime, "can only extend");
        locks[msg.sender].unlockTime = newUnlockTime;
    }

    function withdraw() external {
        Lock memory l = locks[msg.sender];
        require(l.amount > 0, "no lock");
        require(block.timestamp >= l.unlockTime, "still locked");
        delete locks[msg.sender];
        token.safeTransfer(msg.sender, l.amount);
    }
}
