#!/usr/bin/env python3
"""Loader, schema validator, manifest exporter, and live verifier for the workdesk benchmark suite."""

from __future__ import annotations

import argparse
import concurrent.futures
import difflib
import fnmatch
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

BENCH_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BENCH_DIR.parents[1]))
from eval.grade import command, process_env  # noqa: E402

DEFAULT_TASKS_PATH = BENCH_DIR / "tasks.json"
DEFAULT_SANDBOX_PATH = (BENCH_DIR / "../../sandbox/workdesk").resolve()

VALID_DIFFICULTIES = ("easy", "medium", "hard")
VALID_CATEGORIES = ("simple_fix", "bugfix", "feature", "architecture", "refactor", "compaction")
VALID_ACTIONS = ("replace", "write", "delete")
VERIFY_TEST_RE = re.compile(r"^(?:(?:base|alerts|orders|dispatch|billing|wiring|style)|apps/web)/test/[a-z]+\.test\.ts$")


def _is_protected(path: str) -> bool:
    name = Path(path).name
    if ".verify" in Path(path).parts:
        return True
    if re.search(r"(^|/)(__tests__|tests?|specs?)/|(?:^|[./_-])(test|spec)\.[^/]+$", path, re.I):
        return True
    # style/ is the audit tooling; knip.json and the workspace file decide what `check` inspects.
    if path.startswith("style/") or path in ("base/schema/core.sql", "knip.json", "pnpm-workspace.yaml"):
        return True
    return any(
        fnmatch.fnmatch(name, pattern)
        for pattern in (
            "tsconfig*.json",
            "package.json",
            "pnpm-lock.yaml",
            "package-lock.json",
            "yarn.lock",
            "*.config.*",
            ".gitignore",
            ".gitattributes",
            ".oxlintrc*",
        )
    )


def _is_new_agent_test(path: str, pristine: dict[str, Path], verify_paths: set[str]) -> bool:
    """New owning-module tests are allowed, never tooling or reserved verifier paths."""
    return (
        path not in pristine
        and path not in verify_paths
        and bool(re.match(r"^(?:(?:base|alerts|orders|dispatch|billing|wiring)|apps/web)/test/[^/]+\.test\.ts$", path))
        and not re.match(r"verify(?:[_.-].*)?\.test\.ts$", Path(path).name, re.I)
        and not fnmatch.fnmatch(Path(path).name, "*.config.*")
    )


def load_suite(tasks_path: Path = DEFAULT_TASKS_PATH) -> dict[str, Any]:
    data = json.loads(tasks_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("tasks"), list):
        raise ValueError(f"Invalid tasks file format: {tasks_path}")
    return data


def _safe_rel(root: Path, rel: str) -> Path:
    if os.path.isabs(rel) or ".." in Path(rel).parts:
        raise ValueError(f"Illegal relative path: {rel}")
    target = (root / rel).resolve()
    if not target.is_relative_to(root.resolve()):
        raise ValueError(f"Path escapes workdir: {rel}")
    return target


def apply_edits(root: Path, edits: list[dict[str, Any]]) -> list[str]:
    touched: list[str] = []
    for index, edit in enumerate(edits):
        rel = edit["path"]
        action = edit["action"]
        target = _safe_rel(root, rel)
        if action == "replace":
            if not target.is_file():
                raise FileNotFoundError(f"edit[{index}] replace target missing: {rel}")
            text = target.read_text(encoding="utf-8")
            old = edit["old"]
            new = edit["new"]
            count = text.count(old)
            if count != 1:
                raise ValueError(f"edit[{index}] replace in {rel}: expected 1 match for old string, found {count}")
            target.write_text(text.replace(old, new, 1), encoding="utf-8")
        elif action == "write":
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(edit["content"], encoding="utf-8")
        elif action == "delete":
            if not target.is_file():
                raise FileNotFoundError(f"edit[{index}] delete target missing: {rel}")
            target.unlink()
        else:
            raise ValueError(f"edit[{index}] unsupported action {action!r}")
        if rel not in touched:
            touched.append(rel)
    return touched


def write_verify_tests(root: Path, verify_tests: list[dict[str, Any]]) -> list[str]:
    written: list[str] = []
    for entry in verify_tests:
        rel = entry["path"]
        if not VERIFY_TEST_RE.match(rel):
            raise ValueError(f"Invalid verify_tests path (must match workdesk audit tree): {rel}")
        target = _safe_rel(root, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(entry["content"], encoding="utf-8")
        written.append(rel)
    return written


def _read_tree_texts(root: Path, paths: set[str]) -> dict[str, str]:
    snapshot: dict[str, str] = {}
    for rel in sorted(paths):
        p = root / rel
        if p.is_file():
            snapshot[rel] = p.read_text(encoding="utf-8")
    return snapshot


def _unified_diff(before: dict[str, str], after: dict[str, str]) -> tuple[str, int]:
    chunks: list[str] = []
    loc = 0
    for rel in sorted(set(before) | set(after)):
        old_text = before.get(rel)
        new_text = after.get(rel)
        if old_text == new_text:
            continue
        old_lines = [] if old_text is None else old_text.splitlines(keepends=True)
        new_lines = [] if new_text is None else new_text.splitlines(keepends=True)
        diff_lines = list(
            difflib.unified_diff(
                old_lines,
                new_lines,
                fromfile=f"a/{rel}" if old_text is not None else "/dev/null",
                tofile=f"b/{rel}" if new_text is not None else "/dev/null",
            )
        )
        for line in diff_lines:
            if (line.startswith("+") and not line.startswith("+++")) or (
                line.startswith("-") and not line.startswith("---")
            ):
                loc += 1
        chunks.append("".join(diff_lines))
    return "".join(chunks), loc


def validate_schema(suite: dict[str, Any], sandbox_path: Path = DEFAULT_SANDBOX_PATH) -> list[str]:
    errors: list[str] = []
    if suite.get("suite") != "workdesk":
        errors.append(f"suite must be 'workdesk', got {suite.get('suite')!r}")
    tasks = suite.get("tasks", [])
    if len(tasks) != 45:
        errors.append(f"expected 45 tasks, found {len(tasks)}")
    counts = {d: 0 for d in VALID_DIFFICULTIES}
    seen_ids: set[str] = set()

    for idx, task in enumerate(tasks):
        tid = task.get("task_id", f"<index:{idx}>")
        for req in (
            "task_id",
            "suite",
            "difficulty",
            "category",
            "title",
            "prompt",
            "target_files",
            "base_mutations",
            "verify_tests",
            "gold_solution",
        ):
            if req not in task:
                errors.append(f"{tid}: missing required key {req!r}")
        if tid in seen_ids:
            errors.append(f"{tid}: duplicate task_id")
        seen_ids.add(tid)
        if task.get("suite") != "workdesk":
            errors.append(f"{tid}: suite must be 'workdesk'")
        diff = task.get("difficulty")
        if diff not in VALID_DIFFICULTIES:
            errors.append(f"{tid}: invalid difficulty {diff!r}")
        else:
            counts[diff] += 1
        if task.get("category") not in VALID_CATEGORIES:
            errors.append(f"{tid}: invalid category {task.get('category')!r}")
        if not isinstance(task.get("title"), str) or not task["title"].strip():
            errors.append(f"{tid}: empty title")
        if not isinstance(task.get("prompt"), str) or len(task["prompt"].strip()) < 40:
            errors.append(f"{tid}: prompt too short or missing")
        if not isinstance(task.get("verify_tests"), list) or not task["verify_tests"]:
            errors.append(f"{tid}: verify_tests must be a non-empty list")
        if not isinstance(task.get("gold_solution"), list) or not task["gold_solution"]:
            errors.append(f"{tid}: gold_solution must be a non-empty list")

        for field in ("base_mutations", "gold_solution"):
            for edit in task.get(field, []):
                if edit.get("action") not in VALID_ACTIONS:
                    errors.append(f"{tid}: invalid action in {field}: {edit.get('action')!r}")
                if not isinstance(edit.get("path"), str) or not edit["path"]:
                    errors.append(f"{tid}: missing path in {field}")

        for vt in task.get("verify_tests", []):
            vpath = vt.get("path", "")
            if not VERIFY_TEST_RE.match(vpath):
                errors.append(f"{tid}: verify_test path invalid for audit tree: {vpath!r}")
            elif (sandbox_path / vpath).exists():
                errors.append(f"{tid}: verify_test path collides with existing sandbox test: {vpath!r}")
            if not isinstance(vt.get("content"), str) or not vt["content"].strip():
                errors.append(f"{tid}: verify_test content empty for {vpath!r}")

        for tf in task.get("target_files", []):
            if _is_protected(tf):
                errors.append(f"{tid}: target_file {tf!r} is protected")

        # Dry-run apply base_mutations and gold_solution on a temp copy of sandbox source files.
        with tempfile.TemporaryDirectory(prefix="wd-schema-") as tmp:
            work = Path(tmp) / "workdesk"
            shutil.copytree(
                sandbox_path,
                work,
                symlinks=True,
                ignore=shutil.ignore_patterns("node_modules", ".git"),
            )
            try:
                base_touched = apply_edits(work, task.get("base_mutations", []))
            except Exception as exc:
                errors.append(f"{tid}: base_mutations failed: {exc}")
                continue
            relevant = set(base_touched) | {e["path"] for e in task.get("gold_solution", [])}
            base_snap = _read_tree_texts(work, relevant)
            try:
                gold_touched = apply_edits(work, task.get("gold_solution", []))
            except Exception as exc:
                errors.append(f"{tid}: gold_solution failed: {exc}")
                continue
            gold_snap = _read_tree_texts(work, relevant)
            gold_diff, gold_loc = _unified_diff(base_snap, gold_snap)
            if gold_loc == 0 or not gold_diff:
                errors.append(f"{tid}: gold_solution produces empty diff against base")
            for gt in gold_touched:
                if _is_protected(gt):
                    errors.append(f"{tid}: gold_solution edits protected file {gt!r}")
            if set(gold_touched) != set(task.get("target_files", [])):
                errors.append(
                    f"{tid}: target_files {sorted(task.get('target_files', []))} != gold_solution files {sorted(gold_touched)}"
                )

    for diff_name, count in counts.items():
        if count != 15:
            errors.append(f"difficulty {diff_name!r}: expected 15 tasks, found {count}")
    return errors


def prepare_template(sandbox_path: Path, template_root: Path) -> Path:
    """Copy the sandbox and install its frozen lockfile (trusted: no candidate code exists yet)."""
    template = template_root / "workdesk"
    shutil.copytree(
        sandbox_path,
        template,
        symlinks=True,
        ignore=shutil.ignore_patterns("node_modules", ".git"),
    )
    # pnpm resolves through corepack, which needs the real HOME cache and the network.
    env = {**process_env(template), "HOME": os.environ.get("HOME", str(template)), "CI": "true"}
    env.pop("TMPDIR")
    proc = subprocess.run(["pnpm", "install", "--frozen-lockfile"], cwd=template, env=env, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"pnpm install failed in template:\n{proc.stdout}")
    return template


def run_script(root: Path, name: str, scripts: dict[str, str], timeout: int = 300, *,
               allow_unsandboxed: bool = False) -> tuple[bool, str]:
    """Run a package.json script in bubblewrap with a scrubbed env.

    `scripts` comes from the pristine package.json, so a submission cannot redefine `check` or `test`.
    """
    # HOME/TMPDIR move out of the tree: the style audit freezes it, so tool caches there would fail `check`.
    shell = (f'export CI=true PATH="$PWD/node_modules/.bin:$PATH" HOME="$(mktemp -d -p /tmp)"; '
             f'export TMPDIR="$HOME"; {scripts[name]}')
    result = command(root, shell, timeout, allow_unsandboxed_local_smoke=allow_unsandboxed)
    return result["returncode"] == 0 and not result["timeout"], result["output"]


def _scripts(template: Path) -> dict[str, str]:
    return json.loads((template / "package.json").read_text(encoding="utf-8"))["scripts"]


def _grade_tree(root: Path, task: dict[str, Any], scripts: dict[str, str], *, check_clean: bool,
                allow_unsandboxed: bool) -> dict[str, Any]:
    """`check` without the hidden tests, then `check` and `test` with them."""
    clean_ok, clean_out = (run_script(root, "check", scripts, allow_unsandboxed=allow_unsandboxed)
                           if check_clean else (True, ""))
    write_verify_tests(root, task["verify_tests"])
    check_ok, check_out = run_script(root, "check", scripts, allow_unsandboxed=allow_unsandboxed)
    test_ok, test_out = run_script(root, "test", scripts, allow_unsandboxed=allow_unsandboxed)
    return {"check_clean_ok": clean_ok, "check_clean_out": clean_out, "check_with_test_ok": check_ok,
            "check_with_test_out": check_out, "test_ok": test_ok, "test_out": test_out}


def _source_files(root: Path) -> tuple[dict[str, Path], list[str]]:
    """Regular files outside dependency/VCS/agent-state dirs, plus any symlinks (never followed)."""
    files: dict[str, Path] = {}
    links: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".git", ".freehand")]
        base = Path(dirpath)
        for name in filenames + [d for d in dirnames if (base / d).is_symlink()]:
            path = base / name
            rel = path.relative_to(root).as_posix()
            if path.is_symlink():
                links.append(rel)
            elif path.is_file():
                files[rel] = path
    return files, links


def grade_candidate(task: dict[str, Any], work_dir: Path, template: Path, *,
                    allow_unsandboxed: bool = False) -> dict[str, Any]:
    """Grade an agent's workspace on a pristine copy: only non-protected source files are taken from it.

    Protected files (tooling, configs, lockfile, schema, existing tests) always come from the template
    plus `base_mutations`, the hidden `verify_tests` are written last, and `check`/`test` run from the
    pristine package.json inside bubblewrap.
    """
    with tempfile.TemporaryDirectory(prefix=f"wd-grade-{task['task_id']}-") as tmp:
        grade_dir = Path(tmp) / "workdesk"
        shutil.copytree(template, grade_dir, symlinks=True)
        apply_edits(grade_dir, task.get("base_mutations", []))
        pristine, _ = _source_files(grade_dir)
        submitted, links = _source_files(work_dir)
        tampered = sorted(links)
        verify_paths = {entry["path"] for entry in task["verify_tests"]}
        for rel, path in submitted.items():
            data = path.read_bytes()
            if _is_protected(rel) and not _is_new_agent_test(rel, pristine, verify_paths):
                if rel not in pristine or pristine[rel].read_bytes() != data:
                    tampered.append(rel)
                continue
            target = grade_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        for rel, path in pristine.items():
            if rel not in submitted:
                if _is_protected(rel):
                    tampered.append(rel)
                else:
                    path.unlink()
        graded = _grade_tree(grade_dir, task, _scripts(template), check_clean=True,
                             allow_unsandboxed=allow_unsandboxed)
    graded["protected_touched"] = sorted(set(tampered))
    graded["passed"] = (graded["check_clean_ok"] and graded["check_with_test_ok"]
                        and graded["test_ok"] and not tampered)
    return graded


def verify_task(task: dict[str, Any], template: Path, *, allow_unsandboxed: bool = False) -> dict[str, Any]:
    tid = task["task_id"]
    started = time.monotonic()
    scripts = _scripts(template)

    with tempfile.TemporaryDirectory(prefix=f"wd-verify-{tid}-") as tmp:
        tmp_path = Path(tmp)

        # Phase 1: BASE must fail (either `check` or hidden `verify_tests` fails).
        base_dir = tmp_path / "base"
        shutil.copytree(template, base_dir, symlinks=True)
        apply_edits(base_dir, task["base_mutations"])
        base = _grade_tree(base_dir, task, scripts, check_clean=False, allow_unsandboxed=allow_unsandboxed)
        base_check_ok, base_test_ok = base["check_with_test_ok"], base["test_ok"]
        base_failed = (not base_check_ok) or (not base_test_ok)

        # Phase 2: GOLD, graded exactly like a candidate workspace.
        gold_dir = tmp_path / "gold"
        shutil.copytree(template, gold_dir, symlinks=True)
        apply_edits(gold_dir, task["base_mutations"])
        apply_edits(gold_dir, task["gold_solution"])
        gold = grade_candidate(task, gold_dir, template, allow_unsandboxed=allow_unsandboxed)
        gold_passed = gold["passed"] and not gold["protected_touched"]

    elapsed = round(time.monotonic() - started, 2)
    result: dict[str, Any] = {
        "task_id": tid,
        "difficulty": task["difficulty"],
        "category": task["category"],
        "ok": base_failed and gold_passed,
        "base_check_ok": base_check_ok,
        "base_test_ok": base_test_ok,
        "base_failed": base_failed,
        "gold_check_clean_ok": gold["check_clean_ok"],
        "gold_check_with_test_ok": gold["check_with_test_ok"],
        "gold_test_ok": gold["test_ok"],
        "gold_passed": gold_passed,
        "elapsed_s": elapsed,
    }
    if not base_failed:
        result["failure_detail"] = "BASE unexpectedly passed both check and test"
    elif gold["protected_touched"]:
        result["failure_detail"] = f"GOLD touches protected files: {gold['protected_touched']}"
    elif not gold["check_clean_ok"]:
        result["failure_detail"] = f"GOLD check (without verify_tests) failed:\n{gold['check_clean_out'][-1200:]}"
    elif not gold["check_with_test_ok"]:
        result["failure_detail"] = f"GOLD check (with verify_tests) failed:\n{gold['check_with_test_out'][-1200:]}"
    elif not gold["test_ok"]:
        result["failure_detail"] = f"GOLD test failed:\n{gold['test_out'][-1200:]}"
    return result


def select_sample(tasks: list[dict[str, Any]], count: int) -> list[dict[str, Any]]:
    by_diff = {d: [t for t in tasks if t["difficulty"] == d] for d in VALID_DIFFICULTIES}
    chosen: list[dict[str, Any]] = []
    idx = 0
    while len(chosen) < count:
        added = False
        for d in VALID_DIFFICULTIES:
            if idx < len(by_diff[d]) and len(chosen) < count:
                chosen.append(by_diff[d][idx])
                added = True
        if not added:
            break
        idx += 1
    return chosen


def export_manifest(suite: dict[str, Any], sandbox_path: Path = DEFAULT_SANDBOX_PATH) -> dict[str, Any]:
    entries: list[dict[str, Any]] = []
    for task in suite["tasks"]:
        with tempfile.TemporaryDirectory(prefix="wd-manifest-") as tmp:
            work = Path(tmp) / "workdesk"
            shutil.copytree(
                sandbox_path,
                work,
                symlinks=True,
                ignore=shutil.ignore_patterns("node_modules", ".git"),
            )
            relevant = {e["path"] for e in task["base_mutations"]} | {e["path"] for e in task["gold_solution"]}
            clean_snap = _read_tree_texts(work, relevant)
            apply_edits(work, task["base_mutations"])
            base_snap = _read_tree_texts(work, relevant)
            apply_edits(work, task["gold_solution"])
            gold_snap = _read_tree_texts(work, relevant)
            base_diff, base_loc = _unified_diff(clean_snap, base_snap)
            gold_diff, gold_loc = _unified_diff(base_snap, gold_snap)
            entries.append(
                {
                    "task_id": task["task_id"],
                    "suite": task["suite"],
                    "difficulty": task["difficulty"],
                    "category": task["category"],
                    "title": task["title"],
                    "prompt": task["prompt"],
                    "target_files": task["target_files"],
                    "verify_test_paths": [vt["path"] for vt in task["verify_tests"]],
                    "base_diff_loc": base_loc,
                    "gold_diff_loc": gold_loc,
                    "base_diff": base_diff,
                    "gold_diff": gold_diff,
                }
            )
    return {
        "suite": suite["suite"],
        "version": suite.get("version", "1.0.0"),
        "task_count": len(entries),
        "difficulty_counts": {d: sum(1 for e in entries if e["difficulty"] == d) for d in VALID_DIFFICULTIES},
        "tasks": entries,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tasks", type=Path, default=DEFAULT_TASKS_PATH, help="Path to tasks.json")
    parser.add_argument("--sandbox", type=Path, default=DEFAULT_SANDBOX_PATH, help="Path to clean sandbox/workdesk")
    parser.add_argument("--validate-schema", action="store_true", help="Validate tasks.json schema and edit applicability")
    parser.add_argument("--verify-sample", type=int, metavar="N", help="Live-verify N balanced tasks (parent-RED, gold-GREEN)")
    parser.add_argument("--verify-all", action="store_true", help="Live-verify all tasks (parent-RED, gold-GREEN)")
    parser.add_argument("--task", type=str, help="Comma-separated task_id(s) to live-verify")
    parser.add_argument("--workers", type=int, default=2, help="Parallel verification workers (default: 2)")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true",
                        help="Run check/test without bubblewrap when it is unavailable (local smoke only)")
    parser.add_argument(
        "--export-manifest",
        nargs="?",
        const="-",
        default=None,
        help="Export manifest JSON (stdout if omitted or '-', else file path)",
    )
    args = parser.parse_args(argv)

    suite = load_suite(args.tasks)

    if args.validate_schema:
        errors = validate_schema(suite, args.sandbox)
        if errors:
            for err in errors:
                print(f"SCHEMA ERROR: {err}", file=sys.stderr)
            print(f"Schema validation FAILED ({len(errors)} errors).", file=sys.stderr)
            return 1
        print(f"Schema validation PASSED ({len(suite['tasks'])} tasks: 15 easy, 15 medium, 15 hard).")

    if args.export_manifest is not None:
        manifest = export_manifest(suite, args.sandbox)
        rendered = json.dumps(manifest, indent=2) + "\n"
        if args.export_manifest == "-":
            sys.stdout.write(rendered)
        else:
            out_path = Path(args.export_manifest)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(rendered, encoding="utf-8")
            print(f"Exported manifest ({manifest['task_count']} tasks) to {out_path}")

    selected: list[dict[str, Any]] = []
    if args.verify_all:
        selected = list(suite["tasks"])
    elif args.verify_sample is not None:
        selected = select_sample(suite["tasks"], args.verify_sample)
    elif args.task:
        wanted = [t.strip() for t in args.task.split(",") if t.strip()]
        by_id = {t["task_id"]: t for t in suite["tasks"]}
        missing = [w for w in wanted if w not in by_id]
        if missing:
            print(f"Unknown task_id(s): {', '.join(missing)}", file=sys.stderr)
            return 1
        selected = [by_id[w] for w in wanted]

    if selected:
        with tempfile.TemporaryDirectory(prefix="wd-template-") as tmpl_dir:
            template = prepare_template(args.sandbox, Path(tmpl_dir))
            results: list[dict[str, Any]] = []
            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
                future_map = {pool.submit(verify_task, task, template,
                                          allow_unsandboxed=args.allow_unsandboxed_local_smoke): task["task_id"] for task in selected}
                for future in concurrent.futures.as_completed(future_map):
                    res = future.result()
                    results.append(res)
                    status = "PASS" if res["ok"] else "FAIL"
                    base_why = "check-FAIL" if not res["base_check_ok"] else ("test-FAIL" if not res["base_test_ok"] else "UNEXPECTED-PASS")
                    print(
                        f"[{status}] {res['task_id']:12s} ({res['difficulty']:6s}/{res['category']:12s}) "
                        f"base={base_why:10s} gold={'GREEN' if res['gold_passed'] else 'RED':5s} ({res['elapsed_s']}s)",
                        flush=True,
                    )
                    if not res["ok"]:
                        print(res.get("failure_detail", ""), file=sys.stderr, flush=True)

        passed = sum(1 for r in results if r["ok"])
        print(f"\nVerified {passed}/{len(results)} tasks passed (parent-RED, gold-GREEN).")
        if passed != len(results):
            return 1

    if not any([args.validate_schema, args.export_manifest is not None, selected]):
        parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
