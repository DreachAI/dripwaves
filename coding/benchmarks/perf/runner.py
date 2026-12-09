#!/usr/bin/env python3
"""Runner and verifier for the DripWaves TypeScript Performance Benchmark Suite.

Evaluates baseline, gold, or arbitrary candidate TypeScript solutions:
  1. Strict typecheck (`tsc --noEmit`) + static check forbidding `any` and `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`
  2. Functional correctness (`correctness.test.mjs`)
  3. Deterministic benchmark (`bench.mjs`: warmup + measured runs + golden checksum verification)
  4. Exact `speedup_vs_baseline = baseline.p50_ms / candidate.p50_ms`

Usage:
  python3 coding/benchmarks/perf/runner.py --verify-all
  python3 coding/benchmarks/perf/runner.py --task perf_01_dedupe_records --candidate /path/to/sol.ts
"""

from __future__ import annotations

import argparse
import contextlib
import json
import re
import shutil
import sys
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # CLI entry: make `eval` importable.
from eval.grade import command, introduced_type_escapes, sealed_node  # noqa: E402

PERF_DIR = Path(__file__).resolve().parent
TASKS_PATH = PERF_DIR / "tasks.json"
NODE_FLAGS = ("--experimental-transform-types",)
TARGET = "target.ts"
EXPECTED_CHECKSUM_RE = re.compile(r'const EXPECTED_CHECKSUM = "([^"]+)";')


def check_static_strictness(ts_file: Path, baseline: Path) -> tuple[bool, list[str]]:
    """Reject `any`, suppression directives and non-`as const` casts the target adds beyond baseline.ts."""
    found = introduced_type_escapes(ts_file.read_text(encoding="utf-8"), baseline.read_text(encoding="utf-8"))
    errors = [f"{ts_file.name}: forbidden {kind} (not in baseline.ts)" for kind in found]
    return (not errors, errors)


@contextlib.contextmanager
def workspace(suite_dir: Path, ts_file: Path) -> Iterator[Path]:
    """Private copy of the suite with the target as `target.ts`; the sandbox mounts only this directory."""
    with tempfile.TemporaryDirectory(prefix="perf_") as tmpdir:
        work = Path(tmpdir) / "suite"
        shutil.copytree(suite_dir, work)
        shutil.copyfile(ts_file, work / TARGET)
        yield work


def run_tsc_for_file(work: Path, suite_dir: Path, timeout: int, allow_unsandboxed: bool) -> tuple[bool, str]:
    """Run `tsc --noEmit` on the target using the suite's compilerOptions."""
    suite_tsconfig = json.loads((suite_dir / "tsconfig.json").read_text(encoding="utf-8"))
    cfg = {"compilerOptions": suite_tsconfig["compilerOptions"], "files": [TARGET]}
    (work / "tsconfig.target.json").write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    res = command(work, ["tsc", "-p", "tsconfig.target.json"], timeout, allow_unsandboxed_local_smoke=allow_unsandboxed)
    ok = res["returncode"] == 0 and not res["timeout"]
    return ok, "" if ok else res["output"].strip()


def run_correctness(work: Path, timeout: int, allow_unsandboxed: bool) -> tuple[bool, str]:
    res = sealed_node(work, "correctness.test.mjs", [f"./{TARGET}"], node_flags=NODE_FLAGS, timeout=timeout,
                      allow_unsandboxed_local_smoke=allow_unsandboxed)
    if not res["completed"]:
        return False, res["output"].strip() or "correctness.test.mjs did not run to completion"
    return True, res["output"].strip()


def run_bench(suite_dir: Path, ts_file: Path, timeout: int,
              allow_unsandboxed: bool) -> tuple[bool, dict[str, Any] | None, str]:
    """Benchmark in a fresh pristine copy: earlier candidate runs cannot have rewritten bench.mjs or its checksum."""
    expected = EXPECTED_CHECKSUM_RE.search((suite_dir / "bench.mjs").read_text(encoding="utf-8"))
    if expected is None:
        return False, None, "bench.mjs has no pinned EXPECTED_CHECKSUM"
    with workspace(suite_dir, ts_file) as work:
        res = sealed_node(work, "bench.mjs", [f"./{TARGET}"], node_flags=NODE_FLAGS, timeout=timeout,
                          allow_unsandboxed_local_smoke=allow_unsandboxed)
    if not res["completed"]:
        return False, None, res["output"].strip() or "bench.mjs did not run to completion"
    lines = [ln.strip() for ln in res["output"].splitlines() if ln.strip()]
    if not lines:
        return False, None, "bench.mjs produced empty stdout"
    try:
        data = json.loads(lines[-1])
    except json.JSONDecodeError as exc:
        return False, None, f"Invalid JSON from bench.mjs: {exc}: {lines[-1]!r}"
    required_keys = ("p50_ms", "p95_ms", "min_ms", "ops_per_sec", "checksum")
    missing = [k for k in required_keys if k not in data]
    if missing:
        return False, None, f"Missing keys in bench.mjs JSON output: {missing}"
    if data["checksum"] != expected[1]:
        return False, None, f"checksum {data['checksum']!r} != pinned {expected[1]!r}"
    return True, data, ""


def _evaluate_target(
    task: dict[str, Any],
    target_path: Path,
    timeout: int,
    allow_unsandboxed: bool = False,
) -> dict[str, Any]:
    suite_dir = PERF_DIR / task["suite_dir"]
    errors: list[str] = []

    no_any_ok, static_errs = check_static_strictness(target_path, suite_dir / "baseline.ts")
    errors.extend(static_errs)

    bench_ok = False
    bench_data: dict[str, Any] | None = None
    with workspace(suite_dir, target_path) as work:
        tsc_ok, tsc_err = run_tsc_for_file(work, suite_dir, timeout, allow_unsandboxed)
        if not tsc_ok:
            errors.append(f"tsc failed: {tsc_err}")

        correctness_ok, corr_out = run_correctness(work, timeout, allow_unsandboxed)
        if not correctness_ok:
            errors.append(f"correctness failed: {corr_out}")

    if correctness_ok:
        bench_ok, bench_data, bench_err = run_bench(suite_dir, target_path, timeout, allow_unsandboxed)
        if not bench_ok:
            errors.append(f"bench failed: {bench_err}")

    return {
        "task_id": task["task_id"],
        "tier": task["tier"],
        "target": str(target_path),
        "tsc_ok": tsc_ok,
        "no_any_ok": no_any_ok,
        "correctness_ok": correctness_ok,
        "bench_ok": bench_ok,
        "passed": tsc_ok and no_any_ok and correctness_ok and bench_ok,
        "p50_ms": bench_data["p50_ms"] if bench_data else None,
        "p95_ms": bench_data["p95_ms"] if bench_data else None,
        "min_ms": bench_data["min_ms"] if bench_data else None,
        "ops_per_sec": bench_data["ops_per_sec"] if bench_data else None,
        "checksum": bench_data["checksum"] if bench_data else None,
        "errors": errors,
    }


def evaluate_target(
    task: dict[str, Any], target_path: Path, timeout: int, allow_unsandboxed: bool = False, *,
    skip_baseline: bool = False,
) -> dict[str, Any]:
    """A candidate passes only with measured speedup, not merely baseline-equivalent correctness."""
    result = _evaluate_target(task, target_path, timeout, allow_unsandboxed)
    baseline_p50, speedup = None, None
    if result["bench_ok"] and not skip_baseline:
        suite_dir = PERF_DIR / task["suite_dir"]
        base_ok, base_data, base_error = run_bench(suite_dir, suite_dir / "baseline.ts", timeout, allow_unsandboxed)
        if base_ok and base_data is not None and result["p50_ms"] > 0:
            baseline_p50 = base_data["p50_ms"]
            speedup = baseline_p50 / result["p50_ms"]
        else:
            result["errors"].append(f"baseline benchmark failed: {base_error}")
    minimum = float(task.get("min_speedup", 1.5))
    speedup_ok = speedup is not None and speedup >= minimum
    if not speedup_ok:
        result["errors"].append(f"speedup {speedup!r} below required {minimum}x (measured baseline required)")
    return {**result, "passed": result["passed"] and speedup_ok, "baseline_p50_ms": baseline_p50,
            "speedup_vs_baseline": speedup, "min_speedup": minimum, "speedup_ok": speedup_ok}


def load_tasks(filter_ids: set[str] | None = None) -> list[dict[str, Any]]:
    manifest = json.loads(TASKS_PATH.read_text(encoding="utf-8"))
    tasks = manifest["tasks"]
    if filter_ids is not None:
        tasks = [t for t in tasks if t["task_id"] in filter_ids]
        found = {t["task_id"] for t in tasks}
        missing = sorted(filter_ids - found)
        if missing:
            raise SystemExit(f"Unknown task_id(s): {', '.join(missing)}")
    return tasks


def verify_all(tasks: list[dict[str, Any]], timeout: int, emit_json: bool, allow_unsandboxed: bool = False) -> int:
    t_start = time.monotonic()
    results: list[dict[str, Any]] = []
    all_ok = True

    for task in tasks:
        suite_dir = PERF_DIR / task["suite_dir"]
        baseline_res = _evaluate_target(task, suite_dir / "baseline.ts", timeout, allow_unsandboxed)
        gold_res = _evaluate_target(task, suite_dir / "gold.ts", timeout, allow_unsandboxed)

        # Also verify the suite's own tsconfig.json passes directly
        with workspace(suite_dir, suite_dir / "gold.ts") as work:
            shutil.copyfile(suite_dir / "gold.ts", work / "solution.ts")
            suite_tsc = command(work, ["tsc", "-p", "tsconfig.json"], timeout,
                                allow_unsandboxed_local_smoke=allow_unsandboxed)
        suite_tsc_ok = suite_tsc["returncode"] == 0 and not suite_tsc["timeout"]

        speedup: float | None = None
        checksum_match = False
        speedup_ok = False
        if (
            baseline_res["passed"]
            and gold_res["passed"]
            and baseline_res["p50_ms"] is not None
            and gold_res["p50_ms"] is not None
            and gold_res["p50_ms"] > 0
        ):
            speedup = round(baseline_res["p50_ms"] / gold_res["p50_ms"], 2)
            checksum_match = baseline_res["checksum"] == gold_res["checksum"]
            speedup_ok = speedup >= float(task.get("min_expected_speedup", 5.0))

        task_ok = (
            suite_tsc_ok
            and baseline_res["passed"]
            and gold_res["passed"]
            and checksum_match
            and speedup_ok
        )
        if not task_ok:
            all_ok = False

        results.append(
            {
                "task_id": task["task_id"],
                "tier": task["tier"],
                "workload": task["workload_summary"],
                "suite_tsc_ok": suite_tsc_ok,
                "baseline_passed": baseline_res["passed"],
                "gold_passed": gold_res["passed"],
                "checksum_match": checksum_match,
                "checksum": gold_res["checksum"],
                "baseline_p50_ms": baseline_res["p50_ms"],
                "gold_p50_ms": gold_res["p50_ms"],
                "gold_p95_ms": gold_res["p95_ms"],
                "speedup_vs_baseline": speedup,
                "min_expected_speedup": task.get("min_expected_speedup", 5.0),
                "speedup_ok": speedup_ok,
                "ok": task_ok,
                "baseline_errors": baseline_res["errors"],
                "gold_errors": gold_res["errors"],
            }
        )

    elapsed = round(time.monotonic() - t_start, 2)
    summary = {
        "suite": "dripwaves_ts_perf_v1",
        "total_tasks": len(results),
        "passed_tasks": sum(1 for r in results if r["ok"]),
        "all_ok": all_ok,
        "elapsed_s": elapsed,
        "results": results,
    }

    if emit_json:
        print(json.dumps(summary, indent=2))
    else:
        header = (
            f"{'Task ID':<34} {'Tier':<7} {'Base p50':>10} {'Gold p50':>10} "
            f"{'Gold p95':>10} {'Speedup':>9} {'Status':<6}"
        )
        print(header)
        print("-" * len(header))
        for r in results:
            b_p50 = f"{r['baseline_p50_ms']:.2f}ms" if r["baseline_p50_ms"] is not None else "FAIL"
            g_p50 = f"{r['gold_p50_ms']:.2f}ms" if r["gold_p50_ms"] is not None else "FAIL"
            g_p95 = f"{r['gold_p95_ms']:.2f}ms" if r["gold_p95_ms"] is not None else "FAIL"
            sp = f"{r['speedup_vs_baseline']:.1f}x" if r["speedup_vs_baseline"] is not None else "N/A"
            status = "PASS" if r["ok"] else "FAIL"
            print(
                f"{r['task_id']:<34} {r['tier']:<7} {b_p50:>10} {g_p50:>10} "
                f"{g_p95:>10} {sp:>9} {status:<6}"
            )
            if not r["ok"]:
                for err in r["baseline_errors"]:
                    print(f"  [baseline] {err}")
                for err in r["gold_errors"]:
                    print(f"  [gold]     {err}")
                if not r["suite_tsc_ok"]:
                    print("  [suite]    tsconfig.json tsc check failed")
                if not r["checksum_match"]:
                    print("  [checksum] baseline and gold checksums differ")
                if not r["speedup_ok"]:
                    print(
                        f"  [speedup]  {r['speedup_vs_baseline']}x < required "
                        f"{r['min_expected_speedup']}x"
                    )
        print("-" * len(header))
        print(
            f"Verified {summary['passed_tasks']}/{summary['total_tasks']} tasks "
            f"in {elapsed:.2f}s (all_ok={all_ok})"
        )

    return 0 if all_ok else 1


def evaluate_candidate(
    task: dict[str, Any],
    candidate_path: Path,
    timeout: int,
    skip_baseline: bool,
    allow_unsandboxed: bool = False,
) -> int:
    cand_res = evaluate_target(task, candidate_path, timeout, allow_unsandboxed, skip_baseline=skip_baseline)
    print(json.dumps(cand_res, indent=2))
    return 0 if cand_res["passed"] else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--verify-all",
        action="store_true",
        help="Verify all baselines & golds across the benchmark suite.",
    )
    parser.add_argument(
        "--task",
        help="Single task_id to evaluate a candidate against.",
    )
    parser.add_argument(
        "--candidate",
        help="Path to candidate TypeScript file to evaluate against --task.",
    )
    parser.add_argument(
        "--tasks",
        help="Comma-separated subset of task_ids for --verify-all.",
    )
    parser.add_argument(
        "--no-baseline",
        action="store_true",
        help="Skip baseline timing for diagnostics only; without measured speedup a candidate cannot pass.",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=30,
        help="Per-subprocess timeout in seconds (default: 30).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON for --verify-all.",
    )
    parser.add_argument(
        "--allow-unsandboxed-local-smoke",
        action="store_true",
        help="Run candidate code without bwrap when it is unavailable (credential-free hosts only).",
    )
    args = parser.parse_args(argv)

    if args.verify_all:
        filter_ids = (
            {x.strip() for x in args.tasks.split(",") if x.strip()}
            if args.tasks
            else None
        )
        tasks = load_tasks(filter_ids)
        return verify_all(tasks, timeout=args.timeout, emit_json=args.json,
                          allow_unsandboxed=args.allow_unsandboxed_local_smoke)

    if args.task and args.candidate:
        tasks = load_tasks({args.task})
        cand = Path(args.candidate).resolve()
        if not cand.is_file():
            raise SystemExit(f"Candidate file not found: {cand}")
        return evaluate_candidate(
            tasks[0],
            cand,
            timeout=args.timeout,
            skip_baseline=args.no_baseline,
            allow_unsandboxed=args.allow_unsandboxed_local_smoke,
        )

    parser.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
