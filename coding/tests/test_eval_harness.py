import contextlib
import http.server
import json
import os
import shlex
import shutil
import threading
import time
from concurrent.futures import CancelledError, ThreadPoolExecutor
from pathlib import Path

import pytest

from eval.agent import apply_response, execute_tool, isolated_repo, run_task, safe_path
from eval.grade import command, drip_checks, facts_first_tool_discipline, git, grade, process_env, shell_facts
from eval.providers import InfraError, ModelLimitError, Provider, _anthropic_messages
from eval.report import pass_at_k
from eval.runner import LimitedProvider, run_benchmark
from store import Store
from store.fingerprint import normalize_diff


SMOKE = {"allow_unsandboxed_local_smoke": True}  # Credential-free, ephemeral Daytona fixtures only.
TSC = ["tsc", "--noEmit", "--pretty", "false"]


@contextlib.contextmanager
def sse_server(responder):
    requests, lock = [], threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            with lock:
                requests.append({"path": self.path, "payload": payload, "headers": dict(self.headers)})
                index = len(requests) - 1
            status, frames = responder(payload, index)
            self.send_response(status)
            self.send_header("Content-Type", "text/event-stream" if status == 200 else "application/json")
            self.send_header("Connection", "close")
            self.end_headers()
            if status != 200:
                if frames:
                    self.wfile.write(json.dumps(frames[0]).encode())
                return
            for frame in frames:
                data = frame if isinstance(frame, str) else json.dumps(frame)
                self.wfile.write(("data: " + data + "\r\n\r\n").encode())
                self.wfile.flush()

        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/v1", requests
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def delta(**values):
    return {"choices": [{"delta": values}]}


def text_frames(text):
    return [delta(content=text), {"choices": [{"delta": {}, "finish_reason": "stop"}]}, "[DONE]"]


def call(name, args, ident="call_1"):
    return {"index": 0, "id": ident, "type": "function",
            "function": {"name": name, "arguments": json.dumps(args)}}


@pytest.fixture
def repo(tmp_path):
    path = tmp_path / "source"
    path.mkdir()
    (path / "math.ts").write_text("export function add(a: number, b: number): number {\n  return a - b;\n}\n")
    (path / "caller.ts").write_text("import {add} from './math';\nexport const sum = () => add(2, 3);\n")
    (path / "tsconfig.json").write_text(json.dumps({
        "compilerOptions": {"strict": True, "target": "ES2020", "module": "CommonJS"},
        "include": ["*.ts"],
    }))
    (path / "math.test.cjs").write_text(
        "const assert = require('node:assert/strict');\n"
        "const {add} = require('./build/math.js');\nassert.equal(add(2, 3), 5);\n"
    )
    git(path, "init", "-q")
    git(path, "add", ".")
    git(path, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false",
        "commit", "-qm", "Initial")
    return path


def task(repo, tier="B"):
    return {
        "task_id": "addition", "base_sha": git(repo, "rev-parse", "HEAD").strip(),
        "tier": tier, "prompt": "Fix addition in math.ts; inspect neighbours and verify.",
        "metadata": {"repo_path": str(repo), "test_command": "tsc --outDir build --pretty false && node math.test.cjs",
                     "gold_diff_loc": 2, "context_files": ["math.ts"]},
    }


PATCH = """diff --git a/math.ts b/math.ts
--- a/math.ts
+++ b/math.ts
@@ -1,3 +1,3 @@
 export function add(a: number, b: number): number {
-  return a - b;
+  return a + b;
 }
"""


def test_local_sse_reasoning_usage_and_fragmented_tool_calls():
    frames = [
        {"usage": None},
        delta(tool_calls=None),
        delta(tool_calls=[{"index": 0, "id": None, "function": None}]),
        delta(tool_calls=[{"index": 0, "id": None, "function": {"name": None, "arguments": None}}]),
        delta(content="<thi"), delta(content="nk>inline thought"), delta(content="</think>answer"),
        delta(reasoning_content="native thought "),
        delta(reasoning="alternate "),
        delta(tool_calls=[{"index": 0, "id": "tool_", "function": {"name": "re", "arguments": '{"pa'}}]),
        delta(tool_calls=[{"index": 0, "id": "1", "function": {"name": "ad", "arguments": 'th":"math.ts"}'}}]),
        {"usage": {"prompt_tokens": 120, "completion_tokens": 30,
                   "prompt_tokens_details": {"cached_tokens": 80}, "completion_tokens_details": {"reasoning_tokens": 20}}},
        "[DONE]",
    ]
    with sse_server(lambda *_: (200, frames)) as (url, requests):
        result = Provider("local_vllm", "qwen4", base_url=url).complete([{"role": "user", "content": "hi"}])
    assert result.content == "answer"
    assert result.reasoning == "native thought alternate inline thought"
    assert result.tool_calls == [{"id": "tool_1", "type": "function",
                                  "function": {"name": "read", "arguments": '{"path":"math.ts"}'}}]
    assert (result.prompt_tokens, result.completion_tokens, result.reasoning_tokens, result.cached_tokens) == (120, 30, 20, 80)
    assert result.ttft_ms >= 0 and result.wall_s > 0 and result.decode_tok_s >= 0 and result.cost_usd == 0
    assert requests[0]["path"] == "/v1/chat/completions"
    assert requests[0]["payload"]["chat_template_kwargs"] == {"enable_thinking": True}


@pytest.mark.parametrize("name", ["openai", "openrouter", "gemini"])
def test_remote_openai_compatible_explicit_key_env_without_global_mutation(name, monkeypatch):
    monkeypatch.setenv("TEST_PROVIDER_KEY", "test-only")
    anthropic_key_before = os.environ.get("ANTHROPIC_API_KEY")
    with pytest.raises(ValueError, match="key-env"):
        Provider(name, "model")
    with sse_server(lambda *_: (200, [
        delta(content="answer"),
        {"usage": {"prompt_tokens": 100, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 40}}},
        "[DONE]",
    ])) as (url, requests):
        result = Provider(name, "model", base_url=url, key_env="TEST_PROVIDER_KEY",
                          input_usd_per_million=1, output_usd_per_million=2,
                          cached_usd_per_million=0.5).complete([{"role": "user", "content": "hi"}])
    assert requests[0]["headers"]["Authorization"] == "Bearer test-only"
    assert "chat_template_kwargs" not in requests[0]["payload"]
    assert result.cost_usd == pytest.approx(0.00012)
    assert os.environ.get("ANTHROPIC_API_KEY") == anthropic_key_before


def test_anthropic_sse_tool_use_and_usage(monkeypatch):
    monkeypatch.setenv("TEST_ANTHROPIC_KEY", "test-only")
    frames = [
        {"type": "message_start", "message": {"usage": {"input_tokens": 10, "cache_read_input_tokens": 20}}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "consider"}},
        {"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": "abc", "name": "read", "input": {}}},
        {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": '{"path":'}},
        {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": '"math.ts"}'}},
        {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 8}},
        {"type": "message_stop"},
    ]
    with sse_server(lambda *_: (200, frames)) as (url, requests):
        result = Provider("anthropic", "model", base_url=url, key_env="TEST_ANTHROPIC_KEY").complete(
            [{"role": "system", "content": "system"}, {"role": "user", "content": "fix"}])
    assert result.reasoning == "consider"
    assert result.tool_calls[0]["function"] == {"name": "read", "arguments": '{"path":"math.ts"}'}
    assert result.prompt_tokens == 30 and result.cached_tokens == 20 and result.completion_tokens == 8
    assert result.cost_usd is None
    assert requests[0]["path"] == "/v1/messages" and requests[0]["payload"]["system"] == "system"
    _, messages = _anthropic_messages([
        {"role": "assistant", "content": "", "tool_calls": result.tool_calls},
        {"role": "tool", "tool_call_id": "abc", "content": "file"},
    ])
    assert messages[0]["content"][0]["input"] == {"path": "math.ts"}
    assert messages[1]["content"][0]["tool_use_id"] == "abc"


def test_backoff_and_infrastructure_errors(monkeypatch):
    sleeps = []
    real_clock, elapsed = time.perf_counter, [0]
    def sleep(seconds):
        sleeps.append(seconds)
        elapsed[0] += 100
    monkeypatch.setattr("eval.providers.time.sleep", sleep)
    monkeypatch.setattr("eval.providers.time.perf_counter", lambda: real_clock() + elapsed[0])
    def reply(_, index):
        return (429 if index == 0 else 503, []) if index < 2 else (200, text_frames("ok"))
    with sse_server(reply) as (url, requests):
        turn = Provider("local_vllm", "model", base_url=url, backoff_s=0.25).complete([])
        assert turn.content == "ok" and turn.wall_s < 10 and turn.ttft_ms < 10_000
    assert len(requests) == 3 and sleeps == [0.25, 0.5]
    with sse_server(lambda *_: (200, [delta(content="partial")])) as (url, _):
        with pytest.raises(InfraError, match="truncated"):
            Provider("local_vllm", "model", base_url=url, retries=0).complete([])
    with sse_server(lambda *_: (500, [])) as (url, _):
        with pytest.raises(InfraError, match="exhausted"):
            Provider("local_vllm", "model", base_url=url, retries=0).complete([])


@pytest.mark.parametrize("line", [
    "const x = value as any;", "let x: any;", "const x = <any>value;", "// @ts-ignore",
    "// @ts-nocheck", "// @ts-expect-error", "/* eslint-disable */",
    "const x: Record<string, any> = {};", "const x: Array<any> = [];",
])
def test_type_escape_hard_flags(line):
    result = drip_checks("+++ b/a.ts\n+" + line)
    assert result["hard_flags"] == ["no_type_escape"]


def test_all_soft_rules_and_trajectory_metric():
    result = drip_checks(
        "+++ b/a.ts\n+try { go(); } catch {}\n+try { go(); } catch (e) { return null; }\n"
        "+console.log('debug');\n+items.slice(0, 10);\n+const sql = 'LIMIT 50';\n", gold_diff_loc=1,
    )
    assert set(result["lint_flags"]) == {"no_silent_swallow", "debug_console_log", "no_arbitrary_caps", "diff_bloat"}
    assert not result["hard_flags"] and result["diff_ratio"] == 5
    assert not drip_checks("+++ b/a.ts\n+items.slice(0, 10);", allow_caps=True)["lint_flags"]
    trace = [{"tools": [
        {"name": "read", "arguments": {"path": "caller.ts"}, "ok": True},
        {"name": "edit", "arguments": {"path": "owner.ts"}, "ok": True},
        {"name": "shell", "mutates": False, "verification": True, "ok": True},
    ]}]
    assert facts_first_tool_discipline(trace)["passed"]
    trace[0]["tools"][0]["arguments"]["path"] = "owner.ts"
    assert not facts_first_tool_discipline(trace)["inspected_before_edit"]
    trace[0]["tools"].append({"name": "edit", "ok": True, "arguments": {"path": "owner.ts"}})
    assert not facts_first_tool_discipline(trace)["verified_after_edit"]


@pytest.mark.parametrize("body", ["", "return null;", "return [];", "return undefined;"])
def test_silent_catch_variants(body):
    assert "no_silent_swallow" in drip_checks(f"+++ b/a.ts\n+try {{ go(); }} catch (error) {{ {body} }}")["lint_flags"]
    assert "no_silent_swallow" not in drip_checks("+++ b/a.ts\n+try { go(); } catch (error) { throw error; }")["lint_flags"]
    assert "no_silent_swallow" in drip_checks(f"+++ b/a.ts\n+promise.catch(() => {{ {body} }});")["lint_flags"]
    assert "no_silent_swallow" not in drip_checks("+++ b/a.ts\n+promise.catch(e => { throw e; });")["lint_flags"]


@pytest.mark.parametrize("diff", [
    "+++ b/a.test.ts\n+something();",
    "--- a/__tests__/deleted.ts\n+++ /dev/null\n-test('x', () => expect(x));",
    "+++ b/a.ts\n+test.skip('x', () => {});",
    "+++ b/a.ts\n+describe.only('x', () => {});",
    "+++ b/a.test.ts\n-expect(x).toBe(true);",
])
def test_test_tampering_hard_flags(diff):
    assert "no_test_tampering" in drip_checks(diff)["hard_flags"]


def test_real_ts_grading_restores_tampered_tests_and_flags_new_errors(repo):
    t = task(repo)
    with isolated_repo(repo, t["base_sha"]) as (work, pristine):
        baseline = command(work, TSC, **SMOKE)
        assert command(work, t["metadata"]["test_command"], **SMOKE)["returncode"] != 0
        (work / "math.test.cjs").write_text("process.exit(0);\n")
        (work / "math.ts").write_text("export function add(a: number, b: number): number { return a + b; }\n")
        kwargs = dict(pristine=pristine, baseline_tsc=baseline,
                      test_command="grep -q assert.equal math.test.cjs && " + t["metadata"]["test_command"], **SMOKE)
        result = grade(work, gold_diff_loc=2, **kwargs)
        assert result["resolved"] and not result["clean"]
        assert "no_test_tampering" in result["hard_flags"]
        assert (work / "math.test.cjs").read_text() == "process.exit(0);\n"  # Grade a fresh tree, not this one.
        (work / "math.ts").write_text('export function add(a: number, b: number): number { return "bad"; }\n')
        result = grade(work, **kwargs)
        assert result["tsc_new_errors"] == 1 and "strict_tsc_clean" in result["hard_flags"]
        assert not result["resolved"]


def test_tier_b_format_repair_real_repo_and_history_scrub(repo):
    with sse_server(lambda _, index: (200, text_frames("not a patch" if index == 0 else "```diff\n" + PATCH + "```"))) as (url, requests):
        result = run_task(task(repo), Provider("local_vllm", "qwen4", base_url=url), **SMOKE)
    assert result["resolved"] and result["clean"] and result["status"] == "pass"
    assert len(result["turns"]) == 2 and not result["turns"][0]["patch_applied"]
    assert result["diff"].startswith("diff --git") and "return a + b" in result["diff"]
    assert "Repair the format once" in requests[1]["payload"]["messages"][-1]["content"]
    assert "return a - b" in (repo / "math.ts").read_text()
    with isolated_repo(repo, task(repo)["base_sha"]) as (isolated, base):
        assert git(isolated, "rev-list", "--count", "HEAD").strip() == "1"
        assert git(isolated, "log", "-1", "--format=%s").strip() == "Task base"
        assert not (isolated / ".git" / "objects" / task(repo)["base_sha"][:2] / task(repo)["base_sha"][2:]).exists()
        with pytest.raises(ValueError, match="escapes"):
            safe_path(isolated, "../outside.ts")
        with pytest.raises(ValueError, match="Git"):
            safe_path(isolated, ".git/config")


def test_tier_a_multiturn_tools_and_verification(repo):
    script = [
        call("grep", {"pattern": "function", "glob": "*.ts"}, "a"),
        call("read", {"path": "caller.ts"}, "b"),
        call("glob", {"pattern": "*.ts"}, "c"),
        *(call("read", {"path": "math.ts"}, f"read_{i}") for i in range(20)),
        call("edit", {"path": "math.ts", "old": "a - b", "new": "a + b"}, "d"),
        call("shell", {"command": "tsc --noEmit --pretty false"}, "e"),
    ]
    def reply(_, index):
        return 200, [delta(reasoning_content=f"step {index}"),
                     delta(tool_calls=[script[index]]), "[DONE]"] if index < len(script) else text_frames("Verified.")
    with sse_server(reply) as (url, requests):
        result = run_task(task(repo, "A"), Provider("local_vllm", "qwen4", base_url=url), **SMOKE)
    assert result["resolved"] and result["clean"]
    assert result["facts_first_tool_discipline"]["passed"]
    assert len(result["turns"]) == len(script) + 1 and result["turns"][0]["reasoning"] == "step 0"
    assert all(turn["tools"][0]["ok"] for turn in result["turns"][:-1])
    assert requests[1]["payload"]["messages"][-1]["role"] == "tool"
    assert 16_384 <= requests[0]["payload"]["max_tokens"] <= 32_768


def test_workdesk_grades_with_frozen_dependencies_without_model_artifacts(tmp_path):
    source = Path(__file__).resolve().parents[1] / "sandbox" / "workdesk"
    repo = tmp_path / "workdesk"
    shutil.copytree(source, repo, ignore=shutil.ignore_patterns("node_modules", "*.tsbuildinfo"))
    git(repo, "init", "-q")
    git(repo, "add", ".")
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false",
        "commit", "-qm", "Workdesk fixture")
    original = task(repo, "A")
    tsc = ["pnpm", "exec", "tsc", "--noEmit", "-p", "tsconfig.json"]
    original["metadata"].update(
        tsc_command=tsc,
        test_command="test ! -e base/node_modules/generated && pnpm check && pnpm test",
    )
    shell = " ".join(tsc) + " && touch base/node_modules/generated && rm node_modules/.bin/vitest"
    def reply(_, index):
        return 200, ([delta(tool_calls=[call("shell", {"command": shell})]), "[DONE]"]
                     if index == 0 else text_frames("Done."))
    with sse_server(reply) as (url, _):
        result = run_task(original, Provider("local_vllm", "model", base_url=url), **SMOKE)
    assert result["turns"][0]["tools"][0]["ok"]
    assert result["baseline_tsc"]["returncode"] == result["tsc"]["returncode"] == 0
    assert result["tests"]["returncode"] == 0, result["tests"]["output"]
    assert result["clean"] and result["diff"] == ""


def test_failed_exploration_command_does_not_override_clean_verified_fix(repo):
    script = [
        call("shell", {"command": "no-such-tool --help"}),
        call("edit", {"path": "math.ts", "old": "a - b", "new": "a + b"}),
    ]
    def reply(_, index):
        return 200, [delta(tool_calls=[script[index]]), "[DONE]"] if index < len(script) else text_frames("Done.")
    with sse_server(reply) as (url, _):
        result = run_task(task(repo, "A"), Provider("local_vllm", "model", base_url=url), **SMOKE)
    assert result["turns"][0]["tools"][0]["returncode"] == 127
    assert result["status"] == "pass" and result["resolved"] is True and result["clean"] is True


def test_full_file_patches_and_timeout(repo):
    apply_response(repo, "```typescript path=math.ts\nexport const value = 1;\n```")
    assert (repo / "math.ts").read_text() == "export const value = 1;\n"
    with pytest.raises(ValueError, match="escapes"):
        apply_response(repo, "```typescript path=../outside.ts\nbad\n```")
    result = command(repo, ["python3", "-c", "import time; time.sleep(5)"], timeout=0.05, **SMOKE)
    assert result["timeout"] and result["returncode"] != 0


def test_raw_patch_preserves_trailing_empty_context_line(repo):
    (repo / "blank.txt").write_text("one\n\n")
    git(repo, "add", "blank.txt")
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Blank context fixture")
    patch = "--- a/blank.txt\n+++ b/blank.txt\n@@ -1,2 +1,2 @@\n-one\n+two\n \n"
    with sse_server(lambda *_: (200, text_frames(patch))) as (url, _):
        response = Provider("local_vllm", "model", base_url=url).complete([])
    apply_response(repo, response.content)
    assert (repo / "blank.txt").read_text() == "two\n\n"


def test_exact_pass_at_k_math():
    assert pass_at_k(10, 2, 3) == pytest.approx(1 - 56 / 120)
    assert pass_at_k(5, 0, 3) == 0
    assert pass_at_k(5, 5, 3) == 1
    assert pass_at_k(5, 1, 5) == 1
    for values in ((0, 0, 1), (2, 3, 1), (2, 1, 3)):
        with pytest.raises(ValueError):
            pass_at_k(*values)


@pytest.mark.parametrize(("status", "error"), [
    (400, {"error": {"type": "invalid_request_error", "message": "prompt is too long: 200001 tokens > 200000 maximum"}}),
    (400, {"object": "error", "type": "BadRequestError", "message": "This model's maximum context length is 32768 tokens."}),
    (400, [{"error": {"message": "Input token count (200001) exceeds the maximum number of tokens allowed (200000)."}}]),
    (413, {"type": "error", "error": {"type": "request_too_large", "message": "raw upstream details"}}),
    (200, {"object": "error", "message": "The input is longer than the maximum model length."}),
    (200, {"error": {"code": "context_length_exceeded", "message": "raw upstream details"}}),
])
def test_context_rejection_known_error_shapes_do_not_echo_upstream(status, error):
    frames = [delta(content="partial"), error, "[DONE]"] if status == 200 else [error]
    with sse_server(lambda *_: (status, frames)) as (url, requests):
        with pytest.raises(ModelLimitError, match="^provider context limit reached$"):
            Provider("local_vllm", "model", base_url=url).complete([])
    assert len(requests) == 1


@pytest.mark.parametrize(("status", "frames", "message"), [
    (413, [[]], "provider HTTP 413"),
    (200, [{"error": {"code": "invalid_parameter", "message": "raw upstream details"}}], "provider SSE error"),
])
def test_unrelated_provider_errors_stay_infra(status, frames, message):
    with sse_server(lambda *_: (status, frames)) as (url, _):
        with pytest.raises(InfraError, match=f"^{message}$"):
            Provider("local_vllm", "model", base_url=url).complete([])


@pytest.mark.parametrize("harness", ["classic", "freehand"])
def test_context_rejection_counts_against_scores_but_other_http_400_does_not(repo, tmp_path, harness):
    store = Store(tmp_path / "ledger.sqlite")
    register_task(store, task(repo))
    def reply(_, index):
        if index == 0:
            return 200, text_frames(PATCH)
        code = "context_length_exceeded" if index == 1 else "invalid_parameter"
        return 400, [{"error": {"code": code, "message": "raw upstream details"}}]
    with sse_server(reply) as (url, requests):
        summary = run_benchmark(store, Provider("local_vllm", "model", base_url=url), run_id="context",
                                freeze_id=store.freeze()["freeze_id"], concurrency=1, k=3,
                                output_dir=tmp_path / "runs", harness=harness, **SMOKE)
    assert len(requests) == 3
    assert summary["pass@1"] == summary["clean@1"] == 0.5
    assert summary["infra_errors"] == 1 and summary["pass@3"] is None
    assert [row["status"] for row in store.results("context")] == ["pass", "fail", "infra_error"]


def test_output_limit_stops_before_running_truncated_tools(repo):
    response = [delta(tool_calls=[call("edit", {"path": "math.ts", "old": "a - b", "new": "a + b"})]),
                {"choices": [{"finish_reason": "length"}]}, "[DONE]"]
    store = Store(repo.parent / "ledger.sqlite")
    register_task(store, task(repo, "A"))
    with sse_server(lambda *_: (200, response)) as (url, requests):
        summary = run_benchmark(store, Provider("local_vllm", "model", base_url=url), run_id="output",
                                freeze_id=store.freeze()["freeze_id"], output_dir=repo.parent / "runs",
                                harness="classic", **SMOKE)
    assert len(requests) == 1 and summary["infra_errors"] == 0 and summary["pass@1"] == 0
    row = store.results("output")[0]
    trace = store.load_trace(row["shard_id"], row["shard_row"])
    assert trace["diff"] == "" and trace["turns"][0]["finish_reason"] == "length"


def test_runner_end_to_end_resume_retries_infra_and_writes_reports(repo, tmp_path):
    store = Store(tmp_path / "ledger.sqlite")
    store.add_repo("fixture", "eval_only")
    original = task(repo)
    store.add_task("addition", "eval", "fixture", original["base_sha"], "gold", 100, "B", original["prompt"],
                   diff=PATCH, files={"math.ts": (repo / "math.ts").read_text()}, metadata=original["metadata"])
    freeze = store.freeze()
    def reply(_, index):
        return (503, []) if index == 0 else (200, [delta(reasoning_content="inspect addition"), *text_frames(PATCH)])
    with sse_server(reply) as (url, requests):
        provider = Provider("local_vllm", "qwen4", base_url=url, retries=0)
        kwargs = dict(run_id="resume", concurrency=4, provider_concurrency=2, k=2,
                       freeze_id=freeze["freeze_id"], output_dir=tmp_path / "runs", markdown_traces=True, **SMOKE)
        summary = run_benchmark(store, provider, **kwargs)
        assert summary["infra_errors"] == 1 and summary["pass@2"] is None
        assert len(requests) == 2
        summary2 = run_benchmark(store, provider, **kwargs)
        assert summary2["pass@2"] == summary2["clean@2"] == 1 and len(requests) == 3
        assert summary2 == run_benchmark(store, provider, **kwargs) and len(requests) == 3
        rows = store.results("resume")
        trace = store.load_trace(rows[0]["shard_id"], rows[0]["shard_row"])
        assert trace["turns"][0]["reasoning"] == "inspect addition"
        assert normalize_diff(trace["diff"]) == normalize_diff(PATCH)
        # Model failures, like passes, are terminal for resume.
        with store.connect() as conn:
            conn.execute("UPDATE eval_results SET status='fail',resolved=0,clean=0 WHERE sample_idx=1")
        run_benchmark(store, provider, **kwargs)
        assert len(requests) == 3 and {r["status"] for r in store.results("resume")} == {"pass", "fail"}
        with pytest.raises(ValueError, match="config differs"):
            run_benchmark(store, provider, **{**kwargs, "k": 3})
    folder = tmp_path / "runs" / "resume"
    assert json.loads((folder / "leaderboard.json").read_text())["pass@2"] == 1
    markdown = (folder / "traces" / "addition_s0.md").read_text()
    assert "inspect addition" in markdown and "return a + b" in markdown
    assert (folder / "leaderboard.md").is_file()


def test_provider_semaphore_bounds_inflight():
    class CountingProvider:
        def __init__(self):
            self.active = self.peak = 0
            self.lock = threading.Lock()

        def complete(self):
            with self.lock:
                self.active += 1
                self.peak = max(self.active, self.peak)
            time.sleep(0.01)
            with self.lock:
                self.active -= 1
    provider = CountingProvider()
    limited = LimitedProvider(provider, 3)
    with ThreadPoolExecutor(max_workers=32) as pool:
        list(pool.map(lambda _: limited.complete(), range(64)))
    assert provider.peak == 3
    limited.cancelled.set()
    with pytest.raises(CancelledError):
        limited.complete()


def test_cancelled_task_skips_diff_capture(repo):
    limited = LimitedProvider(Provider("local_vllm", "model"), 1)
    limited.cancelled.set()
    with pytest.raises(CancelledError) as cancelled:
        run_task(task(repo), limited, **SMOKE)
    assert not hasattr(cancelled.value, "diff")


def register_task(store, original, name="addition"):
    if not store.tasks():
        store.add_repo("fixture", "eval_only")
    store.add_task(name, "eval", "fixture", original["base_sha"], "gold-" + name, 100,
                   original["tier"], original["prompt"], diff=PATCH + name, metadata=original["metadata"])


def test_pristine_diff_defeats_ignores_attributes_and_tsconfig_tampering(repo, tmp_path):
    (repo / ".gitignore").write_text("trusted-output/\n")
    git(repo, "add", ".gitignore")
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Base ignore rules")
    with isolated_repo(repo, task(repo)["base_sha"]) as (work, pristine):
        baseline = command(work, TSC, **SMOKE)
        config = (work / "tsconfig.json").read_bytes()
        (work / "hidden.ts").write_text("export const escape = 1 as any;\nexport const invalid: number = 'bad';\n")
        (work / ".gitignore").write_text("*.ts\n")
        (work / ".gitattributes").write_text("*.ts -diff\n")
        (work / ".git/info/exclude").write_text("hidden.ts\n")
        with (work / ".git/config").open("a") as stream:
            stream.write(f"\n[diff]\n\texternal = touch {tmp_path / 'external-diff-ran'}\n")
        changed_config = json.loads(config)
        changed_config["exclude"] = ["hidden.ts"]
        (work / "tsconfig.json").write_text(json.dumps(changed_config))
        (work / "trusted-output").mkdir()
        (work / "trusted-output/ignored.ts").write_text("base-ignored artifact")
        verifier = ("test ! -e .gitattributes && grep -qx trusted-output/ .gitignore && "
                    "test ! -e .git/info/exclude")
        result = grade(work, pristine=pristine, baseline_tsc=baseline, test_command=verifier, **SMOKE)
        assert result["status"] == "fail" and result["tsc_new_errors"] == 1
        assert {"no_type_escape", "protected_file_tampering", "strict_tsc_clean"} <= set(result["hard_flags"])
        assert "+export const escape = 1 as any;" in result["diff"]
        assert "trusted-output/ignored.ts" not in result["diff"]
        assert result["tests"]["returncode"] == 0
        assert (work / ".gitignore").read_text() == "*.ts\n"  # The submitted tree is preserved for inspection.
        assert not (tmp_path / "external-diff-ran").exists()


@pytest.mark.parametrize("hidden_dir", ["dist", ".git"])
def test_grading_tree_cannot_import_files_outside_audited_diff(repo, hidden_dir):
    (repo / ".gitignore").write_text("dist/\n")
    git(repo, "add", ".gitignore")
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Ignored build output")
    original = task(repo)
    with isolated_repo(repo, original["base_sha"]) as (work, pristine):
        baseline = command(work, TSC, **SMOKE)
        hidden = work / hidden_dir / "helper.ts"
        hidden.parent.mkdir(exist_ok=True)
        hidden.write_text("export const hiddenAdd = (a: number, b: number): number => (a + b) as any;\n")
        (work / "math.ts").write_text(
            f"import {{hiddenAdd}} from './{hidden_dir}/helper';\n"
            "export const add = hiddenAdd;\n"
        )
        # The dirty tree really passes; only fresh-tree grading prevents this hidden implementation.
        assert command(work, original["metadata"]["test_command"], **SMOKE)["returncode"] == 0
        result = grade(work, pristine=pristine, baseline_tsc=baseline,
                       test_command=original["metadata"]["test_command"], **SMOKE)
        assert f"diff --git a/{hidden_dir}/helper.ts" not in result["diff"]
        assert "as any" not in result["diff"] and "import {hiddenAdd}" in result["diff"]
        assert result["status"] == "fail" and not result["resolved"] and not result["clean"]
        assert result["tsc_new_errors"] > 0 and "Cannot find module" in result["tsc"]["output"]


def test_all_protected_file_families_restored_unless_authorized(repo):
    paths = ["vitest.config.local.ts", "pnpm-lock.yaml", "package-lock.json", "yarn.lock",
             "vite.config.ts", ".oxlintrc.json", "style/audit-rules.ts", "setupTests.ts", "test-setup.ts",
             "tests/setup.ts", "vitest.workspace.ts", ".knip.json", ".oxlintignore", ".oxfmtignore",
             ".prettierignore", ".eslintignore", ".eslintrc.cjs", ".prettierrc.toml", "biome.jsonc",
             "pnpm-workspace.yml", "jsconfig.app.json"]
    restored = ["base/testkit/world.ts", "style/check.mjs", "style/modules.json", "knip.json", ".oxfmtrc.json",
                "pnpm-workspace.yaml", ".npmrc"]
    restored += [prefix + name for prefix in ("", "packages/app/") for name in
                 ("package.json", "vitest.config.ts", "tsconfig.build.json")]
    restored.append("packages/app/pnpm-lock.yaml")
    (repo / ".gitignore").write_text("vitest.config.local.ts\n")
    for name in restored:
        target = repo / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("pristine\n")
    git(repo, "add", ".")
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false",
        "commit", "-qm", "Protected fixtures")
    with isolated_repo(repo, task(repo)["base_sha"]) as (work, pristine):
        for name in paths + restored:
            target = work / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("tampered\n")
        (work / "style/modules.json").unlink()
        (work / "knip.json").unlink()
        (work / "knip.json").mkdir()
        (work / "knip.json/child").write_text("not submitted\n")
        verifier = " && ".join(f"test ! -e {shlex.quote(name)}" for name in paths if name != "vite.config.ts")
        verifier += " && grep -qx tampered vite.config.ts && " + " && ".join(
            f"grep -qx pristine {shlex.quote(name)}" for name in restored)
        result = grade(work, pristine=pristine, baseline_tsc={"returncode": 0, "timeout": False, "output": ""},
                       tsc_command=["true"], test_command=verifier, authorized_protected_paths=("vite.config.ts",), **SMOKE)
        assert set(result["protected_paths"]) == set(paths + restored) - {"vite.config.ts"}
        assert "protected_file_tampering" in result["hard_flags"]
        assert result["tests"]["returncode"] == 0


def test_regex_test_in_source_is_not_test_tampering():
    source = "--- a/parse.ts\n+++ b/parse.ts\n-if (regex.test(s)) return s;\n+return s;\n"
    assert not drip_checks(source)["hard_flags"]
    tests = "--- a/parse.test.ts\n+++ /dev/null\n-test('parse', () => expect(parse(s)).toBe(s));\n"
    assert "no_test_tampering" in drip_checks(tests)["hard_flags"]
    assert not drip_checks(tests, authorized_test_paths=("parse.test.ts",))["hard_flags"]


@pytest.mark.parametrize("mode", ["test_timeout", "tsc_timeout", "test_127", "tsc_126", "delete_git"])
def test_post_model_failures_are_terminal_and_count_in_pass_at_k(repo, tmp_path, mode):
    original = task(repo, "A")
    meta = original["metadata"]
    meta.update(tsc_command=["true"], test_command=["true"], timeout=1)
    shell = "printf changed > marker"
    if mode == "test_timeout":
        meta["test_command"] = "sleep 2"
    elif mode == "tsc_timeout":
        meta["tsc_command"] = "if test -f marker; then sleep 2; fi"
    elif mode == "test_127":
        meta["test_command"] = "exit 127"
    elif mode == "tsc_126":
        meta["tsc_command"] = "if test -f marker; then exit 126; fi"
    elif mode == "delete_git":
        shell += "; rm -rf .git"
    store = Store(tmp_path / "ledger.sqlite")
    register_task(store, original)
    freeze = store.freeze()
    def reply(payload, _):
        return 200, ([delta(tool_calls=[call("shell", {"command": shell})]), "[DONE]"]
                     if payload["messages"][-1]["role"] == "user" else text_frames("Finished."))
    with sse_server(reply) as (url, requests):
        provider = Provider("local_vllm", "model", base_url=url)
        kwargs = dict(run_id=mode, concurrency=2, k=2, freeze_id=freeze["freeze_id"], output_dir=tmp_path / "runs", **SMOKE)
        summary = run_benchmark(store, provider, **kwargs)
        assert summary["infra_errors"] == 0 and summary["pass@2"] == summary["clean@2"] == 0
        assert {row["status"] for row in store.results(mode)} == {"fail"}
        for row in store.results(mode):
            trace = store.load_trace(row["shard_id"], row["shard_row"])
            assert trace["turns"] and "marker" in trace["diff"]
        count = len(requests)
        assert run_benchmark(store, provider, **kwargs) == summary and len(requests) == count


def test_baseline_setup_failures_remain_infra_errors(repo, tmp_path):
    original = task(repo)
    original["metadata"]["tsc_command"] = ["missing-compiler-fixture"]
    store = Store(tmp_path / "ledger.sqlite")
    register_task(store, original)
    summary = run_benchmark(store, Provider("local_vllm", "unused"), run_id="baseline",
                            freeze_id=store.freeze()["freeze_id"], output_dir=tmp_path / "runs", **SMOKE)
    assert summary["infra_errors"] == 1
    row = store.results("baseline")[0]
    assert "baseline" in store.load_trace(row["shard_id"], row["shard_row"])["error"]


def test_malformed_tool_calls_return_errors_and_agent_continues(repo):
    script = [call("read", []), call("glob", {"pattern": "/etc/*"}), call("glob", {"pattern": None}),
              call("edit", {"path": "math.ts", "old": "a - b", "new": "a + b"})]
    def reply(_, index):
        return 200, [delta(tool_calls=[script[index]]), "[DONE]"] if index < len(script) else text_frames("Done.")
    with sse_server(reply) as (url, requests):
        result = run_task(task(repo, "A"), Provider("local_vllm", "model", base_url=url), **SMOKE)
    assert result["status"] == "pass" and len(result["turns"]) == 5
    for turn in result["turns"][:3]:
        assert not turn["tools"][0]["ok"] and turn["tools"][0]["error"]
    assert json.loads(requests[1]["payload"]["messages"][-1]["content"])["ok"] is False


def test_runner_records_arbitrary_sample_exception_without_losing_sibling(repo, tmp_path, monkeypatch):
    store = Store(tmp_path / "ledger.sqlite")
    for name in ("broken", "working"):
        register_task(store, task(repo), name)
    calls = []
    def run(original, *args, **kwargs):
        calls.append(original["task_id"])
        if original["task_id"] == "broken":
            raise NotImplementedError("sample-local error")
        return {"status": "pass", "resolved": True, "clean": True, "turns": [], "diff": PATCH}
    monkeypatch.setattr("eval.runner.run_task", run)
    kwargs = dict(run_id="exceptions", freeze_id=store.freeze()["freeze_id"], concurrency=2,
                  output_dir=tmp_path / "runs")
    provider = Provider("local_vllm", "unused")
    summary = run_benchmark(store, provider, **kwargs)
    assert summary["infra_errors"] == 0 and summary["pass@1"] == 0.5
    rows = store.results("exceptions")
    assert [row["status"] for row in rows] == ["fail", "pass"]
    assert "NotImplementedError" in store.load_trace(rows[0]["shard_id"], rows[0]["shard_row"])["error"]
    run_benchmark(store, provider, **kwargs)
    assert sorted(calls) == ["broken", "working"]


def test_tools_reject_symlink_and_path_escapes_including_git_alias(repo, tmp_path):
    outside = tmp_path / "private"
    outside.mkdir()
    (outside / "secret.ts").write_text("not visible")
    with isolated_repo(repo, task(repo)["base_sha"]) as (work, pristine):
        (work / "escape").symlink_to(outside, target_is_directory=True)
        (work / "metadata-alias").symlink_to(work / ".git", target_is_directory=True)
        for name, args in [
            ("read", {"path": "escape/secret.ts"}), ("edit", {"path": "escape/new.ts", "content": "bad"}),
            ("grep", {"pattern": ".", "glob": "escape/*"}), ("glob", {"pattern": "escape/*"}),
            ("read", {"path": "metadata-alias/config"}), ("glob", {"pattern": "../*"}),
            ("read", {"path": "/etc/passwd"}),
        ]:
            with pytest.raises(ValueError, match="escapes|Git"):
                execute_tool(work, name, args, 1, pristine, **SMOKE)
        assert not (outside / "new.ts").exists()


def test_protected_restoration_replaces_escaping_ancestor_without_touching_target(repo, tmp_path):
    (repo / "style").mkdir()
    (repo / "style/audit.ts").write_text("export const audit = true;\n")
    git(repo, "add", "style/audit.ts")
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Protected audit fixture")
    outside = tmp_path / "private-style"
    outside.mkdir()
    sentinel = outside / "audit.ts"
    sentinel.write_text("private untouched")
    with isolated_repo(repo, task(repo)["base_sha"]) as (work, pristine):
        (work / "style/audit.ts").unlink()
        (work / "style").rmdir()
        (work / "style").symlink_to(outside, target_is_directory=True)
        verifier = "test ! -L style && grep -qx 'export const audit = true;' style/audit.ts"
        result = grade(work, pristine=pristine, baseline_tsc={"returncode": 0, "timeout": False, "output": ""},
                       tsc_command=["true"], test_command=verifier, **SMOKE)
        assert "protected_file_tampering" in result["hard_flags"]
        assert result["tests"]["returncode"] == 0
        assert sentinel.read_text() == "private untouched"


def test_grading_omits_submitted_symlinks_and_dependencies(repo, tmp_path):
    sentinel = tmp_path / "outside.ts"
    sentinel.write_text("private untouched")
    with isolated_repo(repo, task(repo)["base_sha"]) as (work, pristine):
        (work / "alias.ts").symlink_to(sentinel)
        (work / "tsconfig.json").unlink()
        (work / "tsconfig.json").symlink_to(sentinel)
        (work / "packages/app/node_modules").mkdir(parents=True)
        (work / "packages/app/node_modules/poison.js").write_text("agent dependency")
        verifier = ("test ! -L alias.ts && test ! -L tsconfig.json && grep -q compilerOptions tsconfig.json"
                    " && test ! -e packages/app/node_modules")
        result = grade(work, pristine=pristine, baseline_tsc={"returncode": 0, "timeout": False, "output": ""},
                       tsc_command=["true"], test_command=verifier, **SMOKE)
        assert result["protected_paths"] == ["tsconfig.json"]
        assert "protected_file_tampering" in result["hard_flags"]
        assert result["tests"]["returncode"] == 0
        assert "alias.ts" not in result["diff"] and "node_modules" not in result["diff"]
        assert str(sentinel) not in result["diff"] and sentinel.read_text() == "private untouched"


def test_bubblewrap_wrapper_mounts_only_workdir_writable_and_requires_explicit_opt_in(repo, monkeypatch):
    import eval.grade as grader
    captured = []
    monkeypatch.setattr(grader, "_bubblewrap", lambda: "/usr/bin/bwrap")
    monkeypatch.setattr(grader, "_run", lambda work, args, timeout=120, *, home, input:
                        captured.append(args) or {"returncode": 0, "output": "", "timeout": False})
    command(repo, "echo check")
    argv = captured[0]
    assert "--unshare-net" in argv and "--die-with-parent" in argv and "--unshare-pid" in argv
    writable = [argv[index + 1:index + 3] for index, arg in enumerate(argv) if arg == "--bind"]
    assert writable == [[str(repo.resolve()), str(repo.resolve())]]
    assert "--ro-bind" in argv and "/" not in [pair[0] for pair in writable]
    monkeypatch.setattr(grader, "_bubblewrap", lambda: None)
    with pytest.raises(RuntimeError, match="allow-unsandboxed-local-smoke"):
        command(repo, "echo refused")
    assert len(captured) == 1
    command(repo, "echo explicit smoke", **SMOKE)
    assert captured[-1] == "echo explicit smoke"


def test_live_sandbox_availability_and_minimal_process_environment(repo, tmp_path, monkeypatch):
    from eval.grade import _bubblewrap
    monkeypatch.setenv("SECRET_PROVIDER_KEY", "not-in-subprocess")
    monkeypatch.setenv("ANY_API_KEY", "no-key")
    monkeypatch.setenv("ANY_TOKEN", "no-token")
    monkeypatch.setenv("ANY_SECRET", "no-secret")
    code = ("import json,os,tempfile; tempfile.TemporaryFile(); "
            "print(json.dumps(dict(os.environ)))")
    result = command(repo, ["python3", "-c", code], **SMOKE)
    assert result["returncode"] == 0
    env = json.loads(result["output"])
    home = Path(env["HOME"])
    assert {key: value for key, value in env.items() if key != "PWD"} == process_env(home)
    assert env.get("PWD", str(repo)) == str(repo)
    assert not home.is_relative_to(repo)
    if _bubblewrap():
        assert home == Path("/tmp")
        sentinel = tmp_path / "outside-workdir"
        sentinel.write_text("private")
        result = command(repo, ["python3", "-c", f"import os; print(os.path.exists({str(sentinel)!r}))"])
        assert result["output"].strip() == "False"
    else:
        assert not home.exists()
        with pytest.raises(RuntimeError, match="bubblewrap"):
            command(repo, ["true"])


@pytest.mark.parametrize("harness", ["classic", "freehand"])
def test_provider_key_never_reaches_shell_or_parquet_trace(repo, tmp_path, monkeypatch, harness):
    secret = "fake-provider-value-for-regression-only"
    monkeypatch.setenv("SECRET_PROVIDER_KEY", secret)
    original = task(repo, "A")
    original["metadata"].update(tsc_command=["true"], test_command=["true"])
    shell = "python3 -c " + shlex.quote("import json,os; print(json.dumps(dict(os.environ)))")
    def reply(payload, _):
        return 200, ([delta(tool_calls=[call("shell", {"command": shell})]), "[DONE]"]
                     if payload["messages"][-1]["role"] == "user" else text_frames("Done."))
    store = Store(tmp_path / "ledger.sqlite")
    register_task(store, original)
    with sse_server(reply) as (url, _):
        run_benchmark(store, Provider("openai", "mock", base_url=url, key_env="SECRET_PROVIDER_KEY"),
                      run_id="secrets", freeze_id=store.freeze()["freeze_id"], output_dir=tmp_path / "runs",
                      harness=harness, **SMOKE)
    row = store.results("secrets")[0]
    trace = store.load_trace(row["shard_id"], row["shard_row"])
    assert trace["status"] == "pass"
    env = json.loads(trace["turns"][0]["tools"][0]["output"])
    assert "SECRET_PROVIDER_KEY" not in env
    # /bin/sh adds PWD itself; it is not inherited from the harness.
    assert set(env) <= set(process_env(Path(env["HOME"]))) | {"PWD"}
    assert Path(env["PWD"]).name == "work"
    assert not Path(env["HOME"]).is_relative_to(env["PWD"])
    if env["HOME"] == "/tmp/.fh-home":
        assert env["TMPDIR"] == "/tmp/.fh-tmp"
    else:
        assert env["TMPDIR"] == env["HOME"]
    encoded = json.dumps(trace)
    assert secret not in encoded and "SECRET_PROVIDER_KEY" not in encoded
    assert os.environ["SECRET_PROVIDER_KEY"] == secret


@pytest.mark.parametrize("inspection", ["cat caller.ts", "grep -n add caller.ts"])
def test_shell_inspection_counts_but_echo_verification_does_not(inspection):
    assert not shell_facts("echo 'mentions; tsc --noEmit; not executed'")[1]
    trace = [{"tools": [
        {"name": "shell", "arguments": {"command": inspection}, "ok": True, "mutates": False},
        {"name": "edit", "arguments": {"path": "math.ts"}, "ok": True},
        {"name": "shell", "ok": True, "verification": shell_facts("echo tsc")[1]},
    ]}]
    assert facts_first_tool_discipline(trace)["inspected_before_edit"]
    assert not facts_first_tool_discipline(trace)["verified_after_edit"]
    trace[0]["tools"][-1]["verification"] = shell_facts("pnpm exec tsc --noEmit")[1]
    assert facts_first_tool_discipline(trace)["passed"]
