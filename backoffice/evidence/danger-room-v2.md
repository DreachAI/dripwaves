# Danger room v2

**MOCKED (not proven): Vertex payroll tax, ADP filings, bank settlement, Kanmon funding, email and SMS delivery.** Every tax cent here is a fixture. A bank file is checked for its format; no bank has seen one.

- drip-v2: `610ee4d81e72c54c2a1a47c8da62a37bc7f482e5`, `origin/main` when the final runs were pinned. drip-v2 was only read; planted bugs exist in memory alone.
- Simulator: every run below used one local build, stamped `ffdcfb71039733dffcdfcddf0f78d14602307f4a` in its artifacts. It was then squashed with this report into the commit you are reading. The code is the same.
- AWS Testbox, PostgreSQL 18, four shards.
- drip-v2 `origin/main` is now `97bcf96`. An outside review of the first version of this report confirmed four of its six findings there on its own. This campaign was **not** run again on it: it adds paycheck holds and paper-check printing, which the simulator has no cases for yet.

**Result: 28 of 28 planted bugs caught, quick and guards green, four real bugs in drip-v2 and two product-policy observations.** `attacks` says FAIL because of the four bugs and the first observation, and it should. `danger-room` says FAIL only because of finding 4.

## Runs

| Run | drip-v2 | Verdict | Jobs | Findings | Reruns after a PostgreSQL crash | Artifacts |
|---|---|---|---:|---:|---:|---|
| `self-test` | `610ee4d81e` | PASS | 51 | 0 | 0 | `/tmp/opencode/backoffice.0i2Z67` |
| `quick` | `610ee4d81e` | PASS | 59 | 0 | 0 | `/tmp/opencode/backoffice.djpRXj` |
| `guards` | `610ee4d81e` | PASS | 7 | 0 | 0 | `/tmp/opencode/backoffice.CVjuI4` |
| `attacks` | `610ee4d81e` | FAIL | 33 | 15 | 0 | `/tmp/opencode/backoffice.gy8eEt` |
| `danger-room` | `610ee4d81e` | FAIL | 8 | 2 | 0 | `/tmp/opencode/backoffice.ffQLWX` |

## REAL DRIP-V2 FINDINGS

None of these is a planted bug. Each file below, and the credit-tax files further down, was replayed alone on the same commit and failed the same way:
`./backoffice/run.sh --custom-workload backoffice/evidence/danger-room-v2/<file>`. Severity is my judgment, not a product decision.

### 1. A week corrected downwards is credited to the wrong invoice (high)

- **Setup:** two unpaid invoices of $1,000.00. The second week falls from 40 h to 16 h, $600.00 less. Nobody touches the first.
- **Expected:** the first invoice still has $1,000.00 open.
- **Actual:** the invoice list, aging, overdue alert and payment sheet all say **$400.00**. The corrected week still shows its old $1,000.00. The client's total, $1,400.00, is right.
- **Effect:** the reminder asks the client for too little on the correct invoice and too much on the corrected one. A client who pays the correct $1,000.00 invoice in full is refused: "Payment exceeds what is owed on the chosen invoices."
- **Where:** `backoffice/store/openInvoice.ts:49-52`. A negative invoice is only tied to its source if its data names one. `backoffice/invoiceQuote.ts:690-728` issues an hours correction without `originalInvoiceId`, so `company_owed` (`openInvoice.ts:89-97`) spends it on the oldest due invoice.
- **Repro:** `1-correction-on-wrong-invoice.min.json` (attack 25)

### 2. Taxes owed forgets a check voided in a later quarter (high; the pay register half was fixed today)

- **Setup:** an $800.00 check is paid in Q4 and voided on 2027-01-04. All reports are then read for Q4.
- **Expected:** the ledger, pay register and taxes owed agree about Q4.
- **Actual:** the ledger and the register keep the check in Q4 and take it back in January. Taxes owed says **$0.00** for Q4 where the ledger says **$51.18**. The tax amounts are mocked; the disagreement is not.
- **History:** on `b9bcb4e` the register was wrong too, $0.00 gross and net against $800.00 and $757.50 in the ledger. drip-v2 #12713 (DRPAPP-6931) fixed that while this campaign ran, and the same attack confirms it.
- **Where:** `backoffice/store/payrollAccounting.ts:198`. `savedTaxes` drops a voided check from its quarter, whatever day it was voided on.
- **Repro:** `2-void-next-quarter-tax-owed.min.json` (attack 17)

### 3. The same hours are billed at two different prices, decided by a random ID (medium)

- **Setup:** eight clients each buy the same week from a worker with two jobs there, 39 h at $35.00 and 8 h at $52.00, both worked on the last day, no clock times.
- **Expected:** eight equal invoices.
- **Actual:** some are **$1,903.50** and some **$1,937.50**, $34.00 apart.
- **Where:** `ats/contract/hoursSplit.ts:183-191`. When there are no punches the jobs are ordered by `applicationId`, whose last bits are random. That order decides which job's rate carries the overtime. Hours on different days are not affected.
- **Repro:** `3-same-day-overtime.min.json` (attack 23). The IDs are drawn fresh each run, so about 1 run in 128 shows eight equal prices by luck

### 4. The pay run shows no overtime for a week with a mid-week move or rate change (low, pay is right)

- **Setup:** 45 h at $20.00 with a move from PA to OH on Thursday.
- **Expected:** 40 h regular and 5 h overtime.
- **Actual:** **45 h regular and 0 h overtime**. Gross is right at $950.00, because the extra half is paid on a separate line.
- **Where:** `backoffice/contract/pay.ts:1042` `payHours` does not count the hours of that separate premium line.
- **Repro:** `5-moved-week-hours.min.json` (attack 26, and seeds 6 and 8), and `swarm-2-moved-week.min.json` from the swarm. The shrinker stopped before that file was minimal and left a bill whose hours it had already cut, which failed on its own. I removed that act and three others by hand; the file now fails only on the hours

## Product-policy observations

The first version of this report counted these two as bugs 4 and 6. A review showed that drip-v2 does both on purpose, so they are choices for the product owner, not proven bugs.

### A. Credit tax is rounded by line, the invoice's tax by invoice

- **Setup:** 40 h and 42 h at $50.00 plus 6%. A $50.00 credit.
- **The books:** 6% of $50.00 is $3.00, so the memo is −$53.00. They round once for each invoice, as drip-v2 does when it issues one.
- **drip-v2:** **−$53.01**. At 7.25% the first campaign's swarm also saw −$53.62 against −$53.63. `backoffice/invoicePart.ts:445` rounds the tax of each line's share, and drip-v2's own test (`backoffice/test/invoiceCredit.unit.test.ts:48`) asks for rounding "on the frozen line".
- **Effect:** a cent, either way, on a partial credit of an invoice with several taxed lines. Crediting the whole invoice still returns exactly the whole tax.
- **Kept red:** the expected amount has not changed. Attack 24 still fails, and the cent now shows in every later balance as well.
- **Repro:** `4-credit-tax-cents.min.json` (attack 24), and `swarm-1-credit-tax.min.json` as the first campaign's swarm shrank it

### B. An issued invoice stops showing seller details after the firm's tax number changes

- **What happens:** once the firm's FEIN no longer matches the invoice, the client's page shows no remittance text and no billing contact. Money and tax stay frozen.
- **Why it is not a bug:** drip-v2's own test (`backoffice/test/money.unit.test.ts:3804-3809`) requires the fallback seller details to be hidden on a mismatch. The attack was also unfair: it added the remittance text after the invoice was issued and then expected the invoice to have kept it.
- **Open question:** should an invoice keep a copy of the seller as it was on the day of issue?
- **Now:** attack 5 no longer checks seller details. It still checks that money and tax survive the change, and passes. The old reproducer is deleted.

### Also seen, not counted as bugs

- `backoffice.redate_paychecks` answers a repeated press with "redated" and an **empty** list of paychecks (`backoffice/ops/redatePaychecks.ts`, `answer`). The check is made once and is right. A caller that lost the first answer cannot learn the new ID from the second.
- A check that takes money back and is handed over after its quarter is refused with "An overpayment being recovered on this paycheck changed." Nothing changed except the quarter. The confirmation works.
- Overtime rates are rounded up to a whole cent, so pay is sometimes a few cents above the exact rule and never below. Listed as `ceiling_only`.

## What changed after the review

- **Books stay independent.** A wrong credit tax is no longer copied into the expected totals.
- **Bank files** are compared by exact transaction code (22, 32, 23, 33) and entry class (PPD). A COR entry without its 98 notice breaks rule N27. New unit tests cover both.
- **Recorded branches** hold only what the crew did. No recorded branch has a generated ID in it, and the whole recorded run of seed 5, with its three branches, was replayed and passed.
- **The last look** goes through every client-week in the main run and in every branch. Before, a branch looked at the newest 12 client-weeks only.
- **A missing paycheck** is now a finding, not a crash. Checked once by dropping a saved paycheck on purpose.

The wider last look and the changed swarm first failed in five of the eight seeds, on four causes besides finding 4. All four were mistakes in the simulator, not in drip-v2, and were fixed there:

1. It looked for open overpayments before the pay date of a check that was still paying one back. It now waits for that day. The old limit of 12 had hidden this.
2. It paid into a new account over New Year before Nacha's three banking days were over, and then tried to resend a returned deposit in the next quarter.
3. It asked to take money back from later pay in another quarter.
4. It read only the first page of the invoice list.

The rules behind 1 to 3 were read from drip-v2 and are listed in [`expected.md`](../expected.md). No expected amount was changed for them.

## What this does not prove

- The danger room never compared vendor bills (I7), certified payroll (I11) or roles (I14): 0 comparisons. `quick`, `guards` and the older cases do.
- `refund_of_unused_credit` was never reached by the swarm: 0 hits. It is not one of the eight mandatory situations. Attack 11 covers it.
- The swarm does not pay, credit or write off single invoices of a client whose bill was corrected downwards until that account is settled, because finding 1 makes each balance unpredictable. So it cannot find a second bug hiding behind that one.
- The swarm now puts the two jobs of its two-job worker on different days, because finding 3 makes the price random. Attack 23 keeps testing that case.
- The swarm credits a taxed client only when the week is a single invoice line, where both roundings agree. Otherwise observation A would put every later total of that client a cent off. So taxed credits over several lines are tested by the attacks and not by the swarm.
- Several first failures were mistakes in the simulator's own books, not in drip-v2. They were fixed by reading drip-v2's rules, so on those rules the two are not independent. Each is listed in [`expected.md`](../expected.md), "Rules the books follow". The two that matter most: sales tax is now rounded once per invoice, and the 12-cent limit on overtime round-ups is gone. In these runs the largest round-up was 15 cents.
- In earlier runs a PostgreSQL process crashed twice (signals 6 and 11). The likely cause is the fake-clock library, but that is not proven. A crashed run is now repeated once and listed. The final runs had **0** crashes.
- A bank file is compared with the fixture's exact transaction code and entry class. The fixtures only have PPD credits, so other classes are covered by the rule tests, not by a drip-v2 file.
- Reproducers marked "bounded" are smaller, but not the smallest possible.

## Planted bugs


| Plant | Invariant | Control | Killed |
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
| nacha_entry_hash | I9 | pass | yes |
| credit_preview_drift | I10 | pass | yes |
| credit_cap_bypass | I3 | pass | yes |
| writeoff_aging_leak | I4 | pass | yes |
| gl_employer_bleed | I8 | pass | yes |
| repaid_hours_baseline | I5 | pass | yes |

28/28

## Attacks

The 22 briefed attacks are 29 cases. 23 to 26 were added for what the swarm or a first run showed.

| Case | Presses | Comparisons | Result | First of each finding |
|---|---:|---:|---|---|
| attack-01-correct-paid | 12 | 68 | pass | — |
| attack-02-correct-credited | 7 | 46 | pass | — |
| attack-03-writeoff-reads | 10 | 64 | pass | — |
| attack-04-writeoff-race | 12 | 58 | pass | — |
| attack-05-frozen-tax | 8 | 50 | pass | — |
| attack-06-every-surface | 8 | 111 | pass | — |
| attack-07-credit-cap | 12 | 56 | pass | — |
| attack-08-credit-injection | 8 | 47 | pass | — |
| attack-09-revised-after-credit | 9 | 45 | pass | — |
| attack-10-credit-rounding | 7 | 49 | pass | — |
| attack-11-refund-room | 15 | 60 | pass | — |
| attack-12-float-trap | 8 | 78 | pass | — |
| attack-13-payment-replay | 6 | 60 | pass | — |
| attack-14-undo-one-of-two | 9 | 80 | pass | — |
| attack-15-credit-in-flight | 8 | 41 | pass | — |
| attack-16-split-return | 10 | 51 | pass | — |
| attack-17-void-parity | 7 | 45 | pass | — |
| attack-17-void-next-quarter | 7 | 44 | fail | I12 voided paycheck: tax owed equals payroll tax in the ledger (tax mocked) ×1: expected `"51.18"`, got `"0.00"` |
| attack-18-void-give-back | 14 | 44 | pass | — |
| attack-18-cancel-then-void | 13 | 65 | pass | — |
| attack-19-opening-twice | 15 | 49 | pass | — |
| attack-20-wage-base | 8 | 44 | pass | — |
| attack-20-ca-flat-bonus | 4 | 18 | pass | — |
| attack-20-ca-production-bonus | 4 | 18 | pass | — |
| attack-21-zero-baseline | 17 | 72 | pass | — |
| attack-21-redate-year | 15 | 49 | pass | — |
| attack-23-same-day-overtime | 18 | 20 | fail | I2 the same week costs every client the same ×1: expected `["1937.50"]`, got `["1903.50", "1937.50"]` |
| attack-25-correction-stays-put | 11 | 38 | fail | I4 surface: issued invoice list ×1: expected `{"total": "1000.00", "open": "1000.00", "word": "Open"}`, got `{"total": "1000.00", "open": "400.00", "word": "Open"}`; I4 surface: invoice aging ×1: expected `"1000.00"`, got `"400.00"`; I4 surface: overdue alert ×1: expected `"1000.00"`, got `"400.00"`; I4 surface: payment sheet ×1: expected `"1000.00"`, got `"400.00"`; I4 receipt: unexpected refusal or crash ×1: expected `"expected operation to complete"`, got `"backoffice.issue_invoice: expected issued, got {\"status\":\"refused\",\"reason\":\"invalid_input\",\"line\":\"Payment exceeds what is owed on the chosen invoices.\"}"` |
| attack-26-moved-week-hours | 6 | 19 | fail | I1 regular/OT hours: pat ×1: expected `["40", "5"]`, got `["45", "0"]` |
| attack-24-credit-tax-cents | 6 | 26 | fail | I3 partial credit memo total ×1: expected `"-53.00"`, got `"-53.01"`; I4 A/R roll-forward ×2: expected `"4346.00"`, got `"4345.99"`; I4 surface: issued invoice list ×1: expected `{"total": "4399.00", "open": "4346.00", "word": "Open"}`, got `{"total": "4399.00", "open": "4345.99", "word": "Open"}`; I4 surface: invoice aging ×1: expected `"4346.00"`, got `"4345.99"`; I4 surface: overdue alert ×1: expected `"4346.00"`, got `"4345.99"`; I4 surface: payment sheet ×1: expected `"4346.00"`, got `"4345.99"` |
| attack-22-preview-parity | 10 | 66 | pass | — |
| attack-22-one-claim | 11 | 75 | pass | — |
| attack-22-employer-books | 9 | 60 | pass | — |

## Danger room seeds

Presses do not include those inside the three branches of each seed.

| Case | Presses | Comparisons | Result | First of each finding |
|---|---:|---:|---|---|
| swarm-1-13w | 774 | 5502 | pass | — |
| swarm-2-13w | 831 | 5888 | pass | — |
| swarm-3-13w | 860 | 5936 | pass | — |
| swarm-4-13w | 779 | 5536 | pass | — |
| swarm-5-13w | 763 | 5719 | pass | — |
| swarm-6-13w | 789 | 5584 | fail | I1 regular/OT hours: ada ×1: expected `["40", "5"]`, got `["45", "0"]` |
| swarm-7-26w | 1618 | 12168 | pass | — |
| swarm-8-52w | 3035 | 27927 | fail | I1 regular/OT hours: ada ×1: expected `["40", "5"]`, got `["45", "0"]` |

## ALWAYS

| Invariant | Comparisons | Failed |
|---|---:|---:|
| I1 gross pay equals the exact wage rule | 7029 | 2 |
| I2 an invoice equals its approved hours and fees | 2514 | 0 |
| I3 tax and credits never pass the invoice | 1353 | 0 |
| I4 what a client owes agrees on every screen | 3971 | 0 |
| I5 net pay equals gross less what the books hold back | 7131 | 0 |
| I6 approved, paid and billed hours agree | 7035 | 0 |
| I7 a vendor is owed only what its terms say | 0 | 0 |
| I8 the ledger adds up to zero, in total and per legal employer | 31791 | 0 |
| I9 a bank file is valid and pays the right accounts | 1529 | 0 |
| I10 one press has one effect, and a refused press has none | 8825 | 0 |
| I11 certified payroll agrees with the paycheck | 0 | 0 |
| I12 every report puts money in the right period | 3050 | 0 |
| I13 every capability is accounted for | 32 | 0 |
| I14 nobody without the role gets in | 0 | 0 |

## SOMETIMES

| Situation | Hits | Seeds that reached it |
|---|---:|---:|
| sequential_partial_credits | 80 | 8/8 |
| payment_reversal_reopens_invoice | 45 | 8/8 |
| ach_return_and_reissue | 10 | 6/8 |
| hours_zero_baseline_and_re_revision | 22 | 7/8 |
| preview_vs_commit_parity | 72 | 8/8 |
| idempotency_replay_and_conflict | 53 | 7/8 |
| liveness_drained_after_chaos | 32 | 8/8 |
| year_boundary_redate_or_rollover | 12 | 8/8 |
| lost_answer_retried | 1505 | 8/8 |
| stale_press_refused | 289 | 7/8 |
| lock_against_discard_race | 72 | 7/8 |
| branch_from_checkpoint | 8 | 8/8 |
| short_check_across_three_invoices | 42 | 7/8 |
| write_off_after_partial_payment | 49 | 8/8 |
| corrected_bank_retry | 4 | 4/8 |
| backdated_start | 8 | 8/8 |
| state_transfer | 7 | 6/8 |
| termination | 5 | 5/8 |
| void_and_reissue | 47 | 8/8 |
| approval_after_cutoff | 109 | 8/8 |
| refund_of_unused_credit | 0 | 0/8 |
| bank_test_before_money | 5 | 5/8 |
