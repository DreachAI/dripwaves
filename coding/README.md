# DripWaves Coding Benchmark (`coding/`)

Hardened TypeScript coding benchmark, schema-enforced eval/train contamination firewall, and `drip-v2`-architecture reference sandbox for evaluating and RLVR-training TypeScript coding models (Linear `DRPTR-27`, `DRPTR-29`, `DRPTR-30`).

## Layout
- `store/` — SQLite WAL + content-addressed Zstd Parquet ledger with schema-enforced eval/train contamination firewall (`repo_commit`, `diff_sha256`, 16-band MinHash LSH, content-aware `path_symbol`, `time_split` cutoff, `decontam_freeze_hash`) and single-writer actor.
- `eval/` — High-concurrency multi-provider benchmark runner (`local_vllm`, `openai`, `anthropic`, `gemini`, `openrouter`), Tier A multi-turn agent + Tier B packed-context runner, hardened `bwrap` + scrubbed-env + pristine-archive grader, unbiased `pass@k`/`clean@k`, and Markdown/JSON leaderboards.
- `sandbox/workdesk/` — Self-contained TypeScript monorepo modeled directly on `drip-v2` architecture (`Op<I,F,O>`, one write door `base/execute.ts`, one due-row loop `base/loop.ts`, 6-table PostgreSQL schema on `@electric-sql/pglite`, 4 modules `alerts`/`orders`/`dispatch`/`billing`, thin `apps/web/`, and AST `style/audit.mjs`).
- `tests/` — 80 end-to-end tests covering firewall triggers, 32-thread concurrency, SSE providers, anti-cheating defenses, and live `bwrap` isolation.

## Run Validation
```bash
# Python store + hardened eval harness (80 tests, live bwrap)
cd coding && uv sync --frozen && uv run pytest -q

# Drip-architecture TypeScript sandbox (check + 32 tests)
cd coding/sandbox/workdesk && pnpm install --frozen-lockfile && pnpm check && pnpm test
```
