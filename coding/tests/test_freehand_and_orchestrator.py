"""Unit & integration tests for FreeHand harness (eval/freehand.py, eval/runner.py)
and the Unified Benchmark v1 Orchestrator (benchmarks/run_all.py -> eval/compare.py).
"""

from __future__ import annotations

import contextlib
import http.server
import json
import os
import re
import shlex
import stat
import tempfile
import threading
from pathlib import Path

import pytest

from benchmarks.run_all import (
    BENCHMARKS_DIR,
    _task_freeze_payload,
    discover_suites,
    format_suites_table,
    freeze_benchmarks,
    main as run_all_main,
    run_suites,
)
from eval.freehand import (
    BASH_TOOL_SPEC,
    LENGTH_NUDGE,
    MAX_BASH_TIMEOUT_S,
    build_assistant_message,
    build_freehand_cli_command,
    build_system_prompt,
    format_meter,
    run_freehand_cli_workspace,
    run_freehand_workspace,
)
from eval.grade import git, sandboxed
from eval.providers import InfraError, Provider, Turn
from eval.runner import run_benchmark
from store import Store

SMOKE = {"allow_unsandboxed_local_smoke": True}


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
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "close")
            self.end_headers()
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


def _delta(**values):
    return {"choices": [{"delta": values}]}


def _call(name: str, args: dict, ident: str = "call_1"):
    return {"index": 0, "id": ident, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


def _text_frames(text: str, *, reasoning: str = "", usage: dict | None = None):
    frames = []
    if reasoning:
        frames.append(_delta(reasoning_content=reasoning))
    frames.append(_delta(content=text))
    frames.append({"choices": [{"delta": {}, "finish_reason": "stop"}]})
    if usage:
        frames.append({"usage": usage})
    frames.append("[DONE]")
    return frames


# ---------------------------------------------------------------------------
# 1. FreeHand prompt, single bash tool spec, meter, sandbox, context pruning, reasoning
# ---------------------------------------------------------------------------


def test_freehand_prompt_and_single_bash_tool_spec():
    prompt = build_system_prompt(provider_name="local_vllm")
    words = prompt.split()
    assert 140 <= len(words) <= 240, f"expected ~200-word descriptive prompt, got {len(words)} words"
    assert "Tool: bash." in prompt
    assert "current working directory (`.`)" in prompt
    assert "`ls`/`rg`" in prompt and "do not scan `/` with `find /`" in prompt
    assert "command -v node tsc" in prompt
    assert "/tmp/freehand/transcript.json" in prompt
    assert "/tmp/freehand/history.md" in prompt

    anth_prompt = build_system_prompt(provider_name="anthropic")
    assert '"media_type":"image/png"' in anth_prompt

    assert len(BASH_TOOL_SPEC) == 1
    fn = BASH_TOOL_SPEC[0]["function"]
    assert fn["name"] == "bash"
    assert fn["parameters"]["required"] == ["command"]
    assert "timeout" in fn["parameters"]["properties"]

    meter = format_meter(
        ctx_used=4096, ctx_limit=131072, cached_tokens=2048, prompt_tokens=4096,
        cost_usd=0.0123, elapsed_s=4.5, turn_num=2, max_turns=20,
    )
    assert meter == "[meter] ctx=4096/131072 (3.1%) | cached=50.0% | cost=$0.0123 | elapsed=4.5s | turn=2/20"


def test_freehand_interleaved_reasoning_meter_and_sandbox_env(tmp_path, monkeypatch):
    work = tmp_path / "ws"
    work.mkdir()
    (work / "hello.txt").write_text("before\n", encoding="utf-8")
    monkeypatch.setenv("FREEHAND_TEST_SECRET", "super-secret-value")

    def responder(payload, idx):
        if idx == 0:
            cmd = (
                "python3 -c \"import os,json; print(json.dumps({'has_secret': 'FREEHAND_TEST_SECRET' in os.environ}))\" "
                "&& printf 'after\\n' > hello.txt"
            )
            return 200, [
                _delta(reasoning_content="Turn 1 thinking: inspect env and update hello.txt"),
                _delta(tool_calls=[_call("bash", {"command": cmd, "timeout": 30}, "c1")]),
                {"usage": {
                    "prompt_tokens": 1000, "completion_tokens": 40,
                    "prompt_tokens_details": {"cached_tokens": 600},
                    "completion_tokens_details": {"reasoning_tokens": 25},
                }},
                "[DONE]",
            ]
        return 200, _text_frames(
            "Updated hello.txt.",
            reasoning="Turn 2 thinking: verified update.",
            usage={"prompt_tokens": 1400, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 900}},
        )

    with sse_server(responder) as (url, requests):
        provider = Provider("local_vllm", "qwen4-35b", base_url=url)
        res = run_freehand_workspace(work, "Update hello.txt", provider, max_turns=5, **SMOKE)

    assert len(requests) == 2
    assert len(requests[0]["payload"]["tools"]) == 1
    assert requests[0]["payload"]["tools"][0]["function"]["name"] == "bash"

    # Interleaved reasoning_content preserved on turn 2 request + raw_assistant_msg recorded in trace
    msgs_t2 = requests[1]["payload"]["messages"]
    asst_t1 = next(m for m in msgs_t2 if m["role"] == "assistant")
    assert asst_t1["reasoning_content"] == "Turn 1 thinking: inspect env and update hello.txt"
    assert res["turns"][0]["raw_assistant_msg"]["reasoning_content"] == "Turn 1 thinking: inspect env and update hello.txt"

    # Live per-turn resource meter appended to tool response
    tool_msg = next(m for m in msgs_t2 if m["role"] == "tool")
    assert re.search(
        r"\[meter\] ctx=1000/131072 \(0\.8%\) \| cached=60\.0% \| cost=\$0\.0000 \| elapsed=\d+\.\ds \| turn=1/5",
        tool_msg["content"],
    )

    # Secret never leaked into bash subprocess, and the context never entered the workspace
    assert json.loads(res["tool_trace"][0]["output"].strip()) == {"has_secret": False}
    assert (work / "hello.txt").read_text(encoding="utf-8") == "after\n"
    assert sorted(path.name for path in work.iterdir()) == ["hello.txt"]

    # Anthropic signed thinking blocks preserved via build_assistant_message
    signed_turn = Turn(content="ok", reasoning="thought")
    signed_turn.thinking_blocks = [{"type": "thinking", "thinking": "thought", "signature": "sig_abc123"}]  # type: ignore[attr-defined]
    built = build_assistant_message(signed_turn)
    assert built["thinking_blocks"][0]["signature"] == "sig_abc123"


def test_anthropic_signed_thinking_is_parsed_and_echoed_verbatim(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_TEST_KEY", "sk-ant-test")
    signature = "EqQBCgIYAhIM1gbcDa9GJwZA2b3hGgxBdjrkzLoky3dl1pkiMOYds" + "=" * 2
    first = [
        {"type": "message_start", "message": {"usage": {"input_tokens": 10, "output_tokens": 1}}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": "", "signature": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "Read the "}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "file first."}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": signature[:20]}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": signature[20:]}},
        {"type": "content_block_stop", "index": 0},
        {"type": "content_block_start", "index": 1,
         "content_block": {"type": "tool_use", "id": "toolu_1", "name": "bash", "input": {}}},
        {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": '{"command": "ls"}'}},
        {"type": "content_block_stop", "index": 1},
        {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 30}},
        {"type": "message_stop"},
    ]
    second = [{"type": "message_start", "message": {"usage": {"input_tokens": 50, "output_tokens": 1}}},
              {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": "done"}},
              {"type": "message_stop"}]
    with sse_server(lambda payload, index: (200, first if index == 0 else second)) as (url, requests):
        provider = Provider("anthropic", "claude-test", base_url=url, key_env="ANTHROPIC_TEST_KEY")
        messages = [{"role": "system", "content": "sys"}, {"role": "user", "content": "go"}]
        turn = provider.complete(messages, BASH_TOOL_SPEC)
        expected = {"type": "thinking", "thinking": "Read the file first.", "signature": signature}
        assert turn.thinking_blocks == [expected] and turn.reasoning == "Read the file first."

        messages += [build_assistant_message(turn),
                     {"role": "tool", "tool_call_id": "toolu_1", "content": "a.ts"}]
        assert provider.complete(messages, BASH_TOOL_SPEC).content == "done"

    assistant = requests[1]["payload"]["messages"][1]
    assert assistant["role"] == "assistant"
    assert assistant["content"][0] == expected  # Verbatim and before the tool_use block.
    assert [block["type"] for block in assistant["content"]] == ["thinking", "tool_use"]


def test_gemini_sse_tool_calls_without_index(monkeypatch):
    monkeypatch.setenv("GEMINI_TEST_KEY", "test-gem-key")
    extra = {"google": {"thought_signature": "sig_gem_123"}}
    frames = [
        {"choices": [{"delta": {"tool_calls": [{"id": "call_a", "type": "function", "extra_content": extra, "function": {"name": "bash", "arguments": '{"command":"ls"}'}}]}, "finish_reason": None}]},
        {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
        "[DONE]",
    ]
    with sse_server(lambda payload, idx: (200, frames)) as (url, _):
        provider = Provider("gemini", "gemini-4-neon", base_url=url, key_env="GEMINI_TEST_KEY")
        turn = provider.complete([{"role": "user", "content": "hi"}], BASH_TOOL_SPEC)
    assert len(turn.tool_calls) == 1
    assert turn.tool_calls[0]["id"] == "call_a"
    assert turn.tool_calls[0]["extra_content"] == extra
    assert turn.tool_calls[0]["function"]["name"] == "bash"
    assert json.loads(turn.tool_calls[0]["function"]["arguments"]) == {"command": "ls"}


def test_classic_tier_b_retry_preserves_signed_thinking(tmp_path):
    import subprocess
    from eval.agent import run_task as classic_run_task
    from eval.providers import Turn

    repo = tmp_path / "tier_b_repo"
    repo.mkdir()
    (repo / "a.ts").write_text("export const a = 1;\n", encoding="utf-8")
    for cmd in [
        ["git", "init", "-q"],
        ["git", "config", "user.email", "t@e"],
        ["git", "config", "user.name", "t"],
        ["git", "add", "."],
        ["git", "commit", "-q", "-m", "init"],
    ]:
        subprocess.run(cmd, cwd=repo, check=True)
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()

    seen_messages: list[list[dict]] = []
    expected = {"type": "thinking", "thinking": "Check diff format.", "signature": "sig_tier_b_123"}

    class FakeProvider:
        def complete(self, messages, tools=None):
            seen_messages.append([dict(m) for m in messages])
            if len(seen_messages) == 1:
                return Turn(
                    content="not a valid diff or fence",
                    reasoning="Check diff format.",
                    thinking_blocks=[expected],
                )
            return Turn(content="```typescript path=a.ts\nexport const a = 2;\n```")

    task = {
        "tier": "B",
        "base_sha": sha,
        "prompt": "Update a to 2",
        "metadata": {
            "repo_path": str(repo),
            "tsc_command": ["python3", "-c", "pass"],
            "test_command": ["python3", "-c", "pass"],
        },
    }
    res = classic_run_task(task, FakeProvider(), **SMOKE)
    assert res["resolved"] is True
    assert len(seen_messages) == 2
    retry_assistant = seen_messages[1][2]
    assert retry_assistant["role"] == "assistant"
    assert retry_assistant["thinking_blocks"] == [expected]
    assert retry_assistant["reasoning_content"] == "Check diff format."


def test_freehand_editable_context_pruning_lives_outside_the_workspace(tmp_path):
    work = tmp_path / "ws_prune"
    work.mkdir()
    contexts_before = set(Path(tempfile.gettempdir()).glob("freehand-ctx-*"))

    # Turn 1 prints huge marker; Turn 2 edits the transcript the prompt names (/tmp/freehand/transcript.json in
    # bubblewrap) to drop the noisy turn 1 output; Turn 3 verifies the noisy marker is GONE from the LLM request!
    noisy = "NOISY_VERBOSE_BLOB_" * 20

    def responder(payload, idx):
        if idx == 0:
            return 200, [_delta(tool_calls=[_call("bash", {"command": f"echo {noisy}"}, "c1")]), "[DONE]"]
        if idx == 1:
            path = re.search(r"stored in (\S+/transcript\.json)", payload["messages"][0]["content"])[1]
            prune_script = (
                f"python3 -c \"import json; p='{path}'; d=json.load(open(p)); "
                "d['items']=[d['items'][0], {'role':'user','content':'[pruned summary: checked workspace]'}]; "
                "json.dump(d, open(p,'w'))\""
            )
            return 200, [_delta(tool_calls=[_call("bash", {"command": prune_script}, "c2")]), "[DONE]"]
        if idx == 2:
            # Also test invalid timeout + malformed transcript recovery
            return 200, [_delta(tool_calls=[_call("bash", {"command": "echo ok", "timeout": 0}, "c3")]), "[DONE]"]
        return 200, _text_frames("Pruned and done.")

    with sse_server(responder) as (url, requests):
        provider = Provider("local_vllm", "qwen4", base_url=url)
        res = run_freehand_workspace(work, "Solve task cleanly", provider, max_turns=6, **SMOKE)

    assert res["context_edits"] == 1
    # Nothing of the context lands in the workspace (workdesk's frozen-tree audit, git status), and the host
    # context directory is removed when the run ends.
    assert list(work.iterdir()) == []
    assert set(Path(tempfile.gettempdir()).glob("freehand-ctx-*")) == contexts_before
    if sandboxed():
        assert "/tmp/freehand/transcript.json" in requests[0]["payload"]["messages"][0]["content"]

    # Turn 2 saw noisy output; Turn 3 saw pruned summary instead of noisy blob!
    t2_dump = json.dumps(requests[1]["payload"]["messages"])
    t3_dump = json.dumps(requests[2]["payload"]["messages"])
    assert noisy in t2_dump
    assert noisy not in t3_dump
    assert "[pruned summary: checked workspace]" in t3_dump

    # Invalid timeout returned clean tool error instead of crashing
    assert res["tool_trace"][2]["ok"] is False
    assert "timeout" in res["tool_trace"][2]["output"]


def test_freehand_nudges_a_reply_that_spent_its_output_budget_thinking(tmp_path):
    """Gemini once spent all max_tokens in <think> and returned no text or tool call; FreeHand must not stop there."""
    work = tmp_path / "ws"
    work.mkdir()
    thought_out = [_delta(reasoning_content="long think"), {"choices": [{"delta": {}, "finish_reason": "length"}]},
                   "[DONE]"]

    def recovers(payload, idx):
        if idx < 2:
            return 200, thought_out
        if idx == 2:
            return 200, [_delta(tool_calls=[_call("bash", {"command": "echo hi > out.txt"}, "c1")]), "[DONE]"]
        return 200, _text_frames("Wrote out.txt.")

    with sse_server(recovers) as (url, requests):
        res = run_freehand_workspace(work, "Write out.txt", Provider("local_vllm", "m", base_url=url), max_turns=6,
                                     **SMOKE)
    assert len(requests) == 4 and (work / "out.txt").read_text() == "hi\n"
    assert [turn.get("length_retry") for turn in res["turns"]] == [1, 2, None, None]
    retry = requests[2]["payload"]["messages"]
    # The empty truncated replies are dropped rather than sent back; one nudge follows each.
    assert [m["role"] for m in retry[1:]] == ["user", "user", "user"]
    assert retry[-1]["content"] == retry[-2]["content"] == LENGTH_NUDGE

    # Two retries per stall, then the run ends rather than looping on a model that never stops thinking.
    with sse_server(lambda *_: (200, thought_out)) as (url, requests):
        run_freehand_workspace(work, "Write out.txt", Provider("local_vllm", "m", base_url=url), max_turns=6, **SMOKE)
    assert len(requests) == 3


def test_gemini_thinking_tokens_and_listed_price_give_real_cost(monkeypatch):
    monkeypatch.setenv("TEST_GEMINI_KEY", "test-only")
    usage = [{"prompt_tokens": 1000, "completion_tokens": 2000, "completion_tokens_details": {"reasoning_tokens": 1500}},
             {"prompt_tokens": 1000, "completion_tokens": 2000, "thoughts_token_count": 1200}]
    for model, reported, thoughts, cost in (("gemini-4-neon", usage[0], 1500, 0.0065),
                                            ("google/gemini-4-hydrogen", usage[1], 1200, 0.00325)):
        with sse_server(lambda *_: (200, _text_frames("ok", usage=reported))) as (url, _):
            turn = Provider("gemini", model, base_url=url, key_env="TEST_GEMINI_KEY").complete(
                [{"role": "user", "content": "hi"}])
        assert (turn.reasoning_tokens, turn.finish_reason) == (thoughts, "stop")
        assert turn.cost_usd == pytest.approx(cost)
    # An explicit price still wins over the listed one.
    assert Provider("gemini", "gemini-4-neon", key_env="TEST_GEMINI_KEY", input_usd_per_million=9).prices[:2] == (9, 3.0)


def test_freehand_cli_adapter_flags_and_ndjson_parsing(tmp_path, monkeypatch):
    monkeypatch.setenv("TEST_FH_KEY", "dummy-key")
    prov_local = Provider("local_vllm", "qwen4", base_url="http://127.0.0.1:18080/v1", enable_thinking=True)
    cmd_local = build_freehand_cli_command(prov_local)
    assert cmd_local[:4] == ["freehand", "-p", "-", "--json"]
    assert "--provider" in cmd_local and cmd_local[cmd_local.index("--provider") + 1] == "openai-chat"
    assert "--effort" in cmd_local and cmd_local[cmd_local.index("--effort") + 1] == "high"

    prov_anth = Provider("anthropic", "claude-opus-5-5", key_env="TEST_FH_KEY", enable_thinking=False)
    cmd_anth = build_freehand_cli_command(prov_anth)
    assert cmd_anth[cmd_anth.index("--provider") + 1] == "anthropic"
    assert cmd_anth[cmd_anth.index("--effort") + 1] == "none"
    assert cmd_anth[cmd_anth.index("--api-key-env") + 1] == "TEST_FH_KEY"

    # Fake freehand executable emitting exact freehand-ai==0.1.3 NDJSON events
    fake_bin = tmp_path / "fake-freehand"
    fake_bin.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys\n"
        "_ = sys.stdin.read()\n"
        "events = [\n"
        "  {'type': 'session', 'schema': 1, 'id': 's1'},\n"
        "  {'type': 'model_call', 'turn': 1},\n"
        "  {'type': 'reasoning', 'delta': 'plan step'},\n"
        "  {'type': 'tool_start', 'name': 'bash', 'args': {'command': 'echo hi'}},\n"
        "  {'type': 'tool_end', 'name': 'bash', 'result': 'hi\\n[exit 0, 0.1s]'},\n"
        "  {'type': 'context_edit', 'before': 4, 'after': 2},\n"
        "  {'type': 'text', 'delta': 'All done.'},\n"
        "  {'type': 'result', 'status': 'done', 'summary': 'All done.', 'usage': {'input_tokens': 500, 'output_tokens': 25, 'cost_usd': 0.002}},\n"
        "]\n"
        "for e in events:\n"
        "  print(json.dumps(e), flush=True)\n",
        encoding="utf-8",
    )
    fake_bin.chmod(fake_bin.stat().st_mode | stat.S_IEXEC)

    work = tmp_path / "cli_ws"
    work.mkdir()
    parsed = run_freehand_cli_workspace(work, "Do task", prov_local, freehand_bin=str(fake_bin),
                                        allow_unsandboxed_local_smoke=True)
    assert parsed["harness"] == "freehand-cli"
    assert parsed["final_output"] == "All done."
    assert parsed["thinking"] == "plan step"
    assert parsed["context_edits"] == 1
    assert parsed["cost_usd"] == pytest.approx(0.002)
    assert len(parsed["tool_trace"]) == 1 and parsed["tool_trace"][0]["ok"] is True

    with pytest.raises(InfraError, match="not found"):
        run_freehand_cli_workspace(work, "Do task", prov_local, freehand_bin="", allow_unsandboxed_local_smoke=True)


def test_runner_harness_switch_freehand_vs_classic(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "math.ts").write_text("export function add(a: number, b: number): number {\n  return a - b;\n}\n")
    (repo / "tsconfig.json").write_text(json.dumps({"compilerOptions": {"strict": True, "target": "ES2020", "module": "CommonJS"}, "include": ["*.ts"]}))
    (repo / "math.test.cjs").write_text("const a=require('node:assert/strict'); const {add}=require('./build/math.js'); a.equal(add(2,3),5);\n")
    git(repo, "init", "-q")
    git(repo, "add", ".")
    git(repo, "-c", "user.name=T", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "init")
    sha = git(repo, "rev-parse", "HEAD").strip()

    store = Store(tmp_path / "ledger.sqlite")
    store.add_repo("r", "eval_only")
    store.add_task(
        "t1", "eval", "r", sha, "c1", 100, "A", "Fix add() in math.ts",
        diff="--- a/math.ts\n+++ b/math.ts\n@@ -1,3 +1,3 @@\n-return a - b;\n+return a + b;\n",
        metadata={"repo_path": str(repo), "test_command": "tsc --outDir build --pretty false && node math.test.cjs"},
    )
    freeze = store.freeze()

    fix_cmd = "python3 -c \"p='math.ts'; t=open(p).read(); open(p,'w').write(t.replace('a - b','a + b'))\""

    def responder(payload, _):
        tool_names = [t["function"]["name"] for t in payload.get("tools") or []]
        if payload["messages"][-1]["role"] == "user":
            if tool_names == ["bash"]:
                return 200, [_delta(tool_calls=[_call("bash", {"command": fix_cmd}, "b1")]), "[DONE]"]
            return 200, [_delta(tool_calls=[_call("edit", {"path": "math.ts", "old": "a - b", "new": "a + b"}, "e1")]), "[DONE]"]
        return 200, _text_frames("Fixed.")

    with sse_server(responder) as (url, requests):
        prov = Provider("local_vllm", "qwen4", base_url=url)
        s_fh = run_benchmark(store, prov, run_id="r_fh", freeze_id=freeze["freeze_id"], concurrency=1, output_dir=tmp_path / "runs", **SMOKE)
        assert s_fh["pass@1"] == 1.0 and s_fh["clean@1"] == 1.0
        assert [t["function"]["name"] for t in requests[0]["payload"]["tools"]] == ["bash"]

        s_cl = run_benchmark(store, prov, run_id="r_cl", freeze_id=freeze["freeze_id"], concurrency=1, harness="classic", output_dir=tmp_path / "runs", **SMOKE)
        assert s_cl["pass@1"] == 1.0 and s_cl["clean@1"] == 1.0
        classic_tools = [t["function"]["name"] for t in requests[2]["payload"]["tools"]]
        assert set(classic_tools) == {"read", "grep", "glob", "edit", "shell"}

        # Resuming with a different harness is rejected
        with pytest.raises(ValueError, match="config differs"):
            run_benchmark(store, prov, run_id="r_fh", freeze_id=freeze["freeze_id"], concurrency=1, harness="classic", output_dir=tmp_path / "runs", **SMOKE)


# ---------------------------------------------------------------------------
# 2. Unified Benchmark v1 Orchestrator: --list-suites, --freeze, --run -> --compare
# ---------------------------------------------------------------------------


def test_list_suites_live_and_graceful_without_oss(tmp_path, capsys):
    discovered = discover_suites(BENCHMARKS_DIR)
    assert {"workdesk", "perf", "rust_to_ts", "visual", "behavioral"} <= set(discovered)
    assert discovered["workdesk"]["count"] == 45
    assert discovered["perf"]["count"] == 15
    assert discovered["rust_to_ts"]["count"] == 15
    assert discovered["visual"]["count"] == 10
    assert discovered["behavioral"]["count"] == 55
    assert discovered["refactor_clean"]["count"] == 20
    assert discovered["bug_hunt"]["count"] == 15
    if "oss_benchmarks" in discovered:
        assert discovered["oss_benchmarks"]["count"] == 249
        assert list(discovered) == ["workdesk", "perf", "rust_to_ts", "visual", "behavioral", "oss_benchmarks",
                                    "refactor_clean", "bug_hunt"]
        assert sum(s["count"] for s in discovered.values()) == 424

    table = format_suites_table(discovered)
    assert "workdesk" in table and "TOTAL" in table

    rc = run_all_main(["--list-suites", "--json"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["total_tasks"] == sum(s["count"] for s in discovered.values())

    # Graceful behavior when oss_benchmarks is absent
    mini_dir = tmp_path / "mini_bench"
    (mini_dir / "visual").mkdir(parents=True)
    (mini_dir / "visual" / "tasks.json").write_text(json.dumps({
        "suite": "visual",
        "tasks": [{"task_id": "v1", "difficulty": "easy", "title": "t", "prompt": "p"}],
    }))
    mini = discover_suites(mini_dir)
    assert list(mini.keys()) == ["visual"]
    assert mini["visual"]["count"] == 1


def test_freeze_all_suites_into_sqlite_store_and_idempotency(tmp_path):
    db_path = tmp_path / "bench_v1.sqlite"
    rep1 = freeze_benchmarks(db_path, suites_arg="perf,rust_to_ts,visual,behavioral")
    assert rep1["freeze_id"] == 1
    assert re.fullmatch(r"[0-9a-f]{64}", rep1["freeze_hash"])
    assert rep1["total_frozen_tasks"] == 15 + 15 + 10 + 55
    assert rep1["newly_ingested"] == 95 and rep1["skipped_existing"] == 0

    # Re-freezing the same suites is idempotent and yields the exact same immutable hash
    rep2 = freeze_benchmarks(db_path, suites_arg="perf,rust_to_ts,visual,behavioral")
    assert rep2["freeze_id"] == rep1["freeze_id"]
    assert rep2["freeze_hash"] == rep1["freeze_hash"]
    assert rep2["newly_ingested"] == 0 and rep2["skipped_existing"] == 95


def test_freeze_fingerprints_centrally_and_firewall_aborts_train_collision(tmp_path):
    import sqlite3

    db_path = tmp_path / "bench_v1.sqlite"
    freeze_benchmarks(db_path, suites_arg="perf")
    store = Store(db_path)
    with store.connect(readonly=True) as conn:
        kinds = {r[0] for r in conn.execute(
            "SELECT DISTINCT kind FROM contamination_fingerprints WHERE task_id='perf_01_dedupe_records'")}
    assert kinds == {"repo_commit", "diff_sha256", "minhash_band", "path_symbol"}

    # The same gold diff smuggled into a train split from another repo must be refused by the SQLite firewall.
    perf_task = next(t for t in discover_suites()["perf"]["tasks"] if t["task_id"] == "perf_01_dedupe_records")
    _, _, base_sha, _, commit_ts, tier, prompt, diff, files, _ = _task_freeze_payload("perf", perf_task, BENCHMARKS_DIR)
    store.add_repo("github:someone/copied", "train_only")
    with pytest.raises(sqlite3.IntegrityError, match="eval/train contamination"):
        store.add_task("copied-perf-01", "rlvr_train", "github:someone/copied", base_sha, "f" * 40, commit_ts,
                       tier, prompt, diff=diff, files=files)


def test_end_to_end_multisuite_run_to_compare_html_and_md(tmp_path):
    """Run 2 mocked models end-to-end across perf + rust_to_ts + behavioral (+ oss humaneval_ts)
    with REAL suite verifiers, then run `--compare` to produce comparison.md + comparison.html!
    """
    perf_gold = (BENCHMARKS_DIR / "perf" / "suites" / "perf_01_dedupe_records" / "gold.ts").read_text(encoding="utf-8")
    r2ts_gold = (BENCHMARKS_DIR / "rust_to_ts" / "suites" / "r2ts_01_semver" / "gold.ts").read_text(encoding="utf-8")

    beh_gold_summary = (
        "import { formatUsd } from '../base/money';\n\n"
        "export interface LineItem {\n  sku: string;\n  micros: number;\n}\n\n"
        "export function renderInvoiceTotal(items: readonly LineItem[]): string {\n"
        "  const totalMicros = items.reduce((acc, item) => acc + item.micros, 0);\n"
        "  return `$${formatUsd(totalMicros)}`;\n"
        "}\n"
    )
    humaneval_gold = (
        "function has_close_elements(numbers: number[], threshold: number): boolean {\n"
        "  for (let i = 0; i < numbers.length; i++) {\n"
        "    for (let j = i + 1; j < numbers.length; j++) {\n"
        "      if (Math.abs(numbers[i] - numbers[j]) < threshold) return true;\n"
        "    }\n"
        "  }\n"
        "  return false;\n"
        "}\n"
    )

    def make_responder(pass_all: bool):
        def responder(payload, _):
            msgs = payload["messages"]
            user_prompt = msgs[1]["content"]
            # Second turn after tool call -> finish cleanly
            if msgs[-1]["role"] == "tool":
                return 200, _text_frames(
                    "Completed and verified.",
                    reasoning="Verified edits.",
                    usage={"prompt_tokens": 900, "completion_tokens": 20, "completion_tokens_details": {"reasoning_tokens": 12}},
                )

            # Decide which file to write based on task prompt
            if "dedupeRecords" in user_prompt:
                assert all(rule in user_prompt for rule in
                           ("no `any`", "except `as const`", "no `@ts-*` suppressions",
                            "tsc --noEmit -p tsconfig.json", "speedup vs baseline: 1.5x"))
                src = perf_gold if pass_all else "export const broken: any = 1;\n"
                target = "solution.ts"
            elif "parseSemver" in user_prompt:
                src = r2ts_gold if pass_all else "export const bad = (x: unknown) => x as any;\n"
                target = "solution.ts"
            elif "renderInvoiceTotal" in user_prompt:
                src = beh_gold_summary if pass_all else "export function renderInvoiceTotal(): string { return '$0'; }\n"
                target = "billing/summary.ts"
            elif "has_close_elements" in user_prompt:
                src = humaneval_gold if pass_all else "function has_close_elements(n: number[], t: number): boolean { return false; }\n"
                target = "solution.ts"
            else:
                return 200, _text_frames("Done.", reasoning="noop")

            write_cmd = f"python3 -c {shlex.quote(f'open({target!r}, \"w\").write({src!r})')}"
            return 200, [
                _delta(reasoning_content=f"Writing {target} (pass_all={pass_all})"),
                _delta(tool_calls=[_call("bash", {"command": write_cmd}, "w1")]),
                {"usage": {
                    "prompt_tokens": 800, "completion_tokens": 50,
                    "prompt_tokens_details": {"cached_tokens": 200},
                    "completion_tokens_details": {"reasoning_tokens": 30},
                }},
                "[DONE]",
            ]
        return responder

    suites = "perf,rust_to_ts,behavioral"
    if (BENCHMARKS_DIR / "oss_benchmarks" / "manifest.json").is_file():
        suites += ",oss_benchmarks:humaneval_ts"
    expected_n = 4 if "oss_benchmarks" in suites else 3

    run_gold_dir = tmp_path / "run_gold_model"
    run_weak_dir = tmp_path / "run_weak_model"
    cmp_dir = tmp_path / "compare_v1"

    with sse_server(make_responder(True)) as (url_gold, _), sse_server(make_responder(False)) as (url_weak, _):
        r1 = run_suites(
            Provider("local_vllm", "Qwen4-FreeHand-Gold", base_url=url_gold),
            out_dir=run_gold_dir,
            suites_arg=suites,
            limit_per_suite=1,
            concurrency=2,
            harness="freehand",
            max_turns=4,
            **SMOKE,
        )
        r2 = run_suites(
            Provider("local_vllm", "Baseline-Weak", base_url=url_weak),
            out_dir=run_weak_dir,
            suites_arg=suites,
            limit_per_suite=1,
            concurrency=2,
            harness="freehand",
            max_turns=4,
            **SMOKE,
        )

    assert r1["summary"]["tasks"] == expected_n
    assert r1["summary"]["passed"] == expected_n and r1["summary"]["pass@1"] == pytest.approx(1.0)
    assert r2["summary"]["tasks"] == expected_n
    assert r2["summary"]["passed"] == 0 and r2["summary"]["pass@1"] == pytest.approx(0.0)

    gold_json = json.loads((run_gold_dir / "results.json").read_text(encoding="utf-8"))
    perf_row = next(row for row in gold_json["results"] if row["suite"] == "perf")
    assert perf_row["resolved"] is True
    assert perf_row["p50_ms"] is not None and perf_row["p50_ms"] > 0
    assert perf_row["speedup_vs_baseline"] is not None and perf_row["speedup_vs_baseline"] >= 1.5
    assert perf_row["speedup_vs_baseline"] == perf_row["grader_output"]["speedup_vs_baseline"]
    assert perf_row["thinking"] and perf_row["tool_trace"] and perf_row["diff"]
    assert perf_row["grader_output"]["passed"] is True

    # Now feed both run dirs directly into `run_all.py --compare` -> eval/compare.py!
    rc = run_all_main(["--compare", "--runs", f"{run_gold_dir},{run_weak_dir}", "--out", str(cmp_dir)])
    assert rc == 0
    md = (cmp_dir / "comparison.md").read_text(encoding="utf-8")
    html_doc = (cmp_dir / "comparison.html").read_text(encoding="utf-8")
    assert "Qwen4-FreeHand-Gold" in md and "Baseline-Weak" in md
    assert "Performance Lowest-Latency Rankings" in md
    assert "100.0%" in md and "0.0%" in md
    assert "https://" not in html_doc and "http://" not in html_doc
    assert 'class="perf-bars"' in html_doc and "FASTEST" in html_doc
    assert "Writing solution.ts" in html_doc


def test_freeze_all_424_tasks_with_refactor_clean_and_bug_hunt_fingerprints(tmp_path):
    report = freeze_benchmarks(tmp_path / "bench_v1.sqlite")
    expected = {"workdesk": 45, "perf": 15, "rust_to_ts": 15, "visual": 10, "behavioral": 55,
                "oss_benchmarks": 249, "refactor_clean": 20, "bug_hunt": 15}
    if not (BENCHMARKS_DIR / "oss_benchmarks" / "manifest.json").is_file():
        expected.pop("oss_benchmarks")
    assert report["ingested_by_suite"] == expected
    assert report["total_frozen_tasks"] == sum(expected.values())

    # Real gold fingerprints: the base -> gold refactor and the src -> gold_fix repair, as candidate src/ paths.
    for suite, tid, path in (("refactor_clean", "rc_01_invoice_fee_slop", "src/index.ts"),
                             ("bug_hunt", "bh_01_invoice_proration", "src/proration.ts")):
        task = next(t for t in discover_suites()[suite]["tasks"] if t["task_id"] == tid)
        *_, diff, files, meta = _task_freeze_payload(suite, task, BENCHMARKS_DIR)
        assert f"+++ b/{path}" in diff and path in files and meta["suite"] == suite
    assert "src/strategies.ts" not in _task_freeze_payload(
        "refactor_clean", next(t for t in discover_suites()["refactor_clean"]["tasks"]
                               if t["task_id"] == "rc_01_invoice_fee_slop"), BENCHMARKS_DIR)[8]


def test_freehand_bash_keeps_home_and_tmpdir_outside_workspace_in_bwrap(tmp_path):
    """Vitest/tool caches written under HOME/TMPDIR must land in bwrap's /tmp, never inside the repo."""
    from eval.freehand import _execute_bash
    if not sandboxed():
        pytest.skip("bubblewrap unavailable")
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "index.ts").write_text("export const x = 1;\n", encoding="utf-8")
    res = _execute_bash(
        ws,
        {"command": 'printf "HOME=%s TMPDIR=%s\\n" "$HOME" "$TMPDIR"; mkdir -p "$HOME/.local/share" && touch "$HOME/.local/share/tok"'},
    )
    assert res["ok"] is True
    assert "HOME=/tmp/.fh-home TMPDIR=/tmp/.fh-tmp" in res["output"]
    assert res["mutates"] is False
    assert not (ws / ".local").exists()



def test_run_refactor_clean_and_bug_hunt_fix_and_review_end_to_end(tmp_path):
    """A gold-writing model passes refactor_clean, bug_hunt (fix) and bug_hunt:review through their own runners,
    and never sees gold/, hidden tests or bugs.json in its workspace."""
    suites = {name: info["tasks"] for name, info in discover_suites().items()}
    rc_task = next(t for t in suites["refactor_clean"] if t["task_id"] == "rc_01_invoice_fee_slop")
    bh_task = next(t for t in suites["bug_hunt"] if t["task_id"] == "bh_01_invoice_proration")
    rc_dir = BENCHMARKS_DIR / "refactor_clean" / "suites" / rc_task["task_id"]
    bh_dir = BENCHMARKS_DIR / "bug_hunt" / bh_task["suite_dir"]
    gold = {
        rc_task["prompt"]: {f"src/{p.name}": p.read_text() for p in (rc_dir / "gold" / "src").glob("*.ts")},
        bh_task["prompt"]: {f"src/{p.name}": p.read_text() for p in (bh_dir / "gold_fix").glob("*.ts")},
    }
    bugs = json.loads((bh_dir / "bugs.json").read_text())

    def responder(payload, _):
        msgs = payload["messages"]
        task_prompt = next(prompt for prompt in gold if msgs[1]["content"].startswith(prompt))
        if msgs[-1]["role"] == "tool":
            if "Review this pull request" in msgs[1]["content"]:
                return 200, _text_frames(json.dumps({"decision": "REQUEST_CHANGES", "findings": bugs}))
            return 200, _text_frames("Done.")
        if "Review this pull request" in msgs[1]["content"]:
            script = "pass"
        else:
            script = (f"import pathlib, shutil; shutil.rmtree('src')\n"
                      f"for path, text in {gold[task_prompt]!r}.items():\n"
                      f"    pathlib.Path(path).parent.mkdir(parents=True, exist_ok=True); pathlib.Path(path).write_text(text)")
        command = f"ls -aR . && python3 -c {shlex.quote(script)}"
        return 200, [_delta(tool_calls=[_call("bash", {"command": command}, "w1")]), "[DONE]"]

    with sse_server(responder) as (url, _):
        provider = Provider("local_vllm", "gold", base_url=url)
        fix = run_suites(provider, out_dir=tmp_path / "fix", suites_arg="refactor_clean,bug_hunt",
                         limit_per_suite=1, concurrency=2, max_turns=3, **SMOKE)
        review = run_suites(provider, out_dir=tmp_path / "review", suites_arg="bug_hunt:review",
                            limit_per_suite=1, concurrency=1, max_turns=3, **SMOKE)
        with pytest.raises(ValueError, match="selected twice"):
            run_suites(provider, out_dir=tmp_path / "both", suites_arg="bug_hunt,bug_hunt:review", **SMOKE)

    assert fix["summary"]["by_suite"]["refactor_clean"]["passed"] == 1
    assert fix["summary"]["by_suite"]["bug_hunt"]["passed"] == 1
    assert review["summary"]["passed"] == 1
    rows = {(row["suite"], row["category"]): row for path in (fix, review)
            for row in json.loads(Path(path["results_path"]).read_text())["results"]}
    refactor = rows["refactor_clean", "refactor_clean"]
    assert refactor["refactor"]["public_ok"] and refactor["refactor"]["hidden_ok"] and refactor["refactor"]["tsc_ok"]
    assert refactor["refactor"]["clean_loc"] <= refactor["refactor"]["max_clean_loc"] < refactor["refactor"]["base_loc"]
    assert refactor["refactor"]["loc_reduction_pct"] > 35 and "--- a/src/strategies.ts" in refactor["diff"]
    fixed = rows["bug_hunt", "fix"]
    assert fixed["grader_output"]["hidden_passed"] is True and fixed["clean"] and fixed["diff"]
    reviewed = rows["bug_hunt", "review"]
    assert reviewed["grader_output"]["recall"] == 1.0 and reviewed["grader_output"]["false_positives"] == 0
    assert reviewed["diff"] == ""

    for row in rows.values():
        listing = row["tool_trace"][0]["output"]
        assert "src" in listing and "tsconfig.json" in listing
        for hidden in ("gold", "hidden.test.mjs", "hidden_repro.test.mjs", "bugs.json", "gold_fix", ".freehand"):
            assert hidden not in listing.split(), (row["task_id"], hidden)
