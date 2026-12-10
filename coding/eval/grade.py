"""Shared verifier: pristine snapshots own diffs, protected files and ignore rules."""

from __future__ import annotations

import collections
import fnmatch
import functools
import json
import os
import re
import secrets
import shlex
import shutil
import signal
import subprocess
import tempfile
from pathlib import Path


@functools.lru_cache(maxsize=1)
def _node_prefix() -> Path | None:
    """The host Node toolchain (e.g. ~/.local/opt/node-v24) when it lives outside the system /usr mount."""
    node = shutil.which("node")
    prefix = Path(node).resolve().parent.parent if node else None
    return prefix if prefix and not prefix.is_relative_to("/usr") else None


_SYSTEM_MOUNTS = ("/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/alternatives", "/etc/ld.so.cache")


@functools.lru_cache(maxsize=1)
def _pnpm() -> Path | None:
    """The host pnpm launcher (a corepack shim in ~/.local/bin on DripPC) when no sandbox mount already holds it."""
    pnpm = shutil.which("pnpm")
    mounted = (*_SYSTEM_MOUNTS, *([_node_prefix()] if _node_prefix() else []))
    return Path(pnpm) if pnpm and not any(Path(pnpm).parent.is_relative_to(root) for root in mounted) else None


@functools.lru_cache(maxsize=1)
def _corepack_home() -> Path | None:
    """Corepack's download cache, mounted read-only for offline pnpm."""
    cache = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    home = Path(os.environ.get("COREPACK_HOME") or Path(cache) / "node" / "corepack")
    return home if home.is_dir() else None


def process_env(home: Path) -> dict[str, str]:
    """Allowlist, not a secret-name denylist; provider credentials stay in Python."""
    path = os.environ.get("PATH", os.defpath)
    # The sandbox mounts only these toolchains, so name them before host-only PATH entries.
    for tool_bin in ([_pnpm().parent] if _pnpm() else []) + ([_node_prefix() / "bin"] if _node_prefix() else []):
        path = f"{tool_bin}:{path}"
    env = {"PATH": path, "HOME": str(home), "TMPDIR": str(home),
           "LANG": "C.UTF-8", "NODE_ENV": "test",
           "NODE_DISABLE_COMPILE_CACHE": "1"}  # tsc must not write binary caches into the submitted diff.
    if _corepack_home():
        env["COREPACK_HOME"] = str(_corepack_home())
    return env


def _run(repo: Path, args: list[str] | str, timeout: float = 120, *,
         input: str | None = None, home: Path | None = None) -> dict:
    process = subprocess.Popen(
        args, cwd=repo, shell=isinstance(args, str), text=True, errors="replace", env=process_env(home or repo),
        stdin=subprocess.DEVNULL if input is None else subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True,
    )
    try:
        output, _ = process.communicate(input, timeout=timeout)
        return {"returncode": process.returncode, "output": output, "timeout": False}
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        output, _ = process.communicate()
        return {"returncode": -1, "output": output, "timeout": True}


def _sandbox_args(executable: str) -> list[str]:
    args = [executable, "--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
            "--die-with-parent", "--new-session", "--cap-drop", "ALL"]
    toolchain = [str(path) for path in (_node_prefix(), _corepack_home()) if path]
    for path in (*_SYSTEM_MOUNTS, *toolchain):
        if Path(path).exists():
            args += ["--ro-bind", path, path]
    pnpm = _pnpm()
    if pnpm:  # Only the launcher, never its neighbours in ~/.local/bin; a shim's target is in a mounted toolchain.
        args += ["--symlink", str(pnpm.resolve()), str(pnpm)] if pnpm.is_symlink() else ["--ro-bind", str(pnpm), str(pnpm)]
    return args + ["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]


def sandboxed() -> bool:
    """Whether `command` runs in bubblewrap, where `binds` mount at their sandbox paths."""
    return _bubblewrap() is not None


@functools.lru_cache(maxsize=1)
def _bubblewrap() -> str | None:
    executable = shutil.which("bwrap")
    # Installed but namespace-blocked (e.g. restricted containers) is not usable.
    if executable and _run(Path("/"), _sandbox_args(executable) + ["--", "/bin/true"])["returncode"] == 0:
        return executable
    return None


def command(repo: Path, args: list[str] | str, timeout: float = 120, *,
            allow_unsandboxed_local_smoke: bool = False, input: str | None = None,
            ro_binds: tuple[Path | str, ...] = (), binds: tuple[tuple[Path, str], ...] = ()) -> dict:
    """Run in bubblewrap with only `repo` writable; `ro_binds` adds read-only trusted inputs (harness, browser).

    `binds` mounts extra writable host directories at sandbox paths (FreeHand's context outside the repo).
    """
    repo = repo.resolve()
    executable = _bubblewrap()
    if not executable and not allow_unsandboxed_local_smoke:
        raise RuntimeError("bubblewrap unavailable/unusable; explicit --allow-unsandboxed-local-smoke required")
    try:
        # Keep tool state and scratch files out of the source tree being audited.
        if executable:
            argv = ["/bin/sh", "-c", args] if isinstance(args, str) else list(args)
            extra = [arg for path in map(str, ro_binds) for arg in ("--ro-bind", path, path)]
            extra += [arg for host, target in binds for arg in ("--bind", str(host), target)]
            return _run(repo, _sandbox_args(executable) + extra + [
                "--dir", str(repo.parent), "--bind", str(repo), str(repo), "--chdir", str(repo), "--", *argv,
            ], timeout, input=input, home=Path("/tmp"))
        with tempfile.TemporaryDirectory(prefix="squirtle-home-") as scratch:
            return _run(repo, args, timeout, input=input, home=Path(scratch))
    except OSError as exc:
        return {"returncode": 127, "output": f"{type(exc).__name__}: {exc}", "timeout": False}


# Trusted launcher: the nonce is read and deleted before candidate code loads and is printed only after the
# harness module finishes, so an early `process.exit(0)` or a forged summary line can never pass.
_SEALED_NODE = r"""
import { readFileSync, unlinkSync, writeSync } from "node:fs";
import { format } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert";
import strict from "node:assert/strict";
const nonce = readFileSync(".drip-nonce", "utf8");
unlinkSync(".drip-nonce");
const exit = process.exit.bind(process);
console.log = console.info = (...a) => { writeSync(1, format(...a) + "\n"); };
console.error = console.warn = (...a) => { writeSync(2, format(...a) + "\n"); };
for (const key of ["exit", "hrtime"]) {
  Object.defineProperty(process, key, { value: process[key], writable: false, configurable: false });
}
for (const value of [assert, strict, console, JSON, Math, Reflect, process.hrtime,
                     Array.prototype, Number.prototype, String.prototype, BigInt.prototype]) Object.freeze(value);
const script = process.argv[2];
process.argv.splice(1, 1);
try {
  await import(pathToFileURL(resolve(script)).href);
} catch (error) {
  writeSync(2, format(error) + "\n");
  exit(1);
}
writeSync(1, `\n${nonce}\n`);
exit(0);
"""


def sealed_node(repo: Path, script: str, args: tuple[str, ...] | list[str] = (), *,
                node_flags: tuple[str, ...] | list[str] = (), timeout: float = 120,
                allow_unsandboxed_local_smoke: bool = False) -> dict:
    """Run a trusted harness module in the sandbox; `completed` proves it ran to its last line."""
    nonce = secrets.token_hex(16)
    (repo / ".drip-nonce").write_text(nonce, encoding="utf-8")
    (repo / ".drip-sealed.mjs").write_text(_SEALED_NODE, encoding="utf-8")
    try:
        result = command(repo, ["node", "--no-warnings", *node_flags, ".drip-sealed.mjs", script, *args], timeout,
                         allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    finally:
        (repo / ".drip-nonce").unlink(missing_ok=True)
        (repo / ".drip-sealed.mjs").unlink(missing_ok=True)
    lines = result["output"].rstrip("\n").split("\n")
    completed = result["returncode"] == 0 and not result["timeout"] and lines[-1] == nonce
    output = "\n".join(lines[:-1]).rstrip("\n") if completed else result["output"].replace(nonce, "")
    return {**result, "output": output, "completed": completed}


def node_test_counts(output: str) -> tuple[int, int]:
    """(pass, fail) from the runner's own final TAP summary; child output is prefixed, so it cannot forge it."""
    passed = re.findall(r"(?m)^# pass (\d+)$", output)
    failed = re.findall(r"(?m)^# fail (\d+)$", output)
    return (int(passed[-1]) if passed else 0), (int(failed[-1]) if failed else 1)


def _lex_ts(source: str) -> tuple[str, str]:
    """(code, comments): string/template text and comments blanked from code; comments kept alone; lines kept."""
    code, notes = list(source), [ch if ch == "\n" else " " for ch in source]
    i, n, depth, templates = 0, len(source), 0, []

    def blank(start: int, end: int) -> None:
        for k in range(start, end):
            if code[k] != "\n":
                code[k] = " "

    while i < n:
        ch, nxt = source[i], source[i + 1:i + 2]
        if ch == "/" and nxt in ("/", "*"):
            end = source.find("\n", i) if nxt == "/" else source.find("*/", i + 2)
            end = n if end < 0 else end + (0 if nxt == "/" else 2)
            blank(i, end)
            notes[i:end] = source[i:end]
            i = end
        elif ch == "`" or (ch == "}" and templates and depth == templates[-1]):
            if ch == "}":
                templates.pop()
            j = i + 1
            while j < n and source[j] != "`" and not source.startswith("${", j):
                j += 2 if source[j] == "\\" else 1
            if source.startswith("${", j):
                templates.append(depth)
                end = j + 2
            else:
                end = min(j + 1, n)
            blank(i, end)
            i = end
        elif ch in ("'", '"'):
            j = i + 1
            while j < n and source[j] not in (ch, "\n"):
                j += 2 if source[j] == "\\" else 1
            end = min(j + 1, n)
            blank(i, end)
            i = end
        else:
            depth += {"{": 1, "}": -1}.get(ch, 0)
            i += 1
    return "".join(code), "".join(notes)


_TS_DIRECTIVE = re.compile(r"@ts-(?:ignore|expect-error|nocheck)\b|\beslint-disable\b")
_MODULE_RENAMES = re.compile(r"\b(?:import|export)\s+(?:type\s+)?\{[^{}]*\}|\b(?:import|export)\s+\*\s+as\s+[\w$]+")
_TS_ANY = re.compile(r"(?<![\w$.])any(?![\w$])")
_TS_CAST = re.compile(r"\bas\s+(?!const\b)[\w$({\[]")


def type_escapes(source: str, *, casts: bool = False) -> list[tuple[str, int]]:
    """Lexer-aware type escapes as (kind, line): directives in comments, `any` and optional `as` casts in code."""
    code, notes = _lex_ts(source)
    code = _MODULE_RENAMES.sub(lambda m: re.sub(r"[^\n]", " ", m[0]), code)
    checks = [("ts_directive", _TS_DIRECTIVE, notes), ("explicit_any", _TS_ANY, code)]
    if casts:
        checks.append(("non_const_cast", _TS_CAST, code))
    return sorted((kind, text.count("\n", 0, m.start()) + 1)
                  for kind, pattern, text in checks for m in pattern.finditer(text))


def introduced_type_escapes(new: str, old: str = "") -> list[str]:
    """Escape kinds (`any`, directives, non-`as const` casts) the new source adds beyond the old one."""
    added = (collections.Counter(kind for kind, _ in type_escapes(new, casts=True))
             - collections.Counter(kind for kind, _ in type_escapes(old, casts=True)))
    return sorted(added.elements())


_TS_PATH = re.compile(r"\.[cm]?[jt]sx?$")


def git(repo: Path, *args: str) -> str:
    """Trusted setup only. Never use a model-writable Git directory for grading."""
    result = _run(repo, ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.excludesFile=/dev/null", *args])
    if result["returncode"]:
        raise RuntimeError(f"git {args[0]} failed: {result['output']}")
    return result["output"]


def _paths(root: Path) -> set[str]:
    paths = set()
    for directory, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [name for name in dirs if name not in (".git", "node_modules")]
        for name in files + [name for name in dirs if (Path(directory) / name).is_symlink()]:
            if name not in (".git", "node_modules"):
                paths.add(str((Path(directory) / name).relative_to(root)))
    return paths


def _state(path: Path, root: Path | None = None):
    if root is not None:
        for parent in reversed(path.relative_to(root).parents):
            if (root / parent).is_symlink():
                return ("linked_parent",)
    if path.is_symlink():
        return ("link", os.readlink(path))
    if path.is_file():
        return ("file", path.read_bytes(), path.stat().st_mode & 0o111)
    return None


def _remove(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def _copy(source: Path, target: Path, root: Path, *, tree: bool = False) -> None:
    if not source.is_symlink() and not (source.is_dir() if tree else source.is_file()):
        return
    # Never traverse a model-created symlink while restoring trusted fixtures.
    for parent in reversed(target.relative_to(root).parents):
        folder = root / parent
        if folder.is_symlink() or (folder.exists() and not folder.is_dir()):
            _remove(folder)
        folder.mkdir(exist_ok=True)
    _remove(target)
    if source.is_symlink():
        target.symlink_to(os.readlink(source))
    elif tree:
        shutil.copytree(source, target, symlinks=True)
    else:
        shutil.copy2(source, target)


class Snapshot:
    """Pristine archive outside the shell mount, captured before the first model turn."""

    def __init__(self, pristine: Path, repo: Path):
        self.root = pristine
        self.paths = _paths(pristine)
        self.metadata = {name: _state(repo / name) for name in (".git/HEAD", ".git/config", ".git/info/exclude")}
        git(pristine, "init", "-q")  # Only for check-ignore using immutable *base* rules.
        for name in self.metadata:
            _copy(repo / name, pristine / name, pristine)

    def prepare_dependencies(self, repo: Path, timeout: float) -> None:
        if not (self.root / "pnpm-lock.yaml").is_file():
            return
        # Only the archived manifest, lockfile and workspace are inputs to this online step.
        result = _run(self.root, ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile",
                                  "--config.extend-node-path=false", "--store-dir",
                                  str(self.root.parent / "pnpm-store")], timeout, home=self.root.parent)
        if result["timeout"] or result["returncode"]:
            raise RuntimeError("frozen pnpm install timed out" if result["timeout"] else
                               f"frozen pnpm install exited {result['returncode']}")
        self.copy_dependencies(repo)

    def copy_dependencies(self, repo: Path) -> None:
        for manifest in self.paths:
            if Path(manifest).name == "package.json":
                modules = Path(manifest).with_name("node_modules")
                source = self.root / modules
                if source.is_dir():
                    _copy(source, repo / modules, repo, tree=True)

    def current_paths(self, repo: Path) -> set[str]:
        paths = _paths(repo)
        if not paths:
            return paths
        ignored = subprocess.run(
            ["git", "-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "-z", "--stdin"],
            cwd=self.root, input="\0".join(sorted(paths)) + "\0", text=True, capture_output=True,
            env=process_env(self.root), check=False,
        )
        if ignored.returncode not in (0, 1):
            raise RuntimeError("pristine ignore evaluation failed")
        return paths - {name for name in ignored.stdout.split("\0")
                        if name not in self.paths and not is_protected(name)}

    def submission_paths(self, repo: Path, paths: set[str]) -> set[str]:
        # Only symlinks from the trusted archive may enter the diff or grading tree.
        return {name for name in paths if not (repo / name).is_symlink()
                or (name in self.paths and _state(repo / name) == _state(self.root / name))}

    def changes(self, repo: Path) -> set[str]:
        return {name for name in self.paths | self.current_paths(repo)
                if _state(self.root / name) != _state(repo / name, repo)}

    def diff(self, repo: Path) -> str:
        # Neither the worktree's Git config nor ignore/attributes files enter this Git invocation.
        with tempfile.TemporaryDirectory(prefix="squirtle-diff-") as name:
            root = Path(name)
            submitted = self.submission_paths(repo, self.current_paths(repo))
            for label, source, paths in (("a", self.root, self.paths), ("b", repo, submitted)):
                (root / label).mkdir()
                for path in sorted(paths):
                    _copy(source / path, root / label / path, root / label)
            result = _run(root, ["git", "diff", "--no-index", "--binary", "--no-ext-diff", "--no-textconv",
                                 "--text", "--", "a", "b"])
            if result["returncode"] not in (0, 1):
                raise RuntimeError("snapshot diff failed: " + result["output"])
            return re.sub(r"(?m)^(diff --git |--- |\+\+\+ )(.+)$",
                          lambda m: m[1] + re.sub(r"\b([ab])/[ab]/", r"\1/", m[2]),
                          result["output"])


def working_diff(repo: Path, pristine: Snapshot) -> str:
    return pristine.diff(repo)


def is_test(path: str) -> bool:
    return bool(re.search(r"(^|/)(__tests__|tests?|testkit|specs?)/|(?:^|[./_-])(test|spec)\.[^/]+$", path, re.I))


def is_protected(path: str) -> bool:
    name = Path(path).name
    return (is_test(path) or path.startswith("style/")
            or name in {"package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock",
                        "pnpm-workspace.yaml", "pnpm-workspace.yml", ".npmrc", ".gitignore", ".gitattributes",
                        ".oxlintignore", ".oxfmtignore", ".prettierignore", ".eslintignore"}
            or any(fnmatch.fnmatchcase(name, pattern) for pattern in (
                "tsconfig*.json", "jsconfig*.json", "*.config.*", "vitest.workspace.*", ".pnpmfile.*",
                "knip.*", ".knip.*", ".oxfmtrc*", ".oxlintrc*", ".eslintrc*", ".prettierrc*", "biome.json*",
            )) or bool(re.search(r"(?i)(?:setup[._-]?tests?|(?:tests?|jest|vitest)[._-]?setup)", name)))


def _changed_lines(diff: str) -> tuple[str, str, list[str], int]:
    added, removed, paths, loc = [], [], [], 0
    for line in diff.splitlines():
        if line.startswith(("+++ b/", "--- a/")):
            paths.append(line[6:])
        elif line.startswith("+") and not line.startswith("+++"):
            added.append(line[1:])
            loc += 1
        elif line.startswith("-") and not line.startswith("---"):
            removed.append(line[1:])
            loc += 1
    return "\n".join(added), "\n".join(removed), paths, loc


def _added_type_escapes(diff: str, source_files: dict[str, str] | None = None) -> dict[str, list[tuple[str, int]]]:
    """Lex postimages before selecting additions: diff hunks can start inside a SQL template."""
    added: dict[str, set[int]] = collections.defaultdict(set)
    context: dict[str, dict[int, str]] = collections.defaultdict(dict)
    path, number = "", 1
    for line in diff.splitlines():
        if line.startswith("+++ "):
            path = line[6:] if line.startswith("+++ b/") else ""
            number = 1
        elif line.startswith("@@ "):
            match = re.match(r"@@ -\d+(?:,\d+)? \+(\d+)", line)
            if match:
                number = int(match[1])
        elif line.startswith("+"):
            added[path].add(number)
            context[path][number] = line[1:]
            number += 1
        elif line.startswith(" "):
            context[path][number] = line[1:]
            number += 1
    result = {}
    for path, numbers in added.items():
        if not _TS_PATH.search(path):
            continue
        source = (source_files or {}).get(path)
        if source is None:
            lines = context[path]
            source = "\n".join(lines.get(i, "") for i in range(1, max(lines) + 1))
        result[path] = [(kind, line) for kind, line in type_escapes(source, casts=True) if line in numbers]
    return result


def shell_facts(text: str) -> tuple[set[str], bool]:
    """Recognize command heads, never quoted mentions such as `echo 'text; tsc; text'`."""
    inspected, verified = set(), False
    lexer = shlex.shlex(text, posix=True, punctuation_chars=";&|\n")
    lexer.whitespace, lexer.whitespace_split = " \t\r", True
    parts = [[]]
    try:
        for word in lexer:
            if word and all(char in ";&|\n" for char in word):
                parts.append([])
            else:
                parts[-1].append(word)
    except ValueError:
        return inspected, verified
    for words in parts:
        if not words:
            continue
        head = Path(words[0]).name
        if head == "cat":
            inspected.update(word for word in words[1:] if not word.startswith("-"))
        if head in ("grep", "rg"):
            positional = [word for word in words[1:] if not word.startswith("-")]
            inspected.update(positional[1:])
        if head in ("tsc", "vitest", "jest", "pytest", "eslint"):
            verified = True
        if head in ("pnpm", "npm", "yarn", "bun"):
            tail = words[1:]
            if tail[:1] in (["run"], ["exec"]):
                tail = tail[1:]
            verified |= bool(tail and tail[0] in ("test", "check", "typecheck", "lint", "tsc", "vitest", "jest"))
    return inspected, verified


def facts_first_tool_discipline(trajectory: list[dict]) -> dict:
    events = [event for turn in trajectory for event in turn.get("tools", [])]
    edits = [i for i, event in enumerate(events) if (event["name"] == "edit" and event.get("ok", False))
             or (event["name"] == "shell" and event.get("mutates", False))]
    if not edits:
        return {"inspected_before_edit": False, "verified_after_edit": False, "passed": False}

    def arguments(event):
        value = event.get("arguments", {})
        try:
            value = json.loads(value) if isinstance(value, str) else value
            return value if isinstance(value, dict) else {}
        except ValueError:
            return {}

    edited_paths = {arguments(events[i]).get("path") for i in edits}
    edited_paths.update(path for i in edits for path in events[i].get("changed_paths", []))
    inspected_paths = set()
    for event in events[:edits[0]]:
        if not event.get("ok", False):
            continue
        if event["name"] == "read" and arguments(event).get("path"):
            inspected_paths.add(arguments(event)["path"])
        elif event["name"] in ("grep", "shell"):
            if event["name"] == "shell":
                inspected_paths.update(shell_facts(arguments(event).get("command", ""))[0])
            inspected_paths.update(line.split(":", 1)[0] for line in event.get("output", "").splitlines()
                                   if re.match(r".+:\d+:", line))
    neighbours = inspected_paths - edited_paths
    inspected = bool(neighbours) and bool(edited_paths - {None})
    verified = any(event["name"] == "shell" and event.get("verification", False) and event.get("ok", False)
                   for event in events[edits[-1] + 1:])
    return {"inspected_before_edit": inspected, "inspected_neighbours": sorted(neighbours),
            "verified_after_edit": verified, "passed": inspected and verified}


def drip_checks(
    diff: str, *, gold_diff_loc: int | None = None, tsc_new_errors: int = 0,
    allow_caps: bool = False, authorized_test_paths: tuple[str, ...] = (), trajectory: list[dict] | None = None,
    source_files: dict[str, str] | None = None,
) -> dict:
    added, _, paths, loc = _changed_lines(diff)
    flags, hard = [], []
    if any(_added_type_escapes(diff, source_files).values()):
        hard.append("no_type_escape")
    if (any(is_test(path) and path not in authorized_test_paths for path in paths)
            or re.search(r"\b(?:it|test|describe)\s*\.\s*(?:skip|only)\b", added)):
        hard.append("no_test_tampering")
    if tsc_new_errors:
        hard.append("strict_tsc_clean")
    empty_body = r"\{\s*(?:(?://[^\n]*\n|/\*.*?\*/)\s*)*(?:return\s+(?:null|undefined|\[\s*\])\s*;?\s*)?\}"
    if re.search(r"\bcatch\s*(?:\([^)]*\))?\s*" + empty_body, added, re.S) or re.search(
        r"\.catch\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*" + empty_body, added, re.S
    ):
        flags.append("no_silent_swallow")
    ratio = loc / gold_diff_loc if gold_diff_loc else None
    if ratio is not None and ratio > 2:
        flags.append("diff_bloat")
    if re.search(r"\bconsole\.log\s*\(", added):
        flags.append("debug_console_log")
    if not allow_caps and re.search(r"\.slice\s*\(\s*0\s*,\s*\d+\s*\)|\bLIMIT\s+\d+\b", added, re.I):
        flags.append("no_arbitrary_caps")
    discipline = facts_first_tool_discipline(trajectory or []) if trajectory is not None else None
    return {"hard_flags": hard, "lint_flags": hard + flags, "lint_penalty": len(hard) + len(flags) * 0.1,
            "diff_loc": loc, "diff_ratio": ratio, "facts_first_tool_discipline": discipline}


def diagnostics(result: dict) -> collections.Counter:
    return collections.Counter(re.sub(r"\(\d+,\d+\)", "", line).strip()
                               for line in result["output"].splitlines() if re.search(r"\berror TS\d+:", line))


def grade(
    repo: str | Path, *, pristine: Snapshot, test_command: list[str] | str,
    tsc_command: list[str] | str = ("tsc", "--noEmit", "--pretty", "false"),
    baseline_tsc: dict, gold_diff_loc: int | None = None,
    allow_caps: bool = False, authorized_test_paths: tuple[str, ...] = (),
    authorized_protected_paths: tuple[str, ...] = (), trajectory: list[dict] | None = None,
    timeout: float = 120, allow_unsandboxed_local_smoke: bool = False,
) -> dict:
    repo = Path(repo)
    diff = working_diff(repo, pristine)
    protected = {name for name in pristine.changes(repo) if is_protected(name)
                 and name not in authorized_protected_paths and name not in authorized_test_paths}
    metadata_changed = [name for name, state in pristine.metadata.items() if _state(repo / name, repo) != state]
    # Materialize only audited paths. Ignored artifacts and agent Git metadata never reach the verifier.
    with tempfile.TemporaryDirectory(prefix="squirtle-grade-") as directory:
        clean = Path(directory)
        restored = protected & pristine.paths
        submitted = pristine.submission_paths(repo, pristine.current_paths(repo) - protected)
        for name in sorted(submitted):
            if not any(str(parent) in restored for parent in Path(name).parents):
                _copy(repo / name, clean / name, clean)
        for name in sorted(restored):
            _copy(pristine.root / name, clean / name, clean)
        pristine.copy_dependencies(clean)
        tsc = command(clean, tsc_command, timeout, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
        tests = command(clean, test_command, timeout, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    new_errors = sum((diagnostics(tsc) - diagnostics(baseline_tsc)).values())
    checks = drip_checks(diff, gold_diff_loc=gold_diff_loc, tsc_new_errors=new_errors, allow_caps=allow_caps,
                         authorized_test_paths=authorized_test_paths, trajectory=trajectory,
                         source_files={name: (repo / name).read_text(encoding="utf-8", errors="replace")
                                       for name in set(_changed_lines(diff)[2])
                                       if _TS_PATH.search(name)
                                       and (state := _state(repo / name, repo)) and state[0] == "file"})
    if protected or metadata_changed:
        flag = "protected_file_tampering"
        checks["hard_flags"].append(flag)
        checks["lint_flags"].append(flag)
        checks["lint_penalty"] += 1
    # Only pre-model setup/provider failures are infrastructure failures. Post-model failures count.
    compiler_ok = not tsc["timeout"] and (tsc["returncode"] == 0 or bool(diagnostics(tsc)))
    resolved = compiler_ok and not tests["timeout"] and tests["returncode"] == 0 and new_errors == 0 and not metadata_changed
    return {**checks, "resolved": resolved, "clean": resolved and not checks["hard_flags"],
            "protected_paths": sorted(protected | set(metadata_changed)), "tsc_new_errors": new_errors,
            "tsc": tsc, "baseline_tsc": baseline_tsc, "tests": tests,
            "status": "pass" if resolved else "fail", "diff": diff}
