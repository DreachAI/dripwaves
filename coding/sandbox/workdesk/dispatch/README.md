# dispatch

Webhook jobs for work orders, delivered by the loop and metered when sent.

| Direction   | Module or caller | Joining operations or contracts                                                       |
| ----------- | ---------------- | ------------------------------------------------------------------------------------- |
| Called by   | `apps/web`       | `dispatch.queue`                                                                      |
| Called by   | the worker       | route `dispatch_job.webhook`: `dispatch.deliver` → lane `webhook` → `dispatch.settle` |
| Calls below | `billing`        | `billing.meter` inside `dispatch.settle`'s transaction                                |
| Calls below | `orders`         | `orders.show` inside `dispatch.queue`                                                 |

## Rows

`dispatch_job` has `order_id`, `kind = 'webhook'`, `status` (`queued`, `sent`, `failed`),
`request_key = 'webhook:<order>'`, `due_at` while queued and `attempts`.

## Why it is this way

- The job id is `derived("webhook", orderId)`, so `decide` can name it before the write and a second
  queue for the same order replays. The unique `(workspace_id, request_key)` index is the second fence.
- `dispatch.queue` asks `orders.show` for the order inside its own transaction, so dispatch never names
  `order_item` in SQL and an order in another workspace is `order_unknown` before anything is written.
- The lane posts `{ job_id, order_id, attempt }` with an `x-workdesk-job` header and never touches the
  database. `settle` runs `billing.meter` in the same transaction as the status change, and the meter's
  `usage:webhook:<job>` receipt makes a retried settle a replay: no double deduction.
