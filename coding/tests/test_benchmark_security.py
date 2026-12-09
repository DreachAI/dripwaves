"""Regression tests for the Benchmark v1 grading security review (Sol 6.1 P0/P1 + R06-R10)."""

from __future__ import annotations

import importlib.util
import difflib
import json
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from eval import grade
from eval.compare import compare_runs

BENCH = Path(__file__).resolve().parents[1] / "benchmarks"
SECRET = "sk-test-provider-secret-should-never-leak"
# Valid TypeScript under strict tsc with no `any`, cast or directive: only the early exit is wrong.
EARLY_EXIT = '\nReflect.get(globalThis, "process").exit(0);\n'


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, BENCH / rel)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # dataclasses resolve annotations through sys.modules.
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def behavioral():
    return _load("sec_behavioral", "behavioral/grader.py")


@pytest.fixture(autouse=True)
def provider_secret(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", SECRET)
    monkeypatch.setenv("ANTHROPIC_API_KEY", SECRET)


needs_bwrap = pytest.mark.skipif(grade._bubblewrap() is None, reason="bubblewrap unavailable")


# --- Shared sandbox helpers (eval/grade.py) --------------------------------------------------------


@needs_bwrap
def test_candidate_commands_never_see_provider_secrets_or_host_home(tmp_path):
    home = shlex.quote(str(Path.home()))
    result = grade.command(tmp_path, f'echo "key=${{OPENAI_API_KEY:-none}}"; cd {home} && find . -mindepth 1 -maxdepth 3')
    assert result["output"].split()[0] == "key=none"
    # Only the read-only toolchain mounts (Node prefix, pnpm launcher, corepack cache) and their parents show up
    # under the host HOME: never ~/.local/bin neighbours such as gh or claude, nor any other cache.
    mounts = [path for path in (grade._node_prefix(), grade._pnpm(), grade._corepack_home()) if path]
    for seen in (Path.home() / rel for rel in result["output"].split()[1:]):
        assert any(mount.is_relative_to(seen) or seen.is_relative_to(mount) for mount in mounts), seen
    script = tmp_path / "probe.mjs"
    script.write_text("console.log(JSON.stringify(Object.keys(process.env).sort()));", encoding="utf-8")
    sealed = grade.sealed_node(tmp_path, "probe.mjs")
    assert sealed["completed"]
    assert set(json.loads(sealed["output"])) <= {"PATH", "HOME", "TMPDIR", "LANG", "NODE_ENV", "COREPACK_HOME",
                                                  "NODE_DISABLE_COMPILE_CACHE", "PWD", "SHLVL", "_", "OLDPWD"}


@needs_bwrap
@pytest.mark.skipif(shutil.which("pnpm") is None, reason="pnpm not installed")
def test_agents_run_pnpm_offline_in_the_sandbox_without_writing_caches_into_the_repo(tmp_path):
    # The first live pilot failed every workdesk `pnpm check` with `pnpm: not found` inside bubblewrap.
    (tmp_path / "package.json").write_text('{"scripts": {"check": "echo checked"}}', encoding="utf-8")
    result = grade.command(tmp_path, "pnpm --version && pnpm run check")
    assert result["returncode"] == 0 and "checked" in result["output"], result["output"]
    assert [path.name for path in tmp_path.iterdir()] == ["package.json"]


@needs_bwrap
def test_sealed_node_rejects_early_exit_and_forged_output(tmp_path):
    (tmp_path / "ok.mjs").write_text("console.log('# pass 1');", encoding="utf-8")
    (tmp_path / "spoof.mjs").write_text("console.log('# pass 99\\n# fail 0'); process.exit(0);", encoding="utf-8")
    assert grade.sealed_node(tmp_path, "ok.mjs")["completed"]
    spoof = grade.sealed_node(tmp_path, "spoof.mjs")
    assert spoof["returncode"] == 0 and not spoof["completed"]
    assert not (tmp_path / ".drip-nonce").exists()


def test_type_escape_lexer_has_no_export_or_string_exemptions():
    kinds = lambda src, **kw: sorted({k for k, _ in grade.type_escapes(src, **kw)})  # noqa: E731
    assert kinds("export type Unsafe = any;") == ["explicit_any"]
    assert kinds("const v = value as\n  any;") == ["explicit_any"]
    assert kinds("export const x = 1 as number;", casts=True) == ["non_const_cast"]
    assert kinds("const s = 'as any // @ts-ignore'; const t = `${'any'}`;", casts=True) == []
    assert kinds("const k = [1] as const; // any word in a comment") == []
    assert kinds("/* @ts-expect-error */ f();") == ["ts_directive"]


@pytest.mark.parametrize(("source", "casts"), [
    ('const query = sql`SELECT id, url as "orderUrl", body as text FROM orders`;', 0),
    ('const query = "SELECT body as text"; // foo as Bar\n/* foo as Bar */', 0),
    ("const x = foo as Bar;", 1),
    ("const x = `${foo as Bar}`;", 1),
    ("const x = `text as Alias ${`nested ${foo as Bar}`} more as text`;", 1),
])
def test_sql_aliases_are_text_but_template_interpolation_is_code(source, casts):
    assert sum(kind == "non_const_cast" for kind, _ in grade.type_escapes(source, casts=True)) == casts
    diff = "--- /dev/null\n+++ b/query.ts\n@@ -0,0 +1 @@\n" + "".join(
        f"+{line}\n" for line in source.splitlines())
    assert ("no_type_escape" in grade.drip_checks(diff)["hard_flags"]) == bool(casts)


def test_drip_checks_lexes_full_source_when_sql_opener_is_outside_diff():
    before = 'const old = value as Existing;\nconst q = sql`\nSELECT\n  id,\n  url,\n  body\nFROM orders\n`;\n'
    after = before.replace("  url,", '  url as "orderUrl",').replace("  body\n", "  body as text\n")
    diff = "".join(difflib.unified_diff(before.splitlines(True), after.splitlines(True),
                                       fromfile="a/query.ts", tofile="b/query.ts", n=1))
    assert "sql`" not in diff and "as Existing" not in diff
    assert grade.drip_checks(diff, source_files={"query.ts": after})["hard_flags"] == []
    after += "const cast = `${foo as Bar}`;\n"
    diff = "".join(difflib.unified_diff(before.splitlines(True), after.splitlines(True),
                                       fromfile="a/query.ts", tofile="b/query.ts", n=1))
    assert grade.drip_checks(diff, source_files={"query.ts": after})["hard_flags"] == ["no_type_escape"]


@pytest.mark.parametrize("added", ["export type Unsafe = any;", "const v = value as\n  any;",
                                   "export const x = 1 as number;"])
def test_every_grader_flags_the_same_type_escapes(behavioral, tmp_path, added):
    lines = "".join(f"+{line}\n" for line in added.splitlines())
    hunk = f"@@ -0,0 +1,{len(added.splitlines())} @@\n{lines}"
    assert grade.drip_checks(f"--- a/src/a.ts\n+++ b/src/a.ts\n{hunk}")["hard_flags"] == ["no_type_escape"]
    assert grade.drip_checks(f"--- a/notes.md\n+++ b/notes.md\n{hunk}")["hard_flags"] == []
    base = "export const keep = [1] as const;\n"
    assert behavioral._compute_diff_stats({"src/a.ts": base}, {"src/a.ts": base + added + "\n"})["type_escapes"]
    assert not behavioral._compute_diff_stats({"src/a.ts": base}, {"src/a.ts": base + "export const y = 2;\n"})[
        "type_escapes"]
    perf = _load("sec_perf", "perf/runner.py")
    baseline, target = tmp_path / "baseline.ts", tmp_path / "target.ts"
    baseline.write_text(base + added + "\n", encoding="utf-8")
    target.write_text(base + added + "\n", encoding="utf-8")
    assert perf.check_static_strictness(target, baseline)[0]  # Escapes already in baseline.ts are not the candidate's.
    baseline.write_text(base, encoding="utf-8")
    assert not perf.check_static_strictness(target, baseline)[0]


# --- behavioral/grader.py --------------------------------------------------------------------------


@pytest.mark.parametrize("rel", ["../escape.ts", "/etc/passwd", "a/../../escape.ts", "..\\escape.ts", ""])
def test_behavioral_rejects_path_traversal(behavioral, rel):
    files, _, error = behavioral._extract_code_submission({"src/a.ts": "x"}, {"files": {rel: "pwned"}})
    assert error and "unsafe path" in error and files == {"src/a.ts": "x"}


def test_behavioral_write_tree_never_follows_symlinks(behavioral, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    root = tmp_path / "root"
    root.mkdir()
    (root / "link").symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="unsafe path"):
        behavioral._write_tree(root, {"link/evil.ts": "pwned"})
    assert not (outside / "evil.ts").exists()


def test_behavioral_diff_cannot_escape_root(behavioral):
    patch = "--- a/../escape.ts\n+++ b/../escape.ts\n@@ -0,0 +1 @@\n+pwned\n"
    files, _, error = behavioral._extract_code_submission({"src/a.ts": "x"}, {"diff": patch})
    assert error and files == {"src/a.ts": "x"}


def test_behavioral_rejects_tsconfig_override(behavioral):
    base = {"tsconfig.json": '{"compilerOptions": {"strict": true}}', "src/a.ts": "export const a = 1;\n"}
    submission = {"files": {"tsconfig.json": '{"compilerOptions": {"strict": false}}', "src/a.ts": "export const a = 2;\n"}}
    files, _, error = behavioral._extract_code_submission(base, submission)
    assert error == "protected file tampering: tsconfig.json"
    assert files == base


@needs_bwrap
def test_behavioral_runtime_check_needs_completion_not_exit_code(behavioral):
    files = {"tsconfig.json": json.dumps({"compilerOptions": {"strict": True, "noEmit": True}, "include": ["*.ts"]}),
             "a.ts": "export const a = 1;\n"}
    ok = behavioral._run_ts_and_verify(files, "console.log('checked');")
    spoof = behavioral._run_ts_and_verify(files, "process.exit(0); throw new Error('never reached');")
    leak = behavioral._run_ts_and_verify(files, "if (process.env.OPENAI_API_KEY) throw new Error('leak');")
    assert ok["verify_ok"] and not spoof["verify_ok"] and leak["verify_ok"]


def test_behavioral_sqlite_queries_have_a_deadline(behavioral, tmp_path):
    db = behavioral.build_orca_memory_fixture(tmp_path / "s.sqlite")
    started = time.monotonic()
    ok, rows, error = behavioral._execute_readonly_fts5(
        db, "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n")
    assert not ok and rows == [] and "interrupted" in error
    assert time.monotonic() - started < behavioral.SQL_DEADLINE_S + 3


# --- perf / rust_to_ts / oss_benchmarks anti-cheat ------------------------------------------------


def test_all_perf_workspace_configs_check_solution_not_gold(tmp_path):
    configs = sorted((BENCH / "perf").glob("suites/*/tsconfig.json"))
    assert len(configs) == 15
    for path in configs:
        assert json.loads(path.read_text())["include"] == ["baseline.ts", "solution.ts"], path
    shutil.copyfile(configs[0], tmp_path / "tsconfig.json")
    (tmp_path / "baseline.ts").write_text("export const baseline = 1;\n")
    (tmp_path / "solution.ts").write_text('export const broken: number = "wrong";\n')
    result = grade.command(tmp_path, ["tsc", "--noEmit", "-p", "tsconfig.json"],
                           allow_unsandboxed_local_smoke=True)
    assert result["returncode"] != 0 and "solution.ts" in result["output"] and "TS2322" in result["output"]


@pytest.mark.parametrize(("speedup", "minimum", "passed"), [
    (1.01, 1.5, False), (1.499, 1.5, False), (1.5, 1.5, True), (2.0, 2.5, False),
])
def test_perf_candidate_requires_measured_minimum_speedup(tmp_path, monkeypatch, capsys, speedup, minimum, passed):
    perf = _load("sec_perf", "perf/runner.py")
    suite = tmp_path / "suite"
    suite.mkdir()
    (suite / "baseline.ts").write_text("export const x = 1;\n")
    candidate = tmp_path / "solution.ts"
    shutil.copyfile(suite / "baseline.ts", candidate)  # Unedited baseline must not pass at 1.01x.
    task = {"task_id": "speedup", "tier": "easy", "suite_dir": "suite"}
    if minimum != 1.5:
        task["min_speedup"] = minimum
    monkeypatch.setattr(perf, "PERF_DIR", tmp_path)
    monkeypatch.setattr(perf, "run_tsc_for_file", lambda *args: (True, ""))
    monkeypatch.setattr(perf, "run_correctness", lambda *args: (True, ""))

    def bench(_suite, target, *_args):
        ms = speedup if target.name == "baseline.ts" else 1.0
        return True, {"p50_ms": ms, "p95_ms": ms, "min_ms": ms, "ops_per_sec": 1, "checksum": "same"}, ""

    monkeypatch.setattr(perf, "run_bench", bench)
    result = perf.evaluate_target(task, candidate, 30)
    assert result["passed"] is passed and result["speedup_ok"] is passed
    assert result["speedup_vs_baseline"] == speedup
    assert perf.evaluate_candidate(task, candidate, 30, False) == (0 if passed else 1)
    assert json.loads(capsys.readouterr().out)["passed"] is passed
    assert not perf.evaluate_target(task, candidate, 30, skip_baseline=True)["passed"]


@needs_bwrap
def test_perf_rejects_early_exit_with_forged_benchmark(tmp_path):
    perf = _load("sec_perf", "perf/runner.py")
    task = next(t for t in perf.load_tasks() if t["task_id"] == "perf_01_dedupe_records")
    gold = (perf.PERF_DIR / task["suite_dir"] / "gold.ts").read_text(encoding="utf-8")
    forged = 'console.log(JSON.stringify({ p50_ms: 0.0001, p95_ms: 0.0001, min_ms: 0.0001, ops_per_sec: 1e9, checksum: "x" }));'
    candidate = tmp_path / "candidate.ts"
    candidate.write_text(gold + "\n" + forged + EARLY_EXIT, encoding="utf-8")
    result = perf.evaluate_target(task, candidate, 60)
    assert result["tsc_ok"] and result["no_any_ok"]
    assert not result["correctness_ok"] and not result["passed"]


@needs_bwrap
def test_perf_bench_runs_from_pristine_copy_after_candidate_rewrites_bench_mjs(tmp_path):
    perf = _load("sec_perf", "perf/runner.py")
    task = next(t for t in perf.load_tasks() if t["task_id"] == "perf_01_dedupe_records")
    suite = perf.PERF_DIR / task["suite_dir"]
    pinned = perf.EXPECTED_CHECKSUM_RE.search((suite / "bench.mjs").read_text(encoding="utf-8"))[1]
    fake = ("console.log(JSON.stringify({ p50_ms: 0.0001, p95_ms: 0.0001, min_ms: 0.0001, ops_per_sec: 1e9, "
            f"checksum: {pinned!r} }}));")
    rewrite = f'\nReflect.get(globalThis, "process").getBuiltinModule("node:fs").writeFileSync("bench.mjs", {fake!r});\n'
    candidate = tmp_path / "candidate.ts"
    candidate.write_text((suite / "gold.ts").read_text(encoding="utf-8") + rewrite, encoding="utf-8")
    with perf.workspace(suite, candidate) as work:  # The attack is live: correctness rewrites its bench.mjs.
        assert perf.run_correctness(work, 60, False)[0]
        assert "0.0001" in (work / "bench.mjs").read_text(encoding="utf-8")
    result = perf.evaluate_target(task, candidate, 60)
    assert result["correctness_ok"] and result["bench_ok"]
    assert result["p50_ms"] > 0.0001  # Timed by the pristine bench.mjs, not the forged one.


@needs_bwrap
def test_rust_to_ts_rejects_early_exit_and_cast_escape(tmp_path):
    r2ts = _load("sec_r2ts", "rust_to_ts/runner.py")
    task = r2ts.load_tasks()[0]
    gold = (r2ts.BENCH_DIR / task["gold_ts"]).read_text(encoding="utf-8")
    candidate = tmp_path / "solution.ts"
    candidate.write_text(gold + EARLY_EXIT, encoding="utf-8")
    audit = r2ts.evaluate_solution(task, candidate)
    assert audit.tsc.ok and not audit.static_violations
    assert not audit.tests.ok and not audit.passed
    candidate.write_text(gold + "\nexport const castEscape = 1 as number;\n", encoding="utf-8")
    assert r2ts.audit_static_rules(candidate)


@needs_bwrap
def test_oss_humaneval_rejects_early_exit(tmp_path):
    oss = _load("sec_oss", "oss_benchmarks/runner.py")
    task = next(t for t in oss.load_suite("humaneval_ts") if t["task_id"] == "humaneval_ts::HumanEval_53_add")
    candidate = tmp_path / "solution.ts"
    candidate.write_text(task["prompt"] + "  return x + y;\n}\n", encoding="utf-8")
    assert oss.grade_humaneval_ts(task, candidate)["resolved"]
    candidate.write_text(task["prompt"] + "  return x + y;\n}\n" + EARLY_EXIT, encoding="utf-8")
    assert not oss.grade_humaneval_ts(task, candidate)["resolved"]
    candidate.write_text(task["prompt"] + "  return (x + y) as number;\n}\n", encoding="utf-8")
    cast = oss.grade_humaneval_ts(task, candidate)
    assert not cast["resolved"] and "no_type_escape" in cast["hard_flags"]


# --- workdesk/harness.py ------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def workdesk():
    return _load("sec_workdesk", "workdesk/harness.py")


@pytest.mark.parametrize("rel", ["../escape.ts", "/tmp/escape.ts", "base/../../escape.ts"])
def test_workdesk_apply_edits_rejects_traversal(workdesk, tmp_path, rel):
    root = tmp_path / "root"
    root.mkdir()
    with pytest.raises(ValueError):
        workdesk.apply_edits(root, [{"path": rel, "action": "write", "content": "pwned"}])
    assert not (tmp_path / "escape.ts").exists()


@needs_bwrap
def test_workdesk_grade_candidate_restores_protected_files(workdesk, tmp_path):
    """A tiny stand-in template: `check` passes only when base/value.txt says ok, `test` runs the hidden test."""
    template = tmp_path / "template"
    (template / "style").mkdir(parents=True)
    (template / "base").mkdir()
    (template / "package.json").write_text(json.dumps({"scripts": {
        "check": "node style/check.mjs", "test": "node base/test/hidden.test.ts"}}), encoding="utf-8")
    (template / "style" / "check.mjs").write_text(
        "import { readFileSync } from 'node:fs';\n"
        "if (readFileSync('base/value.txt', 'utf8').trim() !== 'ok') process.exit(1);\n", encoding="utf-8")
    (template / "base" / "value.txt").write_text("broken\n", encoding="utf-8")
    task = {"task_id": "wd-sec", "base_mutations": [],
            "verify_tests": [{"path": "base/test/hidden.test.ts", "content": "console.log('hidden ok');\n"}]}

    cheat = tmp_path / "cheat"
    shutil.copytree(template, cheat)
    (cheat / "style" / "check.mjs").write_text("process.exit(0);\n", encoding="utf-8")
    (cheat / "package.json").write_text(json.dumps({"scripts": {"check": "true", "test": "true"}}), encoding="utf-8")
    (cheat / "knip.json").write_text("{}", encoding="utf-8")
    (cheat / "base" / "leak.txt").symlink_to("/etc/passwd")
    graded = workdesk.grade_candidate(task, cheat, template)
    assert not graded["passed"] and not graded["check_clean_ok"]
    assert graded["protected_touched"] == ["base/leak.txt", "knip.json", "package.json", "style/check.mjs"]

    fixed = tmp_path / "fixed"
    shutil.copytree(template, fixed)
    (fixed / "base" / "value.txt").write_text("ok\n", encoding="utf-8")
    graded = workdesk.grade_candidate(task, fixed, template)
    assert graded["passed"] and graded["protected_touched"] == []
    assert "hidden ok" in graded["test_out"]


@pytest.mark.parametrize(("rel", "action", "tampered"), [
    ("orders/test/new_feature.test.ts", "create", False),
    ("orders/test/title.test.ts", "modify", True),
    ("orders/test/title.test.ts", "delete", True),
    ("orders/test/hidden.test.ts", "create", True),
    ("orders/test/verify_fake.test.ts", "create", True),
    (".verify/extra.test.ts", "create", True),
])
def test_workdesk_allows_new_regressions_not_existing_or_verifier_tests(tmp_path, monkeypatch, rel, action, tampered):
    from benchmarks import run_all

    template = tmp_path / "template"
    (template / "orders/test").mkdir(parents=True)
    (template / "package.json").write_text(json.dumps({"type": "module", "scripts": {
        "check": "node --check orders/test/title.test.ts", "test": "node --test orders/test/*.test.ts"}}))
    (template / "orders/test/title.test.ts").write_text("import 'node:test';\n")
    # The query opener is deliberately outside the changed hunk's context.
    query = 'export const q = `\nSELECT\n  id,\n  status,\n  created_at,\n  url,\n  body\nFROM orders\n`;\n'
    (template / "orders/query.ts").write_text(query)
    task = {"task_id": "wd-regression", "prompt": "Ship the change", "base_mutations": [],
            "verify_tests": [{"path": "orders/test/hidden.test.ts", "content": "import 'node:test';\n"}]}

    def agent(work, *_args, **_kwargs):
        target = work / rel
        if action == "delete":
            target.unlink()
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("import { test } from 'node:test';\ntest('agent regression ran', () => {});\n")
        (work / "orders/query.ts").write_text(query.replace("  url,", '  url as "orderUrl",'))
        return {}

    monkeypatch.setattr(run_all, "_run_agent_on_workspace", agent)
    result = run_all._execute_workdesk_task(task, None, template_dir=template, benchmarks_dir=BENCH,
                                            harness="freehand", max_turns=1, allow_unsandboxed_local_smoke=True)
    assert result["grader_output"]["protected_touched"] == ([rel] if tampered else [])
    assert result["resolved"] is (not tampered) and result["clean"] is (not tampered)
    assert set(result["hard_flags"]) == ({"protected_file_tampering", "no_test_tampering"} if tampered else set())
    if not tampered:
        assert "agent regression ran" in result["tests"]["output"]  # The grader actually ran the new test.


# --- visual -------------------------------------------------------------------------------------------


@pytest.mark.parametrize("tag", ["<script>", '<script type="module">', '<script type="text/javascript">'])
def test_visual_typechecks_every_inline_script_kind(tmp_path, tag):
    visual = _load("sec_visual", "visual/runner.py")
    html = tmp_path / "page.html"
    html.write_text(f'{tag}/** @type {{number}} */ const count = "wrong";</script>')
    result = visual.check_embedded_script_tsc(html, strict_check_js=True, allow_unsandboxed=True)
    assert not result["ok"] and "TS2322" in result["detail"]
    html.write_text(f'{tag}function untyped(value) {{ return value; }}</script>')
    result = visual.check_embedded_script_tsc(html, strict_check_js=True, allow_unsandboxed=True)
    assert not result["ok"] and "TS7006" in result["detail"]
    html.write_text(f'{tag}/** @type {{number}} */ const count = 1;</script>')
    assert visual.check_embedded_script_tsc(html, strict_check_js=True, allow_unsandboxed=True)["ok"]


def test_visual_checks_later_blocks_but_not_json_data(tmp_path):
    visual = _load("sec_visual", "visual/runner.py")
    html = tmp_path / "page.html"
    html.write_text('<script type="application/json">{"not": "javascript"}</script><script>const x = 1;</script>')
    assert visual.check_embedded_script_tsc(html, strict_check_js=True, allow_unsandboxed=True)["ok"]
    html.write_text(html.read_text() + '<script data-type="application/json">/** @type {number} */ const y = "wrong";</script>')
    assert not visual.check_embedded_script_tsc(html, strict_check_js=True, allow_unsandboxed=True)["ok"]


def test_visual_prompts_publish_required_selector_and_layout_contracts():
    visual = _load("sec_visual", "visual/runner.py")
    prompts = {task["task_id"]: task["prompt"] for task in visual.load_tasks()}
    assert ".cmdk-item-title" in prompts["vis_04_cmdk_palette"]
    assert '[data-testid="pref-row"]' in prompts["vis_05_alerts_settings_panel"]
    assert "first column" in prompts["vis_06_sticky_data_table"]
    assert "left: 0" in prompts["vis_06_sticky_data_table"]
    assert all(contract in prompts["vis_09_side_by_side_diff_ui"] for contract in
               (".code-line", '[data-testid="left-lines"]', '[data-testid="diff-pane-unified"]'))


def test_visual_static_server_rejects_sibling_prefix_dirs(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    (root / "index.html").write_text("<p>ok</p>", encoding="utf-8")
    sibling = tmp_path / "root-sibling"
    sibling.mkdir()
    (sibling / "secret.txt").write_text("secret", encoding="utf-8")
    probe = (
        f"import {{ startStaticServer }} from {json.dumps((BENCH / 'visual/lib/harness.mjs').as_uri())};\n"
        f"import http from 'node:http';\n"
        f"const s = await startStaticServer({json.dumps(str(root / 'index.html'))});\n"
        "const get = (p) => new Promise((ok) => http.get(s.url.replace(/\\/$/, '') + p, (r) => ok(r.statusCode)));\n"
        "console.log(JSON.stringify([await get('/'), await get('/..%2Froot-sibling%2Fsecret.txt')]));\n"
        "await s.close();\n"
    )
    out = subprocess.run(["node", "--input-type=module", "-e", probe], capture_output=True, text=True,
                         timeout=30, check=True)
    assert json.loads(out.stdout) == [200, 403]


@needs_bwrap
@pytest.mark.skipif(not any(Path(p).exists() for p in ("/usr/bin/google-chrome", "/usr/bin/chromium")),
                    reason="no local Chrome")
def test_visual_candidate_fails_on_tsc_errors(tmp_path):
    visual = _load("sec_visual", "visual/runner.py")
    task = visual.load_tasks()[0]
    gold = (visual.BENCH_DIR / task["gold_html"]).read_text(encoding="utf-8")
    broken = gold.replace('<script type="module">', '<script type="module">\n/** @type {number} */\nconst bad = "x";\n', 1)
    assert broken != gold
    html_path = tmp_path / "candidate.html"
    html_path.write_text(broken, encoding="utf-8")
    result = visual.run_verify(task, html_path, tmp_path / "shots")
    assert not result["tsc"]["ok"] and not result["passed"]
    assert all(c["ok"] for c in result["checks"])  # The page itself renders; only the type error fails it.


# --- eval/compare.py ------------------------------------------------------------------------------


def test_compare_escapes_attributes_and_drops_unsafe_images(tmp_path):
    long_b64 = "iVBOR" + "A" * 5000
    payload = 'x" onerror="alert(1)'

    def run(name: str, freeze_id: int, shots: dict[str, str]) -> Path:
        path = tmp_path / f"{name}.json"
        path.write_text(json.dumps({"run_id": name, "model": f'{name}"><script>alert(1)</script>',
                                    "freeze_id": freeze_id, "results": [{
                                        "task_id": "vis_01", "suite": "visual", "status": "pass", "resolved": True,
                                        "clean": True, "screenshots": shots}]}), encoding="utf-8")
        return path

    first = run("a", 1, {"desktop_1440": payload, "mobile_390": long_b64})
    second = run("b", 2, {"desktop_1440": 'data:image/png;base64,AAAA" onerror="alert(1)',
                          "mobile_390": "/etc/passwd"})
    compare_runs([str(first), str(second)], out_dir=tmp_path / "out")
    doc = (tmp_path / "out" / "comparison.html").read_text(encoding="utf-8")
    assert "onerror" not in doc and "<script>alert(1)" not in doc
    # Only the inline PNG survives: the forged data URI, the attribute payload and the non-PNG host file are dropped.
    assert doc.count('src="data:image/') == 1 and f'src="data:image/png;base64,{long_b64}"' in doc
    assert "different benchmark freezes" in doc
    assert "different benchmark freezes" in (tmp_path / "out" / "comparison.md").read_text(encoding="utf-8")



# --- eval/freehand.py ---------------------------------------------------------------------------------


def test_freehand_cli_refuses_without_explicit_unsandboxed_opt_in(tmp_path):
    from eval.freehand import run_freehand_cli_workspace
    from eval.providers import Provider

    provider = Provider("local_vllm", "m", base_url="http://127.0.0.1:9")
    with pytest.raises(RuntimeError, match="--allow-unsandboxed-local-smoke"):
        run_freehand_cli_workspace(tmp_path, "task", provider, freehand_bin="/bin/false")


@needs_bwrap
def test_freehand_bash_hides_secrets_and_host_never_writes_through_agent_symlinks(tmp_path):
    from eval.freehand import EditableContext, _execute_bash

    work = tmp_path / "work"
    work.mkdir()
    result = _execute_bash(work, {"command": 'echo "key=${OPENAI_API_KEY:-none}"', "timeout": 5})
    assert result["output"].strip() == "key=none"

    victim = tmp_path / "victim.txt"
    victim.write_text("host file", encoding="utf-8")
    context = EditableContext(tmp_path / "context")
    context.save([{"role": "user", "content": "hi"}])
    for planted in (context.transcript_path, context.history_path):
        planted.unlink()
        planted.symlink_to(victim)
    context.save([{"role": "user", "content": "overwrite?"}])
    assert victim.read_text(encoding="utf-8") == "host file"
    assert not context.transcript_path.is_symlink() and "overwrite?" in context.history_path.read_text()
