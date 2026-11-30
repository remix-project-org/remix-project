// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts@5.0.2/token/ERC721/ERC721.sol";

contract CappedNFT is ERC721 {
    uint256 public constant MAX_PER_USER = 2;
    uint256 private _nextId;
    mapping(address => uint256) public mintedBy;

    constructor() ERC721("Capped", "CAP") {}

    function mint() external {
        require(mintedBy[msg.sender] < MAX_PER_USER, "cap reached");
        _safeMint(msg.sender, _nextId++);
        mintedBy[msg.sender] += 1;
    }
}
