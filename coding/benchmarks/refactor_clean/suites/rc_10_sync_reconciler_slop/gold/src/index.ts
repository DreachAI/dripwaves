export type Entry = {
  tenant: string;
  id: string;
  revision: number;
  value: string | null;
};
export type Policy = "local" | "remote" | "newer";
export type Conflict = {
  id: string;
  winner: "local" | "remote";
  revision: number;
};
export type Reconciled = { entries: Entry[]; conflicts: Conflict[] };
type Branch = "local" | "remote";
type Side = "base" | Branch;
const TIE_WINNER = "remote";
const DEFAULT_POLICY = "newer";
const fail = (code: string): never => { throw new RangeError(code); };

function index(tenant: string, rows: readonly Entry[], side: Side): Map<string, Entry> {
  const result = new Map<string, Entry>();
  for (const row of rows) {
    if (row.tenant !== tenant) continue;
    const { id, revision, value } = row;
    if (!id) fail(`BAD_ID:${side}`);
    if (result.has(id)) fail(`DUPLICATE:${side}:${id}`);
    if (!Number.isSafeInteger(revision) || revision < 0) fail(`REVISION:${side}:${id}`);
    result.set(id, { id, tenant, revision, value });
  }
  return result;
}
function changed(base: Entry | undefined, branch: Entry | undefined, side: Branch): boolean {
  // An omitted row is no opinion; only a present row with a null value deletes.
  if (!branch) return false;
  if (!base) return true;
  const differs = branch.value !== base.value;
  if (branch.revision < base.revision || (branch.revision === base.revision && differs)) {
    fail(`STALE:${side}:${branch.id}`);
  }
  return differs;
}
function winner(policy: Policy, local: Entry, remote: Entry): Branch {
  if (policy !== "newer") return policy;
  return local.revision > remote.revision ? "local" : TIE_WINNER;
}
export function reconcile(
  tenant: string,
  base: readonly Entry[],
  local: readonly Entry[],
  remote: readonly Entry[],
  policy: Policy = DEFAULT_POLICY,
): Reconciled {
  if (policy !== "local" && policy !== "remote" && policy !== "newer") fail("BAD_POLICY");
  const baseline = index(tenant, base, "base");
  const branch = index(tenant, local, "local");
  const upstream = index(tenant, remote, "remote");
  const ids = [...new Set([...baseline.keys(), ...branch.keys(), ...upstream.keys()])].sort();
  const entries: Entry[] = [];
  const conflicts: Conflict[] = [];
  for (const id of ids) {
    const before = baseline.get(id);
    const left = branch.get(id);
    const right = upstream.get(id);
    const localChanged = changed(before, left, "local");
    const remoteChanged = changed(before, right, "remote");
    // Version-only advances are still part of the merged causal history.
    const revision = Math.max(before?.revision ?? 0, left?.revision ?? 0, right?.revision ?? 0);

    // Two distinct changes need a new revision so neither source looks current.
    if (left && right && localChanged && remoteChanged && left.value !== right.value) {
      if (revision === Number.MAX_SAFE_INTEGER) fail(`OVERFLOW:${id}`);
      const selected = winner(policy, left, right);
      const resolvedRevision = revision + 1;
      const value = (selected === "local" ? left : right).value;
      entries.push({ tenant, id, revision: resolvedRevision, value });
      conflicts.push({ id, winner: selected, revision: resolvedRevision });
      continue;
    }
    const selected = (localChanged ? left : remoteChanged ? right : before) ?? left ?? right;
    if (selected) {
      entries.push({ tenant, id, revision, value: selected.value });
    }
  }
  return { entries, conflicts };
}
