# Expected results, worked by hand

Written before the first run. Never change a number to match output: a mismatch is a finding.
Not reviewed by a payroll expert. Payroll tax is faked, so nothing here proves a tax amount.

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
- **Reversal.** drip-v2 has no operation that reverses a receipt, so this case is reported as blocked, never as passed.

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
