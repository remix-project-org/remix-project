// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts@5.0.2/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts@5.0.2/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts@5.0.2/utils/cryptography/MessageHashUtils.sol";

contract SignedToken is ERC20 {
    mapping(address => uint256) public nonces;

    constructor() ERC20("Signed", "SIG") {
        _mint(msg.sender, 1_000_000 ether);
    }

    function transferWithSig(address from, address to, uint256 amount, uint256 fee, uint256 nonce, bytes calldata sig) external {
        require(nonce == nonces[from], "bad nonce");
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(
            keccak256(abi.encode(address(this), block.chainid, from, to, amount, fee, nonce))
        );
        require(ECDSA.recover(digest, sig) == from, "bad signature");
        _transfer(from, to, amount);
        if (fee > 0) _transfer(from, msg.sender, fee);
    }
}
