import hashlib
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import duckdb
import pyarrow.parquet as pq
import pytest

from store import Store, Writer
from store.fingerprint import diff_sha256, fingerprints, minhash_band, path_symbol, repo_commit


@pytest.fixture
def store(tmp_path):
    ledger = Store(tmp_path / "store" / "ledger.sqlite")
    ledger.add_repo("eval", "eval_only")
    ledger.add_repo("train", "train_only")
    ledger.add_repo("time", "time_split", 100)
    return ledger


def raw_task(conn, name, split, repo=None, ts=100):
    repo = repo or ("eval" if split == "eval" else "train")
    conn.execute("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)",
                 (name, split, repo, "base", name, ts, "B", "fix", "{}"))


def ready(store, name="e", split="eval", repo=None, ts=100):
    store.add_task(name, split, repo or ("eval" if split == "eval" else "train"), "base", name,
                   ts, "B", "fix", diff=f"+export const {name} = '{name}-unique-value';")


def shard(conn, corpus="eval", freeze=None):
    conn.execute("INSERT INTO parquet_shards VALUES (?,?,?,?,?,?)",
                 ("shard-" + corpus, "/fake/" + corpus, 1, "eval" if corpus == "eval" else "trajectory", corpus, freeze))


def test_sqlite_writer_connection_settings(store):
    with store.connect() as conn:
        for pragma, expected in (("journal_mode", "wal"), ("synchronous", 1), ("busy_timeout", 30000),
                                 ("foreign_keys", 1), ("wal_autocheckpoint", 2000)):
            assert conn.execute("PRAGMA " + pragma).fetchone()[0] == expected


def test_fingerprints_are_normalized_deterministic_and_export_aware():
    first = "diff --git a/a.ts b/a.ts\nindex 11..22\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n+export  const a = 2;\n"
    second = "@@ -10 +10 @@\n+export const a = 2;\r\n"
    assert diff_sha256(first) == diff_sha256(second)
    assert repo_commit("org/repo.git", "ABC") == repo_commit("org/repo", "abc")
    bands = minhash_band(first)
    assert len(bands) == len(set(bands)) == 16
    assert bands == minhash_band(second)
    files = {"src/a.ts": "export interface A {}\nexport const b = 1;\nexport { b as c };",
             "src/b.js": "export default function hello() {}\nexports.thing = 1",
             "ignore.py": "export const nope = 1"}
    assert len(path_symbol(files)) == 6
    assert path_symbol(files) == path_symbol(dict(reversed(list(files.items()))))
    assert fingerprints("repo", "sha", first, files) == fingerprints("repo", "sha", first, files)


@pytest.mark.parametrize("kind", ["repo_commit", "diff_sha256", "minhash_band", "path_symbol"])
@pytest.mark.parametrize("first", ["eval", "rlvr_train"])
def test_symmetric_schema_firewall(store, kind, first):
    other = "rlvr_train" if first == "eval" else "eval"
    with store.connect() as conn:
        raw_task(conn, "one", first)
        raw_task(conn, "two", other)
        conn.execute("INSERT INTO contamination_fingerprints VALUES (?,?,?,?)", ("one", first, kind, "collision"))
        with pytest.raises(sqlite3.IntegrityError, match="contamination"):
            conn.execute("INSERT INTO contamination_fingerprints VALUES (?,?,?,?)", ("two", other, kind, "collision"))
        # Same-side sharing is allowed.
        raw_task(conn, "three", first)
        conn.execute("INSERT INTO contamination_fingerprints VALUES (?,?,?,?)", ("three", first, kind, "collision"))


@pytest.mark.parametrize("first", ["eval", "sft_train"])
@pytest.mark.parametrize("kind", ["repo_commit", "diff_sha256", "minhash_band", "path_symbol"])
def test_time_split_only_exempts_path_symbols(store, first, kind):
    other = "sft_train" if first == "eval" else "eval"
    with store.connect() as conn:
        for name, split in (("one", first), ("two", other)):
            raw_task(conn, name, split, "time", 100 if split == "eval" else 99)
        conn.execute("INSERT INTO contamination_fingerprints VALUES (?,?,?,?)", ("one", first, kind, "same"))
        if kind == "path_symbol":
            conn.execute("INSERT INTO contamination_fingerprints VALUES (?,?,?,?)", ("two", other, kind, "same"))
        else:
            with pytest.raises(sqlite3.IntegrityError, match="contamination"):
                conn.execute("INSERT INTO contamination_fingerprints VALUES (?,?,?,?)", ("two", other, kind, "same"))


def test_cutoff_and_repo_role_have_one_schema_owner(store):
    for split, timestamp in (("eval", 99), ("rlvr_train", 100)):
        with pytest.raises(sqlite3.IntegrityError, match="cutoff"):
            ready(store, f"bad-{split}", split, "time", timestamp)
        with store.connect() as conn, pytest.raises(sqlite3.IntegrityError, match="cutoff"):
            raw_task(conn, "raw", split, "time", timestamp)
    ready(store, "older", "sft_train", "time", 99)
    ready(store, "newer", "eval", "time", 100)
    with store.connect() as conn, pytest.raises(sqlite3.IntegrityError, match="split"):
        raw_task(conn, "wrong", "eval", "train")


def test_readiness_and_split_foreign_keys_cannot_be_bypassed(store):
    with store.connect() as conn:
        raw_task(conn, "bare", "eval")
        shard(conn)
        conn.execute("INSERT INTO eval_runs(run_id,config_json) VALUES ('r','{}')")
        with pytest.raises(sqlite3.IntegrityError, match="not fingerprinted"):
            conn.execute("INSERT INTO eval_results VALUES ('r','bare','eval',0,'pass',1,1,'shard-eval',0)")
        for kind in ("repo_commit", "diff_sha256"):
            conn.execute("INSERT INTO contamination_fingerprints VALUES ('bare','eval',?,?)", (kind, kind))
        assert not conn.execute("SELECT * FROM v_task_ready").fetchall()
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("INSERT INTO trajectories(task_id,split,shard_id,shard_row) VALUES ('bare','eval','shard-eval',0)")
    ready(store)
    with pytest.raises(ValueError, match="unfingerprinted"):
        store.freeze()
    with store.connect() as conn:
        conn.execute("INSERT INTO contamination_fingerprints VALUES ('bare','eval','minhash_band','band')")
    store.freeze()
    with store.connect() as conn:
        shard(conn, "rlvr_train", store.freeze()["freeze_hash"])
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("INSERT INTO trajectories(task_id,split,shard_id,shard_row) VALUES ('e','rlvr_train','shard-rlvr_train',0)")
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("INSERT INTO eval_results VALUES ('r','e','eval',0,'pass',1,1,'shard-eval',2)")


def test_freezes_immutable_and_training_shards_require_latest_hash(store):
    ready(store)
    freeze = store.freeze()
    assert freeze == store.freeze()
    rows = json.loads(freeze["fingerprints_json"])
    encoded = json.dumps(rows, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    assert hashlib.sha256(encoded.encode()).hexdigest() == freeze["freeze_hash"]
    ready(store, "after-freeze")
    latest = store.freeze()
    assert latest["freeze_hash"] != freeze["freeze_hash"]
    with store.connect() as conn:
        for sql in ("UPDATE freezes SET freeze_hash='changed'", "DELETE FROM freezes",
                    "UPDATE tasks SET split='rlvr_train'", "UPDATE repos SET role='train_only'",
                    "UPDATE contamination_fingerprints SET fingerprint='changed'",
                    "DELETE FROM contamination_fingerprints"):
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                conn.execute(sql)
        for value in (None, "not-a-freeze"):
            with pytest.raises(sqlite3.IntegrityError, match="latest freeze"):
                shard(conn, "rlvr_train", value)
        with pytest.raises(sqlite3.IntegrityError, match="latest freeze"):
            shard(conn, "rlvr_train", freeze["freeze_hash"])
        shard(conn, "rlvr_train", latest["freeze_hash"])
        with pytest.raises(sqlite3.IntegrityError, match="immutable"):
            conn.execute("UPDATE parquet_shards SET decontam_freeze_hash=?", (freeze["freeze_hash"],))
        with pytest.raises(sqlite3.IntegrityError, match="frozen eval"):
            conn.execute("INSERT INTO contamination_fingerprints VALUES ('e','eval','path_symbol','extra')")
    assert [r["task_id"] for r in store.tasks("eval", freeze["freeze_id"])] == ["e"]


def test_writer_32_threads_zstd_round_trip_and_publication_order(store, monkeypatch):
    ready(store)
    store.create_run("parallel", {})
    events = []
    original_connect = store.connect

    def observed_connect(**kwargs):
        conn = original_connect(**kwargs)
        conn.set_trace_callback(lambda sql: events.append(sql))
        return conn

    monkeypatch.setattr(store, "connect", observed_connect)
    writer = Writer(store, batch_seconds=0.02)
    original_shard = writer._shard

    def observed_shard(records):
        result = original_shard(records)
        assert result[1].is_file()
        events.append("PUBLISHED")
        return result

    monkeypatch.setattr(writer, "_shard", observed_shard)
    records = [{
        "run_id": "parallel", "task_id": "e", "sample_idx": index, "status": "pass",
        "resolved": True, "clean": True, "turns": [{"reasoning": f"思考 {index}", "tools": [{"x": [1, None]}]}],
        "diff": "+export const answer = 42;\n",
    } for index in range(256)]
    with ThreadPoolExecutor(max_workers=32) as pool:
        locations = list(pool.map(lambda record: writer.submit(record).result(timeout=30), records))
    writer.close()
    assert len(store.results("parallel")) == len(records)
    for record, (shard_id, row) in zip(records, locations):
        assert store.load_trace(shard_id, row) == record
    with store.connect(readonly=True) as conn:
        shards = conn.execute("SELECT * FROM parquet_shards").fetchall()
    for row in shards:
        parquet = pq.ParquetFile(row["path"])
        assert parquet.metadata.row_group(0).column(0).compression == "ZSTD"
        assert hashlib.sha256(open(row["path"], "rb").read()).hexdigest() == row["shard_id"]
    with duckdb.connect(":memory:") as analytics:
        payloads = analytics.execute("SELECT record_json FROM read_parquet(?)", [[row["path"] for row in shards]]).fetchall()
    decoded = [json.loads(row[0]) for row in payloads]
    assert {row["sample_idx"]: row for row in decoded} == {row["sample_idx"]: row for row in records}
    publications = [i for i, value in enumerate(events) if value == "PUBLISHED"]
    begins = [i for i, value in enumerate(events) if value == "BEGIN IMMEDIATE"]
    assert len(publications) == len(begins)
    assert all(published < begin for published, begin in zip(publications, begins))
    with pytest.raises(RuntimeError, match="closed"):
        writer.submit(records[0])


def test_failed_batch_is_visible_and_actor_recovers(store):
    ready(store)
    store.create_run("r", {})
    with Writer(store, batch_seconds=0.01) as writer:
        invalid = writer.submit({"run_id": "r", "task_id": "missing", "sample_idx": 0, "status": "fail"})
        with pytest.raises(sqlite3.IntegrityError):
            invalid.result(timeout=10)
        valid = {"run_id": "r", "task_id": "e", "sample_idx": 0, "status": "fail"}
        shard_id, index = writer.submit(valid).result(timeout=10)
        assert store.load_trace(shard_id, index) == valid


@pytest.mark.parametrize("split", ["rlvr_train", "sft_train"])
def test_training_trace_round_trip_and_readiness(store, split):
    ready(store)
    ready(store, "training", split)
    freeze = store.freeze()
    store.create_run("training-run", {})
    with store.connect() as conn:
        raw_task(conn, "bare-train", split)
        shard(conn, split, freeze["freeze_hash"])
        with pytest.raises(sqlite3.IntegrityError, match="not fingerprinted"):
            conn.execute("INSERT INTO trajectories(task_id,split,shard_id,shard_row) VALUES (?,?,?,0)",
                         ("bare-train", split, "shard-" + split))
    record = {"run_id": "training-run", "task_id": "training", "sample_idx": 0, "status": "pass",
              "resolved": True, "clean": True, "turns": [{"reasoning": "train, never eval"}]}
    with Writer(store, batch_seconds=0.01) as writer:
        location = writer.submit(record, split=split, decontam_freeze_hash=freeze["freeze_hash"]).result(timeout=10)
        assert store.load_trace(*location) == record
        assert store.results("training-run", split)[0]["status"] == "pass"
        with pytest.raises(sqlite3.IntegrityError, match="latest freeze"):
            writer.submit(record, split=split, decontam_freeze_hash=None).result(timeout=10)


def test_path_symbol_blocks_forks_not_unrelated_default_exports(store):
    files = {"src/index.ts": "export default { answer: 42 };\n"}
    fork = {"src/index.ts": "// Fork with different formatting\nexport default {answer:42};\n"}
    unrelated = {"src/index.ts": "export default { unrelated: true };\n"}
    assert path_symbol(files) == path_symbol(fork)
    assert set(path_symbol(files)).isdisjoint(path_symbol(unrelated))
    store.add_task("original", "eval", "eval", "base", "sha-e", 100, "B", "fix",
                    diff="+unique original eval implementation;", files=files)
    with pytest.raises(sqlite3.IntegrityError, match="contamination"):
        store.add_task("fork", "sft_train", "train", "base", "sha-t", 99, "B", "fix",
                       diff="-completely unrelated old code\n+other wholly different training logic", files=fork)
    store.add_task("independent", "sft_train", "train", "base", "sha-independent", 99, "B", "fix",
                   diff="-legacy service\n+independently authored application", files=unrelated)
    with store.connect(readonly=True) as conn:
        assert conn.execute("SELECT name FROM sqlite_master WHERE name='raw_prs'").fetchone() is None
        assert conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0] == 2
