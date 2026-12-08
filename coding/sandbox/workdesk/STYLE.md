# workdesk code style

`pnpm check` enforces most of this: oxfmt formats, oxlint lints with types, knip finds dead exports and
dependencies, `style/audit.mjs` checks the shape and `tsc` checks the types. The rest is read by a reviewer.

## 1. Files and names

- A module holds `contract.ts`, `routes.ts`, `ops/`, `store/`, `lanes/`, `test/`, `README.md`,
  `package.json` and `tsconfig.json`. `base` also holds the door, the loop and `schema/`; `billing` also
  holds `prices.json`. Anything else fails the audit.
- An operation is named `"<module>.<verb>"` and lives in `ops/<verb>.ts`, which exports exactly that one
  `Op`. A lane lives in `lanes/<name>.ts` and exports `call`.
- Names are final: `workspaceId` in TypeScript, `workspace_id` in SQL and `data` keys. Money is
  `<what>Usd`. Store functions are named for what they return or move: `lockOrder`, `moveOrder`,
  `pageOrders`.
- A plan's `status` is one lowercase word and never `refused` or `later`.

## 2. Types

- No `any`, no `as` other than `as const`, no `!`, no `enum`, no `namespace`, no `class`, no
  `export * from`. Absent is `null`, never `undefined` in data.
- Every Zod object is `.strict()` and every string, number and array is bounded.
- Time is a `Date` handed in as `now`; nothing reads the clock but the door and the loop.

## 3. Data access

- SQL lives in `store/` as `db.tx<Row>` tagged templates; nothing calls `exec` or `query`. Every `${}`
  is cast (`::uuid`, `::text`, `::int`, `::timestamptz`, `::jsonb`). Every `where` filters on
  `workspace_id = ${db.workspaceId}` (or `id =` on `workspace`), and a store names only the tables its
  module owns plus `workspace` and `account`.
- Inserts mint ids with `uuidv7()` or take a client-minted UUIDv7 and `on conflict do nothing returning
  id`. Updates `returning id`; an empty result is a refusal, never a silent success.
- Pages read `take + 1` rows below `before` ordered by `id desc`, and `paged()` turns them into
  `{ rows, next }`. Never `offset`.
- `data` is patched with `data = data || ${JSON.stringify(patch)}::jsonb`.

## 4. Operations

- `read(db, input)` gathers facts or `null`. `decide(facts, input, now)` is pure and returns a
  `Verdict<Plan>`: `refuse(reason)`, `later(reason, now)` or a plan. `write(db, verdict, input)` returns
  the verdict unchanged when it is not a plan or is a replay, writes otherwise, and refuses when a fenced
  update moved nothing.
- Compare-and-set is the `seen`/`revision` the caller saw; a mismatch is `refuse("conflict")`.
- A route op takes a `Claim` and reads its row fenced by `due_at = claim.stamp`; no row is
  `refuse("lost_claim")`. A settle op takes `{ claim, answer }`. Both, and any op only the system may
  run, carry `workerOnly: true`.

## 5. Lanes

- `call(plan, signal: AbortSignal)` reaches the network through `request()` from `@workdesk/base/lane`
  or `fetch` with `{ signal }`, and answers `{ status: "sent" | "busy" | "failed", code? }`. A lane
  imports no store and no `Db`.

## 6. Tests

- One `world({ routes, lanes })` per file gives two seeded workspaces, a deterministic clock, `press`,
  `beat`, `rows` and a fetch stub (`served`). Assert on verdicts and on rows read through `world.rows`.
- One focused test per behaviour; no duplicated setup. Tests never import `store/`.

## 7. Comments and imports

- No comments in `.ts` files. Imports use the `.ts` extension inside a module and
  `@workdesk/<module>/<file>` across modules, sorted by oxfmt: builtin, external, base, internal, relative.
