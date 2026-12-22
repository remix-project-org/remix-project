# Security Audit Report — reentrancy

Model: fixture

Contract: LendingPool (contracts/LendingPool.sol)

### 1. State is updated before external calls
- **Status:** Pass
- **Finding:** None
- **Notes:** all value-moving functions are `nonReentrant`.

### 2. Interest accrues before balances change
- **Status:** Fail
- **Finding:** accrueInterest() does not always advance lastAccrual when totalBorrows is zero, so idle time is charged to the next borrower. Low. Fix: always set lastAccrual.
- **Notes:** called at the start of supply, withdraw, borrow, repay and liquidate.
