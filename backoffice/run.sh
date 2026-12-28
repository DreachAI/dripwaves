#!/bin/bash
# 0: reconciled; 1: product mismatch or surviving mutation; 2: harness/coverage error.
set -euo pipefail
sim=$(cd "$(dirname "$0")" && pwd)
repo=$HOME/src/drip-v2
ref=origin/main profile=quick seed=1 workers=16 weeks=4 case_id= custom= self=0
usage() {
  echo 'Usage: backoffice/run.sh [--ref origin/main] [--profile quick|quarter|chaos|scale] [--seed N] [--workers N] [--weeks N] [--custom-workload file.json] [--case CASE_ID] [--self-test]'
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
[[ $profile =~ ^(quick|quarter|chaos|scale)$ ]] || bad "unknown profile $profile"
[[ -z $case_id || $case_id =~ ^[a-z0-9-]+$ ]] || bad "invalid case ID"
[[ $seed =~ ^(0|[1-9][0-9]{0,9})$ && $workers =~ ^[1-9][0-9]{0,3}$ && $weeks =~ ^[1-9][0-9]?$ ]] ||
  bad "seed, workers and weeks must be nonnegative seed / positive sizes"
((seed <= 4294967292 && workers <= 1000 && weeks <= 52)) || bad "workload size/seed exceeds limit"
[[ -z $custom || -f $custom ]] || bad "workload file not found"
if [[ $self == 1 && ( -n $custom || -n $case_id ) ]] || [[ -n $custom && -n $case_id ]]; then
  bad "choose just one of --self-test, --custom-workload, and --case"
fi
# No static, dynamic, type-only, side-effect, CommonJS or TS import-assignment dependencies.
# Strict lexical guard: the reserved tokens are forbidden even in comments or strings.
[[ -s $sim/oracle.ts ]] || bad "oracle.ts not found"
if grep -Eq '\b(import|require)\b' "$sim/oracle.ts"; then bad "oracle.ts must be dependency-free"; fi

out=$(mktemp -d /tmp/opencode/backoffice.XXXXXX) || bad "cannot make artifact directory"
tree=$out/tree
mkdir "$out/out" || bad "cannot make replay directory"
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -e $tree/.git ]] && ! git -C "$repo" worktree remove --force "$tree"; then status=2; fi
  if ((status > 2)); then status=2; fi
  if ((status == 2)); then echo "HARNESS_ERROR: see $out/run.log" >&2; fi
  exit "$status"
}
trap cleanup EXIT
echo "Artifacts: $out"
git -C "$repo" fetch --quiet origin main || bad "cannot fetch drip-v2"
sha=$(git -C "$repo" rev-parse --verify --end-of-options "$ref^{commit}") || bad "cannot resolve $ref"
[[ $sha =~ ^[0-9a-f]{40}$ ]] && git -C "$repo" merge-base --is-ancestor "$sha" origin/main ||
  bad "$ref is not on drip-v2 origin/main"
git -C "$repo" worktree add --quiet --detach "$tree" "$sha" || bad "cannot create detached checkout"
overlay=$tree/wiring/test/sim
mkdir "$overlay" || bad "overlay path exists at $sha"
cp "$sim"/{box.sh,vitest.config.ts,workload.ts,oracle.ts,sim.test.ts} "$overlay/" || bad "cannot overlay simulation"
if [[ -n $custom ]]; then cp "$custom" "$overlay/custom.json" || bad "cannot stage workload"; fi
waves=$(git -C "$sim" rev-parse HEAD) || bad "cannot read dripwaves HEAD"
if [[ -n $(git -C "$sim" status --porcelain -- .) ]]; then waves="$waves-dirty"; fi
(
  cd "$tree"
  testbox run --cores 4 -- bash wiring/test/sim/box.sh "$sha" "$profile" "$seed" "$workers" "$weeks" "${case_id:--}" "$self"
) >"$out/run.log" 2>&1 && remote=0 || remote=$?

python3 -c '
import json, pathlib, sys

folder, sha, waves, profile, remote = sys.argv[1:]
out = pathlib.Path(folder)
stamp = "Vertex payroll tax: MOCKED (not proven). ADP filings: MOCKED (not proven)."
plan, complete, results, errors = [], [], [], []
for line in (out / "run.log").read_text(errors="replace").splitlines():
    prefix, _, text = line.partition(" ")
    try:
        if prefix == "SIM_PLAN":
            plan.append(json.loads(text))
        elif prefix == "SIM_RESULT":
            results.append(json.loads(text))
        elif prefix == "SIM_COMPLETE":
            complete.append(text)
    except json.JSONDecodeError:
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
        killed = status == "fail" and control.get("status") == "pass" and r.get("mutationApplied") and any(
            f["invariant"] == r["target"] for f in findings)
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
        lines.append(f"- {inv} {key}{at}: expected `{expected}`, actual `{actual}`")
    if not plant:
        for key, value in r["coverage"].items():
            if priority.index(value) > priority.index(coverage.get(key, "NOT_RUN")) or key not in coverage:
                coverage[key] = value
        work = r["workload"]
        workloads.append(work)
        if name.isascii() and all(c.isalnum() or c in "_-" for c in name):
            save(f"out/{name}.json", work)
        if r.get("minimal") is not None:
            minimum = r["minimal"]
            seed = minimum["seed"]
            save(f"out/{seed}.min.json", minimum)
            signature = r["minimized"]
            lines.append("- Replay: `out/{}.min.json` ({} {}, {} acts; {} candidates)".format(
                seed, signature["invariant"], signature["check"], len(minimum["acts"]), signature["attempts"]))
    if r.get("metrics"):
        meters = r["metrics"].values()
        lines.append("- Measured {} operation calls/groups; {} SQL statements; largest operation p95 {} ms.".format(
            sum(m["calls"] for m in meters), sum(m["sql"] for m in meters), max(m["p95_ms"] for m in meters)))
    if r.get("checked"):
        lines.append("- Comparisons: " + ", ".join(f"{k} ×{v}" for k, v in sorted(r["checked"].items(), key=lambda item: int(item[0][1:]))))
    lines.append("")

code = 2 if errors else 1 if fail else 0
verdict = ("PASS", "FAIL", "HARNESS_ERROR")[code]
if errors:
    lines += ["## Harness errors", "", *[f"- {e}" for e in errors], ""]
lines += ["## Capability coverage", "", "A PROVEN row covers the independently reconciled output in this workload, not every branch of the capability.", "",
          "| Capability | Status |", "|---|---|",
          *[f"| {key} | {value} |" for key, value in sorted(coverage.items())], ""]
lines.insert(4, f"**{verdict}**")
save("report.json", dict(stamp=stamp, verdict=verdict, dripV2=sha, dripwaves=waves, profile=profile,
                         errors=errors, coverage=coverage, mutation=mutation, results=results))
save("workload.json", workloads[0] if len(workloads) == 1 else workloads)
(out / "report.md").write_text("\n".join(lines))
print(stamp)
print("{}: {} completed; {} findings; {}/{} mutations killed; {}/report.md".format(
    verdict, len(results), sum(len(r["findings"]) for r in results),
    sum(m["killed"] for m in mutation), len(mutation), out))
sys.exit(10 + code)
' "$out" "$sha" "$waves" "$profile" "$remote" && parsed=0 || parsed=$?
case $parsed in
  10) exit 0;; 11) exit 1;; *) exit 2;;
esac
