"""Deterministic, dependency-free contamination fingerprints (not Python hash())."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping


def _sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def repo_commit(repo: str, commit: str) -> str:
    return _sha(repo.rstrip("/").removesuffix(".git") + "\0" + commit.lower())


def normalize_diff(diff: str) -> str:
    """Ignore patch coordinates, index hashes and whitespace, not edit direction."""
    return "\n".join(
        re.sub(r"\s+", " ", line).strip()
        for line in diff.replace("\r\n", "\n").splitlines()
        if line and not line.startswith(("index ", "@@", "diff --git", "--- ", "+++ "))
    )


def diff_sha256(diff: str) -> str:
    return _sha(normalize_diff(diff))


def minhash_band(diff: str) -> list[str]:
    """128 affine permutations over token 5-shingles, sixteen indexed 8-row bands."""
    tokens = re.findall(r"[A-Za-z_$][\w$]*|\d+|[^\s]", normalize_diff(diff))
    shingles = {
        int.from_bytes(hashlib.sha256(" ".join(tokens[i:i + 5]).encode()).digest()[:8], "big")
        for i in range(max(1, len(tokens) - 4))
    }
    prime = (1 << 89) - 1
    signature = []
    for i in range(128):
        seed = hashlib.sha256(f"dripsquirtle-minhash-{i}".encode()).digest()
        a, b = int.from_bytes(seed[:8], "big") + 1, int.from_bytes(seed[8:16], "big")
        signature.append(min((a * x + b) % prime for x in shingles))
    return [f"{i:02d}:" + _sha(",".join(map(str, signature[i * 8:(i + 1) * 8]))) for i in range(16)]


def path_symbol(files: Mapping[str, str]) -> list[str]:
    """Repo-independent exported symbols, qualified by normalized file content."""
    result = set()
    for path, source in sorted(files.items()):
        if not re.search(r"\.[cm]?[jt]sx?$", path):
            continue
        source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
        names = re.findall(
            r"\bexport\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?"
            r"(?:abstract\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([\w$]+)",
            source,
        )
        for exports in re.findall(r"\bexport\s+(?:type\s+)?\{([^}]+)\}", source):
            names.extend(part.strip().split()[-1] for part in exports.split(",") if part.strip())
        names.extend(re.findall(r"\b(?:module\.)?exports\.([\w$]+)\s*=", source))
        if re.search(r"\bexport\s+default\b", source):
            names.append("default")
        content = _sha("\0".join(re.findall(r"[\w$]+|[^\s]", source)))
        for name in names:
            result.add(_sha(f"{path.removeprefix('./')}\0{name}\0{content}"))
    return sorted(result)


def fingerprints(repo: str, commit: str, diff: str, files: Mapping[str, str] | None = None) -> list[tuple[str, str]]:
    return [
        ("repo_commit", repo_commit(repo, commit)),
        ("diff_sha256", diff_sha256(diff)),
        *(("minhash_band", value) for value in minhash_band(diff)),
        *(("path_symbol", value) for value in path_symbol(files or {})),
    ]
