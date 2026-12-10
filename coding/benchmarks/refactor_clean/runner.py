#!/usr/bin/env python3
"""Verify working refactoring fixtures or grade a candidate's src/ directory."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import stat
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # CLI entry: make eval importable.
from eval.grade import command, sealed_node, type_escapes  # noqa: E402

ROOT = Path(__file__).resolve().parent
REQUIRED_OPTIONS = (
    "strict", "exactOptionalPropertyTypes", "noUncheckedIndexedAccess",
    "verbatimModuleSyntax", "erasableSyntaxOnly",
)
TEST_DRIVER = """\
import { run } from "node:test";
let passed = 0;
let failed = false;
for await (const { type, data } of run({ files: [process.argv[2]], isolation: "none" })) {
  if (type === "test:fail") {
    failed = true;
    console.error(data.name, data.details.error);
  }
  if (type === "test:pass" && !data.skip && !data.todo) passed++;
  if (data?.skip || data?.todo) failed = true;
}
if (failed || !passed) throw new Error("Tests failed, were skipped, or did not run");
"""

# Use the same parser as tsc: a textual search confuses callbacks, comments and strings for catches.
CATCH_AUDIT = """\
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const { default: ts } = await import(pathToFileURL(process.argv[2]).href);
const propagates = node => !!node && (ts.isThrowStatement(node)
  || (ts.isBlock(node) && propagates(node.statements.at(-1)))
  || (ts.isIfStatement(node) && propagates(node.thenStatement) && propagates(node.elseStatement)));
const mayBypassThrow = node => !ts.isFunctionLike(node) && !ts.isClassLike(node) && (
  ts.isReturnStatement(node) || ts.isBreakStatement(node) || ts.isContinueStatement(node)
  || !!ts.forEachChild(node, child => mayBypassThrow(child) || undefined)
);
for (const file of process.argv.slice(3)) {
  const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const visit = node => {
    if (ts.isCatchClause(node) && (!propagates(node.block) || mayBypassThrow(node.block))) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      console.log(`${file}:${line}: catch can swallow an exception`);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
}
"""


def load_tasks() -> dict[str, dict]:
    tasks: dict[str, dict] = {}
    for filename in ("tasks_sol.json", "tasks_neon.json", "tasks.json"):
        path = ROOT / filename
        if not path.is_file():
            continue
        manifest = json.loads(path.read_text(encoding="utf-8"))
        for task in manifest if isinstance(manifest, list) else manifest["tasks"]:
            task_id = task.get("task_id", task.get("id"))
            if not isinstance(task_id, str) or not re.fullmatch(r"rc_\d{2}_[a-z0-9_]+", task_id):
                raise ValueError(f"{filename}: invalid task ID {task_id!r}")
            tasks[task_id] = task  # A merged manifest can refine shard metadata.
    if not tasks:
        raise ValueError("no refactor_clean tasks found")
    return dict(sorted(tasks.items()))


def read_sources(candidate: Path) -> dict[str, str]:
    """Stage regular TypeScript source only, never candidate configs or harness files."""
    src = candidate / "src"
    if src.is_symlink() or not src.is_dir():
        raise ValueError("candidate must contain a real src/ directory")

    def fail(error: OSError) -> None:
        raise error

    sources: dict[str, str] = {}
    for directory, dirs, files in os.walk(src, onerror=fail):
        folder = Path(directory)
        for name in sorted(dirs + files):
            path = folder / name
            mode = path.lstat().st_mode
            if stat.S_ISDIR(mode):
                continue
            if not stat.S_ISREG(mode):
                raise ValueError(f"non-regular source entry: {path.relative_to(candidate)}")
            if path.suffix == ".ts":
                sources[path.relative_to(candidate).as_posix()] = path.read_text(encoding="utf-8")
    if "src/index.ts" not in sources:
        raise ValueError("missing src/index.ts")
    return dict(sorted(sources.items()))


def loc(sources: dict[str, str]) -> int:
    return sum(bool(line.strip()) for text in sources.values() for line in text.splitlines())


def clean_limit(task: dict, base_loc: int) -> int:
    limit = task.get("max_clean_loc", base_loc * 65 // 100)
    if type(limit) is not int or not 0 < limit <= base_loc * 65 // 100:
        raise ValueError("max_clean_loc must be a positive integer no greater than 65% of base LOC")
    return limit


def evaluate(task_id: str, task: dict, candidate: Path, base_loc: int, timeout: float) -> dict:
    suite = ROOT / "suites" / task_id
    limit = clean_limit(task, base_loc)
    reasons: list[str] = []
    escapes: list[str] = []
    result = dict(task_id=task_id, passed=False, public_ok=False, hidden_ok=False, tsc_ok=False,
                  base_loc=base_loc, clean_loc=0, max_clean_loc=limit, loc_reduction_pct=0.0,
                  escapes=escapes, reasons=reasons)
    try:
        sources = read_sources(candidate)
    except (OSError, ValueError) as error:
        reasons.append(str(error))
        return result
    clean = loc(sources)
    result.update(clean_loc=clean, loc_reduction_pct=round(100 * (base_loc - clean) / base_loc, 2))
    if clean > limit:
        reasons.append(f"source LOC {clean} exceeds {limit}")
    for name, text in sources.items():
        escapes.extend(f"{name}:{line}: {kind}" for kind, line in type_escapes(text, casts=True))
    if escapes:
        reasons.append("forbidden TypeScript escape")

    config = json.loads((suite / "tsconfig.json").read_text(encoding="utf-8"))
    options = config["compilerOptions"]
    if not all(options.get(key) is True for key in REQUIRED_OPTIONS):
        raise ValueError(f"{task_id}: missing required strict compiler options")
    tsc = shutil.which("tsc")
    if tsc is None:
        raise RuntimeError("tsc not found")
    ts_api = Path(tsc).resolve().parent.parent / "lib" / "typescript.js"

    def stage(work: Path) -> None:
        (work / "package.json").write_text('{"type":"module"}\n', encoding="utf-8")
        for name, text in sources.items():
            out = work / name
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(text, encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix="refactor-tsc-") as tmp:
        work = Path(tmp)
        stage(work)
        (work / "tsconfig.json").write_text(json.dumps({"compilerOptions": options, "files": list(sources)}),
                                            encoding="utf-8")
        checked = command(work, ["tsc", "-p", "tsconfig.json", "--noEmit", "--pretty", "false"], timeout)
        result["tsc_ok"] = checked["returncode"] == 0 and not checked["timeout"]
        if not result["tsc_ok"]:
            reasons.append("typecheck failed: " + checked["output"].strip())
        (work / "catch-audit.mjs").write_text(CATCH_AUDIT, encoding="utf-8")
        audit = command(work, ["node", "catch-audit.mjs", str(ts_api), *sources], timeout)
        if audit["returncode"] or audit["timeout"]:
            reasons.append("catch audit failed: " + audit["output"].strip())
        else:
            reasons.extend(audit["output"].splitlines())

    # Isolate suites from one another: candidate state and filesystem writes cannot carry over.
    # Never disclose hidden assertions or even candidate-controlled output from the hidden run.
    for visibility in ("public", "hidden"):
        with tempfile.TemporaryDirectory(prefix=f"refactor-{visibility}-") as tmp:
            work = Path(tmp)
            stage(work)
            tests = f"{visibility}.test.mjs"
            shutil.copyfile(suite / tests, work / tests)
            (work / "test-driver.mjs").write_text(TEST_DRIVER, encoding="utf-8")
            run = sealed_node(work, "test-driver.mjs", [tests], timeout=timeout)
        result[f"{visibility}_ok"] = run["completed"]
        if not run["completed"]:
            detail = ": " + run["output"].strip() if visibility == "public" and run["output"].strip() else ""
            reasons.append(f"{visibility} tests failed" + detail)
    result["passed"] = not reasons
    return result


def verify(task_id: str, task: dict, timeout: float) -> dict:
    suite = ROOT / "suites" / task_id
    base_sources = read_sources(suite / "base")
    base_loc = loc(base_sources)
    base = evaluate(task_id, task, suite / "base", base_loc, timeout)
    gold = evaluate(task_id, task, suite / "gold", base_loc, timeout)
    base_works = base["public_ok"] and base["hidden_ok"] and base["tsc_ok"]
    base_rejected = base["clean_loc"] > base["max_clean_loc"]
    shape_ok = 3 <= len(base_sources) <= 6 and 150 <= base_loc <= 320
    gold_size_ok = base_loc * 35 <= gold["clean_loc"] * 100 <= base_loc * 60
    return dict(task_id=task_id, passed=base_works and base_rejected and shape_ok and gold["passed"] and gold_size_ok,
                base_works=base_works, base_rejected=base_rejected, base_shape_ok=shape_ok,
                gold_size_ok=gold_size_ok, base=base, gold=gold)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--verify-all", action="store_true")
    mode.add_argument("--tasks", help="verify comma-separated task IDs or prefixes (e.g. rc_01,rc_02)")
    mode.add_argument("--task", help="grade or verify one task, by ID or unambiguous prefix")
    parser.add_argument("--candidate-dir", type=Path, help="candidate project with src/index.ts")
    parser.add_argument("--timeout", type=float, default=30, help="seconds per sandbox command")
    parser.add_argument("--json", action="store_true", help="emit a JSON verification report")
    args = parser.parse_args(argv)
    if args.candidate_dir and not args.task:
        parser.error("--candidate-dir requires --task")
    if not 0 < args.timeout < float("inf"):
        parser.error("--timeout must be positive and finite")

    try:
        tasks = load_tasks()
        selected = list(tasks) if args.verify_all else []
        if not args.verify_all:
            for key in (args.task or args.tasks).split(","):
                key = key.strip()
                matches = [name for name in tasks if name == key or name.startswith(f"{key}_")]
                if len(matches) != 1:
                    parser.error(f"unknown or ambiguous task: {key!r}")
                if matches[0] not in selected:
                    selected.append(matches[0])
        if args.candidate_dir:
            if len(selected) != 1:
                parser.error("--candidate-dir needs exactly one task")
            task_id = selected[0]
            base_loc = loc(read_sources(ROOT / "suites" / task_id / "base"))
            result = evaluate(task_id, tasks[task_id], args.candidate_dir, base_loc, args.timeout)
            print(json.dumps(result))
            return 0 if result["passed"] else 1
        results = [verify(task_id, tasks[task_id], args.timeout) for task_id in selected]
    except (OSError, RuntimeError, ValueError, KeyError) as error:
        if args.candidate_dir:
            print(json.dumps(dict(passed=False, public_ok=False, hidden_ok=False, tsc_ok=False,
                                  base_loc=None, clean_loc=None, loc_reduction_pct=None, escapes=[],
                                  reasons=[str(error)])))
        else:
            print(error, file=sys.stderr)
        return 2

    passed = sum(result["passed"] for result in results)
    if args.json:
        print(json.dumps({"passed": passed, "total": len(results), "results": results}, indent=2))
    else:
        for result in results:
            gold = result["gold"]
            print(f"[{'PASS' if result['passed'] else 'FAIL'}] {result['task_id']}: "
                  f"base_works={result['base_works']} base_rejected={result['base_rejected']} "
                  f"LOC {gold['base_loc']} -> {gold['clean_loc']} ({gold['loc_reduction_pct']}% less)")
            if not result["passed"]:
                print(json.dumps(result))
        print(f"{passed}/{len(results)} verified")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
