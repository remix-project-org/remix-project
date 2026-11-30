// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts@5.0.2/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts@5.0.2/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts@5.0.2/access/Ownable.sol";

contract RewardPool is Ownable {
    using SafeERC20 for IERC20;

    IERC20 public immutable rewardToken;
    uint256 public totalStaked;
    mapping(address => uint256) public stakes;

    constructor(IERC20 _rewardToken) Ownable(msg.sender) {
        rewardToken = _rewardToken;
    }

    function stake() external payable {
        stakes[msg.sender] += msg.value;
        totalStaked += msg.value;
    }

    function rewardOf(address user, uint256 rewardAmount) public view returns (uint256) {
        if (totalStaked == 0) return 0;
        return (stakes[user] / totalStaked) * rewardAmount;
    }

    function payReward(address user, uint256 rewardAmount) external onlyOwner {
        rewardToken.safeTransfer(user, rewardOf(user, rewardAmount));
    }
}
