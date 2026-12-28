# Expected results, worked by hand

Written before the first run. Never change a number to match output: a mismatch is a finding.
Not reviewed by a payroll expert. **Vertex payroll tax: MOCKED (not proven). ADP filings: MOCKED (not proven).**

**Case 1, and the receipts of case 8.** One hourly W-2 worker in Pennsylvania, one employer, one client. Five days of 9 hours worked, meal breaks excluded: 45 hours. No other pay.

| What | Arithmetic | Cents |
|---|---|---:|
| Regular pay | 40 × $30.00 | 120000 |
| Overtime pay | 5 × 1.5 × $30.00 | 22500 |
| **Gross pay** | $1,200.00 + $225.00 | **142500** |
| Regular bill | 40 × $45.00 | 180000 |
| Overtime bill | 5 × $67.50 | 33750 |
| **Invoice** | $1,800.00 + $337.50 | **213750** |
| **Owed after a $1,000.00 receipt** | $2,137.50 − $1,000.00 | **113750** |
| Owed after reversing that receipt | $1,137.50 + $1,000.00 | 213750 |

- Overtime after 40 hours in a workweek at 1.5 times the regular rate: [U.S. DOL fact sheet 23](https://www.dol.gov/agencies/whd/fact-sheets/23-flsa-overtime-pay), read 2026-12-26. The bill rates are the made-up client contract, not wage law.
- **Replays.** Sending any press again changes nothing: one paycheck, one invoice, one receipt.
- **Accounting export.** Covers the invoice day through the receipt day. Each entry balances. Invoice: receivable debit and revenue credit of $1,800.00 and of $337.50. Receipt, one day later: cash debit and receivable credit of $1,000.00. Receivable is left at $2,137.50 − $1,000.00 = $1,137.50, the amount owed.
- **Tax retry.** The tax provider answers "busy, retry after 1800 seconds" ([RFC 9110, 10.2.3](https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3)). Calls made so far: 1 at once, 1 after 29 minutes, 2 after 30 minutes, 2 a day later. The check is pending until the second call and taxed after it.
- **Reversal (`receipt-reversal`).** The original receipt and its allocation stay in the books; the undo adds −$1,000.00 to each. A/R comes back to $2,137.50 and client cash returns to $0.00. The current native operation is a `backoffice.issue_invoice` press with `paymentId`, not a negative receipt and not the payroll return operation. Checked against the input contract on 2026-12-28.

## Cases 2 to 7 and 9

W-2 hourly nonexempt unless said, workweek starting Monday, pay rounded to the cent once, at the end. Bills are the made-up client contract, not wage law: overtime at 1.5 and double time at 2 times the bill rate.

| # | Week | Pay arithmetic | Gross | Invoice |
|---|---|---|---:|---:|
| 2 | CA, 10, 8, 8, 8, 8 h, $40, bill $60 | 40×40 + 2×60 (over 8 in a day) | 1720.00 | 40×60 + 2×90 = 2580.00 |
| 3 | CA, one 13 h day, $20, bill $30 | 8×20 + 4×30 + 1×40 (over 12) | 320.00 | 8×30 + 4×45 + 1×60 = 480.00 |
| 4 | PA, one employer, two clients. A: Mon-Thu 8, 8, 8, 1 h, $20, bill $30. B: Thu-Sat 7, 8, 5 h, $30, bill $45 | 25×20 + 20×30 = 1100; 1100/45 = 24.4444; + half of that × 5 | 1161.11 | neither client's own hours pass 40. A 25×30 = 750.00; B 20×45 = 900.00 |
| 5 | PA, 9 h × 5, $20, bill $30, $100 nondiscretionary bonus, not billed | 45×20 + 100 = 1000; 1000/45 = 22.2222; + half of that × 5 | 1055.56 | 40×30 + 5×45 = 1425.00 |
| 6 | PA, 8 h × 5, $25, paid; then Saturday 4 h added and approved | first check 40×25 = 1000.00, unchanged; then 4×37.50 | 150.00, second check | not asserted |
| 7 | 1099 contractor, 45 h, $50 | 45×50, no overtime, no withholding, no W-2 tax call | 2250.00 | not asserted |
| 9 | CA, 6 h × 6 days, then 9 h on the seventh, $20, bill $30 | 36×20 + 8×30 + 1×40 (seventh day: 1.5 for the first 8, then 2) | 1000.00 | 36×30 + 8×45 + 1×60 = 1500.00 |

- **Every case.** Approved hours equal paid hours, and billed hours where an invoice is given. Every press sent twice changes nothing.
- **Corrected 2026-12-26.** Case 4 said B 15×45 + 5×67.50 = 1012.50 until this date. That wrongly assumed the contract bills a client for overtime that exists only because the worker also worked for another client. The firm absorbs it, and each client pays overtime only on its own hours: Michael's decision of 2026-11-27 in Linear DRPAPP-4227 (asked about California) and DRPAPP-3573 (the 40 hour week in general). The [American Staffing Association model contract](https://americanstaffing.net/wp-content/uploads/2016/03/asa-model-staffing-agreement-aca-new-update.docx), paragraph 4, agrees: premium rates only when the work for that client, "viewed by itself, would legally require premium pay".
- **Federal**, read 2026-12-26: [29 CFR 778.107](https://www.ecfr.gov/current/title-29/section-778.107) (1.5 times the regular rate), [778.115](https://www.ecfr.gov/current/title-29/section-778.115) (two rates: weighted average), [778.208](https://www.ecfr.gov/current/title-29/section-778.208) and [778.209](https://www.ecfr.gov/current/title-29/section-778.209) (a bonus joins the week's earnings before dividing by hours).
- **California**, read 2026-12-26: [Labor Commissioner's overtime FAQ](https://www.dir.ca.gov/dlse/FAQ_Overtime.htm) (over 8 and 12 hours, seventh day), stating Labor Code 510, whose own page refused our reader; [meal period FAQ](https://www.dir.ca.gov/dlse/FAQ_MealPeriods.htm) (Labor Code 512). A 30 minute meal starts after 4 hours of work, and on the 13 hour day a second after 8, so no meal premium is owed.

## Additional declarative fixtures

| Case | Hand-worked results (USD unless noted) | Basis, 2026-12-28 |
|---|---|---|
| 9a | 40 × ($20 + $5) = **1,000.00** paid; 40 × ($45 + $5) = **2,000.00** billed. A later $2 job default does not reprice historical placement terms. | [29 CFR 778.109](https://www.ecfr.gov/current/title-29/section-778.109); fixture placement agreement |
| 9b | 40 × ($20 + $2) = **880.00** paid; 40 × ($45 + $2) = **1,880.00** billed. A later $5 default does not apply retroactively. | Same |
| 9c | Save the 40 hours before changing the job default; the control remains **1,000.00 / 2,000.00**. | Same |
| pa-oh | 8 PA and 8 OH hours at $50 on either side of a dated site move. Two $400.00 state-attributed lines, two journals, total AR debit and revenue credit each **800.00**. | Fixture site dates and client contract; accrual double-entry |
| sales-credit | 25 × $40 = 1,000.00; employee cost 25 × $28 = 700.00; 6% × 300.00 = **18.00** tax. A $150 concession reverses **2.70** tax, totaling **−152.70**. At 24 hours the corrected bill is **977.28** including 17.28 tax; the remaining 865.30 is reversed and the net reissue is **111.98**. | [61 Pa. Code § 60.4](https://www.pacodeandbulletin.gov/Display/pacode?file=/secure/pacode/data/061/chapter60/s60.4.html); proportionate credit of the frozen service fee |
| noncash | 40 × $125 = **5,000.00** AR. $4,800.00 in cash, $150.00 MSP fee and $50.00 bad debt clear it; only $4,800.00 posts to Cash. | Fixture remittance and accrual double-entry |
| vendor | 40 × $40 = **1,600.00** AP. $3,850.00 cash and $150.00 MSP fee clear $4,000.00 AR; the date is Dec 23 + 7 = **Dec 30**. Undo withdraws the cash trigger and clears the due date. | Fixture pay-when-paid term; no cash starts no clock |
| deduction | 40 × $20 = **800.00** gross. With $42.50 mock withholding and a $55.00 lifetime cap against a $100.00 installment, net is **702.50**. | Fixture deduction and explicitly mocked tax |
| ach | 40 × $20 − $42.50 anchored mock tax = **757.50**; split **557.50 / 200.00**; Saturday Dec 26 is not a banking day and Friday is Christmas, so **Dec 24**. A return of the second entry reverses exactly **200.00**, not the whole deposit. | [Federal Reserve holiday schedule](https://www.frbservices.org/about/holiday-schedules); [Nacha ACH file details](https://achdevguide.nacha.org/ach-file-details) |
| wh347 | Daily straight hours 8/8/8/8/8/0/0, overtime 0/0/0/0/0/2/0. $800.00 straight + $60.00 premium-rated wages = **860.00** gross, **817.50** after the mock withholding. | [DOL WH-347 instructions](https://www.dol.gov/agencies/whd/forms/wh347) |
| year-end | Two $800.00 checks from December work pay Dec 22 and Jan 4. The Q4 2026 register and 2027 register each contain **800.00** gross and **757.50** net, not $1,600.00 for 2026. | Check-date fixture; [IRS Form 941 instructions](https://www.irs.gov/instructions/i941) |
| void-reissue | Initial **800.00 / 757.50** gross/net, void **−800.00 / −757.50**, then one equal replacement; the net paid hours remain 40. | Fixture wage, mock tax, accrual double-entry |
| dated-rate | Mon–Tue 16 h at $20 / $30. Wed–Fri 24 h at $24 / $36. **896.00** gross, **1,344.00** invoice. | Fixture placement agreement, effective Dec 16 |
| rate-chain | Original **1,200.00** bill, then **144.00** net reissue; corrected gross **896.00**. A second Wednesday rate gives the next week **1,056.00** gross / **1,584.00** bill (16 h at 24/36 + 24 h at 28/42). | Fixture signed rates, each effective Wednesday |
| unapplied | $1,200.00 invoice, $1,350.00 unapplied receipt and $75.00 refund: **1,275.00** unapplied cash, **−75.00** net AR, invoice still open for $1,200.00. | Fixture cash movements and accrual double-entry |
| day-rate | Five $300 days of 10 hours: $1,500.00 straight plus 10 × ($1,500/50)/2 = **1,650.00**. Bill five days at $450 = **2,250.00**. | [29 CFR 778.112](https://www.ecfr.gov/current/title-29/section-778.112) and day-billing agreement |
| fixed-week | $1,000.00 covers 40 hours; 10 extra at ($1,000/40) × 1.5 give **1,375.00**. Bill five days, **2,250.00**. | [29 CFR 778.113](https://www.ecfr.gov/current/title-29/section-778.113), salary for 40 specified hours |
| biweekly | First week 45 hours at $20 = $950.00; second week 35 hours at $20 = $700.00. One 80-hour check totaling **1,650.00**, never $1,600.00 from averaging the weeks. | [29 CFR 778.104](https://www.ecfr.gov/current/title-29/section-778.104) |
| negative-net | One hour × $20.00 less fixed $42.50 mock tax would be **−22.50**. Leave the draft unpayable, never issue a negative deposit. | Mock fixture, not production tax |
| recovery | A paid 40-hour $800.00 week corrects to 36 hours / $720.00, leaving **$80.00** overpaid. Do not issue a second check. An authorized $60.00 installment leaves $20.00 uncollected. On the next 40-hour week, $800.00 gross earnings less $60.00 recovery and $42.50 mock tax leave **$697.50** net without reducing hours. | Fixture decision; [29 CFR 531.35](https://www.ecfr.gov/current/title-29/section-531.35) for the scenario's minimum-wage floor |
| dst-week | 01:00 EST to 04:00 EDT is two elapsed hours; Sunday 20:15–22:15 EDT is also two hours even though it is Monday UTC. Sunday gets all four hours: **120.00** gross, **180.00** bill. | [NIST U.S. daylight saving time](https://www.nist.gov/pml/time-and-frequency-division/popular-links/daylight-saving-time-dst) |
| state-rules | AK: 40 h at $20 and 2 OT → **860.00** gross / **1,290.00** bill. CO: 36 h at $20 and 3 OT → **810.00 / 1,215.00**. NV: 44 h at $16, ten daily OT hours (more than four weekly OT hours) → **784.00 / 1,470.00**. KY: 36 h at $20 and six on the seventh day → **900.00 / 1,350.00**. | State overtime references below |
| race | 40 × $20 = **800.00** gross; 40 × $30 = **1,200.00** A/R. Approval, issue and pay are double-pressed at the real clock; a stale edit may not replace 40 hours with 45. | Fixture rates and one change key / one commit |
| quarter bonus (seed 1) | Two weeks at $21 and 50 hours each. The $200 nondiscretionary bonus is paid on the second week but adds $100/50 to each week's regular rate. Each week earns $1,050 straight + $115 premium, and the bonus is posted once: **$2,530.00** on the biweekly check. | [29 CFR 778.209](https://www.ecfr.gov/current/title-29/section-778.209) |
| quarter CA meal (seed 1) | Eight worked hours at $24 with no meal + one confirmed hour at $24 = **$216.00** in that workweek, still only eight worked hours. | California meal-period FAQ above |
| quarter recovery (seed 1) | Three $28 corrections to already paid work. Payroll takes at most $20 of the first debt per check; the second is recorded as outside cash, not a change to taxable wages; the third is waived. | Fixture rate and recorded recovery choices |
| quarter tax hold (seed 1) | Two half-hours at $25 total **$25.00**. Mock withholding of $42.50 would overdraw the check; leave it unpayable, then discard it. | Mock fixture, not production tax |
| quarter retrospective rate | After the invoice is issued, a revised rate starts on the first week's Wednesday. At 24 eligible hours, $62 instead of $60 adds **$48.00** to the trade invoice and leaves gross pay unchanged. | Dated fixture placement agreement |
| quarter client statement | Two $4,000.00 invoices less $4,022.72 in cash leave **$3,977.28** due. The real saved draft attaches just the one open invoice; outbound delivery is not tested. | Fixture client A/R and oldest-first remittance |
| chaos scoped reissue | On the corrected OH line, three additional hours at $53 add **$159.00** and only that line's **$15.00** concession is reversed. Other workers' unchanged lines are not reversed. | Fixture split by document line; not a tolerance |

The seeded schedule includes federal rates and state thresholds: [AK Stat. 23.10.060](https://www.akleg.gov/basis/statutes.asp#23.10.060),
[Colorado COMPS orders](https://cdle.colorado.gov/dlss/comps-order), [Nevada NRS 608.018](https://www.leg.state.nv.us/nrs/nrs-608.html#NRS608Sec018),
and [KRS 337.050](https://apps.legislature.ky.gov/law/statutes/statute.aspx?id=32049),
references recorded 2026-12-28. The generated contract applies its 1×, 1.5× and 2× charge to the shift-inclusive
hourly rate; a flat fee for shift hours would be a different contract. These are bounded fixture models, not
an audit of every statutory exception.

Run from the `dripwaves` checkout:

```sh
./backoffice/run.sh --self-test
./backoffice/run.sh --profile quick
./backoffice/run.sh --profile quarter --seed 1
./backoffice/run.sh --profile chaos --seed 101 --workers 25 --weeks 6
./backoffice/run.sh --profile scale --workers 3000 --weeks 1
./backoffice/run.sh --case ach-limit
./backoffice/run.sh --custom-workload /path/to/out/1.min.json
```

`--case 9a` selects one case. `--ref` pins an ancestor of live `drip-v2 origin/main`;
the latter is fetched into a disposable Git mirror, never into the source checkout.
Each run prints its local artifact directory. `report.json` holds findings, comparison counts, per-operation latency/SQL counts,
the reference SHA, coverage, memory peaks, and the product's SQL-budget flags. `report.md` is the readable verdict.
`workload.json` contains the complete set and `out/seed-N.json` contains a single replayable workload. The reducer
prioritizes failures outside gross pricing, tries candidates against fresh PostgreSQL/Node processes, and saves
verified smaller `out/N.min.json` (and numbered siblings). It reports unmatched or budget-limited groups and
retains the original replay. `SIM_SHRINK_ATTEMPTS` is a per-seed fresh-candidate budget (default 32); groups can
reuse a candidate already verified against a fresh database.

`ceiling_only` is not a pass band: the oracle retains the unrounded rational, and the posted amount must match
the independently calculated cent-up hourly premium and exceed the exact rounded amount by 1–12 cents.
Underpayments, bigger or unexplained deltas, and failures of other invariants remain findings.

Quarter uses one roster, 14 workweeks and a January close in one financial database. Scale uses one unshifted
PG18 shard, 500 workers per client at most, and real transaction limits. Chaos runs four seeds in fresh shards;
one uses the real clock and waits on PostgreSQL lock contention at `World.midway`, not elapsed sleeps. Clock
offsets disable only PG session timeouts for the shifted shards. The write fingerprint tallies committed,
changed rows, not table contents; it does not claim to detect outside services or unlogged side effects.

`NOT_RUN` means no evidence; `EXERCISED_ONLY` never asserts financial correctness. An unknown capability,
invalid workload, invalid clock, missing result or lost runner is a harness error, not a green test. Vertex
calculations, ADP submissions and remote storage/notification delivery are not proven. The quarter changes
the fixture SUTA rate from 3.1% to 2.4% on January 1 and checks which rate and prior-year totals reach the
mocked provider; this is not a claim about the provider's tax computation.
The ACH limit case starts with established bank accounts, locks 36 real same-day direct-deposit batches, checks
that the 37th cannot change the books as ACH, then locks and pays it by paper. It does not contact a bank.

The quarter redates an unchanged draft before any recovery and again after a $28 overpayment has already
recovered $20. In the second case, 50 hours at $28 stay $1,400 before recovery and $1,392 after the remaining $8.
A redate must not refuse unchanged hours or change either amount; the test still expects it to succeed.
The subsequent explicit discard releases its $8 reservation for reissue. Outside repayment and waiver are
tested only after the corrected source paychecks were actually marked paid by paper.

A bulk approval is a sequence of 50-person presses. One timeout does not unapprove the other chunks.
The oracle carries only the chunks whose press actually succeeded, including the winning contender on a
double, and checks their work against persisted hours. A loser is still a finding, not a missing paycheck,
and a refused press with no winning contender is not replayed as though it had committed.

See the [AWS campaign report](evidence/slices-5-6.md) for the measured scale limits and the
[reproduced redate defect](evidence/redate-recovery.seed-1.min.json).
