# workdesk

A multi-tenant service desk: workspaces open work orders, dispatch them to crews over webhooks, notify
members, and meter what the webhooks cost. Workdesk is the benchmark and RLVR sandbox for DripSquirtle:
it is shaped like a production monorepo so a model is graded on the same signals a real reviewer reads,
`pnpm check` and `pnpm test`, against real PostgreSQL, real transactions, real row-level security and a
real architectural audit, in under two seconds each.

Every write goes through one door (`base/execute.ts`); every background row goes through one loop
(`base/loop.ts`). An operation is `read → decide → write`, where `decide` is pure and returns a verdict:
a plan, a refusal, or later. The module that owns a table owns its SQL, under `store/`. The only code that
reaches the network sits in `lanes/`, takes a plan and an `AbortSignal`, and never touches the database.

## Modules

| Module     | Owns                                             | Operations                                                      |
| ---------- | ------------------------------------------------ | --------------------------------------------------------------- |
| `base`     | the door, the loop, ids, refusals, the schema    | none; `execute`, `loop`, `Op`, `Verdict`, `Page`, `Who`         |
| `alerts`   | member alert choices on `account`, `activity`    | `alerts.choose`, `alerts.raise`, `alerts.send`, `alerts.settle` |
| `orders`   | `order_item`                                     | `orders.open`, `orders.show`, `orders.move`, `orders.list`      |
| `dispatch` | `dispatch_job`, the `webhook` lane               | `dispatch.queue`, `dispatch.deliver`, `dispatch.settle`         |
| `billing`  | `receipt` holds and usage, the workspace balance | `billing.hold`, `billing.meter`                                 |
| `wiring`   | joins modules into one door and one worker       | `door`, `start`                                                 |
| `apps/web` | turns an HTTP request into a press               | `handle(door, request)`                                         |
| `style`    | the audit `pnpm check` runs                      | `node style/audit.mjs`                                          |

Each module holds `contract.ts` (what others may import), `ops/<verb>.ts` (one operation per file),
`store/<table>.ts` (its SQL), `lanes/<name>.ts` (its network calls), `routes.ts` (what wiring joins) and
`test/`. A module reaches another only through `@workdesk/<module>/contract` or by invoking one of its ops.

## How it is joined

```
apps/web/server.ts ──► wiring/door.ts ──► base/execute.ts ──► <module>/ops/<verb>.ts ──► <module>/store/*.ts
                                              │ post-commit wake
wiring/worker.ts ───► base/loop.ts ───► claim_due() ──► route.op ──► lane(plan, signal) ──► route.settle
```

- `execute(op, input, ctx)` validates `Who`, parses the input with a strict Zod schema, opens one
  transaction, binds `app.workspace_id` and `set local role app` so row-level security scopes every
  statement, locks the workspace row, checks the account's capability, replays a stored verdict when the
  request key was seen, runs `read → decide → write`, and rolls back when the verdict is not a plan.
- `loop(worker, stop)` claims due rows per route with `claim_due(table, kind, take, now)`, which leases
  them by `(workspace_id, due_at, kind)` for five minutes and returns the lease stamp. The route op reads
  its row fenced by that stamp, hands a plan to a lane, and the settle op records the answer. `later` moves
  `due_at` by the refusal's recheck time; a refusal parks the row for a day; a finished row sets `due_at`
  null.
- Idempotency is one shape everywhere: a unique `(workspace_id, kind, request_key)` index on `receipt`
  (door commands, billing holds and billing usage never share a namespace), a unique
  `(workspace_id, request_key)` on `dispatch_job`, `insert … on conflict do nothing returning id`, and a
  read-before-write that returns the earlier plan with `replay: true`.
- Route and settle operations and `billing.meter` are `workerOnly`; the door refuses them to any
  `Who` that is not the worker, so no web caller can settle a job or charge a workspace.
- Stopping the loop aborts the lane in flight (`AbortSignal.any([stop, clock.after(LANE_MS)])`) and
  releases rows claimed but not yet handed off, so a shutdown never strands a lease.

## Main flows

1. A member opens an order (`orders.open`, client-minted UUIDv7), moves it along
   `open → assigned → done | cancelled` with revision fencing (`orders.move`), and pages the list by
   keyset (`orders.list`, `before` id, never `offset`).
2. A member queues a webhook for an order (`dispatch.queue`); the job id is derived from the order id, so
   queueing twice replays. The loop delivers it through `dispatch/lanes/webhook.ts`; `dispatch.settle`
   marks it sent or failed and, when sent, invokes `billing.meter` in the same transaction.
3. `billing.hold` reserves priced units from `billing/prices.json` against the available balance;
   `billing.meter` charges a job exactly once by `usage:<unit>:<job>` receipt and releases the hold.
4. A member chooses which alert kinds reach them with compare-and-set (`alerts.choose`: a stale `seen`
   set refuses with `conflict`). `alerts.raise` queues one `activity` notice per subscribed account; the
   loop sends them through `alerts/lanes/notice.ts`.

## Run

```
pnpm install
pnpm check   # oxfmt, oxlint (type-aware), knip, style/audit.mjs, tsc
pnpm test    # vitest over every module against in-process PostgreSQL (PGlite)
```

PGlite runs PostgreSQL 19 in-process from `base/schema/core.sql`, so a test file gets a fresh database in
well under a second and nothing needs installing. Each database costs about 1.1 GB of peak memory while
`initdb` runs and about 0.5 GB after, so `vitest.config.ts` sizes its worker pool from the cgroup memory
limit (one worker per 1.25 GB, at most four); a container under 1.25 GB cannot start PGlite at all. `--threads 8` on oxfmt and oxlint is a measured choice:
on a 64-core host their default thread count thrashes and turns a one-second check into eight.

The schema is pinned by SHA-256 in `style/audit.mjs`; a change to `core.sql` repins it in the same PR.
The module list the graders read is `style/modules.json`; the audit parses `wiring/modules.ts` and
requires it to declare the same list, so grading never executes the tree it grades.
