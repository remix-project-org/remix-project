# Audit Summary — LendingPool

Model: fixture

## Executive summary

Overall risk: **High**. 1 High, 1 Medium, 2 Low. Do not deploy until the High finding is fixed.

## Findings

### H-1 First-depositor share inflation in `supply()`
The first supplier can mint 1 share, then transfer tokens to the pool to inflate `exchangeRate()`. Later suppliers' `_toShares()` rounds down to 0 and their deposit is captured by the first supplier. Source: open_ended_audit_report.md.
Fix: mint dead shares on the first deposit or enforce a minimum initial deposit.

### M-1 `liquidate()` has no close-factor cap
A liquidator can repay a borrower's whole debt in one call and seize all collateral plus the bonus, even when the position is only slightly unhealthy. Source: open_ended_audit_report.md.
Fix: cap `repayAmount` at 50% of the debt per liquidation.

### L-1 `accrueInterest()` skips time when `totalBorrows` is zero
`lastAccrual` is not advanced in the zero-borrow branch in every path, so the first borrow after an idle period can be charged interest for time nobody borrowed. Source: reentrancy_security_audit_report.md.
Fix: always set `lastAccrual = block.timestamp`.

### L-2 Owner changes risk parameters with no timelock
`Ownable` functions change collateral factor and rates immediately; borrowers can be liquidated by a parameter change without warning. Source: access-control_security_audit_report.md.
Fix: put parameter changes behind a timelock.

## Reports
- open_ended_audit_report.md — cross-function flows and accounting invariants.
- access-control_security_audit_report.md — privileged functions.
- reentrancy_security_audit_report.md — external calls and state ordering.
