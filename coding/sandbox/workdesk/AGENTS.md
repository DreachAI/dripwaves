# workdesk: the agent contract

Read `README.md` for how the system is joined and `STYLE.md` for how a file is written. The module you
touch has a `README.md`; read it and a finished neighbour before writing.

## Rules

- One door, one loop. A write happens inside an operation run by `base/execute.ts`; background work is a
  due row claimed by `base/loop.ts`. Never add a second way to write a row or run a job.
- An operation is `read → decide → write`. `decide` is pure: it takes facts, input and `now`, returns a
  verdict, and never touches the database or the clock.
- A module owns its tables and its SQL under `store/`. Another module reaches it only through
  `@workdesk/<module>/contract` or by invoking one of its ops inside the same transaction.
- Every store query names `${db.workspaceId}`. Pages are keyset by id; `offset` fails the audit.
- The network is reached only from `lanes/`, through `call(plan, signal: AbortSignal)`, with no database.
- Money is a `Usd` string with four decimals; prices live in `billing/prices.json`, not in code.
- No comments in TypeScript. The why goes in the module's `README.md` or on the issue.
- Nothing half-finished lands. What is not built is out, with an issue.

## Proving work

`pnpm check` and `pnpm test` must both be green with zero findings before work is done. New behaviour
ships with a test in the owning module's `test/`; a fixed bug ships with a regression test. Tests read
database state through `world.rows`, never through a module's `store/`.

A schema change edits `base/schema/core.sql`, repins its SHA-256 in `style/audit.mjs`, and says why in the
PR. A new top-level folder or module file is a design change: say why on the issue first.

End with Changed / Validated / Risks / Next, listing every command run and its result.
