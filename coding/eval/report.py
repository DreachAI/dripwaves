"""Unbiased task-level pass@k/clean@k, with infrastructure coverage made explicit."""

from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path

from store import Store


def pass_at_k(n: int, c: int, k: int) -> float:
    if not (0 <= c <= n and 1 <= k <= n):
        raise ValueError("require 0 <= c <= n and 1 <= k <= n")
    return 1.0 if n - c < k else 1 - math.comb(n - c, k) / math.comb(n, k)


def summarize(records: list[dict], *, k: int) -> dict:
    groups = defaultdict(list)
    for record in records:
        groups[record["task_id"]].append(record)
    metrics = {}
    for at in sorted({1, k}):
        eligible = []
        for rows in groups.values():
            # Model limit failures are terminal samples; only infrastructure faults lack a score.
            completed = [row for row in rows if row["status"] in ("pass", "fail")]
            if len(completed) >= at:
                eligible.append({
                    "pass": pass_at_k(len(completed), sum(bool(r["resolved"]) for r in completed), at),
                    "clean": pass_at_k(len(completed), sum(bool(r["clean"]) for r in completed), at),
                })
        for metric in ("pass", "clean"):
            metrics[f"{metric}@{at}"] = sum(row[metric] for row in eligible) / len(eligible) if eligible else None
        metrics[f"eligible_tasks@{at}"] = len(eligible)
    return {
        **metrics, "tasks": len(groups), "samples": len(records),
        "infra_errors": sum(row["status"] == "infra_error" for row in records),
    }


def render_report(store: Store, run_id: str, *, k: int, output_dir: str | Path = "runs", split: str = "eval") -> dict:
    rows = store.results(run_id, split)
    with store.connect(readonly=True) as conn:
        run = conn.execute("SELECT config_json FROM eval_runs WHERE run_id=?", (run_id,)).fetchone()
    config = json.loads(run[0]) if run else {}
    summary = {"run_id": run_id, "provider": config.get("provider"), "model": config.get("model"),
               "split": split, **summarize(rows, k=k)}
    directory = Path(output_dir) / run_id
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "leaderboard.json").write_text(json.dumps(summary, indent=2) + "\n")
    lines = [f"# DripSquirtle — {run_id}", "", "| Metric | Value |", "|---|---:|"]
    for key, value in summary.items():
        display = "NOT-STATED" if value is None else (f"{value:.4f}" if isinstance(value, float) else str(value))
        lines.append(f"| {key} | {display} |")
    (directory / "leaderboard.md").write_text("\n".join(lines) + "\n")
    return summary
