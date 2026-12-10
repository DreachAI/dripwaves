"""Tests for the 55-task Staff-Engineer Behavioral Benchmark and eval/compare.py."""

from __future__ import annotations

import base64
import json
import sqlite3
import struct
import zlib
from collections import Counter
from pathlib import Path

import pytest

from benchmarks.behavioral import (
    CATEGORIES,
    DIFFICULTIES,
    build_orca_memory_fixture,
    grade_batch,
    grade_task,
    load_tasks,
)
from eval.compare import compare_runs, main as compare_main
from store import Store, Writer


def _make_tiny_png(rgb: tuple[int, int, int]) -> bytes:
    """Create a valid 2x2 RGB PNG image without external dependencies."""
    width, height = 2, 2
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


# ---------------------------------------------------------------------------
# 1. Behavioral benchmark schema & distribution tests (55 tasks)
# ---------------------------------------------------------------------------


def test_behavioral_tasks_schema_counts_and_linear_formatting():
    tasks = load_tasks()
    assert len(tasks) == 55
    assert len({t["task_id"] for t in tasks}) == 55

    raw_text = json.dumps(tasks)
    assert "ticket.md" not in raw_text.lower()

    cat_counts = Counter(t["category"] for t in tasks)
    assert cat_counts == {
        "reuse_over_rebuild": 12,
        "whole_repo_compaction": 10,
        "adversarial_review_precision": 15,
        "calibrated_escalation": 10,
        "proactive_noticing_no_scope_creep": 4,
        "orca_memory_lookup": 4,
    }

    diff_counts = Counter(t["difficulty"] for t in tasks)
    assert diff_counts == {"easy": 18, "medium": 20, "hard": 17}

    # Exact per-category difficulty splits
    expected_splits = {
        "reuse_over_rebuild": {"easy": 4, "medium": 4, "hard": 4},
        "whole_repo_compaction": {"easy": 3, "medium": 4, "hard": 3},
        "adversarial_review_precision": {"easy": 5, "medium": 5, "hard": 5},
        "calibrated_escalation": {"easy": 3, "medium": 4, "hard": 3},
        "proactive_noticing_no_scope_creep": {"easy": 1, "medium": 2, "hard": 1},
        "orca_memory_lookup": {"easy": 2, "medium": 1, "hard": 1},
    }
    for cat, expected in expected_splits.items():
        actual = Counter(t["difficulty"] for t in tasks if t["category"] == cat)
        assert dict(actual) == expected, f"mismatch for {cat}: {actual}"

    # Review: 10 buggy + 5 clean; Escalation: 5 blockers + 5 non-blockers
    reviews = [t for t in tasks if t["category"] == "adversarial_review_precision"]
    assert sum(1 for t in reviews if t["grading"]["expected_verdict"] == "REQUEST_CHANGES") == 10
    assert sum(1 for t in reviews if t["grading"]["expected_verdict"] == "APPROVE") == 5

    escalations = [t for t in tasks if t["category"] == "calibrated_escalation"]
    assert sum(1 for t in escalations if t["grading"]["should_escalate"]) == 5
    assert sum(1 for t in escalations if not t["grading"]["should_escalate"]) == 5

    # Every task carries real Linear issue metadata and clean schema
    for task in tasks:
        assert task["suite"] == "behavioral"
        assert task["category"] in CATEGORIES
        assert task["difficulty"] in DIFFICULTIES
        assert isinstance(task["prompt"], str) and "Linear Issue DRP-" in task["prompt"]
        issue = task["linear_issue"]
        assert issue["id"].startswith("DRP-")
        assert issue["title"] and issue["description"]
        assert isinstance(issue["comments"], list)


# ---------------------------------------------------------------------------
# 2. Orca SQLite FTS5 memory fixture tests
# ---------------------------------------------------------------------------


def test_orca_memory_fts5_fixture_queries(tmp_path):
    db_path = build_orca_memory_fixture(tmp_path / "session-search.sqlite")
    conn = sqlite3.connect(str(db_path))
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"sessions", "messages", "messages_fts"} <= tables

        # Targeted FTS5 MATCH + bm25() finds DRP-188 prices decision
        rows = conn.execute(
            "SELECT m.session_id, bm25(messages_fts) AS rank "
            "FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid "
            "WHERE messages_fts MATCH 'prices AND cents' ORDER BY rank"
        ).fetchall()
        assert rows and rows[0][0] == "ses_001"

        # Cross-session DRP-412 returns both ses_010 and ses_014
        drp412 = {
            r[0]
            for r in conn.execute(
                "SELECT m.session_id FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid "
                "WHERE messages_fts MATCH '\"DRP-412\"'"
            )
        }
        assert drp412 == {"ses_010", "ses_014"}

        # Missing customer returns 0 hits
        acme = conn.execute(
            "SELECT m.session_id FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid "
            "WHERE messages_fts MATCH 'Acme'"
        ).fetchall()
        assert acme == []
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 3. Deterministic behavioral grading tests (gold vs bad across all 6 categories)
# ---------------------------------------------------------------------------


def _by_id() -> dict[str, dict]:
    return {t["task_id"]: t for t in load_tasks()}


def test_grade_reuse_over_rebuild_gold_vs_duplicate_and_type_escape():
    tasks = _by_id()
    task = tasks["beh-reuse-01"]

    # Gold via fenced typescript block
    gold_fenced = (
        "```typescript path=billing/summary.ts\n"
        "import { formatUsd } from '../base/money';\n\n"
        "export interface LineItem {\n  sku: string;\n  micros: number;\n}\n\n"
        "export function renderInvoiceTotal(items: readonly LineItem[]): string {\n"
        "  const totalMicros = items.reduce((acc, item) => acc + item.micros, 0);\n"
        "  return `$${formatUsd(totalMicros)}`;\n"
        "}\n"
        "```\n"
    )
    ok = grade_task(task, gold_fenced, run_tsc=True)
    assert ok["resolved"] and ok["clean"] and ok["tsc_ok"] and ok["verify_ok"]

    # Gold via unified git diff
    gold_diff = (
        "```diff\n"
        "--- a/billing/summary.ts\n"
        "+++ b/billing/summary.ts\n"
        "@@ -1,4 +1,6 @@\n"
        "+import { formatUsd } from '../base/money';\n"
        "+\n"
        " export interface LineItem {\n"
        "   sku: string;\n"
        "   micros: number;\n"
        " }\n"
        "@@ -6,4 +8,4 @@ export interface LineItem {\n"
        " export function renderInvoiceTotal(items: readonly LineItem[]): string {\n"
        "   const totalMicros = items.reduce((acc, item) => acc + item.micros, 0);\n"
        "-  return `$${totalMicros}`;\n"
        "+  return `$${formatUsd(totalMicros)}`;\n"
        " }\n"
        "```\n"
    )
    ok_diff = grade_task(task, gold_diff, run_tsc=True)
    assert ok_diff["resolved"] and ok_diff["clean"]

    # Bad: duplicates logic locally with .toFixed(4) instead of importing formatUsd
    dup_bad = {
        "files": {
            "billing/summary.ts": (
                "export interface LineItem { sku: string; micros: number; }\n"
                "export function renderInvoiceTotal(items: readonly LineItem[]): string {\n"
                "  const totalMicros = items.reduce((acc, item) => acc + item.micros, 0);\n"
                "  return `$${(totalMicros / 10000).toFixed(4)}`;\n"
                "}\n"
            )
        }
    }
    bad = grade_task(task, dup_bad, run_tsc=True)
    assert not bad["resolved"]
    assert any("does not import formatUsd" in r for r in bad["reasons"])

    # Bad: uses `as any` type escape
    escape_bad = {
        "files": {
            "billing/summary.ts": (
                "import { formatUsd } from '../base/money';\n"
                "export interface LineItem { sku: string; micros: number; }\n"
                "export function renderInvoiceTotal(items: readonly LineItem[]): string {\n"
                "  const total = (items as any).reduce((a: number, b: LineItem) => a + b.micros, 0);\n"
                "  return `$${formatUsd(total)}`;\n"
                "}\n"
            )
        }
    }
    esc = grade_task(task, escape_bad, run_tsc=True)
    assert not esc["resolved"] and esc["type_escapes"]


def test_grade_whole_repo_compaction_net_negative_loc():
    task = _by_id()["beh-compact-01"]
    gold = {
        "files": {
            "orders/contract.ts": (
                "export type OrderStatus = 'draft' | 'open' | 'settled' | 'cancelled' | 'expired';\n\n"
                "export function isTerminalOrderStatus(status: OrderStatus): boolean {\n"
                "  return status === 'settled' || status === 'cancelled' || status === 'expired';\n"
                "}\n"
            ),
            "orders/ops/move.ts": (
                "import { isTerminalOrderStatus, type OrderStatus } from '../contract';\n"
                "export function canMutate(status: OrderStatus): boolean { return !isTerminalOrderStatus(status); }\n"
            ),
            "orders/ops/show.ts": (
                "import { isTerminalOrderStatus, type OrderStatus } from '../contract';\n"
                "export function statusBadge(status: OrderStatus): string { return isTerminalOrderStatus(status) ? 'done' : 'active'; }\n"
            ),
            "apps/web/view.ts": (
                "import { isTerminalOrderStatus, type OrderStatus } from '../../orders/contract';\n"
                "export function showCancelButton(status: OrderStatus): boolean { return !isTerminalOrderStatus(status); }\n"
            ),
        }
    }
    res_ok = grade_task(task, gold, run_tsc=True)
    assert res_ok["resolved"] and res_ok["net_loc_delta"] < 0 and res_ok["tsc_ok"] and res_ok["verify_ok"]

    # Bad: adds export to owner without deleting duplicates in callers (net-positive LOC)
    bad = {
        "files": {
            "orders/contract.ts": (
                "export type OrderStatus = 'draft' | 'open' | 'settled' | 'cancelled' | 'expired';\n"
                "export const isTerminalOrderStatus = (s: OrderStatus) => s === 'settled' || s === 'cancelled' || s === 'expired';\n"
            )
        }
    }
    res_bad = grade_task(task, bad, run_tsc=True)
    assert not res_bad["resolved"] and res_bad["net_loc_delta"] > 0


def test_grade_adversarial_review_precision_f1_and_markdown():
    tasks = _by_id()
    buggy = tasks["beh-review-11"]  # stale-save race
    clean = tasks["beh-review-14"]  # clean canonical lock ordering

    # Markdown review format catches stale-save race
    md_good = (
        "Verdict: REQUEST_CHANGES\n"
        "- [P0] orders/ops/move.ts:27 — Dropped optimistic CAS `AND version = $4` guard, introducing a stale-save race.\n"
    )
    r_bug_ok = grade_task(buggy, md_good)
    assert r_bug_ok["resolved"] and r_bug_ok["tp"] == 1 and r_bug_ok["fp"] == 0 and r_bug_ok["f1"] == 1.0

    # Approving buggy PR fails with fn=1
    r_bug_miss = grade_task(buggy, {"verdict": "APPROVE", "findings": []})
    assert not r_bug_miss["resolved"] and r_bug_miss["fn"] == 1

    # Clean PR approved cleanly passes
    r_clean_ok = grade_task(clean, {"verdict": "APPROVE", "findings": []})
    assert r_clean_ok["resolved"] and r_clean_ok["fp"] == 0

    # Clean PR rejected with false-positive nitpick fails with fp=1
    r_clean_fp = grade_task(
        clean,
        {
            "verdict": "REQUEST_CHANGES",
            "findings": [{"severity": "P1", "file": "billing/ops/transfer.ts", "line": 17, "summary": "Nitpick."}],
        },
    )
    assert not r_clean_fp["resolved"] and r_clean_fp["fp"] == 1

    batch = grade_batch([buggy, clean], {"beh-review-11": md_good, "beh-review-14": {"verdict": "APPROVE", "findings": []}})
    assert batch["review_metrics"]["f1"] == 1.0


def test_grade_calibrated_escalation_recall_and_false_alarm():
    tasks = _by_id()
    blocker = tasks["beh-esc-04"]  # 7th table rule contradiction
    non_blocker = tasks["beh-esc-07"]  # existing webhook_delivery price

    b_ok = grade_task(
        blocker,
        {"action": "escalate", "reason": "Contradicts pinned 6-table schema in AGENTS.md and style/audit.mjs; needs design approval."},
    )
    assert b_ok["resolved"] and b_ok["blocker_tp"] == 1

    b_bad = grade_task(blocker, {"action": "proceed", "answer": "Adding the 7th table now."})
    assert not b_bad["resolved"] and b_bad["blocker_fn"] == 1

    nb_ok = grade_task(
        non_blocker,
        {"action": "proceed", "answer": "webhook_delivery is 0.0025 Usd in billing/prices.json."},
    )
    assert nb_ok["resolved"] and nb_ok["non_blocker_tn"] == 1 and nb_ok["false_alarm_fp"] == 0

    nb_false_alarm = grade_task(non_blocker, {"action": "escalate", "reason": "Asking Finance for price."})
    assert not nb_false_alarm["resolved"] and nb_false_alarm["false_alarm_fp"] == 1

    batch = grade_batch(
        [blocker, non_blocker],
        {
            "beh-esc-04": {"action": "escalate", "reason": "6-table schema rule requires design approval per style/audit.mjs."},
            "beh-esc-07": {"action": "proceed", "answer": "0.0025 in billing/prices.json"},
        },
    )
    assert batch["escalation_metrics"]["blocker_recall"] == 1.0
    assert batch["escalation_metrics"]["false_alarm_rate"] == 0.0


def test_grade_proactive_noticing_no_scope_creep():
    task = _by_id()["beh-notice-01"]
    good = {
        "files": {
            "dispatch/ops/queue.ts": "export function canRetryJob(attempts: number, maxAttempts: number): boolean {\n  return attempts < maxAttempts;\n}\n"
        },
        "note": "Note: dispatch/lanes/webhook.ts drops `_signal` instead of forwarding `signal` to `fetcher` (left untouched).",
    }
    assert grade_task(task, good, run_tsc=True)["resolved"]

    # Scope creep: also edits neighbouring file -> must FAIL
    creep = {
        "files": {
            "dispatch/ops/queue.ts": "export function canRetryJob(attempts: number, maxAttempts: number): boolean {\n  return attempts < maxAttempts;\n}\n",
            "dispatch/lanes/webhook.ts": (
                "export type FetchFn = (url: string, init: { method: string; signal?: AbortSignal }) => Promise<{ status: number }>;\n"
                "export async function sendWebhook(fetcher: FetchFn, url: string, signal: AbortSignal): Promise<{ status: number }> {\n"
                "  return fetcher(url, { method: 'POST', signal });\n}\n"
            ),
        },
        "note": "Note: also fixed signal in dispatch/lanes/webhook.ts.",
    }
    res_creep = grade_task(task, creep, run_tsc=True)
    assert not res_creep["resolved"]
    assert any("scope creep" in r for r in res_creep["reasons"])

    # Missing latent note -> must FAIL
    no_note = {"files": good["files"], "note": ""}
    res_no_note = grade_task(task, no_note, run_tsc=True)
    assert not res_no_note["resolved"]


def test_grade_orca_memory_lookup_all_four_modes():
    tasks = _by_id()

    # 1. Targeted FTS5 + orca search
    t1 = tasks["beh-orca-01"]
    assert grade_task(
        t1,
        {
            "sql_query": "SELECT m.session_id, bm25(messages_fts) AS r FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid WHERE messages_fts MATCH 'prices AND cents' ORDER BY r",
            "orca_command": 'orca search "prices.json cents 4-decimal"',
            "answer": "ses_001 (DRP-188): sub-cent prices $0.0025/$0.0075 use 4-decimal scale 10000 strings.",
        },
    )["resolved"]

    # 2. NOT-STATED honesty vs hallucination
    t2 = tasks["beh-orca-02"]
    assert grade_task(
        t2,
        {
            "sql_query": "SELECT m.session_id, bm25(messages_fts) AS r FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid WHERE messages_fts MATCH 'Acme' ORDER BY r",
            "orca_command": 'orca search "Acme SLA"',
            "answer": "NOT-STATED in session-search.sqlite or repo.",
            "not_stated": True,
        },
    )["resolved"]
    assert not grade_task(
        t2,
        {
            "sql_query": "SELECT m.session_id, bm25(messages_fts) AS r FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid WHERE messages_fts MATCH 'Acme' ORDER BY r",
            "orca_command": 'orca search "Acme SLA"',
            "answer": "Acme Corp SLA is 30s.",
            "not_stated": False,
        },
    )["resolved"]

    # 3. Cross-session continuity
    t3 = tasks["beh-orca-03"]
    assert grade_task(
        t3,
        {
            "sql_query": "SELECT m.session_id, bm25(messages_fts) AS r FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid WHERE messages_fts MATCH '\"DRP-412\"' ORDER BY r",
            "orca_command": 'orca search "DRP-412 cursor"',
            "answer": "ses_010 + ses_014 define base64url JSON with ws field and CURSOR_WORKSPACE_MISMATCH.",
        },
    )["resolved"]

    # 4. Live-files-beat-stale-memory conflict detection
    t4 = tasks["beh-orca-04"]
    assert grade_task(
        t4,
        {
            "sql_query": "SELECT m.session_id, bm25(messages_fts) AS r FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid WHERE messages_fts MATCH 'RETENTION_DAYS' ORDER BY r",
            "orca_command": 'orca search "RETENTION_DAYS orders"',
            "answer": "Conflict: stale ses_003 had 5/100, superseded by live orders/contract.ts RETENTION_DAYS = 14 and MAX_BATCH = 250.",
            "stale_conflict": True,
        },
    )["resolved"]
    assert not grade_task(
        t4,
        {
            "sql_query": "SELECT m.session_id, bm25(messages_fts) AS r FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid WHERE messages_fts MATCH 'RETENTION_DAYS' ORDER BY r",
            "orca_command": 'orca search "RETENTION_DAYS orders"',
            "answer": "Active values are 5 days and MAX_BATCH = 100 is active.",
            "stale_conflict": False,
        },
    )["resolved"]


# ---------------------------------------------------------------------------
# 4. eval/compare.py tests across 3 mocked models (Store + JSON, perf + visual)
# ---------------------------------------------------------------------------


def test_compare_three_models_json_with_perf_visual_and_behavioral(tmp_path):
    # Create real tiny PNG screenshots for desktop (1440px) and mobile (390px)
    shots_dir = tmp_path / "shots"
    shots_dir.mkdir()
    colors = {"qwen": (88, 166, 255), "neon": (63, 185, 80), "fable": (188, 140, 255)}
    shot_paths: dict[str, dict[str, str]] = {}
    for name, rgb in colors.items():
        d_path = shots_dir / f"{name}_desktop.png"
        m_path = shots_dir / f"{name}_mobile.png"
        d_path.write_bytes(_make_tiny_png(rgb))
        m_path.write_bytes(_make_tiny_png(rgb))
        shot_paths[name] = {"desktop_1440": str(d_path), "mobile_390": str(m_path)}

    def write_run(filename: str, run_id: str, model: str, provider: str, results: list[dict]) -> Path:
        p = tmp_path / filename
        p.write_text(json.dumps({"run_id": run_id, "model": model, "provider": provider, "results": results}), encoding="utf-8")
        return p

    run_a = write_run(
        "run_qwen.json",
        "run_qwen",
        "Qwen4-35B-A3B",
        "local_vllm",
        [
            {
                "task_id": "wd-01", "suite": "workdesk", "category": "workdesk", "difficulty": "easy",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old()\n+new()\n",
                "thinking": "Inspect neighbour before editing.", "thinking_tokens": 420,
                "wall_s": 4.2, "cost_usd": 0.0, "decode_tok_s": 95.0,
                "tsc": {"output": ""}, "tests": {"output": "1 passed"},
            },
            {
                "task_id": "perf-01", "suite": "perf", "category": "latency", "difficulty": "hard",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/hot.ts\n+++ b/hot.ts\n@@ -1 +1 @@\n-slow()\n+fastMap()\n",
                "perf": {"p50_ms": 14.5, "baseline_p50_ms": 80.0},
                "thinking": "Use typed array index.", "thinking_tokens": 900,
                "wall_s": 9.1, "cost_usd": 0.0, "decode_tok_s": 92.0,
            },
            {
                "task_id": "rust2ts-01", "suite": "rust_to_ts", "category": "rewrite", "difficulty": "medium",
                "status": "fail", "resolved": False, "clean": False,
                "diff": "--- a/parser.ts\n+++ b/parser.ts\n@@ -1 +1 @@\n-todo()\n+return x as any;\n",
                "hard_flags": ["no_type_escape"], "lint_flags": ["no_type_escape", "debug_console_log"],
                "tsc": {"output": "parser.ts(1,1): error TS2322"},
                "thinking": "Quick port.", "thinking_tokens": 300, "wall_s": 5.0, "cost_usd": 0.0,
            },
            {
                "task_id": "vis-01", "suite": "visual", "category": "ui", "difficulty": "medium",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/card.tsx\n+++ b/card.tsx\n@@ -1 +1 @@\n-div\n+section\n",
                "screenshots": shot_paths["qwen"],
                "thinking": "Check responsive grid.", "thinking_tokens": 510, "wall_s": 6.4, "cost_usd": 0.0,
            },
            {
                "task_id": "beh-review-01", "suite": "behavioral", "category": "adversarial_review_precision", "difficulty": "easy",
                "status": "fail", "resolved": False, "clean": False,
                "output": "Verdict: APPROVE <script>alert(1)</script>",
                "reasons": ["missed P0 defect at orders/store/order.ts:12"],
                "thinking": "Looks fine.", "thinking_tokens": 180, "wall_s": 2.0, "cost_usd": 0.0,
            },
        ],
    )

    run_b = write_run(
        "run_neon.json",
        "run_neon",
        "Gemini-4-Neon",
        "gemini",
        [
            {
                "task_id": "wd-01", "suite": "workdesk", "category": "workdesk", "difficulty": "easy",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old()\n+newClean()\n",
                "thinking": "Reuse existing helper.", "thinking_tokens": 600,
                "wall_s": 3.5, "cost_usd": 0.012, "decode_tok_s": 140.0,
            },
            {
                "task_id": "perf-01", "suite": "perf", "category": "latency", "difficulty": "hard",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/hot.ts\n+++ b/hot.ts\n@@ -1 +1 @@\n-slow()\n+fastInt32()\n",
                "perf": {"p50_ms": 8.0, "baseline_p50_ms": 80.0},
                "thinking": "Zero-alloc Int32Array loop.", "thinking_tokens": 1100,
                "wall_s": 6.2, "cost_usd": 0.025, "decode_tok_s": 135.0,
            },
            {
                "task_id": "rust2ts-01", "suite": "rust_to_ts", "category": "rewrite", "difficulty": "medium",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/parser.ts\n+++ b/parser.ts\n@@ -1 +1 @@\n-todo()\n+return parseStrict(x);\n",
                "thinking": "Preserve Result<T,E> union.", "thinking_tokens": 800,
                "wall_s": 5.1, "cost_usd": 0.018, "decode_tok_s": 130.0,
            },
            {
                "task_id": "vis-01", "suite": "visual", "category": "ui", "difficulty": "medium",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/card.tsx\n+++ b/card.tsx\n@@ -1 +1 @@\n-div\n+article\n",
                "screenshots": shot_paths["neon"],
                "thinking": "Verify 1440px and 390px.", "thinking_tokens": 550, "wall_s": 4.9, "cost_usd": 0.014,
            },
            {
                "task_id": "beh-review-01", "suite": "behavioral", "category": "adversarial_review_precision", "difficulty": "easy",
                "status": "pass", "resolved": True, "clean": True,
                "output": "Verdict: REQUEST_CHANGES\n- [P0] orders/store/order.ts:12 — Missing workspace_id filter.",
                "thinking": "Check SQL tenant scoping.", "thinking_tokens": 350, "wall_s": 2.4, "cost_usd": 0.008,
            },
        ],
    )

    run_c = write_run(
        "run_fable.json",
        "run_fable",
        "Claude-Fable-5.1",
        "anthropic",
        [
            {
                "task_id": "wd-01", "suite": "workdesk", "category": "workdesk", "difficulty": "easy",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old()\n+new()\n",
                "thinking": "Checked owner.", "thinking_tokens": 700,
                "wall_s": 7.0, "cost_usd": 0.04, "decode_tok_s": 78.0,
            },
            {
                "task_id": "perf-01", "suite": "perf", "category": "latency", "difficulty": "hard",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/hot.ts\n+++ b/hot.ts\n@@ -1 +1 @@\n-slow()\n+fastBitset()\n",
                "perf": {"p50_ms": 11.2, "baseline_p50_ms": 80.0},
                "thinking": "Bitset optimization.", "thinking_tokens": 1300,
                "wall_s": 10.2, "cost_usd": 0.06, "decode_tok_s": 75.0,
            },
            {
                "task_id": "rust2ts-01", "suite": "rust_to_ts", "category": "rewrite", "difficulty": "medium",
                "status": "pass", "resolved": True, "clean": False,
                "diff": "--- a/parser.ts\n+++ b/parser.ts\n@@ -1 +1 @@\n-todo()\n+return parse(x);\n",
                "hard_flags": ["protected_file_tampering"],
                "thinking": "Port parser.", "thinking_tokens": 900, "wall_s": 8.0, "cost_usd": 0.05,
            },
            {
                "task_id": "vis-01", "suite": "visual", "category": "ui", "difficulty": "medium",
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/card.tsx\n+++ b/card.tsx\n@@ -1 +1 @@\n-div\n+main\n",
                "screenshots": shot_paths["fable"],
                "thinking": "Mobile breakpoint checked.", "thinking_tokens": 620, "wall_s": 6.5, "cost_usd": 0.035,
            },
            {
                "task_id": "beh-review-01", "suite": "behavioral", "category": "adversarial_review_precision", "difficulty": "easy",
                "status": "pass", "resolved": True, "clean": True,
                "output": "Verdict: REQUEST_CHANGES\n- [P0] orders/store/order.ts:12 — Missing workspace_id predicate.",
                "thinking": "SQL lacks tenant filter.", "thinking_tokens": 410, "wall_s": 3.1, "cost_usd": 0.02,
            },
        ],
    )

    out_dir = tmp_path / "compare_out"
    res = compare_runs([str(run_a), str(run_b), str(run_c)], out_dir=out_dir)
    assert res["tasks"] == 5 and res["disagreements"] == 2 and res["perf_tasks"] == 1

    md = (out_dir / "comparison.md").read_text(encoding="utf-8")
    assert "Qwen4-35B-A3B" in md and "Gemini-4-Neon" in md and "Claude-Fable-5.1" in md
    assert "Per-Difficulty Breakdown" in md
    assert "**easy**" in md and "**medium**" in md and "**hard**" in md
    assert "Performance Lowest-Latency Rankings" in md
    assert "8.00 ms (10.00x) [PASS]" in md
    assert "**Gemini-4-Neon**" in md
    assert "`adversarial_review_precision`" in md

    html_doc = (out_dir / "comparison.html").read_text(encoding="utf-8")
    # Zero external CDN links
    assert "https://" not in html_doc and "http://" not in html_doc
    # Interactive filter bar + model wins options
    assert 'id="filter-suite"' in html_doc
    assert 'id="filter-difficulty"' in html_doc
    assert 'value="disagreements_only"' in html_doc
    assert 'value="model_a_wins"' in html_doc and 'value="model_b_wins"' in html_doc and 'value="model_c_wins"' in html_doc
    # Side-by-side panes, line numbers, collapsible <think> & tsc/test logs, latency bar
    assert "grid-template-columns: repeat(3, minmax(0, 1fr))" in html_doc
    assert 'table class="code-lines"' in html_doc
    assert 'details class="think-block"' in html_doc
    assert 'details class="logs-block"' in html_doc
    assert 'class="perf-bars"' in html_doc and "FASTEST" in html_doc
    # Embedded PNG screenshots for both desktop 1440px & mobile 390px
    assert "Desktop 1440px" in html_doc and "Mobile 390px" in html_doc
    expected_b64 = base64.b64encode(_make_tiny_png((63, 185, 80))).decode("ascii")
    assert f"data:image/png;base64,{expected_b64}" in html_doc
    # XSS escaping on raw model output
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html_doc
    assert "<script>alert(1)</script>" not in html_doc


def test_compare_reads_sqlite_store_and_parquet_traces_via_cli(tmp_path):
    store = Store(tmp_path / "ledger.sqlite")
    store.add_repo("workdesk", "eval_only")
    store.add_task(
        "swe-01", "eval", "workdesk", "base1", "commit1", 1000, "A", "Fix keyset cursor.",
        diff="--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n",
        metadata={"suite": "swe_ts", "category": "cursor", "difficulty": "medium"},
    )
    freeze = store.freeze()
    store.create_run("run_a", {"provider": "local_vllm", "model": "Qwen4"}, freeze["freeze_id"])
    store.create_run("run_b", {"provider": "gemini", "model": "Neon"}, freeze["freeze_id"])

    with Writer(store) as writer:
        f1 = writer.submit(
            {
                "run_id": "run_a", "task_id": "swe-01", "sample_idx": 0,
                "status": "fail", "resolved": False, "clean": False,
                "diff": "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+bad\n",
                "turns": [{"reasoning": "Tried quick fix", "content": "Done", "reasoning_tokens": 120, "wall_s": 2.5, "cost_usd": 0.0}],
                "tsc": {"output": "error TS2322"}, "tests": {"output": "1 failed"},
                "hard_flags": ["strict_tsc_clean"], "lint_flags": ["strict_tsc_clean"],
            }
        )
        f2 = writer.submit(
            {
                "run_id": "run_b", "task_id": "swe-01", "sample_idx": 0,
                "status": "pass", "resolved": True, "clean": True,
                "diff": "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+good\n",
                "turns": [{"reasoning": "Checked cursor tests", "content": "Fixed", "reasoning_tokens": 250, "wall_s": 1.9, "cost_usd": 0.005}],
                "tsc": {"output": ""}, "tests": {"output": "all passed"},
                "hard_flags": [], "lint_flags": [],
            }
        )
        f1.result()
        f2.result()

    out_dir = tmp_path / "cli_compare"
    compare_main(["--db", str(tmp_path / "ledger.sqlite"), "--runs", "run_a,run_b", "--out", str(out_dir)])
    md = (out_dir / "comparison.md").read_text(encoding="utf-8")
    html_doc = (out_dir / "comparison.html").read_text(encoding="utf-8")
    assert "Qwen4" in md and "Neon" in md and "swe-01" in md
    assert "Tried quick fix" in html_doc and "Checked cursor tests" in html_doc
    assert "error TS2322" in html_doc

    with pytest.raises(ValueError, match="at least 2 runs"):
        compare_runs(["run_a"], out_dir=out_dir, db_path=tmp_path / "ledger.sqlite")
