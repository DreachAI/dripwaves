#!/usr/bin/env python3
"""Runner for the DripWaves Visual / UI & Layout Benchmark Suite (DRPTR-33).

Auto-detects Playwright (local Node playwright / playwright-core), local headless
Chrome/Chromium (via Node 24 native CDP), or Daytona CLI fallback, typechecks
embedded classic and module <script> blocks via `tsc --checkJs`, runs each suite's
`verify.mjs` across 1440x900 desktop & 390x844 mobile, and verifies generated
PNG screenshots.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BENCH_DIR.parents[1]))
from eval.grade import command  # noqa: E402

TASKS_PATH = BENCH_DIR / "tasks.json"
DEFAULT_OUT_DIR = Path("/tmp/opencode/visual-bench-screenshots")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

CHROME_CANDIDATES = (
    os.environ.get("CHROME_BIN"),
    os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"),
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
)


def load_tasks() -> list[dict]:
    data = json.loads(TASKS_PATH.read_text(encoding="utf-8"))
    return data["tasks"]


def detect_environment() -> dict:
    node_bin = shutil.which("node")
    tsc_bin = shutil.which("tsc")
    daytona_bin = shutil.which("daytona-v0") or shutil.which("daytona")
    chrome_bin = next((p for p in CHROME_CANDIDATES if p and Path(p).exists()), None)

    playwright_ok = False
    if node_bin:
        probe = subprocess.run(
            [
                node_bin,
                "-e",
                "Promise.any([import('playwright'), import('playwright-core')]).then(()=>process.exit(0)).catch(()=>process.exit(1))",
            ],
            cwd=BENCH_DIR,
            capture_output=True,
            text=True,
            check=False,
        )
        playwright_ok = probe.returncode == 0

    if playwright_ok:
        mode = "playwright"
    elif node_bin and chrome_bin:
        mode = "chrome-cdp"
    elif daytona_bin:
        mode = "daytona"
    else:
        mode = "unavailable"

    return {
        "mode": mode,
        "node": node_bin,
        "tsc": tsc_bin,
        "chrome": chrome_bin,
        "playwright": playwright_ok,
        "daytona": daytona_bin,
    }


def _browser_binds() -> tuple[str, ...]:
    """Read-only mounts the sandboxed verifier needs: this suite, fonts, and a browser outside /usr."""
    binds = [str(BENCH_DIR)] + [p for p in ("/etc/fonts",) if Path(p).exists()]
    chrome = next((Path(p).resolve() for p in CHROME_CANDIDATES if p and Path(p).exists()), None)
    if chrome and not chrome.is_relative_to("/usr"):
        binds.append(str(chrome.parent))
    return tuple(binds)


class _InlineScripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.blocks: list[str] = []
        self.javascript = False

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.javascript = (dict(attrs).get("type") or "").strip().lower() in (
                "", "module", "text/javascript", "application/javascript")

    def handle_data(self, data):
        if self.javascript:
            self.blocks.append(data)

    def handle_endtag(self, tag):
        if tag == "script":
            self.javascript = False


def check_embedded_script_tsc(html_path: Path, *, strict_check_js: bool, allow_unsandboxed: bool = False) -> dict:
    """Typecheck every inline JavaScript block, including classic and module scripts."""
    if not shutil.which("tsc"):
        return {"ok": False, "skipped": True, "detail": "tsc not installed"}

    scripts = _InlineScripts()
    scripts.feed(html_path.read_text(encoding="utf-8"))
    source = "\n".join(scripts.blocks)
    if not source:
        return {"ok": True, "skipped": False, "detail": "no inline JavaScript body"}

    use_check_js = strict_check_js or ("@ts-check" in source)
    with tempfile.TemporaryDirectory(prefix="drip-vis-tsc-") as td:
        name = f"{html_path.stem}.mjs"
        (Path(td) / name).write_text(source + "\n", encoding="utf-8")
        cmd = ["tsc", "--noEmit", "--allowJs", *(["--checkJs"] if use_check_js else []),
               "--strict", "--target", "es2022", "--lib", "es2022,dom,dom.iterable", "--module", "esnext", name]
        proc = command(Path(td), cmd, 30, allow_unsandboxed_local_smoke=allow_unsandboxed)
        ok = proc["returncode"] == 0 and not proc["timeout"]
        return {
            "ok": ok,
            "check_js": use_check_js,
            "detail": "tsc ok" if ok else proc["output"].strip()[:600],
        }


def verify_png(path_str: str | None) -> dict:
    if not path_str:
        return {"ok": False, "detail": "missing path"}
    p = Path(path_str)
    if not p.exists():
        return {"ok": False, "detail": f"not found: {p}"}
    raw = p.read_bytes()
    if len(raw) < 100 or not raw.startswith(PNG_MAGIC):
        return {"ok": False, "detail": f"invalid PNG ({len(raw)} bytes)"}
    return {"ok": True, "bytes": len(raw), "path": str(p)}


def run_verify(
    task: dict,
    html_path: Path,
    out_dir: Path | None,
    *,
    strict_tsc: bool = True,
    timeout: int = 60,
    allow_unsandboxed: bool = False,
) -> dict:
    """Grade one HTML file. Candidates must use strict_tsc=True; only starters are graded without it.

    The page runs in a browser launched inside bubblewrap with a scrubbed env, a private
    user-data-dir and only a temp copy of the HTML writable; screenshots are copied out after.
    """
    tsc_result = check_embedded_script_tsc(html_path, strict_check_js=strict_tsc, allow_unsandboxed=allow_unsandboxed)
    with tempfile.TemporaryDirectory(prefix="drip-vis-run-") as td:
        work = Path(td)
        page = work / "index.html"
        shutil.copyfile(html_path, page)
        cmd = ["node", str(BENCH_DIR / task["verify_script"]), "--html", str(page), "--task-id", task["task_id"],
               "--out-dir", str(work / "shots")]
        proc = command(work, cmd, timeout, allow_unsandboxed_local_smoke=allow_unsandboxed, ro_binds=_browser_binds())
        try:
            parsed, _ = json.JSONDecoder().raw_decode(proc["output"], proc["output"].index("{"))
        except ValueError:
            parsed = {
                "task_id": task["task_id"],
                "passed": False,
                "error": f"Non-JSON verifier output (rc={proc['returncode']}): {proc['output'].strip()[:500]}",
                "checks": [],
                "screenshots": {},
            }
        if proc["returncode"] != 0 and parsed.get("passed"):
            parsed["passed"] = False
        parsed["html"] = str(html_path)
        shots = {}
        for key, value in (parsed.get("screenshots") or {}).items():
            src = Path(str(value))
            if out_dir is not None and src.is_file() and src.resolve().is_relative_to(work.resolve()):
                out_dir.mkdir(parents=True, exist_ok=True)
                shots[key] = str(Path(shutil.copyfile(src, out_dir / src.name)).resolve())
        parsed["screenshots"] = shots

    parsed["tsc"] = tsc_result
    if strict_tsc and not tsc_result["ok"]:
        parsed["passed"] = False

    if out_dir is not None:
        parsed["screenshot_validation"] = {
            "desktop_1440": verify_png(shots.get("desktop_1440")),
            "mobile_390": verify_png(shots.get("mobile_390")),
        }
    return parsed


def verify_all(out_dir: Path, *, json_output: bool = False, jobs: int = 4, allow_unsandboxed: bool = False) -> int:
    env = detect_environment()
    if env["mode"] in ("unavailable", "daytona"):
        msg = (
            "No local Playwright or Chrome/Chromium binary detected. "
            f"Detected env={json.dumps(env)}. Install Playwright or Chrome, or run inside a Daytona sandbox."
        )
        print(msg, file=sys.stderr)
        return 2

    tasks = load_tasks()
    out_dir.mkdir(parents=True, exist_ok=True)
    starter_dir = out_dir / "_starter"

    def _run_pair(task: dict) -> dict:
        starter_path = BENCH_DIR / task["starter_html"]
        gold_path = BENCH_DIR / task["gold_html"]

        starter_res = run_verify(task, starter_path, starter_dir, strict_tsc=False, allow_unsandboxed=allow_unsandboxed)
        gold_res = run_verify(task, gold_path, out_dir, strict_tsc=True, allow_unsandboxed=allow_unsandboxed)

        shots = gold_res.get("screenshot_validation", {})
        pngs_ok = shots.get("desktop_1440", {}).get("ok", False) and shots.get("mobile_390", {}).get("ok", False)
        starter_failed = not starter_res.get("passed", False)
        gold_passed = bool(gold_res.get("passed", False)) and pngs_ok

        return {
            "task_id": task["task_id"],
            "difficulty": task["difficulty"],
            "starter_failed": starter_failed,
            "starter_checks": f"{starter_res.get('passed_count', 0)}/{starter_res.get('total_checks', 0)}",
            "gold_passed": gold_passed,
            "gold_checks": f"{gold_res.get('passed_count', 0)}/{gold_res.get('total_checks', 0)}",
            "gold_tsc_ok": gold_res.get("tsc", {}).get("ok", False),
            "desktop_png_bytes": shots.get("desktop_1440", {}).get("bytes", 0),
            "mobile_png_bytes": shots.get("mobile_390", {}).get("bytes", 0),
            "engine": gold_res.get("engine"),
            "starter_detail": starter_res,
            "gold_detail": gold_res,
        }

    with ThreadPoolExecutor(max_workers=max(1, jobs)) as pool:
        results = list(pool.map(_run_pair, tasks))

    starter_fail_count = sum(1 for r in results if r["starter_failed"])
    gold_pass_count = sum(1 for r in results if r["gold_passed"])
    all_ok = starter_fail_count == len(tasks) and gold_pass_count == len(tasks)

    summary = {
        "suite": "visual",
        "environment": env,
        "out_dir": str(out_dir.resolve()),
        "total_tasks": len(tasks),
        "starters_failed": starter_fail_count,
        "golds_passed": gold_pass_count,
        "all_verified": all_ok,
        "tasks": [
            {k: v for k, v in r.items() if k not in ("starter_detail", "gold_detail")}
            for r in results
        ],
    }

    if json_output:
        print(json.dumps(summary, indent=2))
    else:
        print(f"Visual Benchmark Verification ({env['mode']}) — screenshots: {out_dir.resolve()}")
        print("-" * 104)
        print(
            f"{'Task ID':<34} {'Diff':<7} {'Starter':<13} {'Gold':<13} {'TSC':<5} {'1440 PNG':<10} {'390 PNG':<10}"
        )
        print("-" * 104)
        for r in results:
            s_tag = f"FAIL ({r['starter_checks']})" if r["starter_failed"] else "UNEXP PASS"
            g_tag = f"PASS ({r['gold_checks']})" if r["gold_passed"] else f"FAIL ({r['gold_checks']})"
            tsc_tag = "OK" if r["gold_tsc_ok"] else "ERR"
            print(
                f"{r['task_id']:<34} {r['difficulty']:<7} {s_tag:<13} {g_tag:<13} {tsc_tag:<5} "
                f"{r['desktop_png_bytes']:>7} B  {r['mobile_png_bytes']:>7} B"
            )
            if not r["gold_passed"]:
                failed_checks = [c for c in r["gold_detail"].get("checks", []) if not c.get("ok")]
                print(f"   GOLD FAILURES: {json.dumps(failed_checks)}")
                if not r["gold_tsc_ok"]:
                    print(f"   TSC ERROR: {r['gold_detail'].get('tsc', {}).get('detail')}")
            if not r["starter_failed"]:
                print("   ERROR: Starter unexpectedly passed!")
        print("-" * 104)
        print(
            f"TOTAL: starters_failed={starter_fail_count}/{len(tasks)}, "
            f"golds_passed={gold_pass_count}/{len(tasks)}, all_verified={all_ok}"
        )

    return 0 if all_ok else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="DripWaves Visual / UI & Layout Benchmark Runner")
    parser.add_argument("--verify-all", action="store_true", help="Verify all 10 starters FAIL and all 10 golds PASS + save PNGs")
    parser.add_argument("--task", help="Run a single task_id against --html (or gold if omitted)")
    parser.add_argument("--html", type=Path, help="Candidate HTML file to grade with --task")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR, help="Output directory for desktop/mobile PNG screenshots")
    parser.add_argument("--check-env", action="store_true", help="Print detected browser/Playwright/tsc/Daytona environment")
    parser.add_argument("--jobs", "-j", type=int, default=4, help="Parallel worker count for --verify-all")
    parser.add_argument("--json", action="store_true", help="Emit JSON output")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true",
                        help="Run the browser without bubblewrap when it is unavailable (local smoke only)")
    args = parser.parse_args(argv)

    if args.check_env:
        print(json.dumps(detect_environment(), indent=2))
        return 0

    if args.verify_all:
        return verify_all(args.out_dir, json_output=args.json, jobs=args.jobs,
                          allow_unsandboxed=args.allow_unsandboxed_local_smoke)

    if args.task:
        tasks = {t["task_id"]: t for t in load_tasks()}
        if args.task not in tasks:
            print(f"Unknown task_id: {args.task}. Valid: {', '.join(tasks)}", file=sys.stderr)
            return 2
        task = tasks[args.task]
        html_path = args.html if args.html else (BENCH_DIR / task["gold_html"])
        res = run_verify(task, html_path, args.out_dir, allow_unsandboxed=args.allow_unsandboxed_local_smoke)
        print(json.dumps(res, indent=2))
        return 0 if res.get("passed") else 1

    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
