#!/bin/bash
# 0: reconciled; 1: product mismatch or surviving mutation; 2: harness/coverage error.
set -euo pipefail
sim=$(cd "$(dirname "$0")" && pwd)
source_repo=$HOME/src/drip-v2
ref=origin/main profile=quick seed=1 workers=16 weeks=4 case_id= custom= self=0
usage() {
  echo 'Usage: backoffice/run.sh [--ref origin/main] [--profile quick|quarter|chaos|scale|guards|attacks|danger-room] [--seed N] [--workers N] [--weeks N] [--custom-workload file.json] [--case CASE_ID[,CASE_ID...]] [--self-test]'
}
bad() { echo "HARNESS_ERROR: $*" >&2; exit 2; }
while (($#)); do
  case $1 in
    -h|--help) usage; exit 0;;
    --self-test) self=1; shift; continue;;
    --ref|--profile|--seed|--workers|--weeks|--case|--custom-workload) (($# >= 2)) || bad "missing value for $1";;
    *) bad "unknown argument $1";;
  esac
  case $1 in
    --ref) ref=$2;; --profile) profile=$2;; --seed) seed=$2;; --workers) workers=$2;; --weeks) weeks=$2;;
    --case) case_id=$2;; --custom-workload) custom=$(realpath "$2") || bad "invalid workload path";;
  esac
  shift 2
done
[[ $profile =~ ^(quick|quarter|chaos|scale|guards|attacks|danger-room)$ ]] || bad "unknown profile $profile"
[[ -z $case_id || $case_id =~ ^[a-z0-9-]+(,[a-z0-9-]+)*$ ]] || bad "invalid case ID"
[[ $seed =~ ^(0|[1-9][0-9]{0,9})$ && $workers =~ ^[1-9][0-9]{0,3}$ && $weeks =~ ^[1-9][0-9]?$ ]] ||
  bad "seed, workers and weeks must be nonnegative seed / positive sizes"
((seed <= 4294967292 && workers <= 3000 && weeks <= 52)) || bad "workload size/seed exceeds limit"
budget=${SIM_SHRINK_ATTEMPTS:-32}
[[ $budget =~ ^(0|[1-9][0-9]{0,2})$ ]] || bad "SIM_SHRINK_ATTEMPTS must be 0–999"
[[ -z $custom || -f $custom ]] || bad "workload file not found"
if [[ $self == 1 && ( -n $custom || -n $case_id ) ]] || [[ -n $custom && -n $case_id ]]; then
  bad "choose just one of --self-test, --custom-workload, and --case"
fi
# No static, dynamic, type-only, side-effect, CommonJS or TS import-assignment dependencies.
# Strict lexical guard: the reserved tokens are forbidden even in comments or strings.
[[ -s $sim/oracle.ts ]] || bad "oracle.ts not found"
if grep -Eq '\b(import|require)\b' "$sim/oracle.ts"; then bad "oracle.ts must be dependency-free"; fi

# The oracle and the swarm's random numbers are checked against fixed answers before anything is asked of the product.
tested=$(cd "$sim" && node --test oracle.test.ts swarm.test.ts 2>&1) || { printf '%s\n' "$tested" >&2; bad "oracle or generator self-check failed"; }

out=$(mktemp -d /tmp/opencode/backoffice.XXXXXX) || bad "cannot make artifact directory"
tree=$out/tree
repo=$out/git
mkdir "$out/out" || bad "cannot make replay directory"
cleanup() {
  local status=$?
  trap - EXIT
  rm -rf -- "$tree" "$repo" || status=2
  if ((status > 2)); then status=2; fi
  if ((status == 2)); then echo "HARNESS_ERROR: see $out/run.log" >&2; fi
  exit "$status"
}
trap cleanup EXIT
echo "Artifacts: $out"
# Borrow the local object store read-only. Fetch and populate the detached tree in
# the artifact directory; do not even change refs/worktree metadata in ~/src/drip-v2.
git clone --quiet --shared --mirror "$source_repo" "$repo" || bad "cannot borrow drip-v2 objects"
upstream=$(git -C "$source_repo" remote get-url origin) || bad "cannot read drip-v2 upstream"
git -C "$repo" fetch --quiet --no-tags "$upstream" +refs/heads/main:refs/remotes/origin/main || bad "cannot fetch drip-v2"
sha=$(git -C "$repo" rev-parse --verify --end-of-options "$ref^{commit}") || bad "cannot resolve $ref"
[[ $sha =~ ^[0-9a-f]{40}$ ]] && git -C "$repo" merge-base --is-ancestor "$sha" origin/main ||
  bad "$ref is not on drip-v2 origin/main"
git -C "$repo" worktree add --quiet --detach "$tree" "$sha" || bad "cannot create detached checkout"
overlay=$tree/wiring/test/sim
mkdir "$overlay" || bad "overlay path exists at $sha"
cp "$sim"/box.sh "$sim"/*.ts "$overlay/" || bad "cannot overlay simulation"
if [[ -n $custom ]]; then cp "$custom" "$overlay/custom.json" || bad "cannot stage workload"; fi
waves=$(git -C "$sim" rev-parse HEAD) || bad "cannot read dripwaves HEAD"
if [[ -n $(git -C "$sim" status --porcelain -- .) ]]; then waves="$waves-dirty"; fi
(
  cd "$tree"
  testbox run --cores 4 -- bash wiring/test/sim/box.sh "$sha" "$profile" "$seed" "$workers" "$weeks" "${case_id:--}" "$self" "$budget"
) >"$out/run.log" 2>&1 && remote=0 || remote=$?

python3 -c '
import json, pathlib, sys

folder, sha, waves, profile, remote, stamp, cases = sys.argv[1:]
out = pathlib.Path(folder)
plan, complete, results, errors, container, crashes, telemetry = [], [], [], [], [], [], {}
for line in (out / "run.log").read_text(errors="replace").splitlines():
    prefix, _, text = line.partition(" ")
    try:
        if prefix == "SIM_PLAN":
            plan.append(json.loads(text))
        elif prefix == "SIM_RESULT":
            results.append(json.loads(text))
        elif prefix == "SIM_COMPLETE":
            complete.append(text)
        elif prefix == "SIM_CONTAINER":
            container.append(text)
        elif prefix == "SIM_POSTGRES_CRASH":
            crashes.append(text)
        elif prefix == "SIM_JOB_ERROR":
            errors.append(f"Shard process failed: {text}")
        elif line.startswith("{"):
            event = json.loads(line)
            if event.get("event") == "operation" and isinstance(event.get("statements"), int):
                op = telemetry.setdefault(event.get("name", "unknown"), {"calls": 0, "max": 0, "over": 0})
                op["calls"] += 1
                op["max"] = max(op["max"], event["statements"])
                op["over"] += int(event.get("over", False) is True)
    except json.JSONDecodeError:
        if prefix.startswith("SIM_"):
            errors.append(f"Invalid {prefix} record")

by_id = {r["id"]: r for r in results}
if (
    remote != "0" or complete != [sha] or len(plan) != 1 or plan[0]["sha"] != sha
    or not plan[0]["jobs"] or sorted(plan[0]["jobs"]) != sorted(by_id)
    or len(by_id) != len(results)
):
    errors.append(f"Invalid or incomplete testbox run (transport exit {remote})")
if plan:
    results = [by_id[k] for k in plan[0]["jobs"] if k in by_id]

def save(path, value):
    (out / path).write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")

fail, coverage, workloads, mutation = False, {}, [], []
always, checked, broken, sometimes = {}, {}, {}, {}
priority = ["NOT_RUN", "NOT_IMPLEMENTED", "MOCKED (not proven)", "EXERCISED_ONLY", "EXPECTED_REFUSAL", "PROVEN", "FAIL"]
lines = ["# Back-office simulation", "", f"**{stamp}**", "", f"drip-v2 `{sha}` · dripwaves `{waves}` · {profile}", ""]
for r in results:
    name, findings, status = r["id"], r["findings"], r["status"]
    if r.get("stamp") != stamp or status not in ("pass", "fail", "harness"):
        errors.append(f"{name}: malformed result")
    plant = r.get("plant")
    error = r.get("error")
    lines.append(f"## {name}: {status}")
    if error:
        lines.append(f"- {error}")
    if status == "harness":
        errors.append("{}: {}".format(name, error or "unclassified coverage"))
    if plant:
        control = by_id.get(r.get("control"), {})
        killed = (status == "fail" and control.get("status") == "pass"
                  and control.get("workload") == r["workload"] and r.get("mutationApplied") and any(
                      f.get("source") != "operation" and f["invariant"] == r["target"]
                      and f["check"].startswith(r.get("targetCheck", "")) for f in findings))
        mutation.append({"plant": plant, "expected": r["target"], "killed": bool(killed),
                         "control": control.get("status", "missing")})
        lines.append(f"- Mutation {plant}: " + ("killed" if killed else "survived or wrong invariant"))
        fail |= not killed
    elif status != "harness":
        fail |= status == "fail"
    for f in findings:
        key = f["check"]
        inv = f["invariant"]
        expected, actual = (json.dumps(f[k], ensure_ascii=False) for k in ("expected", "actual"))
        at = " (act {})".format(f["step"] + 1) if f.get("step", -1) >= 0 else ""
        fraction = f.get("exact")
        exact = f" (exact `{fraction}`)" if fraction else ""
        lines.append(f"- {inv} {key}{at}: expected `{expected}`{exact}, actual `{actual}`")
    ceiling = r.get("ceiling_only", [])
    if ceiling:
        lines.append(f"- Ceiling-only observations: {len(ceiling)} (each equals the separate round-up prediction; no underpayment).")
    for p in r.get("policies", []):
        lines.append("- Policy observation, {} (act {}): by line `{}` (expected), by invoice `{}`, difference `{}`.".format(p["check"], p["step"] + 1, p["byLine"], p["byInvoice"], p["differenceUsd"]))
    if r.get("blocked"):
        lines.append("- Dependent acts blocked: {}. See report.json.".format(len(r["blocked"])))
    if r.get("candidateError"):
        lines.append("- Reducer candidate error: " + r["candidateError"])
    if r.get("always"):
        always = r["always"]
        for key, n in r["checked"].items():
            checked[key] = checked.get(key, 0) + n
        for f in findings:
            broken[f["invariant"]] = broken.get(f["invariant"], 0) + 1
        for key, n in r["sometimes"].items():
            sometimes.setdefault(key, {})[name] = n
    for i, small in enumerate(r.get("branchMinima", []), 1):
        path = f"out/{name}-branch-{i}.min.json"
        save(path, {**r["workload"], "acts": r["workload"]["acts"][:small["after"]] + [{"kind": "branch", "branches": [small["acts"]]}]})
        lines.append("- Branch replay: `{}` ({}; {} acts after the checkpoint, {} fresh copies tried).".format(path, small["check"], len(small["acts"]), small["tries"]))
    if not plant:
        for key, value in r["coverage"].items():
            if priority.index(value) > priority.index(coverage.get(key, "NOT_RUN")) or key not in coverage:
                coverage[key] = value
        work = r["workload"]
        workloads.append(work)
        if name.isascii() and all(c.isalnum() or c in "_-" for c in name):
            save(f"out/{name}.json", work)
        made_primary = False
        for i, trial in enumerate(r.get("minima", []), 1):
            minimum = trial["workload"]
            if minimum is None:
                # Trials left over and nothing smaller found: leaving out any one press loses the failure.
                verdict = "trials ran out before a smaller repro was found" if trial["exhausted"] else "already minimal"
                lines.append("- {}: {} ({} new trials; replay `{}`).".format(trial["group"], verdict, trial["attempts"], f"out/{name}.json"))
                continue
            path = "out/{}{}.min.json".format(minimum["seed"] if name.startswith("seed-") else name, f"-{i}" if made_primary else "")
            made_primary = True
            save(path, minimum)
            lines.append("- Replay: `{}` ({}; {} acts, {} new trials{}).".format(
                path, trial["group"], len(minimum["acts"]), trial["attempts"], ", bounded" if trial["exhausted"] else ""))
    if r.get("metrics"):
        lines += ["", "| Operation | Calls/groups | p50 ms | p95 ms | Client SQL | p95 SQL |", "|---|---:|---:|---:|---:|---:|"]
        lines += ["| {} | {} | {} | {} | {} | {} |".format(op, m["calls"], m["p50_ms"], m["p95_ms"], m["sql"], m["p95_sql"])
                  for op, m in sorted(r["metrics"].items())]
    if r.get("resources"):
        lines.append("- All observed client SQL: {clientStatements}; Node max RSS: {rssMaxKiB} KiB.".format(**r["resources"]))
    if r.get("checked"):
        lines.append("- Comparisons: " + ", ".join(f"{k} ×{v}" for k, v in sorted(r["checked"].items(), key=lambda item: int(item[0][1:]))))
    lines.append("")

if always:
    lines += ["## ALWAYS", "", "| Invariant | Comparisons | Failed |", "|---|---:|---:|",
              *["| {} {} | {} | {} |".format(k, always[k], checked.get(k, 0), broken.get(k, 0)) for k in sorted(always, key=lambda k: int(k[1:]))], ""]
    # A replay or one picked seed need not reach everything. A campaign must.
    floor = profile == "danger-room" and not cases
    must = next((r["mandatory"] for r in results if r.get("mandatory")), [])
    lines += ["## SOMETIMES", "", "| Situation | Hits | Seeds that reached it |", "|---|---:|---:|"]
    for key, hits in sometimes.items():
        total = sum(hits.values())
        lines.append("| {} | {} | {}/{} |".format(key, total, sum(1 for n in hits.values() if n), len(hits)))
        if floor and total == 0 and key in must:
            fail = True
            lines.append(f"| **{key} was never reached: the campaign fails** | 0 | |")
    lines.append("")
code = 2 if errors else 1 if fail else 0
verdict = ("PASS", "FAIL", "HARNESS_ERROR")[code]
if errors:
    lines += ["## Harness errors", "", *[f"- {e}" for e in errors], ""]
if crashes:
    lines += ["## PostgreSQL process crashes, run again once", "", *[f"- {c}" for c in crashes], ""]
lines += ["## Container resources", "", *[f"- `{m}`" for m in container], ""]
over = [(name, m) for name, m in sorted(telemetry.items()) if m["over"]]
if over:
    lines += ["## Product SQL budget telemetry", "", "The live `over` flag is advisory, not a forced abort.", "",
              "| Operation | Flagged/total | Max product statements |", "|---|---:|---:|",
              *["| {} | {}/{} | {} |".format(name, m["over"], m["calls"], m["max"]) for name, m in over], ""]
lines += ["## Capability coverage", "", "A PROVEN row covers the independently reconciled output in this workload, not every branch of the capability.", "",
          "| Capability | Status |", "|---|---|",
          *[f"| {key} | {value} |" for key, value in sorted(coverage.items())], ""]
lines.insert(4, f"**{verdict}**")
save("report.json", dict(stamp=stamp, verdict=verdict, dripV2=sha, dripwaves=waves, profile=profile,
                          sometimes=sometimes,
                          errors=errors, coverage=coverage, mutation=mutation, results=results, container=container, telemetry=telemetry))
save("workload.json", workloads[0] if len(workloads) == 1 else workloads)
(out / "report.md").write_text("\n".join(lines))
print(stamp)
print("{}: {} completed; {} findings; {}/{} mutations killed; {}/report.md".format(
    verdict, len(results), sum(len(r["findings"]) for r in results),
    sum(m["killed"] for m in mutation), len(mutation), out))
sys.exit(10 + code)
' "$out" "$sha" "$waves" "$profile" "$remote" "$(sed -n 's/^export const MOCKS = "\(.*\)";$/\1/p' "$sim/oracle.ts")" "${case_id:-${custom:+custom}}" && parsed=0 || parsed=$?
case $parsed in
  10) exit 0;; 11) exit 1;; *) exit 2;;
esac
