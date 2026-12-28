# Slices 5–6: Back-office simulation and chaos campaign

- Simulation code: `8fe1dc0358a727e7dce32225ba7e21ca781c7671` in `DreachAI/dripwaves`.
- `drip-v2 origin/main` at campaign start: `7d3515aa1ae662568c85a8b3f267051fef4004ae`; selected through a private mirror. The source checkout was not changed.
- AWS Testbox ran the commands in the order below; the scale ladder is one phase with three commands.
- Evidence: [`slices-5-6-raw.tar.gz`](slices-5-6-raw.tar.gz) contains the command stdout, raw Testbox logs, JSON results, workload files, and all verified shrunken replays.
- **Vertex payroll tax, ADP filings, storage and notification delivery are mocked or not exercised; they are not proven.** A green test runner does not imply a reconciled simulation.

## Campaign verdicts

| Phase | Verdict | Exit | Wall s | Jobs | Unplanted findings | Ceiling only | Blocked acts | Plants killed | Local artifacts |
|---|---|---|---|---|---|---|---|---|---|
| 02-quarter | FAIL | 1 | 74 | 1 | 1 | 14 | 0 | — | `/tmp/opencode/backoffice.mPmvsH` |
| 07-quick | PASS | 0 | 117 | 32 | 0 | 4 | 0 | — | `/tmp/opencode/backoffice.3H7Y1b` |
| 01-self-test | PASS | 0 | 86 | 23 | 0 | 0 | 0 | 13/13 | `/tmp/opencode/backoffice.kdRKmI` |
| 03-chaos | PASS | 0 | 38 | 4 | 0 | 390 | 0 | — | `/tmp/opencode/backoffice.HsqFUn` |
| 06-ach-limit | PASS | 0 | 28 | 1 | 0 | 0 | 0 | — | `/tmp/opencode/backoffice.uAiz2q` |
| 08-redate-repro | FAIL | 1 | 19 | 1 | 1 | 0 | 0 | — | `/tmp/opencode/backoffice.E4hlI2` |
| 05-scale-500x4 | PASS | 0 | 209 | 1 | 0 | 0 | 0 | — | `/tmp/opencode/backoffice.tlOVzy` |

## Reproduced redating defect in the continuous quarter

The expected hours and hourly rate have not changed: two 25-hour weeks at $28 give **$1,400.00**. An authorized $28 recovery was limited to $20 in the previous pay period, so **$8.00** remains for this draft. The independent oracle checks both the unadjusted stored draft gross and the **$1,392.00** proposed gross. The product's redating route refuses with `conflict` and “This week's hours have changed” when the hours did not change. Redating a draft without a recovery succeeds, and the main run can explicitly discard and reissue the rejected draft without double-recovering.

This was independently traced on the tested SHA: `backoffice/store/paycheck.ts` exposes the stored draft's `gross`; `backoffice/ops/issuePaychecks.ts:349–352` stores gross **before** pending recovery, but `backoffice/ops/redatePaychecks.ts:48–53,81–86` compares it to the new `payable.checks` gross **after** proposed recovery. The disagreement is across bases, not an $8 underpayment. This caused the only quarter failure at act 397, and still reproduces at act 25 in [`redate-recovery.seed-1.min.json`](redate-recovery.seed-1.min.json). Both are left red; no expected gross was rebaselined.

The foreground quarter on the previous simulation commit had six findings. The other five were harness defects: a preview-only field populated into the strict meal confirmation request; failure to release the modeled reservation after a real discard (gross and recovery mismatches); and two source paychecks that the fixture had locked but had not paid, so they could not offer outside/waive resolution. The final quarter sends only the accepted meal input, models the release independently, and actually marks the two source checks paid. Both off-payroll exits, the CA meal, dated bonus, finalized statement, approved text cover, split invoices, and year-crossing checks then passed. The previous raw run with all six findings is retained.

## Capacity and scope

- `500×4` returned **PASS**, 2,020 acts, 87,202 client SQL statements, 594,424 KiB max Node RSS and 2,521,890,816 B cgroup peak of 15,032,385,536 B. All 40 simultaneous approval groups completed; p50/p95 23.50/38.63 ms. `pay_run` p50/p95 was 1,688.90/23,608.51 ms across eight calls (multiple statements; no `57014`). There were no SQLSTATE `55P03` or `57014` and no OOM events. This is a separate sample on newer code and does not invalidate the failures in the first campaign.
- The bank-file modifier test proved 36 distinct real production lock/queue writes, no effects from the 37th ACH refusal, and an actual paper lock and payment record. Accounts begin with synthetic prenote history for this dedicated case; the continuous quarter separately runs a real prenote workflow. No bank network was contacted.
- The quarter uses one seeded firm database, not multiple golden cases. It reconciles the consolidated export against A/R and both sides of the ledger, plus separate legal-employer payroll registers. The product does not expose a separately scoped GL export for each employer in these runs. The `PROVEN` route rows apply only to outputs that were independently compared, not to all law, provider or filing behavior.

## Mutation self-test

| Plant | Designated invariant | Control | Killed |
|---|---|---|---|
| ot_seventh_day | I1 | pass | yes |
| gl_cash_leg | I8 | pass | yes |
| gl_noncash_settlement | I8 | pass | yes |
| gl_reversal_side | I8 | pass | yes |
| ach_banking_day | I9 | pass | yes |
| vendor_due_date | I7 | pass | yes |
| payment_reversal_sign | I4 | pass | yes |
| deduction_cap | I5 | pass | yes |
| contractor_multiple | I1 | pass | yes |
| double_pay | I6 | pass | yes |
| lost_replay_guard | I10 | pass | yes |
| sales_tax_or_credit | I3 | pass | yes |
| year_rollover | I12 | pass | yes |

## Scale and resource ceilings

Client SQL counts include the harness probes and transaction wrapper. Operation telemetry counts SQL inside the product handler; its `over` bit is the product's advisory 50-statement threshold, not a hard limit. The p95s below use each run's observed calls (an initial press and a replay are different observations). `#double` measures the complete concurrent group. The RSS is the Vitest process high-water mark; container peak includes PostgreSQL, child processes and page cache.

| Phase | All client SQL | Node RSS MiB | Container peak MiB | Container max MiB | memory.events |
|---|---|---|---|---|---|
| 05-scale-500x4 | 87202 | 580.5 | 2,405.1 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |

| Phase | Operation | Samples | p50 ms | p95 ms | SQL | p95 SQL | Product max SQL | Product over/total |
|---|---|---|---|---|---|---|---|---|
| 05-scale-500x4 | ats.move | 500 | 52.6 | 57.79 | 31001 | 62 | 55 | 500/500 |
| 05-scale-500x4 | ats.record_hours | 4000 | 11 | 13.71 | 46400 | 15 | 9 | 0/4000 |
| 05-scale-500x4 | ats.approve_hours#double | 40 | 23.5 | 38.63 | 840 | 21 | — | — |
| 05-scale-500x4 | backoffice.invoice | 4 | 313.1 | 333.43 | 36 | 9 | 4 | 0/4 |
| 05-scale-500x4 | backoffice.issue_invoice | 8 | 16.97 | 1324.93 | 160 | 34 | 23 | 0/8 |
| 05-scale-500x4 | backoffice.pay_run | 8 | 1688.9 | 23608.51 | 376 | 50 | 42 | 0/8 |
| 05-scale-500x4 | backoffice.issue_paychecks | 8 | 236.74 | 1451.46 | 272 | 59 | 53 | 4/8 |
| 05-scale-500x4 | run.pay_tax | 4 | 977.39 | 2161.39 | 448 | 120 | — | — |
| 05-scale-500x4 | backoffice.lock_paychecks | 8 | 406.19 | 675.51 | 176 | 24 | 19 | 0/8 |

## Quarter, chaos, scale and ACH boundary findings

### quarter-1 — FAIL

42 workers, 3 legal employers, 7 clients, 2 vendors, 919 declared acts. Workweeks: 2026-10-04, 2026-10-11, 2026-10-18, 2026-10-25, 2026-11-01, 2026-11-08, 2026-11-15, 2026-11-22, 2026-11-29, 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27, 2027-01-03. Clock: shifted; 37 clock comparisons.

Comparisons: I1 ×896, I2 ×149, I3 ×104, I4 ×154, I5 ×583, I6 ×515, I7 ×6, I8 ×2185, I9 ×7, I10 ×354, I11 ×2, I12 ×1026, I13 ×9.
Ceiling-only (not findings): 14; raw exact expectations and deltas: `02-quarter/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +3¢.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I12 redate: unexpected refusal or crash (conflict) | 1 | 397 | `"expected operation to complete"` | `"backoffice.redate_paychecks: expected redated, got {\"status\":\"refused\",\"reason\":\"conflict\",\"line\":\"This week's hours have changed. Issue any new paychecks first, or discard these and issue the run again.\"}"` |

### 1 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 14 declared acts. Workweeks: 2026-12-20. Clock: shifted; 9 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I4 ×3, I5 ×9, I6 ×4, I8 ×21, I10 ×9, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 2 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 9 declared acts. Workweeks: 2026-12-20. Clock: shifted; 24 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×23, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 3 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-20. Clock: shifted; 10 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×9, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 4 — PASS

1 workers, 1 legal employers, 2 clients, 0 vendors, 7 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×4, I2 ×2, I3 ×2, I5 ×2, I6 ×5, I10 ×6, I12 ×2, I13 ×1.
Ceiling-only (not findings): 2; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

Observed ceiling range: +4¢ to +4¢.

### 5 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×4, I12 ×2, I13 ×1.
Ceiling-only (not findings): 2; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

Observed ceiling range: +4¢ to +4¢.

### 6 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 8 declared acts. Workweeks: 2026-12-20. Clock: shifted; 5 clock comparisons.

Comparisons: I1 ×9, I5 ×4, I6 ×7, I10 ×6, I12 ×4, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 7 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 4 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×6, I5 ×3, I6 ×3, I10 ×3, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 9 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 11 declared acts. Workweeks: 2026-12-20. Clock: shifted; 32 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×31, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### receipt-reversal — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 15 declared acts. Workweeks: 2026-12-20. Clock: shifted; 9 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I4 ×6, I5 ×9, I6 ×4, I8 ×22, I10 ×10, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 9a — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×5, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 9b — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×5, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### 9c — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×5, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### pa-oh — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-20. Clock: shifted; 5 clock comparisons.

Comparisons: I2 ×2, I3 ×1, I6 ×2, I8 ×20, I10 ×4, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### sales-credit — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 8 declared acts. Workweeks: 2026-12-20. Clock: shifted; 6 clock comparisons.

Comparisons: I2 ×2, I3 ×3, I4 ×2, I6 ×4, I8 ×22, I10 ×7, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### noncash — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 6 clock comparisons.

Comparisons: I2 ×1, I3 ×1, I4 ×5, I6 ×2, I8 ×22, I10 ×5, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### vendor — PASS

1 workers, 1 legal employers, 1 clients, 1 vendors, 11 declared acts. Workweeks: 2026-12-20. Clock: shifted; 6 clock comparisons.

Comparisons: I2 ×1, I3 ×1, I4 ×11, I6 ×2, I7 ×5, I10 ×6, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### deduction — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I5 ×2, I6 ×4, I10 ×3, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### ach — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I5 ×2, I6 ×4, I9 ×3, I10 ×5, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### wh347 — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I5 ×2, I6 ×4, I10 ×3, I11 ×1, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### year-end — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 12 declared acts. Workweeks: 2026-12-20, 2026-12-27. Clock: shifted; 5 clock comparisons.

Comparisons: I1 ×10, I5 ×4, I6 ×8, I10 ×6, I12 ×10, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### void-reissue — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 9 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×10, I5 ×4, I6 ×9, I10 ×5, I12 ×4, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### dated-rate — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×5, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### rate-chain — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 13 declared acts. Workweeks: 2026-12-20, 2026-12-27. Clock: shifted; 5 clock comparisons.

Comparisons: I1 ×10, I2 ×3, I3 ×3, I5 ×4, I6 ×10, I10 ×11, I12 ×4, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### unapplied — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2026-12-20. Clock: shifted; 6 clock comparisons.

Comparisons: I2 ×1, I3 ×1, I4 ×6, I6 ×2, I8 ×21, I10 ×5, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### negative-net — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 4 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×5, I5 ×1, I6 ×3, I10 ×3, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### recovery — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 13 declared acts. Workweeks: 2026-12-20, 2026-12-27. Clock: shifted; 6 clock comparisons.

Comparisons: I1 ×10, I5 ×8, I6 ×8, I10 ×10, I12 ×4, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### dst-week — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 6 declared acts. Workweeks: 2027-03-14. Clock: shifted; 8 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×3, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### day-rate — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×4, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×4, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### fixed-week — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×4, I2 ×1, I3 ×1, I5 ×2, I6 ×4, I10 ×4, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### biweekly — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 7 declared acts. Workweeks: 2026-12-20, 2026-12-27. Clock: shifted; 5 clock comparisons.

Comparisons: I1 ×4, I5 ×2, I6 ×5, I10 ×5, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### state-rules — PASS

4 workers, 1 legal employers, 4 clients, 0 vendors, 17 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×20, I2 ×4, I3 ×4, I5 ×8, I6 ×13, I10 ×5, I12 ×8, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### race — PASS

1 workers, 1 legal employers, 1 clients, 0 vendors, 5 declared acts. Workweeks: 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×5, I2 ×1, I3 ×1, I6 ×4, I10 ×11, I12 ×2, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `07-quick/report.json`. Blocked acts: 0.

### seed-101 — PASS

25 workers, 1 legal employers, 4 clients, 1 vendors, 326 declared acts. Workweeks: 2026-12-27, 2027-01-03, 2027-01-10, 2027-01-17, 2027-01-24, 2027-01-31. Clock: shifted; 15 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I8 ×591, I9 ×3, I10 ×129, I11 ×1, I12 ×308, I13 ×1.
Ceiling-only (not findings): 86; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +8¢.

### seed-102 — PASS

25 workers, 1 legal employers, 4 clients, 1 vendors, 326 declared acts. Workweeks: 2027-03-14, 2027-03-21, 2027-03-28, 2027-04-04, 2027-04-11, 2027-04-18. Clock: shifted; 15 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I8 ×598, I9 ×3, I10 ×114, I11 ×1, I12 ×308, I13 ×1.
Ceiling-only (not findings): 98; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +11¢.

### seed-103 — PASS

25 workers, 1 legal employers, 4 clients, 1 vendors, 326 declared acts. Workweeks: 2026-11-01, 2026-11-08, 2026-11-15, 2026-11-22, 2026-11-29, 2026-12-06. Clock: shifted; 15 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I8 ×596, I9 ×3, I10 ×128, I11 ×1, I12 ×308, I13 ×1.
Ceiling-only (not findings): 94; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +11¢.

### seed-104 — PASS

25 workers, 1 legal employers, 4 clients, 1 vendors, 320 declared acts. Workweeks: 2026-11-22, 2026-11-29, 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I9 ×3, I10 ×129, I11 ×1, I12 ×308, I13 ×1.
Ceiling-only (not findings): 112; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +8¢.

### ach-limit — PASS

37 workers, 1 legal employers, 37 clients, 0 vendors, 115 declared acts. Workweeks: 2026-12-20. Clock: shifted; 4 clock comparisons.

Comparisons: I1 ×185, I5 ×75, I6 ×112, I9 ×2, I10 ×41, I12 ×74, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `06-ach-limit/report.json`. Blocked acts: 0.

### custom — FAIL

1 workers, 3 legal employers, 1 clients, 0 vendors, 25 declared acts. Workweeks: 2026-10-04, 2026-10-11, 2026-10-18, 2026-10-25, 2026-11-01, 2026-11-08. Clock: shifted; 9 clock comparisons.

Comparisons: I1 ×12, I5 ×10, I6 ×15, I10 ×22, I12 ×9, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `08-redate-repro/report.json`. Blocked acts: 0.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I12 redate: unexpected refusal or crash (conflict) | 1 | 25 | `"expected operation to complete"` | `"backoffice.redate_paychecks: expected redated, got {\"status\":\"refused\",\"reason\":\"conflict\",\"line\":\"This week's hours have changed. Issue any new paychecks first, or discard these and issue the run again.\"}"` |

### scale-500x4 — PASS

500 workers, 1 legal employers, 1 clients, 0 vendors, 2020 declared acts. Workweeks: 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×8004, I2 ×4, I3 ×4, I5 ×4000, I6 ×2016, I10 ×2132, I12 ×2004, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `05-scale-500x4/report.json`. Blocked acts: 0.

## Epistemic coverage by live route

`PROVEN` is an independently checked output in these workloads, not whole-route or regulatory proof. `EXERCISED_ONLY` includes expected refusals, and asserts no broader correctness. `NOT_IMPLEMENTED` in this table means no implemented exercise proved it in the listed campaign. `FAIL` surfaces an observed comparison/refusal; see triage for attribution and cascades. Mutation jobs do not contribute to coverage.

| Route | Controls | Quarter | Chaos | 500×4 | ACH limit | Quick |
|---|---|---|---|---|---|---|
| ats/claudeOperations/ats.columns | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/claudeOperations/ats.jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/claudeOperations/ats.move | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/lanes/blob | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/lanes/document | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/lanes/twilio_verify | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.clock | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.clock_language | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.offer | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.offer_letter | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_approve | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| ats/links/ats.portal_approve_all | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_order | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_vendor | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.punch | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| ats/links/ats.rate | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.request_deletion | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.sign_eligibility | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.submittal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.worker_credential | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.aca_people | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.add | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.add_paper | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.add_write_up | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.advert_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.apply_call_stage | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.approve_hours | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN |
| ats/operations/ats.ask_interview_time | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.backdoor_hires | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.book_and_reply | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.build_call_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.call_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.cards | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.client_replies | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.client_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.close_board | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.columns | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.company_matches | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.copy_recipients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.cv | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.delete_note | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_advert | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_call_submittal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_follow_up | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_hotlist | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_hours_question | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_recipients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_runner_up | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_card | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_job | NOT_IMPLEMENTED | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| ats/operations/ats.edit_jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_recruiter_search | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_step_words | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.eeo_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.end_client_jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.end_client_leads | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.end_placement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.erase_person | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.export_i9 | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.fill | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.find | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.find_intent | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.home_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.idle_clients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.import_hours | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.injury_claims | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.job_from_call | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.mark_attendance | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.mark_leads | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.mark_submitted | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.match_run | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.matches | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.merge | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.move | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY |
| ats/operations/ats.new_hire | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.newest | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.offer_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.offer_shift | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.open_lead_batch | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_preview | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_update | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pitch | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placement | NOT_IMPLEMENTED | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| ats/operations/ats.placement_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placements | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.post | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.preview_weeks | NOT_IMPLEMENTED | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| ats/operations/ats.publish | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.publish_report_page | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.record_claim | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.record_hours | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY |
| ats/operations/ats.record_leave | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.release_hours_billing | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remind_approvers | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remind_worker | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remove | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remove_attendance | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.report_page | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.report_rows | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.resend_booking | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.schedule | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.scorecard | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.scorecards | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.screen_answers | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.screen_shortlist | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.screens | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.send_placement_text | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.set_stages | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.share_portal | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| ats/operations/ats.share_scorecard | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.skip_waiting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.start_call_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.start_screener | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.submit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.submitted_cards | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.tag | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.team_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.waiting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.workspace_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.apply | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.careers | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.request_clock_code | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.verify_clock_code | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.worker_link | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/event.screen | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.clock_code | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.erase | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.export | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.ask_interview_time | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.company_matches | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.cv | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.find | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.find_intent | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.offer_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.submit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/ach | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/lanes/invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/kanmon | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/tax_ids | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/vertex | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) |
| backoffice/links/backoffice.pay_stubs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.save_worker_payroll | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.worker_payroll | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.worker_w4 | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/ats.fees | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/ats.wc_hours | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.adjust_sick_balance | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.commissions | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_meal | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_wc | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.discard_paycheck | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_accounting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_ach | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/operations/backoffice.download_positive_pay | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_statement | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_unemployment_response | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_i9 | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_payroll | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.export_accounting | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.finance_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.give_back_deduction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.import_payroll_opening | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/operations/backoffice.invoice_aging | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoices | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.issue_invoice | PROVEN | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.issue_paychecks | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN |
| backoffice/operations/backoffice.issue_vendor_bills | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/operations/backoffice.kanmon_connect | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.lock_paychecks | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | PROVEN | EXERCISED_ONLY |
| backoffice/operations/backoffice.mark_ach_sent | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/operations/backoffice.mark_paycheck_paid_by_check | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN | PROVEN |
| backoffice/operations/backoffice.pay_register | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.pay_run | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN |
| backoffice/operations/backoffice.pay_vendor_bills | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/operations/backoffice.payroll_clients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.payroll_opening_correction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.po_usage | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_invoice_credit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_payment | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_wc_correction | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.redate_paychecks | NOT_IMPLEMENTED | FAIL | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.release_opening_week | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.report | NOT_IMPLEMENTED | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.resolve_overpayment | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.retry_ach | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.reverse_payment | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.review_pay_run_hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.review_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sales_tax | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.save_unemployment_claim | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sick_leave | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.statements | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.tax_owed | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unbilled | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.undo_ach_sent | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claim_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claims | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_notice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.vendor_bills | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/operations/backoffice.void_ach | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.void_paycheck | NOT_IMPLEMENTED | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/routes/run.ach_prepare | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN |
| backoffice/routes/run.pay_review | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.pay_tax | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN |
| backoffice/routes/run.tax_match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.compare_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.download_ach | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/settles/backoffice.draft_invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.draft_statement | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.finance_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.import_payroll_opening | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.kanmon_connect | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.review_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/workerOnly/backoffice.match_tax_ids | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| provider/ADP filings | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) |
