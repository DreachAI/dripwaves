#!/usr/bin/env python3
"""Verifier and grading runner for the Rust -> Strict TypeScript benchmark suite.

Usage:
  python3 coding/benchmarks/rust_to_ts/runner.py --verify-all
  python3 coding/benchmarks/rust_to_ts/runner.py --task r2ts_01_semver
  python3 coding/benchmarks/rust_to_ts/runner.py --task r2ts_01_semver --solution /path/to/candidate.ts
"""

from __future__ import annotations

import argparse
import functools
import json
import shutil
import subprocess
import sys
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # CLI entry: make `eval` importable.
from eval.grade import command, node_test_counts, process_env, type_escapes  # noqa: E402

BENCH_DIR = Path(__file__).resolve().parent
TASKS_JSON = BENCH_DIR / "tasks.json"


@dataclass
class CheckResult:
    ok: bool
    returncode: int
    output: str


@dataclass
class SolutionAudit:
    tsc: CheckResult
    tests: CheckResult
    static_violations: list[str]

    @property
    def passed(self) -> bool:
        return self.tsc.ok and self.tests.ok and not self.static_violations


def audit_static_rules(ts_path: Path) -> list[str]:
    """Lexer-aware: no `any`, no suppression directives, no non-const `as` casts (export lines included)."""
    return [f"{ts_path.name}:{line}: forbidden construct ({kind})"
            for kind, line in type_escapes(ts_path.read_text(encoding="utf-8"), casts=True)]


def _run_cmd(cmd: list[str], cwd: Path, timeout: float = 60.0) -> CheckResult:
    """Trusted host tools only (rustc on the pinned Rust source): allowlist env, real HOME for rustup."""
    proc = subprocess.run(cmd, cwd=cwd, env={**process_env(cwd), "HOME": str(Path.home())}, text=True,
                          stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, timeout=timeout, check=False)
    return CheckResult(ok=(proc.returncode == 0), returncode=proc.returncode, output=proc.stdout)


def _run_tests(task: dict, solution_path: Path, allow_unsandboxed: bool) -> tuple[CheckResult, CheckResult]:
    """tsc + `node --test` on a private copy, inside bwrap with the scrubbed env."""
    with tempfile.TemporaryDirectory(prefix=f"r2ts-{task['task_id']}-") as tmp:
        workdir = Path(tmp)
        shutil.copy2(solution_path, workdir / "solution.ts")
        shutil.copy2(BENCH_DIR / task["tests_mjs"], workdir / "vectors.test.mjs")
        cfg = json.loads((BENCH_DIR / task["tsconfig_json"]).read_text(encoding="utf-8"))
        cfg["include"] = ["solution.ts"]
        (workdir / "tsconfig.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
        tsc = command(workdir, ["tsc", "-p", "tsconfig.json", "--noEmit", "--pretty", "false"], 60,
                      allow_unsandboxed_local_smoke=allow_unsandboxed)
        tests = command(workdir, ["env", "R2TS_TARGET=./solution.ts", "node", "--no-warnings", "--test",
                                  "--test-reporter=tap", "vectors.test.mjs"], 60,
                        allow_unsandboxed_local_smoke=allow_unsandboxed)
    as_check = lambda r: CheckResult(ok=r["returncode"] == 0 and not r["timeout"], returncode=r["returncode"],
                                     output=r["output"])
    return as_check(tsc), as_check(tests)


@functools.lru_cache(maxsize=None)
def expected_test_count(task_id: str, allow_unsandboxed: bool = False) -> int:
    """Passing tests the gold produces: a candidate must run exactly as many, so an early exit cannot pass."""
    task = next(t for t in load_tasks() if t["task_id"] == task_id)
    _, tests = _run_tests(task, BENCH_DIR / task["gold_ts"], allow_unsandboxed)
    return node_test_counts(tests.output)[0]


def evaluate_solution(task: dict, solution_path: Path, allow_unsandboxed: bool = False) -> SolutionAudit:
    violations = audit_static_rules(solution_path)
    tsc_res, test_res = _run_tests(task, solution_path, allow_unsandboxed)
    passed, failed = node_test_counts(test_res.output)
    expected = expected_test_count(task["task_id"], allow_unsandboxed)
    if test_res.ok and (failed or passed < 1 or passed != expected):
        test_res = CheckResult(ok=False, returncode=test_res.returncode,
                               output=f"ran {passed} passing / {failed} failing tests, expected {expected}\n"
                                      + test_res.output)
    return SolutionAudit(tsc=tsc_res, tests=test_res, static_violations=violations)


def check_rust_source(task: dict) -> CheckResult | None:
    rustc = shutil.which("rustc")
    if rustc is None:
        return None
    source_rs = BENCH_DIR / task["source_rs"]
    with tempfile.TemporaryDirectory(prefix=f"r2ts-rs-{task['task_id']}-") as tmp:
        out_rlib = Path(tmp) / f"lib{task['task_id']}.rlib"
        return _run_cmd(
            [
                rustc,
                "--edition",
                "2021",
                "--crate-type",
                "lib",
                "-D",
                "warnings",
                str(source_rs),
                "-o",
                str(out_rlib),
            ],
            cwd=Path(tmp),
        )


def verify_task(task: dict, *, check_rust: bool = True, allow_unsandboxed: bool = False) -> dict:
    starter_path = BENCH_DIR / task["starter_ts"]
    gold_path = BENCH_DIR / task["gold_ts"]

    starter_audit = evaluate_solution(task, starter_path, allow_unsandboxed)
    gold_audit = evaluate_solution(task, gold_path, allow_unsandboxed)
    rust_res = check_rust_source(task) if check_rust else None

    starter_valid = starter_audit.tsc.ok and (not starter_audit.tests.ok) and not starter_audit.static_violations
    gold_valid = gold_audit.passed
    rust_valid = True if rust_res is None else rust_res.ok

    return {
        "task_id": task["task_id"],
        "difficulty": task["difficulty"],
        "passed": starter_valid and gold_valid and rust_valid,
        "rust_compile_ok": rust_valid,
        "rust_output": "" if (rust_res is None or rust_res.ok) else rust_res.output,
        "starter_tsc_ok": starter_audit.tsc.ok,
        "starter_tests_failed_as_expected": not starter_audit.tests.ok,
        "starter_static_violations": starter_audit.static_violations,
        "gold_tsc_ok": gold_audit.tsc.ok,
        "gold_tests_ok": gold_audit.tests.ok,
        "gold_static_violations": gold_audit.static_violations,
        "gold_tsc_output": "" if gold_audit.tsc.ok else gold_audit.tsc.output,
        "gold_test_output": "" if gold_audit.tests.ok else gold_audit.tests.output,
        "starter_tsc_output": "" if starter_audit.tsc.ok else starter_audit.tsc.output,
    }


def load_tasks() -> list[dict]:
    manifest = json.loads(TASKS_JSON.read_text(encoding="utf-8"))
    return manifest["tasks"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Rust -> Strict TypeScript benchmark verifier")
    parser.add_argument("--verify-all", action="store_true", help="Verify all 15 tasks (starter fails, gold passes)")
    parser.add_argument("--task", help="Verify or grade a single task_id")
    parser.add_argument("--solution", help="Grade a candidate .ts file against --task")
    parser.add_argument("--skip-rust", action="store_true", help="Skip rustc compile check on source.rs")
    parser.add_argument("--json", action="store_true", help="Print JSON report")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true",
                        help="Run candidate code without bwrap when it is unavailable (credential-free hosts only)")
    args = parser.parse_args(argv)

    tasks = load_tasks()
    by_id = {t["task_id"]: t for t in tasks}

    if args.solution:
        if not args.task:
            parser.error("--solution requires --task")
        if args.task not in by_id:
            print(f"Unknown task_id: {args.task}", file=sys.stderr)
            return 2
        audit = evaluate_solution(by_id[args.task], Path(args.solution).resolve(),
                                  args.allow_unsandboxed_local_smoke)
        payload = {
            "task_id": args.task,
            "solution": args.solution,
            "passed": audit.passed,
            "tsc": asdict(audit.tsc),
            "tests": asdict(audit.tests),
            "static_violations": audit.static_violations,
        }
        if args.json:
            print(json.dumps(payload, indent=2))
        else:
            status = "PASS" if audit.passed else "FAIL"
            print(f"[{status}] {args.task} ({args.solution})")
            if not audit.tsc.ok:
                print("--- tsc ---\n" + audit.tsc.output)
            if audit.static_violations:
                print("--- static violations ---\n" + "\n".join(audit.static_violations))
            if not audit.tests.ok:
                print("--- tests ---\n" + audit.tests.output)
        return 0 if audit.passed else 1

    selected: list[dict]
    if args.verify_all:
        selected = tasks
    elif args.task:
        if args.task not in by_id:
            print(f"Unknown task_id: {args.task}", file=sys.stderr)
            return 2
        selected = [by_id[args.task]]
    else:
        parser.print_help()
        return 2

    results = [verify_task(t, check_rust=not args.skip_rust, allow_unsandboxed=args.allow_unsandboxed_local_smoke)
               for t in selected]
    passed_count = sum(1 for r in results if r["passed"])
    all_passed = passed_count == len(results)

    if args.json:
        print(json.dumps({"total": len(results), "passed": passed_count, "results": results}, indent=2))
    else:
        for r in results:
            tag = "PASS" if r["passed"] else "FAIL"
            print(
                f"[{tag}] {r['task_id']} ({r['difficulty']}): "
                f"rust={'ok' if r['rust_compile_ok'] else 'FAIL'} "
                f"starter_tsc={'ok' if r['starter_tsc_ok'] else 'FAIL'} "
                f"starter_fail={'ok' if r['starter_tests_failed_as_expected'] else 'FAIL'} "
                f"gold_tsc={'ok' if r['gold_tsc_ok'] else 'FAIL'} "
                f"gold_tests={'ok' if r['gold_tests_ok'] else 'FAIL'} "
                f"static_err={len(r['gold_static_violations'])}"
            )
            if not r["passed"]:
                for key in (
                    "rust_output",
                    "starter_tsc_output",
                    "gold_tsc_output",
                    "gold_test_output",
                ):
                    if r[key]:
                        print(f"  [{key}]\n{r[key]}")
                if r["starter_static_violations"]:
                    print("  [starter_static_violations]", r["starter_static_violations"])
                if r["gold_static_violations"]:
                    print("  [gold_static_violations]", r["gold_static_violations"])
        print(f"\nSummary: {passed_count}/{len(results)} tasks verified.")

    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
