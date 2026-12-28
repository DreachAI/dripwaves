#!/bin/bash
# Only inside testbox's disposable, unprivileged container.
set -euo pipefail
[[ $PWD == /work && ${DATABASE_URL:-} == postgres://postgres@127.0.0.1:5432/postgres && $(id -u) != 0 ]] ||
  { echo "This script needs the disposable testbox container" >&2; exit 2; }
sha=$1 profile=$2 seed=$3 workers=$4 weeks=$5 case_id=$6 self=$7
sim=$PWD/wiring/test/sim
pg=/usr/lib/postgresql/18/bin
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

shopt -s nullglob
libs=(/usr/lib/*/faketime/libfaketime.so.1)
if [[ -f /usr/lib/faketime/libfaketime.so.1 ]]; then libs+=(/usr/lib/faketime/libfaketime.so.1); fi
if ((${#libs[@]})); then
  lib=${libs[0]}
else
  [[ $(uname -m) == x86_64 ]] || { echo "No pinned libfaketime package for this architecture"; exit 2; }
  file=libfaketime_0.9.10-2.1_amd64.deb
  curl --fail --silent --show-error --retry 2 \
    "https://deb.debian.org/debian/pool/main/f/faketime/$file" -o "$scratch/$file"
  printf '%s  %s\n' b09481e7690680966005330c3f907bba4b5eefc35e1faaea4783cc55655d1150 "$scratch/$file" | sha256sum --check
  dpkg-deb --extract "$scratch/$file" "$scratch/lib"
  lib=$scratch/lib/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1
fi
node --input-type=module -e '
  import { existsSync, readFileSync, writeFileSync } from "node:fs";
  import { plan } from "./wiring/test/sim/workload.ts";
  const [dir, sha, profile, seed, workers, weeks, which, self] = process.argv.slice(1);
  const file = "wiring/test/sim/custom.json";
  const custom = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  const jobs = plan(profile, +seed, +workers, +weeks, which, self === "1", custom);
  for (const job of jobs) writeFileSync(`${dir}/${job.id}.job.json`, JSON.stringify(job));
  console.log("SIM_PLAN " + JSON.stringify({ sha, jobs: jobs.map(({ id }) => id) }));
' "$scratch" "$sha" "$profile" "$seed" "$workers" "$weeks" "$case_id" "$self"

# Testbox already starts this same user's PostgreSQL. Stop it before occupying 5432.
[[ -O /pg && -f /pg/postmaster.pid ]] || { echo "Missing owned testbox bootstrap cluster"; exit 2; }
"$pg/pg_ctl" -D /pg -m fast -w stop
"$pg/initdb" -D "$scratch/template" --encoding=UTF8 --locale=C.UTF-8 --auth=trust --username=postgres >/dev/null

run_job() (
  set -euo pipefail
  dir=$1 job=$2 output=$3
  mkdir "$dir" || exit 2
  cp -a "$scratch/template" "$dir/pg" || exit 2
  trap '"$pg/pg_ctl" -D "$dir/pg" -m immediate -w stop >/dev/null 2>&1 || :; rm -rf "$dir"' EXIT
  eval_args=$(node -e '
    const { workload, plant } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const at = Date.parse(workload.start);
    if (!Number.isFinite(at)) process.exit(2);
    console.log([Math.floor(at / 1000) - 3 * 86400, workload.unshifted ? 0 : 1, plant ?? "-"].join(" "));
  ' "$job") || exit 2
  read -r start shifted plant <<<"$eval_args"
  port=$4
  clock=()
  if [[ $shifted == 1 ]]; then
    printf '%+ds\n' "$((start - $(date +%s)))" >"$dir/offset" || exit 2
    clock=(env "LD_PRELOAD=$lib" "FAKETIME_TIMESTAMP_FILE=$dir/offset" FAKETIME_NO_CACHE=1 DONT_FAKE_MONOTONIC=1)
  fi
  {
    if ! "${clock[@]}" "$pg/pg_ctl" -D "$dir/pg" -l "$dir/postgres.log" -o \
      "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories=$dir -c shared_buffers=64MB -c max_connections=80 -c fsync=off -c autovacuum=off" -w start; then
      cat "$dir/postgres.log"; exit 2
    fi
    DATABASE_URL="postgres://postgres@127.0.0.1:$port/postgres" SIM_SHIFTED_CLOCK="$shifted" \
      SIM_PLANT="$plant" SIM_MUTATION_LOG="$dir/plant" SIM_JOB="$job" \
      "${clock[@]}" pnpm exec vitest run --config "$sim/vitest.config.ts" --no-color --reporter=dot
  } >"$output" 2>&1
)

shrink_job() {
  # Candidates must get new Node and PG processes. Rewinding an existing shard
  # would invalidate both UUID ordering and the very bug we are trying to reduce.
  node --input-type=module -e '
    import { spawnSync } from "node:child_process";
    import { readFileSync, writeFileSync } from "node:fs";
    import { isDeepStrictEqual } from "node:util";
    import { shrink } from "./wiring/test/sim/workload.ts";
    const [result, dir, port] = process.argv.slice(1);
    const load = (s) => JSON.parse(s.split("\n").find((l) => l.startsWith("SIM_RESULT ")).slice(11));
    const report = load(readFileSync(result, "utf8"));
    if (!report.generated || report.status !== "fail") process.exit(0);
    // Prefer a local worker discrepancy over an aggregate downstream of it.
    const { invariant, check, expected, actual, step } =
      report.findings.find((f) => f.invariant === "I1" && /^gross quote: worker-\d+$/.test(f.check)) ?? report.findings[0];
    let attempts = 0;
    const reproduces = async (workload) => {
      const file = `${result}.trial.json`, log = `${result}.trial.log`;
      writeFileSync(file, JSON.stringify({ id: report.id, workload }));
      attempts += 1;
      const child = spawnSync("bash", ["-c", "run_job \"$@\"", "-", dir, file, log, port]);
      if (child.status !== 0) throw new Error(`Shrinking candidate could not run: ${child.stderr}`);
      const trial = load(readFileSync(log, "utf8"));
      return trial.status === "fail" && trial.findings.some((f) =>
        f.invariant === invariant && f.check === check && isDeepStrictEqual(f.expected, expected) && isDeepStrictEqual(f.actual, actual));
    };
    let source = report.workload;
    if (step >= 0 && step + 1 < source.acts.length) {
      const prefix = { ...source, acts: source.acts.slice(0, step + 1) };
      if (await reproduces(prefix)) source = prefix;
    }
    const worker = /^(?:gross quote|saved gross|paid hours|regular\/OT hours): (worker-\d+)$/.exec(check)?.[1];
    if (worker) {
      const jobs = source.jobs.filter((j) => j.worker === worker);
      const ids = new Set(jobs.map((j) => j.id));
      const acts = source.acts.flatMap((a) => {
        if ("job" in a) return ids.has(a.job) ? [a] : [];
        if (a.kind === "approve") {
          const picked = a.jobs.filter((id) => ids.has(id));
          return picked.length ? [{ ...a, jobs: picked }] : [];
        }
        return ["pay", "tax", "lock", "void", "register"].includes(a.kind) ? [a] : [];
      });
      const solo = { ...source, jobs, workers: source.workers.filter((p) => p.id === worker), acts };
      if (await reproduces(solo)) source = solo;
    }
    const minimal = await shrink(source, reproduces);
    writeFileSync(result, "SIM_RESULT " + JSON.stringify({ ...report, minimal, minimized: { invariant, check, attempts } }) + "\n");
  ' "$@"
}
export pg sim scratch lib
export -f run_job

jobs=("$scratch"/*.job.json)
shards=4
if [[ $profile == scale || $case_id != - || ${#jobs[@]} == 1 ]]; then shards=1; fi
pids=()
for ((shard=0; shard<shards; shard++)); do
  (
    for ((i=shard; i<${#jobs[@]}; i+=shards)); do
      job=${jobs[i]}
      name=$(basename "$job" .job.json)
      log=$scratch/$name.log
      if ! run_job "$scratch/shard-$shard" "$job" "$log" "$((5432+shard))"; then
        cat "$log"; exit 2
      fi
      grep '^SIM_RESULT ' "$log" >"$scratch/$name.result" || { cat "$log"; exit 2; }
      shrink_job "$scratch/$name.result" "$scratch/shrink-$shard" "$((5432+shard))" || exit 2
    done
  ) &
  pids+=("$!")
done
rc=0
for pid in "${pids[@]}"; do wait "$pid" || rc=2; done
for result in "$scratch"/*.result; do cat "$result"; done
((rc == 0)) || exit 2
echo "SIM_COMPLETE $sha"
