# Security Audit Report — Open-ended pass

Model: fixture

Contract: LendingPool (contracts/LendingPool.sol)

### First-depositor share inflation in supply()
**Severity**: High
**Attack path**:
1. Attacker supplies 1 wei and receives 1 share.
2. Attacker transfers a large amount of the asset directly to the pool, inflating `exchangeRate()`.
3. A victim supplies; `_toShares()` rounds down to 0 shares.
4. Attacker withdraws and takes the victim's deposit.
**Impact**: loss of the victim's whole deposit.
**Affected functions**: supply, withdraw, exchangeRate, _toShares
**Fix**: mint dead shares on the first deposit.

### liquidate() has no close-factor cap
**Severity**: Medium
**Attack path**:
1. A position drops just below the health threshold.
2. A liquidator repays all of the debt in one call and takes all collateral plus the bonus.
**Impact**: borrowers lose far more collateral than needed to restore health.
**Affected functions**: liquidate
**Fix**: cap repayAmount at 50% of the debt.
