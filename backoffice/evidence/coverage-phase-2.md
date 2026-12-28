# Back-office coverage, phase 2

Simulation code `1971c09d14a168303379e063d8609fb34ebabfa3`, `drip-v2` `aae37bc24d418e0d52889d942b9d48ab4c495a0c`. All commands ran in the foreground on the AWS testbox with PostgreSQL 18, one after another, from that one commit. The pushed commit is the same code with only this file added.

**MOCKED (not proven): Vertex payroll tax, ADP filings, bank settlement, Kanmon funding, email and SMS delivery.** Tax-number matching inside the opening import is also behind the test lane.

## Result

Every profile passed. No back-office row is left unrun: 45 before, 0 after. 79 of 90 are proven, 1 is a checked refusal, 9 are mocked and 1 is called but not proven.

| Command | Verdict | Exit | Wall s | Cases | Findings outside plants | Cent-up observations | Plants killed | Artifacts |
|---|---|---|---|---|---|---|---|---|
| `--self-test` | PASS | 0 | 164 | 40 | 0 | 0 | 22/22 | `/tmp/opencode/backoffice.4UiPAr` |
| `--profile guards` | PASS | 0 | 36 | 7 | 0 | 0 | — | `/tmp/opencode/backoffice.YR0QVe` |
| `--profile quarter --seed 1` | PASS | 0 | 70 | 1 | 0 | 14 | — | `/tmp/opencode/backoffice.wDJg6y` |
| `--profile quick` | PASS | 0 | 219 | 59 | 0 | 4 | — | `/tmp/opencode/backoffice.CPxVLN` |
| `--profile chaos --seed 101 --workers 25 --weeks 6` | PASS | 0 | 36 | 4 | 0 | 390 | — | `/tmp/opencode/backoffice.hG2Oar` |

A cent-up observation is the known rounding rule: the product rounds an hourly premium up to the next cent, and the exact difference is predicted, 1 to 12 cents, never an underpayment.

## Real `drip-v2` bugs

**No new one was found: 0 cents and 0 rows of difference** in 59 quick cases, the guards, the quarter and four chaos seeds. So there is no new reproducer in this folder.

The one defect known before this work is fixed upstream. A draft paycheck with an approved recovery could not be moved to another pay date ($1,400.00 before recovery against $1,392.00 after it). `drip-v2` `c443603ab2` (DRPAPP-6928) fixed it, and `backoffice.redate_paychecks` moved from FAIL to PROVEN.

## What the review corrected

- **AI review of hours is not proven.** The answer comes from our own fake, so showing it proves nothing. The suite now checks that every worker's exact hours are sent once and that one review row is saved. The operation is `EXERCISED_ONLY` and its lane `MOCKED (not proven)`.
- **Isolation is checked by rows and dollars**, not by searching text. Another workspace must get no row and $0.00 from each report, and the firm's own admin must get rows (and money, where the report has any) from the same question. A report that changes shape stops the check. Files, dead links and writes must be refused with 0 rows written.
- **Accounting and sales tax now reach the data.** Before, they stopped at `export_day_open`. `guards-reports` reads closed days on Dec 23: the firm gets its 5,272.00 of bills, the other workspace nothing. `download_accounting` notes the day on the caller's own workspace, so that press writes exactly 1 row there and the firm's workspace row stays the same.
- **Credit only for what was called.** Two checks of `pay_run` had credited `sick_leave`. A check that credits an operation its case never called now stops the run. That rule found one more: the opening review had credited `payroll_opening_correction`. That row is still proven, by the case that really calls it.
- **Commissions are worked by hand**: 237.35 and 105.49, from margin, a credit and a placement fee.
- **A returned deposit is sent again to a corrected account**: a second file of 757.50 with the new routing number, account and entry hash. The new account must first pass its $0.00 test and three banking days. If the returned check itself is locked while the account is untested, `drip-v2` sends only the test and that check must then be paid on paper.

## What the product does not do

These are limits of `drip-v2`, not failed checks. Nothing here was made to look green.

- **Pay frequency.** One schedule for the whole workspace, weekly or every two weeks. Semi-monthly pay does not exist, and one firm cannot mix frequencies. The eight-state firm (CA, NY, CO, NV, AK, PA, TX, WA) therefore runs twice, once weekly and once every two weeks, and the suite checks that semi-monthly is refused.
- **Roles.** There are two, admin and member. Recruiter, viewer and manager are job titles, not roles. The suite tests a member, and also the same account saved with each of those words as its role. Those unknown roles are refused with the general word `error`, not `not_admin`.
- **Oregon and Washington meals.** The product offers California's one-hour premium only. Neither state has the same one-hour rule, so the suite checks that none is offered. Washington case law can award 30 more minutes for a missed meal; the product has no item for it.
- **New York City and Westchester sick leave.** The product does not check these local laws, so the New York case works upstate.

## What the suite still does not cover

- A tax provider, lender, bank, AI model or mail server never answers for real. What we check is what `drip-v2` would send and how it books the answer.

## How the plants count

A plant is a real change to `drip-v2` source, made in memory. It counts as killed only if the same workload passes without it, the change was really loaded, and the named invariant reports the difference. A refused operation, a crash or a database error (such as `23505`) never counts.

Two mistakes of our own turned up on the way and were fixed without touching any expected amount in `expected.md`:

- Oregon's paid-leave exemption was saved with a 2026 date under 2027 as well, which made the product reject the whole rate table. Four controls failed until each year's row had its own date.
- The new sales tax check compared the report's "Taxable sales" with all revenue. It now compares it with the invoices of taxed clients, and "Untaxed sales" with the rest.

### Coverage, before and after

| Status | All rows before | All rows after | Back-office rows before | Back-office rows after |
|---|---|---|---|---|
| FAIL | 1 | 0 | 1 | 0 |
| PROVEN | 40 | 101 | 31 | 79 |
| EXPECTED_REFUSAL | 1 | 2 | 0 | 1 |
| EXERCISED_ONLY | 18 | 5 | 12 | 1 |
| MOCKED (not proven) | 2 | 12 | 1 | 9 |
| NOT_RUN | 170 | 112 | 45 | 0 |
| Total | 232 | 232 | 90 | 90 |

"Before" is the suite before phase 2, on its own list of 232 rows. `drip-v2` has since moved `ats.waiting` and `ats.skip_waiting` to its alerts module, so those two left the list; two mocked provider rows (bank settlement, email and SMS) joined it.

Rows that changed:

| Row | Before | After |
|---|---|---|
| `ats/lanes/document` | NOT_RUN | PROVEN |
| `ats/operations/ats.aca_people` | NOT_RUN | PROVEN |
| `ats/operations/ats.eeo_report` | NOT_RUN | PROVEN |
| `ats/operations/ats.end_placement` | NOT_RUN | PROVEN |
| `ats/operations/ats.export_i9` | NOT_RUN | PROVEN |
| `ats/operations/ats.injury_claims` | NOT_RUN | PROVEN |
| `ats/operations/ats.move` | EXERCISED_ONLY | PROVEN |
| `ats/operations/ats.new_hire` | NOT_RUN | PROVEN |
| `ats/operations/ats.placement` | EXERCISED_ONLY | PROVEN |
| `ats/operations/ats.record_claim` | NOT_RUN | PROVEN |
| `ats/operations/ats.record_leave` | NOT_RUN | PROVEN |
| `ats/operations/ats.release_hours_billing` | NOT_RUN | PROVEN |
| `ats/routes/run.export` | NOT_RUN | PROVEN |
| `backoffice/lanes/invoice` | NOT_RUN | PROVEN |
| `backoffice/lanes/kanmon` | NOT_RUN | MOCKED (not proven) |
| `backoffice/lanes/tax_ids` | NOT_RUN | MOCKED (not proven) |
| `backoffice/links/backoffice.pay_stubs` | NOT_RUN | PROVEN |
| `backoffice/links/backoffice.portal_invoice_pdf` | NOT_RUN | PROVEN |
| `backoffice/links/backoffice.portal_invoices` | NOT_RUN | PROVEN |
| `backoffice/links/backoffice.worker_payroll` | EXERCISED_ONLY | EXPECTED_REFUSAL |
| `backoffice/links/backoffice.worker_w4` | NOT_RUN | PROVEN |
| `backoffice/operations/ats.fees` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.adjust_sick_balance` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.commissions` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.compare_payroll` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.compare_payroll_opening` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.confirm_payroll_opening` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.correct_payroll_opening` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.download_accounting` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.download_ach` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.draft_invoice` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.draft_unemployment_response` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.edit_payroll` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.finance_invoices` | NOT_RUN | MOCKED (not proven) |
| `backoffice/operations/backoffice.give_back_deduction` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.hours` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.invoice` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.invoice_pdf` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.issue_vendor_bills` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.kanmon_connect` | NOT_RUN | MOCKED (not proven) |
| `backoffice/operations/backoffice.lock_paychecks` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.mark_ach_sent` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.pay_vendor_bills` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.payroll_clients` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.payroll_opening_correction` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.po_usage` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.preview_invoice_credit` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.preview_payment` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.redate_paychecks` | FAIL | PROVEN |
| `backoffice/operations/backoffice.release_opening_week` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.retry_ach` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.review_pay_run_hours` | NOT_RUN | EXERCISED_ONLY |
| `backoffice/operations/backoffice.review_payroll_opening` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.sales_tax` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.sick_leave` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.tax_owed` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.unbilled` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.undo_ach_sent` | EXERCISED_ONLY | PROVEN |
| `backoffice/operations/backoffice.unemployment_claim_list` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.unemployment_notice` | NOT_RUN | PROVEN |
| `backoffice/operations/backoffice.void_ach` | EXERCISED_ONLY | PROVEN |
| `backoffice/routes/run.pay_review` | NOT_RUN | MOCKED (not proven) |
| `backoffice/routes/run.tax_match` | NOT_RUN | PROVEN |
| `backoffice/settles/backoffice.compare_payroll` | NOT_RUN | PROVEN |
| `backoffice/settles/backoffice.download_ach` | EXERCISED_ONLY | PROVEN |
| `backoffice/settles/backoffice.draft_invoice` | NOT_RUN | PROVEN |
| `backoffice/settles/backoffice.finance_invoices` | NOT_RUN | MOCKED (not proven) |
| `backoffice/settles/backoffice.invoice_pdf` | NOT_RUN | PROVEN |
| `backoffice/settles/backoffice.kanmon_connect` | NOT_RUN | MOCKED (not proven) |
| `backoffice/settles/backoffice.review_payroll_opening` | NOT_RUN | PROVEN |
| `backoffice/workerOnly/backoffice.match_tax_ids` | NOT_RUN | MOCKED (not proven) |
| `provider/bank settlement` | not listed | MOCKED (not proven) |
| `provider/email and SMS delivery` | not listed | MOCKED (not proven) |

Back-office rows still short of PROVEN or EXPECTED_REFUSAL:

| Row | Status |
|---|---|
| `backoffice/lanes/kanmon` | MOCKED (not proven) |
| `backoffice/lanes/tax_ids` | MOCKED (not proven) |
| `backoffice/lanes/vertex` | MOCKED (not proven) |
| `backoffice/operations/backoffice.finance_invoices` | MOCKED (not proven) |
| `backoffice/operations/backoffice.kanmon_connect` | MOCKED (not proven) |
| `backoffice/operations/backoffice.review_pay_run_hours` | EXERCISED_ONLY |
| `backoffice/routes/run.pay_review` | MOCKED (not proven) |
| `backoffice/settles/backoffice.finance_invoices` | MOCKED (not proven) |
| `backoffice/settles/backoffice.kanmon_connect` | MOCKED (not proven) |
| `backoffice/workerOnly/backoffice.match_tax_ids` | MOCKED (not proven) |

### Plants

| Plant | Must be caught by | Green control | Killed |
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
| settlement_underpayment | I5 | pass | yes |
| sick_leave_accrual_drop | I6 | pass | yes |
| meal_penalty_skip | I1 | pass | yes |
| placement_fee_drop | I8 | pass | yes |
| opening_ytd_drop | I12 | pass | yes |
| give_back_drop | I5 | pass | yes |
| overpayment_resolve_drop | I5 | pass | yes |
| prenote_wait_skip | I9 | pass | yes |
| role_guard_drop | I14 | pass | yes |
