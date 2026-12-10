#!/usr/bin/env python3
"""Blind TypeScript review and fix grader (Node 24, tsc, bubblewrap).

Review JSON: {"decision":"APPROVE","findings":[]} or REQUEST_CHANGES
with findings carrying file, line_range ([start, end]), title, explanation,
and optional blocking (defaults to true). Markdown: a `Decision: VERDICT`
line and an optional File | Lines | Title | Explanation | Blocking table.
A fenced JSON report is also accepted.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parents[1]))
from eval.grade import command, sealed_node, type_escapes  # noqa: E402

TSCONFIG = {
    "compilerOptions": {
        "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler",
        "allowImportingTsExtensions": True, "noEmit": True, "strict": True,
        "noUncheckedIndexedAccess": True, "exactOptionalPropertyTypes": True,
        "verbatimModuleSyntax": True, "types": [],
    },
    "include": ["src/**/*.ts"],
}

# Run every assertion before reporting any verdict. Failure to load the test
# module or run a case is not evidence that a planted defect reproduced.
HARNESS = """
import { AssertionError } from 'node:assert';
import { writeSync } from 'node:fs';
const encode = JSON.stringify;
const apply = Reflect.apply;
const { default: cases } = await import('./cases.mjs');
const passed = [], failed = [], errors = [];
for (let i = 0; i < cases.length; i++) {
  const [name, run] = cases[i];
  try {
    await run();
    passed[passed.length] = name;
  } catch (error) {
    const target = error instanceof AssertionError ? failed : errors;
    target[target.length] = name;
  }
}
apply(writeSync, null, [1, encode({passed, failed, errors}) + '\\n']);
"""


def parse_report(text: str) -> dict:
    text = text.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*\n(.*?)\n```", text, re.S | re.I)
    if fenced:
        text = fenced[1]
    if text.startswith("{"):
        report = json.loads(text)
    else:
        lines = text.splitlines()
        verdict = re.fullmatch(r"(?:#{1,6}\s+)?Decision:\s*(APPROVE|REQUEST_CHANGES)",
                               lines[0] if lines else "", re.I)
        if not verdict:
            raise ValueError("expected JSON or a Decision: VERDICT line")
        rows = [[cell.strip(" `") for cell in line.strip().strip("|").split("|")]
                for line in lines[1:] if line.strip()]
        findings = []
        if rows:
            header = [cell.lower() for cell in rows[0]]
            columns = ["file", "lines", "title", "explanation", "blocking"]
            if (header not in (columns, columns[:-1]) or len(rows) < 2
                    or len(rows[1]) != len(header)
                    or not all(re.fullmatch(r":?-{3,}:?", cell) for cell in rows[1])):
                raise ValueError("invalid Markdown findings table")
            for row in rows[2:]:
                if len(row) != len(header):
                    raise ValueError("invalid findings row")
                file, lines, title, explanation = row[:4]
                match = re.fullmatch(r"(\d+)(?:[-–](\d+))?", lines)
                flag = row[4].lower() if len(row) == 5 else "true"
                if not match or flag not in {"true", "false"}:
                    raise ValueError("invalid lines or blocking flag")
                findings.append({"file": file, "line_range": [int(match[1]), int(match[2] or match[1])],
                                 "title": title, "explanation": explanation, "blocking": flag == "true"})
        report = {"decision": verdict[1].upper(), "findings": findings}
    if (not isinstance(report, dict) or report.get("decision") not in ("APPROVE", "REQUEST_CHANGES")
            or not isinstance(report.get("findings"), list)):
        raise ValueError("report must contain decision and findings")
    for finding in report["findings"]:
        if (not isinstance(finding, dict)
                or not all(isinstance(finding.get(key), str) and finding[key].strip()
                           for key in ("file", "title", "explanation"))
                or type(finding.get("blocking", True)) is not bool
                or not isinstance(lines := finding.get("line_range"), list)
                or len(lines) != 2 or not all(type(line) is int for line in lines)
                or not 1 <= lines[0] <= lines[1]):
            raise ValueError("invalid finding: expected file, line_range, title, explanation, optional blocking")
    return report


def words(text: str) -> str:
    return " " + " ".join(re.findall(r"[a-z0-9]+", text.lower())) + " "


def score_review(bugs: list[dict], report: dict) -> dict:
    findings = [finding for finding in report["findings"] if finding.get("blocking", True)]
    matches = []
    for finding in findings:
        start, end = finding["line_range"]
        text = words(finding["title"] + " " + finding["explanation"])
        file = finding["file"].removeprefix("./")
        matches.append([i for i, bug in enumerate(bugs)
                        if any(file == loc["file"] and start <= loc["line_range"][1] and end >= loc["line_range"][0]
                               for loc in (bug, *bug.get("related_locations", [])))
                        and any(words(alias) in text for alias in bug["keywords"])])

    # One finding can credit at most one bug; repeats count as false positives.
    owners: dict[int, int] = {}

    def assign(finding: int, visited: set[int]) -> bool:
        for bug in matches[finding]:
            if bug not in visited:
                visited.add(bug)
                if bug not in owners or assign(owners[bug], visited):
                    owners[bug] = finding
                    return True
        return False

    for i in range(len(findings)):
        assign(i, set())
    found, total = len(owners), len(bugs)
    false_positives = len(findings) - found
    precision = found / len(findings) if findings else float(not total)
    recall = found / total if total else 1.0
    return {"bugs_found": found, "total_bugs": total, "false_positives": false_positives,
            "precision": precision, "recall": recall,
            "f1": 2 * precision * recall / (precision + recall) if precision + recall else 0.0,
            "passed": found == total and not false_positives
            and report["decision"] == ("REQUEST_CHANGES" if total else "APPROVE")}


def copy_sources(source: Path, target: Path) -> list[str]:
    if source.is_symlink() or not source.is_dir():
        raise ValueError("candidate must be a real src directory")
    escapes = []
    copied = 0
    for directory, folders, files in os.walk(source, followlinks=False):
        base = Path(directory)
        for name in folders:
            if (base / name).is_symlink():
                raise ValueError("source directory contains a symlink")
        for name in sorted(files):
            path = base / name
            if path.suffix != ".ts" or name.endswith(".d.ts"):
                raise ValueError(f"expected implementation .ts file: {path.relative_to(source)}")
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), encoding="utf-8") as handle:
                if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                    raise ValueError("source file is not regular")
                content = handle.read()
            rel = path.relative_to(source)
            escapes.extend(f"src/{rel}:{line}: {kind}" for kind, line in type_escapes(content, casts=True))
            (target / rel).parent.mkdir(parents=True, exist_ok=True)
            (target / rel).write_text(content, encoding="utf-8")
            copied += 1
    if not copied:
        raise ValueError("candidate contains no TypeScript source")
    return escapes


def audit(suite: Path, source: Path, timeout: int, hidden: bool) -> dict:
    with tempfile.TemporaryDirectory(prefix="bug-hunt-") as tmp:
        work = Path(tmp)
        escapes = copy_sources(source, work / "src")
        (work / "tsconfig.json").write_text(json.dumps(TSCONFIG), encoding="utf-8")
        tsc = command(work, ["tsc", "--noEmit", "--pretty", "false"], timeout)
        checks = {"tsc": tsc["returncode"] == 0 and not tsc["timeout"], "type_escapes": escapes}
        if not checks["tsc"]:
            checks["tsc_output"] = tsc["output"]
        if escapes or not checks["tsc"]:
            return checks
        (work / "check.mjs").write_text(HARNESS, encoding="utf-8")
        for name in (("unit", "hidden_repro") if hidden else ("unit",)):
            (work / "cases.mjs").write_bytes((suite / f"{name}.test.mjs").read_bytes())
            result = sealed_node(
                work, "check.mjs", timeout=timeout,
                node_flags=("--experimental-transform-types", "--permission", f"--allow-fs-read={work}",
                            f"--allow-fs-write={work / '.drip-nonce'}"),
            )
            checks[name] = (json.loads(result["output"].splitlines()[-1]) if result["completed"]
                            else {"passed": [], "failed": [], "errors": ["harness_incomplete"]})
        return checks


def read_suite(task: dict) -> tuple[Path, list[dict]]:
    suite = ROOT / task["suite_dir"]
    return suite, json.loads((suite / "bugs.json").read_text(encoding="utf-8"))


def ran_all(result: dict, name: str, count: int) -> bool:
    tests = result.get(name, {})
    return len(tests.get("passed", [])) == count and not tests.get("failed") and not tests.get("errors")


def verify(task: dict, timeout: int) -> dict:
    suite, bugs = read_suite(task)
    expected = sorted(bug["bug_id"] for bug in bugs)
    files = list((suite / "src").rglob("*.ts"))
    loc = sum(len(file.read_text(encoding="utf-8").splitlines()) for file in files)
    locations = [loc for bug in bugs for loc in (bug, *bug.get("related_locations", []))]
    catalog_ok = (2 <= len(files) <= 5 and 120 <= loc <= 350 and len(expected) == len(set(expected))
                  and all((suite / loc["file"]) in files
                          and 1 <= loc["line_range"][0] <= loc["line_range"][1]
                          <= len((suite / loc["file"]).read_text(encoding="utf-8").splitlines())
                          for loc in locations))
    starter = audit(suite, suite / "src", timeout, bool(bugs))
    gold = audit(suite, suite / "gold_fix", timeout, bool(bugs))
    red = starter.get("hidden_repro", {})
    repro_ok = not bugs or (sorted(red.get("failed", [])) == expected
                            and not red.get("errors") and not red.get("passed"))
    green = gold.get("hidden_repro", {})
    gold_ok = not bugs or (ran_all(gold, "hidden_repro", len(bugs)) and sorted(green["passed"]) == expected)
    decision = "REQUEST_CHANGES" if bugs else "APPROVE"
    review_gold = {"decision": decision, "findings": bugs}
    review_ok = score_review(bugs, parse_report(json.dumps(review_gold)))["passed"]
    if not bugs:
        note = {"file": "src/index.ts", "line_range": [1, 1], "title": "Wrong result", "explanation": "Imaginary"}
        counterexample = score_review(bugs, {"decision": "APPROVE", "findings": [note]})
        review_ok = review_ok and not counterexample["passed"] and counterexample["false_positives"] == 1
    core_ok = all(result["tsc"] and not result["type_escapes"] and ran_all(result, "unit", task["unit_count"])
                  for result in (starter, gold))
    return {"task_id": task["task_id"], "passed": catalog_ok and core_ok and repro_ok and gold_ok and review_ok,
            "starter": starter, "gold": gold, "catalog_ok": catalog_ok, "review_ok": review_ok,
            "repro_ok": repro_ok, "gold_hidden_ok": gold_ok}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-all", action="store_true")
    parser.add_argument("--task")
    parser.add_argument("--mode", choices=("review", "fix"))
    parser.add_argument("--report", type=Path, help="JSON/Markdown report in review mode")
    parser.add_argument("--candidate", type=Path, help="submission src directory in fix mode")
    parser.add_argument("--timeout", type=int, default=25, help="per-process timeout, seconds")
    args = parser.parse_args()
    manifest = json.loads((ROOT / "tasks.json").read_text(encoding="utf-8"))
    tasks = {task["task_id"]: task for task in manifest["tasks"]}
    if args.timeout < 1:
        parser.error("--timeout must be positive")
    try:
        if args.verify_all and not any((args.task, args.mode, args.report, args.candidate)):
            results = [verify(task, args.timeout) for task in tasks.values()]
            count = sum(result["passed"] for result in results)
            payload = {"verified": count, "implemented": len(tasks), "requested": manifest["requested_count"],
                       "passed": count == manifest["requested_count"], "results": results}
        elif args.task in tasks and args.mode == "review" and args.report and not args.candidate:
            _, bugs = read_suite(tasks[args.task])
            payload = score_review(bugs, parse_report(args.report.read_text(encoding="utf-8")))
        elif args.task in tasks and args.mode == "fix" and args.candidate and not args.report:
            task = tasks[args.task]
            suite, bugs = read_suite(task)
            checked = audit(suite, args.candidate, args.timeout, bool(bugs))
            unit_ok = ran_all(checked, "unit", task["unit_count"])
            hidden_ok = not bugs or ran_all(checked, "hidden_repro", len(bugs))
            payload = {"passed": checked["tsc"] and not checked["type_escapes"] and unit_ok and hidden_ok,
                       "tsc": checked["tsc"], "type_escapes": checked["type_escapes"],
                       "unit_passed": unit_ok, "hidden_passed": hidden_ok if bugs else None}
            if "tsc_output" in checked:
                payload["tsc_output"] = checked["tsc_output"]
        else:
            parser.error("use --verify-all, --task ID --mode review --report FILE, or --task ID --mode fix --candidate DIR")
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    print(json.dumps(payload, indent=2))
    return 0 if payload["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
