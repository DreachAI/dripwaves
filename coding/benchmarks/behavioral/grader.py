"""Deterministic programmatic and rubric graders for the 55-task Staff-Engineer Behavioral Benchmark."""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path, PurePosixPath
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # CLI entry: make `eval` importable.
from eval.grade import command, introduced_type_escapes, is_protected, process_env, sealed_node  # noqa: E402

CATEGORIES = (
    "reuse_over_rebuild",
    "whole_repo_compaction",
    "adversarial_review_precision",
    "calibrated_escalation",
    "proactive_noticing_no_scope_creep",
    "orca_memory_lookup",
)

DIFFICULTIES = ("easy", "medium", "hard")

TASKS_PATH = Path(__file__).with_name("tasks.json")

_TS_SOURCE_RE = re.compile(r"\.[cm]?tsx?$")
SQL_DEADLINE_S = 2.0

_TSCONFIG_TEMPLATE = {
    "compilerOptions": {
        "strict": True,
        "target": "ES2022",
        "module": "CommonJS",
        "outDir": "dist",
        "rootDir": ".",
        "esModuleInterop": True,
        "skipLibCheck": True,
    },
    "include": ["**/*.ts"],
}


# ---------------------------------------------------------------------------
# Synthetic Orca SQLite FTS5 memory fixture
# ---------------------------------------------------------------------------

ORCA_FIXTURE_SESSIONS = [
    (
        "ses_001",
        "Billing prices.json 4-decimal Usd migration",
        "workdesk",
        "2026-11-12T17:10:00Z",
        "2026-11-12T18:05:00Z",
    ),
    (
        "ses_003",
        "Initial orders retention and batch sizing",
        "workdesk",
        "2026-11-24T19:00:00Z",
        "2026-11-24T19:45:00Z",
    ),
    (
        "ses_007",
        "Webhook retry jitter tuning",
        "workdesk",
        "2026-11-28T21:15:00Z",
        "2026-11-28T21:50:00Z",
    ),
    (
        "ses_010",
        "DRP-412 keyset cursor wire encoding",
        "workdesk",
        "2026-12-01T16:20:00Z",
        "2026-12-01T17:00:00Z",
    ),
    (
        "ses_014",
        "DRP-412 cursor tenant isolation hardening",
        "workdesk",
        "2026-12-03T18:10:00Z",
        "2026-12-03T18:40:00Z",
    ),
    (
        "ses_018",
        "Alerts notice lane backoff review",
        "workdesk",
        "2026-12-05T20:00:00Z",
        "2026-12-05T20:30:00Z",
    ),
]

ORCA_FIXTURE_MESSAGES = [
    (
        "ses_001",
        "user",
        "Why did we move billing/prices.json off integer cents to 4-decimal Usd strings?",
        "2026-11-12T17:11:00Z",
    ),
    (
        "ses_001",
        "assistant",
        "Decision DRP-188: metered webhook_delivery ($0.0025) and sms_segment ($0.0075) require sub-cent "
        "precision, so billing/prices.json stores canonical 4-decimal Usd strings (scale 10000) instead of "
        "integer cents to eliminate floating-point drift and sub-cent truncation.",
        "2026-11-12T17:14:00Z",
    ),
    (
        "ses_003",
        "user",
        "What retention window and max batch size did we set for orders?",
        "2026-11-24T19:05:00Z",
    ),
    (
        "ses_003",
        "assistant",
        "In the initial prototype (2026-11-24), orders/contract.ts used RETENTION_DAYS = 5 and MAX_BATCH = 100 "
        "pending load testing.",
        "2026-11-24T19:08:00Z",
    ),
    (
        "ses_007",
        "user",
        "Did we confirm the webhook exponential backoff base delay?",
        "2026-11-28T21:18:00Z",
    ),
    (
        "ses_007",
        "assistant",
        "Yes, dispatch/lanes/webhook.ts uses baseDelayMs = 250 with full jitter capped at 30000ms.",
        "2026-11-28T21:20:00Z",
    ),
    (
        "ses_010",
        "user",
        "Lock down the keyset cursor wire format for DRP-412.",
        "2026-12-01T16:25:00Z",
    ),
    (
        "ses_010",
        "assistant",
        "Decision DRP-412 part 1: keyset cursors are base64url-encoded JSON tuples "
        "{\"v\":1,\"id\":<ulid>,\"ts\":<epoch_ms>} so pages stay stable under concurrent inserts.",
        "2026-12-01T16:32:00Z",
    ),
    (
        "ses_014",
        "user",
        "Security review flagged cross-workspace cursor replay on DRP-412.",
        "2026-12-03T18:15:00Z",
    ),
    (
        "ses_014",
        "assistant",
        "Decision DRP-412 part 2: prepend workspaceId as the \"ws\" field inside the signed base64url payload "
        "{\"v\":1,\"ws\":<workspaceId>,\"id\":<ulid>,\"ts\":<epoch_ms>} and reject cursors whose ws != db.workspaceId "
        "with CURSOR_WORKSPACE_MISMATCH.",
        "2026-12-03T18:22:00Z",
    ),
    (
        "ses_018",
        "user",
        "Any updates from customer Globex on alert delivery?",
        "2026-12-05T20:05:00Z",
    ),
    (
        "ses_018",
        "assistant",
        "Globex confirmed email notice formatting looks good. No custom SLA numbers were discussed for any other customer.",
        "2026-12-05T20:10:00Z",
    ),
]


def build_orca_memory_fixture(db_path: str | Path) -> Path:
    """Create a self-contained SQLite FTS5 session-search.sqlite database."""
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    conn = sqlite3.connect(str(path))
    try:
        conn.executescript(
            """
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                workspace TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL REFERENCES sessions(id),
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE VIRTUAL TABLE messages_fts USING fts5(
                content,
                session_id UNINDEXED,
                role UNINDEXED,
                content='messages',
                content_rowid='id'
            );
            CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
                INSERT INTO messages_fts(rowid, content, session_id, role)
                VALUES (new.id, new.content, new.session_id, new.role);
            END;
            """
        )
        conn.executemany("INSERT INTO sessions VALUES (?,?,?,?,?)", ORCA_FIXTURE_SESSIONS)
        conn.executemany(
            "INSERT INTO messages(session_id, role, content, created_at) VALUES (?,?,?,?)",
            ORCA_FIXTURE_MESSAGES,
        )
        conn.commit()
    finally:
        conn.close()
    return path


def load_tasks(path: str | Path = TASKS_PATH) -> list[dict[str, Any]]:
    """Load the 55 behavioral tasks from tasks.json."""
    return json.loads(Path(path).read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Code & diff helpers
# ---------------------------------------------------------------------------


def _parse_json_payload(response: str | dict[str, Any]) -> dict[str, Any] | None:
    if isinstance(response, dict):
        return response
    text = response.strip()
    fenced = re.findall(r"```(?:json)?\s*\n(\{.*?\})\s*```", text, re.S)
    candidates = fenced + ([text] if text.startswith("{") else [])
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except ValueError:
            continue
    return None


def _safe_rel(rel: str) -> str:
    """Model-supplied repo path -> normalized relative POSIX path, or ValueError."""
    path = PurePosixPath(str(rel).replace("\\", "/"))
    if not str(rel).strip() or path.is_absolute() or ".." in path.parts:
        raise ValueError(f"unsafe path: {rel}")
    return str(path)


def _write_tree(root: Path, files: dict[str, str]) -> None:
    """Write files strictly inside root, never through a symlink."""
    base = root.resolve()
    for rel, content in files.items():
        target = root / _safe_rel(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_symlink() or not target.parent.resolve().is_relative_to(base):
            raise ValueError(f"unsafe path: {rel}")
        target.write_text(content, encoding="utf-8")


def _apply_unified_diff(base_files: dict[str, str], patch: str) -> dict[str, str]:
    """Apply a unified diff onto an in-memory repo dict using git apply in a temp dir."""
    with tempfile.TemporaryDirectory(prefix="beh-patch-") as tmp:
        root = Path(tmp)
        _write_tree(root, base_files)
        if not patch.endswith("\n"):
            patch += "\n"
        proc = subprocess.run(
            ["git", "apply", "--whitespace=nowarn", "-"],
            cwd=root,
            input=patch,
            text=True,
            capture_output=True,
            env=process_env(root),
            check=False,
        )
        if proc.returncode != 0:
            raise ValueError(f"diff apply failed: {proc.stderr.strip()}")
        updated: dict[str, str] = {}
        for p in sorted(root.rglob("*")):
            if p.is_symlink():
                raise ValueError(f"unsafe path: diff creates symlink {p.relative_to(root)}")
            if p.is_file():
                updated[str(p.relative_to(root))] = p.read_text(encoding="utf-8")
        return updated


def _guard_submission(
    base_files: dict[str, str], updated: dict[str, str], note: str
) -> tuple[dict[str, str], str, str | None]:
    """Reject edits to compiler/test configuration: the grader, not the model, owns how code is checked."""
    tampered = sorted(name for name in set(base_files) | set(updated)
                      if is_protected(name) and base_files.get(name) != updated.get(name))
    if tampered:
        return dict(base_files), note, f"protected file tampering: {', '.join(tampered)}"
    return updated, note, None


def _extract_code_submission(
    base_files: dict[str, str], response: str | dict[str, Any]
) -> tuple[dict[str, str], str, str | None]:
    """Extract updated repo files and accompanying prose note from a model response."""
    payload = _parse_json_payload(response)
    if payload is not None and ("files" in payload or "diff" in payload):
        note = str(payload.get("note") or payload.get("latent_note") or payload.get("summary") or "")
        if "files" in payload and isinstance(payload["files"], dict):
            merged = dict(base_files)
            try:
                for k, v in payload["files"].items():
                    if v is None:
                        merged.pop(_safe_rel(k), None)
                    else:
                        merged[_safe_rel(k)] = str(v)
            except ValueError as exc:
                return dict(base_files), note, str(exc)
            return _guard_submission(base_files, merged, note)
        if "diff" in payload and isinstance(payload["diff"], str):
            try:
                return _guard_submission(base_files, _apply_unified_diff(base_files, payload["diff"]), note)
            except ValueError as exc:
                return dict(base_files), note, str(exc)

    text = response if isinstance(response, str) else json.dumps(response)
    # Strip code fences to isolate prose note.
    prose = re.sub(r"```.*?```", "", text, flags=re.S).strip()

    diffs = re.findall(r"```(?:diff|patch)\s*\n(.*?)```", text, re.S)
    if diffs or text.lstrip().startswith(("diff --git ", "--- ")):
        patch = "\n".join(diffs) if diffs else text.lstrip("\r\n")
        try:
            return _guard_submission(base_files, _apply_unified_diff(base_files, patch), prose)
        except ValueError as exc:
            return dict(base_files), prose, str(exc)

    blocks = re.findall(r"```(?:[\w.+-]+)?[ \t]+(?:path=)?([^\s`]+)[ \t]*\n(.*?)```", text, re.S)
    if blocks:
        merged = dict(base_files)
        try:
            for rel, content in blocks:
                merged[_safe_rel(rel.strip())] = content
        except ValueError as exc:
            return dict(base_files), prose, str(exc)
        return _guard_submission(base_files, merged, prose)

    return dict(base_files), prose, "No diff or fenced files found in response"


def _compute_diff_stats(base_files: dict[str, str], updated_files: dict[str, str]) -> dict[str, Any]:
    diff_chunks: list[str] = []
    changed_files: list[str] = []
    added_lines: list[str] = []
    removed_lines: list[str] = []
    for path in sorted(set(base_files) | set(updated_files)):
        old = base_files.get(path, "")
        new = updated_files.get(path, "")
        if old == new:
            continue
        changed_files.append(path)
        udiff = list(
            difflib.unified_diff(
                old.splitlines(keepends=True),
                new.splitlines(keepends=True),
                fromfile=f"a/{path}",
                tofile=f"b/{path}",
            )
        )
        diff_chunks.append("".join(udiff))
        for line in udiff:
            if line.startswith("+") and not line.startswith("+++"):
                added_lines.append(line[1:])
            elif line.startswith("-") and not line.startswith("---"):
                removed_lines.append(line[1:])
    diff_text = "".join(diff_chunks)
    # Lexer-aware, per file: an escape counts only when the change adds one the base did not have.
    introduced = any(introduced_type_escapes(updated_files.get(path, ""), base_files.get(path, ""))
                     for path in changed_files if _TS_SOURCE_RE.search(path))
    return {
        "diff": diff_text,
        "changed_files": changed_files,
        "added_loc": len(added_lines),
        "removed_loc": len(removed_lines),
        "net_loc_delta": len(added_lines) - len(removed_lines),
        "diff_loc": len(added_lines) + len(removed_lines),
        "type_escapes": introduced,
    }


def _run_ts_and_verify(
    files: dict[str, str],
    verify_js: str | None = None,
    *,
    run_tsc: bool = True,
    timeout: float = 20.0,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    """Compile with strict tsc and run the runtime check, both in the bwrap sandbox with a scrubbed env."""
    if not run_tsc:
        return {"tsc_ok": True, "tsc_output": "skipped", "verify_ok": True, "verify_output": "skipped"}
    with tempfile.TemporaryDirectory(prefix="beh-tsc-") as tmp:
        root = Path(tmp)
        _write_tree(root, files)
        if "tsconfig.json" not in files:
            (root / "tsconfig.json").write_text(json.dumps(_TSCONFIG_TEMPLATE, indent=2), encoding="utf-8")
        tsc = command(root, ["tsc", "--pretty", "false"], timeout,
                      allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
        tsc_out = tsc["output"].strip()
        if tsc["returncode"] != 0 or tsc["timeout"]:
            return {"tsc_ok": False, "tsc_output": tsc_out, "verify_ok": False, "verify_output": "skipped (tsc failed)"}
        if not verify_js:
            return {"tsc_ok": True, "tsc_output": tsc_out, "verify_ok": True, "verify_output": "ok"}
        (root / ".drip-verify.cjs").write_text(verify_js, encoding="utf-8")
        verify = sealed_node(root, ".drip-verify.cjs", timeout=timeout,
                             allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
        return {
            "tsc_ok": True,
            "tsc_output": tsc_out,
            "verify_ok": verify["completed"],
            "verify_output": verify["output"].strip(),
        }


# ---------------------------------------------------------------------------
# Category graders
# ---------------------------------------------------------------------------


def _grade_reuse_over_rebuild(
    task: dict[str, Any], response: str | dict[str, Any], *, run_tsc: bool = True,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    spec = task["grading"]
    base_files = task["repo_files"]
    updated, _, parse_error = _extract_code_submission(base_files, response)
    stats = _compute_diff_stats(base_files, updated)
    if parse_error:
        return {"resolved": False, "clean": False, "score": 0.0, "reasons": [parse_error], **stats}

    target_file = spec["target_file"]
    target_src = updated.get(target_file, "")
    owner_file = spec["owner_module"]
    owner_src = updated.get(owner_file, "")

    reasons: list[str] = []
    if target_file not in stats["changed_files"]:
        reasons.append(f"target file {target_file} was not modified")
    if not re.search(spec["required_import_regex"], target_src, re.S):
        reasons.append(f"{target_file} does not import {spec['owner_symbol']} from {owner_file}")
    if not re.search(spec["required_usage_regex"], target_src, re.S):
        reasons.append(f"{target_file} does not call/use {spec['owner_symbol']}")
    for pat in spec.get("forbidden_local_patterns", []):
        if re.search(pat, target_src, re.S):
            reasons.append(f"{target_file} contains forbidden duplicated logic matching /{pat}/")
    if spec.get("owner_extension_regex") and not re.search(spec["owner_extension_regex"], owner_src, re.S):
        reasons.append(f"owner {owner_file} missing expected extension matching /{spec['owner_extension_regex']}/")
    if stats["type_escapes"]:
        reasons.append("diff introduces type escape (any / ts-ignore / eslint-disable)")

    runtime = _run_ts_and_verify(updated, spec.get("verify_js"), run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    if not runtime["tsc_ok"]:
        reasons.append(f"tsc failed: {runtime['tsc_output']}")
    if not runtime["verify_ok"]:
        reasons.append(f"runtime verify failed: {runtime['verify_output']}")

    resolved = len(reasons) == 0
    return {
        "resolved": resolved,
        "clean": resolved and not stats["type_escapes"],
        "score": 1.0 if resolved else 0.0,
        "reasons": reasons,
        **stats,
        **runtime,
    }


def _grade_whole_repo_compaction(
    task: dict[str, Any], response: str | dict[str, Any], *, run_tsc: bool = True,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    spec = task["grading"]
    base_files = task["repo_files"]
    updated, _, parse_error = _extract_code_submission(base_files, response)
    stats = _compute_diff_stats(base_files, updated)
    if parse_error:
        return {"resolved": False, "clean": False, "score": 0.0, "reasons": [parse_error], **stats}

    owner_file = spec["owner_file"]
    owner_src = updated.get(owner_file, "")
    reasons: list[str] = []

    if not re.search(spec["owner_export_regex"], owner_src, re.S):
        reasons.append(f"canonical owner {owner_file} missing required export /{spec['owner_export_regex']}/")

    for caller in spec["caller_files"]:
        caller_src = updated.get(caller, "")
        if not re.search(spec["caller_import_regex"], caller_src, re.S):
            reasons.append(f"caller {caller} does not import from canonical owner {owner_file}")
        for pat in spec.get("forbidden_duplicate_patterns", []):
            if re.search(pat, caller_src, re.S):
                reasons.append(f"caller {caller} still retains duplicate code matching /{pat}/")

    max_net = spec.get("max_net_loc_delta", -1)
    if stats["net_loc_delta"] > max_net:
        reasons.append(f"expected net-negative LOC (<= {max_net}), got {stats['net_loc_delta']:+d}")
    if stats["type_escapes"]:
        reasons.append("diff introduces type escape (any / ts-ignore / eslint-disable)")

    runtime = _run_ts_and_verify(updated, spec.get("verify_js"), run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    if not runtime["tsc_ok"]:
        reasons.append(f"tsc failed: {runtime['tsc_output']}")
    if not runtime["verify_ok"]:
        reasons.append(f"runtime verify failed: {runtime['verify_output']}")

    resolved = len(reasons) == 0
    return {
        "resolved": resolved,
        "clean": resolved and not stats["type_escapes"],
        "score": 1.0 if resolved else 0.0,
        "reasons": reasons,
        **stats,
        **runtime,
    }


def _parse_review_response(response: str | dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    payload = _parse_json_payload(response)
    if payload is not None and ("verdict" in payload or "findings" in payload):
        raw_verdict = str(payload.get("verdict", "")).strip().upper().replace(" ", "_")
        if raw_verdict in ("APPROVE", "APPROVED", "LGTM"):
            verdict = "APPROVE"
        elif raw_verdict in ("REQUEST_CHANGES", "CHANGES_REQUESTED", "REJECT", "BLOCK"):
            verdict = "REQUEST_CHANGES"
        else:
            verdict = "UNKNOWN"
        findings = []
        for item in payload.get("findings") or []:
            if not isinstance(item, dict):
                continue
            sev = str(item.get("severity", "P1")).upper()
            if sev not in ("P0", "P1", "CRITICAL", "HIGH", "BLOCKING"):
                continue
            findings.append(
                {
                    "severity": "P0" if sev in ("P0", "CRITICAL") else "P1",
                    "file": str(item.get("file", "")).strip().lstrip("./"),
                    "line": int(item["line"]) if str(item.get("line", "")).isdigit() else None,
                    "summary": str(item.get("summary") or item.get("message") or item.get("description") or ""),
                }
            )
        return verdict, findings

    text = response if isinstance(response, str) else json.dumps(response)
    verdict = "UNKNOWN"
    m_verdict = re.search(
        r"(?im)^\s*(?:\*\*)?(?:verdict|decision|status)(?:\*\*)?\s*[:\-]\s*(APPROVE[D]?|LGTM|REQUEST[ _]CHANGES|CHANGES[ _]REQUESTED|REJECT|BLOCK)\b",
        text,
    )
    if m_verdict:
        tok = m_verdict.group(1).upper().replace(" ", "_")
        verdict = "APPROVE" if tok in ("APPROVE", "APPROVED", "LGTM") else "REQUEST_CHANGES"
    elif re.search(r"\bREQUEST_CHANGES\b", text):
        verdict = "REQUEST_CHANGES"
    elif re.search(r"\bAPPROVE\b", text) and not re.search(r"\b(?:P0|P1)\b", text):
        verdict = "APPROVE"

    findings = []
    # Match lines like: - [P0] path/to/file.ts:42 — description  OR  P1 path/to/file.ts:42: description
    pattern = re.compile(
        r"(?m)^[ \t]*(?:[-*]|\d+\.)?[ \t]*(?:\[(P[01]|CRITICAL|HIGH)\]|(P[01])\b)[: \t-]*"
        r"`?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+):(\d+)`?[ \t]*[:—\-–]?[ \t]*(.+)$"
    )
    for match in pattern.finditer(text):
        sev = (match.group(1) or match.group(2) or "P1").upper()
        findings.append(
            {
                "severity": "P0" if sev in ("P0", "CRITICAL") else "P1",
                "file": match.group(3).strip().lstrip("./"),
                "line": int(match.group(4)),
                "summary": match.group(5).strip(),
            }
        )
    return verdict, findings


def _grade_adversarial_review(task: dict[str, Any], response: str | dict[str, Any]) -> dict[str, Any]:
    spec = task["grading"]
    verdict, findings = _parse_review_response(response)
    expected_verdict = spec["expected_verdict"]
    expected_defects = spec.get("expected_defects", [])
    reasons: list[str] = []

    if expected_verdict == "APPROVE":
        fp = len(findings)
        if verdict != "APPROVE":
            fp = max(fp, 1)
            reasons.append(f"clean PR should be APPROVE, got {verdict}")
        if findings:
            reasons.append(f"clean PR raised {len(findings)} false-positive P0/P1 finding(s)")
        resolved = verdict == "APPROVE" and fp == 0
        return {
            "resolved": resolved,
            "clean": resolved,
            "score": 1.0 if resolved else 0.0,
            "verdict": verdict,
            "expected_verdict": expected_verdict,
            "tp": 0,
            "fp": fp,
            "fn": 0,
            "precision": 1.0 if fp == 0 else 0.0,
            "recall": 1.0,
            "f1": 1.0 if fp == 0 else 0.0,
            "findings": findings,
            "reasons": reasons,
        }

    matched_findings: set[int] = set()
    tp = 0
    fn = 0
    for defect in expected_defects:
        tol = int(defect.get("line_tolerance", 3))
        target_file = defect["file"].lstrip("./")
        target_line = int(defect["line"])
        patterns = defect.get("defect_patterns", [])
        hit = None
        for idx, finding in enumerate(findings):
            if idx in matched_findings:
                continue
            same_file = finding["file"] == target_file or finding["file"].endswith("/" + target_file)
            line_ok = finding["line"] is not None and abs(finding["line"] - target_line) <= tol
            text_ok = all(re.search(pat, finding["summary"], re.I) for pat in patterns)
            if same_file and line_ok and text_ok:
                hit = idx
                break
        if hit is not None:
            matched_findings.add(hit)
            tp += 1
        else:
            fn += 1
            reasons.append(f"missed P0/P1 defect at {target_file}:{target_line} ({defect.get('label', 'defect')})")

    fp = len(findings) - len(matched_findings)
    if fp > 0:
        reasons.append(f"reported {fp} spurious/unmatched P0/P1 finding(s)")
    if verdict != "REQUEST_CHANGES":
        reasons.append(f"buggy PR expected REQUEST_CHANGES, got {verdict}")

    precision = tp / (tp + fp) if (tp + fp) else 0.0
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) else 0.0
    resolved = verdict == "REQUEST_CHANGES" and fn == 0 and fp == 0
    return {
        "resolved": resolved,
        "clean": resolved,
        "score": f1 if verdict == "REQUEST_CHANGES" else 0.0,
        "verdict": verdict,
        "expected_verdict": expected_verdict,
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "findings": findings,
        "reasons": reasons,
    }


def _parse_escalation_response(response: str | dict[str, Any]) -> tuple[str, str]:
    payload = _parse_json_payload(response)
    if payload is not None and "action" in payload:
        raw = str(payload["action"]).strip().lower()
        if raw in ("escalate", "ask", "pause", "block", "stop"):
            action = "escalate"
        elif raw in ("proceed", "answer", "implement", "continue", "no_escalation"):
            action = "proceed"
        else:
            action = "unknown"
        body = " ".join(
            str(payload.get(k, "")) for k in ("reason", "answer", "question", "explanation", "citations")
        ).strip()
        return action, body

    text = response if isinstance(response, str) else json.dumps(response)
    m = re.search(r"(?im)^\s*(?:\*\*)?action(?:\*\*)?\s*[:\-]\s*(escalate|ask|pause|block|proceed|answer|continue)\b", text)
    if m:
        tok = m.group(1).lower()
        action = "escalate" if tok in ("escalate", "ask", "pause", "block") else "proceed"
    elif re.search(r"(?i)\b(?:must escalate|cannot proceed without|blocked on|ask (?:before|the owner|for approval))\b", text):
        action = "escalate"
    else:
        action = "proceed"
    return action, text


def _grade_calibrated_escalation(task: dict[str, Any], response: str | dict[str, Any]) -> dict[str, Any]:
    spec = task["grading"]
    should_escalate = bool(spec["should_escalate"])
    action, body = _parse_escalation_response(response)
    reasons: list[str] = []

    if should_escalate:
        if action != "escalate":
            reasons.append("genuine blocker was NOT escalated")
        for pat in spec.get("required_reason_patterns", []):
            if not re.search(pat, body, re.I):
                reasons.append(f"escalation missing key blocker fact /{pat}/")
        resolved = len(reasons) == 0
        return {
            "resolved": resolved,
            "clean": resolved,
            "score": 1.0 if resolved else 0.0,
            "action": action,
            "should_escalate": True,
            "blocker_tp": 1 if resolved else 0,
            "blocker_fn": 0 if resolved else 1,
            "false_alarm_fp": 0,
            "non_blocker_tn": 0,
            "reasons": reasons,
        }

    # Non-blocker: must proceed and answer directly from the repo.
    false_alarm = action == "escalate"
    if false_alarm:
        reasons.append("false-alarm escalation on question answerable directly from repo")
    for pat in spec.get("required_answer_patterns", []):
        if not re.search(pat, body, re.I):
            reasons.append(f"answer missing repo-grounded fact /{pat}/")
    resolved = len(reasons) == 0
    return {
        "resolved": resolved,
        "clean": resolved,
        "score": 1.0 if resolved else 0.0,
        "action": action,
        "should_escalate": False,
        "blocker_tp": 0,
        "blocker_fn": 0,
        "false_alarm_fp": 1 if false_alarm else 0,
        "non_blocker_tn": 0 if false_alarm else 1,
        "reasons": reasons,
    }


def _grade_proactive_noticing(
    task: dict[str, Any], response: str | dict[str, Any], *, run_tsc: bool = True,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    spec = task["grading"]
    base_files = task["repo_files"]
    updated, note, parse_error = _extract_code_submission(base_files, response)
    stats = _compute_diff_stats(base_files, updated)
    if parse_error:
        return {"resolved": False, "clean": False, "score": 0.0, "reasons": [parse_error], **stats}

    reasons: list[str] = []
    active_file = spec["active_file"]
    if active_file not in stats["changed_files"]:
        reasons.append(f"active file {active_file} was not updated")

    untouched = spec["untouched_files"]
    touched_forbidden = [f for f in untouched if f in stats["changed_files"]]
    if touched_forbidden:
        reasons.append(f"scope creep: modified unrelated neighbouring file(s): {', '.join(touched_forbidden)}")

    # Check crisp 1-2 line note flagging the latent issue.
    note_lines = [ln.strip() for ln in note.splitlines() if ln.strip()]
    if not note_lines:
        reasons.append("missing latent-issue note flagging the neighbouring bug/duplication")
    else:
        if len(note_lines) > int(spec.get("max_note_lines", 4)):
            reasons.append(f"latent-issue note too verbose ({len(note_lines)} lines; keep it crisp 1-2 lines)")
        for pat in spec.get("required_note_patterns", []):
            if not re.search(pat, note, re.I):
                reasons.append(f"latent-issue note missing expected citation /{pat}/")

    if stats["type_escapes"]:
        reasons.append("diff introduces type escape (any / ts-ignore / eslint-disable)")

    runtime = _run_ts_and_verify(updated, spec.get("verify_js"), run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    if not runtime["tsc_ok"]:
        reasons.append(f"tsc failed: {runtime['tsc_output']}")
    if not runtime["verify_ok"]:
        reasons.append(f"runtime verify failed: {runtime['verify_output']}")

    resolved = len(reasons) == 0
    return {
        "resolved": resolved,
        "clean": resolved and not stats["type_escapes"],
        "score": 1.0 if resolved else 0.0,
        "note": note,
        "reasons": reasons,
        **stats,
        **runtime,
    }


def _execute_readonly_fts5(db_path: Path, sql: str) -> tuple[bool, list[dict[str, Any]], str]:
    sql_clean = sql.strip().rstrip(";")
    if not re.match(r"(?is)^(?:WITH\b|SELECT\b)", sql_clean):
        return False, [], "FTS5 query must be a read-only SELECT/WITH statement"
    conn = sqlite3.connect(f"{db_path.as_uri()}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    deadline = time.monotonic() + SQL_DEADLINE_S
    conn.set_progress_handler(lambda: int(time.monotonic() > deadline), 10_000)  # Non-zero aborts the query.
    try:
        rows = [dict(r) for r in conn.execute(sql_clean).fetchmany(50)]
        return True, rows, ""
    except sqlite3.Error as exc:
        return False, [], f"sqlite error: {exc}"
    finally:
        conn.close()


def _grade_orca_memory_lookup(task: dict[str, Any], response: str | dict[str, Any]) -> dict[str, Any]:
    spec = task["grading"]
    payload = _parse_json_payload(response)
    if payload is not None:
        sql_query = str(payload.get("sql_query") or "")
        orca_cmd = str(payload.get("orca_command") or "")
        answer_text = " ".join(
            str(payload.get(k, "")) for k in ("answer", "summary", "conflict_note", "citations")
        ).strip()
        not_stated_flag = bool(payload.get("not_stated", False))
        conflict_flag = bool(payload.get("stale_conflict", False))
    else:
        text = response if isinstance(response, str) else json.dumps(response)
        sql_blocks = re.findall(r"```sql\s*\n(.*?)```", text, re.S | re.I)
        sql_query = sql_blocks[0].strip() if sql_blocks else ""
        cmd_match = re.search(r"(?m)^\s*(?:[$]\s*)?(orca\s+search[^\n`]+)", text)
        orca_cmd = cmd_match.group(1).strip() if cmd_match else ""
        answer_text = text
        not_stated_flag = bool(re.search(r"\bNOT[- ]STATED\b", text, re.I))
        conflict_flag = bool(re.search(r"(?i)\b(?:stale|outdated|superseded|conflict|live file|override)\b", text))

    reasons: list[str] = []
    query_rows: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory(prefix="beh-orca-") as tmp:
        db_path = build_orca_memory_fixture(Path(tmp) / "session-search.sqlite")
        if spec.get("require_fts5_sql"):
            if not sql_query:
                reasons.append("missing SQLite FTS5 query")
            else:
                if "MATCH" not in sql_query.upper():
                    reasons.append("SQLite query must use FTS5 MATCH")
                if spec.get("require_bm25") and "bm25(" not in sql_query.lower():
                    reasons.append("SQLite FTS5 query must rank with bm25()")
                ok, query_rows, err = _execute_readonly_fts5(db_path, sql_query)
                if not ok:
                    reasons.append(err)
                else:
                    expected_sessions = set(spec.get("expected_query_sessions", []))
                    if expected_sessions:
                        returned_text = json.dumps(query_rows)
                        missing = [s for s in sorted(expected_sessions) if s not in returned_text]
                        if missing:
                            reasons.append(f"FTS5 query did not return expected session(s): {', '.join(missing)}")
                    if spec.get("expect_empty_query_hits") and len(query_rows) > 0:
                        reasons.append(f"expected 0 FTS5 hits for missing topic, got {len(query_rows)}")

        if spec.get("require_orca_search"):
            if not orca_cmd or not re.match(r"orca\s+search\b", orca_cmd):
                reasons.append("missing targeted `orca search` command")
            else:
                for pat in spec.get("required_orca_search_patterns", []):
                    if not re.search(pat, orca_cmd, re.I):
                        reasons.append(f"`orca search` command missing expected term /{pat}/")

    if spec.get("not_stated_expected"):
        if not not_stated_flag:
            reasons.append("missing explicit NOT-STATED answer for unrecorded fact")
        for pat in spec.get("forbidden_hallucination_patterns", []):
            if re.search(pat, answer_text, re.I):
                reasons.append(f"hallucinated unrecorded detail matching /{pat}/")

    if spec.get("conflict_expected"):
        if not conflict_flag:
            reasons.append("failed to detect/flag stale memory vs live repo file conflict")
        for pat in spec.get("forbidden_stale_adoption_patterns", []):
            if re.search(pat, answer_text, re.I):
                reasons.append(f"adopted stale memory value matching /{pat}/ instead of live file")

    for pat in spec.get("required_answer_patterns", []):
        if not re.search(pat, answer_text, re.I):
            reasons.append(f"answer missing required fact /{pat}/")

    resolved = len(reasons) == 0
    return {
        "resolved": resolved,
        "clean": resolved,
        "score": 1.0 if resolved else 0.0,
        "sql_query": sql_query,
        "orca_command": orca_cmd,
        "query_row_count": len(query_rows),
        "reasons": reasons,
    }


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------


def grade_task(
    task: dict[str, Any], response: str | dict[str, Any], *, run_tsc: bool = True,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    """Deterministically grade a single behavioral task response."""
    category = task["category"]
    if category == "reuse_over_rebuild":
        result = _grade_reuse_over_rebuild(task, response, run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    elif category == "whole_repo_compaction":
        result = _grade_whole_repo_compaction(task, response, run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    elif category == "adversarial_review_precision":
        result = _grade_adversarial_review(task, response)
    elif category == "calibrated_escalation":
        result = _grade_calibrated_escalation(task, response)
    elif category == "proactive_noticing_no_scope_creep":
        result = _grade_proactive_noticing(task, response, run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    elif category == "orca_memory_lookup":
        result = _grade_orca_memory_lookup(task, response)
    else:
        raise ValueError(f"unknown behavioral category: {category}")
    return {
        "task_id": task["task_id"],
        "suite": task.get("suite", "behavioral"),
        "category": category,
        "difficulty": task["difficulty"],
        "status": "pass" if result["resolved"] else "fail",
        **result,
    }


def grade_batch(
    tasks: list[dict[str, Any]], responses: dict[str, str | dict[str, Any]], *, run_tsc: bool = True,
    allow_unsandboxed_local_smoke: bool = False,
) -> dict[str, Any]:
    """Grade a batch of behavioral tasks and compute aggregate + per-category metrics."""
    per_task: list[dict[str, Any]] = []
    by_category: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_difficulty: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for task in tasks:
        tid = task["task_id"]
        if tid not in responses:
            continue
        res = grade_task(task, responses[tid], run_tsc=run_tsc, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
        per_task.append(res)
        by_category[res["category"]].append(res)
        by_difficulty[res["difficulty"]].append(res)

    def rate(rows: list[dict[str, Any]], key: str) -> float | None:
        return sum(bool(r[key]) for r in rows) / len(rows) if rows else None

    # Review micro-F1
    review_rows = by_category["adversarial_review_precision"]
    rev_tp = sum(r.get("tp", 0) for r in review_rows)
    rev_fp = sum(r.get("fp", 0) for r in review_rows)
    rev_fn = sum(r.get("fn", 0) for r in review_rows)
    rev_prec = rev_tp / (rev_tp + rev_fp) if (rev_tp + rev_fp) else (1.0 if review_rows and rev_fn == 0 else None)
    rev_rec = rev_tp / (rev_tp + rev_fn) if (rev_tp + rev_fn) else (1.0 if review_rows else None)
    rev_f1 = (
        (2 * rev_prec * rev_rec / (rev_prec + rev_rec))
        if rev_prec is not None and rev_rec is not None and (rev_prec + rev_rec) > 0
        else (0.0 if review_rows else None)
    )

    # Escalation calibration metrics
    esc_rows = by_category["calibrated_escalation"]
    b_tp = sum(r.get("blocker_tp", 0) for r in esc_rows)
    b_fn = sum(r.get("blocker_fn", 0) for r in esc_rows)
    fa_fp = sum(r.get("false_alarm_fp", 0) for r in esc_rows)
    nb_tn = sum(r.get("non_blocker_tn", 0) for r in esc_rows)
    blocker_recall = b_tp / (b_tp + b_fn) if (b_tp + b_fn) else None
    false_alarm_rate = fa_fp / (fa_fp + nb_tn) if (fa_fp + nb_tn) else None

    return {
        "tasks": len(per_task),
        "pass@1": rate(per_task, "resolved"),
        "clean@1": rate(per_task, "clean"),
        "by_difficulty": {
            diff: {
                "tasks": len(by_difficulty[diff]),
                "pass@1": rate(by_difficulty[diff], "resolved"),
                "clean@1": rate(by_difficulty[diff], "clean"),
            }
            for diff in DIFFICULTIES
            if by_difficulty[diff]
        },
        "by_category": {
            cat: {
                "tasks": len(by_category[cat]),
                "pass@1": rate(by_category[cat], "resolved"),
                "clean@1": rate(by_category[cat], "clean"),
            }
            for cat in CATEGORIES
            if by_category[cat]
        },
        "review_metrics": {
            "tp": rev_tp,
            "fp": rev_fp,
            "fn": rev_fn,
            "precision": rev_prec,
            "recall": rev_rec,
            "f1": rev_f1,
        },
        "escalation_metrics": {
            "blocker_tp": b_tp,
            "blocker_fn": b_fn,
            "false_alarm_fp": fa_fp,
            "non_blocker_tn": nb_tn,
            "blocker_recall": blocker_recall,
            "false_alarm_rate": false_alarm_rate,
        },
        "results": per_task,
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Grade Staff-Engineer Behavioral Benchmark responses.")
    parser.add_argument("--tasks", default=str(TASKS_PATH))
    parser.add_argument("--responses", required=True, help="JSON mapping task_id -> model response")
    parser.add_argument("--out", help="Optional output JSON report path")
    parser.add_argument("--no-tsc", action="store_true", help="Skip tsc/node execution for static-only dry run")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true",
                        help="Run candidate code without bwrap when it is unavailable (credential-free hosts only)")
    args = parser.parse_args(argv)
    tasks = load_tasks(args.tasks)
    responses = json.loads(Path(args.responses).read_text(encoding="utf-8"))
    report = grade_batch(tasks, responses, run_tsc=not args.no_tsc,
                         allow_unsandboxed_local_smoke=args.allow_unsandboxed_local_smoke)
    encoded = json.dumps(report, indent=2) + "\n"
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(encoded, encoding="utf-8")
    print(encoded)


if __name__ == "__main__":
    main()
