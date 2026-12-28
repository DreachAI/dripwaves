# Slices 5–6: Back-office simulation and chaos campaign

Review correction: the historical `13/13` figures below include a false `double_pay` kill. That plant hit
PostgreSQL `23505` before any duplicate earnings committed, so the historical runs proved only 12 of those
13 kills. The original raw evidence is unchanged. The repaired self-test requires an I6 finding on committed
duplicate hours and adds a separate I5 settlement-underpayment plant; operation refusals cannot count as kills.

- Simulation code: `4f59631be9a9eef62629dffcf5482e02088ea687` in `DreachAI/dripwaves`.
- `drip-v2 origin/main` at campaign start: `ab200122677c60def99f3f83b932fc57c3a69042`; selected through a private mirror. The source checkout was not changed.
- AWS Testbox ran the commands in the order below; the scale ladder is one phase with three commands. This table is the first full campaign, not a blend of outcomes across revisions.
- Evidence: [`slices-5-6-raw.tar.gz`](slices-5-6-raw.tar.gz) contains the command stdout, raw Testbox logs, JSON results, workload files, and all verified shrunken replays.
- **Vertex payroll tax, ADP filings, storage and notification delivery are mocked or not exercised; they are not proven.** A green test runner does not imply a reconciled simulation.

## Campaign verdicts

| Phase | Verdict | Exit | Wall s | Jobs | Unplanted findings | Ceiling only | Blocked acts | Plants killed | Local artifacts |
|---|---|---|---|---|---|---|---|---|---|
| 01-self-test | PASS | 0 | 86 | 23 | 0 | 0 | 0 | 13/13 | `/tmp/opencode/backoffice.9rZk1C` |
| 02-quarter | PASS | 0 | 66 | 1 | 0 | 14 | 0 | — | `/tmp/opencode/backoffice.EQ5LNw` |
| 03-chaos | FAIL | 1 | 712 | 4 | 70 | 390 | 0 | — | `/tmp/opencode/backoffice.g1fpZC` |
| 04a-scale-500x1 | PASS | 0 | 84 | 1 | 0 | 0 | 0 | — | `/tmp/opencode/backoffice.tvUg6v` |
| 04b-scale-1000x1 | FAIL | 1 | 225 | 1 | 2 | 0 | 0 | — | `/tmp/opencode/backoffice.8o1nGy` |
| 04c-scale-3000x1 | FAIL | 1 | 551 | 1 | 16 | 0 | 0 | — | `/tmp/opencode/backoffice.biZ4BC` |
| 05-scale-500x4 | FAIL | 1 | 243 | 1 | 17 | 0 | 0 | — | `/tmp/opencode/backoffice.Oty57X` |

## What the campaign established

- **Final code verification:** `8fe1dc0358a727e7dce32225ba7e21ca781c7671` on `drip-v2 origin/main` `7d3515aa1ae662568c85a8b3f267051fef4004ae`. The mutation gate killed **13/13** plants by their designated invariants against **10/10 green identical-workload controls**. Quick **32/32** passed, including deterministic real-clock races. Chaos seeds **101–104 passed** on four fresh PG18 shards, with **390 separately reported ceiling observations (+1¢ to +11¢)**, no underpayment, no other findings, and no failure to reduce.
- **Quarter: FAIL, one confirmed product defect.** One persistent firm (42 workers, 3 employers, 7 clients, 2 C2C vendors) completed all 919 acts from Sep 28 through 13 workweeks, Nov 1 DST, the Dec 28–Jan 3 crossover, and January register/GL close and void/reissue. All downstream checks continued: no blocked acts, 14 allowed ceiling observations (+1¢ to +3¢), and no other finding. A draft with approved recovery cannot be redated even though the hours are unchanged. The $1,400 draft gross is compared with the $1,392 quote ($8 recovery); the route refuses with “This week's hours have changed.” A **25-act real-operation replay** reproduces precisely that failure. The ordinary redate without recovery succeeded. Exact expected wages were not changed.
- **Scale:** the full AWS ladder ran sequentially on `ab200122677c60def99f3f83b932fc57c3a69042`. The 500×1 control passed; 1,000×1 hit two native 15 s payroll-read `57014` timeouts (reproduced on `92f499c23f1ec8555a456383fa92bcd8072b6fdf`); 3,000×1 hit five invoice previews and eleven payroll reads with `57014`, plus one background price-summary timeout. All six 500-person cohorts at 3,000 reached approval, but none reached payroll lock. The first 500×4 run hit native 3 s lock timeouts (`55P03`, up to three tries) and 15 s statement timeouts (`57014`) in approvals. The final 500×4 repeat passed in 209 s without those timeouts; the original failures remain in the report. No completed run showed OOM. The >50 SQL statement diagnostic is advisory; no hard count cap was hit.
- **ACH capacity:** 36 distinct same-day direct-deposit batches locked in one workspace; the 37th returned `ach_file_id_exhausted` with no committed writes and a working paper fallback. This is a confirmed limit, not an unexpected failure. Actual bank acceptance, Vertex tax computations, ADP filings, storage durability and external delivery remain unproven.

## Attribution and limits

### Frozen campaign chaos: one harness defect, not 70 product defects

Seeds 101–104 all finished, including the real-clock seed. The sandbox reported 70 findings and retained 18 verified smaller replays. All 70 trace back to one incorrect expectation in this simulation revision: after giving a $15.00 invoice-wide concession, it assumed that changing one worker's three hours restored all $15.00. The new work is independently worth $159.00 (3 × $53.00). The product's concession is allocated across the original lines, so only that worker's $0.60 or $0.61 share is reversed. The remaining $14.40 or $14.39 stays with the unchanged lines. This explains the first I2/I3 mismatch and the downstream I4/I8 differences in A/R and revenue. The reference behavior is covered by `drip-v2/backoffice/test/invoiceCredit.test.ts` (“a concession does not re-bill unchanged work; a revision reverses only the uncredited $2,850”).

These FAIL rows and reductions remain in the raw evidence. They are not claims of lost cash, an imbalanced journal, or a product defect. The follow-up correction tests an explicit line credit and separately leaves whole-invoice credits untouched when their source work is not repriced. The 390 exact-rational ceiling observations were separate; no seed's reducer targeted one.

### Native scale failure at 1,000 workers

The 500-worker, one-week control reconciled. With two 500-worker client cohorts in one fresh shard, both payroll-lock preparation reads failed: the public `backoffice.pay_run` returned a generic error and logged PostgreSQL SQLSTATE `57014` at **15,013 ms** and **15,006 ms**. Both failures occur during the read; they are not evidence that `lock_paychecks` itself posted twice or lost money. The stack locates the first parallel query group in `backoffice/ops/payrollCohort.ts:328`; the log does not isolate which statement in that group exhausted the deadline. Neither the statement deadline nor the lock deadline was shifted or patched in this test.

The 1,000-worker workload counted 94,352 client SQL statements, roughly twice the 47,298 at 500. The slow `issue_invoice` p95 rose from 679 ms to 50,998 ms over two and four observations, respectively; those observations combine new presses and replays. These timings do not establish linear product runtime, even though the effect checks never rehash tables. The 1,000-worker container peaked at about 2.33 GiB of 14 GiB; `oom`, `oom_kill` and `oom_group_kill` were all zero. The live >50 statement diagnostic did not cause the two failures.

### Native scale failures at 3,000×1 and 500×4

- **3,000×1 (551 seconds):** All 3,000 workers were placed, recorded/replayed, and approved in six 500-worker cohorts. Only one cohort reached invoice/check issue; no cohort completed payroll lock. Five `backoffice.invoice` previews hit SQLSTATE `57014` in `priceInvoice.ts:128` → `invoiceHours`/`invoiceCompanyWeeks`. Eleven `backoffice.pay_run` requests (five initial quotes, six pre-lock reads) hit `57014` in the same `payrollCohort.ts:328` group. The logs identify the parallel query groups, not individual plans. The raw log also shows `alerts.mail` aborted through `backoffice.price_client_weeks` → `priceInvoice.ts:128/364` (`57014`, 36,870 ms for the outer operation). That background failure is separate from the 16 foreground findings, and this was not external email delivery. There were 281,909 client SQL statements, 545,324 KiB peak Node RSS, 2,384,855,040 bytes peak total and zero OOM events.
- **500×4 (243 seconds):** Two weekly approval acts suffered real failures despite 50-person chunks. Four `55P03` operation errors at 9,118–9,254 ms came from approval membership locking (`ats/ops/approveHours.ts:62`, `backoffice/store/hours.ts:21`); the runtime applies a native 3-second lock deadline and allows up to three attempts. Two `57014` errors at 15,015–15,017 ms were on the approval path that invokes `reopenBonusHours` (`backoffice/ops/paychecks.ts:202`), not from a hard statement-count cap. Some earlier/sibling chunks had actually been approved. This old harness set its whole model batch to approved only after every chunk succeeded; its ten later work/count/amount differences came from treating already-committed workers as unapproved. It also reported a wrong expected reply on one effect-free replay after the sibling won. These cascades do not demonstrate bad tax, bad invoice arithmetic or duplicate pay. The two underlying timeout signatures are real. There were 86,961 client SQL statements, 576,456 KiB peak Node RSS, 2,553,524,224 bytes peak total and zero OOM events.

### What this campaign cannot prove

- The exact gross expectations are rational numbers. The additional check for the product's cent-up policy requires the independently predicted positive delta to match exactly and be at most 12¢. It is not a rounding tolerance. Checks and quotes are distinct observations.
- The workspace-level GL export is reconciled account by account, including debit/credit equality and the A/R tie-out. The payroll register is employer-specific. A separately filtered GL export per employer is not implemented in this exercise.
- File lines, amounts, dates, status transitions and mock provider requests are observable. Actual tax rates/cap enforcement by Vertex, ADP submissions, live bank acceptance and settlement, delivery of SMS/email, and production storage/durability are not proven.
- The write meter counts transactional row changes, not attempts that make no row change, writes made outside this database, or transient/remote side effects. Its fingerprint is bounded by the relation/connection footprint, not by firm headcount; its triggers still add per-write work.
- Fixed clocks and live PostgreSQL timeouts are different test modes. The shifted runs intentionally remove three transaction timeouts; only unshifted runs can demonstrate behavior with the native 15 s statement/idle and 3 s lock settings. The SQL telemetry's >50 flag is advisory.
- Broad ATS/back-office route coverage is listed below, not inferred from fixture labels. Untested holiday schedules, alternate filing/corrections, permissions, retry and failure paths, and unmodeled payroll-law cases remain unproven.

## Later verification and the reduced failure

- [Foreground verification on the final simulation code](slices-5-6-foreground.md) includes the full revised quarter, quick, self-test, chaos, ACH saturation, and the 500-worker four-week rerun. This does not imply that the whole ladder ran on that SHA.
- [Requested quarter follow-up on the preceding commit](slices-5-6-quarter.md) preserves all six original discrepancies, including fixture defects.
- [Interrupted duplicate ladder](slices-5-6-interrupted.md) retains the completed 1,000-worker failure and partial job output; the first full ladder above is intact.
- [Verified 25-act redate failure](redate-recovery.seed-1.min.json) on `drip-v2` `7d3515aa1ae662568c85a8b3f267051fef4004ae`. Run with `./backoffice/run.sh --ref 7d3515aa1ae662568c85a8b3f267051fef4004ae --custom-workload backoffice/evidence/redate-recovery.seed-1.min.json`.
- The raw archive includes all four trace sets under `first-campaign/`, `interrupted-rerun/`, `requested-quarter/`, and `foreground-verification/`.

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
| 04a-scale-500x1 | 47298 | 516.4 | 2,267.9 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |
| 04b-scale-1000x1 | 94352 | 585.6 | 2,382.7 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |
| 04c-scale-3000x1 | 281909 | 532.5 | 2,274.4 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |
| 05-scale-500x4 | 86961 | 562.9 | 2,435.2 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |

| Phase | Operation | Samples | p50 ms | p95 ms | SQL | p95 SQL | Product max SQL | Product over/total |
|---|---|---|---|---|---|---|---|---|
| 04a-scale-500x1 | ats.move | 500 | 54.19 | 58.85 | 31001 | 62 | 55 | 500/500 |
| 04a-scale-500x1 | ats.record_hours | 1000 | 10.72 | 13.73 | 11600 | 15 | 9 | 0/1000 |
| 04a-scale-500x1 | ats.approve_hours#double | 10 | 29.16 | 38.08 | 210 | 21 | — | — |
| 04a-scale-500x1 | backoffice.invoice | 1 | 205.63 | 205.63 | 9 | 9 | 4 | 0/1 |
| 04a-scale-500x1 | backoffice.issue_invoice | 2 | 17.79 | 678.51 | 40 | 34 | 23 | 0/2 |
| 04a-scale-500x1 | backoffice.pay_run | 2 | 938.51 | 23052.69 | 94 | 50 | 42 | 0/2 |
| 04a-scale-500x1 | backoffice.issue_paychecks | 2 | 76.08 | 1235.68 | 68 | 59 | 53 | 1/2 |
| 04a-scale-500x1 | run.pay_tax | 1 | 665.6 | 665.6 | 105 | 105 | — | — |
| 04a-scale-500x1 | backoffice.lock_paychecks | 2 | 267.19 | 306.62 | 44 | 24 | 19 | 0/2 |
| 04b-scale-1000x1 | ats.move | 1000 | 50.3 | 56.58 | 62002 | 62 | 55 | 1000/1000 |
| 04b-scale-1000x1 | ats.record_hours | 2000 | 12.43 | 15.66 | 23200 | 15 | 9 | 0/2000 |
| 04b-scale-1000x1 | ats.approve_hours#double | 20 | 29.96 | 43.37 | 420 | 21 | — | — |
| 04b-scale-1000x1 | backoffice.invoice | 2 | 238.1 | 12616.62 | 18 | 9 | 4 | 0/2 |
| 04b-scale-1000x1 | backoffice.issue_invoice | 4 | 18.91 | 50998.23 | 80 | 34 | 23 | 0/4 |
| 04b-scale-1000x1 | backoffice.pay_run | 4 | 14354.32 | 15013.62 | 100 | 44 | 37 | 0/4 |
| 04b-scale-1000x1 | backoffice.issue_paychecks | 4 | 111.2 | 15155.81 | 136 | 59 | 53 | 2/4 |
| 04b-scale-1000x1 | run.pay_tax | 1 | 1644.71 | 1644.71 | 153 | 153 | — | — |
| 04c-scale-3000x1 | ats.move | 3000 | 53.41 | 62.46 | 186006 | 62 | 55 | 3000/3000 |
| 04c-scale-3000x1 | ats.record_hours | 6000 | 12.72 | 16.75 | 69600 | 15 | 9 | 0/6000 |
| 04c-scale-3000x1 | ats.approve_hours#double | 60 | 23.08 | 37.03 | 1260 | 21 | — | — |
| 04c-scale-3000x1 | backoffice.invoice | 6 | 15004.96 | 15011.07 | 34 | 9 | 4 | 0/6 |
| 04c-scale-3000x1 | backoffice.issue_invoice | 2 | 18.96 | 737.71 | 40 | 34 | 23 | 0/2 |
| 04c-scale-3000x1 | backoffice.pay_run | 12 | 15006.12 | 15007.9 | 110 | 44 | 37 | 0/12 |
| 04c-scale-3000x1 | backoffice.issue_paychecks | 2 | 76.12 | 4291.96 | 68 | 59 | 53 | 1/2 |
| 04c-scale-3000x1 | run.pay_tax | 1 | 36911.03 | 36911.03 | 111 | 111 | — | — |
| 05-scale-500x4 | ats.move | 500 | 54.77 | 58.45 | 31001 | 62 | 55 | 500/500 |
| 05-scale-500x4 | ats.record_hours | 4000 | 11.57 | 14.59 | 46400 | 15 | 9 | 0/4000 |
| 05-scale-500x4 | ats.approve_hours#double | 32 | 25.89 | 12603.46 | 697 | 28 | — | — |
| 05-scale-500x4 | backoffice.invoice | 4 | 144.14 | 337.17 | 36 | 9 | 4 | 0/4 |
| 05-scale-500x4 | backoffice.issue_invoice | 8 | 17.76 | 1346.51 | 152 | 34 | 23 | 0/8 |
| 05-scale-500x4 | backoffice.pay_run | 8 | 987.67 | 23139.54 | 376 | 50 | 42 | 0/8 |
| 05-scale-500x4 | backoffice.issue_paychecks | 8 | 141.71 | 1268.36 | 272 | 59 | 53 | 4/8 |
| 05-scale-500x4 | run.pay_tax | 4 | 977.76 | 1171.04 | 448 | 120 | — | — |
| 05-scale-500x4 | backoffice.lock_paychecks | 8 | 315.83 | 406.68 | 176 | 24 | 19 | 0/8 |

## PostgreSQL errors in unplanted runs

These are logged operation errors, including background work, not a count of distinct bugs. See attribution above.

| Phase | Operation | SQLSTATE | Count | Operation wall ms, min–max | Call stack |
|---|---|---|---|---|---|
| 04b-scale-1000x1 | backoffice.pay_run | 57014 | 2 | 15006–15013 | `op.ts:472 < payrollCohort.ts:328 < op.ts:436` |
| 04c-scale-3000x1 | alerts.mail | 57014 | 1 | 36870–36870 | `op.ts:472 < priceInvoice.ts:128 < priceInvoice.ts:364` |
| 04c-scale-3000x1 | backoffice.invoice | 57014 | 5 | 15005–15011 | `op.ts:472 < priceInvoice.ts:128 < priceInvoice.ts:192` |
| 04c-scale-3000x1 | backoffice.pay_run | 57014 | 11 | 15005–15008 | `op.ts:472 < payrollCohort.ts:328 < op.ts:436` |
| 05-scale-500x4 | ats.approve_hours | 55P03 | 4 | 9118–9254 | `approveHours.ts:62 < op.ts:628 < op.ts:436` |
| 05-scale-500x4 | ats.approve_hours | 57014 | 2 | 15015–15017 | `paychecks.ts:202 < approveHours.ts:123 < approveHours.ts:110` |

## Quarter, chaos, scale and ACH boundary findings

### quarter-1 — PASS

42 workers, 3 legal employers, 7 clients, 2 vendors, 882 declared acts. Workweeks: 2026-10-04, 2026-10-11, 2026-10-18, 2026-10-25, 2026-11-01, 2026-11-08, 2026-11-15, 2026-11-22, 2026-11-29, 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27, 2027-01-03. Clock: shifted; 37 clock comparisons.

Comparisons: I1 ×890, I2 ×117, I3 ×100, I4 ×152, I5 ×566, I6 ×502, I7 ×4, I8 ×2167, I9 ×7, I10 ×329, I11 ×2, I12 ×615, I13 ×8.
Ceiling-only (not findings): 14; raw exact expectations and deltas: `02-quarter/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +3¢.

### seed-101 — FAIL

25 workers, 1 legal employers, 4 clients, 1 vendors, 326 declared acts. Workweeks: 2026-12-27, 2027-01-03, 2027-01-10, 2027-01-17, 2027-01-24, 2027-01-31. Clock: shifted; 15 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I8 ×629, I9 ×3, I10 ×129, I11 ×1, I12 ×307, I13 ×1.
Ceiling-only (not findings): 86; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +8¢.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I2 issued client subtotal | 1 | 123 | `"174.00"` | `"159.60"` |
| I3 sales tax and credit/reissue total | 1 | 123 | `["0.00", "174.00"]` | `["0.00", "159.60"]` |
| I8 GL A/R tie-out | 1 | 127 | `"60768.48"` | `"60754.08"` |
| I8 GL account Revenue | 1 | 127 | `"-60481.00"` | `"-60466.60"` |
| I4 A/R roll-forward | 14 | 173 | `"142978.50"` | `"142964.10"` |

| Reducer target | Occurrences | Candidates | Result |
|---|---|---|---|
| I2 issued client subtotal | 1 | 6 | `03-chaos/out/101.min.json` |
| I3 sales tax and credit/reissue total | 1 | 6 | `03-chaos/out/101-2.min.json` |
| I8 GL A/R tie-out | 1 | 6 | `03-chaos/out/101-3.min.json` |
| I8 GL account Revenue | 1 | 7 | `03-chaos/out/101-4.min.json` |
| I4 A/R roll-forward | 14 | 7 | `03-chaos/out/101-5.min.json` |

### seed-102 — FAIL

25 workers, 1 legal employers, 4 clients, 1 vendors, 326 declared acts. Workweeks: 2027-03-14, 2027-03-21, 2027-03-28, 2027-04-04, 2027-04-11, 2027-04-18. Clock: shifted; 15 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I8 ×635, I9 ×3, I10 ×114, I11 ×1, I12 ×307, I13 ×1.
Ceiling-only (not findings): 98; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +11¢.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I2 issued client subtotal | 1 | 123 | `"174.00"` | `"159.60"` |
| I3 sales tax and credit/reissue total | 1 | 123 | `["0.00", "174.00"]` | `["0.00", "159.60"]` |
| I8 GL A/R tie-out | 1 | 127 | `"60613.98"` | `"60599.58"` |
| I8 GL account Revenue | 1 | 127 | `"-60326.50"` | `"-60312.10"` |
| I4 A/R roll-forward | 14 | 173 | `"143115.00"` | `"143100.60"` |

| Reducer target | Occurrences | Candidates | Result |
|---|---|---|---|
| I2 issued client subtotal | 1 | 6 | `03-chaos/out/102.min.json` |
| I3 sales tax and credit/reissue total | 1 | 6 | `03-chaos/out/102-2.min.json` |
| I8 GL A/R tie-out | 1 | 6 | `03-chaos/out/102-3.min.json` |
| I8 GL account Revenue | 1 | 7 | `03-chaos/out/102-4.min.json` |
| I4 A/R roll-forward | 14 | 7 | `03-chaos/out/102-5.min.json` |

### seed-103 — FAIL

25 workers, 1 legal employers, 4 clients, 1 vendors, 326 declared acts. Workweeks: 2026-11-01, 2026-11-08, 2026-11-15, 2026-11-22, 2026-11-29, 2026-12-06. Clock: shifted; 15 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I8 ×633, I9 ×3, I10 ×128, I11 ×1, I12 ×307, I13 ×1.
Ceiling-only (not findings): 94; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +11¢.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I2 issued client subtotal | 1 | 123 | `"174.00"` | `"159.61"` |
| I3 sales tax and credit/reissue total | 1 | 123 | `["0.00", "174.00"]` | `["0.00", "159.61"]` |
| I8 GL A/R tie-out | 1 | 127 | `"60393.48"` | `"60379.09"` |
| I8 GL account Revenue | 1 | 127 | `"-60106.00"` | `"-60091.61"` |
| I4 A/R roll-forward | 14 | 173 | `"142744.50"` | `"142730.11"` |

| Reducer target | Occurrences | Candidates | Result |
|---|---|---|---|
| I2 issued client subtotal | 1 | 6 | `03-chaos/out/103.min.json` |
| I3 sales tax and credit/reissue total | 1 | 6 | `03-chaos/out/103-2.min.json` |
| I8 GL A/R tie-out | 1 | 6 | `03-chaos/out/103-3.min.json` |
| I8 GL account Revenue | 1 | 7 | `03-chaos/out/103-4.min.json` |
| I4 A/R roll-forward | 14 | 7 | `03-chaos/out/103-5.min.json` |

### seed-104 — FAIL

25 workers, 1 legal employers, 4 clients, 1 vendors, 320 declared acts. Workweeks: 2026-11-22, 2026-11-29, 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×543, I2 ×32, I3 ×31, I4 ×63, I5 ×292, I6 ×211, I7 ×4, I9 ×3, I10 ×129, I11 ×1, I12 ×307, I13 ×1.
Ceiling-only (not findings): 112; raw exact expectations and deltas: `03-chaos/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +8¢.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I2 issued client subtotal | 1 | 122 | `"174.00"` | `"159.60"` |
| I3 sales tax and credit/reissue total | 1 | 122 | `["0.00", "174.00"]` | `["0.00", "159.60"]` |
| I4 A/R roll-forward | 14 | 171 | `"143278.50"` | `"143264.10"` |

| Reducer target | Occurrences | Candidates | Result |
|---|---|---|---|
| I2 issued client subtotal | 1 | 10 | `03-chaos/out/104.min.json` |
| I3 sales tax and credit/reissue total | 1 | 11 | `03-chaos/out/104-2.min.json` |
| I4 A/R roll-forward | 14 | 11 | `03-chaos/out/104-3.min.json` |

### scale-500x1 — PASS

500 workers, 1 legal employers, 1 clients, 0 vendors, 505 declared acts. Workweeks: 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×2001, I2 ×1, I3 ×1, I5 ×1000, I6 ×504, I10 ×533, I12 ×501, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `04a-scale-500x1/report.json`. Blocked acts: 0.

### scale-1000x1 — FAIL

1000 workers, 1 legal employers, 2 clients, 0 vendors, 1008 declared acts. Workweeks: 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×4002, I2 ×2, I3 ×2, I5 ×2002, I6 ×1005, I10 ×1064, I12 ×1002, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `04b-scale-1000x1/report.json`. Blocked acts: 0.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I5 lock: unexpected refusal or crash (error) | 2 | 1007 | `"expected operation to complete"` | `"backoffice.pay_run: expected plan, got {\"status\":\"refused\",\"reason\":\"error\"}"` |

### scale-3000x1 — FAIL

3000 workers, 1 legal employers, 6 clients, 0 vendors, 3020 declared acts. Workweeks: 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×2001, I2 ×6, I3 ×1, I5 ×1006, I6 ×508, I10 ×3182, I12 ×501, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `04c-scale-3000x1/report.json`. Blocked acts: 0.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I2 bill: unexpected refusal or crash (error) | 5 | 3004 | `"expected operation to complete"` | `"backoffice.invoice: expected plan, got {\"status\":\"refused\",\"reason\":\"error\"}"` |
| I6 pay: unexpected refusal or crash (error) | 5 | 3005 | `"expected operation to complete"` | `"backoffice.pay_run: expected plan, got {\"status\":\"refused\",\"reason\":\"error\"}"` |
| I5 lock: unexpected refusal or crash (error) | 6 | 3015 | `"expected operation to complete"` | `"backoffice.pay_run: expected plan, got {\"status\":\"refused\",\"reason\":\"error\"}"` |

### scale-500x4 — FAIL

500 workers, 1 legal employers, 1 clients, 0 vendors, 2020 declared acts. Workweeks: 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27. Clock: real; 1 clock comparisons.

Comparisons: I1 ×4004, I2 ×4, I3 ×4, I5 ×2000, I6 ×1016, I10 ×2106, I12 ×1004, I13 ×1.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `05-scale-500x4/report.json`. Blocked acts: 0.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I10 ats.approve_hours: double response | 4 | 1511 | `["recorded", "recorded"]` | `["error", "error"]` |
| I6 approve: unexpected refusal or crash (error) | 2 | 1511 | `"expected operation to complete"` | `"ats.approve_hours: expected recorded, got {\"status\":\"refused\",\"reason\":\"error\",\"line\":\"Someone else is saving right now, so nothing was saved. Wait a moment, then try again.\"}"` |
| I2 issued client subtotal | 2 | 1512 | `"0.00"` | `"1140000.00"` |
| I3 sales tax and credit/reissue total | 2 | 1512 | `["0.00", "0.00"]` | `["0.00", "1140000.00"]` |
| I6 net billed hours or day units | 2 | 1512 | `"0"` | `"18000"` |
| I1 worker count in pay quote | 2 | 1513 | `0` | `400` |
| I6 saved check count | 2 | 1513 | `0` | `400` |
| I10 ats.approve_hours: same changeId has no second effect | 1 | 2016 | `{"word": "error", "unchanged": true}` | `{"word": "recorded", "unchanged": true}` |

## Epistemic coverage by live route

`PROVEN` is an independently checked output in these workloads, not whole-route or regulatory proof. `EXERCISED_ONLY` includes expected refusals, and asserts no broader correctness. `NOT_IMPLEMENTED` in this table means no implemented exercise proved it in the listed campaign. `FAIL` surfaces an observed comparison/refusal; see triage for attribution and cascades. Mutation jobs do not contribute to coverage.

| Route | Controls | Quarter | Chaos | 500×1 | 1000×1 | 3000×1 | 500×4 |
|---|---|---|---|---|---|---|---|
| ats/claudeOperations/ats.columns | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/claudeOperations/ats.jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/claudeOperations/ats.move | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/lanes/blob | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/lanes/document | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/lanes/twilio_verify | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.clock | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.clock_language | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.offer | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.offer_letter | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_approve | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_approve_all | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_order | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_vendor | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.punch | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.rate | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.request_deletion | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.sign_eligibility | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.submittal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.worker_credential | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.aca_people | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.add | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.add_paper | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.add_write_up | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.advert_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.apply_call_stage | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.approve_hours | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | FAIL |
| ats/operations/ats.ask_interview_time | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.backdoor_hires | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.book_and_reply | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.build_call_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.call_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.cards | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.client_replies | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.client_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.close_board | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.columns | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.company_matches | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.copy_recipients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.cv | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.delete_note | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_advert | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_call_submittal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_follow_up | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_hotlist | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_hours_question | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_recipients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.draft_runner_up | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_card | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_job | NOT_IMPLEMENTED | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_recruiter_search | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.edit_step_words | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.eeo_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.end_client_jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.end_client_leads | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.end_placement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.erase_person | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.export_i9 | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.fill | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.find | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.find_intent | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.home_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.idle_clients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.import_hours | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.injury_claims | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.job_from_call | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.jobs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.mark_attendance | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.mark_leads | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.mark_submitted | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.match_run | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.matches | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.merge | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.move | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY |
| ats/operations/ats.new_hire | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.newest | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.offer_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.offer_shift | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.open_lead_batch | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_preview | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_update | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pitch | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placement | NOT_IMPLEMENTED | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placement_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placements | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.post | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.preview_weeks | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.publish | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.publish_report_page | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.record_claim | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.record_hours | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY |
| ats/operations/ats.record_leave | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.release_hours_billing | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remind_approvers | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remind_worker | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remove | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.remove_attendance | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.report_page | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.report_rows | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.resend_booking | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.schedule | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.scorecard | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.scorecards | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.screen_answers | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.screen_shortlist | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.screens | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.send_placement_text | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.set_stages | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.share_portal | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.share_scorecard | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.skip_waiting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.start_call_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.start_screener | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.submit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.submitted_cards | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.tag | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.team_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.waiting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.workspace_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.apply | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.careers | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.request_clock_code | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.verify_clock_code | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/publics/ats.worker_link | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/event.screen | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.clock_code | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.erase | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.export | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/routes/run.match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.ask_interview_time | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.company_matches | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.cv | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.find | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.find_intent | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.offer_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/settles/ats.submit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/ach | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/kanmon | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/tax_ids | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/vertex | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) |
| backoffice/links/backoffice.pay_stubs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.save_worker_payroll | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.worker_payroll | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.worker_w4 | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/ats.fees | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/ats.wc_hours | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.adjust_sick_balance | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.commissions | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_meal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_wc | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.discard_paycheck | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_accounting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_ach | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_positive_pay | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_statement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_unemployment_response | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_i9 | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_payroll | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.export_accounting | PROVEN | PROVEN | FAIL | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.finance_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.give_back_deduction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.import_payroll_opening | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | FAIL | EXERCISED_ONLY |
| backoffice/operations/backoffice.invoice_aging | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoices | PROVEN | PROVEN | FAIL | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.issue_invoice | PROVEN | PROVEN | FAIL | PROVEN | PROVEN | PROVEN | FAIL |
| backoffice/operations/backoffice.issue_paychecks | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | FAIL |
| backoffice/operations/backoffice.issue_vendor_bills | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.kanmon_connect | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.lock_paychecks | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY |
| backoffice/operations/backoffice.mark_ach_sent | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.mark_paycheck_paid_by_check | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.pay_register | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.pay_run | PROVEN | PROVEN | PROVEN | PROVEN | FAIL | FAIL | FAIL |
| backoffice/operations/backoffice.pay_vendor_bills | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.payroll_clients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.payroll_opening_correction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.po_usage | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_invoice_credit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_payment | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_wc_correction | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.redate_paychecks | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.release_opening_week | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.report | NOT_IMPLEMENTED | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.resolve_overpayment | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.retry_ach | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.reverse_payment | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.review_pay_run_hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.review_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sales_tax | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.save_unemployment_claim | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sick_leave | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.statements | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.tax_owed | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unbilled | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.undo_ach_sent | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claim_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claims | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_notice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.vendor_bills | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.void_ach | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.void_paycheck | NOT_IMPLEMENTED | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.ach_prepare | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.pay_review | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.pay_tax | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN |
| backoffice/routes/run.tax_match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.compare_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.download_ach | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.draft_invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.draft_statement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.finance_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.import_payroll_opening | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.kanmon_connect | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.review_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/workerOnly/backoffice.match_tax_ids | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| provider/ADP filings | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) |
