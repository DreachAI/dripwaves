"""Concurrent, resume-safe benchmark CLI. Example: uv run python -m eval.runner --help."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import threading
import uuid
from concurrent.futures import CancelledError, ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import quote

from store import Store, Writer

from .agent import run_task as _run_classic_task
from .freehand import run_task as _run_freehand_task
from .providers import BASE_URLS, DEFAULT_MAX_TOKENS, InfraError, Provider
from .report import render_report

HARNESSES = ("freehand", "classic", "freehand-cli")


def run_task(
    task: dict,
    provider: Provider,
    *,
    max_turns: int = 20,
    allow_unsandboxed_local_smoke: bool = False,
    harness: str = "freehand",
) -> dict:
    if harness not in HARNESSES:
        raise ValueError(f"unknown harness: {harness}")
    if harness == "classic":
        return _run_classic_task(task, provider, allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke)
    return _run_freehand_task(
        task, provider, max_turns=max_turns,
        allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
        harness=harness,
    )


class LimitedProvider:
    def __init__(self, provider: Provider, concurrency: int):
        self.provider = provider
        self.semaphore = threading.BoundedSemaphore(concurrency)
        self.cancelled = threading.Event()

    def complete(self, *args, **kwargs):
        with self.semaphore:
            if self.cancelled.is_set():
                raise CancelledError()
            return self.provider.complete(*args, **kwargs)


def _trace_markdown(record: dict) -> str:
    lines = [f"# {record['task_id']} — sample {record['sample_idx']}", "",
             f"Status: **{record['status']}**; resolved={record['resolved']}; clean={record['clean']}"]
    for index, turn in enumerate(record.get("turns", []), 1):
        lines.extend([f"\n## Turn {index}", "\n### Reasoning", turn.get("reasoning", ""),
                      "\n### Response", turn.get("content", ""), "\n### Tools",
                      "````json", json.dumps(turn.get("tools", turn.get("tool_calls", [])), indent=2), "````"])
    lines.extend(["\n## Final diff", "````diff", record.get("diff", ""), "````",
                  "\n## Grading", "````json",
                  json.dumps({k: v for k, v in record.items() if k not in ("turns", "diff")}, indent=2), "````"])
    return "\n".join(lines) + "\n"


def run_benchmark(
    store: Store, provider: Provider, *, run_id: str, concurrency: int = 32, k: int = 1,
    provider_concurrency: int | None = None, freeze_id: int | None = None, split: str = "eval",
    max_turns: int = 20, output_dir: str | Path = "runs", markdown_traces: bool = False,
    allow_unsandboxed_local_smoke: bool = False, harness: str = "freehand",
) -> dict:
    if concurrency < 1 or k < 1 or max_turns < 1 or (provider_concurrency is not None and provider_concurrency < 1):
        raise ValueError("positive concurrency, k and turn count required")
    if harness not in HARNESSES:
        raise ValueError(f"unknown harness: {harness}")
    if not run_id or run_id in (".", "..") or Path(run_id).name != run_id:
        raise ValueError("run_id must be a directory basename")
    if split not in ("eval", "rlvr_train", "sft_train"):
        raise ValueError("invalid split")
    tasks = store.tasks(split, freeze_id)
    if split == "eval" and freeze_id is None:
        raise ValueError("eval requires an explicit --freeze-id")
    config = {
        "provider": provider.provider, "model": provider.model, "base_url": provider.base_url,
        "enable_thinking": provider.enable_thinking, "max_tokens": provider.max_tokens,
        "temperature": provider.temperature, "k": k, "split": split,
        "harness": harness, "allow_unsandboxed_local_smoke": allow_unsandboxed_local_smoke,
    }
    if harness != "classic":
        config["max_turns"] = max_turns
    store.create_run(run_id, config, freeze_id)
    existing = {(row["task_id"], row["sample_idx"]) for row in store.results(run_id, split)
                if row["status"] in ("pass", "fail")}
    freeze_hash = None
    if split != "eval":
        with store.connect(readonly=True) as conn:
            row = conn.execute("SELECT freeze_hash FROM freezes ORDER BY freeze_id DESC LIMIT 1").fetchone()
        if row is None:
            raise ValueError("training traces require an eval freeze")
        freeze_hash = row[0]
    limited = LimitedProvider(provider, provider_concurrency or concurrency)
    directory = Path(output_dir) / run_id / "traces"
    if markdown_traces:
        directory.mkdir(parents=True, exist_ok=True)

    def sample(task: dict, index: int) -> dict:
        record = {"run_id": run_id, "task_id": task["task_id"], "sample_idx": index}
        try:
            record.update(run_task(task, limited, max_turns=max_turns,
                                   allow_unsandboxed_local_smoke=allow_unsandboxed_local_smoke,
                                   harness=harness))
        except CancelledError:
            raise
        except InfraError as exc:
            record.update(status="infra_error", resolved=False, clean=False, error=str(exc),
                          turns=getattr(exc, "turns", []), diff=getattr(exc, "diff", ""))
        except Exception as exc:
            record.update(status="fail", resolved=False, clean=False,
                          error=f"{type(exc).__name__}: {exc}",
                          turns=getattr(exc, "turns", []), diff=getattr(exc, "diff", ""))
        return record

    with Writer(store) as writer:
        executor = ThreadPoolExecutor(max_workers=concurrency)
        try:
            futures = [executor.submit(sample, task, index) for task in tasks for index in range(k)
                       if (task["task_id"], index) not in existing]
            pending_writes = []
            for future in as_completed(futures):
                record = future.result()
                pending_writes.append(writer.submit(record, split=split, decontam_freeze_hash=freeze_hash))
                if markdown_traces:
                    (directory / f"{quote(record['task_id'], safe='')}_s{record['sample_idx']}.md").write_text(_trace_markdown(record))
            for future in pending_writes:
                future.result()
        finally:
            limited.cancelled.set()
            executor.shutdown(cancel_futures=True)
    return render_report(store, run_id, k=k, output_dir=output_dir, split=split)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default="data/store/ledger.sqlite")
    parser.add_argument("--provider", choices=BASE_URLS, default="local_vllm")
    parser.add_argument("--model", required=True)
    parser.add_argument("--base-url")
    parser.add_argument("--key-env", help="Explicit env variable holding the remote key; no global env mutation")
    parser.add_argument("--freeze-id", type=int)
    parser.add_argument("--split", choices=("eval", "rlvr_train", "sft_train"), default="eval")
    parser.add_argument("--run-id", default=dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:8])
    parser.add_argument("-C", "--concurrency", type=int, default=32)
    parser.add_argument("--provider-concurrency", type=int)
    parser.add_argument("--k", type=int, default=1)
    parser.add_argument("--max-turns", type=int, default=20, help="Turn budget for FreeHand, not classic")
    parser.add_argument("--max-tokens", type=int, default=DEFAULT_MAX_TOKENS,
                        help="Per-request output allowance; set to the provider's lower limit when needed")
    parser.add_argument("--temperature", type=float, default=0)
    parser.add_argument("--thinking", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--harness", choices=HARNESSES, default="freehand",
                        help="Agent execution harness: freehand (default), classic, or freehand-cli")
    parser.add_argument("--markdown-traces", action="store_true")
    parser.add_argument("--output-dir", default="runs")
    parser.add_argument("--allow-unsandboxed-local-smoke", action="store_true",
                        help="DANGER: permit host subprocesses only for credential-free local smoke tests if bwrap is unusable")
    args = parser.parse_args(argv)
    provider = Provider(args.provider, args.model, base_url=args.base_url, key_env=args.key_env,
                        enable_thinking=args.thinking, max_tokens=args.max_tokens, temperature=args.temperature)
    summary = run_benchmark(
        Store(args.db), provider, run_id=args.run_id, concurrency=args.concurrency, k=args.k,
        provider_concurrency=args.provider_concurrency, freeze_id=args.freeze_id, split=args.split,
        max_turns=args.max_turns, output_dir=args.output_dir, markdown_traces=args.markdown_traces,
        allow_unsandboxed_local_smoke=args.allow_unsandboxed_local_smoke, harness=args.harness,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
