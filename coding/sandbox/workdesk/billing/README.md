# billing

Spend holds and usage metering against a workspace balance.

| Direction | Module or caller | Joining operations or contracts |
| --------- | ---------------- | ------------------------------- |
| Called by | `apps/web`       | `billing.hold`                  |
| Called by | `dispatch`       | `billing.meter`                 |

## Rows

The balance is `workspace.data.balance_usd`. A hold is a `receipt` of kind `hold` with key
`hold:<order>`; usage is a `receipt` of kind `usage` with key `usage:<unit>:<job>`. Prices per unit are
`prices.json`, parsed by a strict schema at import.

## Why it is this way

- Available funds are the balance less open holds, computed in one query. `billing.hold` refuses
  `insufficient_funds` before writing; a second hold for the same order replays the first.
- `billing.meter` never refuses for funds: the work already happened. It charges once by receipt key,
  lowers the balance, and releases the order's hold by the same amount (floored at zero).
- Money is a `Usd` string with four decimals and integer arithmetic in ten-thousandths, so sums are exact
  and rows compare as text.
