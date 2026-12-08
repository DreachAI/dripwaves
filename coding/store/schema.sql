CREATE TABLE IF NOT EXISTS repos (
    repo_id TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('eval_only','train_only','time_split')),
    split_cutoff_ts INTEGER CHECK (split_cutoff_ts IS NULL OR typeof(split_cutoff_ts) = 'integer'),
    CHECK ((role = 'time_split') = (split_cutoff_ts IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT NOT NULL,
    split TEXT NOT NULL CHECK (split IN ('eval','rlvr_train','sft_train')),
    repo_id TEXT NOT NULL REFERENCES repos,
    base_sha TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    commit_ts INTEGER NOT NULL CHECK (typeof(commit_ts) = 'integer'),
    tier TEXT NOT NULL CHECK (tier IN ('A','B')),
    prompt TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    UNIQUE (task_id, split)
);
CREATE TRIGGER IF NOT EXISTS task_role BEFORE INSERT ON tasks BEGIN
    SELECT RAISE(ABORT, 'repo split/cutoff violation') WHERE NOT EXISTS (
        SELECT 1 FROM repos r WHERE r.repo_id = NEW.repo_id AND (
            (r.role = 'eval_only' AND NEW.split = 'eval') OR
            (r.role = 'train_only' AND NEW.split != 'eval') OR
            (r.role = 'time_split' AND (
                (NEW.split = 'eval' AND NEW.commit_ts >= r.split_cutoff_ts) OR
                (NEW.split != 'eval' AND NEW.commit_ts < r.split_cutoff_ts)
            ))
        )
    );
END;
CREATE TABLE IF NOT EXISTS contamination_fingerprints (
    task_id TEXT NOT NULL,
    split TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('repo_commit','diff_sha256','minhash_band','path_symbol')),
    fingerprint TEXT NOT NULL,
    PRIMARY KEY (task_id, split, kind, fingerprint),
    FOREIGN KEY (task_id, split) REFERENCES tasks(task_id, split)
);
CREATE INDEX IF NOT EXISTS fp_lookup ON contamination_fingerprints(kind, fingerprint, split);
CREATE TRIGGER IF NOT EXISTS fp_firewall BEFORE INSERT ON contamination_fingerprints BEGIN
    SELECT RAISE(ABORT, 'eval/train contamination') WHERE EXISTS (
        SELECT 1 FROM contamination_fingerprints f
        JOIN tasks old ON old.task_id = f.task_id AND old.split = f.split
        JOIN tasks incoming ON incoming.task_id = NEW.task_id AND incoming.split = NEW.split
        JOIN repos r ON r.repo_id = incoming.repo_id
        WHERE f.kind = NEW.kind AND f.fingerprint = NEW.fingerprint
        AND (f.split = 'eval') != (NEW.split = 'eval')
        AND NOT (
            NEW.kind = 'path_symbol' AND old.repo_id = incoming.repo_id AND r.role = 'time_split'
            AND ((old.split = 'eval' AND old.commit_ts >= r.split_cutoff_ts
                  AND incoming.commit_ts < r.split_cutoff_ts)
              OR (incoming.split = 'eval' AND incoming.commit_ts >= r.split_cutoff_ts
                  AND old.commit_ts < r.split_cutoff_ts))
        )
    );
END;
CREATE VIEW IF NOT EXISTS v_task_ready AS
    SELECT task_id, split FROM contamination_fingerprints
    GROUP BY task_id, split
    HAVING COUNT(DISTINCT CASE WHEN kind IN ('repo_commit','diff_sha256','minhash_band') THEN kind END) = 3;
CREATE TABLE IF NOT EXISTS freezes (
    freeze_id INTEGER PRIMARY KEY AUTOINCREMENT,
    freeze_hash TEXT NOT NULL UNIQUE,
    fingerprints_json TEXT NOT NULL,
    task_refs_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS parquet_shards (
    shard_id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    row_count INTEGER NOT NULL CHECK (row_count > 0),
    kind TEXT NOT NULL CHECK (kind IN ('eval','trajectory')),
    corpus TEXT NOT NULL CHECK (corpus IN ('eval','rlvr_train','sft_train')),
    decontam_freeze_hash TEXT REFERENCES freezes(freeze_hash),
    CHECK ((kind = 'eval') = (corpus = 'eval'))
);
CREATE TRIGGER IF NOT EXISTS shard_freeze BEFORE INSERT ON parquet_shards
WHEN NEW.corpus != 'eval' BEGIN
    SELECT RAISE(ABORT, 'train shard requires latest freeze') WHERE
        NEW.decontam_freeze_hash IS NULL OR NEW.decontam_freeze_hash IS NOT
        (SELECT freeze_hash FROM freezes ORDER BY freeze_id DESC LIMIT 1);
END;
CREATE TABLE IF NOT EXISTS trajectories (
    trajectory_id INTEGER PRIMARY KEY,
    task_id TEXT NOT NULL,
    split TEXT NOT NULL CHECK (split IN ('rlvr_train','sft_train')),
    run_id TEXT REFERENCES eval_runs,
    sample_idx INTEGER NOT NULL DEFAULT 0 CHECK (sample_idx >= 0),
    status TEXT NOT NULL DEFAULT 'pass' CHECK (status IN ('pass','fail','infra_error')),
    resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1)),
    clean INTEGER NOT NULL DEFAULT 0 CHECK (clean IN (0,1) AND clean <= resolved),
    shard_id TEXT NOT NULL REFERENCES parquet_shards,
    shard_row INTEGER NOT NULL CHECK (shard_row >= 0),
    UNIQUE (run_id, task_id, split, sample_idx),
    FOREIGN KEY (task_id, split) REFERENCES tasks(task_id, split)
);
CREATE TABLE IF NOT EXISTS eval_runs (
    run_id TEXT PRIMARY KEY,
    freeze_id INTEGER REFERENCES freezes,
    config_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS eval_results (
    run_id TEXT NOT NULL REFERENCES eval_runs,
    task_id TEXT NOT NULL,
    split TEXT NOT NULL DEFAULT 'eval' CHECK (split = 'eval'),
    sample_idx INTEGER NOT NULL CHECK (sample_idx >= 0),
    status TEXT NOT NULL CHECK (status IN ('pass','fail','infra_error')),
    resolved INTEGER NOT NULL CHECK (resolved IN (0,1)),
    clean INTEGER NOT NULL CHECK (clean IN (0,1) AND clean <= resolved),
    shard_id TEXT NOT NULL REFERENCES parquet_shards,
    shard_row INTEGER NOT NULL CHECK (shard_row >= 0),
    PRIMARY KEY (run_id, task_id, sample_idx),
    FOREIGN KEY (task_id, split) REFERENCES tasks(task_id, split)
);
CREATE TRIGGER IF NOT EXISTS trajectory_ready BEFORE INSERT ON trajectories BEGIN
    SELECT RAISE(ABORT, 'task not fingerprinted') WHERE NOT EXISTS
        (SELECT 1 FROM v_task_ready WHERE task_id = NEW.task_id AND split = NEW.split);
    SELECT RAISE(ABORT, 'shard split/row mismatch') WHERE NOT EXISTS
        (SELECT 1 FROM parquet_shards WHERE shard_id = NEW.shard_id
         AND corpus = NEW.split AND NEW.shard_row < row_count);
END;
CREATE TRIGGER IF NOT EXISTS result_ready BEFORE INSERT ON eval_results BEGIN
    SELECT RAISE(ABORT, 'task not fingerprinted') WHERE NOT EXISTS
        (SELECT 1 FROM v_task_ready WHERE task_id = NEW.task_id AND split = NEW.split);
    SELECT RAISE(ABORT, 'shard split/row mismatch') WHERE NOT EXISTS
        (SELECT 1 FROM parquet_shards WHERE shard_id = NEW.shard_id
         AND corpus = 'eval' AND NEW.shard_row < row_count);
END;
CREATE TRIGGER IF NOT EXISTS result_update_ready BEFORE UPDATE ON eval_results BEGIN
    SELECT RAISE(ABORT, 'task not fingerprinted') WHERE NOT EXISTS
        (SELECT 1 FROM v_task_ready WHERE task_id = NEW.task_id AND split = NEW.split);
    SELECT RAISE(ABORT, 'shard split/row mismatch') WHERE NOT EXISTS
        (SELECT 1 FROM parquet_shards WHERE shard_id = NEW.shard_id
         AND corpus = 'eval' AND NEW.shard_row < row_count);
END;
-- Identity/provenance is append-only: UPDATE must not bypass INSERT firewalls.
CREATE TRIGGER IF NOT EXISTS tasks_immutable BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT,'immutable tasks'); END;
CREATE TRIGGER IF NOT EXISTS repos_immutable BEFORE UPDATE ON repos BEGIN SELECT RAISE(ABORT,'immutable repos'); END;
CREATE TRIGGER IF NOT EXISTS fp_immutable BEFORE UPDATE ON contamination_fingerprints BEGIN SELECT RAISE(ABORT,'immutable fingerprints'); END;
CREATE TRIGGER IF NOT EXISTS fp_no_delete BEFORE DELETE ON contamination_fingerprints BEGIN SELECT RAISE(ABORT,'immutable fingerprints'); END;
CREATE TRIGGER IF NOT EXISTS freeze_immutable BEFORE UPDATE ON freezes BEGIN SELECT RAISE(ABORT,'immutable freeze'); END;
CREATE TRIGGER IF NOT EXISTS freeze_no_delete BEFORE DELETE ON freezes BEGIN SELECT RAISE(ABORT,'immutable freeze'); END;
CREATE TRIGGER IF NOT EXISTS shards_immutable BEFORE UPDATE ON parquet_shards BEGIN SELECT RAISE(ABORT,'immutable shard'); END;
CREATE TRIGGER IF NOT EXISTS trajectory_update_ready BEFORE UPDATE ON trajectories BEGIN
    SELECT RAISE(ABORT, 'task not fingerprinted') WHERE NOT EXISTS
        (SELECT 1 FROM v_task_ready WHERE task_id = NEW.task_id AND split = NEW.split);
    SELECT RAISE(ABORT, 'shard split/row mismatch') WHERE NOT EXISTS
        (SELECT 1 FROM parquet_shards WHERE shard_id = NEW.shard_id
         AND corpus = NEW.split AND NEW.shard_row < row_count);
END;
CREATE TRIGGER IF NOT EXISTS frozen_fp BEFORE INSERT ON contamination_fingerprints
WHEN NEW.split = 'eval' AND EXISTS (
    SELECT 1 FROM freezes, json_each(freezes.task_refs_json) WHERE json_each.value = NEW.task_id
) BEGIN
    SELECT RAISE(ABORT,'frozen eval fingerprints');
END;
