"""Side-by-side model comparison & interactive dark-mode output viewer.

Usage:
    python -m eval.compare --db ledger.sqlite --runs run_a,run_b,run_c --out runs/compare_v1/
    python -m eval.compare --runs run_a.json,run_b.json --out runs/compare_v1/
"""

from __future__ import annotations

import argparse
import base64
import html
import json
import math
import re
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

from store import Store

from .report import summarize

DIFFICULTY_ORDER = ("easy", "medium", "hard")


# ---------------------------------------------------------------------------
# Helpers: safe extraction, image embedding, diff line stats
# ---------------------------------------------------------------------------


def _fmt_pct(val: float | None) -> str:
    return "NOT-STATED" if val is None else f"{val * 100:.1f}%"


def _fmt_float(val: float | None, digits: int = 2, suffix: str = "") -> str:
    return "NOT-STATED" if val is None else f"{val:.{digits}f}{suffix}"


def _fmt_int(val: int | None) -> str:
    return "NOT-STATED" if val is None else f"{val:,}"


def _count_diff_loc(diff: str) -> int:
    count = 0
    for line in diff.splitlines():
        if (line.startswith("+") and not line.startswith("+++")) or (
            line.startswith("-") and not line.startswith("---")
        ):
            count += 1
    return count


_DATA_URI_RE = re.compile(r"data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+")
_BASE64_PNG_RE = re.compile(r"iVBOR[A-Za-z0-9+/=]+")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def _resolve_png_data_uri(value: Any, base_dir: Path | None = None) -> str | None:
    """Embed a screenshot as an allowlisted image data URI, or drop it.

    Inline payloads are matched before any filesystem probe (a long base64 string is not a path),
    and a file is embedded only when it really is a PNG, so a results file cannot smuggle markup
    or arbitrary host files into the report.
    """
    if not value or not isinstance(value, str):
        return None
    raw = value.strip()
    if raw.startswith("data:"):
        return raw if _DATA_URI_RE.fullmatch(raw) else None
    if _BASE64_PNG_RE.fullmatch(raw):
        return f"data:image/png;base64,{raw}"
    try:
        candidate = Path(raw)
        if not candidate.is_absolute() and base_dir is not None:
            candidate = base_dir / candidate
        data = candidate.read_bytes() if candidate.is_file() else b""
    except (OSError, ValueError):
        return None
    if not data.startswith(_PNG_MAGIC):
        return None
    return f"data:image/png;base64,{base64.b64encode(data).decode('ascii')}"


def _extract_screenshots(record: dict[str, Any], base_dir: Path | None = None) -> dict[str, str]:
    raw_shots = record.get("screenshots") or (record.get("visual") or {}).get("screenshots") or record.get("visual") or {}
    if not isinstance(raw_shots, dict):
        return {}
    out: dict[str, str] = {}
    desktop_raw = (
        raw_shots.get("desktop_1440")
        or raw_shots.get("desktop")
        or raw_shots.get("1440")
        or raw_shots.get("desktop_png")
    )
    mobile_raw = (
        raw_shots.get("mobile_390")
        or raw_shots.get("mobile")
        or raw_shots.get("390")
        or raw_shots.get("mobile_png")
    )
    desktop_uri = _resolve_png_data_uri(desktop_raw, base_dir)
    mobile_uri = _resolve_png_data_uri(mobile_raw, base_dir)
    if desktop_uri:
        out["desktop_1440"] = desktop_uri
    if mobile_uri:
        out["mobile_390"] = mobile_uri
    return out


def _extract_perf(record: dict[str, Any], task_meta: dict[str, Any]) -> dict[str, float | None]:
    perf_block = record.get("perf") if isinstance(record.get("perf"), dict) else {}
    p50 = perf_block.get("p50_ms", record.get("p50_ms", record.get("latency_ms")))
    p95 = perf_block.get("p95_ms", record.get("p95_ms"))
    baseline = perf_block.get(
        "baseline_p50_ms",
        record.get("baseline_p50_ms", task_meta.get("baseline_p50_ms")),
    )
    speedup = perf_block.get("speedup", record.get("speedup"))
    p50_f = float(p50) if p50 is not None else None
    p95_f = float(p95) if p95 is not None else None
    base_f = float(baseline) if baseline is not None else None
    speedup_f = float(speedup) if speedup is not None else None
    if speedup_f is None and p50_f is not None and p50_f > 0 and base_f is not None and base_f > 0:
        speedup_f = base_f / p50_f
    return {"p50_ms": p50_f, "p95_ms": p95_f, "baseline_p50_ms": base_f, "speedup": speedup_f}


def _normalize_record(
    raw: dict[str, Any], task_meta: dict[str, Any] | None = None, base_dir: Path | None = None
) -> dict[str, Any]:
    meta = task_meta or {}
    turns = raw.get("turns") if isinstance(raw.get("turns"), list) else []

    # Reasoning / <think> trace
    thinking_parts = [str(t.get("reasoning")) for t in turns if t.get("reasoning")]
    thinking = str(raw.get("thinking") or raw.get("reasoning") or "\n\n---\n\n".join(thinking_parts)).strip()

    # Final text output (for review, escalation, memory, notes, etc.)
    turn_contents = [str(t.get("content")) for t in turns if t.get("content")]
    output = str(raw.get("output") or raw.get("response") or (turn_contents[-1] if turn_contents else "")).strip()

    diff = str(raw.get("diff") or "")
    diff_loc = raw.get("diff_loc")
    if diff_loc is None:
        diff_loc = _count_diff_loc(diff) if diff else 0

    # Token / cost / timing aggregation across turns or top-level fields
    def sum_turn_field(field_name: str, fallback_key: str | None = None) -> float | None:
        vals = [t[field_name] for t in turns if t.get(field_name) is not None]
        if vals:
            return sum(vals)
        top = raw.get(fallback_key or field_name)
        return float(top) if top is not None else None

    thinking_tokens_f = sum_turn_field("reasoning_tokens", "thinking_tokens")
    thinking_tokens = int(thinking_tokens_f) if thinking_tokens_f is not None else None
    cost_usd = sum_turn_field("cost_usd")
    wall_s = sum_turn_field("wall_s")
    decode_vals = [float(t["decode_tok_s"]) for t in turns if t.get("decode_tok_s") is not None]
    if not decode_vals and raw.get("decode_tok_s") is not None:
        decode_vals = [float(raw["decode_tok_s"])]
    decode_tok_s = statistics.median(decode_vals) if decode_vals else None

    hard_flags = list(raw.get("hard_flags") or [])
    lint_flags = list(raw.get("lint_flags") or hard_flags)
    soft_flags = [f for f in lint_flags if f not in hard_flags]

    # Tool / verifier logs
    tsc_block = raw.get("tsc")
    tsc_output = (
        tsc_block.get("output", "") if isinstance(tsc_block, dict) else str(raw.get("tsc_output") or "")
    ).strip()
    tests_block = raw.get("tests")
    test_output = (
        tests_block.get("output", "")
        if isinstance(tests_block, dict)
        else str(raw.get("test_output") or raw.get("verify_output") or "")
    ).strip()
    audit_block = raw.get("audit")
    audit_output = (
        audit_block.get("output", "") if isinstance(audit_block, dict) else str(raw.get("audit_output") or "")
    ).strip()
    reasons = raw.get("reasons") or ([] if not raw.get("error") else [str(raw["error"])])

    suite = str(raw.get("suite") or meta.get("suite") or "unknown")
    category = str(raw.get("category") or meta.get("category") or suite)
    difficulty = str(raw.get("difficulty") or meta.get("difficulty") or "unknown").lower()

    status = str(raw.get("status") or ("pass" if raw.get("resolved") else "fail"))
    resolved = bool(raw.get("resolved", status == "pass"))
    clean = bool(raw.get("clean", resolved and not hard_flags))

    return {
        "task_id": str(raw["task_id"]),
        "sample_idx": int(raw.get("sample_idx", 0)),
        "suite": suite,
        "category": category,
        "difficulty": difficulty,
        "status": status,
        "resolved": resolved,
        "clean": clean,
        "diff": diff,
        "output": output,
        "thinking": thinking,
        "diff_loc": int(diff_loc),
        "hard_flags": hard_flags,
        "soft_flags": soft_flags,
        "lint_flags": lint_flags,
        "thinking_tokens": thinking_tokens,
        "cost_usd": cost_usd,
        "wall_s": wall_s,
        "decode_tok_s": decode_tok_s,
        "tsc_output": tsc_output,
        "test_output": test_output,
        "audit_output": audit_output,
        "reasons": [str(r) for r in reasons],
        "perf": _extract_perf(raw, meta),
        "screenshots": _extract_screenshots(raw, base_dir),
    }


# ---------------------------------------------------------------------------
# Run loaders (Store SQLite+Parquet OR direct JSON)
# ---------------------------------------------------------------------------


def load_run_from_json(path: str | Path) -> dict[str, Any]:
    file_path = Path(path).resolve()
    data = json.loads(file_path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        run_id = file_path.stem
        model = run_id
        provider = "json"
        freeze_id = None
        raw_rows = data
    elif isinstance(data, dict):
        run_id = str(data.get("run_id") or file_path.stem)
        model = str(data.get("model") or run_id)
        provider = str(data.get("provider") or "json")
        freeze_id = data.get("freeze_id")
        raw_rows = data.get("results") or data.get("tasks") or []
    else:
        raise ValueError(f"Unsupported JSON run format in {file_path}")

    samples = [_normalize_record(row, base_dir=file_path.parent) for row in raw_rows]
    by_task: dict[str, dict[str, Any]] = {}
    for s in samples:
        if s["task_id"] not in by_task or s["sample_idx"] < by_task[s["task_id"]]["sample_idx"]:
            by_task[s["task_id"]] = s
    return {
        "run_id": run_id,
        "label": model,
        "model": model,
        "provider": provider,
        "freeze_id": freeze_id,
        "samples": samples,
        "by_task": by_task,
    }


def load_run_from_store(store: Store, run_id: str, *, split: str = "eval") -> dict[str, Any]:
    with store.connect(readonly=True) as conn:
        run_row = conn.execute("SELECT config_json, freeze_id FROM eval_runs WHERE run_id=?", (run_id,)).fetchone()
        if run_row is None:
            raise KeyError(f"run_id not found in store: {run_id}")
        config = json.loads(run_row[0])
        task_rows = conn.execute("SELECT task_id, metadata_json FROM tasks WHERE split=?", (split,)).fetchall()
        task_meta = {r["task_id"]: json.loads(r["metadata_json"]) for r in task_rows}

    result_rows = store.results(run_id, split)
    samples: list[dict[str, Any]] = []
    for row in result_rows:
        trace = store.load_trace(row["shard_id"], row["shard_row"])
        merged = {**trace, "status": row["status"], "resolved": bool(row["resolved"]), "clean": bool(row["clean"]),
                  "task_id": row["task_id"], "sample_idx": row["sample_idx"]}
        samples.append(_normalize_record(merged, task_meta.get(row["task_id"], {}), base_dir=store.path.parent))

    by_task: dict[str, dict[str, Any]] = {}
    for s in samples:
        if s["task_id"] not in by_task or s["sample_idx"] < by_task[s["task_id"]]["sample_idx"]:
            by_task[s["task_id"]] = s

    model = str(config.get("model") or run_id)
    provider = str(config.get("provider") or "unknown")
    return {
        "run_id": run_id,
        "label": model,
        "model": model,
        "provider": provider,
        "freeze_id": run_row[1],
        "samples": samples,
        "by_task": by_task,
    }


def load_runs(
    run_specs: list[str], *, db_path: str | Path | None = None, split: str = "eval"
) -> list[dict[str, Any]]:
    if len(run_specs) < 2:
        raise ValueError("compare requires at least 2 runs")
    store: Store | None = None
    loaded: list[dict[str, Any]] = []
    for spec in run_specs:
        candidate = Path(spec)
        if candidate.is_file() and candidate.suffix.lower() == ".json":
            loaded.append(load_run_from_json(candidate))
        else:
            if db_path is None:
                raise ValueError(f"Run {spec!r} is not a JSON file; provide --db to load from SQLite store")
            if store is None:
                store = Store(db_path)
            loaded.append(load_run_from_store(store, spec, split=split))
    # Disambiguate duplicate model labels cleanly by appending run_id.
    label_counts = defaultdict(int)
    for r in loaded:
        label_counts[r["label"]] += 1
    for r in loaded:
        if label_counts[r["label"]] > 1:
            r["label"] = f"{r['label']} ({r['run_id']})"
    return loaded


# ---------------------------------------------------------------------------
# Comparison analytics
# ---------------------------------------------------------------------------


def _subset_metrics(samples: list[dict[str, Any]]) -> dict[str, Any]:
    if not samples:
        return {"tasks": 0, "pass@1": None, "clean@1": None, "infra_errors": 0}
    summary = summarize(samples, k=1)
    return {
        "tasks": summary["tasks"],
        "pass@1": summary["pass@1"],
        "clean@1": summary["clean@1"],
        "infra_errors": summary["infra_errors"],
    }


def compute_comparison(runs: list[dict[str, Any]]) -> dict[str, Any]:
    task_index: dict[str, dict[str, str]] = {}
    for run in runs:
        for tid, rec in run["by_task"].items():
            if tid not in task_index:
                task_index[tid] = {
                    "task_id": tid,
                    "suite": rec["suite"],
                    "category": rec["category"],
                    "difficulty": rec["difficulty"],
                }

    diff_rank = {d: i for i, d in enumerate(DIFFICULTY_ORDER)}
    ordered_tasks = sorted(
        task_index.values(),
        key=lambda t: (t["suite"], diff_rank.get(t["difficulty"], 99), t["category"], t["task_id"]),
    )

    suites = sorted({t["suite"] for t in ordered_tasks})
    categories = sorted({t["category"] for t in ordered_tasks})
    difficulties = [d for d in DIFFICULTY_ORDER if any(t["difficulty"] == d for t in ordered_tasks)] + sorted(
        {t["difficulty"] for t in ordered_tasks if t["difficulty"] not in DIFFICULTY_ORDER}
    )

    run_summaries: list[dict[str, Any]] = []
    for run in runs:
        samples = run["samples"]
        overall = _subset_metrics(samples)
        diff_locs = [r["diff_loc"] for r in run["by_task"].values() if r["diff_loc"] > 0]
        hard_flag_count = sum(len(r["hard_flags"]) for r in run["by_task"].values())
        soft_flag_count = sum(len(r["soft_flags"]) for r in run["by_task"].values())
        think_vals = [r["thinking_tokens"] for r in run["by_task"].values() if r["thinking_tokens"] is not None]
        cost_vals = [r["cost_usd"] for r in run["by_task"].values() if r["cost_usd"] is not None]
        wall_vals = [r["wall_s"] for r in run["by_task"].values() if r["wall_s"] is not None]
        toks_vals = [r["decode_tok_s"] for r in run["by_task"].values() if r["decode_tok_s"] is not None]

        run_summaries.append(
            {
                "run_id": run["run_id"],
                "label": run["label"],
                "model": run["model"],
                "provider": run["provider"],
                **overall,
                "avg_diff_loc": (sum(diff_locs) / len(diff_locs)) if diff_locs else None,
                "hard_flags": hard_flag_count,
                "soft_flags": soft_flag_count,
                "total_flags": hard_flag_count + soft_flag_count,
                "thinking_tokens": sum(think_vals) if think_vals else None,
                "total_cost_usd": sum(cost_vals) if cost_vals else None,
                "avg_wall_s": (sum(wall_vals) / len(wall_vals)) if wall_vals else None,
                "median_decode_tok_s": statistics.median(toks_vals) if toks_vals else None,
                "by_difficulty": {
                    d: _subset_metrics([s for s in samples if s["difficulty"] == d]) for d in difficulties
                },
                "by_suite": {
                    s_name: _subset_metrics([s for s in samples if s["suite"] == s_name]) for s_name in suites
                },
                "by_category": {
                    c: _subset_metrics([s for s in samples if s["category"] == c]) for c in categories
                },
            }
        )

    # Task rows + disagreement & perf latency rankings
    task_rows: list[dict[str, Any]] = []
    perf_rows: list[dict[str, Any]] = []
    perf_wins: dict[str, int] = {r["run_id"]: 0 for r in runs}
    perf_speedups: dict[str, list[float]] = {r["run_id"]: [] for r in runs}
    perf_latencies: dict[str, list[float]] = {r["run_id"]: [] for r in runs}

    for meta in ordered_tasks:
        tid = meta["task_id"]
        per_run = {r["run_id"]: r["by_task"].get(tid) for r in runs}
        present = [rec for rec in per_run.values() if rec is not None]
        resolved_set = {rec["resolved"] for rec in present}
        clean_set = {rec["clean"] for rec in present}
        disagreement = len(resolved_set) > 1 or len(clean_set) > 1

        winners: list[str] = []
        if len(resolved_set) > 1:
            winners = [rid for rid, rec in per_run.items() if rec and rec["resolved"]]
        elif len(clean_set) > 1:
            winners = [rid for rid, rec in per_run.items() if rec and rec["clean"]]

        # Perf latency ranking for this task
        has_perf = meta["suite"] == "perf" or any(
            rec and rec["perf"]["p50_ms"] is not None for rec in per_run.values()
        )
        perf_entry: dict[str, Any] | None = None
        if has_perf:
            ranked_models = []
            baseline_ms = None
            for r in runs:
                rec = per_run[r["run_id"]]
                if not rec:
                    continue
                p50 = rec["perf"]["p50_ms"]
                base = rec["perf"]["baseline_p50_ms"]
                sp = rec["perf"]["speedup"]
                if base is not None and baseline_ms is None:
                    baseline_ms = base
                if p50 is not None:
                    ranked_models.append(
                        {
                            "run_id": r["run_id"],
                            "label": r["label"],
                            "resolved": rec["resolved"],
                            "p50_ms": p50,
                            "p95_ms": rec["perf"]["p95_ms"],
                            "speedup": sp,
                        }
                    )
                    if rec["resolved"]:
                        perf_latencies[r["run_id"]].append(p50)
                        if sp is not None and sp > 0:
                            perf_speedups[r["run_id"]].append(sp)
            # Sort: passing models first by lowest p50_ms, then failing models by p50_ms
            ranked_models.sort(key=lambda x: (0 if x["resolved"] else 1, x["p50_ms"]))
            fastest_valid = next((m for m in ranked_models if m["resolved"]), None)
            if fastest_valid:
                perf_wins[fastest_valid["run_id"]] += 1
                if not winners:
                    winners = [fastest_valid["run_id"]]
            perf_entry = {
                "task_id": tid,
                "difficulty": meta["difficulty"],
                "baseline_p50_ms": baseline_ms,
                "ranked": ranked_models,
                "fastest_run_id": fastest_valid["run_id"] if fastest_valid else None,
            }
            perf_rows.append(perf_entry)

        task_rows.append(
            {
                **meta,
                "per_run": per_run,
                "disagreement": disagreement,
                "winners": winners,
                "perf_ranking": perf_entry,
            }
        )

    perf_summary = []
    for r in runs:
        rid = r["run_id"]
        sps = perf_speedups[rid]
        lats = perf_latencies[rid]
        geomean = math.exp(sum(math.log(x) for x in sps) / len(sps)) if sps else None
        perf_summary.append(
            {
                "run_id": rid,
                "label": r["label"],
                "fastest_wins": perf_wins[rid],
                "passing_perf_tasks": len(lats),
                "median_p50_ms": statistics.median(lats) if lats else None,
                "geomean_speedup": geomean,
            }
        )
    perf_summary.sort(
        key=lambda x: (
            -x["fastest_wins"],
            x["median_p50_ms"] if x["median_p50_ms"] is not None else float("inf"),
        )
    )

    return {
        "runs": runs,
        "run_summaries": run_summaries,
        "suites": suites,
        "categories": categories,
        "difficulties": difficulties,
        "tasks": task_rows,
        "perf_rows": perf_rows,
        "perf_summary": perf_summary,
        "freeze_note": _freeze_note(runs),
    }


def _freeze_note(runs: list[dict[str, Any]]) -> str | None:
    """Runs graded against different benchmark freezes are not directly comparable; say so up front."""
    freezes = {r.get("freeze_id") for r in runs}
    if len(freezes) < 2:
        return None
    named = ", ".join(f"{r['label']}={'NOT-STATED' if r.get('freeze_id') is None else r['freeze_id']}" for r in runs)
    return f"Runs come from different benchmark freezes ({named}); task sets and gold data may differ."


# ---------------------------------------------------------------------------
# Markdown renderer (comparison.md)
# ---------------------------------------------------------------------------


def render_markdown(data: dict[str, Any], *, title: str = "DripWaves Model Comparison") -> str:
    summaries = data["run_summaries"]
    lines: list[str] = [f"# {title}", ""]
    if data.get("freeze_note"):
        lines += [f"> **Warning:** {data['freeze_note']}", ""]

    # 1. Overall Leaderboard
    lines.append("## Overall Summary")
    lines.append("")
    lines.append(
        "| Model | Run ID | Provider | Tasks | pass@1 | clean@1 | Avg Diff LOC | Drip Flags (H/S) | Thinking Tokens | Cost (USD) | Avg Wall (s) | Decode (tok/s) | Infra Err |"
    )
    lines.append("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for s in summaries:
        flags_str = f"{s['hard_flags']}/{s['soft_flags']}"
        cost_str = "NOT-STATED" if s["total_cost_usd"] is None else f"${s['total_cost_usd']:.4f}"
        lines.append(
            f"| {s['label']} | `{s['run_id']}` | {s['provider']} | {s['tasks']} | "
            f"{_fmt_pct(s['pass@1'])} | {_fmt_pct(s['clean@1'])} | {_fmt_float(s['avg_diff_loc'], 1)} | "
            f"{flags_str} | {_fmt_int(s['thinking_tokens'])} | {cost_str} | "
            f"{_fmt_float(s['avg_wall_s'], 2, 's')} | {_fmt_float(s['median_decode_tok_s'], 1)} | {s['infra_errors']} |"
        )
    lines.append("")

    # 2. Per-Difficulty Breakdown
    if data["difficulties"]:
        lines.append("## Per-Difficulty Breakdown (pass@1 / clean@1)")
        lines.append("")
        header = "| Difficulty | " + " | ".join(s["label"] for s in summaries) + " |"
        sep = "|---|" + "|".join("---:" for _ in summaries) + "|"
        lines.extend([header, sep])
        for diff in data["difficulties"]:
            cells = []
            for s in summaries:
                m = s["by_difficulty"][diff]
                cells.append(f"{_fmt_pct(m['pass@1'])} / {_fmt_pct(m['clean@1'])} (n={m['tasks']})")
            lines.append(f"| **{diff}** | " + " | ".join(cells) + " |")
        lines.append("")

    # 3. Per-Suite Breakdown
    if data["suites"]:
        lines.append("## Per-Suite Breakdown (pass@1 / clean@1)")
        lines.append("")
        header = "| Suite | " + " | ".join(s["label"] for s in summaries) + " |"
        sep = "|---|" + "|".join("---:" for _ in summaries) + "|"
        lines.extend([header, sep])
        for suite in data["suites"]:
            cells = []
            for s in summaries:
                m = s["by_suite"][suite]
                cells.append(f"{_fmt_pct(m['pass@1'])} / {_fmt_pct(m['clean@1'])} (n={m['tasks']})")
            lines.append(f"| `{suite}` | " + " | ".join(cells) + " |")
        lines.append("")

    # 4. Per-Category Breakdown
    if data["categories"]:
        lines.append("## Per-Category Breakdown (pass@1 / clean@1)")
        lines.append("")
        header = "| Category | " + " | ".join(s["label"] for s in summaries) + " |"
        sep = "|---|" + "|".join("---:" for _ in summaries) + "|"
        lines.extend([header, sep])
        for cat in data["categories"]:
            cells = []
            for s in summaries:
                m = s["by_category"][cat]
                cells.append(f"{_fmt_pct(m['pass@1'])} / {_fmt_pct(m['clean@1'])} (n={m['tasks']})")
            lines.append(f"| `{cat}` | " + " | ".join(cells) + " |")
        lines.append("")

    # 5. Performance Lowest-Latency Rankings
    if data["perf_rows"]:
        lines.append("## Performance Lowest-Latency Rankings")
        lines.append("")
        lines.append("| Rank | Model | Fastest Wins | Passing Perf Tasks | Median p50 (ms) | Geomean Speedup |")
        lines.append("|---:|---|---:|---:|---:|---:|")
        for idx, ps in enumerate(data["perf_summary"], 1):
            sp_str = "NOT-STATED" if ps["geomean_speedup"] is None else f"{ps['geomean_speedup']:.2f}x"
            lines.append(
                f"| {idx} | {ps['label']} | {ps['fastest_wins']} | {ps['passing_perf_tasks']} | "
                f"{_fmt_float(ps['median_p50_ms'], 2, ' ms')} | {sp_str} |"
            )
        lines.append("")
        header = (
            "| Task | Difficulty | Baseline p50 | "
            + " | ".join(s["label"] for s in summaries)
            + " | Fastest Passing |"
        )
        sep = "|---|---|---:|" + "|".join("---:" for _ in summaries) + "|---|"
        lines.extend([header, sep])
        label_by_id = {s["run_id"]: s["label"] for s in summaries}
        for pr in data["perf_rows"]:
            by_id = {m["run_id"]: m for m in pr["ranked"]}
            cells = []
            for s in summaries:
                m = by_id.get(s["run_id"])
                if not m:
                    cells.append("—")
                else:
                    tag = "PASS" if m["resolved"] else "FAIL"
                    sp = f" ({m['speedup']:.2f}x)" if m["speedup"] is not None else ""
                    cells.append(f"{m['p50_ms']:.2f} ms{sp} [{tag}]")
            winner = label_by_id.get(pr["fastest_run_id"], "None") if pr["fastest_run_id"] else "None"
            lines.append(
                f"| `{pr['task_id']}` | {pr['difficulty']} | {_fmt_float(pr['baseline_p50_ms'], 2, ' ms')} | "
                + " | ".join(cells)
                + f" | **{winner}** |"
            )
        lines.append("")

    # 6. Disagreements Table
    disagreements = [t for t in data["tasks"] if t["disagreement"]]
    lines.append(f"## Task Disagreements ({len(disagreements)} / {len(data['tasks'])})")
    lines.append("")
    if disagreements:
        header = "| Task | Suite | Category | Difficulty | " + " | ".join(s["label"] for s in summaries) + " |"
        sep = "|---|---|---|---|" + "|".join(":---:" for _ in summaries) + "|"
        lines.extend([header, sep])
        for t in disagreements:
            cells = []
            for s in summaries:
                rec = t["per_run"].get(s["run_id"])
                if rec is None:
                    cells.append("—")
                elif rec["clean"]:
                    cells.append("PASS (clean)")
                elif rec["resolved"]:
                    cells.append("PASS (dirty)")
                elif rec["status"] == "infra_error":
                    cells.append("INFRA")
                else:
                    cells.append("FAIL")
            lines.append(
                f"| `{t['task_id']}` | `{t['suite']}` | `{t['category']}` | {t['difficulty']} | "
                + " | ".join(cells)
                + " |"
            )
    else:
        lines.append("All models agreed on every task.")
    lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Standalone dark-mode HTML viewer (comparison.html)
# ---------------------------------------------------------------------------

_CSS = """
:root {
  --bg: #0b0f17;
  --surface: #131a26;
  --surface-2: #1b2434;
  --border: #273247;
  --text: #e6edf7;
  --muted: #8fa1bd;
  --accent: #58a6ff;
  --green: #3fb950;
  --green-bg: rgba(63, 185, 80, 0.14);
  --red: #f85149;
  --red-bg: rgba(248, 81, 73, 0.14);
  --amber: #d29922;
  --amber-bg: rgba(210, 153, 34, 0.16);
  --purple: #bc8cff;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--text);
  font-family: var(--sans); font-size: 14px; line-height: 1.5;
}
header {
  position: sticky; top: 0; z-index: 20;
  background: rgba(11, 15, 23, 0.94); backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border); padding: 14px 24px;
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
}
header h1 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
.run-pills { display: flex; flex-wrap: wrap; gap: 8px; }
.pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--text);
}
.pill-pass { background: var(--green-bg); border-color: rgba(63,185,80,0.4); color: var(--green); }
.pill-dirty { background: var(--amber-bg); border-color: rgba(210,153,34,0.45); color: var(--amber); }
.pill-fail { background: var(--red-bg); border-color: rgba(248,81,73,0.4); color: var(--red); }
.pill-suite { color: var(--accent); }
.pill-diff { color: var(--purple); }
main { max-width: 1760px; margin: 0 auto; padding: 20px 24px 64px; }
section.summary-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 14px; margin-bottom: 20px;
}
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
}
.card h3 { margin: 0 0 8px; font-size: 15px; display: flex; justify-content: space-between; align-items: center; }
.kv-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px 12px; font-size: 12px; }
.kv span.k { color: var(--muted); display: block; }
.kv span.v { font-family: var(--mono); font-weight: 600; font-size: 13px; }
table.summary-table {
  width: 100%; border-collapse: collapse; margin: 12px 0 20px; font-size: 13px;
  background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: hidden;
}
table.summary-table th, table.summary-table td {
  padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: left;
}
table.summary-table th { background: var(--surface-2); color: var(--muted); font-weight: 600; font-size: 12px; }
table.summary-table td.num, table.summary-table th.num { text-align: right; font-family: var(--mono); }
.filter-bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
  background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
  padding: 12px 14px; margin: 18px 0;
}
.filter-bar label { font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
.filter-bar select, .filter-bar input {
  background: var(--bg); color: var(--text); border: 1px solid var(--border);
  border-radius: 6px; padding: 5px 9px; font-size: 13px;
}
.filter-count { margin-left: auto; font-family: var(--mono); font-size: 12px; color: var(--muted); }
.task-card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
  margin-bottom: 18px; overflow: hidden;
}
.task-card.hidden { display: none; }
.task-head {
  padding: 12px 16px; background: var(--surface-2); border-bottom: 1px solid var(--border);
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between;
}
.task-title { font-family: var(--mono); font-weight: 700; font-size: 14px; }
.task-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.perf-bars { padding: 12px 16px; border-bottom: 1px solid var(--border); background: rgba(11,15,23,0.45); }
.perf-row { display: grid; grid-template-columns: 180px 1fr 180px; gap: 10px; align-items: center; margin: 5px 0; font-size: 12px; }
.perf-track { background: var(--surface-2); height: 14px; border-radius: 7px; overflow: hidden; border: 1px solid var(--border); }
.perf-fill { height: 100%; background: var(--accent); border-radius: 7px; }
.perf-fill.fastest { background: var(--green); }
.perf-fill.failed { background: var(--red); opacity: 0.65; }
.panes {
  display: grid; gap: 1px; background: var(--border);
}
.pane { background: var(--bg); padding: 12px; min-width: 0; }
.pane-head {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;
  padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--border);
}
.pane-meta { font-family: var(--mono); font-size: 11px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 8px; }
.code-wrap {
  max-height: 460px; overflow: auto; border: 1px solid var(--border); border-radius: 6px;
  background: #090d14; margin-bottom: 8px;
}
table.code-lines { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: 12px; line-height: 1.45; }
table.code-lines td.ln {
  width: 42px; min-width: 42px; text-align: right; padding: 0 8px; color: #526178;
  user-select: none; border-right: 1px solid #1b2434; vertical-align: top;
}
table.code-lines td.src { padding: 0 10px; white-space: pre-wrap; word-break: break-word; }
tr.diff-add { background: var(--green-bg); color: #aff5b4; }
tr.diff-del { background: var(--red-bg); color: #ffdcd7; }
tr.diff-hunk { background: rgba(88, 166, 255, 0.12); color: #79c0ff; }
tr.diff-hdr { background: rgba(188, 140, 255, 0.12); color: #d2a8ff; font-weight: 600; }
details {
  margin-top: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface);
}
details summary {
  cursor: pointer; padding: 6px 10px; font-size: 12px; font-weight: 600; color: var(--muted);
  user-select: none;
}
details[open] summary { border-bottom: 1px solid var(--border); color: var(--text); }
details pre {
  margin: 0; padding: 10px; font-family: var(--mono); font-size: 12px;
  white-space: pre-wrap; word-break: break-word; max-height: 320px; overflow: auto; color: var(--text);
}
.visual-grid { display: grid; grid-template-columns: 1fr; gap: 10px; margin-bottom: 10px; }
.shot-box { border: 1px solid var(--border); border-radius: 6px; padding: 8px; background: var(--surface); }
.shot-box figcaption { font-family: var(--mono); font-size: 11px; color: var(--muted); margin-bottom: 6px; }
.shot-box img { width: 100%; height: auto; border-radius: 4px; border: 1px solid var(--border); display: block; }
.shot-box.mobile img { max-width: 260px; }
.flag-chip {
  display: inline-block; padding: 1px 6px; border-radius: 4px; font-family: var(--mono); font-size: 11px;
  background: var(--red-bg); color: var(--red); border: 1px solid rgba(248,81,73,0.35); margin-right: 4px;
}
.flag-chip.soft { background: var(--amber-bg); color: var(--amber); border-color: rgba(210,153,34,0.35); }
"""

_JS = """
(function () {
  const suiteSel = document.getElementById('filter-suite');
  const diffSel = document.getElementById('filter-difficulty');
  const agreeSel = document.getElementById('filter-agreement');
  const searchInp = document.getElementById('filter-search');
  const countEl = document.getElementById('filter-count');
  const cards = Array.from(document.querySelectorAll('.task-card'));

  function applyFilters() {
    const suite = suiteSel.value;
    const diff = diffSel.value;
    const agree = agreeSel.value;
    const q = searchInp.value.trim().toLowerCase();
    let visible = 0;

    for (const card of cards) {
      const cSuite = card.dataset.suite;
      const cDiff = card.dataset.difficulty;
      const cDisagree = card.dataset.disagreement === '1';
      const cWinners = (card.dataset.winners || '').split(',').filter(Boolean);
      const cText = (card.dataset.search || '').toLowerCase();

      let ok = true;
      if (suite !== 'all' && cSuite !== suite) ok = false;
      if (diff !== 'all' && cDiff !== diff) ok = false;
      if (agree === 'disagreements_only' && !cDisagree) ok = false;
      else if (agree !== 'all' && agree !== 'disagreements_only') {
        if (!cWinners.includes(agree)) ok = false;
      }
      if (q && !cText.includes(q)) ok = false;

      card.classList.toggle('hidden', !ok);
      if (ok) visible += 1;
    }
    countEl.textContent = `Showing ${visible} of ${cards.length} tasks`;
  }

  for (const el of [suiteSel, diffSel, agreeSel]) el.addEventListener('change', applyFilters);
  searchInp.addEventListener('input', applyFilters);
  applyFilters();
})();
"""


def _render_numbered_lines(text: str, *, is_diff: bool = False) -> str:
    if not text:
        return '<div style="padding:10px;color:#8fa1bd;font-family:var(--mono);font-size:12px;">(empty)</div>'
    rows = []
    for idx, line in enumerate(text.splitlines(), 1):
        cls = ""
        if is_diff:
            if line.startswith(("diff --git ", "--- ", "+++ ")):
                cls = ' class="diff-hdr"'
            elif line.startswith("@@"):
                cls = ' class="diff-hunk"'
            elif line.startswith("+"):
                cls = ' class="diff-add"'
            elif line.startswith("-"):
                cls = ' class="diff-del"'
        rows.append(f'<tr{cls}><td class="ln">{idx}</td><td class="src">{html.escape(line)}</td></tr>')
    return f'<div class="code-wrap"><table class="code-lines">{"".join(rows)}</table></div>'


def _status_pill(rec: dict[str, Any] | None) -> str:
    if rec is None:
        return '<span class="pill">MISSING</span>'
    if rec["status"] == "infra_error":
        return '<span class="pill pill-dirty">INFRA</span>'
    if rec["clean"]:
        return '<span class="pill pill-pass">PASS CLEAN</span>'
    if rec["resolved"]:
        return '<span class="pill pill-dirty">PASS DIRTY</span>'
    return '<span class="pill pill-fail">FAIL</span>'


def render_html(data: dict[str, Any], *, title: str = "DripWaves Model Comparison") -> str:
    runs = data["runs"]
    summaries = data["run_summaries"]
    n_runs = len(runs)
    # Build stable filter keys for each model: both run_id and model_a_wins / model_b_wins ...
    model_slot_keys = [f"model_{chr(ord('a') + idx)}_wins" for idx in range(n_runs)]

    # Summary KPI cards
    cards_html = []
    for s in summaries:
        cost_str = "NOT-STATED" if s["total_cost_usd"] is None else f"${s['total_cost_usd']:.4f}"
        cards_html.append(
            f"""<div class="card">
  <h3><span>{html.escape(s['label'])}</span><span class="pill">{html.escape(s['provider'])}</span></h3>
  <div class="kv-grid">
    <div class="kv"><span class="k">pass@1 / clean@1</span><span class="v">{_fmt_pct(s['pass@1'])} / {_fmt_pct(s['clean@1'])}</span></div>
    <div class="kv"><span class="k">Avg Diff LOC</span><span class="v">{_fmt_float(s['avg_diff_loc'], 1)}</span></div>
    <div class="kv"><span class="k">Drip Flags (H/S)</span><span class="v">{s['hard_flags']} / {s['soft_flags']}</span></div>
    <div class="kv"><span class="k">Thinking Tokens</span><span class="v">{_fmt_int(s['thinking_tokens'])}</span></div>
    <div class="kv"><span class="k">Cost / Avg Wall</span><span class="v">{cost_str} / {_fmt_float(s['avg_wall_s'], 2, 's')}</span></div>
    <div class="kv"><span class="k">Decode Speed</span><span class="v">{_fmt_float(s['median_decode_tok_s'], 1, ' tok/s')}</span></div>
  </div>
</div>"""
        )

    # Breakdown table (difficulty + suite)
    breakdown_rows = []
    for diff in data["difficulties"]:
        tds = "".join(
            f'<td class="num">{_fmt_pct(s["by_difficulty"][diff]["pass@1"])} / {_fmt_pct(s["by_difficulty"][diff]["clean@1"])}</td>'
            for s in summaries
        )
        breakdown_rows.append(f"<tr><td><strong>Difficulty: {html.escape(diff)}</strong></td>{tds}</tr>")
    for suite in data["suites"]:
        tds = "".join(
            f'<td class="num">{_fmt_pct(s["by_suite"][suite]["pass@1"])} / {_fmt_pct(s["by_suite"][suite]["clean@1"])}</td>'
            for s in summaries
        )
        breakdown_rows.append(f"<tr><td>Suite: <code>{html.escape(suite)}</code></td>{tds}</tr>")
    breakdown_html = (
        '<table class="summary-table"><thead><tr><th>Slice (pass@1 / clean@1)</th>'
        + "".join(f'<th class="num">{html.escape(s["label"])}</th>' for s in summaries)
        + f"</tr></thead><tbody>{''.join(breakdown_rows)}</tbody></table>"
    )

    # Perf summary table if perf tasks exist
    perf_summary_html = ""
    if data["perf_rows"]:
        p_rows = []
        for idx, ps in enumerate(data["perf_summary"], 1):
            sp = "NOT-STATED" if ps["geomean_speedup"] is None else f"{ps['geomean_speedup']:.2f}x"
            p_rows.append(
                f"<tr><td class='num'>{idx}</td><td>{html.escape(ps['label'])}</td>"
                f"<td class='num'>{ps['fastest_wins']}</td><td class='num'>{ps['passing_perf_tasks']}</td>"
                f"<td class='num'>{_fmt_float(ps['median_p50_ms'], 2, ' ms')}</td><td class='num'>{sp}</td></tr>"
            )
        perf_summary_html = (
            "<h2>Performance Lowest-Latency Leaderboard</h2>"
            '<table class="summary-table"><thead><tr><th class="num">Rank</th><th>Model</th>'
            '<th class="num">Fastest Wins</th><th class="num">Passing Perf</th>'
            '<th class="num">Median p50</th><th class="num">Geomean Speedup</th></tr></thead>'
            f"<tbody>{''.join(p_rows)}</tbody></table>"
        )

    # Filter dropdown options
    suite_opts = ['<option value="all">All suites</option>'] + [
        f'<option value="{html.escape(s)}">{html.escape(s)}</option>' for s in data["suites"]
    ]
    diff_opts = ['<option value="all">All difficulties</option>'] + [
        f'<option value="{html.escape(d)}">{html.escape(d)}</option>' for d in data["difficulties"]
    ]
    agree_opts = [
        '<option value="all">All tasks</option>',
        '<option value="disagreements_only">Disagreements only</option>',
    ]
    for idx, r in enumerate(runs):
        agree_opts.append(
            f'<option value="{html.escape(model_slot_keys[idx])}">{html.escape(r["label"])} wins ({model_slot_keys[idx]})</option>'
        )

    # Per-task comparison cards
    task_cards_html: list[str] = []
    run_id_to_slot = {r["run_id"]: model_slot_keys[idx] for idx, r in enumerate(runs)}

    for t in data["tasks"]:
        tid = t["task_id"]
        winner_slots = [run_id_to_slot[w] for w in t["winners"] if w in run_id_to_slot]
        head_pills = "".join(
            f'<span title="{html.escape(r["label"])}">{html.escape(r["label"])}: {_status_pill(t["per_run"].get(r["run_id"]))}</span>'
            for r in runs
        )

        # Latency bar widget for perf tasks
        perf_bar_html = ""
        pr = t.get("perf_ranking")
        if pr and pr["ranked"]:
            max_ms = max(
                [m["p50_ms"] for m in pr["ranked"]]
                + ([pr["baseline_p50_ms"]] if pr["baseline_p50_ms"] else [])
            ) or 1.0
            bar_rows = []
            if pr["baseline_p50_ms"] is not None:
                pct = min(100.0, (pr["baseline_p50_ms"] / max_ms) * 100.0)
                bar_rows.append(
                    f'<div class="perf-row"><span>Baseline</span>'
                    f'<div class="perf-track"><div class="perf-fill" style="width:{pct:.1f}%;background:#526178"></div></div>'
                    f'<span style="font-family:var(--mono);text-align:right">{pr["baseline_p50_ms"]:.2f} ms (1.00x)</span></div>'
                )
            for m in pr["ranked"]:
                pct = min(100.0, (m["p50_ms"] / max_ms) * 100.0)
                cls = "fastest" if m["run_id"] == pr["fastest_run_id"] else ("" if m["resolved"] else "failed")
                sp_txt = f" ({m['speedup']:.2f}x)" if m["speedup"] is not None else ""
                badge = " FASTEST" if m["run_id"] == pr["fastest_run_id"] else ("" if m["resolved"] else " FAIL")
                bar_rows.append(
                    f'<div class="perf-row"><span>{html.escape(m["label"])}</span>'
                    f'<div class="perf-track"><div class="perf-fill {cls}" style="width:{pct:.1f}%"></div></div>'
                    f'<span style="font-family:var(--mono);text-align:right">{m["p50_ms"]:.2f} ms{sp_txt}{badge}</span></div>'
                )
            perf_bar_html = f'<div class="perf-bars">{"".join(bar_rows)}</div>'

        # Side-by-side model panes
        pane_chunks = []
        for r in runs:
            rec = t["per_run"].get(r["run_id"])
            if rec is None:
                pane_chunks.append(
                    f'<div class="pane"><div class="pane-head"><strong>{html.escape(r["label"])}</strong>'
                    '<span class="pill">NOT-RUN</span></div></div>'
                )
                continue

            meta_bits = []
            if rec["diff_loc"]:
                meta_bits.append(f"LOC: {rec['diff_loc']}")
            if rec["thinking_tokens"] is not None:
                meta_bits.append(f"think: {rec['thinking_tokens']:,} tok")
            if rec["wall_s"] is not None:
                meta_bits.append(f"wall: {rec['wall_s']:.2f}s")
            if rec["cost_usd"] is not None:
                meta_bits.append(f"${rec['cost_usd']:.4f}")
            if rec["perf"]["p50_ms"] is not None:
                meta_bits.append(f"p50: {rec['perf']['p50_ms']:.2f}ms")

            flags_html = "".join(
                f'<span class="flag-chip">{html.escape(f)}</span>' for f in rec["hard_flags"]
            ) + "".join(
                f'<span class="flag-chip soft">{html.escape(f)}</span>' for f in rec["soft_flags"]
            )

            # Embedded visual screenshots (desktop 1440px & mobile 390px)
            shots_html = ""
            if rec["screenshots"]:
                shot_items = []
                if "desktop_1440" in rec["screenshots"]:
                    shot_items.append(
                        f'<figure class="shot-box desktop"><figcaption>Desktop 1440px</figcaption>'
                        f'<img src="{html.escape(rec["screenshots"]["desktop_1440"])}" alt="{html.escape(r["label"])} desktop 1440px" /></figure>'
                    )
                if "mobile_390" in rec["screenshots"]:
                    shot_items.append(
                        f'<figure class="shot-box mobile"><figcaption>Mobile 390px</figcaption>'
                        f'<img src="{html.escape(rec["screenshots"]["mobile_390"])}" alt="{html.escape(r["label"])} mobile 390px" /></figure>'
                    )
                shots_html = f'<div class="visual-grid">{"".join(shot_items)}</div>'

            body_parts = []
            if shots_html:
                body_parts.append(shots_html)
            if rec["diff"]:
                body_parts.append(_render_numbered_lines(rec["diff"], is_diff=True))
            if rec["output"] and (not rec["diff"] or rec["suite"] == "behavioral"):
                body_parts.append(
                    '<div style="font-size:11px;color:var(--muted);margin:4px 0 4px;">Model Output</div>'
                    + _render_numbered_lines(rec["output"], is_diff=False)
                )
            if not body_parts:
                body_parts.append(_render_numbered_lines("", is_diff=False))

            # Collapsible <think> reasoning trace
            think_html = ""
            if rec["thinking"]:
                tok_badge = f" ({rec['thinking_tokens']:,} tok)" if rec["thinking_tokens"] is not None else ""
                think_html = (
                    f'<details class="think-block"><summary>&lt;think&gt; reasoning trace{tok_badge}</summary>'
                    f"<pre>{html.escape(rec['thinking'])}</pre></details>"
                )

            # Collapsible tsc / test / audit / grader output
            log_sections = []
            if rec["tsc_output"]:
                log_sections.append(f"=== tsc ===\n{rec['tsc_output']}")
            if rec["test_output"]:
                log_sections.append(f"=== tests ===\n{rec['test_output']}")
            if rec["audit_output"]:
                log_sections.append(f"=== audit ===\n{rec['audit_output']}")
            if rec["reasons"]:
                log_sections.append("=== grader reasons ===\n" + "\n".join(f"- {x}" for x in rec["reasons"]))
            logs_html = ""
            if log_sections:
                logs_html = (
                    '<details class="logs-block"><summary>tsc / test / audit output</summary>'
                    f'<pre>{html.escape(chr(10).join(log_sections))}</pre></details>'
                )

            pane_chunks.append(
                f"""<div class="pane">
  <div class="pane-head">
    <div><strong>{html.escape(r['label'])}</strong> {_status_pill(rec)}</div>
    <div class="pane-meta">{' · '.join(html.escape(b) for b in meta_bits)}</div>
  </div>
  {f'<div style="margin-bottom:6px">{flags_html}</div>' if flags_html else ''}
  {''.join(body_parts)}
  {think_html}
  {logs_html}
</div>"""
            )

        disagree_pill = (
            '<span class="pill pill-dirty">DISAGREE</span>'
            if t["disagreement"]
            else '<span class="pill">AGREE</span>'
        )
        task_cards_html.append(
            f"""<article class="task-card" data-suite="{html.escape(t['suite'])}" data-difficulty="{html.escape(t['difficulty'])}" data-disagreement="{'1' if t['disagreement'] else '0'}" data-winners="{html.escape(','.join(winner_slots))}" data-search="{html.escape(f'{tid} {t["suite"]} {t["category"]} {t["difficulty"]}')}">
  <div class="task-head">
    <div class="task-badges">
      <span class="task-title">{html.escape(tid)}</span>
      <span class="pill pill-suite">{html.escape(t['suite'])}</span>
      <span class="pill">{html.escape(t['category'])}</span>
      <span class="pill pill-diff">{html.escape(t['difficulty'])}</span>
      {disagree_pill}
    </div>
    <div class="task-badges">{head_pills}</div>
  </div>
  {perf_bar_html}
  <div class="panes" style="grid-template-columns: repeat({n_runs}, minmax(0, 1fr));">
    {''.join(pane_chunks)}
  </div>
</article>"""
        )

    run_header_pills = "".join(
        f'<span class="pill">{html.escape(s["label"])}: {_fmt_pct(s["pass@1"])}</span>' for s in summaries
    )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{html.escape(title)}</title>
<style>{_CSS}</style>
</head>
<body>
<header>
  <h1>{html.escape(title)}</h1>
  <div class="run-pills">{run_header_pills}</div>
  {f'<p class="freeze-note"><strong>Warning:</strong> {html.escape(data["freeze_note"])}</p>' if data.get("freeze_note") else ""}
</header>
<main>
  <section class="summary-grid">{''.join(cards_html)}</section>
  {breakdown_html}
  {perf_summary_html}
  <div class="filter-bar">
    <label>Suite <select id="filter-suite">{''.join(suite_opts)}</select></label>
    <label>Difficulty <select id="filter-difficulty">{''.join(diff_opts)}</select></label>
    <label>Agreement <select id="filter-agreement">{''.join(agree_opts)}</select></label>
    <label>Search <input id="filter-search" type="search" placeholder="task_id or category..." /></label>
    <span id="filter-count" class="filter-count"></span>
  </div>
  <section id="tasks-container">{''.join(task_cards_html)}</section>
</main>
<script>{_JS}</script>
</body>
</html>
"""


# ---------------------------------------------------------------------------
# Write outputs + CLI
# ---------------------------------------------------------------------------


def compare_runs(
    run_specs: list[str],
    *,
    out_dir: str | Path,
    db_path: str | Path | None = None,
    split: str = "eval",
    title: str = "DripWaves Model Comparison",
) -> dict[str, Any]:
    runs = load_runs(run_specs, db_path=db_path, split=split)
    data = compute_comparison(runs)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    md_path = out / "comparison.md"
    html_path = out / "comparison.html"
    md_path.write_text(render_markdown(data, title=title), encoding="utf-8")
    html_path.write_text(render_html(data, title=title), encoding="utf-8")
    return {
        "markdown_path": str(md_path),
        "html_path": str(html_path),
        "runs": [r["run_id"] for r in runs],
        "tasks": len(data["tasks"]),
        "disagreements": sum(1 for t in data["tasks"] if t["disagreement"]),
        "perf_tasks": len(data["perf_rows"]),
    }


def _split_run_args(values: list[str]) -> list[str]:
    out: list[str] = []
    for v in values:
        for part in v.split(","):
            part = part.strip()
            if part:
                out.append(part)
    return out


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Compare 2+ benchmark runs side-by-side (Markdown + HTML).")
    parser.add_argument("--db", help="Path to SQLite store ledger (required when passing DB run IDs)")
    parser.add_argument(
        "--runs",
        action="append",
        required=True,
        help="Comma-separated run IDs (from --db) or JSON result file paths (2+ required)",
    )
    parser.add_argument("--out", required=True, help="Output directory for comparison.md and comparison.html")
    parser.add_argument("--split", choices=("eval", "rlvr_train", "sft_train"), default="eval")
    parser.add_argument("--title", default="DripWaves Model Comparison")
    args = parser.parse_args(argv)
    run_specs = _split_run_args(args.runs)
    result = compare_runs(run_specs, out_dir=args.out, db_path=args.db, split=args.split, title=args.title)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
