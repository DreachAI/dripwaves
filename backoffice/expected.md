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
| quarter sick leave (seed 1) | worker-16, California, brings 3 h from the old provider. Thirteen weeks of 49 h and one of 40 h are 677 h; 677/30 = 22.566666. One hour is added after week 11 and two are used on Jan 3. 3 + 22.566666 + 1 − 2 = **24.566666** on the last quote. Hired Sep 28, so Jan 3 is after the 90th day. | [California Labor Code 246](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=LAB&sectionNum=246) |
| quarter give-back (seed 1) | worker-10 has $25.00 taken from each two-week check. $10.00 of the first is given back on the second check, whose net is $10.00 higher; seven checks then keep 7 × 25 − 10 = **165.00**. | Fixture deduction; the returned money was already taxed |
| quarter direct hire (seed 1) | One $900.00 direct-hire fee to the bank client, no tax: Placement fees is credited 600.00 + 900.00 = **1,500.00** for the quarter. | Fixture fee agreements |
| quarter unemployment (seed 1) | worker-13, separated Jan 6, base period Jul 1 to Dec 31: only wages on paychecks dated in the period count, so the check dated Jan 6 stays out. | Posted paychecks |
| chaos scoped reissue | On the corrected OH line, three additional hours at $53 add **$159.00** and only that line's **$15.00** concession is reversed. Other workers' unchanged lines are not reversed. | Fixture split by document line; not a tolerance |

## Leave, meals, give-backs, waivers and fees

Written before the first run of each case. Mock tax is $42.50 per W-2 check throughout.

| Case | Hand-worked results (USD unless noted) | Basis, 2026-12-28 |
|---|---|---|
| sick-ca | Opening bank 7 h. Week 1: 40 h earn 40/30 = 1.333333; bank **8.333333**. A +1 h adjustment on Tuesday of week 2. Week 2: 8 h sick on Monday and 32 h worked. 32 × 20 + 8 × 20 = **800.00**; bank 8.333333 + 1 − 8 + 1.066667 = **2.4**. A −10 h adjustment is refused. Week 3 asks for 8 h on Monday with 2.4 h in the bank: the leave is held, 32 h are paid, **640.00**, and the bank is **3.466666** (the exact 3.4666… cut to six places). Jury leave over two worked days is refused; over two free days it is saved. | [California Labor Code 246](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=LAB&sectionNum=246): 1 hour per 30 worked, use from the 90th day |
| sick-ny | A firm of 5–99, so at most 40 h used in a calendar year. Opening 48 h. Week 1: 40 h worked, **800.00**, bank **49.333333**. Week 2: five sick days, 40 h, **800.00**, bank **9.333333**. Week 3: 8 h more on Dec 28 would be 48 h in 2026: held; 16 h worked, **320.00**, bank **9.866666**. Week 4: 8 h on Jan 4 come out of the carried-over bank in a new year; 32 h worked, **800.00**, bank **2.933333**. | [New York Labor Law 196-b](https://www.nysenate.gov/legislation/laws/LAB/196-B) |
| meal-ca | One employer. Monday 8 h at $20, Tuesday 8 h at $30, neither with a meal. Regular rate (160 + 240)/16 = **25.00**. Monday owes one meal hour and one rest hour; Tuesday's meal is confirmed, then withdrawn. 400 + 25 + 25 = **450.00**, still 16 worked hours. | [Labor Code 226.7](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=LAB&sectionNum=226.7): one hour a day for meals and one for rest, at the regular rate (Ferra v. Loews, 2021) |
| meal-or-wa | One 8 h day without a meal in each state at $20: **160.00**. Neither state has California's extra hour of premium pay, so the run must not offer one. Washington courts can award 30 more minutes for a missed meal; the product has no such item. That is a coverage gap, not a failed check. | [OAR 839-020-0050](https://secure.sos.state.or.us/oard/view.action?ruleNumber=839-020-0050): an interrupted meal is paid time; [WAC 296-126-092](https://app.leg.wa.gov/wac/default.aspx?cite=296-126-092) |
| give-back | Each week 40 × 20 = 800.00 less a $100.00 deduction. Week 1 nets **657.50**. Returning $100.01 is refused; $30.00 is accepted. Week 2 nets 657.50 + 30 = **687.50** and its deductions total **70.00**. After that, $70.01 more is refused: only $70.00 is left. Week 3 nets **657.50**. Year net 2,002.50; Deductions credit 270.00. | Fixture deduction; the returned money was already taxed |
| forgive | Week 1 is overpaid by $80.00 (40 h paid, 36 h worked). Week 2 recovers $60.00: 800 − 42.50 − 60 = **697.50**. $20.00 is left and is waived: left to recover **0.00**. Pressing the old offer again is refused. Week 3 is a full **757.50**. Wages in the ledger 800 + 740 + 800 = 2,340.00: a waiver posts nothing. | Fixture decision |
| placement-fees | 40 × $30 = **1,200.00** of hours. Hiring the same worker away costs the client the agreed **3,000.00**. A direct hire costs another client $5,000.00 plus 6% tax, **5,300.00**, which it pays. A/R is 1,200 + 3,000 = 4,200.00 and Placement fees is credited 8,000.00. | Fixture fee agreements |

## Billing reports, documents and stubs

| Case | Hand-worked results (USD unless noted) | Basis, 2026-12-28 |
|---|---|---|
| books | 40 h at $30 plus 6% tax: 1,200.00 + 72.00 = **1,272.00**. Before billing the client has 40 h and 1,272.00 ready and is listed for payroll; after billing it has nothing unbilled and purchase order PO-job-1 has used **1,200.00**. The PDF and the client portal both say 1,272.00. Taxes owed on the locked check: 42.50 + 8.68 = **51.18**. A $150.00 credit takes back 9.00 of tax: 1,113.00 is open and 1,050.00 can still be credited. Paying $1,200.00 would leave **87.00** of credit. Sales tax report: sales 1,200.00 / 72.00, credits −150.00 / −9.00. After a 1,113.00 payment and a 50.00 deposit, 50.00 can be refunded. | Fixture client contract; [61 Pa. Code § 60.4](https://www.pacodeandbulletin.gov/Display/pacode?file=/secure/pacode/data/061/chapter60/s60.4.html) |
| stubs | Two weeks of 40 h at $20. The worker's own page shows two stubs of **800.00 / 42.50 / 757.50**; year to date 800.00 then **1,600.00** gross and **1,515.00** net. The signed W-4 comes back as a PDF. | Mock tax |
| stubs-voided | 800.00 gross, 757.50 net, voided on Dec 21 and paid again on Dec 22. The worker sees both: the old one voided and pointing at the new one, the new one with **800.00 / 757.50** for the year, not 1,600.00. The office opens the new one only. | Arithmetic; a voided check is not pay |
| release-billing | The client questions 40 h. Staff release the bill, not the pay: **1,200.00** is invoiced while pay stays pending. Approving afterwards pays **800.00**. | Fixture decision |
| same-number | Two workers, 40 h at $20 each: 800.00 and 800.00. sam's Social Security number is saved as pat's: both are held, naming a duplicate number, and neither is quoted. sam's own number is saved again: nobody is held for it and both are paid **800.00**. | Fixture numbers; the product's own comparison runs |
| commissions | 40 h billed at $31.15 is 1,246.00 before tax; pay is 40 × $20.55 = 822.00. Margin **424.00**. steve has 60% at 7.5%: 19.08 on hours, −6.75 on the $150 credit, 225.02 on the $5,000.55 fee = **237.35**. tim has 40% at 5%: 8.48 − 3.00 + 100.01 = **105.49**. Each line rounds by itself. Before the paycheck is locked nothing is earned on hours. | Fixture splits and rates |

## Bank files, paper checks, holds, opening balances and workforce reports

| Case | Hand-worked results (USD unless noted) | Basis, 2026-12-28 |
|---|---|---|
| ach-retry | PA, $20.00/h, 40 h: gross $800.00, net **$757.50** after the mocked $42.50. With no company name set there is no bank file, and a retry is refused until the setting is back. Then one file: $757.50, effective Dec 23. A second retry is refused. | Fixture bank settings |
| ach-prenote | New account: a $0.00 test entry effective Dec 22. Three banking days later is **Dec 28**, because Dec 25 to 27 are not banking days. Dec 23 pays on paper. Dec 28 sends $757.50 effective Dec 30. | Nacha prenotification rule: three banking days |
| ach-return | $757.50 comes back, is owed again, and the same entry cannot come back twice. One paper check for **$757.50** settles it. | Fixture bank return |
| ach-redeposit | Week 1 pays **$757.50** to 021000021 / 0001111 and comes back. The worker gives a new account, 026009593 / 0003333. Week 2 sends it a $0.00 test effective Dec 22 and pays that week on paper. On Dec 28, three banking days later, week 1 is locked again: the first try fails, the retry makes a second file of **$757.50** to the new account, entry hash **02600959**. | Fixture bank return; Nacha prenotification rule |
| paycheck-hold | Pat 40 h, sam 30 h at $20. With pat on hold the pay run is **600.00**, not 1,400.00, and a pay run read before the hold is refused. Pat's hours stay approved. Released, pat alone is paid **800.00**. Quarter: 1,400.00 gross, 757.50 + 557.50 = **1,315.00** net. | Arithmetic |
| paper-print | Pat 36 h, 720.00 gross, 677.50 net, paid off-cycle by check 5001 that the firm already wrote. Recording it as 677.51, or with no number, is refused. The ordinary run then pays only sam (**757.50**) and lee (**557.50**). Their checks 0998 and 0999 print with those amounts in figures and words; 5001 never prints. Printing changes no paycheck, line or payment, and one request gives out its checks once. | Arithmetic; one payment, one check |
| opening | Old provider, pat: gross $184,100.00, income tax $18,410.00, Social Security $11,414.20, Medicare $2,669.45, net **$151,606.35**. Filed Social Security: wages $184,100.00, tax $22,828.40. The first check here is asked for on top of $184,100.00, so $400.00 is left under the $184,500.00 cap; year to date $184,900.00. Corrected to $184,400.00 (net $151,853.40): $184,900.00 becomes $185,200.00, the next check is asked for on top of $185,200.00, and the year ends at **$186,000.00**. sam was left out of the file, is released and paid $800.00; a later file adds $4,000.00 (net $3,294.00): $800.00 becomes $4,800.00, then **$5,600.00**. Fourth-quarter register: gross **$191,600.00**, net **$158,177.40**. pat's week before the switch is never paid here. | 2026 Social Security wage base $184,500; fixture 10% income tax; PA unemployment 3.1% of $10,000 |
| workforce | New-hire file: pat and sam, hired Oct 21; the 1099 worker is not in it. EEO-1: 2 employees, 1 contractor left out. Unemployment wages by pay date: **$800.00** through Dec 27 and **$1,600.00** through Dec 31. Last day worked Dec 25. | 42 USC 653a; fixture dates |
| aca | Hired Sep 20, measured Oct 1 to Dec 31. Full time needs 3 × 130 = **390 h**. pat worked 400 h: full time. sam worked 380 h: not. | 26 CFR 54.4980H-3 |
| mocked-lanes | Invoice $1,200.00 less $200.00 paid: the lender is asked for **$1,000.00**. The lender is a fake: `MOCKED (not proven)`. | None: provider mocked |

## Guards: who may press, whose papers they are, and what cannot happen

`./backoffice/run.sh --profile guards`. Every refused press must leave zero added, changed or deleted rows in every table.

| Case | Hand-worked results (USD unless noted) | Basis, 2026-12-28 |
|---|---|---|
| guards-roles | A member, the same account saved with the unknown role recruiter, viewer or manager, the admin's API key, the admin's AI worker and Dreach support staff are refused at every point where money moves. drip-v2 has two roles, admin and member. Then the firm's admin makes the presses: $1,200.00 billed, wages 800 + 800 = **1,600.00**. | Fixture roles |
| guards-workspace | An admin of a second workspace, with the same settings and the first workspace's real record IDs, is refused every write and every file, with zero rows changed. Each report answers with no row and $0.00 while the firm itself gets rows and money from the same question. Another client's live link and another workspace's live link list no invoice; a guessed link, or a link used in the wrong workspace, is dead. Another workspace's worker sees no stub. | Fixture workspaces |
| guards-reports | Read at noon on Dec 23 for days already closed. The firm: gross **800.00**, taxes 42.50 + 8.68 = **51.18**, billed 1,200.00 + 72.00 tax and 4,000.00 = **5,272.00** owed, one vendor bill of 1,600.00. The second workspace asks the very same questions and gets **no row and $0.00** in the pay register, taxes owed, invoices, vendor bills, sales tax, accounting export, invoice aging, sick leave, hours and unemployment claims. | Arithmetic; fixture workspaces |
| guards-states | −8 hours, unrecorded hours, a second void, discarding or relocking, paying a paid check or vendor bill again, returning a payment twice, and a refund, credit or write-off one cent too large are all refused. A/R ends at 1,200 + 4,000 − 4,000 − 50 = **1,150.00**. | Arithmetic |
| guards-weekly | At $25: CA 1,075.00, NY 1,187.50, CO 1,012.50, AK 1,075.00, PA, TX and WA 1,187.50 each; NV at $16, 784.00. Total **8,696.50**. Billed at twice the pay rate: **17,393.00**. | State overtime rules below |
| guards-biweekly | The same week, then 40 h each: 7 × 1,000 + 640 = 7,640.00 more. Total **16,336.50**. The long week is not averaged with the short one. | 29 CFR 778.104 |
| guards-frequency | Semi-monthly pay is refused: drip-v2 pays weekly or every two weeks, one schedule for the whole workspace. | Product limit |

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
./backoffice/run.sh --profile guards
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

## Attacks: what real offices do to break the books

`./backoffice/run.sh --profile attacks`. Every number below comes from arithmetic on the fixture, not from the product.
Rows 1 to 22 follow the brief. Rows 23 to 26 were added after the swarm or the first run showed the problem, so for those
the setup is new but the rule is not.

| Attack | Hand-worked results (USD unless noted) | Basis |
|---|---|---|
| 01 correct-paid | 1,200.00 is billed and paid. Correcting its details is refused, with no row changed. The payment is undone: 1,200.00 is open again. Correcting then works. The week becomes 32 h: **960.00**. | Arithmetic |
| 02 correct-credited | 1,200.00 less a 150.00 credit: **1,050.00** open. Correcting is refused and nothing goes below zero. | Arithmetic |
| 03 writeoff-reads | 1,200.00 less 1,150.00 paid: 50.00 open. After the write-off the saved invoice, list, aging, portal, overdue alert and payment sheet all say **0.00** and a 50.00 payment is refused. Cash is 1,150.00, not 1,200.00. | Arithmetic |
| 04 writeoff-race | 100.00 is open, then 50.00 is paid. Writing off the 100.00 seen earlier is refused. When a payment and a write-off of the last 50.00 race, **one** of them is saved. | A dollar settles once |
| 05 frozen-tax | 1,200.00 plus 6% is 1,272.00. The client's rate becomes 8% and the firm changes its tax number and address. A 100.00 credit still returns 6.00 and a 50.00 credit 3.00: 1,272 − 106 − 53 = **1,113.00** open. | An issued invoice's money is a record |
| 06 every-surface | Five invoices of 45 h at 31.15: 40 × 31.15 + 5 × 46.725 = 1,246.00 + 233.63 = **1,479.63** (the half cent goes up). Three clients add 7.25%: 107.27, so **1,586.90**. Every screen, the PDF and the ledger agree, and paging through five invoices saved at the same moment shows each once. | Arithmetic |
| 07 credit-cap | 100.00 less 95.00. Then 10.00 and 5.01 are refused and 5.00 is saved: **0.00** open; 0.01 more is refused. Looking at a preview uses up nothing. | Arithmetic |
| 08 credit-injection | A credit naming another invoice's line, 0.00 or a negative amount is refused. Both invoices stay at **100.00**. | Arithmetic |
| 09 revised-after-credit | 1,272.00 less 159.00. The week falls from 40 h to 4 h, 120.00 plus 7.20. Net billed ends at **127.20**: the 150.00 credit is not taken off twice. | A credit is for the week it was given on |
| 10 credit-rounding | 10.00 plus 2% is 10.20. A 5.25 credit returns 10.5 cents, so 0.11. The last 4.75 returns **0.09**, not 0.10. Total returned 0.20. | Round the running total, not each part |
| 11 refund-room | Nothing paid: a refund is refused. A 50.00 deposit against 100.00 owed: still refused. After 100.00 more is paid, 50.00 can go back, 50.01 cannot, and after it 0.01 cannot. Previews change no row. | max(0, unused cash − owed) |
| 12 float-trap | 8.45 + 90.72 + 72.57 = 171.74. A 150.00 check pays 8.45, 90.72 and 50.83. **21.74** is left on the third. | Exact cents |
| 13 payment-replay | 60.00 + 40.00 paid by one press. The same press again changes nothing, the same press with other amounts is refused, and one invoice named twice is refused. | One press, one payment |
| 14 undo-one-of-two | 10.00 paid by 4.00 and 6.00: Paid. Undo the 4.00: **4.00** open, Open on every screen. Pay it again: Paid. | Arithmetic |
| 15 credit-in-flight | 50.00 of unused cash and 100.00 owed: 50.00 can be applied, 0.00 refunded. Two presses that race for the same 50.00 use it **once**: 50.00 is open. | A dollar is used once |
| 16 split-return | 800.00 less 42.50 is 757.50: 227.25 to one account and 530.25 to the other, 30% and 70%. The bank sends it back. Voiding while the money is out is refused. One paper check pays **757.50**. | Fixture bank return |
| 17 void-parity | A voided 800.00 check: the register, the ledger and taxes owed all say **0.00**. The worker's page keeps the voided stub with its own 800.00 and 757.50, marked voided with the day, no payment and no hours for the year; the stubs that still count as pay add up to **0.00**. Voided in the next quarter, the four must still tell one story about the old quarter. | Four reports, one check |
| 18 void-give-back | 30.00 of a 100.00 deduction was given back. Voiding that check is refused until the give-back is cancelled; after that it voids and pays again at **657.50**. | Returned money must have a check behind it |
| 19 opening-twice | The same opening file twice counts **once**. A correction replaces the old amounts, and an earlier stub never shows wages paid after it. | Arithmetic |
| 20 wage-base | 45 h at 20.00 and a 90.00 bonus: regular rate 990 ÷ 45 = 22.00; 900 + 90 + 5 × 11.00 = **1,045.00** taxable. 65.00 of expenses is paid but is not wages. Employer tax is not in gross or net. | 29 CFR 778.209, 778.217 |
| 20 ca-flat-bonus | 42 h at 40.00 with 80.00 flat. 40 regular hours: the bonus is 2.00 an hour and overtime owes it 1.5 times. 1,600 + 2 × 60 + 80 + 2 × 3.00 = **1,806.00**. | Alvarado v. Dart (Cal. 2018) |
| 20 ca-production-bonus | The same week with 84.00 that grew with output: 84 ÷ 42 = 2.00, and overtime owes half of it more. 1,600 + 120 + 84 + 2 × 1.00 = **1,806.00**. | DLSE Manual 49.2.4 |
| 21 zero-baseline | 40 h paid, 800.00. The week becomes 0 h and the worker pays 800.00 back. It becomes 20 h: **400.00** is owed, counted from 0 h, not from 40 h. | Arithmetic |
| 21 redate-year | A check moves from Dec 31 to Jan 4: 800.00 leaves 2026 and is in **2027**. | Wages count in the year paid |
| 22 preview-parity, one-claim, employer-books | What a preview shows is what the press saves, to the cent. Two identical presses at once save one row. Cedar and Birch each have a ledger that balances alone. | One press, one result |
| 23 same-day-overtime | Eight clients buy the same week: 39 h at 35.00 and 8 h at 52.00 on two jobs of one worker, both worked on the last day. Nothing says which came last, so any one order is fine, but all eight must be billed **the same**. | Same work, same price |
| 24 credit-tax-cents | 40 h and 42 h at 50.00 plus 6%: lines of 2,000.00, 2,000.00 and 150.00. A 50.00 credit is split in proportion, about 24.10, 24.10 and 1.80. Each part's tax is rounded: 1.45 + 1.45 + 0.11 = **3.01**, so the memo is **53.01**. Rounded once for the invoice it would be 3.00; that cent is listed as a policy observation. | drip-v2's rule: credit tax is rounded for each line |
| 25 correction-stays-put | Two unpaid invoices of 1,000.00. The second week falls from 40 h to 16 h, 600.00 less. The first invoice still has **1,000.00** open, the client owes 1,400.00, and a 1,000.00 payment of the first invoice is accepted. | A correction belongs to the week it corrects |
| 26 moved-week-hours | 45 h in a week with a move from PA to OH on Thursday: 40 h regular and **5 h** overtime, 950.00. | 29 CFR 778.110 |

## Danger room

`./backoffice/run.sh --profile danger-room`: six seeds of 13 weeks, one of 26 and one of 52. The seed picks every press.
There is no table of totals, because no one can work a random year by hand. `oracle.ts` keeps its own books, press by press,
and everything must match them. Each seed switches a different set of presses off. In the middle of the run the firm's
database is frozen and three copies live on from that moment. At the end every fault stops, open work is finished, a night passes, and nothing may be left.

- **ALWAYS** lists what must hold after every press. **SOMETIMES** lists what the campaign must have done at least once. A mandatory line with 0 hits fails the campaign.
- The crew does not pay, credit or write off single invoices of a client whose bill was corrected downwards until that account is settled. Attack 25 records why.
- The last look goes through every week of every client, however old, in the main run and in each copy.

## Rules the books follow

Changed or first written down on 2026-12-28, while building the attacks and the danger room. Each was a choice, so each is listed.

- **Sales tax is rounded once for each invoice.** Until now `oracle.ts` rounded every line. The [Streamlined Sales Tax Agreement, section 324](https://www.streamlinedsalestax.org/) lets a seller round by line or by invoice, and drip-v2 rounds by invoice. This is a changed assumption of the oracle. No total worked by hand in this file changed.
- **Overtime rates may be rounded up to a whole cent.** The exact amount stays the expected one. A higher amount passes only when it equals, to the cent, a separate prediction that rounds each overtime rate up, and it is listed as `ceiling_only`. The old upper limit of 12 cents is gone, because a week with 16 overtime hours can add 16; the exact prediction is what decides.
- **A paycheck deduction is taken once a week.** A second check for the same week takes only what the first one did not.
- **A stub keeps the opening balance it was locked with.** A later correction shows on later stubs.
- **An account the bank sent money back from is not used again.** It needs a new tested account or a paper check.
- **A new account waits three banking days after its $0.00 test.** That is Nacha's wait, and a bank holiday does not count. Until then the worker is paid on paper.
- **A returned deposit is sent again only inside its own quarter.** After that drip-v2 offers a paper check instead. This is its own rule, and the crew follows it.
- **An overpayment cannot be settled while an installment waits for its pay date.** The office waits for that day, then settles the rest. So the last look comes the next day, or on the pay date of the last such check if that is later.
- **Credit tax is rounded by line.** That is drip-v2's own rule, so each line's rounded running total is the one expected amount, worked out before the credit is sent. A memo that is even a cent off is a finding. Where rounding once for the invoice would give another amount, both are listed as a policy observation.
- **An agreed recovery stays inside its quarter.** A check that takes money back cannot move to another quarter. If it is handed over after its quarter, the office has to confirm that. Money counts as recovered once that check is paid and its pay date has come.
- **A voided check stays in the pay register on its pay date, and is taken back on the day of the void.** The ledger already worked that way. drip-v2 did not until [#12713](https://github.com/DripYCx26/drip-v2/pull/12713) on 2026-12-28; attack 17 found the gap the same morning.
- **Taking an overpayment out of later pay needs the worker's written consent.** The fixture gives it. The law behind it is drip-v2's own reading and is not checked here.
