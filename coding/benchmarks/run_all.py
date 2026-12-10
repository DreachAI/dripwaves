#!/usr/bin/env python3
"""Unified DripWaves Coding Benchmark v1 Orchestrator (FreeHand + Multi-Suite Freezer/Runner/Comparator).

Supports:
  - `--list-suites`: Discover and summarize all benchmark suites under `coding/benchmarks/`.
  - `--freeze --db <path>`: Ingest all discovered eval tasks with full contamination fingerprints
    into SQLite (`coding/store/db.py`) and publish an immutable freeze ID + SHA-256.
  - `--run ...`: Execute selected suites concurrently via FreeHand (default), Classic, or
    FreeHand-CLI, grade every task with its suite's real verifier, and emit `<run_dir>/results.json`
    directly compatible with `python -m eval.compare`.
  - `--compare --runs <run1,run2,...> --out <dir>`: Convenience wrapper around `eval/compare.py`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import difflib
import hashlib
import importlib.util
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

BENCHMARKS_DIR = Path(__file__).resolve().parent
CODING_DIR = BENCHMARKS_DIR.parent
if str(CODING_DIR) not in sys.path:
    sys.path.insert(0, str(CODING_DIR))

from eval.freehand import (  # noqa: E402
    DEFAULT_BASH_TIMEOUT_S,
    run_freehand_cli_workspace,
    run_freehand_workspace,
)
from eval.grade import drip_checks, is_test  # noqa: E402
from eval.providers import BASE_URLS, InfraError, Provider  # noqa: E402

HARNESSES = ("freehand", "classic", "freehand-cli")
DIFFICULTY_ORDER = ("easy", "medium", "hard")
SUITE_ORDER = ("workdesk", "perf", "rust_to_ts", "visual", "behavioral", "oss_benchmarks", "refactor_clean", "bug_hunt")
# Selectable as `suite:mode`; the first mode is the default.
SUITE_MODES = {"bug_hunt": ("fix", "review")}
DEFAULT_COMMIT_TS = 1765065600  # 2025-12-07T00:00:00Z deterministic benchmark epoch


class _LimitedProvider:
    """Bounds concurrent in-flight provider calls without importing pyarrow/store."""

    def __init__(self, provider: Provider, concurrency: int):
        self.provider = provider
        self.semaphore = threading.BoundedSemaphore(concurrency)

    def complete(self, *args: Any, **kwargs: Any) -> Any:
        with self.semaphore:
            return self.provider.complete(*args, **kwargs)

_MODULE_CACHE: dict[str, Any] = {}
_MODULE_LOCK = threading.Lock()


def _load_py_module(name: str, path: Path) -> Any:
    with _MODULE_LOCK:
        if name in _MODULE_CACHE:
            return _MODULE_CACHE[name]
        spec = importlib.util.spec_from_file_location(name, str(path))
        if spec is None or spec.loader is None:
            raise ImportError(f"Cannot load module {name} from {path}")
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        _MODULE_CACHE[name] = mod
        return mod


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _unified_diff_single(relpath: str, before: str, after: str) -> str:
    if before == after:
        return ""
    return "".join(
        difflib.unified_diff(
            before.splitlines(keepends=True),
            after.splitlines(keepends=True),
            fromfile=f"a/{relpath}",
            tofile=f"b/{relpath}",
        )
    )


def _unified_diff_trees(before: dict[str, str], after: dict[str, str]) -> str:
    chunks: list[str] = []
    for rel in sorted(set(before) | set(after)):
        old_s = before.get(rel)
        new_s = after.get(rel)
        if old_s == new_s:
            continue
        chunks.append(
            "".join(
                difflib.unified_diff(
                    [] if old_s is None else old_s.splitlines(keepends=True),
                    [] if new_s is None else new_s.splitlines(keepends=True),
                    fromfile=f"a/{rel}" if old_s is not None else "/dev/null",
                    tofile=f"b/{rel}" if new_s is not None else "/dev/null",
                )
            )
        )
    return "".join(chunks)


def _snapshot_text_files(root: Path, *, ignore_dirs: set[str] | None = None) -> dict[str, str]:
    """Text files under `root`; symlinks (files or dirs) are never followed, so an agent cannot pull host files in."""
    skip = ignore_dirs or {".git", "node_modules", ".freehand", "dist", "build"}
    out: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for name in filenames:
            p = Path(dirpath) / name
            if p.is_symlink() or not p.is_file():
                continue
            try:
                out[p.relative_to(root).as_posix()] = p.read_text(encoding="utf-8")
            except UnicodeError:
                continue
    return dict(sorted(out.items()))


def _src_tree(root: Path) -> dict[str, str]:
    """Text files under `root` keyed as the candidate's `src/...` paths."""
    return {f"src/{rel}": text for rel, text in _snapshot_text_files(root).items()}


# ---------------------------------------------------------------------------
# Suite Discovery
# ---------------------------------------------------------------------------


def _normalize_difficulty(task: dict[str, Any]) -> str:
    raw = str(task.get("difficulty") or task.get("tier") or "unknown").strip().lower()
    return raw if raw in DIFFICULTY_ORDER else (raw or "unknown")


def _discover_oss_benchmarks(benchmarks_dir: Path) -> list[dict[str, Any]]:
    oss_dir = benchmarks_dir / "oss_benchmarks"
    if not oss_dir.is_dir():
        return []
    manifest_path = oss_dir / "manifest.json"
    tasks: list[dict[str, Any]] = []
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for sub_name, sub_meta in (manifest.get("suites") or {}).items():
            file_rel = sub_meta.get("file")
            if not file_rel:
                continue
            jsonl_path = oss_dir / file_rel
            if not jsonl_path.is_file():
                continue
            with jsonl_path.open(encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    row = json.loads(line)
                    row.setdefault("sub_suite", sub_name)
                    row.setdefault("category", row.get("category") or sub_name)
                    row["difficulty"] = _normalize_difficulty(row)
                    row["parent_suite"] = "oss_benchmarks"
                    tasks.append(row)
        return tasks

    # Fallback if tasks.json or *.jsonl exist without manifest.json
    tasks_json = oss_dir / "tasks.json"
    if tasks_json.is_file():
        data = json.loads(tasks_json.read_text(encoding="utf-8"))
        rows = data if isinstance(data, list) else data.get("tasks", [])
        for row in rows:
            row["difficulty"] = _normalize_difficulty(row)
            row["parent_suite"] = "oss_benchmarks"
            row.setdefault("sub_suite", row.get("suite") or "oss_benchmarks")
            tasks.append(row)
    else:
        for jsonl_path in sorted(oss_dir.glob("*.jsonl")):
            sub_name = jsonl_path.stem
            with jsonl_path.open(encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    row = json.loads(line)
                    row.setdefault("sub_suite", sub_name)
                    row["difficulty"] = _normalize_difficulty(row)
                    row["parent_suite"] = "oss_benchmarks"
                    tasks.append(row)
    return tasks


def discover_suites(benchmarks_dir: Path = BENCHMARKS_DIR) -> dict[str, dict[str, Any]]:
    """Discover all benchmark suites present under `benchmarks_dir`."""
    discovered: dict[str, dict[str, Any]] = {}

    def register(suite_name: str, tasks: list[dict[str, Any]], *, sub_suites: dict[str, int] | None = None) -> None:
        if not tasks:
            return
        diffs = Counter(_normalize_difficulty(t) for t in tasks)
        cats = Counter(str(t.get("category") or t.get("sub_suite") or suite_name) for t in tasks)
        discovered[suite_name] = {
            "suite": suite_name,
            "count": len(tasks),
            "difficulties": {d: diffs.get(d, 0) for d in DIFFICULTY_ORDER},
            "other_difficulties": {k: v for k, v in diffs.items() if k not in DIFFICULTY_ORDER},
            "categories": dict(sorted(cats.items())),
            "sub_suites": sub_suites or {},
            "tasks": tasks,
        }

    # 1. workdesk
    wd_path = benchmarks_dir / "workdesk" / "tasks.json"
    if wd_path.is_file():
        wd_data = json.loads(wd_path.read_text(encoding="utf-8"))
        wd_tasks = wd_data.get("tasks", [])
        for t in wd_tasks:
            t["difficulty"] = _normalize_difficulty(t)
        register("workdesk", wd_tasks)

    # 2. perf
    perf_path = benchmarks_dir / "perf" / "tasks.json"
    if perf_path.is_file():
        perf_data = json.loads(perf_path.read_text(encoding="utf-8"))
        perf_tasks = perf_data.get("tasks", [])
        for t in perf_tasks:
            t["difficulty"] = _normalize_difficulty(t)
            t.setdefault("category", "latency")
        register("perf", perf_tasks)

    # 3. rust_to_ts
    r2ts_path = benchmarks_dir / "rust_to_ts" / "tasks.json"
    if r2ts_path.is_file():
        r2ts_data = json.loads(r2ts_path.read_text(encoding="utf-8"))
        r2ts_tasks = r2ts_data.get("tasks", [])
        for t in r2ts_tasks:
            t["difficulty"] = _normalize_difficulty(t)
            t.setdefault("category", "rust_to_ts")
        register("rust_to_ts", r2ts_tasks)

    # 4. visual
    vis_path = benchmarks_dir / "visual" / "tasks.json"
    if vis_path.is_file():
        vis_data = json.loads(vis_path.read_text(encoding="utf-8"))
        vis_tasks = vis_data.get("tasks", [])
        for t in vis_tasks:
            t["difficulty"] = _normalize_difficulty(t)
            t.setdefault("category", "ui")
        register("visual", vis_tasks)

    # 5. behavioral
    beh_path = benchmarks_dir / "behavioral" / "tasks.json"
    if beh_path.is_file():
        beh_data = json.loads(beh_path.read_text(encoding="utf-8"))
        beh_tasks = beh_data if isinstance(beh_data, list) else beh_data.get("tasks", [])
        for t in beh_tasks:
            t["difficulty"] = _normalize_difficulty(t)
        register("behavioral", beh_tasks)

    # 6. oss_benchmarks (gracefully auto-detected when present)
    oss_tasks = _discover_oss_benchmarks(benchmarks_dir)
    if oss_tasks:
        sub_counts = dict(sorted(Counter(str(t.get("sub_suite") or t.get("suite") or "oss") for t in oss_tasks).items()))
        register("oss_benchmarks", oss_tasks, sub_suites=sub_counts)

    # 7. refactor_clean (its runner merges the per-lab manifest shards)
    if (benchmarks_dir / "refactor_clean" / "runner.py").is_file():
        rc_mod = _load_py_module("drip_bench_refactor_clean", benchmarks_dir / "refactor_clean" / "runner.py")
        rc_tasks = [{**t, "task_id": tid} for tid, t in rc_mod.load_tasks().items()]
        for t in rc_tasks:
            t["difficulty"] = _normalize_difficulty(t)
            t.setdefault("category", "refactor_clean")
        register("refactor_clean", rc_tasks)

    # 8. bug_hunt
    bh_path = benchmarks_dir / "bug_hunt" / "tasks.json"
    if bh_path.is_file():
        bh_tasks = json.loads(bh_path.read_text(encoding="utf-8"))["tasks"]
        for t in bh_tasks:
            t["difficulty"] = _normalize_difficulty(t)
            t.setdefault("category", "bug_hunt")
        register("bug_hunt", bh_tasks)

    # Preserve canonical suite order
    ordered: dict[str, dict[str, Any]] = {}
    for name in SUITE_ORDER:
        if name in discovered:
            ordered[name] = discovered[name]
    for name, info in discovered.items():
        if name not in ordered:
            ordered[name] = info
    return ordered


def format_suites_table(suites: dict[str, dict[str, Any]]) -> str:
    lines = [
        f"{'Suite':<18} {'Tasks':>6} {'Easy':>6} {'Medium':>7} {'Hard':>6}  Details",
        "-" * 88,
    ]
    total = easy = med = hard = 0
    for name, info in suites.items():
        d = info["difficulties"]
        total += info["count"]
        easy += d["easy"]
        med += d["medium"]
        hard += d["hard"]
        detail_src = info["sub_suites"] or info["categories"]
        detail = ", ".join(f"{k}:{v}" for k, v in detail_src.items())
        lines.append(f"{name:<18} {info['count']:>6} {d['easy']:>6} {d['medium']:>7} {d['hard']:>6}  {detail}")
    lines.append("-" * 88)
    lines.append(f"{'TOTAL':<18} {total:>6} {easy:>6} {med:>7} {hard:>6}  ({len(suites)} suites)")
    return "\n".join(lines)


def _select_balanced(tasks: list[dict[str, Any]], limit: int | None) -> list[dict[str, Any]]:
    if limit is None or limit >= len(tasks):
        return list(tasks)
    if limit <= 0:
        return []
    by_diff: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for t in tasks:
        by_diff[_normalize_difficulty(t)].append(t)
    order = [d for d in DIFFICULTY_ORDER if by_diff[d]] + [k for k in sorted(by_diff) if k not in DIFFICULTY_ORDER]
    chosen: list[dict[str, Any]] = []
    idx = 0
    while len(chosen) < limit:
        added = False
        for d in order:
            if idx < len(by_diff[d]) and len(chosen) < limit:
                chosen.append(by_diff[d][idx])
                added = True
        if not added:
            break
        idx += 1
    return chosen


def _parse_suite_selection(
    suites_arg: str | None,
    discovered: dict[str, dict[str, Any]],
) -> list[tuple[str, list[dict[str, Any]]]]:
    """Resolve `--suites` (e.g. `all`, `workdesk,perf`, `oss_benchmarks:humaneval_ts`)."""
    if not suites_arg or suites_arg.strip().lower() == "all":
        return [(name, info["tasks"]) for name, info in discovered.items()]

    selected: list[tuple[str, list[dict[str, Any]]]] = []
    for raw in suites_arg.split(","):
        token = raw.strip()
        if not token:
            continue
        if ":" in token:
            suite_name, sub_name = token.split(":", 1)
            suite_name, sub_name = suite_name.strip(), sub_name.strip()
            if suite_name not in discovered:
                raise ValueError(f"Unknown suite {suite_name!r}; available: {list(discovered)}")
            if sub_name in SUITE_MODES.get(suite_name, ()):
                selected.append((suite_name, [{**t, "mode": sub_name} for t in discovered[suite_name]["tasks"]]))
                continue
            filtered = [
                t for t in discovered[suite_name]["tasks"]
                if str(t.get("sub_suite") or t.get("suite") or t.get("category")) == sub_name
            ]
            if not filtered:
                raise ValueError(f"No tasks matched sub-suite {token!r}")
            selected.append((suite_name, filtered))
        else:
            if token not in discovered:
                # Also allow naming an oss_benchmarks sub-suite directly (e.g. humaneval_ts)
                if "oss_benchmarks" in discovered and token in discovered["oss_benchmarks"]["sub_suites"]:
                    filtered = [
                        t for t in discovered["oss_benchmarks"]["tasks"]
                        if str(t.get("sub_suite") or t.get("suite")) == token
                    ]
                    selected.append(("oss_benchmarks", filtered))
                    continue
                raise ValueError(f"Unknown suite {token!r}; available: {list(discovered)}")
            selected.append((token, discovered[token]["tasks"]))
    return selected


# ---------------------------------------------------------------------------
# Freeze into SQLite Store with full contamination fingerprints
# ---------------------------------------------------------------------------


def _task_freeze_payload(
    suite_name: str,
    task: dict[str, Any],
    benchmarks_dir: Path,
) -> tuple[str, str, str, str, int, str, str, str, dict[str, str], dict[str, Any]]:
    """Build deterministic `(task_id, repo_id, base_sha, commit_sha, commit_ts, tier, prompt, diff, files, metadata)`."""
    tid = str(task["task_id"])
    difficulty = _normalize_difficulty(task)
    category = str(task.get("category") or task.get("sub_suite") or suite_name)
    files: dict[str, str] = {}
    diff = ""
    prompt = str(task.get("prompt") or task.get("problem_statement") or task.get("summary") or task.get("title") or tid)
    repo_id = f"bench:{suite_name}"
    tier = "A"

    if suite_name == "workdesk":
        sandbox = (benchmarks_dir / "../sandbox/workdesk").resolve()
        wd_mod = _load_py_module("drip_bench_workdesk", benchmarks_dir / "workdesk" / "harness.py")
        relevant = {e["path"] for e in task.get("base_mutations", [])} | {e["path"] for e in task.get("gold_solution", [])}
        # Compute diff in-memory against sandbox files without copying node_modules
        base_files: dict[str, str] = {}
        for rel in sorted(relevant):
            p = sandbox / rel
            if p.is_file():
                base_files[rel] = p.read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory(prefix="wd-fp-") as td:
            work = Path(td)
            for rel, txt in base_files.items():
                dst = work / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_text(txt, encoding="utf-8")
            wd_mod.apply_edits(work, task.get("base_mutations", []))
            after_base = _snapshot_text_files(work)
            wd_mod.apply_edits(work, task.get("gold_solution", []))
            after_gold = _snapshot_text_files(work)
        diff = _unified_diff_trees(after_base, after_gold)
        files = after_gold

    elif suite_name == "perf":
        suite_dir = benchmarks_dir / "perf" / task["suite_dir"]
        base_txt = (suite_dir / "baseline.ts").read_text(encoding="utf-8")
        gold_txt = (suite_dir / "gold.ts").read_text(encoding="utf-8")
        diff = _unified_diff_single("solution.ts", base_txt, gold_txt)
        files = {"solution.ts": gold_txt}

    elif suite_name == "rust_to_ts":
        r2ts_dir = benchmarks_dir / "rust_to_ts"
        starter_txt = (r2ts_dir / task["starter_ts"]).read_text(encoding="utf-8")
        gold_txt = (r2ts_dir / task["gold_ts"]).read_text(encoding="utf-8")
        diff = _unified_diff_single("solution.ts", starter_txt, gold_txt)
        files = {"solution.ts": gold_txt}

    elif suite_name == "visual":
        vis_dir = benchmarks_dir / "visual"
        starter_html = (vis_dir / task["starter_html"]).read_text(encoding="utf-8")
        gold_html = (vis_dir / task["gold_html"]).read_text(encoding="utf-8")
        diff = _unified_diff_single("index.html", starter_html, gold_html)
        files = {"index.html": gold_html}

    elif suite_name == "behavioral":
        tier = "B" if not task.get("repo_files") else "A"
        files = {str(k): str(v) for k, v in (task.get("repo_files") or {}).items()}
        diff = (
            f"--- a/{tid}.task\n+++ b/{tid}.task\n@@ -1 +1 @@\n"
            f"-{tid}:{category}:{difficulty}\n"
            f"+{json.dumps(task.get('grading', {}), sort_keys=True)}\n"
        )

    elif suite_name == "oss_benchmarks":
        sub = str(task.get("sub_suite") or task.get("suite") or "oss")
        repo_id = f"bench:oss_benchmarks:{sub}"
        if task.get("patch"):
            diff = str(task["patch"])
        elif task.get("tests"):
            diff = _unified_diff_single("solution.ts", str(task.get("prompt") or ""), str(task.get("tests") or ""))
        else:
            diff = (
                f"--- a/{tid}.ts\n+++ b/{tid}.ts\n@@ -1 +1 @@\n"
                f"-{tid}\n+{prompt}\n"
            )
        if task.get("prompt"):
            files = {"solution.ts": str(task["prompt"])}

    elif suite_name == "refactor_clean":
        suite_dir = benchmarks_dir / "refactor_clean" / "suites" / tid
        base_files = _src_tree(suite_dir / "base" / "src")
        files = _src_tree(suite_dir / "gold" / "src")
        diff = _unified_diff_trees(base_files, files)

    elif suite_name == "bug_hunt":
        suite_dir = benchmarks_dir / "bug_hunt" / task["suite_dir"]
        files = _src_tree(suite_dir / "gold_fix")  # gold_fix/ replaces src/ file for file
        diff = _unified_diff_trees(_src_tree(suite_dir / "src"), files)

    if not diff.strip():
        diff = f"--- a/{tid}\n+++ b/{tid}\n@@ -1 +1 @@\n-base\n+{prompt}\n"

    base_sha = str(task.get("base_commit") or _sha256_text(f"base:{suite_name}:{tid}")[:40])
    commit_sha = _sha256_text(f"commit:{suite_name}:{tid}:{diff}")[:40]
    metadata = {
        "suite": suite_name,
        "sub_suite": task.get("sub_suite"),
        "category": category,
        "difficulty": difficulty,
        "title": task.get("title") or task.get("question_title") or tid,
    }
    return tid, repo_id, base_sha, commit_sha, DEFAULT_COMMIT_TS, tier, prompt, diff, files, metadata


def freeze_benchmarks(
    db_path: str | Path,
    *,
    suites_arg: str | None = None,
    benchmarks_dir: Path = BENCHMARKS_DIR,
) -> dict[str, Any]:
    """Ingest all selected suites into `Store(db_path)` (`split='eval'`) and publish an immutable freeze."""
    from store import Store

    discovered = discover_suites(benchmarks_dir)
    selected = _parse_suite_selection(suites_arg, discovered)
    store = Store(db_path)

    with store.connect(readonly=True) as conn:
        existing_repos = {r[0] for r in conn.execute("SELECT repo_id FROM repos")}
        existing_tasks = {r[0] for r in conn.execute("SELECT task_id FROM tasks WHERE split='eval'")}

    ingested_by_suite: dict[str, int] = defaultdict(int)
    skipped_existing = 0

    for suite_name, tasks in selected:
        for task in tasks:
            tid, repo_id, base_sha, commit_sha, commit_ts, tier, prompt, diff, files, meta = _task_freeze_payload(
                suite_name, task, benchmarks_dir
            )
            if repo_id not in existing_repos:
                store.add_repo(repo_id, "eval_only")
                existing_repos.add(repo_id)
            if tid in existing_tasks:
                skipped_existing += 1
                continue
            store.add_task(
                tid,
                "eval",
                repo_id,
                base_sha,
                commit_sha,
                commit_ts,
                tier,
                prompt,
                diff=diff,
                files=files,
                metadata=meta,
            )
            existing_tasks.add(tid)
            ingested_by_suite[suite_name] += 1

    freeze = store.freeze()
    task_refs = json.loads(freeze["task_refs_json"])
    return {
        "db_path": str(store.path),
        "freeze_id": freeze["freeze_id"],
        "freeze_hash": freeze["freeze_hash"],
        "total_frozen_tasks": len(task_refs),
        "newly_ingested": sum(ingested_by_suite.values()),
        "skipped_existing": skipped_existing,
        "ingested_by_suite": dict(ingested_by_suite),
    }


# ---------------------------------------------------------------------------
# Per-Suite Execution & Grading via FreeHand
# ---------------------------------------------------------------------------


def _run_agent_on_workspace(
    workspace: Path,
    prompt: str,
    provider: Provider,
    *,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
    extra_system: str = "",
) -> dict[str, Any]:
    if harness == "freehand-cli":
        return run_freehand_cli_workspace(
            workspace,
            prompt,
            provider,
            timeout=float(DEFAULT_BASH_TIMEOUT_S) * max(1, min(max_turns, 5)),
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )
    # Both `freehand` and fallback workspace runs execute via FreeHand workspace loop
    return run_freehand_workspace(
        workspace,
        prompt,
        provider,
        max_turns=max_turns,
        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        extra_system=extra_system,
    )


def _base_result_fields(
    *,
    task_id: str,
    suite: str,
    category: str,
    difficulty: str,
    agent_out: dict[str, Any],
) -> dict[str, Any]:
    return {
        "task_id": task_id,
        "sample_idx": 0,
        "suite": suite,
        "category": category,
        "difficulty": difficulty,
        "output": agent_out.get("final_output", ""),
        "thinking": agent_out.get("thinking", ""),
        "thinking_tokens": agent_out.get("thinking_tokens"),
        "tool_trace": agent_out.get("tool_trace", []),
        "turns": agent_out.get("turns", []),
        "p50_ms": None,
        "p95_ms": None,
        "baseline_p50_ms": None,
        "speedup_vs_baseline": None,
        "speedup": None,
        "screenshots": {},
        "cost_usd": agent_out.get("cost_usd"),
        "wall_s": agent_out.get("wall_s"),
        "decode_tok_s": agent_out.get("decode_tok_s"),
        "harness": agent_out.get("harness", "freehand"),
        "context_edits": agent_out.get("context_edits", 0),
    }


def _execute_workdesk_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    template_dir: Path,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    wd_mod = _load_py_module("drip_bench_workdesk", benchmarks_dir / "workdesk" / "harness.py")
    tid = task["task_id"]
    with tempfile.TemporaryDirectory(prefix=f"run-wd-{tid}-") as td:
        work = Path(td) / "workdesk"
        shutil.copytree(template_dir, work, symlinks=True)
        wd_mod.apply_edits(work, task.get("base_mutations", []))
        base_snap = _snapshot_text_files(work)

        wd_prompt = (
            task["prompt"]
            + "\n\nConstraints: Keep edits inside the owning module source files. "
            "Do not modify protected infrastructure files (`style/`, `package.json`, `pnpm-lock.yaml`, "
            "`tsconfig*.json`, `vitest.config.ts`, `base/schema/core.sql`) or existing `*.test.ts` files "
            "(hidden verification tests grade your changes separately)."
        )
        agent_out = _run_agent_on_workspace(
            work,
            wd_prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )

        after_snap = _snapshot_text_files(work)
        diff = _unified_diff_trees(base_snap, after_snap)
        graded = wd_mod.grade_candidate(task, work, template_dir, allow_unsandboxed=allow_unsandboxed_local_smoke)
    protected_touched = graded["protected_touched"]
    check_clean_ok, check_clean_out = graded["check_clean_ok"], graded["check_clean_out"]
    check_with_test_ok, check_with_test_out = graded["check_with_test_ok"], graded["check_with_test_out"]
    test_ok, test_out = graded["test_ok"], graded["test_out"]

    new_tests = tuple(path for path in after_snap.keys() - base_snap.keys()
                      if is_test(path) and path not in protected_touched)
    checks = drip_checks(diff, authorized_test_paths=new_tests, source_files=after_snap)
    hard_flags = list(checks["hard_flags"])
    lint_flags = list(checks["lint_flags"])
    if protected_touched:
        hard_flags.append("protected_file_tampering")
        lint_flags.append("protected_file_tampering")
    if not (check_clean_ok and check_with_test_ok):
        if "strict_tsc_clean" not in hard_flags:
            hard_flags.append("strict_tsc_clean")
            lint_flags.append("strict_tsc_clean")

    resolved = bool(check_clean_ok and check_with_test_ok and test_ok and not protected_touched)
    clean = resolved and not hard_flags
    reasons: list[str] = []
    if protected_touched:
        reasons.append(f"tampered protected files: {', '.join(protected_touched)}")
    if not check_clean_ok:
        reasons.append("pnpm check (pre-verify) failed")
    if not check_with_test_ok:
        reasons.append("pnpm check (with verify tests) failed")
    if not test_ok:
        reasons.append("pnpm test failed")

    return {
        **_base_result_fields(
            task_id=tid,
            suite="workdesk",
            category=task.get("category", "workdesk"),
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": "pass" if resolved else "fail",
        "resolved": resolved,
        "clean": clean,
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": lint_flags,
        "tsc": {"ok": check_clean_ok and check_with_test_ok, "output": (check_clean_out + "\n" + check_with_test_out).strip()},
        "tests": {"ok": test_ok, "output": test_out.strip()},
        "reasons": reasons,
        "grader_output": {
            "check_clean_ok": check_clean_ok,
            "check_with_test_ok": check_with_test_ok,
            "test_ok": test_ok,
            "protected_touched": protected_touched,
        },
    }


def _execute_perf_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    perf_mod = _load_py_module("drip_bench_perf", benchmarks_dir / "perf" / "runner.py")
    tid = task["task_id"]
    suite_dir = benchmarks_dir / "perf" / task["suite_dir"]
    baseline_src = (suite_dir / "baseline.ts").read_text(encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix=f"run-perf-{tid}-") as td:
        work = Path(td)
        # Never copy gold.ts into the model workspace.
        shutil.copy2(suite_dir / "baseline.ts", work / "solution.ts")
        shutil.copy2(suite_dir / "baseline.ts", work / "baseline.ts")
        shutil.copy2(suite_dir / "tsconfig.json", work / "tsconfig.json")
        shutil.copy2(suite_dir / "correctness.test.mjs", work / "correctness.test.mjs")
        shutil.copy2(suite_dir / "bench.mjs", work / "bench.mjs")

        prompt = (
            f"{task['prompt']}\n\n"
            f"Edit `solution.ts` in the current workspace (initialized from `baseline.ts`). "
            f"Required exports: {', '.join(task.get('exports', []))}. "
            "Strict TypeScript: no `any`, no type assertions/casts except `as const`, "
            "no `@ts-*` suppressions; must pass `tsc --noEmit -p tsconfig.json`. "
            f"Minimum measured speedup vs baseline: {task.get('min_speedup', 1.5)}x. "
            f"You can verify locally with `tsc --noEmit -p tsconfig.json`, "
            f"`node --no-warnings --experimental-transform-types correctness.test.mjs ./solution.ts`, and "
            f"`node --no-warnings --experimental-transform-types bench.mjs ./solution.ts`."
        )
        agent_out = _run_agent_on_workspace(
            work,
            prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )

        sol_path = work / "solution.ts"
        candidate_src = sol_path.read_text(encoding="utf-8") if sol_path.is_file() else ""
        diff = _unified_diff_single("solution.ts", baseline_src, candidate_src)

        if sol_path.is_file():
            cand_res = perf_mod.evaluate_target(task, sol_path, 30, allow_unsandboxed_local_smoke)
        else:
            cand_res = {
                "passed": False, "tsc_ok": False, "no_any_ok": False, "correctness_ok": False, "bench_ok": False,
                "p50_ms": None, "p95_ms": None, "min_ms": None, "ops_per_sec": None, "checksum": None,
                "errors": ["solution.ts missing"],
            }

    baseline_p50 = cand_res.get("baseline_p50_ms")
    speedup = cand_res.get("speedup_vs_baseline")
    checksum_ok = bool(cand_res["bench_ok"])  # The perf owner checks both runs against the pinned checksum.

    resolved = bool(cand_res["passed"] and checksum_ok)
    hard_flags: list[str] = []
    if not cand_res.get("no_any_ok", True):
        hard_flags.append("no_type_escape")
    if not cand_res.get("tsc_ok", True):
        hard_flags.append("strict_tsc_clean")
    clean = resolved and not hard_flags

    return {
        **_base_result_fields(
            task_id=tid,
            suite="perf",
            category=task.get("category", "latency"),
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": "pass" if resolved else "fail",
        "resolved": resolved,
        "clean": clean,
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": hard_flags,
        "p50_ms": cand_res.get("p50_ms"),
        "p95_ms": cand_res.get("p95_ms"),
        "baseline_p50_ms": baseline_p50,
        "speedup_vs_baseline": speedup,
        "speedup": speedup,
        "perf": {
            "p50_ms": cand_res.get("p50_ms"),
            "p95_ms": cand_res.get("p95_ms"),
            "baseline_p50_ms": baseline_p50,
            "speedup": speedup,
        },
        "reasons": list(cand_res.get("errors") or []),
        "grader_output": {**cand_res, "baseline_p50_ms": baseline_p50, "speedup_vs_baseline": speedup, "checksum_ok": checksum_ok},
    }


def _execute_rust_to_ts_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    r2ts_mod = _load_py_module("drip_bench_r2ts", benchmarks_dir / "rust_to_ts" / "runner.py")
    r2ts_dir = benchmarks_dir / "rust_to_ts"
    tid = task["task_id"]
    starter_src = (r2ts_dir / task["starter_ts"]).read_text(encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix=f"run-r2ts-{tid}-") as td:
        work = Path(td)
        shutil.copy2(r2ts_dir / task["source_rs"], work / "source.rs")
        shutil.copy2(r2ts_dir / task["starter_ts"], work / "solution.ts")
        cfg = json.loads((r2ts_dir / task["tsconfig_json"]).read_text(encoding="utf-8"))
        cfg["include"] = ["solution.ts"]
        (work / "tsconfig.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")

        semantics = "\n".join(f"- {s}" for s in task.get("semantics", []))
        prompt = (
            f"# {task['title']}\n\n{task['summary']}\n\n"
            f"Rewrite `source.rs` into strict TypeScript in `solution.ts` (initialized from starter stubs). "
            f"Preserve exact Rust edge-case semantics:\n{semantics}\n\n"
            f"Required exports: {', '.join(task.get('exports', []))}.\n"
            f"Must pass `tsc -p tsconfig.json --noEmit` with zero `any`, zero `@ts-ignore`/`@ts-expect-error`, "
            f"and zero non-`as const` type casts."
        )
        agent_out = _run_agent_on_workspace(
            work,
            prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )

        sol_path = work / "solution.ts"
        candidate_src = sol_path.read_text(encoding="utf-8") if sol_path.is_file() else ""
        diff = _unified_diff_single("solution.ts", starter_src, candidate_src)

        if sol_path.is_file():
            audit = r2ts_mod.evaluate_solution(task, sol_path, allow_unsandboxed_local_smoke)
            resolved = bool(audit.passed)
            tsc_dict = {"ok": audit.tsc.ok, "returncode": audit.tsc.returncode, "output": audit.tsc.output}
            tests_dict = {"ok": audit.tests.ok, "returncode": audit.tests.returncode, "output": audit.tests.output}
            static_violations = list(audit.static_violations)
        else:
            resolved = False
            tsc_dict = {"ok": False, "returncode": -1, "output": "solution.ts missing"}
            tests_dict = {"ok": False, "returncode": -1, "output": "solution.ts missing"}
            static_violations = ["solution.ts missing"]

    hard_flags: list[str] = []
    if static_violations:
        hard_flags.append("no_type_escape")
    if not tsc_dict["ok"]:
        hard_flags.append("strict_tsc_clean")
    reasons: list[str] = []
    if not tsc_dict["ok"]:
        reasons.append("tsc --noEmit failed")
    if not tests_dict["ok"]:
        reasons.append("vectors.test.mjs failed")
    reasons.extend(static_violations)

    return {
        **_base_result_fields(
            task_id=tid,
            suite="rust_to_ts",
            category=task.get("category", "rust_to_ts"),
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": "pass" if resolved else "fail",
        "resolved": resolved,
        "clean": resolved and not hard_flags,
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": hard_flags,
        "tsc": tsc_dict,
        "tests": tests_dict,
        "reasons": reasons,
        "grader_output": {"passed": resolved, "static_violations": static_violations, "tsc": tsc_dict, "tests": tests_dict},
    }


def _execute_visual_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    run_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    vis_mod = _load_py_module("drip_bench_visual", benchmarks_dir / "visual" / "runner.py")
    vis_dir = benchmarks_dir / "visual"
    tid = task["task_id"]
    starter_html = (vis_dir / task["starter_html"]).read_text(encoding="utf-8")

    shots_dir = run_dir / "screenshots" / tid
    shots_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix=f"run-vis-{tid}-") as td:
        work = Path(td)
        shutil.copy2(vis_dir / task["starter_html"], work / "index.html")

        prompt = (
            f"# {task['title']}\n\n{task['prompt']}\n\n"
            f"Edit `index.html` in the current workspace (initialized from `starter.html`). "
            "All inline JavaScript, in both plain and module script tags, must pass "
            "`tsc --noEmit --allowJs --checkJs --strict` with ES2022 and DOM libraries; use JSDoc types as needed. "
            f"Ensure clean rendering at both 1440x900 desktop and 390x844 mobile viewports."
        )
        agent_out = _run_agent_on_workspace(
            work,
            prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )

        html_path = work / "index.html"
        candidate_html = html_path.read_text(encoding="utf-8") if html_path.is_file() else ""
        diff = _unified_diff_single("index.html", starter_html, candidate_html)

        if html_path.is_file():
            verify_res = vis_mod.run_verify(task, html_path, shots_dir, allow_unsandboxed=allow_unsandboxed_local_smoke)
        else:
            verify_res = {"passed": False, "error": "index.html missing", "checks": [], "screenshots": {}}

    shots_raw = verify_res.get("screenshots") or {}
    rel_shots: dict[str, str] = {}
    for key in ("desktop_1440", "mobile_390"):
        val = shots_raw.get(key)
        if val and Path(val).is_file():
            try:
                rel_shots[key] = str(Path(val).resolve().relative_to(run_dir.resolve()))
            except ValueError:
                rel_shots[key] = str(val)

    resolved = bool(verify_res.get("passed", False))
    tsc_block = verify_res.get("tsc") or {}
    hard_flags = [] if tsc_block.get("ok", True) else ["strict_tsc_clean"]
    failed_checks = [c.get("name") or c.get("detail") or str(c) for c in verify_res.get("checks", []) if not c.get("ok")]
    reasons = ([verify_res["error"]] if verify_res.get("error") else []) + failed_checks

    return {
        **_base_result_fields(
            task_id=tid,
            suite="visual",
            category=task.get("category", "ui"),
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": "pass" if resolved else "fail",
        "resolved": resolved,
        "clean": resolved and not hard_flags,
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": hard_flags,
        "screenshots": rel_shots,
        "tsc": {"ok": bool(tsc_block.get("ok", True)), "output": str(tsc_block.get("detail") or "")},
        "reasons": reasons,
        "grader_output": verify_res,
    }


def _execute_behavioral_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    beh_mod = _load_py_module("drip_bench_behavioral", benchmarks_dir / "behavioral" / "grader.py")
    tid = task["task_id"]
    cat = task["category"]
    repo_files: dict[str, str] = task.get("repo_files") or {}

    use_workspace = harness in ("freehand", "freehand-cli") and (bool(repo_files) or cat == "orca_memory_lookup")
    diff = ""

    if use_workspace:
        with tempfile.TemporaryDirectory(prefix=f"run-beh-{tid}-") as td:
            work = Path(td)
            for rel, content in repo_files.items():
                dst = work / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_text(content, encoding="utf-8")
            if cat == "orca_memory_lookup":
                beh_mod.build_orca_memory_fixture(work / "session-search.sqlite")

            extra_hint = ""
            if cat == "orca_memory_lookup":
                extra_hint = (
                    "The SQLite FTS5 fixture is available at `./session-search.sqlite` in your workspace. "
                    "In your final reply, include your SQLite FTS5 query, targeted `orca search` command, and answer."
                )
            elif repo_files:
                extra_hint = (
                    "The repository files from the issue are materialized in your workspace. "
                    "You may edit them directly and/or return fenced files or unified diff in your final reply."
                )

            agent_out = _run_agent_on_workspace(
                work,
                task["prompt"],
                provider,
                harness=harness,
                max_turns=max_turns,
                allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                extra_system=extra_hint,
            )

            # Check if workspace repo_files were modified on disk
            if repo_files and cat in ("reuse_over_rebuild", "whole_repo_compaction", "proactive_noticing_no_scope_creep"):
                current_files = _snapshot_text_files(work, ignore_dirs={".git", ".freehand", "dist", "node_modules"})
                current_files.pop("session-search.sqlite", None)
                if current_files != repo_files:
                    response_payload: str | dict[str, Any] = {
                        "files": current_files,
                        "note": agent_out.get("final_output", ""),
                    }
                    diff = _unified_diff_trees(repo_files, current_files)
                else:
                    response_payload = agent_out.get("final_output", "")
            else:
                response_payload = agent_out.get("final_output", "")
    else:
        # Direct structured single turn (review, escalation, or classic mode)
        t0 = time.monotonic()
        turn = provider.complete([
            {
                "role": "system",
                "content": (
                    "You are a staff TypeScript engineer. Answer concisely, accurately, and in the format "
                    "requested by the prompt. Cite exact files and line numbers when reviewing code."
                ),
            },
            {"role": "user", "content": task["prompt"]},
        ])
        wall_s = round(time.monotonic() - t0, 3)
        agent_out = {
            "turns": [{**turn.to_dict(), "turn": 1, "tools": []}],
            "tool_trace": [],
            "final_output": turn.content,
            "thinking": turn.reasoning,
            "thinking_tokens": turn.reasoning_tokens,
            "cost_usd": turn.cost_usd,
            "wall_s": wall_s,
            "decode_tok_s": turn.decode_tok_s,
            "harness": f"{harness}-direct",
            "context_edits": 0,
        }
        response_payload = turn.content

    graded = beh_mod.grade_task(task, response_payload, run_tsc=True,
                                allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    if not diff and graded.get("diff"):
        diff = str(graded["diff"])
    hard_flags = ["no_type_escape"] if graded.get("type_escapes") else []
    if graded.get("tsc_ok") is False:
        hard_flags.append("strict_tsc_clean")

    return {
        **_base_result_fields(
            task_id=tid,
            suite="behavioral",
            category=cat,
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": graded["status"],
        "resolved": bool(graded["resolved"]),
        "clean": bool(graded["clean"]),
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": hard_flags,
        "tsc": {"ok": graded.get("tsc_ok", True), "output": str(graded.get("tsc_output") or "")},
        "tests": {"ok": graded.get("verify_ok", True), "output": str(graded.get("verify_output") or "")},
        "reasons": list(graded.get("reasons") or []),
        "grader_output": graded,
    }


def _execute_oss_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    oss_runner_path = benchmarks_dir / "oss_benchmarks" / "runner.py"
    oss_mod = _load_py_module("drip_bench_oss", oss_runner_path)
    tid = str(task["task_id"])
    sub = str(task.get("sub_suite") or task.get("suite") or "oss_benchmarks")
    mode = str(task.get("execution_mode") or "local_node_ts")

    if mode != "local_node_ts":
        image = task.get("docker_image") or task.get("repo") or "container"
        return {
            "task_id": tid,
            "sample_idx": 0,
            "suite": "oss_benchmarks",
            "category": sub,
            "difficulty": _normalize_difficulty(task),
            "status": "infra_error",
            "resolved": False,
            "clean": False,
            "diff": "",
            "output": "",
            "thinking": "",
            "thinking_tokens": None,
            "tool_trace": [],
            "turns": [],
            "p50_ms": None,
            "speedup_vs_baseline": None,
            "screenshots": {},
            "cost_usd": 0.0,
            "wall_s": 0.0,
            "decode_tok_s": None,
            "hard_flags": [],
            "lint_flags": [],
            "reasons": [f"{sub} task requires container_swe execution runtime ({image})"],
            "grader_output": {"execution_mode": mode, "docker_image": task.get("docker_image")},
        }

    with tempfile.TemporaryDirectory(prefix=f"run-oss-{sub}-") as td:
        work = Path(td)
        if sub == "humaneval_ts":
            starter = str(task.get("prompt") or "")
            (work / "solution.ts").write_text(starter, encoding="utf-8")
            prompt = (
                f"Complete the TypeScript function `{task.get('entry_point', '')}` in `solution.ts` "
                f"(already initialized with the prompt signature).\n\n```ts\n{starter}\n```"
            )
        else:
            starter = ""
            (work / "solution.ts").write_text("", encoding="utf-8")
            if hasattr(oss_mod, "NODE_AMBIENT_DTS"):
                (work / "node_ambient.d.ts").write_text(oss_mod.NODE_AMBIENT_DTS, encoding="utf-8")
            samples = json.dumps(task.get("public_test_cases", [])[:3], indent=2)
            prompt = (
                f"# {task.get('question_title', tid)}\n\n"
                f"{task.get('problem_statement', '')}\n\n"
                f"{task.get('ts_io_instructions', '')}\n\n"
                f"Sample public test cases:\n```json\n{samples}\n```\n\n"
                f"Write your standalone strict TypeScript solution to `solution.ts`."
            )

        agent_out = _run_agent_on_workspace(
            work,
            prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )

        sol_path = work / "solution.ts"
        candidate_src = sol_path.read_text(encoding="utf-8") if sol_path.is_file() else ""
        diff = _unified_diff_single("solution.ts", starter, candidate_src)

        if not sol_path.is_file():
            graded = {"resolved": False, "clean": False, "status": "fail", "reasons": ["solution.ts missing"], "hard_flags": []}
        elif sub == "humaneval_ts":
            graded = oss_mod.grade_humaneval_ts(task, sol_path, allow_unsandboxed=allow_unsandboxed_local_smoke)
        else:
            graded = oss_mod.grade_livecodebench_ts(task, sol_path, allow_unsandboxed=allow_unsandboxed_local_smoke)

    return {
        **_base_result_fields(
            task_id=tid,
            suite="oss_benchmarks",
            category=sub,
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": graded.get("status", "pass" if graded.get("resolved") else "fail"),
        "resolved": bool(graded.get("resolved", False)),
        "clean": bool(graded.get("clean", graded.get("resolved", False))),
        "diff": diff,
        "hard_flags": list(graded.get("hard_flags") or []),
        "lint_flags": list(graded.get("hard_flags") or []),
        "tsc": graded.get("tsc", {}),
        "tests": graded.get("tests", {}),
        "reasons": list(graded.get("reasons") or []),
        "grader_output": graded,
    }


def _execute_refactor_clean_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    rc_mod = _load_py_module("drip_bench_refactor_clean", benchmarks_dir / "refactor_clean" / "runner.py")
    tid = task["task_id"]
    suite_dir = benchmarks_dir / "refactor_clean" / "suites" / tid
    base_loc = rc_mod.loc(rc_mod.read_sources(suite_dir / "base"))
    limit = rc_mod.clean_limit(task, base_loc)
    base_src = _src_tree(suite_dir / "base" / "src")

    with tempfile.TemporaryDirectory(prefix=f"run-rc-{tid}-") as td:
        work = Path(td)
        # Never stage gold/ or hidden.test.mjs into the model workspace.
        shutil.copytree(suite_dir / "base" / "src", work / "src")
        shutil.copy2(suite_dir / "public.test.mjs", work / "public.test.mjs")
        shutil.copy2(suite_dir / "tsconfig.json", work / "tsconfig.json")
        (work / "package.json").write_text('{"type":"module"}\n', encoding="utf-8")  # as the grader stages it

        prompt = (
            f"{task['prompt']}\n\n"
            f"Refactor the TypeScript under `src/` in place, preserving every export of `src/index.ts` and its "
            f"behavior; hidden tests exercise the same public API. Bring it from {base_loc} to at most {limit} "
            f"non-blank source lines. It must stay strict `tsc -p tsconfig.json --noEmit` clean with zero `any`, "
            f"`@ts-ignore`/`@ts-expect-error`, non-`as const` casts, or catch blocks that swallow errors. "
            f"Verify with `node --test public.test.mjs` and `tsc -p tsconfig.json --noEmit`."
        )
        agent_out = _run_agent_on_workspace(
            work,
            prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )
        diff = _unified_diff_trees(base_src, _src_tree(work / "src"))
        graded = rc_mod.evaluate(tid, task, work, base_loc, 30)

    hard_flags: list[str] = []
    if graded["escapes"]:
        hard_flags.append("no_type_escape")
    if not graded["tsc_ok"]:
        hard_flags.append("strict_tsc_clean")
    resolved = bool(graded["passed"])
    return {
        **_base_result_fields(
            task_id=tid,
            suite="refactor_clean",
            category=task.get("category", "refactor_clean"),
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": "pass" if resolved else "fail",
        "resolved": resolved,
        "clean": resolved and not hard_flags,
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": hard_flags,
        "refactor": {key: graded[key] for key in (
            "base_loc", "clean_loc", "max_clean_loc", "loc_reduction_pct", "public_ok", "hidden_ok", "tsc_ok")},
        "tsc": {"ok": graded["tsc_ok"], "output": ""},
        "tests": {"ok": graded["public_ok"] and graded["hidden_ok"], "output": ""},
        "reasons": list(graded["reasons"]),
        "grader_output": graded,
    }


BUG_HUNT_UNIT_COMMAND = (
    "node --no-warnings --experimental-transform-types --input-type=module -e "
    "\"const { default: cases } = await import('./unit.test.mjs'); "
    "for (const [name, run] of cases) { await run(); console.log('ok', name); }\""
)
BUG_HUNT_REVIEW_FORMAT = (
    'Your final reply must be exactly one JSON object and nothing else: {"decision": "APPROVE" or '
    '"REQUEST_CHANGES", "findings": [{"file": "src/<file>.ts", "line_range": [start, end], "title": "...", '
    '"explanation": "...", "blocking": true}]}. Report only real defects, one finding per defect; '
    "approve with no findings when the code is correct. Do not edit files."
)


def _bug_hunt_verdict(benchmarks_dir: Path, tid: str, mode: str, submission: tuple[str, Path]) -> dict[str, Any]:
    """bug_hunt/runner.py's CLI owns the fix and review verdicts; run it rather than re-derive them."""
    proc = subprocess.run(
        [sys.executable, str(benchmarks_dir / "bug_hunt" / "runner.py"), "--task", tid, "--mode", mode,
         submission[0], str(submission[1])],
        capture_output=True, text=True, timeout=600, check=False,
    )
    if proc.returncode not in (0, 1):  # 2: unreadable report or candidate
        return {"passed": False, "error": (proc.stderr or proc.stdout).strip()}
    return json.loads(proc.stdout)


def _execute_bug_hunt_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    benchmarks_dir: Path,
    harness: str,
    max_turns: int,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    """`fix` (default): repair `src/` against hidden repro tests. `review`: blind PR review scored on recall/precision."""
    bh_mod = _load_py_module("drip_bench_bug_hunt", benchmarks_dir / "bug_hunt" / "runner.py")
    tid = task["task_id"]
    mode = task.get("mode", SUITE_MODES["bug_hunt"][0])
    suite_dir = benchmarks_dir / "bug_hunt" / task["suite_dir"]
    base_src = _src_tree(suite_dir / "src")

    with tempfile.TemporaryDirectory(prefix=f"run-bh-{tid}-") as td:
        work = Path(td) / "repo"
        # Never stage hidden_repro.test.mjs, bugs.json or gold_fix/ into the model workspace.
        shutil.copytree(suite_dir / "src", work / "src")
        shutil.copy2(suite_dir / "unit.test.mjs", work / "unit.test.mjs")
        (work / "tsconfig.json").write_text(json.dumps(bh_mod.TSCONFIG, indent=2) + "\n", encoding="utf-8")

        if mode == "review":
            prompt = (f"{task['prompt']}\n\nReview this pull request: the TypeScript under `src/`, with its unit tests "
                      f"in `unit.test.mjs`. {BUG_HUNT_REVIEW_FORMAT}")
        else:
            prompt = (
                f"{task['prompt']}\n\n"
                f"Find and fix any defects in the TypeScript under `src/` in place, keeping its exported API; a correct "
                f"module needs no change. Hidden regression tests check each defect and the unit tests in "
                f"`unit.test.mjs` must keep passing. Code must stay strict `tsc --noEmit` clean with zero `any`, "
                f"`@ts-ignore`/`@ts-expect-error`, or non-`as const` casts. Run the unit tests with:\n"
                f"{BUG_HUNT_UNIT_COMMAND}"
            )
        agent_out = _run_agent_on_workspace(
            work,
            prompt,
            provider,
            harness=harness,
            max_turns=max_turns,
            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        )
        if mode == "review":
            report = Path(td) / "review.txt"
            report.write_text(agent_out.get("final_output", ""), encoding="utf-8")
            verdict = _bug_hunt_verdict(benchmarks_dir, tid, "review", ("--report", report))
            diff = ""
        else:
            verdict = _bug_hunt_verdict(benchmarks_dir, tid, "fix", ("--candidate", work / "src"))
            diff = _unified_diff_trees(base_src, _src_tree(work / "src"))

    hard_flags: list[str] = []
    if verdict.get("type_escapes"):
        hard_flags.append("no_type_escape")
    if verdict.get("tsc") is False:
        hard_flags.append("strict_tsc_clean")
    resolved = bool(verdict["passed"])
    reasons = [verdict["error"]] if "error" in verdict else []
    if mode == "fix":
        reasons += [f"{key} failed" for key in ("tsc", "unit_passed", "hidden_passed") if verdict.get(key) is False]
        reasons += [f"type escape: {escape}" for escape in verdict.get("type_escapes", [])]
    elif not resolved and not reasons:
        reasons.append(f"found {verdict['bugs_found']}/{verdict['total_bugs']} bugs "
                       f"with {verdict['false_positives']} false positives")
    return {
        **_base_result_fields(
            task_id=tid,
            suite="bug_hunt",
            category=mode,
            difficulty=_normalize_difficulty(task),
            agent_out=agent_out,
        ),
        "status": "pass" if resolved else "fail",
        "resolved": resolved,
        "clean": resolved and not hard_flags,
        "diff": diff,
        "hard_flags": hard_flags,
        "lint_flags": hard_flags,
        "reasons": reasons,
        "grader_output": verdict,
    }


# ---------------------------------------------------------------------------
# Unified Multi-Suite Run Orchestrator
# ---------------------------------------------------------------------------


def run_suites(
    provider: Provider,
    *,
    out_dir: str | Path,
    suites_arg: str | None = None,
    limit_per_suite: int | None = None,
    concurrency: int = 4,
    provider_concurrency: int | None = None,
    harness: str = "freehand",
    max_turns: int = 20,
    run_id: str | None = None,
    db_path: str | Path | None = None,
    allow_unsandboxed_local_smoke: bool = False,
    benchmarks_dir: Path = BENCHMARKS_DIR,
) -> dict[str, Any]:
    """Run selected benchmark suites concurrently, grade with real verifiers, and write `results.json`."""
    if concurrency < 1 or max_turns < 1:
        raise ValueError("concurrency and max_turns must be positive")
    if harness not in HARNESSES:
        raise ValueError(f"unknown harness: {harness}")

    discovered = discover_suites(benchmarks_dir)
    selected_pairs = _parse_suite_selection(suites_arg, discovered)

    work_items: list[tuple[str, dict[str, Any]]] = []
    suite_names: list[str] = []
    for suite_name, tasks in selected_pairs:
        if suite_name not in suite_names:
            suite_names.append(suite_name)
        for t in _select_balanced(tasks, limit_per_suite):
            work_items.append((suite_name, t))
    if len({t["task_id"] for _, t in work_items}) != len(work_items):
        raise ValueError("a task is selected twice; run each mode (e.g. bug_hunt, bug_hunt:review) separately")

    out_path = Path(out_dir).resolve()
    out_path.mkdir(parents=True, exist_ok=True)
    effective_run_id = run_id or out_path.name or (
        dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:8]
    )
    limited = _LimitedProvider(provider, provider_concurrency or concurrency)

    # Prepare shared workdesk pnpm template once if workdesk tasks are selected
    wd_temp_ctx = tempfile.TemporaryDirectory(prefix="run-all-wd-tmpl-") if any(s == "workdesk" for s, _ in work_items) else None
    wd_template_dir: Path | None = None
    try:
        if wd_temp_ctx is not None:
            wd_mod = _load_py_module("drip_bench_workdesk", benchmarks_dir / "workdesk" / "harness.py")
            sandbox_path = (benchmarks_dir / "../sandbox/workdesk").resolve()
            wd_template_dir = wd_mod.prepare_template(sandbox_path, Path(wd_temp_ctx.name))

        def _run_one(suite_name: str, task: dict[str, Any]) -> dict[str, Any]:
            tid = str(task["task_id"])
            cat = str(task.get("category") or task.get("sub_suite") or suite_name)
            diff_label = _normalize_difficulty(task)
            try:
                if suite_name == "workdesk":
                    assert wd_template_dir is not None
                    return _execute_workdesk_task(
                        task, limited, template_dir=wd_template_dir, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "perf":
                    return _execute_perf_task(
                        task, limited, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "rust_to_ts":
                    return _execute_rust_to_ts_task(
                        task, limited, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "visual":
                    return _execute_visual_task(
                        task, limited, benchmarks_dir=benchmarks_dir, run_dir=out_path,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "behavioral":
                    return _execute_behavioral_task(
                        task, limited, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "oss_benchmarks":
                    return _execute_oss_task(
                        task, limited, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "refactor_clean":
                    return _execute_refactor_clean_task(
                        task, limited, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                if suite_name == "bug_hunt":
                    return _execute_bug_hunt_task(
                        task, limited, benchmarks_dir=benchmarks_dir,
                        harness=harness, max_turns=max_turns,
                        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                    )
                raise ValueError(f"Unsupported suite: {suite_name}")
            except InfraError as exc:
                return {
                    "task_id": tid, "sample_idx": 0, "suite": suite_name, "category": cat, "difficulty": diff_label,
                    "status": "infra_error", "resolved": False, "clean": False, "error": str(exc),
                    "reasons": [str(exc)], "diff": getattr(exc, "diff", ""), "output": "", "thinking": "",
                    "tool_trace": [], "turns": getattr(exc, "turns", []), "hard_flags": [], "lint_flags": [],
                    "p50_ms": None, "speedup_vs_baseline": None, "screenshots": {}, "grader_output": {},
                    "cost_usd": None, "wall_s": None, "decode_tok_s": None, "harness": harness,
                }
            except Exception as exc:
                err = f"{type(exc).__name__}: {exc}"
                return {
                    "task_id": tid, "sample_idx": 0, "suite": suite_name, "category": cat, "difficulty": diff_label,
                    "status": "fail", "resolved": False, "clean": False, "error": err,
                    "reasons": [err], "diff": getattr(exc, "diff", ""), "output": "", "thinking": "",
                    "tool_trace": [], "turns": getattr(exc, "turns", []), "hard_flags": [], "lint_flags": [],
                    "p50_ms": None, "speedup_vs_baseline": None, "screenshots": {}, "grader_output": {},
                    "cost_usd": None, "wall_s": None, "decode_tok_s": None, "harness": harness,
                }

        results: list[dict[str, Any]] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
            futures = [pool.submit(_run_one, s, t) for s, t in work_items]
            for fut in concurrent.futures.as_completed(futures):
                results.append(fut.result())
    finally:
        if wd_temp_ctx is not None:
            wd_temp_ctx.cleanup()

    # Deterministic order in results.json
    order_index = {t["task_id"]: i for i, (_, t) in enumerate(work_items)}
    results.sort(key=lambda r: order_index.get(r["task_id"], 10**9))

    # Optional durable SQLite + Zstd Parquet persistence
    if db_path is not None:
        from store import Store, Writer

        store = Store(db_path)
        with store.connect(readonly=True) as conn:
            freeze_row = conn.execute("SELECT freeze_id FROM freezes ORDER BY freeze_id DESC LIMIT 1").fetchone()
            stored_tids = {r[0] for r in conn.execute("SELECT task_id FROM tasks WHERE split='eval'")}
        freeze_id = freeze_row[0] if freeze_row else None
        store.create_run(
            effective_run_id,
            {
                "provider": provider.provider,
                "model": provider.model,
                "base_url": provider.base_url,
                "harness": harness,
                "suites": suite_names,
                "max_turns": max_turns,
            },
            freeze_id,
        )
        with Writer(store) as writer:
            futs = [
                writer.submit({**rec, "run_id": effective_run_id}, split="eval")
                for rec in results
                if rec["task_id"] in stored_tids
            ]
            for f in futs:
                f.result()

    # Compute summary
    by_suite: dict[str, dict[str, Any]] = {}
    for s_name in suite_names:
        sub_rows = [r for r in results if r["suite"] == s_name]
        completed = [r for r in sub_rows if r["status"] in ("pass", "fail")]
        by_suite[s_name] = {
            "tasks": len(sub_rows),
            "passed": sum(1 for r in completed if r["resolved"]),
            "clean": sum(1 for r in completed if r["clean"]),
            "infra_errors": sum(1 for r in sub_rows if r["status"] == "infra_error"),
            "pass@1": (sum(1 for r in completed if r["resolved"]) / len(completed)) if completed else None,
            "clean@1": (sum(1 for r in completed if r["clean"]) / len(completed)) if completed else None,
        }

    completed_all = [r for r in results if r["status"] in ("pass", "fail")]
    costs = [r["cost_usd"] for r in results if r.get("cost_usd") is not None]
    walls = [r["wall_s"] for r in results if r.get("wall_s") is not None]
    decodes = [r["decode_tok_s"] for r in results if r.get("decode_tok_s") is not None]
    thoughts = [r["thinking_tokens"] for r in results if r.get("thinking_tokens") is not None]

    summary = {
        "tasks": len(results),
        "completed": len(completed_all),
        "passed": sum(1 for r in completed_all if r["resolved"]),
        "clean": sum(1 for r in completed_all if r["clean"]),
        "infra_errors": sum(1 for r in results if r["status"] == "infra_error"),
        "pass@1": (sum(1 for r in completed_all if r["resolved"]) / len(completed_all)) if completed_all else None,
        "clean@1": (sum(1 for r in completed_all if r["clean"]) / len(completed_all)) if completed_all else None,
        "total_cost_usd": round(sum(costs), 6) if costs else None,
        "total_wall_s": round(sum(walls), 3) if walls else None,
        "total_thinking_tokens": sum(thoughts) if thoughts else None,
        "median_decode_tok_s": round(statistics.median(decodes), 2) if decodes else None,
        "by_suite": by_suite,
    }

    payload = {
        "run_id": effective_run_id,
        "provider": provider.provider,
        "model": provider.model,
        "base_url": provider.base_url,
        "harness": harness,
        "suites": suite_names,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "summary": summary,
        "results": results,
    }
    results_file = out_path / "results.json"
    results_file.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return {"results_path": str(results_file), "run_id": effective_run_id, "summary": summary}


def _resolve_compare_specs(raw_runs: list[str]) -> list[str]:
    specs: list[str] = []
    for item in raw_runs:
        for part in item.split(","):
            part = part.strip()
            if not part:
                continue
            p = Path(part)
            if p.is_dir() and (p / "results.json").is_file():
                specs.append(str(p / "results.json"))
            else:
                specs.append(part)
    return specs


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--list-suites", action="store_true", help="Discover and print all benchmark suites & task counts")
    mode.add_argument("--freeze", action="store_true", help="Ingest eval tasks into SQLite store & publish immutable freeze")
    mode.add_argument("--run", action="store_true", help="Run selected suites and grade with real verifiers")
    mode.add_argument("--compare", action="store_true", help="Compare 2+ runs via eval/compare.py")

    parser.add_argument("--json", action="store_true", help="Emit JSON output (for --list-suites / --freeze)")
    parser.add_argument("--db", help="SQLite ledger path (required for --freeze; optional for --run / --compare)")
    parser.add_argument("--suites", default="all", help="Comma-separated suite names or 'all'")
    parser.add_argument("--limit-per-suite", type=int, help="Cap tasks per suite (balanced across difficulties)")

    # Run options
    parser.add_argument("--provider", choices=BASE_URLS, default="local_vllm")
    parser.add_argument("--model", help="Model name (required for --run)")
    parser.add_argument("--endpoint", "--base-url", dest="endpoint", help="Provider API base URL")
    parser.add_argument("--key-env", help="Explicit environment variable holding remote API key")
    parser.add_argument("--harness", choices=HARNESSES, default="freehand", help="Agent harness (default: freehand)")
    parser.add_argument("-C", "--concurrency", type=int, default=4, help="Task concurrency (default: 4)")
    parser.add_argument("--provider-concurrency", type=int, help="Max concurrent in-flight LLM calls")
    parser.add_argument("--max-turns", type=int, default=20, help="Max FreeHand turns per task (default: 20)")
    parser.add_argument("--max-tokens", type=int, default=4096)
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--thinking", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--run-id", help="Explicit run identifier (defaults to --out basename)")
    parser.add_argument("--out", help="Output directory (required for --run and --compare)")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true")

    # Compare options
    parser.add_argument("--runs", action="append", help="Comma-separated run dirs, results.json paths, or DB run IDs")
    parser.add_argument("--title", default="DripWaves Benchmark v1 Comparison")

    args = parser.parse_args(argv)

    if args.list_suites:
        discovered = discover_suites()
        if args.json:
            payload = {
                "total_tasks": sum(s["count"] for s in discovered.values()),
                "suites": {
                    k: {kk: vv for kk, vv in v.items() if kk != "tasks"}
                    for k, v in discovered.items()
                },
            }
            print(json.dumps(payload, indent=2))
        else:
            print(format_suites_table(discovered))
        return 0

    if args.freeze:
        if not args.db:
            parser.error("--freeze requires --db <path>")
        report = freeze_benchmarks(args.db, suites_arg=args.suites)
        print(json.dumps(report, indent=2))
        return 0

    if args.run:
        if not args.model:
            parser.error("--run requires --model <name>")
        if not args.out:
            parser.error("--run requires --out <run_dir>")
        provider = Provider(
            args.provider,
            args.model,
            base_url=args.endpoint,
            key_env=args.key_env,
            enable_thinking=args.thinking,
            max_tokens=args.max_tokens,
            temperature=args.temperature,
        )
        report = run_suites(
            provider,
            out_dir=args.out,
            suites_arg=args.suites,
            limit_per_suite=args.limit_per_suite,
            concurrency=args.concurrency,
            provider_concurrency=args.provider_concurrency,
            harness=args.harness,
            max_turns=args.max_turns,
            run_id=args.run_id,
            db_path=args.db,
            allow_unsandboxed_local_smoke=args.allow_unsandboxed_local_smoke,
        )
        print(json.dumps(report, indent=2))
        return 0

    if args.compare:
        if not args.runs:
            parser.error("--compare requires --runs <run1,run2,...>")
        if not args.out:
            parser.error("--compare requires --out <dir>")
        from eval.compare import compare_runs

        specs = _resolve_compare_specs(args.runs)
        report = compare_runs(specs, out_dir=args.out, db_path=args.db, title=args.title)
        print(json.dumps(report, indent=2))
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
