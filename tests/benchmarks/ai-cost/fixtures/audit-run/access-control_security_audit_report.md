# Security Audit Report — access-control

Model: fixture

Contract: LendingPool (contracts/LendingPool.sol)

### 1. Privileged functions are restricted
- **Status:** Pass
- **Finding:** None
- **Notes:** owner-only setters use `onlyOwner`.

### 2. Sensitive parameter changes are delayed
- **Status:** Fail
- **Finding:** risk parameters change immediately, with no timelock. Low. Fix: add a timelock.
- **Notes:** a collateral factor change can make healthy positions liquidatable at once.
