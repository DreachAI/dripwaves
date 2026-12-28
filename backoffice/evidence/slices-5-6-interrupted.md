# Slices 5–6: Back-office simulation and chaos campaign

- Simulation code: `79b77c4023e48e2a2698b2cb757a077ddfff92b3` in `DreachAI/dripwaves`.
- `drip-v2 origin/main` at campaign start: `92f499c23f1ec8555a456383fa92bcd8072b6fdf`; selected through a private mirror. The source checkout was not changed.
- AWS Testbox ran the commands in the order below; the scale ladder is one phase with three commands.
- Evidence: [`slices-5-6-raw.tar.gz`](slices-5-6-raw.tar.gz) contains the command stdout, raw Testbox logs, JSON results, workload files, and all verified shrunken replays.
- **Vertex payroll tax, ADP filings, storage and notification delivery are mocked or not exercised; they are not proven.** A green test runner does not imply a reconciled simulation.

## Campaign verdicts

| Phase | Verdict | Exit | Wall s | Jobs | Unplanted findings | Ceiling only | Blocked acts | Plants killed | Local artifacts |
|---|---|---|---|---|---|---|---|---|---|
| 01-self-test | PASS | 0 | 84 | 23 | 0 | 0 | 0 | 13/13 | `/tmp/opencode/backoffice.HyURPQ` |
| 02-quarter | HARNESS_ERROR | 2 | 21 | 1 | 0 | 0 | 0 | — | `/tmp/opencode/backoffice.7TYKY6` |
| 03-chaos | PASS | 0 | 36 | 4 | 0 | 390 | 0 | — | `/tmp/opencode/backoffice.fvQxmy` |
| 04a-scale-500x1 | PASS | 0 | 82 | 1 | 0 | 0 | 0 | — | `/tmp/opencode/backoffice.PKt6T5` |
| 04b-scale-1000x1 | FAIL | 1 | 222 | 1 | 2 | 0 | 0 | — | `/tmp/opencode/backoffice.a850RX` |
| 04c-scale-3000x1 | HARNESS_ERROR | 2 | 223 | 0 | 0 | 0 | 0 | — | `/tmp/opencode/backoffice.H8nBvj` |

## What the campaign established

- **Mutation gate:** 13/13 real in-memory mutations killed by their designated invariants, with all 10 unplanted controls green. The full JSON confirms each plant and its control have identical workloads; a runner crash is not counted as a kill.
- **Quarter:** the first complete AWS run reconciled all 14 workweeks and January close. In this full rerun the extended quarter stopped on a harness exception: the harness treated the committed invoice reply as the split preview. The committed result does not expose `parts`. The supplemental report records the rerun after switching to the persisted split keys; the failure below is preserved.
- **Chaos:** seeds 101–104 passed. The exact-rational ceiling-only counts were 86, 98, 94 and 112, respectively (390 total, +1¢ through +11¢ observed, no underpayments). There were no real invariant findings and therefore no failing reduced replay in this rerun. The first campaign's 70 concession-allocation false positives and 18 verified reductions remain in the raw archive. Real-clock seed 104 verified four invoice lock barriers and one paycheck lock barrier; its shifted siblings ran the GL comparisons.
- **Scale:** one PG18 shard, four CPUs, up to 14 GiB per case, native 15 s statement/idle and 3 s row-lock timeouts. The 500-worker, one-week control reconciled. The 1,000-worker run repeated both pre-lock `backoffice.pay_run` SQLSTATE `57014` refusals at **15,013 ms** and **15,007 ms**, on the same first parallel query group as the initial run. No OOM was observed in either completed scale job. The duplicate 3,000-worker command was stopped by us (transport exit `130`) so the requested check could run in the foreground without a competing Testbox job. The partial log is retained, memory at stop is **NOT-STATED**, and no product verdict is inferred from the interruption. The first campaign already completed the full scale ladder, including 3,000×1 and 500×4; the final commit separately reran 500×4.
- **Limits:** this tests consolidated GL and per-employer registers, not a separately filtered GL export per employer. Provider computations, filing delivery, actual bank acceptance, email/SMS delivery and production durability are not proven. The native SQL >50 flag is advisory. O(1) here describes the effect snapshot's bounded relation/connection footprint, not total cost of executing every route or instrumenting changed rows.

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
| 04a-scale-500x1 | 47298 | 586.0 | 2,412.3 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |
| 04b-scale-1000x1 | 94352 | 581.4 | 2,381.0 | 14,336.0 | low 0 high 0 max 0 oom 0 oom_kill 0 oom_group_kill 0 sock_throttled 0 |
| 04c-scale-3000x1 | NOT-STATED | NOT-STATED | NOT-STATED | NOT-STATED | NOT-STATED |

| Phase | Operation | Samples | p50 ms | p95 ms | SQL | p95 SQL | Product max SQL | Product over/total |
|---|---|---|---|---|---|---|---|---|
| 04a-scale-500x1 | ats.move | 500 | 51.42 | 56.07 | 31001 | 62 | 55 | 500/500 |
| 04a-scale-500x1 | ats.record_hours | 1000 | 9.79 | 13.09 | 11600 | 15 | 9 | 0/1000 |
| 04a-scale-500x1 | ats.approve_hours#double | 10 | 26.9 | 37.15 | 210 | 21 | — | — |
| 04a-scale-500x1 | backoffice.invoice | 1 | 193.54 | 193.54 | 9 | 9 | 4 | 0/1 |
| 04a-scale-500x1 | backoffice.issue_invoice | 2 | 17.09 | 625.39 | 40 | 34 | 23 | 0/2 |
| 04a-scale-500x1 | backoffice.pay_run | 2 | 909.78 | 22887.44 | 94 | 50 | 42 | 0/2 |
| 04a-scale-500x1 | backoffice.issue_paychecks | 2 | 73.31 | 1226.06 | 68 | 59 | 53 | 1/2 |
| 04a-scale-500x1 | run.pay_tax | 1 | 697.89 | 697.89 | 105 | 105 | — | — |
| 04a-scale-500x1 | backoffice.lock_paychecks | 2 | 242.24 | 304.69 | 44 | 24 | 19 | 0/2 |
| 04b-scale-1000x1 | ats.move | 1000 | 50.1 | 54.86 | 62002 | 62 | 55 | 1000/1000 |
| 04b-scale-1000x1 | ats.record_hours | 2000 | 11.66 | 14.94 | 23200 | 15 | 9 | 0/2000 |
| 04b-scale-1000x1 | ats.approve_hours#double | 20 | 32.06 | 43.87 | 420 | 21 | — | — |
| 04b-scale-1000x1 | backoffice.invoice | 2 | 221.02 | 12641.62 | 18 | 9 | 4 | 0/2 |
| 04b-scale-1000x1 | backoffice.issue_invoice | 4 | 19.09 | 50967.18 | 80 | 34 | 23 | 0/4 |
| 04b-scale-1000x1 | backoffice.pay_run | 4 | 14341.15 | 15012.92 | 100 | 44 | 37 | 0/4 |
| 04b-scale-1000x1 | backoffice.issue_paychecks | 4 | 110.79 | 15132.54 | 136 | 59 | 53 | 2/4 |
| 04b-scale-1000x1 | run.pay_tax | 1 | 1658.53 | 1658.53 | 153 | 153 | — | — |

## PostgreSQL errors in unplanted runs

These are logged operation errors, including background work, not a count of distinct bugs. See attribution above.

| Phase | Operation | SQLSTATE | Count | Operation wall ms, min–max | Call stack |
|---|---|---|---|---|---|
| 04b-scale-1000x1 | backoffice.pay_run | 57014 | 2 | 15007–15013 | `op.ts:472 < payrollCohort.ts:328 < op.ts:436` |

## Quarter, chaos, scale and ACH boundary findings

### quarter-1 — HARNESS

42 workers, 3 legal employers, 7 clients, 2 vendors, 911 declared acts. Workweeks: 2026-10-04, 2026-10-11, 2026-10-18, 2026-10-25, 2026-11-01, 2026-11-08, 2026-11-15, 2026-11-22, 2026-11-29, 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27, 2027-01-03. Clock: shifted; 4 clock comparisons.

Comparisons: I2 ×4, I3 ×4, I6 ×7, I10 ×20, I12 ×1, I13 ×5.
Ceiling-only (not findings): 0; raw exact expectations and deltas: `02-quarter/report.json`. Blocked acts: 0.

```text
TypeError: Cannot read properties of undefined (reading 'map')
    at Simulation.bill (/work/wiring/test/sim/sim.test.ts:888:33)
    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)
    at /work/wiring/test/sim/sim.test.ts:1666:13
    at async file:///work/node_modules/.pnpm/vitest@5.1.0_@opentelemetry+api@1.9.1_@types+node@24.19.2_happy-dom@21.0.4_vite@8.3.8_@_098cc7a14b41c01a21d69824fc12c941/node_modules/vitest/dist/chunks/run.CjdgFZiW.js:2801:20
```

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

### 02-quarter harness/transport diagnostics
```text
quarter-1: TypeError: Cannot read properties of undefined (reading 'map')
    at Simulation.bill (/work/wiring/test/sim/sim.test.ts:888:33)
    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)
    at /work/wiring/test/sim/sim.test.ts:1666:13
    at async file:///work/node_modules/.pnpm/vitest@5.1.0_@opentelemetry+api@1.9.1_@types+node@24.19.2_happy-dom@21.0.4_vite@8.3.8_@_098cc7a14b41c01a21d69824fc12c941/node_modules/vitest/dist/chunks/run.CjdgFZiW.js:2801:20
```

### 04c-scale-3000x1 harness/transport diagnostics
```text
Invalid or incomplete testbox run (transport exit 130)
```

## Epistemic coverage by live route

`PROVEN` is an independently checked output in these workloads, not whole-route or regulatory proof. `EXERCISED_ONLY` includes expected refusals, and asserts no broader correctness. `NOT_IMPLEMENTED` in this table means no implemented exercise proved it in the listed campaign. `FAIL` surfaces an observed comparison/refusal; see triage for attribution and cascades. Mutation jobs do not contribute to coverage.

| Route | Controls | Quarter | Chaos | 500×1 | 1000×1 | 3000×1 |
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
| ats/links/ats.portal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_approve | PROVEN | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_approve_all | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_order | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.portal_vendor | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/links/ats.punch | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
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
| ats/operations/ats.approve_hours | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED |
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
| ats/operations/ats.edit_job | NOT_IMPLEMENTED | EXERCISED_ONLY | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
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
| ats/operations/ats.move | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED |
| ats/operations/ats.new_hire | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.newest | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.offer_draft | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.offer_shift | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.open_lead_batch | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_preview | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_update | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.pitch | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placement_report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.placements | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.post | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.preview_weeks | NOT_IMPLEMENTED | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.publish | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.publish_report_page | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.record_claim | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.record_hours | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED |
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
| ats/operations/ats.send_placement_text | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.set_stages | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| ats/operations/ats.share_portal | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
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
| backoffice/lanes/ach | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/kanmon | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/tax_ids | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/lanes/vertex | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | NOT_IMPLEMENTED |
| backoffice/links/backoffice.pay_stubs | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.save_worker_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.worker_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/links/backoffice.worker_w4 | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/ats.fees | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/ats.wc_hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.adjust_sick_balance | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.commissions | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_meal | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_wc | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.discard_paycheck | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_accounting | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_ach | EXERCISED_ONLY | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_positive_pay | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_statement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_unemployment_response | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_i9 | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_payroll | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.export_accounting | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.finance_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.give_back_deduction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.import_payroll_opening | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice_aging | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoices | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.issue_invoice | PROVEN | PROVEN | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.issue_paychecks | PROVEN | NOT_IMPLEMENTED | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.issue_vendor_bills | EXERCISED_ONLY | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.kanmon_connect | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.lock_paychecks | EXERCISED_ONLY | NOT_IMPLEMENTED | EXERCISED_ONLY | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.mark_ach_sent | EXERCISED_ONLY | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.mark_paycheck_paid_by_check | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.pay_register | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.pay_run | PROVEN | NOT_IMPLEMENTED | PROVEN | PROVEN | FAIL | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.pay_vendor_bills | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.payroll_clients | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.payroll_opening_correction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.po_usage | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_invoice_credit | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_payment | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_wc_correction | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.redate_paychecks | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.release_opening_week | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.report | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.resolve_overpayment | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.retry_ach | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.reverse_payment | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.review_pay_run_hours | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.review_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sales_tax | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.save_unemployment_claim | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sick_leave | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.statements | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.tax_owed | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unbilled | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.undo_ach_sent | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claim_list | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claims | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_notice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.vendor_bills | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.void_ach | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.void_paycheck | NOT_IMPLEMENTED | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.ach_prepare | PROVEN | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.pay_review | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/routes/run.pay_tax | PROVEN | NOT_IMPLEMENTED | PROVEN | PROVEN | PROVEN | NOT_IMPLEMENTED |
| backoffice/routes/run.tax_match | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.compare_payroll | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.download_ach | EXERCISED_ONLY | NOT_IMPLEMENTED | EXERCISED_ONLY | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.draft_invoice | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.draft_statement | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.finance_invoices | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.import_payroll_opening | NOT_IMPLEMENTED | PROVEN | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.invoice_pdf | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.kanmon_connect | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.review_payroll_opening | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| backoffice/workerOnly/backoffice.match_tax_ids | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED | NOT_IMPLEMENTED |
| provider/ADP filings | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | MOCKED (not proven) | NOT_IMPLEMENTED |
