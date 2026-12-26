# Expected results, worked by hand

Written before the first run. Never change a number to match output: a mismatch is a finding.
Not reviewed by a payroll expert. Payroll tax is faked, so nothing here proves a tax amount.

**The week.** One hourly W-2 worker in Pennsylvania, one employer, one client. Five days of 9 hours worked, meal breaks excluded: 45 hours. No other pay.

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
