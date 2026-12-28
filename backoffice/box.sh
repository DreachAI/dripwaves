#!/bin/bash
# Only inside testbox's disposable, unprivileged container.
set -euo pipefail
[[ $PWD == /work && ${DATABASE_URL:-} == postgres://postgres@127.0.0.1:5432/postgres && $(id -u) != 0 ]] ||
  { echo "This script needs the disposable testbox container" >&2; exit 2; }
sha=$1 profile=$2 seed=$3 workers=$4 weeks=$5 case_id=$6 self=$7
SIM_SHRINK_ATTEMPTS=$8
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
  # A long deadlock timeout means fewer timer signals, each of which can crash a process under the clock library.
  {
    if ! "${clock[@]}" "$pg/pg_ctl" -D "$dir/pg" -l "$dir/postgres.log" -o \
      "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories=$dir -c shared_buffers=64MB -c max_connections=80 -c fsync=off -c autovacuum=off -c deadlock_timeout=30s" -w start; then
      cat "$dir/postgres.log"; exit 2
    fi
    if ! DATABASE_URL="postgres://postgres@127.0.0.1:$port/postgres" SIM_SHIFTED_CLOCK="$shifted" \
      SIM_PLANT="$plant" SIM_MUTATION_LOG="$dir/plant" SIM_JOB="$job" \
      "${clock[@]}" pnpm exec vitest run --config "$sim/vitest.config.ts" --no-color --reporter=dot; then
      cat "$dir/postgres.log"
      exit 2
    fi
  } 2>&1 | if [[ $profile == scale ]]; then tee "$output"; else cat >"$output"; fi
)

shrink_job() {
  # Candidates must get new Node and PG processes. Rewinding an existing shard
  # would invalidate both UUID ordering and the very bug we are trying to reduce.
  node --input-type=module -e '
    import { spawnSync } from "node:child_process";
    import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
    import { isDeepStrictEqual } from "node:util";
    import { focus, shrink } from "./wiring/test/sim/workload.ts";
    const [result, dir, port] = process.argv.slice(1);
    const load = (s) => JSON.parse(s.split("\n").find((l) => l.startsWith("SIM_RESULT ")).slice(11));
    const report = load(readFileSync(result, "utf8"));
    if (!report.generated || report.status !== "fail") process.exit(0);
    // Never shrink an allowed ceiling note. Keep every observed finding in the
    // report; group repeated occurrences of the same check for the reducer.
    const reason = (f) => /\x22reason\x22:\x22([^\x22]+)/.exec(String(f.actual))?.[1];
    const money = (v) => typeof v === "string" && /^-?\d+\.\d{2}$/.test(v);
    const delta = (e, a) => BigInt(a.replace(".", "")) - BigInt(e.replace(".", ""));
    const shape = (f) => {
      const grossDelta = f.invariant === "I1" && money(f.expected) && money(f.actual) ? delta(f.expected, f.actual) : null;
      const detail = reason(f) ?? (grossDelta === null ? "" : `${grossDelta < 0n ? "underpaid" : "overpaid"} ${grossDelta} cents`);
      return `${f.invariant} ${f.check.replace(/worker-\d+/g, "worker-N")}${detail ? ` (${detail})` : ""}`;
    };
    const groups = new Map();
    for (const f of report.findings) {
      const group = shape(f);
      if (!groups.has(group)) groups.set(group, { f, count: 0 });
      groups.get(group).count++;
    }
    const targets = [...groups].sort(([a], [b]) => Number(a.startsWith("I1 ")) - Number(b.startsWith("I1 ")));
    const budget = Number(process.env.SIM_SHRINK_ATTEMPTS ?? 32);
    const tested = new Map();
    let attempts = 0, candidateError;
    const observe = (workload) => {
      const candidate = JSON.stringify(workload);
      if (tested.has(candidate)) return tested.get(candidate);
      const file = `${result}.trial.json`, log = `${result}.trial.log`;
      rmSync(log, { force: true });
      writeFileSync(file, JSON.stringify({ id: report.id, workload }));
      attempts += 1;
      const child = spawnSync("bash", ["-c", "run_job \"$@\"", "-", dir, file, log, port], { timeout: 300_000 });
      const output = existsSync(log) ? readFileSync(log, "utf8") : String(child.stderr ?? child.error ?? "");
      if (child.status !== 0 || !output.split("\n").some((line) => line.startsWith("SIM_RESULT "))) {
        candidateError = `candidate ${attempts} exit ${child.status}, signal ${child.signal}: ${output.slice(-4000)}`;
        return [];
      }
      const trial = load(output);
      if (trial.status === "harness") {
        candidateError = `candidate ${attempts} harness error: ${trial.error}`;
        return [];
      }
      tested.set(candidate, trial.findings);
      return trial.findings;
    };
    const reproduce = (workload, { invariant, check, expected, actual }) => {
      const diff = (e, a) => {
        if (Array.isArray(e) && Array.isArray(a) && e.length === a.length) return e.map((v, i) => diff(v, a[i]));
        if (money(e) && money(a)) return delta(e, a).toString();
        return [e, a];
      };
      return observe(workload).some((f) => f.invariant === invariant && f.check === check &&
        (check.endsWith(": unexpected refusal or crash")
          ? String(f.actual).split(" got ")[0] === String(actual).split(" got ")[0] && reason(f) === reason({ actual })
          : isDeepStrictEqual(diff(f.expected, f.actual), diff(expected, actual))));
    };
    const minima = [];
    for (const [i, [group, { f, count }]] of targets.entries()) {
      const started = attempts;
      const limit = Math.min(budget, started + Math.max(2, Math.floor((budget - started) / (targets.length - i))));
      let source = report.workload;
      const reproduces = async (w) => attempts < limit && reproduce(w, f);
      if (f.step >= 0 && f.step + 1 < source.acts.length) {
        const prefix = { ...source, acts: source.acts.slice(0, f.step + 1) };
        if (await reproduces(prefix)) source = prefix;
      }
      const solo = f.step >= 0 ? focus(source, f.step) : null;
      if (solo && solo.acts.length < source.acts.length && await reproduces(solo)) source = solo;
      const minimal = await shrink(source, reproduces, () => attempts < limit);
      minima.push({ group, count, attempts: attempts - started, exhausted: attempts >= limit,
        workload: minimal.acts.length < report.workload.acts.length ? minimal : null });
    }
    writeFileSync(result, "SIM_RESULT " + JSON.stringify({ ...report, minima, candidateError }) + "\n");
  ' "$@"
}
export pg sim scratch lib profile
export SIM_SHRINK_ATTEMPTS
export -f run_job

jobs=("$scratch"/*.job.json)
shards=4
if [[ $profile == scale || ${#jobs[@]} == 1 ]]; then shards=1; fi
pids=()
for ((shard=0; shard<shards; shard++)); do
  (
    for ((i=shard; i<${#jobs[@]}; i+=shards)); do
      job=${jobs[i]}
      name=$(basename "$job" .job.json)
      log=$scratch/$name.log
      # The likely cause of a crashed PostgreSQL process here is the clock library: it opens its offset file, and so
      # allocates memory, inside PostgreSQL's timer signal handler. Such a run is repeated once, printed and counted.
      crashed() { grep -qE 'was terminated by signal (6|11):' "$log"; }
      run_job "$scratch/shard-$shard" "$job" "$log" "$((5432+shard))" && ran=0 || ran=$?
      if [[ $profile != scale && -e $log ]] && crashed; then
        { printf 'SIM_POSTGRES_CRASH %s (run again)\n' "$name"; grep -E -B1 -A1 'was terminated by signal (6|11):' "$log" | cut -c1-300; } || :
        run_job "$scratch/shard-$shard" "$job" "$log" "$((5432+shard))" && ran=0 || ran=$?
      fi
      if [[ $ran != 0 ]]; then
        printf 'SIM_JOB_ERROR %s\n' "$name"
        [[ $profile == scale || ! -e $log ]] || cat "$log"
        exit 2
      fi
      grep '^SIM_RESULT ' "$log" >"$scratch/$name.result" || { cat "$log"; exit 2; }
      shrink_job "$scratch/$name.result" "$scratch/shrink-$shard" "$((5432+shard))" || exit 2
      # Out as soon as it is known, one shard at a time, so a lost runner does not lose finished work.
      [[ $profile == scale ]] || flock "$scratch/print" cat "$scratch/$name.result"
    done
  ) &
  pids+=("$!")
done
rc=0
for pid in "${pids[@]}"; do wait "$pid" || rc=2; done
for metric in memory.max memory.peak memory.events; do
  if [[ -r /sys/fs/cgroup/$metric ]]; then printf 'SIM_CONTAINER %s %s\n' "$metric" "$(xargs </sys/fs/cgroup/"$metric")"; fi
done
for log in "$scratch"/*.log; do
  [[ $profile == scale ]] && continue
  printf '\n--- Shard job: %s ---\n' "$(basename "$log" .log)"
  grep -v '^SIM_RESULT ' "$log" || :
done
((rc == 0)) || exit 2
echo "SIM_COMPLETE $sha"
