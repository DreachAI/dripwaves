"""FreeHand agent harness adapted from microsoft/FreeHand (MIT License, arXiv:2612.02442).

Attribution:
    Design, descriptive ~200-word runtime prompt, single-bash-tool loop, model-editable
    transcript context management, and live resource meter adapted from:
    microsoft/FreeHand (MIT License) — Zeng et al., "Freehand: The Bitter Lesson Comes
    to Agent Harnesses", arXiv:2612.02442 (2026).

Security & Benchmark Hardening:
    - All `bash` calls execute inside `eval.grade.command` (hardened `bwrap` namespaces
      with scrubbed `process_env(repo)` allowlist — zero provider keys or host paths leak).
    - Editable context files live in a host temp directory outside the workspace, mounted
      writable at `/tmp/freehand` in the sandbox, so they never enter the evaluated tree.
    - Interleaved reasoning (`reasoning_content` for local_vllm/Qwen4, signed Anthropic
      thinking blocks, and `raw_assistant_msg`) is preserved losslessly across turns and
      recorded into trajectories for SQLite + Zstd Parquet storage.
    - Optional `freehand-cli` mode invokes the upstream `freehand` binary (`freehand-ai`)
      directly when available.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

from .agent import apply_response, isolated_repo, safe_path
from .grade import Snapshot, command, diagnostics, grade, process_env, sandboxed, shell_facts, working_diff
from .providers import InfraError, Provider, Turn

# ---------------------------------------------------------------------------
# Upstream FreeHand ~200-word purely descriptive runtime prompt (MIT)
# ---------------------------------------------------------------------------

FREEHAND_PROMPT_TEMPLATE = (
    "You are a coding agent. You run inside a minimal framework: one loop that sends this conversation to you, "
    "executes the tools you call, and appends their results. Nothing else is decided for you. How you approach the "
    "task, how you use your context, and so on are all yours to manage. We do not restrict how you complete the "
    "task; your goal is to complete it as efficiently and accurately as possible, giving it your best effort.\n\n"
    "Tool: bash. Your workspace is the current working directory (`.`): inspect locally with `ls`/`rg`; "
    "do not scan `/` with `find /`. Node/tsc are on PATH: use `command -v node tsc`, not node_modules discovery.\n\n"
    "Your editable context is stored in {transcript_path} (with a markdown view in {history_path}). The framework "
    "writes it after every turn. You can edit it to remove, shorten or reorganize anything; if the file changes, "
    "your version is what gets sent next. Good context management should reduce overhead and remove irrelevant "
    "information from the context so you can stay more focused and do better work. To view an image, add it as "
    "{image_part} to {transcript_path}; you will see it on the next turn.\n\n"
    "After each turn the framework appends one line with the turn number, the current context size, tokens and "
    "cost so far, and elapsed time. When the task is done, reply without calling a tool: that reply ends the task, "
    "so say what was produced and where.\n"
)

# The editable context lives in a host temp directory outside the workspace, mounted writable here in the
# sandbox, so it never enters the graded tree (e.g. workdesk's frozen-tree `style/audit.mjs`).
CONTEXT_MOUNT = "/tmp/freehand"
# Upstream `freehand-cli` may still leave its own state directory in the workspace.
FREEHAND_DIRNAME = ".freehand"
LENGTH_NUDGE = (
    "Your previous response hit the output token limit before emitting a tool call or final answer. "
    "Continue now and emit your bash tool call in smaller increments."
)
MAX_LENGTH_RETRIES = 2

DEFAULT_BASH_TIMEOUT_S = 120
MAX_BASH_TIMEOUT_S = 300
DEFAULT_TOOL_OUTPUT_MAX_CHARS = 40_000
DEFAULT_CONTEXT_WINDOW = 131_072

MODEL_CONTEXT_WINDOWS: dict[str, int] = {
    "qwen4": 131_072,
    "qwen3": 131_072,
    "claude-": 200_000,
    "gemini-": 1_048_576,
    "gpt-6": 400_000,
    "gpt-5": 400_000,
    "gpt-4": 128_000,
    "deepseek": 131_072,
}


def default_context_window(model: str | None) -> int:
    low = str(model or "").lower()
    for prefix, window in MODEL_CONTEXT_WINDOWS.items():
        if prefix in low:
            return window
    return DEFAULT_CONTEXT_WINDOW


def build_system_prompt(
    *,
    transcript_path: str = f"{CONTEXT_MOUNT}/transcript.json",
    history_path: str = f"{CONTEXT_MOUNT}/history.md",
    provider_name: str = "local_vllm",
    extra_system: str = "",
) -> str:
    if provider_name == "anthropic":
        image_part = '{"type":"image","source":{"type":"base64","media_type":"image/png","data":"..."}}'
    else:
        image_part = '{"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}'
    prompt = FREEHAND_PROMPT_TEMPLATE.format(
        transcript_path=transcript_path,
        history_path=history_path,
        image_part=image_part,
    )
    if extra_system.strip():
        prompt = prompt.rstrip() + "\n\n" + extra_system.strip() + "\n"
    return prompt


# ---------------------------------------------------------------------------
# Single `bash` tool specification
# ---------------------------------------------------------------------------

BASH_TOOL_SPEC: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "bash",
            "description": (
                "Run a bash command in the isolated task workspace. Returns combined stdout+stderr and the "
                f"exit code; the process group is killed after timeout seconds (default {DEFAULT_BASH_TIMEOUT_S}, "
                f"max {MAX_BASH_TIMEOUT_S}). For a job that should keep running, start it detached and log to a file."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "Shell command to run."},
                    "timeout": {
                        "type": "integer",
                        "description": f"Seconds before the command is killed (1..{MAX_BASH_TIMEOUT_S}).",
                    },
                    "timeout_s": {
                        "type": "integer",
                        "description": f"Alias for timeout in seconds (1..{MAX_BASH_TIMEOUT_S}).",
                    },
                    "description": {
                        "type": "string",
                        "description": "Optional brief summary of what this command does.",
                    },
                },
                "required": ["command"],
                "additionalProperties": False,
            },
        },
    }
]


# ---------------------------------------------------------------------------
# Helpers: meter formatting, middle truncation, reasoning preservation, context files
# ---------------------------------------------------------------------------


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def estimate_context_tokens(messages: list[dict[str, Any]]) -> int:
    try:
        chars = len(json.dumps(messages, ensure_ascii=False))
    except (TypeError, ValueError):
        chars = sum(len(str(m)) for m in messages)
    return max(1, (chars + 3) // 4)


def format_meter(
    *,
    ctx_used: int,
    ctx_limit: int,
    cached_tokens: int | None,
    prompt_tokens: int | None,
    cost_usd: float,
    elapsed_s: float,
    turn_num: int,
    max_turns: int,
) -> str:
    limit = max(1, int(ctx_limit))
    used = max(0, int(ctx_used))
    pct = (used / limit) * 100.0
    if prompt_tokens and prompt_tokens > 0 and cached_tokens is not None:
        cached_pct = min(100.0, max(0.0, (cached_tokens / prompt_tokens) * 100.0))
    else:
        cached_pct = 0.0
    return (
        f"[meter] ctx={used}/{limit} ({pct:.1f}%) | cached={cached_pct:.1f}% | "
        f"cost=${cost_usd:.4f} | elapsed={elapsed_s:.1f}s | turn={turn_num}/{max_turns}"
    )


def truncate_middle(text: str, limit: int, full_path: str | None = None) -> str:
    if limit <= 0 or len(text) <= limit:
        return text
    head = limit // 2
    tail = limit - head
    removed = len(text) - head - tail
    where = f"; full output: {full_path}" if full_path else ""
    return text[:head] + f"\n...[{removed} chars truncated{where}]...\n" + text[-tail:]


def build_assistant_message(response: Turn) -> dict[str, Any]:
    """Build assistant message preserving interleaved reasoning & provider-native blocks."""
    raw = getattr(response, "raw_assistant_msg", None)
    if isinstance(raw, dict):
        msg = dict(raw)
        msg.setdefault("role", "assistant")
        if "content" not in msg:
            msg["content"] = response.content
        if response.reasoning and "reasoning_content" not in msg:
            msg["reasoning_content"] = response.reasoning
        if response.tool_calls and "tool_calls" not in msg:
            msg["tool_calls"] = response.tool_calls
        if response.thinking_blocks and "thinking_blocks" not in msg:
            msg["thinking_blocks"] = response.thinking_blocks
        return msg

    msg = {"role": "assistant", "content": response.content}
    if response.reasoning:
        msg["reasoning_content"] = response.reasoning
    if response.thinking_blocks:
        msg["thinking_blocks"] = response.thinking_blocks
    if response.tool_calls:
        msg["tool_calls"] = response.tool_calls
    return msg


def _cleanup_freehand_dir(workspace: Path) -> None:
    """Remove the upstream CLI's `.freehand` workspace state before diffing or grading."""
    target = workspace / FREEHAND_DIRNAME
    if target.is_symlink() or target.is_file():
        target.unlink(missing_ok=True)
    elif target.exists():
        shutil.rmtree(target, ignore_errors=True)


def _render_history_markdown(items: list[dict[str, Any]]) -> str:
    lines = ["# FreeHand Working History", ""]
    for idx, item in enumerate(items, 1):
        role = str(item.get("role", "unknown"))
        lines.append(f"## [{idx}] {role}")
        if item.get("reasoning_content"):
            lines.append("<think>")
            lines.append(str(item["reasoning_content"]))
            lines.append("</think>")
        content = item.get("content")
        if isinstance(content, str) and content:
            lines.append(content)
        elif isinstance(content, list):
            lines.append(json.dumps(content, ensure_ascii=False))
        if item.get("tool_calls"):
            lines.append("```json")
            lines.append(json.dumps(item["tool_calls"], indent=2, ensure_ascii=False))
            lines.append("```")
        lines.append("")
    return "\n".join(lines)


class EditableContext:
    """Manages `{transcript.json,history.md,outputs/}` in `root` for model-driven context pruning.

    `root` is a host directory outside the workspace; `shown_root` is where the agent sees it
    (`CONTEXT_MOUNT` in the sandbox, the host path itself in an unsandboxed local smoke run).
    """

    def __init__(self, root: Path, shown_root: str = CONTEXT_MOUNT) -> None:
        self.root = root
        self.shown_root = shown_root
        self.transcript_path = root / "transcript.json"
        self.history_path = root / "history.md"
        self.outputs_dir = root / "outputs"
        self.shown_transcript = f"{shown_root}/transcript.json"
        self.shown_history = f"{shown_root}/history.md"
        self.transcript_sha: str = ""
        self.history_sha: str = ""
        self.saved_len: int = 0  # count of non-system items at last save
        self.edited_pending: bool = False
        self.last_good_items: list[dict[str, Any]] = []
        self.edit_count: int = 0

    def _ensure_dirs(self) -> None:
        # The agent can plant symlinks here from inside the sandbox; the host must never write through them.
        for path in (self.root, self.outputs_dir, self.transcript_path, self.history_path):
            if path.is_symlink():
                path.unlink()
        self.root.mkdir(parents=True, exist_ok=True)
        self.outputs_dir.mkdir(parents=True, exist_ok=True)

    def save(self, items: list[dict[str, Any]], *, mark_good: bool = True) -> None:
        self._ensure_dirs()
        raw_json = (json.dumps({"items": items}, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        self.transcript_path.write_bytes(raw_json)
        self.transcript_sha = _sha256(raw_json)

        raw_md = _render_history_markdown(items).encode("utf-8")
        self.history_path.write_bytes(raw_md)
        self.history_sha = _sha256(raw_md)

        self.saved_len = len(items)
        if mark_good and not self.edited_pending:
            self.last_good_items = json.loads(json.dumps(items))

    def save_output(self, name: str, text: str) -> str:
        """Spill a long tool output into outputs/ and return the path the agent sees."""
        self._ensure_dirs()
        target = self.outputs_dir / name
        if target.is_symlink():
            target.unlink()
        target.write_text(text, encoding="utf-8", errors="replace")
        return f"{self.shown_root}/outputs/{name}"

    def load_if_edited(self, items: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
        """Reload model-edited transcript.json or history.md, preserving mid-turn appended tail items."""
        tail = items[self.saved_len:]

        # Priority 1: structured transcript.json
        if self.transcript_path.is_file() and not self.transcript_path.is_symlink():
            raw = self.transcript_path.read_bytes()
            sha = _sha256(raw)
            if sha != self.transcript_sha:
                self.transcript_sha = sha
                try:
                    parsed = json.loads(raw.decode("utf-8"))
                    edited = parsed["items"] if isinstance(parsed, dict) and "items" in parsed else parsed
                    if not isinstance(edited, list) or not all(
                        isinstance(m, dict) and isinstance(m.get("role"), str) for m in edited
                    ):
                        raise ValueError('expected {"items": [{"role": ..., ...}, ...]}')
                except Exception as exc:
                    return items, {
                        "ok": False,
                        "source": self.shown_transcript,
                        "error": f"[harness] {self.shown_transcript} was edited but could not be parsed ({exc}); keeping previous context.",
                    }
                before_count = self.saved_len
                self.edited_pending = True
                self.edit_count += 1
                new_items = edited + tail
                return new_items, {
                    "ok": True,
                    "source": self.shown_transcript,
                    "items_before": before_count,
                    "items_after": len(edited),
                    "tail_kept": len(tail),
                }

        # Priority 2: markdown history.md
        if self.history_path.is_file() and not self.history_path.is_symlink():
            raw_md = self.history_path.read_bytes()
            sha_md = _sha256(raw_md)
            if sha_md != self.history_sha:
                self.history_sha = sha_md
                text = raw_md.decode("utf-8", errors="replace").strip()
                before_count = self.saved_len
                self.edited_pending = True
                self.edit_count += 1
                summary_msg = {
                    "role": "user",
                    "content": f"[Edited working history from {self.shown_history}]\n\n{text}",
                }
                new_items = [summary_msg] + tail
                return new_items, {
                    "ok": True,
                    "source": self.shown_history,
                    "items_before": before_count,
                    "items_after": 1,
                    "tail_kept": len(tail),
                }

        return items, None


# ---------------------------------------------------------------------------
# Hardened single-bash execution
# ---------------------------------------------------------------------------


def _changes(workspace: Path, pristine: Snapshot | None) -> set[str]:
    return pristine.changes(workspace) if pristine is not None else set()


def _execute_bash(
    workspace: Path,
    args: dict[str, Any],
    *,
    default_timeout: int = DEFAULT_BASH_TIMEOUT_S,
    max_timeout: int = MAX_BASH_TIMEOUT_S,
    output_max_chars: int = DEFAULT_TOOL_OUTPUT_MAX_CHARS,
    context: EditableContext | None = None,
    output_name: str = "",
    pristine: Snapshot | None = None,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    cmd = args.get("command")
    if not isinstance(cmd, str) or not cmd.strip():
        return {
            "ok": False,
            "returncode": -1,
            "timeout": False,
            "output": "bash: missing or empty 'command' string; nothing was run.",
            "error": "missing command",
            "mutates": False,
            "changed_paths": [],
            "verification": False,
            "duration_s": 0.0,
        }

    raw_timeout = args.get("timeout") if args.get("timeout") is not None else args.get("timeout_s")
    if raw_timeout is None:
        effective_timeout = min(max(1, int(default_timeout)), max_timeout)
    else:
        try:
            parsed_timeout = int(float(raw_timeout))
        except (TypeError, ValueError):
            return {
                "ok": False,
                "returncode": -1,
                "timeout": False,
                "output": f"bash: timeout must be a positive number of seconds, got {raw_timeout!r}; nothing was run.",
                "error": "invalid timeout",
                "mutates": False,
                "changed_paths": [],
                "verification": False,
                "duration_s": 0.0,
            }
        if parsed_timeout < 1:
            return {
                "ok": False,
                "returncode": -1,
                "timeout": False,
                "output": f"bash: timeout must be >= 1 second, got {parsed_timeout}; nothing was run.",
                "error": "invalid timeout",
                "mutates": False,
                "changed_paths": [],
                "verification": False,
                "duration_s": 0.0,
            }
        effective_timeout = min(parsed_timeout, max_timeout)

    before_changes = _changes(workspace, pristine)
    t0 = time.monotonic()
    # Keep HOME/TMPDIR/XDG caches in bwrap's isolated /tmp tmpfs rather than inside the workspace
    # repo so tools like Vitest 5 (`.local/share/vitest/.vitest-secret-token`) and mktemp scratch
    # dirs never pollute frozen-tree style audits (matches workdesk/harness.py:283).
    effective_cmd = (
        'mkdir -p /tmp/.fh-home /tmp/.fh-tmp && '
        'export HOME=/tmp/.fh-home TMPDIR=/tmp/.fh-tmp; '
        f"{cmd}"
    ) if sandboxed() else cmd
    raw_res = command(
        workspace,
        effective_cmd,
        timeout=effective_timeout,
        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        binds=((context.root, CONTEXT_MOUNT),) if context is not None else (),
    )
    dur_s = round(time.monotonic() - t0, 3)

    full_output = str(raw_res.get("output") or "")
    saved: str | None = None
    if context is not None and output_name and len(full_output) > output_max_chars:
        try:
            saved = context.save_output(output_name, f"$ {cmd}\n{full_output}")
        except OSError:
            saved = None

    shown_output = truncate_middle(full_output, output_max_chars, saved)
    after_changes = _changes(workspace, pristine)
    mutates = after_changes != before_changes

    return {
        "returncode": raw_res["returncode"],
        "output": full_output,
        "shown_output": shown_output,
        "timeout": bool(raw_res["timeout"]),
        "timeout_s": effective_timeout,
        "ok": raw_res["returncode"] == 0 and not raw_res["timeout"],
        "mutates": mutates,
        "changed_paths": sorted(after_changes) if mutates else [],
        "verification": shell_facts(cmd)[1],
        "duration_s": dur_s,
    }


def _format_tool_message_text(result: dict[str, Any], meter: str) -> str:
    body = result.get("shown_output", result.get("output", ""))
    tail = (
        f"[killed after {result.get('timeout_s', DEFAULT_BASH_TIMEOUT_S)}s timeout]"
        if result.get("timeout")
        else f"[exit {result.get('returncode')}, {result.get('duration_s', 0.0):.1f}s]"
    )
    core = (body.rstrip("\n") + "\n" + tail) if body.strip() else tail
    return f"{core}\n{meter}"


# ---------------------------------------------------------------------------
# Core FreeHand workspace ReAct loop (zero external deps, 100% lossless traces)
# ---------------------------------------------------------------------------


def _unwrap_provider(provider: Any) -> Any:
    inner = getattr(provider, "provider", None)
    if inner is not None and not isinstance(inner, str):
        return inner
    return provider


def run_freehand_workspace(
    workspace: Path,
    prompt: str,
    provider: Provider,
    *,
    pristine: Snapshot | None = None,
    max_turns: int = 20,
    default_timeout: int = DEFAULT_BASH_TIMEOUT_S,
    max_timeout: int = MAX_BASH_TIMEOUT_S,
    context_window: int | None = None,
    output_max_chars: int = DEFAULT_TOOL_OUTPUT_MAX_CHARS,
    allow_unsandboxed_local_smoke: bool = False,
    extra_system: str = "",
) -> dict[str, Any]:
    """Run the FreeHand agent loop inside `workspace` and return rich trajectory & metrics."""
    workspace = workspace.resolve()
    base = _unwrap_provider(provider)
    provider_name = getattr(base, "provider", "local_vllm")
    model_name = getattr(base, "model", "")
    ctx_limit = context_window or default_context_window(model_name)

    context_root = Path(tempfile.mkdtemp(prefix="freehand-ctx-"))
    # Unsandboxed local smoke runs cannot mount it, so the agent is shown its host path there.
    ctx = EditableContext(context_root, CONTEXT_MOUNT if sandboxed() else str(context_root))
    system_msg = {
        "role": "system",
        "content": build_system_prompt(transcript_path=ctx.shown_transcript, history_path=ctx.shown_history,
                                       provider_name=str(provider_name), extra_system=extra_system),
    }
    items: list[dict[str, Any]] = [{"role": "user", "content": prompt}]

    turns: list[dict[str, Any]] = []
    tool_trace: list[dict[str, Any]] = []
    meters: list[str] = []
    pending_notes: list[str] = []
    total_cost = 0.0
    cost_seen = False
    total_reasoning_tokens = 0
    reasoning_tokens_seen = False
    total_prompt_tokens = 0
    total_completion_tokens = 0
    total_cached_tokens = 0
    decode_speeds: list[float] = []
    length_retries = 0
    t_start = time.monotonic()
    final_output = ""

    try:
        ctx.save(items, mark_good=True)
        for turn_idx in range(1, max_turns + 1):
            # Pick up any context edits made before this call
            items, edit_event = ctx.load_if_edited(items)
            if edit_event and not edit_event["ok"]:
                pending_notes.append(edit_event["error"])
            if pending_notes:
                items.append({"role": "user", "content": "\n".join(pending_notes)})
                pending_notes.clear()

            request_messages = [system_msg, *items]
            try:
                response = provider.complete(request_messages, BASH_TOOL_SPEC)
            except InfraError as exc:
                # If the model edited its own transcript and the API rejected it (e.g. HTTP 400),
                # revert once to the last accepted transcript instead of losing the run.
                if ctx.edited_pending and "HTTP 400" in str(exc) and ctx.last_good_items:
                    items = json.loads(json.dumps(ctx.last_good_items))
                    ctx.edited_pending = False
                    ctx.save(items, mark_good=True)
                    pending_notes.append(
                        f"[harness] the API rejected your edited context ({exc}); restored last accepted transcript."
                    )
                    continue
                exc.turns = turns  # type: ignore[attr-defined]
                exc.diff = working_diff(workspace, pristine) if pristine is not None else ""  # type: ignore[attr-defined]
                raise
            except Exception as exc:
                exc.turns = turns  # type: ignore[attr-defined]
                exc.diff = working_diff(workspace, pristine) if pristine is not None else ""  # type: ignore[attr-defined]
                raise

            ctx.edited_pending = False

            # Accounting
            if response.cost_usd is not None:
                total_cost += float(response.cost_usd)
                cost_seen = True
            if response.reasoning_tokens is not None:
                total_reasoning_tokens += int(response.reasoning_tokens)
                reasoning_tokens_seen = True
            if response.prompt_tokens is not None:
                total_prompt_tokens += int(response.prompt_tokens)
            if response.completion_tokens is not None:
                total_completion_tokens += int(response.completion_tokens)
            if response.cached_tokens is not None:
                total_cached_tokens += int(response.cached_tokens)
            if response.decode_tok_s is not None:
                decode_speeds.append(float(response.decode_tok_s))

            assistant_msg = build_assistant_message(response)
            # A reply that spent the whole output budget thinking says nothing: drop it (an empty assistant
            # message is invalid for some APIs) and nudge the model on, rather than ending with no work done.
            truncated = (not response.tool_calls and not response.content.strip()
                         and response.finish_reason in ("length", "max_tokens"))
            if not truncated:
                items.append(assistant_msg)
            if response.content:
                final_output = response.content

            ctx_used = (
                int(response.prompt_tokens)
                if response.prompt_tokens is not None
                else estimate_context_tokens([system_msg, *items])
            )
            meter = format_meter(
                ctx_used=ctx_used,
                ctx_limit=ctx_limit,
                cached_tokens=response.cached_tokens,
                prompt_tokens=response.prompt_tokens,
                cost_usd=total_cost,
                elapsed_s=time.monotonic() - t_start,
                turn_num=turn_idx,
                max_turns=max_turns,
            )
            meters.append(meter)

            turn_record: dict[str, Any] = {
                **response.to_dict(),
                "turn": turn_idx,
                "raw_assistant_msg": dict(assistant_msg),
                "meter": meter,
                "tools": [],
            }
            if edit_event is not None:
                turn_record["context_edit"] = edit_event
            turns.append(turn_record)

            if truncated and length_retries < MAX_LENGTH_RETRIES:
                length_retries += 1
                turn_record["length_retry"] = length_retries
                pending_notes.append(LENGTH_NUDGE)
                continue
            if not response.tool_calls:
                ctx.save(items, mark_good=True)
                break
            length_retries = 0

            for call_idx, call in enumerate(response.tool_calls, 1):
                call_id = call.get("id", "") if isinstance(call, dict) else ""
                fn = (call.get("function") or {}) if isinstance(call, dict) else {}
                name = str(fn.get("name") or "")
                raw_args = str(fn.get("arguments") or "")
                try:
                    parsed_args = json.loads(raw_args) if raw_args else {}
                    if not isinstance(parsed_args, dict):
                        raise TypeError("tool arguments must be a JSON object")
                except Exception as exc:
                    err = f"{type(exc).__name__}: {exc}"
                    result = {
                        "ok": False,
                        "returncode": -1,
                        "timeout": False,
                        "output": err,
                        "shown_output": err,
                        "error": err,
                        "mutates": False,
                        "changed_paths": [],
                        "verification": False,
                        "duration_s": 0.0,
                    }
                else:
                    if name in ("bash", "shell"):
                        result = _execute_bash(
                            workspace,
                            parsed_args,
                            default_timeout=default_timeout,
                            max_timeout=max_timeout,
                            output_max_chars=output_max_chars,
                            context=ctx,
                            output_name=f"t{turn_idx:03d}_c{call_idx}.txt",
                            pristine=pristine,
                            allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                        )
                    else:
                        err = f"unknown tool: {name}; only 'bash' is available."
                        result = {
                            "ok": False,
                            "returncode": -1,
                            "timeout": False,
                            "output": err,
                            "shown_output": err,
                            "error": err,
                            "mutates": False,
                            "changed_paths": [],
                            "verification": False,
                            "duration_s": 0.0,
                        }

                # Recompute meter after tool execution so elapsed reflects wall time accurately
                meter_after = format_meter(
                    ctx_used=ctx_used,
                    ctx_limit=ctx_limit,
                    cached_tokens=response.cached_tokens,
                    prompt_tokens=response.prompt_tokens,
                    cost_usd=total_cost,
                    elapsed_s=time.monotonic() - t_start,
                    turn_num=turn_idx,
                    max_turns=max_turns,
                )
                turn_record["meter"] = meter_after
                meters[-1] = meter_after

                tool_event = {
                    "turn": turn_idx,
                    "call_id": call_id,
                    "name": name,
                    "arguments": raw_args,
                    "returncode": result["returncode"],
                    "output": result["output"],
                    "timeout": result["timeout"],
                    "ok": result["ok"],
                    "mutates": result["mutates"],
                    "changed_paths": result["changed_paths"],
                    "verification": result["verification"],
                    "duration_s": result["duration_s"],
                }
                if "error" in result:
                    tool_event["error"] = result["error"]
                turn_record["tools"].append(tool_event)
                tool_trace.append(tool_event)

                items.append({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": _format_tool_message_text(result, meter_after),
                })

            # Adopt any mid-turn context edits made by the model via bash during this turn
            items, mid_edit = ctx.load_if_edited(items)
            if mid_edit is not None:
                turn_record["mid_turn_context_edit"] = mid_edit
                if not mid_edit["ok"]:
                    pending_notes.append(mid_edit["error"])
            ctx.save(items, mark_good=not ctx.edited_pending)
    finally:
        shutil.rmtree(context_root, ignore_errors=True)

    wall_s = round(time.monotonic() - t_start, 3)
    thinking_parts = [t["reasoning"] for t in turns if t.get("reasoning")]
    return {
        "turns": turns,
        "tool_trace": tool_trace,
        "final_output": final_output,
        "thinking": "\n\n---\n\n".join(thinking_parts),
        "thinking_tokens": total_reasoning_tokens if reasoning_tokens_seen else None,
        "prompt_tokens": total_prompt_tokens,
        "completion_tokens": total_completion_tokens,
        "cached_tokens": total_cached_tokens,
        "cost_usd": round(total_cost, 6) if cost_seen else None,
        "wall_s": wall_s,
        "decode_tok_s": statistics.median(decode_speeds) if decode_speeds else None,
        "context_edits": ctx.edit_count,
        "meters": meters,
        "harness": "freehand",
    }


# ---------------------------------------------------------------------------
# Optional upstream CLI mode (`--harness freehand-cli`)
# ---------------------------------------------------------------------------


def _map_provider_to_freehand_cli(provider: Provider) -> str:
    p = provider.provider
    if p == "anthropic":
        return "anthropic"
    if p == "openai" and provider.base_url.rstrip("/") == "https://api.openai.com/v1":
        return "openai-responses"
    # local_vllm, openrouter, gemini, or custom OpenAI-compatible endpoints use openai-chat
    return "openai-chat"


def build_freehand_cli_command(
    provider: Provider,
    *,
    freehand_bin: str = "freehand",
    effort: str | None = None,
) -> list[str]:
    """Construct exact `freehand-ai==0.1.3` headless JSON CLI invocation."""
    fh_provider = _map_provider_to_freehand_cli(provider)
    resolved_effort = effort or ("high" if provider.enable_thinking else "none")
    cmd = [
        freehand_bin,
        "-p",
        "-",
        "--json",
        "--model",
        provider.model,
        "--provider",
        fh_provider,
        "--api-base",
        provider.base_url,
        "--effort",
        resolved_effort,
    ]
    if provider.key_env:
        cmd.extend(["--api-key-env", provider.key_env])
    return cmd


def run_freehand_cli_workspace(
    workspace: Path,
    prompt: str,
    provider: Provider,
    *,
    timeout: float = 600.0,
    effort: str | None = None,
    freehand_bin: str | None = None,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    """Run upstream `freehand -p - --json` against `workspace` and parse its NDJSON trace.

    The upstream CLI runs its own bash tool on the host with the provider key in its environment,
    so it is a local smoke mode only and must be requested explicitly.
    """
    if not allow_unsandboxed_local_smoke:
        raise RuntimeError("--harness freehand-cli runs the upstream CLI outside bubblewrap with the provider key; "
                           "explicit --allow-unsandboxed-local-smoke required")
    binary = shutil.which("freehand") if freehand_bin is None else freehand_bin
    if not binary:
        raise InfraError("freehand CLI not found on PATH; install freehand-ai or use --harness freehand")

    base_provider = _unwrap_provider(provider)
    if not isinstance(base_provider, Provider):
        raise TypeError("freehand-cli requires a Provider instance")

    workspace = workspace.resolve()
    cmd = build_freehand_cli_command(base_provider, freehand_bin=binary, effort=effort)
    t_start = time.monotonic()

    with tempfile.TemporaryDirectory(prefix="freehand-cli-home-") as fh_home:
        env = process_env(workspace)
        env["FREEHAND_HOME"] = fh_home
        if base_provider.key_env and base_provider.key_env in os.environ:
            env[base_provider.key_env] = os.environ[base_provider.key_env]
        try:
            proc = subprocess.run(
                cmd,
                cwd=workspace,
                input=prompt,
                text=True,
                capture_output=True,
                env=env,
                timeout=timeout,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise InfraError(f"freehand-cli timed out after {timeout}s") from exc
        except OSError as exc:
            raise InfraError(f"freehand-cli launch failed: {exc}") from exc

    wall_s = round(time.monotonic() - t_start, 3)
    turns: list[dict[str, Any]] = []
    tool_trace: list[dict[str, Any]] = []
    current_turn: dict[str, Any] | None = None
    active_tool: dict[str, Any] | None = None
    final_result: dict[str, Any] = {}
    context_edits = 0

    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        etype = event.get("type")
        if etype == "model_call":
            current_turn = {
                "turn": event.get("turn", len(turns) + 1),
                "content": "",
                "reasoning": "",
                "tool_calls": [],
                "tools": [],
            }
            turns.append(current_turn)
        elif etype == "text":
            if current_turn is None:
                current_turn = {"turn": 1, "content": "", "reasoning": "", "tool_calls": [], "tools": []}
                turns.append(current_turn)
            current_turn["content"] += str(event.get("delta") or "")
        elif etype == "reasoning":
            if current_turn is None:
                current_turn = {"turn": 1, "content": "", "reasoning": "", "tool_calls": [], "tools": []}
                turns.append(current_turn)
            current_turn["reasoning"] += str(event.get("delta") or "")
        elif etype == "tool_start":
            active_tool = {
                "turn": current_turn["turn"] if current_turn else len(turns),
                "name": str(event.get("name") or "bash"),
                "arguments": json.dumps(event.get("args") or {}),
                "ok": False,
                "output": "",
            }
        elif etype == "tool_end":
            item = active_tool or {
                "turn": current_turn["turn"] if current_turn else len(turns),
                "name": str(event.get("name") or "bash"),
                "arguments": json.dumps(event.get("args") or {}),
            }
            res_text = str(event.get("result") or "")
            item["output"] = res_text
            item["ok"] = "[exit 0," in res_text or "[killed" not in res_text
            if current_turn is not None:
                current_turn["tools"].append(item)
            tool_trace.append(item)
            active_tool = None
        elif etype == "context_edit":
            context_edits += 1
        elif etype == "result":
            final_result = event

    _cleanup_freehand_dir(workspace)

    if proc.returncode != 0 and final_result.get("status") == "error":
        raise InfraError(f"freehand-cli error: {final_result.get('summary') or proc.stderr[:400]}")

    usage = final_result.get("usage") or {}
    thinking_parts = [t["reasoning"] for t in turns if t.get("reasoning")]
    final_output = str(final_result.get("summary") or (turns[-1]["content"] if turns else ""))
    return {
        "turns": turns,
        "tool_trace": tool_trace,
        "final_output": final_output,
        "thinking": "\n\n---\n\n".join(thinking_parts),
        "thinking_tokens": usage.get("reasoning_tokens"),
        "prompt_tokens": usage.get("input_tokens"),
        "completion_tokens": usage.get("output_tokens"),
        "cached_tokens": usage.get("cached_tokens"),
        "cost_usd": usage.get("cost_usd"),
        "wall_s": wall_s,
        "decode_tok_s": None,
        "context_edits": context_edits,
        "meters": [],
        "harness": "freehand-cli",
        "cli_status": final_result.get("status"),
    }


# ---------------------------------------------------------------------------
# Drop-in `run_task` for `eval/runner.py` (Tier A via FreeHand, Tier B packed)
# ---------------------------------------------------------------------------


def _grade_repo(
    repo: Path,
    pristine: Snapshot,
    meta: dict[str, Any],
    baseline: dict[str, Any],
    turns: list[dict[str, Any]],
    tier: str,
    allow_unsandboxed_local_smoke: bool,
) -> dict[str, Any]:
    return grade(
        repo,
        pristine=pristine,
        test_command=meta["test_command"],
        tsc_command=meta.get("tsc_command", ["tsc", "--noEmit", "--pretty", "false"]),
        baseline_tsc=baseline,
        gold_diff_loc=meta.get("gold_diff_loc"),
        allow_caps=meta.get("allow_caps", False),
        authorized_test_paths=tuple(meta.get("authorized_test_paths", [])),
        authorized_protected_paths=tuple(meta.get("authorized_protected_paths", [])),
        trajectory=turns if tier == "A" else None,
        timeout=meta.get("timeout", 120),
        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
    )


def run_task(
    task: dict[str, Any],
    provider: Provider,
    *,
    max_turns: int = 20,
    allow_unsandboxed_local_smoke: bool = False,
    harness: str = "freehand",
    context_window: int | None = None,
) -> dict[str, Any]:
    """Run a stored eval task using FreeHand (`freehand` or `freehand-cli`) and grade it."""
    meta, tier = task["metadata"], task["tier"]
    if "test_command" not in meta:
        raise ValueError("task metadata requires a trusted test_command")

    turns: list[dict[str, Any]] = []
    run_meta: dict[str, Any] = {}
    with isolated_repo(meta["repo_path"], task["base_sha"]) as (repo, pristine):
        try:
            baseline = command(
                repo,
                meta.get("tsc_command", ["tsc", "--noEmit", "--pretty", "false"]),
                meta.get("timeout", 120),
                allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
            )
            if baseline["timeout"] or (baseline["returncode"] and not diagnostics(baseline)):
                raise RuntimeError("baseline compiler setup failed")
        except Exception as exc:
            raise InfraError(f"baseline setup: {exc}") from exc

        if tier == "A":
            if harness == "freehand-cli":
                run_meta = run_freehand_cli_workspace(
                    repo,
                    task["prompt"],
                    provider,
                    timeout=float(meta.get("timeout", 120)) * max(1, min(max_turns, 5)),
                    allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                )
            else:
                run_meta = run_freehand_workspace(
                    repo,
                    task["prompt"],
                    provider,
                    pristine=pristine,
                    max_turns=max_turns,
                    default_timeout=int(meta.get("timeout", DEFAULT_BASH_TIMEOUT_S)),
                    context_window=context_window,
                    allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                )
            turns = run_meta["turns"]
        elif tier == "B":
            paths = meta.get("context_files") or sorted(pristine.paths)
            packed = "\n\n".join(f"--- {path} ---\n{safe_path(repo, path).read_text()}" for path in paths)
            base = _unwrap_provider(provider)
            provider_name = getattr(base, "provider", "local_vllm")
            system_text = (
                "You are a coding agent. Return only a unified git diff, or fenced complete files "
                "formatted ```typescript path=relative/file.ts. Do not use tools."
            )
            messages: list[dict[str, Any]] = [
                {"role": "system", "content": system_text},
                {"role": "user", "content": task["prompt"] + "\n\nRepository:\n" + packed},
            ]
            for attempt in range(2):
                try:
                    response = provider.complete(messages)
                except Exception as exc:
                    exc.turns = turns  # type: ignore[attr-defined]
                    exc.diff = working_diff(repo, pristine)  # type: ignore[attr-defined]
                    raise
                assistant_msg = build_assistant_message(response)
                turn = {**response.to_dict(), "raw_assistant_msg": dict(assistant_msg), "tools": []}
                turns.append(turn)
                try:
                    apply_response(repo, response.content)
                    turn["patch_applied"] = True
                    break
                except (ValueError, OSError) as exc:
                    turn["patch_applied"], turn["format_error"] = False, str(exc)
                    if attempt == 0:
                        messages.extend([
                            assistant_msg,
                            {
                                "role": "user",
                                "content": (
                                    f"Patch could not be applied: {exc}\n"
                                    "Repair the format once. Return a valid unified diff or fenced complete files with paths."
                                ),
                            },
                        ])
            run_meta = {"harness": harness, "provider_name": str(provider_name)}
        else:
            raise ValueError(f"unknown tier {tier}")

        try:
            result = _grade_repo(repo, pristine, meta, baseline, turns, tier, allow_unsandboxed_local_smoke)
        except Exception as exc:
            return {
                "status": "fail",
                "resolved": False,
                "clean": False,
                "error": f"{type(exc).__name__}: {exc}",
                "turns": turns,
                "tier": tier,
                "harness": harness,
                "diff": working_diff(repo, pristine),
            }
        if tier == "B" and not turns[-1].get("patch_applied"):
            result.update(resolved=False, clean=False, status="fail")
        return {
            **result,
            "turns": turns,
            "tier": tier,
            "harness": harness,
            "context_edits": run_meta.get("context_edits", 0),
        }
