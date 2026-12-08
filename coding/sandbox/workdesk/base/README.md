# base

The door, the loop, the schema, and the words every module shares. Base owns no domain rows.

| File          | Owns                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `contract.ts` | `TABLES`, `CAPABILITIES`, `Who`, `Usd` and its arithmetic in ten-thousandths                                |
| `id.ts`       | `Id` (UUIDv7), `id(at)` for client minting, `derived(name, parent)` for ids a plan can name before writing  |
| `refusals.ts` | `REFUSALS`: every reason, its line, and whether it is transient (`wait`) or final (`no`)                    |
| `op.ts`       | `Op`, `Verdict`, `Plan`, `Db`, `Page`/`paged`, `invoke`, and the unwind that rolls a refusal back           |
| `execute.ts`  | the one write door: `Who`, workspace lock, RLS binding, capability, receipt replay, post-commit wake        |
| `loop.ts`     | the one due-row loop: `Clock`, `Bell`, `beat`, `loop`; claims through `claim_due`, moves through `move_due` |
| `routes.ts`   | `Claim`, `Answer`, `Settlement`, `Route`, `Routes`, `Lanes`, `Operations`                                   |
| `lane.ts`     | `request(url, init, signal)`: the one `fetch` wrapper, mapping 408/429/5xx and thrown errors to `busy`      |
| `pool.ts`     | `openPool(dataDir?)`: PGlite with `schema/core.sql` applied once                                            |
| `schema/`     | `core.sql`, pinned by SHA-256 in `style/audit.mjs`                                                          |
| `testkit/`    | `world()`: two seeded workspaces, a test clock, `press`, `beat`, `rows`, `served`                           |

## Why it is this way

- Ids are UUIDv7 so a table needs no `created_at` and keyset pages order by `id`. A plan that must name a
  row it has not written yet uses `derived(name, parent)`, which keeps the parent's time prefix.
- The door locks the workspace row `for update` before anything else, so a workspace's writes serialize
  and compare-and-set needs no retry loop. The loop claims across workspaces as the table owner and the
  door binds `app.workspace_id` per row, so row-level security holds for every op the loop runs.
- A refusal from `write` unwinds the whole transaction. The verdict rides on an `Error` tracked in a
  `WeakMap`, so nothing written before the refusal survives and the caller still gets the verdict.
- `claim_due` orders by `(workspace_id, due_at, kind, id)` and returns `due_at::text` as the lease
  stamp; ops fence on `due_at = stamp::timestamptz`, so a lost lease moves nothing and refuses
  `lost_claim`.
- The receipt table is the request-key ledger for both the door (`kind = 'command'`) and billing
  (`hold`, `usage`); the unique index is `(workspace_id, kind, request_key)`, so every lookup names its
  kind and a caller's request key can never shadow a charge.
- An op marked `workerOnly` is refused `worker_only` by the door unless `who.kind` is `worker`; the loop
  is the only caller that presents a worker.
