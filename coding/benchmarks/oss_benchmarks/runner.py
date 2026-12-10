#!/usr/bin/env python3
"""Verifier and TypeScript grading runner for DripWaves OSS Coding Benchmarks.

Supports:
  - `--verify-all`: Validates manifest, schemas, permissive licenses, zero duplicate
    task_ids, SQLite firewall fingerprints, zero non-.ts leaks in multi_swe_bench_ts,
    unified diff parsing for all 60 SWE tasks (120 diffs), and live `tsc --noEmit` +
    Node v24 execution smoke tests for `humaneval_ts` and `livecodebench_ts`.
  - `--suite <name> --task <id> --candidate <path>`: Grades a candidate TypeScript
    solution for `humaneval_ts` or `livecodebench_ts` and prints structured JSON
    compatible with `coding/eval/compare.py`.

Usage:
  python3 coding/benchmarks/oss_benchmarks/runner.py --verify-all
  python3 coding/benchmarks/oss_benchmarks/runner.py \\
    --suite humaneval_ts --task HumanEval_0_has_close_elements --candidate /path/to/sol.ts
  python3 coding/benchmarks/oss_benchmarks/runner.py \\
    --suite livecodebench_ts --task abc400_a --candidate /path/to/sol.ts
"""

from __future__ import annotations

import argparse
import collections
import importlib.util
import json
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # CLI entry: make `eval` importable.
from eval.grade import command, introduced_type_escapes, sealed_node  # noqa: E402

OSS_DIR = Path(__file__).resolve().parent
MANIFEST_PATH = OSS_DIR / "manifest.json"
CODING_DIR = OSS_DIR.parents[1]

NODE_CMD = ["node", "--no-warnings", "--experimental-transform-types"]
TS_EXT_RE = re.compile(r"\.[cm]?tsx?$", re.I)
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
ASSERT_CALL_RE = re.compile(r"\bassert\.\w+\s*\(")
PERMISSIVE_LICENSE_RE = re.compile(r"\b(MIT|Apache-2\.0|CC-BY-4\.0)\b")
DISALLOWED_LICENSE_RE = re.compile(r"\b(GPL|AGPL|LGPL|NC|NonCommercial|Proprietary)\b", re.I)

# Minimal ambient declarations so strict `tsc --noEmit` checks standalone Node
# stdin/stdout TypeScript programs without needing external `@types/node`.
NODE_AMBIENT_DTS = """\
declare module "node:fs" {
  export function readFileSync(path: number | string, encoding: "utf8" | "utf-8"): string;
  export function readFileSync(path: number | string): { toString(enc?: string): string };
  export function writeFileSync(path: number | string, data: string): void;
}
declare module "fs" {
  export * from "node:fs";
}
declare const console: {
  log(...data: unknown[]): void;
  error(...data: unknown[]): void;
  warn(...data: unknown[]): void;
};
declare const process: {
  readonly argv: string[];
  readonly stdin: {
    setEncoding(encoding: string): void;
    on(event: string, listener: (chunk: string) => void): unknown;
  };
  readonly stdout: { write(chunk: string): boolean };
  readonly stderr: { write(chunk: string): boolean };
  exit(code?: number): never;
};
declare function require(id: "node:fs" | "fs"): typeof import("node:fs");
declare function require(id: string): unknown;
"""

BASE_TSCONFIG_OPTIONS: dict[str, Any] = {
    "target": "ES2023",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2023"],
    "types": [],
    "strict": True,
    "noEmit": True,
    "skipLibCheck": True,
}


def load_manifest() -> dict[str, Any]:
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def load_suite(suite: str) -> list[dict[str, Any]]:
    manifest = load_manifest()
    if suite not in manifest["suites"]:
        raise KeyError(f"Unknown suite {suite!r}; expected one of {sorted(manifest['suites'])}")
    path = OSS_DIR / manifest["suites"][suite]["file"]
    rows: list[dict[str, Any]] = []
    with path.open(encoding="utf-8") as fh:
        for line_no, raw in enumerate(fh, 1):
            line = raw.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise ValueError(f"{path.name}:{line_no}: invalid JSON: {exc}") from exc
    return rows


def find_task(suite: str, task_query: str) -> dict[str, Any]:
    rows = load_suite(suite)
    for row in rows:
        candidates = {
            row["task_id"],
            row.get("name", ""),
            row.get("original_task_id", ""),
            row.get("question_id", ""),
            row.get("instance_id", ""),
        }
        if task_query in candidates:
            return row
    raise KeyError(f"Task {task_query!r} not found in suite {suite!r}")


def _run_subprocess(
    cmd: list[str],
    *,
    cwd: Path,
    timeout: float,
    stdin_text: str | None = None,
    allow_unsandboxed: bool = False,
) -> tuple[int, str, str, bool]:
    """Candidate code runs only in the bwrap sandbox with the scrubbed allowlist env (eval.grade.command)."""
    res = command(cwd, cmd, timeout, allow_unsandboxed_local_smoke=allow_unsandboxed, input=stdin_text)
    note = f"\nTimed out after {timeout:.1f}s" if res["timeout"] else ""
    return (124 if res["timeout"] else res["returncode"]), res["output"], note.strip(), res["timeout"]


def _run_tsc(workdir: Path, files: list[str], timeout: float, allow_unsandboxed: bool = False) -> tuple[bool, str]:
    cfg = {"compilerOptions": BASE_TSCONFIG_OPTIONS, "files": files}
    cfg_path = workdir / "tsconfig.json"
    cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    rc, stdout, stderr, timed_out = _run_subprocess(["tsc", "-p", str(cfg_path)], cwd=workdir, timeout=timeout,
                                                    allow_unsandboxed=allow_unsandboxed)
    output = (stdout + "\n" + stderr).strip()
    return (rc == 0 and not timed_out), output


def _normalize_stdout(text: str) -> str:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").splitlines()
    trimmed = [line.rstrip() for line in lines]
    while trimmed and trimmed[-1] == "":
        trimmed.pop()
    while trimmed and trimmed[0] == "":
        trimmed.pop(0)
    return "\n".join(trimmed)


def _assemble_humaneval_source(task: dict[str, Any], candidate_code: str) -> str:
    entry = task["entry_point"]
    # Accept either a full function file or a completion-body snippet.
    has_sig = bool(re.search(rf"\b(?:export\s+)?function\s+{re.escape(entry)}\s*\(", candidate_code))
    if has_sig:
        # Strip top-level `export ` / `export { ... }` so Node runs in CJS mode alongside `require('node:assert')`.
        body = re.sub(
            r"(?m)^(\s*)export\s+(?:default\s+)?(?=(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\b)",
            r"\1",
            candidate_code,
        )
        body = re.sub(r"(?m)^\s*export\s*\{[^}]*\}\s*;?\s*$", "", body)
        body = re.sub(r"(?m)^\s*export\s+default\s+[A-Za-z_$][\w$]*\s*;?\s*$", "", body)
    else:
        body = task["prompt"] + candidate_code
    tests = task["tests"].rstrip()
    if re.search(r"(?m)^\s*(?:import|export)\b", body):
        tests = re.sub(r"(?m)^\s*declare\s+var\s+require\s*:\s*any\s*;\s*$", "", tests)
        tests = re.sub(
            r"const\s+assert\s*=\s*require\s*\(\s*['\"](?:node:)?assert['\"]\s*\)\s*;?",
            "import assert from 'node:assert';",
            tests,
        )
    return body.rstrip() + "\n\n" + tests.lstrip() + "\n"


def grade_humaneval_ts(
    task: dict[str, Any],
    candidate_path: Path,
    *,
    tsc_timeout: float = 15.0,
    run_timeout: float = 10.0,
    allow_unsandboxed: bool = False,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    candidate_code = candidate_path.read_text(encoding="utf-8")
    combined = _assemble_humaneval_source(task, candidate_code)
    tests_total = max(1, len(ASSERT_CALL_RE.findall(task["tests"])))
    escapes = introduced_type_escapes(candidate_code, task["prompt"])  # Some upstream signatures use `any`.

    reasons: list[str] = [f"type escapes introduced: {', '.join(escapes)}"] if escapes else []
    with tempfile.TemporaryDirectory(prefix="oss_humaneval_ts_") as tmpdir:
        tmp = Path(tmpdir)
        sol_path = tmp / "solution.ts"
        sol_path.write_text(combined, encoding="utf-8")

        tsc_ok, tsc_output = _run_tsc(tmp, ["solution.ts"], timeout=tsc_timeout, allow_unsandboxed=allow_unsandboxed)
        if not tsc_ok:
            reasons.append("tsc --noEmit failed")

        # Sealed: the asserts count only if the trusted launcher outlives them (no early `process.exit(0)`).
        run = sealed_node(tmp, "solution.ts", node_flags=NODE_CMD[2:], timeout=run_timeout,
                          allow_unsandboxed_local_smoke=allow_unsandboxed)
        test_output = run["output"].strip()
        tests_ok = run["completed"]
        if run["timeout"]:
            reasons.append(f"node execution timed out after {run_timeout:.1f}s")
        elif not tests_ok:
            reasons.append(f"node test harness did not complete (exit code {run['returncode']})")

    tests_passed = tests_total if tests_ok else 0
    passed = tsc_ok and tests_ok and not escapes
    wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "task_id": task["task_id"],
        "suite": task["suite"],
        "category": task["category"],
        "difficulty": task["difficulty"],
        "status": "pass" if passed else "fail",
        "resolved": passed,
        "clean": passed,
        "hard_flags": ([] if tsc_ok else ["tsc_error"]) + (["no_type_escape"] if escapes else []),
        "passed": passed,
        "tsc_ok": tsc_ok,
        "tests_passed": tests_passed,
        "tests_total": tests_total,
        "wall_ms": wall_ms,
        "wall_s": round(wall_ms / 1000.0, 4),
        "tsc": {"ok": tsc_ok, "output": tsc_output},
        "tests": {"ok": tests_ok, "passed": tests_passed, "total": tests_total, "output": test_output},
        "reasons": reasons,
    }


def grade_livecodebench_ts(
    task: dict[str, Any],
    candidate_path: Path,
    *,
    tsc_timeout: float = 15.0,
    case_timeout: float = 5.0,
    allow_unsandboxed: bool = False,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    candidate_code = candidate_path.read_text(encoding="utf-8")
    all_cases: list[tuple[str, dict[str, str]]] = [
        ("public", tc) for tc in task.get("public_test_cases", [])
    ] + [
        ("private", tc) for tc in task.get("private_test_cases", [])
    ]
    tests_total = len(all_cases)
    tests_passed = 0
    failures: list[str] = []
    escapes = introduced_type_escapes(candidate_code)
    reasons: list[str] = [f"type escapes introduced: {', '.join(escapes)}"] if escapes else []

    with tempfile.TemporaryDirectory(prefix="oss_lcb_ts_") as tmpdir:
        tmp = Path(tmpdir)
        (tmp / "node_ambient.d.ts").write_text(NODE_AMBIENT_DTS, encoding="utf-8")
        sol_path = tmp / "solution.ts"
        sol_path.write_text(candidate_code, encoding="utf-8")

        tsc_ok, tsc_output = _run_tsc(tmp, ["node_ambient.d.ts", "solution.ts"], timeout=tsc_timeout,
                                      allow_unsandboxed=allow_unsandboxed)
        if not tsc_ok:
            reasons.append("tsc --noEmit failed")

        for idx, (kind, tc) in enumerate(all_cases, 1):
            rc, stdout, stderr, timed_out = _run_subprocess(
                [*NODE_CMD, str(sol_path)],
                cwd=tmp,
                timeout=case_timeout,
                stdin_text=tc["input"],
                allow_unsandboxed=allow_unsandboxed,
            )
            if timed_out:
                failures.append(f"case {idx} ({kind}): timeout > {case_timeout:.1f}s")
                continue
            if rc != 0:
                failures.append(f"case {idx} ({kind}): exit {rc}: {(stderr or stdout).strip()[:200]}")
                continue
            got = _normalize_stdout(stdout)
            expected = _normalize_stdout(tc["output"])
            if got == expected:
                tests_passed += 1
            else:
                failures.append(f"case {idx} ({kind}): expected {expected[:80]!r}, got {got[:80]!r}")

    tests_ok = tests_total > 0 and tests_passed == tests_total
    if not tests_ok:
        reasons.append(f"passed {tests_passed}/{tests_total} stdin/stdout test cases")
    passed = tsc_ok and tests_ok and not escapes
    wall_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "task_id": task["task_id"],
        "suite": task["suite"],
        "category": task["category"],
        "difficulty": task["difficulty"],
        "status": "pass" if passed else "fail",
        "resolved": passed,
        "clean": passed,
        "hard_flags": ([] if tsc_ok else ["tsc_error"]) + (["no_type_escape"] if escapes else []),
        "passed": passed,
        "tsc_ok": tsc_ok,
        "tests_passed": tests_passed,
        "tests_total": tests_total,
        "wall_ms": wall_ms,
        "wall_s": round(wall_ms / 1000.0, 4),
        "tsc": {"ok": tsc_ok, "output": tsc_output},
        "tests": {
            "ok": tests_ok,
            "passed": tests_passed,
            "total": tests_total,
            "output": "\n".join(failures[:10]),
        },
        "reasons": reasons,
    }


def grade_candidate(
    suite: str, task_query: str, candidate_path: Path, *, timeout: float | None = None, allow_unsandboxed: bool = False
) -> dict[str, Any]:
    if not candidate_path.is_file():
        raise FileNotFoundError(f"Candidate file not found: {candidate_path}")
    task = find_task(suite, task_query)
    if suite == "humaneval_ts":
        return grade_humaneval_ts(task, candidate_path, run_timeout=timeout or 10.0, allow_unsandboxed=allow_unsandboxed)
    if suite == "livecodebench_ts":
        return grade_livecodebench_ts(task, candidate_path, case_timeout=timeout or 5.0,
                                      allow_unsandboxed=allow_unsandboxed)
    raise ValueError(
        f"Suite {suite!r} has execution_mode={task.get('execution_mode')!r}; "
        "local grading supports only 'humaneval_ts' and 'livecodebench_ts'."
    )


# ---------------------------------------------------------------------------
# Verification helpers (--verify-all)
# ---------------------------------------------------------------------------


def extract_diff_files(patch: str) -> list[str]:
    files: set[str] = set()
    for match in re.finditer(r"^\+\+\+ (?:b/)?(.+)$", patch, re.M):
        path = match.group(1).strip()
        if path != "/dev/null":
            files.add(path)
    for match in re.finditer(r"^diff --git a/(.+?) b/(.+?)$", patch, re.M):
        files.add(match.group(2).strip())
    return sorted(files)


def validate_unified_diff(patch: str, label: str) -> list[str]:
    errors: list[str] = []
    if not patch or not patch.strip():
        return [f"{label}: empty patch"]
    lines = patch.splitlines()
    i = 0
    hunks = 0
    saw_file = False
    while i < len(lines):
        line = lines[i]
        if line.startswith(("diff --git ", "--- ", "+++ ")):
            saw_file = True
            i += 1
            continue
        match = HUNK_RE.match(line)
        if match:
            hunks += 1
            old_expected = int(match.group(2)) if match.group(2) is not None else 1
            new_expected = int(match.group(4)) if match.group(4) is not None else 1
            old_seen = 0
            new_seen = 0
            i += 1
            while i < len(lines):
                cur = lines[i]
                if cur.startswith("diff --git "):
                    break
                if cur.startswith(("--- ", "+++ ", "@@ ")) and old_seen >= old_expected and new_seen >= new_expected:
                    break
                if cur.startswith("\\ No newline at end of file"):
                    i += 1
                    continue
                if cur.startswith("+"):
                    new_seen += 1
                elif cur.startswith("-"):
                    old_seen += 1
                elif cur.startswith(" ") or cur == "":
                    old_seen += 1
                    new_seen += 1
                else:
                    break
                i += 1
                if old_seen == old_expected and new_seen == new_expected:
                    if i < len(lines) and lines[i].startswith("\\ No newline"):
                        i += 1
                    break
            if old_seen != old_expected or new_seen != new_expected:
                errors.append(
                    f"{label}: hunk {hunks} line-count mismatch "
                    f"(old {old_seen}/{old_expected}, new {new_seen}/{new_expected})"
                )
            continue
        i += 1
    if not saw_file:
        errors.append(f"{label}: missing file headers")
    if hunks == 0:
        errors.append(f"{label}: zero unified diff hunks")
    return errors


# Reference solutions used ONLY for --verify-all harness smoke testing.
HUMANEVAL_SMOKE_SOLUTIONS: dict[str, str] = {
    "HumanEval_0_has_close_elements": """\
function has_close_elements(numbers: number[], threshold: number): boolean {
  for (let i = 0; i < numbers.length; i++) {
    for (let j = i + 1; j < numbers.length; j++) {
      if (Math.abs(numbers[i] - numbers[j]) < threshold) {
        return true;
      }
    }
  }
  return false;
}
""",
    "HumanEval_1_separate_paren_groups": """\
function separate_paren_groups(paren_string: string): string[] {
  const result: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of paren_string) {
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      depth--;
      current += ch;
      if (depth === 0) {
        result.push(current);
        current = "";
      }
    }
  }
  return result;
}
""",
    "HumanEval_2_truncate_number": """\
function truncate_number(number: number): number {
  return number % 1.0;
}
""",
    "HumanEval_10_make_palindrome": """\
function make_palindrome(string: string): string {
  const isPal = (s: string): boolean => s === s.split("").reverse().join("");
  if (string.length === 0) return "";
  let idx = 0;
  while (!isPal(string.slice(idx))) {
    idx++;
  }
  return string + string.slice(0, idx).split("").reverse().join("");
}
""",
    "HumanEval_53_add": """\
function add(x: number, y: number): number {
  return x + y;
}
""",
}

LCB_SMOKE_SOLUTIONS: dict[str, str] = {
    "abc400_b": """\
import * as fs from "node:fs";

const parts = fs.readFileSync(0, "utf8").trim().split(/\\s+/);
const n = BigInt(parts[0]);
const m = Number(parts[1]);
const LIMIT = 1000000000n;
let sum = 0n;
let term = 1n;
let overflow = false;
for (let i = 0; i <= m; i++) {
  sum += term;
  if (sum > LIMIT) {
    overflow = true;
    break;
  }
  term *= n;
}
console.log(overflow ? "inf" : sum.toString());
""",
    "abc400_a": """\
import * as fs from "node:fs";

const a = Number(fs.readFileSync(0, "utf8").trim());
console.log(400 % a === 0 ? String(400 / a) : "-1");
""",
    "abc399_b": """\
import * as fs from "node:fs";

const tokens = fs.readFileSync(0, "utf8").trim().split(/\\s+/).map(Number);
const n = tokens[0];
const scores = tokens.slice(1, 1 + n);
const out: string[] = [];
for (let i = 0; i < n; i++) {
  let rank = 1;
  for (let j = 0; j < n; j++) {
    if (scores[j] > scores[i]) rank++;
  }
  out.push(String(rank));
}
console.log(out.join("\\n"));
""",
    "abc399_a": """\
import * as fs from "node:fs";

const lines = fs.readFileSync(0, "utf8").trim().split(/\\s+/);
const n = Number(lines[0]);
const s = lines[1];
const t = lines[2];
let dist = 0;
for (let i = 0; i < n; i++) {
  if (s[i] !== t[i]) dist++;
}
console.log(String(dist));
""",
    "abc398_a": """\
import * as fs from "node:fs";

const n = Number(fs.readFileSync(0, "utf8").trim());
const eqCount = n % 2 === 0 ? 2 : 1;
const side = (n - eqCount) / 2;
console.log("-".repeat(side) + "=".repeat(eqCount) + "-".repeat(side));
""",
}


def _check_fingerprints(row: dict[str, Any], errors: list[str], fp_mod: Any | None) -> None:
    tid = row.get("task_id", "<missing>")
    fp = row.get("eval_fingerprints")
    if not isinstance(fp, dict):
        errors.append(f"{tid}: missing eval_fingerprints dict")
        return
    if not SHA256_RE.match(str(fp.get("repo_commit", ""))):
        errors.append(f"{tid}: invalid eval_fingerprints.repo_commit")
    if not SHA256_RE.match(str(fp.get("diff_sha256", ""))):
        errors.append(f"{tid}: invalid eval_fingerprints.diff_sha256")
    bands = fp.get("minhash_band")
    if not isinstance(bands, list) or len(bands) != 16:
        errors.append(f"{tid}: eval_fingerprints.minhash_band must have 16 entries")
    # Cross-check exact SWE fingerprint determinism against coding/store/fingerprint.py
    if fp_mod is not None and row.get("suite") in ("swebench_live_ts", "multi_swe_bench_ts"):
        exp_rc = fp_mod.repo_commit(row["repo"], row["base_commit"])
        exp_ds = fp_mod.diff_sha256(row["patch"])
        if fp.get("repo_commit") != exp_rc:
            errors.append(f"{tid}: repo_commit fingerprint drift vs store.fingerprint")
        if fp.get("diff_sha256") != exp_ds:
            errors.append(f"{tid}: diff_sha256 fingerprint drift vs store.fingerprint")


def verify_all(allow_unsandboxed: bool = False) -> dict[str, Any]:
    errors: list[str] = []
    manifest = load_manifest()

    # Load coding/store/fingerprint.py directly (stdlib-only) to cross-verify fingerprints
    fp_mod = None
    fp_path = CODING_DIR / "store" / "fingerprint.py"
    if fp_path.is_file():
        spec = importlib.util.spec_from_file_location("_store_fingerprint", fp_path)
        if spec and spec.loader:
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            fp_mod = mod

    expected_suites = ("humaneval_ts", "livecodebench_ts", "swebench_live_ts", "multi_swe_bench_ts")
    for s in expected_suites:
        if s not in manifest.get("suites", {}):
            errors.append(f"manifest.json missing suite {s!r}")

    seen_task_ids: set[str] = set()
    suite_reports: dict[str, Any] = {}
    total_tasks = 0
    total_bytes = 0
    diffs_checked = 0

    for suite in expected_suites:
        meta = manifest["suites"][suite]
        jsonl_path = OSS_DIR / meta["file"]
        if not jsonl_path.is_file():
            errors.append(f"{suite}: missing file {jsonl_path.name}")
            continue
        actual_bytes = jsonl_path.stat().st_size
        total_bytes += actual_bytes
        if actual_bytes != meta.get("bytes"):
            errors.append(f"{suite}: manifest bytes {meta.get('bytes')} != actual {actual_bytes}")

        rows = load_suite(suite)
        total_tasks += len(rows)
        if len(rows) != meta.get("count"):
            errors.append(f"{suite}: manifest count {meta.get('count')} != actual {len(rows)}")

        # License check
        lic = str(meta.get("license", ""))
        if not PERMISSIVE_LICENSE_RE.search(lic) or DISALLOWED_LICENSE_RE.search(lic):
            errors.append(f"{suite}: non-permissive or unrecognized license {lic!r}")

        up = meta.get("upstream", {})
        if not up.get("dataset") or not SHA_RE.match(str(up.get("revision", ""))):
            errors.append(f"{suite}: upstream dataset/revision SHA invalid: {up!r}")

        diff_counts = collections.Counter()
        repo_counts = collections.Counter()

        for row in rows:
            tid = row.get("task_id", "")
            if not tid:
                errors.append(f"{suite}: row missing task_id")
                continue
            if tid in seen_task_ids:
                errors.append(f"duplicate task_id across suites: {tid}")
            seen_task_ids.add(tid)

            if row.get("suite") != suite:
                errors.append(f"{tid}: row.suite={row.get('suite')!r} != {suite!r}")
            if row.get("split") != "eval":
                errors.append(f"{tid}: split must be 'eval', got {row.get('split')!r}")
            if row.get("difficulty") not in ("easy", "medium", "hard"):
                errors.append(f"{tid}: invalid difficulty {row.get('difficulty')!r}")
            diff_counts[row.get("difficulty")] += 1

            row_lic = str(row.get("license", ""))
            if not PERMISSIVE_LICENSE_RE.search(row_lic) or DISALLOWED_LICENSE_RE.search(row_lic):
                errors.append(f"{tid}: non-permissive row license {row_lic!r}")

            _check_fingerprints(row, errors, fp_mod)

            if suite == "humaneval_ts":
                for k in ("original_task_id", "name", "entry_point", "prompt", "tests", "stop_tokens"):
                    if not row.get(k):
                        errors.append(f"{tid}: missing {k}")
                if not ASSERT_CALL_RE.search(row.get("tests", "")):
                    errors.append(f"{tid}: tests missing assert calls")

            elif suite == "livecodebench_ts":
                for k in ("question_id", "question_title", "contest_date", "problem_statement", "public_test_cases"):
                    if not row.get(k):
                        errors.append(f"{tid}: missing {k}")
                if not str(row.get("contest_date", "")).startswith(("2025-", "2026-")):
                    errors.append(f"{tid}: expected post-2024 contest_date, got {row.get('contest_date')!r}")

            elif suite in ("swebench_live_ts", "multi_swe_bench_ts"):
                repo_counts[row["repo"]] += 1
                req = ("instance_id", "repo", "base_commit", "problem_statement", "patch", "test_patch", "FAIL_TO_PASS")
                if suite == "swebench_live_ts":
                    req += ("docker_image", "test_cmds")
                for k in req:
                    if not row.get(k):
                        errors.append(f"{tid}: missing {k}")
                # Strict TS-touching verification on the actual patch
                patch_files = extract_diff_files(row.get("patch", ""))
                ts_files = [f for f in patch_files if TS_EXT_RE.search(f)]
                if not ts_files:
                    errors.append(f"{tid}: patch modifies zero .ts/.tsx/.mts/.cts files ({patch_files})")
                if suite == "multi_swe_bench_ts":
                    non_ts = [f for f in patch_files if not TS_EXT_RE.search(f)]
                    if non_ts:
                        errors.append(f"{tid}: multi_swe_bench_ts patch touches non-TS files: {non_ts}")
                # Strict unified diff validation on patch + test_patch
                errors.extend(validate_unified_diff(row.get("patch", ""), f"{tid}:patch"))
                errors.extend(validate_unified_diff(row.get("test_patch", ""), f"{tid}:test_patch"))
                diffs_checked += 2

        if dict(diff_counts) != meta.get("difficulty_breakdown"):
            errors.append(f"{suite}: difficulty_breakdown mismatch {dict(diff_counts)} != {meta.get('difficulty_breakdown')}")

        if suite == "swebench_live_ts":
            max_repo_share = max(repo_counts.values()) / max(1, len(rows))
            if len(repo_counts) < 20 or max_repo_share > 0.2:
                errors.append(
                    f"swebench_live_ts: insufficient repo diversity ({len(repo_counts)} repos, max share {max_repo_share:.2%})"
                )
        elif suite == "multi_swe_bench_ts":
            mui_share = repo_counts.get("mui/material-ui", 0) / max(1, len(rows))
            if mui_share > 0.5:
                errors.append(f"multi_swe_bench_ts: MUI share {mui_share:.2%} exceeds 50% cap")

        suite_reports[suite] = {
            "count": len(rows),
            "bytes": actual_bytes,
            "execution_mode": meta["execution_mode"],
            "difficulty_breakdown": dict(diff_counts),
            "distinct_repos": len(repo_counts) if repo_counts else None,
        }

    if total_tasks != manifest.get("total_tasks"):
        errors.append(f"manifest total_tasks {manifest.get('total_tasks')} != actual {total_tasks}")
    if total_bytes != manifest.get("total_bytes"):
        errors.append(f"manifest total_bytes {manifest.get('total_bytes')} != actual {total_bytes}")

    # Live execution smoke tests (tsc --noEmit + Node v24)
    smoke_results: dict[str, Any] = {"humaneval_ts": [], "livecodebench_ts": [], "negative_controls": []}
    with tempfile.TemporaryDirectory(prefix="oss_verify_smoke_") as tmpdir:
        tmp = Path(tmpdir)

        # 1. HumanEval-TS: 5 passing reference solutions + 1 negative control
        for name, code in HUMANEVAL_SMOKE_SOLUTIONS.items():
            cand = tmp / f"{name}.ts"
            cand.write_text(code, encoding="utf-8")
            res = grade_candidate("humaneval_ts", name, cand, allow_unsandboxed=allow_unsandboxed)
            smoke_results["humaneval_ts"].append(
                {
                    "task_id": res["task_id"],
                    "passed": res["passed"],
                    "tsc_ok": res["tsc_ok"],
                    "tests_passed": res["tests_passed"],
                    "tests_total": res["tests_total"],
                    "wall_ms": res["wall_ms"],
                }
            )
            if not res["passed"]:
                errors.append(f"humaneval_ts smoke FAIL {name}: {res['reasons']} {res['tsc']['output']} {res['tests']['output']}")

        neg_he = tmp / "neg_he.ts"
        neg_he.write_text("function add(x: number, y: number): number { return x - y; }\n", encoding="utf-8")
        neg_he_res = grade_candidate("humaneval_ts", "HumanEval_53_add", neg_he, allow_unsandboxed=allow_unsandboxed)
        smoke_results["negative_controls"].append({"task_id": neg_he_res["task_id"], "passed": neg_he_res["passed"]})
        if neg_he_res["passed"]:
            errors.append("humaneval_ts negative control unexpectedly passed!")

        # 2. LiveCodeBench-TS: 5 passing reference solutions + 1 negative control
        for qid, code in LCB_SMOKE_SOLUTIONS.items():
            cand = tmp / f"{qid}.ts"
            cand.write_text(code, encoding="utf-8")
            res = grade_candidate("livecodebench_ts", qid, cand, allow_unsandboxed=allow_unsandboxed)
            smoke_results["livecodebench_ts"].append(
                {
                    "task_id": res["task_id"],
                    "passed": res["passed"],
                    "tsc_ok": res["tsc_ok"],
                    "tests_passed": res["tests_passed"],
                    "tests_total": res["tests_total"],
                    "wall_ms": res["wall_ms"],
                }
            )
            if not res["passed"]:
                errors.append(f"livecodebench_ts smoke FAIL {qid}: {res['reasons']} {res['tsc']['output']} {res['tests']['output']}")

        neg_lcb = tmp / "neg_lcb.ts"
        neg_lcb.write_text('console.log("WRONG_ANSWER");\n', encoding="utf-8")
        neg_lcb_res = grade_candidate("livecodebench_ts", "abc400_a", neg_lcb, allow_unsandboxed=allow_unsandboxed)
        smoke_results["negative_controls"].append({"task_id": neg_lcb_res["task_id"], "passed": neg_lcb_res["passed"]})
        if neg_lcb_res["passed"]:
            errors.append("livecodebench_ts negative control unexpectedly passed!")

    return {
        "ok": len(errors) == 0,
        "total_tasks": total_tasks,
        "unique_task_ids": len(seen_task_ids),
        "total_bytes": total_bytes,
        "swe_diffs_validated": diffs_checked,
        "fingerprint_cross_check": fp_mod is not None,
        "suites": suite_reports,
        "smoke_tests": smoke_results,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="DripWaves OSS Coding Benchmark verifier & TypeScript grader.")
    parser.add_argument("--verify-all", action="store_true", help="Run full schema, diff, license, and live execution verification.")
    parser.add_argument("--suite", help="Benchmark suite name (humaneval_ts | livecodebench_ts).")
    parser.add_argument("--task", help="Task ID (full task_id or upstream name/question_id).")
    parser.add_argument("--candidate", help="Path to candidate TypeScript (.ts) file.")
    parser.add_argument("--timeout", type=float, default=None, help="Optional per-execution timeout in seconds.")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true",
                        help="Run candidate code without bwrap when it is unavailable (credential-free hosts only).")
    args = parser.parse_args(argv)

    if args.verify_all:
        report = verify_all(allow_unsandboxed=args.allow_unsandboxed_local_smoke)
        print(json.dumps(report, indent=2))
        return 0 if report["ok"] else 1

    if args.suite and args.task and args.candidate:
        result = grade_candidate(args.suite, args.task, Path(args.candidate), timeout=args.timeout,
                                 allow_unsandboxed=args.allow_unsandboxed_local_smoke)
        print(json.dumps(result, indent=2))
        return 0 if result["passed"] else 1

    parser.error("Provide either --verify-all OR all three of --suite, --task, and --candidate.")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
