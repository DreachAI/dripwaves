# DripWaves Open-Source TypeScript Coding Benchmarks (`oss_benchmarks/`)

Curated, normalized, permissively licensed open-source TypeScript coding benchmarks imported for side-by-side model comparison (`Qwen4-35B-A3B` vs `Neon` vs `Fable`) alongside DripWaves' custom suites (Linear `DRPTR-33`).

## Anti-Contamination Policy (`split = "eval"` ONLY)

- **Every task in this directory is strictly `split = "eval"`.** None of these files may ever be ingested into `rlvr_train` or `sft_train`.
- Every task includes precomputed `eval_fingerprints` (`repo_commit`, `diff_sha256`, and 16-band `minhash_band`) matching `coding/store/fingerprint.py`, so `coding/store` SQLite firewall triggers (`fp_firewall` and `task_role`) deterministically reject any attempt to leak these tasks, commits, or diffs into training shards.

## Imported Suites (249 Tasks Total, ~2.16 MB JSONL)

| Suite | File | Tasks | Difficulty | Execution Mode | Upstream HuggingFace Source & Revision | License |
|---|---|---:|---|---|---|---|
| `humaneval_ts` | `humaneval_ts.jsonl` | 159 | 159 easy | `local_node_ts` | `nuprl/MultiPL-E` (`humaneval-ts`, `test`, rev `28441b6024e7`) | MIT |
| `livecodebench_ts` | `livecodebench_ts.jsonl` | 30 | 10 easy / 10 med / 10 hard | `local_node_ts` | `livecodebench/code_generation_lite` (`release_v6` / `test6.jsonl`, rev `0fe84c3912ea`) | MIT (code) / CC-BY-4.0 (dataset card: `cc`) |
| `swebench_live_ts` | `swebench_live_ts.jsonl` | 30 | 30 hard | `container_swe` | `SWE-bench-Live/MultiLang` (`ts` split, rev `b0c7fbf2a4b5`) | MIT |
| `multi_swe_bench_ts` | `multi_swe_bench_ts.jsonl` | 30 | 30 hard | `container_swe` | `ByteDance-Seed/Multi-SWE-bench` (`ts/*.jsonl`, rev `56ff018c04a3`) | Apache-2.0 (harness) / MIT (repos) |

### Suite Notes & Curation Criteria

1. **`humaneval_ts` (159 tasks — full MultiPL-E HumanEval-TS):**
   - Preserves verbatim `prompt`, `tests`, `stop_tokens`, `original_task_id`, and `entry_point`.
   - Graded locally via strict `tsc --noEmit` + Node v24 (`node --no-warnings --experimental-transform-types`) against the exact upstream `node:assert` test harness.
2. **`livecodebench_ts` (30 tasks — March–April 2025, post-2024 contamination-free window):**
   - Selected newest-first from `test6.jsonl` (`release_v6`), balanced 10 easy / 10 medium / 10 hard.
   - Filtered strictly to language-agnostic `stdin`/`stdout` deterministic-output problems (no Python-only starter classes, no multi-answer special-judge ambiguity).
   - Preserves all `public_test_cases` plus up to 5 compact decoded `private_test_cases` (<= 4 KB each; 216 total test cases across 30 tasks).
   - Graded locally via strict `tsc --noEmit` (with minimal ambient `node:fs`/`process` declarations) + Node v24 stdin/stdout execution.
3. **`swebench_live_ts` (30 tasks — June 2025 to April 2026, 30 distinct repositories):**
   - Stratified **1 task per repository across 30 distinct TypeScript repositories** (zero single-repo monopoly), including `TanStack/router`, `openai/openai-agents-js`, `honojs/hono`, `cloudflare/workers-sdk`, `vercel/ai`, `denoland/std`, `better-auth/better-auth`, `excalidraw/excalidraw`, `openapi-ts/openapi-typescript`, `mikro-orm/mikro-orm`, `Shopify/hydrogen`, `withastro/starlight`, `react-hook-form/react-hook-form`, `maplibre/maplibre-gl-js`, and 16 others.
   - Preserves `instance_id`, `repo`, `base_commit`, `problem_statement`, `patch`, `test_patch`, `FAIL_TO_PASS`, `PASS_TO_PASS`, `docker_image`, `test_cmds`, `rebuild_cmds`, `print_cmds`, and `eval_fingerprints`.
4. **`multi_swe_bench_ts` (30 tasks — 100% `.ts`/`.tsx`-touching, balanced repos):**
   - Raw Multi-SWE-bench TS contains 65/224 tasks touching zero `.ts` files and 78% `mui/material-ui` skew.
   - Filtered strictly so **30/30 `patch` diffs modify ONLY `.ts`/`.tsx` files** (zero non-TS leaks) and balanced across all 3 upstream TS repos: `darkreader/darkreader` (2), `vuejs/core` (14), `mui/material-ui` (14, capped at 46.7%).
   - Preserves `instance_id`, `repo`, `base_commit`, `problem_statement` (from `resolved_issues`), `patch`, `test_patch`, `FAIL_TO_PASS`, `PASS_TO_PASS_count`, and `eval_fingerprints`.

## Usage

### Verify All Suites & Run Live Smoke Tests
```bash
python3 coding/benchmarks/oss_benchmarks/runner.py --verify-all
```
Validates `manifest.json`, schemas, permissive licenses, zero duplicate `task_id`s, `coding/store/fingerprint.py` fingerprint determinism, zero non-`.ts` leaks in `multi_swe_bench_ts`, unified diff parsing across all 120 SWE diffs, and live `tsc --noEmit` + Node v24 smoke tests (positive & negative controls) on `humaneval_ts` and `livecodebench_ts`.

### Grade a Candidate TypeScript File
```bash
# HumanEval-TS (accepts full function file or completion body)
python3 coding/benchmarks/oss_benchmarks/runner.py \
  --suite humaneval_ts \
  --task HumanEval_0_has_close_elements \
  --candidate /path/to/solution.ts

# LiveCodeBench-TS (standalone stdin/stdout TypeScript program)
python3 coding/benchmarks/oss_benchmarks/runner.py \
  --suite livecodebench_ts \
  --task abc400_b \
  --candidate /path/to/solution.ts
```
Emits structured JSON (`passed`, `tsc_ok`, `tests_passed`, `tests_total`, `wall_ms`, plus `task_id`, `suite`, `category`, `difficulty`, `status`, `resolved`, `clean`, `hard_flags`, `wall_s`, `tsc`, `tests`, `reasons`) directly compatible with `coding/eval/compare.py`.
