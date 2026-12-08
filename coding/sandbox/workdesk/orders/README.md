# orders

Work orders: open them, move them through their statuses, list them.

| Direction | Module or caller | Joining operations or contracts                            |
| --------- | ---------------- | ---------------------------------------------------------- |
| Called by | `apps/web`       | `orders.open`, `orders.show`, `orders.move`, `orders.list` |
| Called by | `dispatch`       | `orders.show` when queueing a job                          |

## Rows

`order_item` has `kind`, `status`, `revision` and `data.title`. Statuses move along `TRANSITIONS` in
`contract.ts`: `open → assigned | cancelled`, `assigned → done | cancelled`; `done` and `cancelled` are
closed.

## Why it is this way

- The client mints the order id (`id(now)` from `@workdesk/base/id`), so a retried open is a replay, not a
  duplicate, without a request key.
- `orders.move` carries the `revision` the caller saw; `moveOrder` fences on it and bumps it, so two
  members moving the same order cannot both win.
- `orders.list` pages by `before` id, newest first, reading `take + 1` rows so `next` is known without a
  count.
