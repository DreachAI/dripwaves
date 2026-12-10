"""History-free tasks; the shell sees only system tools and its writable workdir."""

from __future__ import annotations

import io
import json
import re
import shutil
import subprocess
import tarfile
import tempfile
from concurrent.futures import CancelledError
from contextlib import contextmanager
from pathlib import Path

from .grade import Snapshot, command, diagnostics, git, grade, process_env, shell_facts, working_diff
from .providers import InfraError, ModelLimitError, Provider


SYSTEM = (
    "Solve the TypeScript task with a minimal, type-safe change. Inspect callers and neighbours first. "
    "Do not edit tests or suppress compiler diagnostics. Verify the final change. "
    "Use only the supplied repository; its Git history contains no solution."
)


def _tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "properties": properties, "required": required, "additionalProperties": False,
    }}}


TOOLS = [
    _tool("read", "Read a repository file.", {"path": {"type": "string"}}, ["path"]),
    _tool("grep", "Search repository files with a regular expression.", {
        "pattern": {"type": "string"}, "glob": {"type": "string"}}, ["pattern"]),
    _tool("glob", "Find repository file paths.", {"pattern": {"type": "string"}}, ["pattern"]),
    _tool("edit", "Write a full file, or replace an exact old string with new.", {
        "path": {"type": "string"}, "content": {"type": "string"},
        "old": {"type": "string"}, "new": {"type": "string"}}, ["path"]),
    _tool("shell", "Run a command in the isolated task repository.", {
        "command": {"type": "string"}}, ["command"]),
]


def safe_path(repo: Path, name: str) -> Path:
    relative = Path(name)
    target = (repo / relative).resolve()
    if (relative.is_absolute() or ".git" in relative.parts or not target.is_relative_to(repo.resolve())
            or ".git" in target.relative_to(repo.resolve()).parts):
        raise ValueError("path escapes repository or accesses Git metadata")
    return target


@contextmanager
def isolated_repo(source: str | Path, base_sha: str, *, timeout: float = 120):
    source = Path(source).resolve()
    try:
        archive = subprocess.run(["git", "archive", base_sha], cwd=source, capture_output=True, check=True,
                                 env=process_env(source)).stdout
    except Exception as exc:
        raise InfraError(f"baseline archive setup: {exc}") from exc
    with tempfile.TemporaryDirectory(prefix="squirtle-task-") as directory:
        try:
            root = Path(directory)
            pristine, repo = root / "base", root / "work"
            pristine.mkdir()
            with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
                tar.extractall(pristine, members=(m for m in tar if "node_modules" not in Path(m.name).parts),
                               filter="data")
            shutil.copytree(pristine, repo, symlinks=True)
            # An archive carries no .git. Reinitialize only an ephemeral task repository.
            git(repo, "init", "-q")
            git(repo, "-c", "user.name=DripSquirtle", "-c", "user.email=eval@invalid", "add", "-f", "-A")
            git(repo, "-c", "user.name=DripSquirtle", "-c", "user.email=eval@invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "Task base", "--allow-empty")
            snapshot = Snapshot(pristine, repo)
            snapshot.prepare_dependencies(repo, timeout)
        except Exception as exc:
            raise InfraError(f"baseline repository setup: {exc}") from exc
        yield repo, snapshot


def _files(repo: Path, pattern: str = "**/*") -> list[Path]:
    if Path(pattern).is_absolute() or ".." in Path(pattern).parts or ".git" in Path(pattern).parts:
        raise ValueError("glob escapes repository or accesses Git metadata")
    paths = []
    for path in sorted(repo.glob(pattern)):
        relative = path.relative_to(repo)
        if ".git" in relative.parts or "node_modules" in relative.parts:
            continue
        # Reject, rather than silently follow, symlinks outside the workdir.
        safe_path(repo, str(relative))
        if path.is_file():
            paths.append(path)
    return paths


def execute_tool(repo: Path, name: str, args: dict, timeout: float, pristine: Snapshot, *,
                 allow_unsandboxed_local_smoke: bool = False) -> dict:
    if name == "read":
        return {"output": safe_path(repo, args["path"]).read_text(), "ok": True}
    if name == "glob":
        return {"output": "\n".join(str(path.relative_to(repo)) for path in _files(repo, args["pattern"])), "ok": True}
    if name == "grep":
        regex = re.compile(args["pattern"])
        matches = []
        for path in _files(repo, args.get("glob", "**/*")):
            try:
                lines = path.read_text().splitlines()
            except UnicodeError:
                continue
            matches.extend(f"{path.relative_to(repo)}:{i}:{line}" for i, line in enumerate(lines, 1) if regex.search(line))
        return {"output": "\n".join(matches), "ok": True}
    if name == "edit":
        path = safe_path(repo, args["path"])
        if "content" in args:
            content = args["content"]
        else:
            original = path.read_text()
            if not args.get("old") or original.count(args["old"]) != 1:
                raise ValueError("old must occur exactly once")
            content = original.replace(args["old"], args["new"], 1)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return {"output": "written", "ok": True, "mutates": True}
    if name == "shell":
        before = working_diff(repo, pristine)
        result = command(repo, args["command"], timeout,
                         allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
        mutates = working_diff(repo, pristine) != before
        return {**result, "ok": result["returncode"] == 0, "mutates": mutates,
                "changed_paths": sorted(pristine.changes(repo)) if mutates else [],
                "verification": shell_facts(args["command"])[1]}
    raise ValueError(f"unknown tool: {name}")


def apply_response(repo: Path, response: str) -> None:
    """Accept a binary/unified Git patch or fenced complete files with explicit paths."""
    patches = re.findall(r"```(?:diff|patch)\s*\n(.*?)```", response, re.S)
    if patches or response.lstrip().startswith(("diff --git ", "--- ")):
        patch = "\n".join(patches) if patches else response.lstrip("\r\n")
        if not patch.endswith("\n"):
            patch += "\n"
        # --check avoids applying half a malformed response. git apply rejects path traversal.
        for args in (["git", "apply", "--check", "--binary", "-"],
                     ["git", "apply", "--binary", "-"]):
            result = subprocess.run(args, cwd=repo, input=patch, text=True, capture_output=True, env=process_env(repo))
            if result.returncode:
                raise ValueError(result.stderr.strip())
        return
    blocks = re.findall(r"```(?:[\w.+-]+)?[ \t]+(?:path=)?([^\s`]+)[ \t]*\n(.*?)```", response, re.S)
    if not blocks:
        raise ValueError("Expected a unified diff or ```typescript path=relative/file.ts fenced full file")
    writes = [(safe_path(repo, name), content) for name, content in blocks]
    for path, content in writes:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)


def _grade(repo: Path, pristine: Snapshot, meta: dict, baseline: dict, turns: list[dict], tier: str,
           allow_unsandboxed_local_smoke: bool) -> dict:
    return grade(
        repo, pristine=pristine, test_command=meta["test_command"],
        tsc_command=meta.get("tsc_command", ["tsc", "--noEmit", "--pretty", "false"]),
        baseline_tsc=baseline, gold_diff_loc=meta.get("gold_diff_loc"), allow_caps=meta.get("allow_caps", False),
        authorized_test_paths=tuple(meta.get("authorized_test_paths", [])),
        authorized_protected_paths=tuple(meta.get("authorized_protected_paths", [])),
        trajectory=turns if tier == "A" else None, timeout=meta.get("timeout", 120),
        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
    )


def run_task(task: dict, provider: Provider, *, allow_unsandboxed_local_smoke: bool = False) -> dict:
    meta, tier = task["metadata"], task["tier"]
    if "test_command" not in meta:
        raise ValueError("task metadata requires a trusted test_command")
    turns = []
    with isolated_repo(meta["repo_path"], task["base_sha"], timeout=meta.get("timeout", 120)) as (repo, pristine):
        def complete(messages, tools=None):
            try:
                response = provider.complete(messages, tools)
                turn = {**response.to_dict(), "tools": []}
                turns.append(turn)
                if response.finish_reason in ("length", "max_tokens", "model_context_window_exceeded"):
                    raise ModelLimitError("provider generation limit reached")
                return response, turn
            except CancelledError:
                raise
            except Exception as exc:
                exc.turns, exc.diff = turns, working_diff(repo, pristine)
                raise
        try:
            baseline = command(repo, meta.get("tsc_command", ["tsc", "--noEmit", "--pretty", "false"]),
                               meta.get("timeout", 120), allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
            if baseline["timeout"] or (baseline["returncode"] and not diagnostics(baseline)):
                raise RuntimeError("baseline compiler setup failed")
        except Exception as exc:
            raise InfraError(f"baseline setup: {exc}") from exc
        if tier == "A":
            messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": task["prompt"]}]
            while True:
                response, turn = complete(messages, TOOLS)
                messages.append({"role": "assistant", "content": response.content, "tool_calls": response.tool_calls,
                                 **({"thinking_blocks": response.thinking_blocks} if response.thinking_blocks else {}),
                                 **({"reasoning_content": response.reasoning} if response.reasoning else {})})
                if not response.tool_calls:
                    break
                for call in response.tool_calls:
                    name, raw_args = "", ""
                    try:
                        name, raw_args = call["function"]["name"], call["function"]["arguments"]
                        args = json.loads(raw_args)
                        if not isinstance(args, dict):
                            raise TypeError("tool arguments must be a JSON object")
                        output = execute_tool(repo, name, args, meta.get("timeout", 120), pristine,
                                              allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
                    except Exception as exc:
                        error = f"{type(exc).__name__}: {exc}"
                        output = {"ok": False, "error": error, "output": error}
                    turn["tools"].append({"name": name, "arguments": raw_args, **output})
                    messages.append({"role": "tool", "tool_call_id": call.get("id", "") if isinstance(call, dict) else "",
                                     "content": json.dumps(output)})
        elif tier == "B":
            paths = meta.get("context_files") or sorted(pristine.paths)
            packed = "\n\n".join(f"--- {path} ---\n{safe_path(repo, path).read_text()}" for path in paths)
            messages = [
                {"role": "system", "content": SYSTEM + "\nReturn only a unified git diff, or fenced complete files "
                 "formatted ```typescript path=relative/file.ts. Do not use tools."},
                {"role": "user", "content": task["prompt"] + "\n\nRepository:\n" + packed},
            ]
            for attempt in range(2):
                response, turn = complete(messages)
                try:
                    apply_response(repo, response.content)
                    turn["patch_applied"] = True
                    break
                except (ValueError, OSError) as exc:
                    turn["patch_applied"], turn["format_error"] = False, str(exc)
                    if attempt == 0:
                        messages.extend([
                            {"role": "assistant", "content": response.content,
                             **({"thinking_blocks": response.thinking_blocks} if response.thinking_blocks else {}),
                             **({"reasoning_content": response.reasoning} if response.reasoning else {})},
                            {"role": "user", "content": f"Patch could not be applied: {exc}\n"
                             "Repair the format once. Return a valid unified diff or fenced complete files with paths."},
                        ])
        else:
            raise ValueError(f"unknown tier {tier}")
        try:
            result = _grade(repo, pristine, meta, baseline, turns, tier, allow_unsandboxed_local_smoke)
        except Exception as exc:
            return {"status": "fail", "resolved": False, "clean": False, "error": f"{type(exc).__name__}: {exc}",
                    "turns": turns, "tier": tier, "diff": working_diff(repo, pristine)}
        if tier == "B" and not turns[-1].get("patch_applied"):
            result.update(resolved=False, clean=False, status="fail")
        return {**result, "turns": turns, "tier": tier}
