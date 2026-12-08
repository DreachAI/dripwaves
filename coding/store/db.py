"""SQLite control plane; one queued writer publishes durable Parquet before metadata."""

from __future__ import annotations

import hashlib
import json
import os
import queue
import sqlite3
import tempfile
import threading
import time
from collections import defaultdict
from concurrent.futures import Future
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from .fingerprint import fingerprints


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


class _Connection(sqlite3.Connection):
    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()


class Store:
    def __init__(self, path: str | Path = "data/store/ledger.sqlite", shards_dir: str | Path | None = None):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.shards_dir = Path(shards_dir).resolve() if shards_dir else self.path.parent.parent / "shards"
        with self.connect() as conn:
            conn.executescript(Path(__file__).with_name("schema.sql").read_text())

    def connect(self, *, readonly: bool = False) -> sqlite3.Connection:
        conn = sqlite3.connect(
            f"{self.path.as_uri()}?mode=ro" if readonly else str(self.path),
            uri=readonly, timeout=30, factory=_Connection,
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=30000")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA recursive_triggers=ON")
        if not readonly:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute("PRAGMA wal_autocheckpoint=2000")
        return conn

    def add_repo(self, repo_id: str, role: str, split_cutoff_ts: int | None = None) -> None:
        with self.connect() as conn:
            conn.execute("INSERT INTO repos VALUES (?,?,?)", (repo_id, role, split_cutoff_ts))

    def add_task(
        self, task_id: str, split: str, repo_id: str, base_sha: str, commit_sha: str,
        commit_ts: int, tier: str, prompt: str, *, diff: str,
        files: dict[str, str] | None = None, metadata: dict | None = None,
    ) -> None:
        fps = fingerprints(repo_id, commit_sha, diff, files)
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)",
                (task_id, split, repo_id, base_sha, commit_sha, commit_ts, tier, prompt, canonical(metadata or {})),
            )
            conn.executemany(
                "INSERT INTO contamination_fingerprints VALUES (?,?,?,?)",
                [(task_id, split, kind, fp) for kind, fp in fps],
            )

    def freeze(self) -> dict:
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            incomplete = conn.execute(
                "SELECT 1 FROM tasks t WHERE split='eval' AND NOT EXISTS "
                "(SELECT 1 FROM v_task_ready r WHERE r.task_id=t.task_id AND r.split=t.split)"
            ).fetchone()
            if incomplete:
                raise ValueError("cannot freeze unfingerprinted eval tasks")
            fps = [list(r) for r in conn.execute(
                "SELECT task_id, kind, fingerprint FROM contamination_fingerprints "
                "WHERE split='eval' ORDER BY task_id, kind, fingerprint"
            )]
            refs = [r[0] for r in conn.execute("SELECT task_id FROM tasks WHERE split='eval' ORDER BY task_id")]
            digest = hashlib.sha256(canonical(fps).encode()).hexdigest()
            conn.execute(
                "INSERT OR IGNORE INTO freezes(freeze_hash,fingerprints_json,task_refs_json) VALUES (?,?,?)",
                (digest, canonical(fps), canonical(refs)),
            )
            return dict(conn.execute("SELECT * FROM freezes WHERE freeze_hash=?", (digest,)).fetchone())

    def tasks(self, split: str = "eval", freeze_id: int | None = None) -> list[dict]:
        with self.connect(readonly=True) as conn:
            rows = [dict(r) for r in conn.execute("SELECT * FROM tasks WHERE split=? ORDER BY task_id", (split,))]
            if freeze_id is not None:
                if split != "eval":
                    raise ValueError("freeze_id only applies to eval")
                freeze = conn.execute("SELECT task_refs_json FROM freezes WHERE freeze_id=?", (freeze_id,)).fetchone()
                if freeze is None:
                    raise ValueError("unknown freeze_id")
                refs = set(json.loads(freeze[0]))
                rows = [row for row in rows if row["task_id"] in refs]
            for row in rows:
                row["metadata"] = json.loads(row.pop("metadata_json"))
            return rows

    def create_run(self, run_id: str, config: dict, freeze_id: int | None = None) -> None:
        encoded = canonical(config)
        with self.connect() as conn:
            previous = conn.execute("SELECT * FROM eval_runs WHERE run_id=?", (run_id,)).fetchone()
            if previous and (previous["config_json"] != encoded or previous["freeze_id"] != freeze_id):
                raise ValueError("resume config differs from stored run")
            conn.execute("INSERT OR IGNORE INTO eval_runs(run_id,freeze_id,config_json) VALUES (?,?,?)",
                         (run_id, freeze_id, encoded))

    def results(self, run_id: str, split: str = "eval") -> list[dict]:
        table = "eval_results" if split == "eval" else "trajectories"
        with self.connect(readonly=True) as conn:
            return [dict(r) for r in conn.execute(
                f"SELECT * FROM {table} WHERE run_id=? AND split=? ORDER BY task_id,sample_idx", (run_id, split)
            )]

    def load_trace(self, shard_id: str, shard_row: int) -> dict:
        with self.connect(readonly=True) as conn:
            shard = conn.execute("SELECT * FROM parquet_shards WHERE shard_id=?", (shard_id,)).fetchone()
        if shard is None:
            raise KeyError(shard_id)
        if not 0 <= shard_row < shard["row_count"]:
            raise IndexError(shard_row)
        return json.loads(pq.read_table(shard["path"], columns=["record_json"]).column(0)[shard_row].as_py())


class Writer:
    """Future completion means both durable shard and SQLite commit succeeded."""

    def __init__(self, store: Store, *, batch_seconds: float = 0.5, batch_rows: int = 64):
        if batch_seconds <= 0 or batch_rows < 1:
            raise ValueError("positive batch size and interval required")
        self.store, self.batch_seconds, self.batch_rows = store, batch_seconds, batch_rows
        self._queue: queue.Queue = queue.Queue()
        self._lock = threading.Lock()
        self._closed = False
        self._thread = threading.Thread(target=self._run, name="parquet-writer", daemon=True)
        self._thread.start()

    def submit(self, record: dict, *, split: str = "eval", decontam_freeze_hash: str | None = None) -> Future:
        # Snapshot now: callers may reuse/mutate their dictionaries after submit.
        record = json.loads(canonical(record))
        future = Future()
        # Once accepted the durable append is not cancellable.
        future.set_running_or_notify_cancel()
        with self._lock:
            if self._closed:
                raise RuntimeError("writer closed")
            self._queue.put((record, split, decontam_freeze_hash, future))
        return future

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                self._closed = True
                self._queue.put(None)
        self._thread.join()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _shard(self, records: list[dict]) -> tuple[str, Path]:
        self.store.shards_dir.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix=".shard-", dir=self.store.shards_dir)
        try:
            with os.fdopen(fd, "wb") as stream:
                table = pa.table({"record_json": [canonical(record) for record in records]})
                pq.write_table(table, stream, compression="zstd")
                stream.flush()
                os.fsync(stream.fileno())
            digest = hashlib.sha256(Path(name).read_bytes()).hexdigest()
            folder = self.store.shards_dir / digest[:2]
            folder.mkdir(exist_ok=True)
            target = folder / f"{digest}.parquet"
            os.replace(name, target)
            for directory in (folder, self.store.shards_dir):
                directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
            return digest, target
        finally:
            Path(name).unlink(missing_ok=True)

    def _commit(self, conn: sqlite3.Connection, batch: list) -> None:
        groups = defaultdict(list)
        for item in batch:
            groups[(item[1], item[2])].append(item)
        for (split, freeze_hash), items in groups.items():
            try:
                digest, path = self._shard([item[0] for item in items])
                # Filesystem publication precedes even acquiring SQLite's write lock.
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    "INSERT OR IGNORE INTO parquet_shards VALUES (?,?,?,?,?,?)",
                    (digest, str(path), len(items), "eval" if split == "eval" else "trajectory", split, freeze_hash),
                )
                for index, (record, _, _, _) in enumerate(items):
                    if split == "eval":
                        conn.execute(
                            "INSERT INTO eval_results VALUES (?,?,?,?,?,?,?,?,?) "
                            "ON CONFLICT(run_id,task_id,sample_idx) DO UPDATE SET "
                            "status=excluded.status,resolved=excluded.resolved,clean=excluded.clean,"
                            "shard_id=excluded.shard_id,shard_row=excluded.shard_row "
                            "WHERE eval_results.status='infra_error'",
                            (record["run_id"], record["task_id"], split, record["sample_idx"], record["status"],
                             int(record.get("resolved", False)), int(record.get("clean", False)), digest, index),
                        )
                    else:
                        conn.execute(
                            "INSERT INTO trajectories(task_id,split,run_id,sample_idx,status,resolved,clean,shard_id,shard_row) "
                            "VALUES (?,?,?,?,?,?,?,?,?) "
                            "ON CONFLICT(run_id,task_id,split,sample_idx) DO UPDATE SET "
                            "status=excluded.status,resolved=excluded.resolved,clean=excluded.clean,"
                            "shard_id=excluded.shard_id,shard_row=excluded.shard_row "
                            "WHERE trajectories.status='infra_error'",
                            (record["task_id"], split, record.get("run_id"), record.get("sample_idx", 0),
                             record.get("status", "pass"), int(record.get("resolved", False)),
                             int(record.get("clean", False)), digest, index),
                        )
                conn.commit()
            except Exception as exc:
                conn.rollback()
                for *_, future in items:
                    future.set_exception(exc)
            else:
                for index, (*_, future) in enumerate(items):
                    future.set_result((digest, index))

    def _run(self) -> None:
        conn = None
        try:
            conn = self.store.connect()
            stop = False
            while not stop:
                item = self._queue.get()
                if item is None:
                    break
                batch = [item]
                deadline = time.monotonic() + self.batch_seconds
                while len(batch) < self.batch_rows:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    try:
                        item = self._queue.get(timeout=remaining)
                    except queue.Empty:
                        break
                    if item is None:
                        stop = True
                        break
                    batch.append(item)
                self._commit(conn, batch)
        except Exception as exc:
            # Startup failures must fail futures instead of leaving callers waiting forever.
            with self._lock:
                self._closed = True
                while True:
                    try:
                        item = self._queue.get_nowait()
                    except queue.Empty:
                        break
                    if item is not None:
                        item[-1].set_exception(exc)
        finally:
            if conn is not None:
                conn.close()
