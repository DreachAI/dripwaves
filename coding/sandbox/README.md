# sandbox

Self-contained TypeScript monorepos that DripSquirtle rollouts are graded against. Each sandbox is shaped
like a production repo so the reward signal is the one a real reviewer reads: `pnpm check` (format, lint
with types, dead code, architectural audit, type check) and `pnpm test` (real PostgreSQL in-process).

| Sandbox      | Domain                                                             | Signals                     |
| ------------ | ------------------------------------------------------------------ | --------------------------- |
| `workdesk/`  | multi-tenant work orders, alerts, webhook dispatch, usage billing  | `pnpm check`, `pnpm test`   |

A rollout gets the sandbox, its `README.md`, `AGENTS.md`, `STYLE.md` and a task; it is scored on whether
both commands stay green and on what the diff adds. The domain is synthetic and shares no code or data
with any Drip product.
