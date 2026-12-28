import type { World } from "@drip/base/testkit/world";
import { wired } from "../world.ts";
import * as O from "./oracle.ts";
import type { Simulation } from "./sim.test.ts";
import { bo, fixed, must, opKey } from "./support.ts";
import { Crew, danger, Random, type Swarm } from "./swarm.ts";
import { reduce, type Act } from "./workload.ts";

/** Checked after every act or at every heal. One failure is a finding, and the seed that found it is kept. */
export const ALWAYS: Record<O.Invariant, string> = {
  I1: "gross pay equals the exact wage rule", I2: "an invoice equals its approved hours and fees", I3: "tax and credits never pass the invoice",
  I4: "what a client owes agrees on every screen", I5: "net pay equals gross less what the books hold back", I6: "approved, paid and billed hours agree",
  I7: "a vendor is owed only what its terms say", I8: "the ledger adds up to zero, in total and per legal employer", I9: "a bank file is valid and pays the right accounts",
  I10: "one press has one effect, and a refused press has none", I11: "certified payroll agrees with the paycheck", I12: "every report puts money in the right period",
  I13: "every capability is accounted for", I14: "nobody without the role gets in",
};
/** Situations a campaign must actually reach. A green run that never got there proves nothing, so zero hits fails it. */
export const MANDATORY = ["sequential_partial_credits", "payment_reversal_reopens_invoice", "ach_return_and_reissue", "hours_zero_baseline_and_re_revision",
  "preview_vs_commit_parity", "idempotency_replay_and_conflict", "liveness_drained_after_chaos", "year_boundary_redate_or_rollover",
  "multi_line_taxed_credit", "multi_line_taxed_preview"] as const;
/** Also counted and shown, zero or not, but a zero here does not fail the campaign. */
export const WANTED = ["lost_answer_retried", "stale_press_refused", "lock_against_discard_race", "branch_from_checkpoint", "short_check_across_three_invoices",
  "write_off_after_partial_payment", "corrected_bank_retry", "backdated_start", "state_transfer", "termination", "void_and_reissue", "approval_after_cutoff",
  "refund_of_unused_credit", "bank_test_before_money"] as const;
export type Milestone = (typeof MANDATORY)[number] | (typeof WANTED)[number];

type Database = { admin: World["admin"] };
const nameOf = (w: Database) => must(w.admin.options.database, "database name");
let checkpoints = 0;
const cut = (hub: Database, name: string) => hub.admin`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${name} and pid <> pg_backend_pid()`;

/** Freeze a firm's whole database where it stands. Nobody can write to the copy, so every branch starts from the same rows. */
export async function checkpointDb(hub: Database, source: World) {
  const name = `checkpoint_${process.pid}_${++checkpoints}`, from = nameOf(source);
  await cut(hub, from);
  await hub.admin`create database ${hub.admin(name)} template ${hub.admin(from)}`;
  await hub.admin`alter database ${hub.admin(name)} is_template true allow_connections false`;
  // The firm's own connections were cut. Let its pools notice before the next press.
  for (const pool of [source.admin, source.worker.sql]) for (let calm = 0, tries = 0; calm < 3 && tries < 60; tries++)
    try { await Promise.all(Array.from({ length: 10 }, () => pool`select 1`)); calm++; } catch { calm = 0; await new Promise((done) => setTimeout(done, 20)); }
  return name;
}
/** A new world whose database is the checkpoint, row for row. */
export async function branchFromCheckpoint(hub: Database, checkpoint: string, parent: World) {
  const w = await wired(), name = nameOf(w);
  await hub.admin`drop database if exists ${hub.admin(name)} with (force)`;
  await hub.admin`create database ${hub.admin(name)} template ${hub.admin(checkpoint)}`;
  w.clock.advance(parent.clock.now().getTime() - w.clock.now().getTime());
  return w;
}

const hubs = new WeakMap<Simulation, Promise<World>>();
const hubOf = (s: Simulation) => hubs.get(s) ?? (hubs.set(s, wired()), hubs.get(s)!);

/** Pass one runs what is due; pass two catches what pass one put in the queue. */
async function drainDueWork(s: Simulation) {
  const due = () => s.w.count`run where status in ('requested', 'running') and due_at <= date_trunc('milliseconds', clock_timestamp())`;
  for (let pass = 0; pass < 2; pass++) {
    let beats = 0;
    do await s.w.tick(0); while (await due() && ++beats < 40);
  }
  return due();
}

/** No more faults. Finish every piece of work the chaos left open, by the same presses the office has. */
async function settleUp(s: Simulation) {
  const run = (act: Act) => s.attempt(act);
  let number = 900_000 + s.step * 50, paper = 0;
  await drainDueWork(s);
  await run({ kind: "tax" });
  const weeks = [...new Set([...s.sheets.values()].map((x) => `${s.job(x.job).client}/${x.end}`))].map((k) => k.split("/") as [string, string]).sort(([a, x], [b, y]) => x.localeCompare(y) || a.localeCompare(b));
  for (const [client, end] of weeks) {
    const waiting = [...s.sheets.values()].filter((x) => x.end === end && !x.approved && s.job(x.job).client === client).map((x) => x.job);
    if (waiting.length) await run({ kind: "approve", end, jobs: waiting });
    if (s.billedAs.get(`${client}/${end}`) !== s.revisionsOf(client, end)) await run({ kind: "bill", client, end, as: `heal-${s.step}` });
    if (s.owed(client, end) > 0n) await run({ kind: "pay", client, end });
    if (s.checks.some((c) => c.client === client && c.end === end && !c.locked && !c.voided)) { await run({ kind: "tax" }); await run({ kind: "lock", client, end }); }
    for (const worker of new Set((s.jobsByClient.get(client) ?? []).map((j) => j.worker))) {
      for (const check of s.checks.filter((c) => c.client === client && c.end === end && c.worker === worker && c.locked && !c.voided && !c.paidOut))
        await run({ kind: "paper-check", client, end, worker, check: check.id, number: String(number + ++paper) });
    }
  }
  for (const client of s.clients.keys()) await run({ kind: "attack", what: "settle-account", client });
}

/** An installment on a check only counts once its pay date has come, and until then drip-v2 lets nobody change that recovery. */
const recoveriesPaid = (sims: readonly Simulation[]) => sims.flatMap((s) => s.checks).filter((c) => c.recovery > 0n && !c.voided).map((c) => c.payDate);
/** Then what is still overpaid is let go, in every week. */
async function letGo(s: Simulation) {
  for (const { worker, client, end } of [...s.checks]) if (s.overpaid(worker, end)) await s.attempt({ kind: "recover", client, end, worker, choice: "waive" });
}

/** Everything the office could still be waiting for. Each list must be empty. */
async function nothingStuck(s: Simulation, from: string) {
  const before = s.findings.length;
  s.check("I6", "liveness: no job is still due after two passes", 0, await drainDueWork(s));
  s.check("I6", "liveness: no paycheck is still a draft", 0, await s.w.count`paycheck where status = 'draft'`);
  const op = bo["backoffice.pay_run"], stuck: string[] = [];
  // Every week that ever had hours or a check, however old.
  const weeks = new Set([...[...s.sheets.values()].map((x) => `${s.job(x.job).client}/${x.end}`), ...s.checks.map((c) => `${c.client}/${c.end}`)]);
  for (const key of [...weeks].sort((a, b) => a.split("/")[1]!.localeCompare(b.split("/")[1]!))) {
    const [client, end] = key.split("/") as [string, string], view = await s.plan(op, s.payTarget(client, end));
    for (const check of view.checks) stuck.push(`${key} still to pay ${check.grossUsd}`);
    for (const hold of view.held.flat()) stuck.push(`${key} held: ${hold.reason}`);
    if (view.lockOffers.length) stuck.push(`${key} still to lock`);
    for (const paid of view.paid) if (O.cents(paid.owedUsd ?? "0") > 0n) stuck.push(`${key} check still owed ${paid.owedUsd}`);
    for (const over of view.overpayments) if (O.cents(over.remainingUsd) > 0n) stuck.push(`${key} overpayment still open ${over.remainingUsd}`);
  }
  s.check("I6", "liveness: no paycheck, hold or overpayment is stuck", [], stuck, opKey(op.name));
  const { rows } = await s.plan(bo["backoffice.unbilled"], {}, "listed");
  s.check("I2", "liveness: no approved hours are left unbilled", [], rows.map((r) => `${[...s.clients].find(([, id]) => id === r.companyId)?.[0]} ${r.hours} h`));
  for (const client of s.clients.keys()) {
    const { ar, unapplied } = O.receivables(s.movements.get(client) ?? []);
    s.check("I4", `liveness: ${client} owes nothing and is owed nothing`, ["0.00", "0.00"], [fixed(ar), fixed(unapplied)]);
    await s.ar(client, s.today());
  }
  const through = O.nextDay(s.today(), -1);
  await s.export({ from, through });
  await employerLedgers(s, from, through);
  for (const year of new Set([from.slice(0, 4), s.today().slice(0, 4)])) await s.attempt({ kind: "register", end: `${year}-12-31`, period: "year" });
  if (s.findings.length === before) s.sometimes("liveness_drained_after_chaos");
}
/** Every journal entry names one legal employer. Each employer's entries must balance and match its own clients and workers. */
async function employerLedgers(s: Simulation, from: string, through: string) {
  const op = bo["backoffice.export_accounting"], { entries } = await s.plan(op, { fromDay: from, throughDay: through });
  const got = new Map<string, bigint>(), add = (map: Map<string, bigint>, key: string, cents: bigint) => map.set(key, (map.get(key) ?? 0n) + cents);
  for (const { memo, postings } of entries) for (const p of postings) {
    const name = s.workload.employers.find((e) => memo.endsWith(`(${e.name})`))?.name ?? "nobody", cents = O.cents(p.debitUsd ?? "0") - O.cents(p.creditUsd ?? "0");
    add(got, `${name} total`, cents);
    if (["AR", "Net pay", "Wages"].includes(p.account)) add(got, `${name} ${p.account}`, cents);
  }
  const want = new Map<string, bigint>(), inside = ({ day }: { day: string }) => from <= day && day <= through;
  for (const { id, name } of s.workload.employers) {
    add(want, `${name} total`, 0n);
    for (const [client, moves] of s.movements) if (s.person(must(s.jobsByClient.get(client)?.[0], "client job").worker).employer === id) {
      const { ar, unapplied } = O.receivables(moves.filter(inside));
      add(want, `${name} AR`, ar - unapplied);
    }
    for (const c of s.checks.filter((c) => c.locked && !c.voided && s.person(c.worker).employer === id)) { add(want, `${name} Net pay`, -c.net); add(want, `${name} Wages`, c.gross - c.reimburse); }
    add(want, `${name} Wages`, -(s.outside.get(id) ?? []).filter(inside).reduce((n, x) => n + x.amount, 0n));
  }
  const lines = (map: Map<string, bigint>) => [...map].map(([key, cents]) => `${key} ${fixed(cents)}`).sort();
  s.check("I8", "each legal employer's ledger is its own", lines(want), lines(got), opKey(op.name));
}

/** Two phases: stop every fault and finish the work today. Then let a night pass, or the days until the last recovery is paid, and look for
 * anything left behind. */
export async function transitionToLivenessMode(sims: readonly Simulation[], jump: (at: string) => Promise<void>) {
  const from = O.nextDay(sims[0]!.workload.start.slice(0, 10), -1);
  const guard = (s: Simulation, work: () => Promise<void>) => s.faulty("heal", work);
  await Promise.all(sims.map((s) => guard(s, () => settleUp(s))));
  const [tomorrow, paid] = [O.nextDay(sims[0]!.today(), 1), recoveriesPaid(sims).sort().at(-1) ?? ""];
  await jump(`${paid > tomorrow ? paid : tomorrow}T17:00:00Z`);
  await Promise.all(sims.map((s) => guard(s, () => letGo(s))));
  await Promise.all(sims.map((s) => guard(s, () => nothingStuck(s, from))));
}

type Branch = Extract<Act, { kind: "branch" }>;
/** Several futures of one frozen firm, side by side. They heal together because every shard has a single clock. */
export async function branch(s: Simulation, a: Branch, crew?: Crew) {
  const hub = await hubOf(s), checkpoint = await checkpointDb(hub, s.w), width = a.branches?.length ?? a.width ?? 3;
  const child = async () => s.fork(await branchFromCheckpoint(hub, checkpoint, s.w));
  const sims = await Promise.all(Array.from({ length: width }, child)), recorded: Act[][] = [];
  await Promise.all(sims.map(async (sim, i) => {
    if (a.branches) { for (const act of a.branches[i] as Act[]) await sim.attempt(act); return; }
    if (!crew) return;
    const own = new Crew(sim, new Random(BigInt(s.workload.seed) * 1_000n + BigInt(i + 1)), crew, `b${i}-`);
    for (let n = 0; n < 5; n++) for (const act of own.turn()) await sim.attempt(act);
    // Healing goes on writing to this trace, with IDs that mean nothing in a replay. Keep what the crew did, and only that.
    recorded[i] = structuredClone(sim.trace);
  }));
  s.sometimes("branch_from_checkpoint");
  // A failure is made smaller right here, on fresh copies of the same checkpoint. No week has to be replayed for it.
  if (crew) for (const [i, sim] of sims.entries()) for (const found of firstOfEach(sim.findings).slice(0, 2)) {
    let tries = 0;
    const acts = await reduce(sim.trace.slice(0, (found.step ?? 0) + 1), async (trial) => {
      const again = await child();
      for (const act of trial) await again.attempt(act);
      const same = again.findings.some((f) => f.check === found.check && f.invariant === found.invariant);
      await cut(hub, nameOf(again.w));
      return same;
    }, () => tries++ < 14);
    s.branchMinima.push({ check: found.check, branch: i, after: s.trace.length - 1, acts, tries });
  }
  await transitionToLivenessMode(sims, (at) => s.jump(at, sims));
  for (const sim of sims) {
    s.absorb(sim);
    await cut(hub, nameOf(sim.w));
  }
  await hub.admin`alter database ${hub.admin(checkpoint)} is_template false`;
  await hub.admin`drop database ${hub.admin(checkpoint)} with (force)`;
  return recorded;
}
const firstOfEach = (findings: readonly O.Finding[]) => [...new Map(findings.map((f) => [`${f.invariant} ${f.check}`, f])).values()];

/** Phase one: the crew makes every press it can think of, and each act is written down. Phase two heals the firm. */
export async function swarm(s: Simulation, a: Swarm) {
  const crew = new Crew(s, new Random(BigInt(s.workload.seed)));
  for await (const act of danger(crew, a)) {
    if (act.kind !== "branch") { await s.attempt(act); continue; }
    const record = { ...act };
    await s.attempt(record, async () => { const branches = await branch(s, record, crew); record.branches = branches; });
  }
  await s.attempt({ kind: "heal" });
}
