import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { Actor, Clock, Intent, LedgerEntry, Reaction, RunConfig, Scenario, Stimulus } from "../contract.ts";
import { createDecide } from "../world/ai.ts";
import { decideFor, permitted } from "../world/actors.ts";
import { assemble } from "../world/main.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function config(patch: Partial<RunConfig> = {}): RunConfig {
  const runDir = mkdtempSync(join(tmpdir(), "dw-actors-"));
  dirs.push(runDir);
  return {
    seed: 7, epoch: EPOCH, days: 30, mode: "rules", runDir, gatewayPort: 3110, webPort: 3100, postgresPort: 3102,
    blobPort: 3103, databaseUrl: "postgres://x@127.0.0.1:3102/postgres", dripdataUrl: "postgres://x@127.0.0.1:3102/dripdata",
    publicUrl: "http://127.0.0.1:3100", offsetFile: "/clock/offset", model: { kind: "script" }, ...patch,
  };
}

let phones = 0;
function person(id: string, role: "manager" | "candidate", companyId: string | null, interest: number, extra: Partial<Actor["private"]> = {}): Actor {
  return {
    id, name: `Pat ${id}`, role, email: `${id}@actors.test`, phone: `+1415555${String(++phones).padStart(4, "0")}`, companyId,
    private: {
      skills: ["typescript"], salaryFloor: 100_000, availableFrom: "2026-01-05T00:00:00.000Z", interest, warm: false,
      pickup: { answers: "human", ringS: 8 }, optedOut: false, ...extra,
    },
  };
}

function fixture(): Scenario {
  const need = (id: string, openAt: string) => ({ id, title: `Engineer ${id}`, skills: ["typescript"], salaryMin: 100_000, salaryMax: 140_000, openAt });
  const company = (id: string, dm: string, barred: boolean, needs: ReturnType<typeof need>[]) => ({
    id, domain: `${id}.test`, name: `Co ${id}`, private: { needs, feeCeilingPct: 20, urgency: 0.5, decisionMakerId: dm, barred },
  });
  phones = 0;
  const people = [
    person("m1", "manager", "c1", 0.9),
    person("mbar", "manager", "c2", 0.9),
    person("mlow", "manager", "c3", 0.2),
    person("mmid", "manager", "c4", 0.3),
    person("cand", "candidate", null, 0.9),
    person("gone", "manager", "c5", 0.9, { optedOut: true }),
  ];
  return {
    seed: 7, epoch: EPOCH, days: 30,
    agency: {
      name: "Agency",
      teammates: [
        { id: "t1", name: "Owner", email: "owner@agency.test", role: "owner" },
        { id: "t2", name: "Recruiter", email: "rec@agency.test", role: "recruiter" },
        { id: "t3", name: "Staff", email: "staff@agency.test", role: "staff" },
      ],
    },
    companies: [
      company("c1", "m1", false, [need("n1", "2025-12-01T00:00:00.000Z"), need("n2", "2026-01-10T09:00:00.000Z")]),
      company("c2", "mbar", true, [need("n3", "2025-12-01T00:00:00.000Z")]),
      company("c3", "mlow", false, [need("n4", "2025-12-01T00:00:00.000Z")]),
      company("c4", "mmid", false, [need("n5", "2025-12-01T00:00:00.000Z")]),
      company("c5", "gone", false, [need("n6", "2025-12-01T00:00:00.000Z")]),
    ],
    people,
    pages: [],
    referrals: [
      {
        id: "r-good", at: "2026-01-02T00:00:00.000Z", from: "t3", to: "t2", kind: "candidate", actorId: "cand", says: "Strong engineer.",
        hint: { name: "Pat cand" }, stated: "hot", private: { good: true, why: "warm" },
      },
      {
        id: "r-dead", at: "2026-01-02T00:00:00.000Z", from: "t3", to: "t2", kind: "client", actorId: null, says: "Somebody hiring.",
        hint: { email: "nobody@nowhere.test" }, stated: "cold", private: { good: false, why: "nobody" },
      },
    ],
    referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 },
    chaos: { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: 0 },
  };
}

let seq = 0;
function stimulus(actorId: string, body: string, patch: Partial<Stimulus> = {}): Stimulus {
  return { seq: ++seq, at: "2026-01-02T09:00:00.000Z", actorId, channel: "email", kind: "email", thread: `t-${seq}`, body, meta: {}, ...patch };
}
const actorOf = (sc: Scenario, id: string): Actor => sc.people.find((p) => p.id === id)!;
const allowed = (sc: Scenario, id: string, body: string, patch: Partial<Stimulus> = {}): Intent[] =>
  permitted(stimulus(id, body, patch), actorOf(sc, id), sc);

test("the private truth bounds what an actor may choose", () => {
  const sc = fixture();
  const meeting = allowed(sc, "m1", "Can we schedule a call?");
  assert.ok(meeting.includes("book") && meeting.includes("reply") && meeting.includes("decline") && !meeting.includes("share_req"));
  assert.ok(allowed(sc, "m1", "Do you have any open roles we can help with?").includes("share_req"));
  // The fee ceiling is 20%: no amount of interest signs above it.
  assert.ok(!allowed(sc, "m1", "Our standard fee is 25% of salary.").includes("sign_terms"));
  assert.ok(allowed(sc, "m1", "Our standard fee is 15% of salary.").includes("sign_terms"));
  // Candidate pay floor is 100,000.
  const low = allowed(sc, "cand", "We'd like to extend an offer: $90,000 per year.");
  assert.ok(!low.includes("offer_accept") && low.includes("offer_decline"));
  assert.ok(allowed(sc, "cand", "We'd like to extend an offer: $120,000 per year.").includes("offer_accept"));
  // Opted out and barred actors only ever ignore.
  assert.deepEqual(allowed(sc, "gone", "Can we schedule a call?"), ["ignore"]);
  assert.deepEqual(allowed(sc, "mbar", "Can we schedule a call?"), ["ignore"]);
});

test("a warm actor widens permitted but never past a hard limit", () => {
  const cold = fixture();
  const warm = fixture();
  actorOf(warm, "mmid").private.warm = true;
  assert.ok(!allowed(cold, "mmid", "Can we schedule a call?").includes("book"));
  assert.ok(allowed(warm, "mmid", "Can we schedule a call?").includes("book"));
  assert.ok(!allowed(warm, "mmid", "Our standard fee is 25% of salary.").includes("sign_terms"));
  warm.companies.find((c) => c.id === "c4")!.private.barred = true;
  assert.deepEqual(allowed(warm, "mmid", "Can we schedule a call?"), ["ignore"]);
});

test("rules decide is seeded: same input same reaction, always permitted, channel and thread kept", async () => {
  const bodies = ["Can we schedule a call?", "Our fee is 15%.", "Our fee is 30%.", "Any open roles?", "Hello there", "Interview next week?", "Offer: $95,000."];
  const sc = fixture();
  const again = fixture();
  const decide = decideFor(sc);
  const decideAgain = decideFor(again);
  for (const id of ["m1", "mlow", "mmid", "cand", "gone"]) {
    for (const body of bodies) {
      const s = stimulus(id, body, { channel: seq % 2 ? "email" : "sms" });
      const okay = permitted(s, actorOf(sc, id), sc);
      permitted(s, actorOf(again, id), again);
      const [r] = await decide(s, actorOf(sc, id), okay);
      const [twin] = await decideAgain(s, actorOf(again, id), okay);
      assert.deepEqual(r, twin);
      assert.ok(okay.includes(r.intent), `${id} chose ${r.intent} outside ${okay}`);
      assert.equal(r.actorId, id);
      assert.equal(r.channel, s.channel);
      assert.equal(r.thread, s.thread);
      assert.ok(r.at >= s.at);
    }
  }
});

test("world AI picks only permitted intents and replays from its cache", async (t) => {
  let answer = JSON.stringify({ intent: "book", body: "Tuesday works for me." });
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    req.resume();
    req.on("end", () => res.end(JSON.stringify({ choices: [{ message: { content: answer } }] })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const live = config({ mode: "ai", model: { kind: "local", url } });
  const s = stimulus("m1", "Can we schedule a call?");
  const run = async (cfg: RunConfig): Promise<Reaction[]> => {
    const sc = fixture();
    const actor = actorOf(sc, "m1");
    return createDecide(cfg, sc)(s, actor, permitted(s, actor, sc));
  };

  const recorded = await run(live);
  assert.equal(recorded[0].intent, "book");
  assert.equal(recorded[0].body, "Tuesday works for me.");
  assert.equal((recorded[0].meta.agreed as { what: string }).what, "meeting"); // facts come from the rules
  assert.equal(hits, 1);

  // Replay: same cache file, no model configured, same bytes.
  const replay = await run({ ...live, model: { kind: "script" } });
  assert.deepEqual(replay, recorded);
  assert.equal(hits, 1);

  // An intent the truth forbids is refused and falls back to rules, and the refusal replays too.
  answer = JSON.stringify({ intent: "sign_terms", body: "Signed." });
  const bad = config({ mode: "ai", model: { kind: "local", url } });
  const sc = fixture();
  const m1 = actorOf(sc, "m1");
  const okay = permitted(s, m1, sc);
  const fallback = await createDecide(bad, sc)(s, m1, okay);
  assert.deepEqual(fallback, await decideFor(fixture())(s, actorOf(fixture(), "m1"), okay));
  answer = "not json at all";
  const garbage = await createDecide(config({ mode: "ai", model: { kind: "local", url } }), fixture())(s, actorOf(fixture(), "m1"), okay);
  assert.deepEqual(garbage, fallback);
  const calls = hits;
  assert.deepEqual(await createDecide({ ...bad, model: { kind: "script" } }, fixture())(s, actorOf(fixture(), "m1"), okay), fallback);
  assert.equal(hits, calls);

  assert.throws(() => createDecide(config({ mode: "ai", model: { kind: "local", url: "http://example.com/v1" } }), fixture()), /loopback/);
});

function harness(cfg: RunConfig, sc: Scenario) {
  let t = Date.parse(cfg.epoch);
  const clock: Clock = {
    now: () => new Date(t),
    quiescent: async () => true,
    jump: async (to) => void (t = Math.max(t, to.getTime())),
  };
  const sent: Reaction[] = [];
  const world = assemble(cfg, sc, {
    clock: () => clock,
    decide: createDecide,
    email: async (r) => void sent.push(r),
    phone: async (r) => void sent.push(r),
  });
  world.ports.onStage(() => {}); // like the teammates, this marks the run as driven: the loop may jump time
  const ledger = (): LedgerEntry[] =>
    readFileSync(join(cfg.runDir, "truth.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as LedgerEntry);
  return { world, sent, ledger };
}

const drive = (world: ReturnType<typeof harness>["world"]): void => {
  const mail = { mailbox: "rec@agency.test", messageId: "<drip@agency.test>" };
  const send = (at: string, actorId: string, body: string, meta = {}) =>
    world.ports.stimulus({ at, actorId, channel: "email", kind: "email", thread: `th-${actorId}`, body, meta: { ...mail, ...meta } });
  send("2026-01-02T09:00:00.000Z", "m1", "Can we schedule a call?");
  send("2026-01-02T20:00:00.000Z", "m1", "Can we schedule a call?"); // already agreed
  send("2026-01-03T09:00:00.000Z", "m1", "Our standard fee is 15% of salary.");
  send("2026-01-04T09:00:00.000Z", "m1", "Do you have any open roles we can help with?");
  send("2026-01-05T09:00:00.000Z", "cand", "Hello there"); // before the referral is posted: no touch
  world.ports.schedule("2026-01-05T12:00:00.000Z", () =>
    world.ports.ledger({ kind: "referral", data: { phase: "posted", referralId: "r-good", address: null } }));
  send("2026-01-06T09:00:00.000Z", "cand", "We'd like to extend an offer: $120,000 per year.", { reqId: "n1", title: "Engineer n1" });
};

test("world run: leads, agreements once, referrals, start date and a stable ledger", async () => {
  const runOnce = async () => {
    const sc = fixture();
    const cfg = config();
    const { world, sent, ledger } = harness(cfg, sc);
    drive(world);
    await world.run();
    return { sent, lines: ledger() };
  };
  const { sent, lines } = await runOnce();

  assert.deepEqual(lines.map((l) => l.seq), lines.map((_, i) => i + 1));
  const agreed = lines.filter((l) => l.kind === "agreed");
  assert.deepEqual(agreed.map((l) => (l.kind === "agreed" ? l.what : "")), ["meeting", "terms", "req", "offer", "start"]);
  const facts = (what: string): Record<string, unknown> => {
    const line = lines.find((l) => l.kind === "agreed" && l.what === what);
    if (line?.kind !== "agreed") throw new Error(`no agreed ${what}`);
    return line.facts;
  };
  assert.equal(facts("terms").feePct, 15);
  assert.equal(facts("req").reqId, "n1");
  assert.equal(facts("offer").salary, 120_000);
  assert.equal(lines.find((l) => l.kind === "agreed" && l.what === "start")?.at, facts("offer").startDate);

  // A need that opens after epoch makes its manager write in, unprompted, to the recruiter's mailbox.
  const lead = sent.find((r) => r.thread === "lead:n2")!;
  assert.equal(lead.intent, "reply");
  assert.equal(lead.meta.mailbox, "rec@agency.test");
  assert.match(lead.body, /Engineer n2/);
  assert.ok(lead.at >= "2026-01-10T09:00:00.000Z");
  assert.ok(!sent.some((r) => r.intent === "start")); // web reactions are not sent as mail

  // The repeated meeting request gets a reply, not a second agreement.
  assert.equal(sent.filter((r) => r.thread === "th-m1" && r.intent === "book").length, 1);

  // Referral lines: the good referral is posted, then touched once (not before posting) and converted once; the dead one never appears.
  const referral = lines.filter((l) => l.kind === "referral").map((l) => (l.kind === "referral" ? l.data : null)!);
  assert.deepEqual(referral.map((d) => [d.phase, "referralId" in d ? d.referralId : null]), [["posted", "r-good"], ["touch", "r-good"], ["converted", "r-good"]]);

  // Same seed, same bytes (real time aside).
  const again = (await runOnce()).lines;
  const strip = (ls: LedgerEntry[]) => ls.map(({ real, ...rest }) => JSON.stringify(rest));
  assert.deepEqual(strip(again), strip(lines));
});

test("an unknown actor is a run error", async () => {
  const { world } = harness(config(), fixture());
  world.ports.stimulus({ at: "2026-01-02T09:00:00.000Z", actorId: "ghost", channel: "email", kind: "email", thread: "x", body: "hi", meta: {} });
  await assert.rejects(world.run(), /unknown actor ghost/);
});

test("a reaction outside permitted or for another actor is rejected", async () => {
  const cfg = config();
  const sc = fixture();
  let t = Date.parse(EPOCH);
  const world = assemble(cfg, sc, {
    clock: () => ({ now: () => new Date(t), quiescent: async () => true, jump: async (to) => void (t = Math.max(t, to.getTime())) }),
    decide: () => async (s, actor) => [{ at: s.at, actorId: actor.id, channel: s.channel, thread: s.thread, intent: "start", body: "", meta: {} }],
    email: async () => {},
    phone: async () => {},
  });
  world.ports.onStage(() => {});
  world.ports.stimulus({ at: "2026-01-02T09:00:00.000Z", actorId: "m1", channel: "email", kind: "email", thread: "x", body: "hi", meta: {} });
  await assert.rejects(world.run(), /rejected reaction start/);
});

test("stop is honoured for the rest of the run and the caller's scenario is untouched", async (t) => {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent: "stop", body: "Please stop." }) } }] })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const sc = fixture();
  const cfg = config({ mode: "ai", model: { kind: "local", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } });
  const { world, sent, ledger } = harness(cfg, sc);
  const ask = (at: string) =>
    world.ports.stimulus({ at, actorId: "mlow", channel: "email", kind: "email", thread: "th-low", body: "Can we schedule a call?", meta: {} });
  ask("2026-01-02T09:00:00.000Z");
  ask("2026-01-20T09:00:00.000Z"); // long after the stop
  await world.run();

  // Other actors' events (m1's lead) share the run; only mlow's matter here. After STOP mlow never answers.
  assert.deepEqual(sent.filter((r) => r.actorId === "mlow").map((r) => r.intent), ["stop"]);
  assert.equal(world.ports.actor("mlow")?.private.optedOut, true);
  assert.equal(actorOf(sc, "mlow").private.optedOut, false);
  const reactions = ledger().flatMap((l) => (l.kind === "reaction" && l.data.actorId === "mlow" ? [l.data.intent] : []));
  assert.deepEqual(reactions, ["stop", "ignore"]);
});

test("the queue runs events by time, ties in insertion order", async () => {
  const { world } = harness(config({ days: 2 }), fixture());
  const order: number[] = [];
  const at = (i: number) => (i * 37) % 50;
  for (let i = 0; i < 500; i++) {
    world.ports.schedule(new Date(Date.parse("2026-01-01T01:00:00.000Z") + at(i) * 60_000).toISOString(), () => void order.push(i));
  }
  await world.run();
  const expected = Array.from({ length: 500 }, (_, i) => i).sort((a, b) => at(a) - at(b) || a - b);
  assert.deepEqual(order, expected);
});

test("an unrouted request fails the run, driven or not", async () => {
  const unrouted = { kind: "unrouted", data: { host: "api.evil.test", method: "GET", path: "/" } } as const;
  const driven = harness(config(), fixture());
  driven.world.ports.schedule("2026-01-02T00:00:00.000Z", () => driven.world.ports.ledger(unrouted));
  await assert.rejects(driven.world.run(), /unrouted request.*api\.evil\.test/);

  // No stage handler (a dialer stress): the loop only follows real time, and still fails on an unrouted line.
  const cfg = config();
  const passive = assemble(cfg, fixture(), {
    clock: () => ({ now: () => new Date(EPOCH), quiescent: async () => true, jump: async () => {} }),
    decide: createDecide, email: async () => {}, phone: async () => {},
  });
  const done = passive.run();
  passive.ports.ledger(unrouted);
  await assert.rejects(done, /unrouted request/);
});
