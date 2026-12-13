import assert from "node:assert/strict";
import { constants, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import { GUIDES, mailboxToken, seedRows } from "../boot/seed.ts";
import type {
  LedgerEntry,
  NewLedgerEntry,
  RunConfig,
  SandboxKeys,
  Scenario,
  StageEvent,
  WorldPorts,
} from "../contract.ts";
import { startTeammates } from "../world/teammates.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEYS: SandboxKeys["teammateKeys"] = [
  `drip_${"a".repeat(43)}`,
  `drip_${"b".repeat(43)}`,
  `drip_${"c".repeat(43)}`,
];
const ROLE_OF = new Map(KEYS.map((key, n) => [key, (["owner", "recruiter", "staff"] as const)[n]!]));

function scenario(days: number, referrals: Scenario["referrals"] = []): Scenario {
  const person = (role: "owner" | "recruiter" | "staff") => ({
    id: `t-${role}`,
    name: `${role[0]!.toUpperCase()}${role.slice(1)} Person`,
    email: `${role}@agency.test`,
    role,
  });
  return {
    seed: 1,
    epoch: EPOCH,
    days,
    agency: { name: "Fixture Agency", teammates: [person("owner"), person("recruiter"), person("staff")] },
    companies: [
      {
        id: "c1",
        domain: "acme.test",
        name: "Acme Robotics",
        private: {
          needs: [{ id: "r1", title: "Secret Welder", skills: [], salaryMin: 1, salaryMax: 2, openAt: EPOCH }],
          feeCeilingPct: 17,
          urgency: 1,
          decisionMakerId: "p1",
          barred: false,
        },
      },
    ],
    people: [],
    pages: [],
    referrals,
    referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 },
    chaos: { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: 0 },
  };
}

function referral(id: string, over: Partial<Scenario["referrals"][number]>): Scenario["referrals"][number] {
  return {
    id,
    at: EPOCH,
    from: "t-staff",
    to: "t-recruiter",
    kind: "candidate",
    actorId: "p9",
    says: "Maya may be open to a move.",
    hint: { name: "Maya Quill", email: "maya@elsewhere.test" },
    stated: "warm",
    private: { good: false, why: "wrong_number" },
    ...over,
  };
}

const config = {
  seed: 1,
  epoch: EPOCH,
  days: 3,
  mode: "rules",
  publicUrl: "http://127.0.0.1:3100",
} as unknown as RunConfig;
const keys = { env: {}, teammateKeys: KEYS } as SandboxKeys;

function randomFor(seed: number, ...key: (string | number)[]) {
  let counter = 0;
  return () => {
    const hash = createHash("sha256").update(JSON.stringify([seed, ...key, counter++])).digest();
    return hash.readUInt32BE(0) / 2 ** 32;
  };
}

// The world's queue, ordered by (at, insertion sequence), with the ports teammates use.
function fakeWorld(scene: Scenario) {
  let clock = Date.parse(EPOCH);
  const hooks: { url: string; form: Record<string, string>; signer: string }[] = [];
  let order = 0;
  const queue: { at: number; order: number; fn: () => Promise<void> | void }[] = [];
  const handlers: ((event: StageEvent) => void)[] = [];
  const ledger: LedgerEntry[] = [];
  const ports = {
    config,
    scenario: scene,
    now: () => new Date(clock),
    random: randomFor,
    actor: () => undefined,
    actorByAddress: () => undefined,
    schedule: (at: string, fn: () => Promise<void> | void) => queue.push({ at: Date.parse(at), order: order++, fn }),
    onStage: (handler: (event: StageEvent) => void) => handlers.push(handler),
    stage: (event: StageEvent) => handlers.forEach((handler) => handler(event)),
    // The rep's voice hook: TwiML that keeps the leg up for a day, until the rep hangs up.
    hook: async (input: { url: string; form: Record<string, string>; signer: string }) => {
      hooks.push(input);
      return new Response('<Response><Pause length="86400"/></Response>');
    },
    ledger: (entry: NewLedgerEntry) =>
      ledger.push({ seq: ledger.length, at: new Date(clock).toISOString(), real: EPOCH, ...entry } as LedgerEntry),
  } as unknown as WorldPorts;
  return {
    ports,
    ledger,
    hooks,
    at: () => clock,
    async run(until: number) {
      for (;;) {
        queue.sort((a, b) => a.at - b.at || a.order - b.order);
        const next = queue[0];
        if (!next || next.at > until) break;
        queue.shift();
        clock = Math.max(clock, next.at);
        await next.fn();
      }
      clock = until;
    },
  };
}

interface Call {
  role: string;
  tool: string;
  name: string;
  input: any;
  at: number;
}
// A Drip door that answers only what a member's key may do; every call is recorded with its virtual time.
function fakeDrip(
  options: { worker?: boolean; hidden?: string; refuse?: string; pending?: string; start?: string; overMin?: number; pageSize?: number } = {},
) {
  const calls: Call[] = [];
  const state = {
    worker: options.worker ?? true,
    approved: [] as string[],
    now: () => 0,
    clients: [] as any[],
    jobs: [] as any[],
    failing: new Set<string>(),
    startedAt: 0,
  };
  const page = (rows: any[], input: any) => {
    const size = options.pageSize ?? 50;
    const from = Number(input.page.before ?? 0);
    const more = from + size < rows.length;
    return { status: "listed", rows: rows.slice(from, from + size), next: more ? { before: String(from + size), value: null } : null };
  };
  const answer = (body: object, isError = false) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(body) }], isError } }));
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const key = String((init.headers as Record<string, string>).authorization).replace("Bearer ", "");
    const role = ROLE_OF.get(key);
    if (!role) return new Response(null, { status: 401 });
    const { params } = JSON.parse(String(init.body));
    const { name: tool, arguments: args } = params;
    if (tool === "search") {
      return answer({ status: "found", workspaces: role === options.hidden ? [] : [{ id: "ws-1", kind: "client", name: "Fixture Agency" }] });
    }
    const { name, input } = args;
    calls.push({ role, tool, name, input, at: state.now() });
    switch (name) {
      case "platform.members":
        return answer({ status: "listed", rows: ["owner", "recruiter", "staff"].map((one) => ({ id: `acct-${one}`, email: `${one}@agency.test` })) });
      case "people.companies":
        return state.failing.has(name) ? answer({ status: "refused", reason: "error" }, true) : answer(page(state.clients, input));
      case "ats.jobs":
        return state.failing.has(name) ? answer({ status: "refused", reason: "error" }, true) : answer(page(state.jobs, input));
      case "dialer.start":
        state.startedAt = state.now();
        return answer({ status: options.start ?? "started", id: input.id });
      case "dialer.round":
        return answer({ status: "shown", round: { over: state.now() >= state.startedAt + (options.overMin ?? 10) * 60_000 } });
      case "messaging.senders":
        return answer({ status: "listed", rows: [{ handle: `${role}@agency.test`, kind: "email" }] });
      case "harness.chats":
        return answer({ status: "listed", team: state.worker ? [{ id: "worker-1" }] : [], agents: [], defaultWorkerId: null });
      case "platform.agent":
        state.worker = true;
        return answer({ status: "added", id: input.id });
      case "harness.post":
        if (input.scope === "team" && options.refuse === "team") return answer({ status: "refused", reason: "chat_unknown" }, true);
        return answer({ status: "posted" });
      case "harness.chat": {
        const mine = input.scope === "dm" && options.pending === role && !state.approved.includes(`dm-${role}`);
        const rows = mine ? [{ id: "line-1", approvalCard: { status: "pending", approvable: true } }] : [];
        return answer({ status: "listed", rows, channel: { id: `dm-${role}` } });
      }
      case "harness.card":
        if (input.channelId !== `dm-${role}`) return answer({ status: "refused", reason: "chat_unknown" }, true);
        state.approved.push(input.channelId);
        return answer({ status: "acted" });
      default:
        return answer({ status: "started" });
    }
  }) as typeof fetch;
  restore.push(() => (globalThis.fetch = real));
  return { calls, state };
}
const restore: (() => void)[] = [];
afterEach(() => restore.splice(0).reverse().forEach((fn) => fn()));

async function started(scene: Scenario, drip = fakeDrip()) {
  const world = fakeWorld(scene);
  drip.state.now = world.at;
  await startTeammates(config, scene, keys, world.ports);
  return { world, drip };
}
const acts = (calls: Call[], name: string) => calls.filter((call) => call.tool === "act" && call.name === name);
const facts = (ledger: LedgerEntry[], phase: string) =>
  ledger.flatMap((entry) => (entry.kind === "referral" && entry.data.phase === phase ? [entry.data] : []));

describe("startup", () => {
  test("reads every seeded row back through the door and hires the Worker once when none exists", async () => {
    const { drip } = await started(scenario(1), fakeDrip({ worker: false }));
    assert.deepEqual(
      drip.calls.slice(0, 5).map(({ role, name }) => `${role}:${name}`),
      [
        "owner:platform.members",
        "owner:messaging.senders",
        "recruiter:messaging.senders",
        "staff:messaging.senders",
        "owner:harness.chats",
      ],
    );
    assert.equal(acts(drip.calls, "platform.agent").length, 1);
    assert.equal(acts(drip.calls, "platform.agent")[0]!.role, "owner");
  });

  test("does not hire when a Worker exists", async () => {
    const { drip } = await started(scenario(1));
    assert.equal(acts(drip.calls, "platform.agent").length, 0);
  });

  test("fails the run when a seeded key does not enter the workspace", async () => {
    const world = fakeWorld(scenario(1));
    fakeDrip({ hidden: "staff" });
    await assert.rejects(startTeammates(config, scenario(1), keys, world.ports), /key of staff/);
  });
});

describe("three members direct the Worker", () => {
  test("each asks from day one with its own key, in its own room, with no private data", async () => {
    const { world, drip } = await started(scenario(3));
    await world.run(Date.parse(EPOCH) + HOUR);
    const asks = acts(drip.calls, "harness.post");
    assert.deepEqual(asks.map(({ role }) => role), ["owner", "recruiter", "staff"]);
    for (const ask of asks) {
      assert.equal(ask.input.scope, "dm");
      assert.equal(ask.input.agentId, "worker-1");
      assert.ok(ask.at < Date.parse(EPOCH) + HOUR);
      assert.match(ask.input.body, /\S{3,}/);
      assert.doesNotMatch(ask.input.body, /Secret Welder|feeCeiling|private/);
    }
    assert.equal(new Set(asks.map(({ input }) => input.id)).size, 3);
  });

  test("keeps asking, sweeping and starting dialer rounds until the run ends", async () => {
    const days = 6;
    const { world, drip } = await started(scenario(days));
    await world.run(Date.parse(EPOCH) + (days + 3) * DAY);
    const asks = acts(drip.calls, "harness.post");
    for (const role of ["owner", "recruiter", "staff"]) {
      assert.equal(asks.filter((ask) => ask.role === role).length, 3, `${role} asks on days 0, 2 and 4`);
    }
    const rounds = acts(drip.calls, "dialer.start");
    assert.equal(rounds.length, days);
    assert.ok(rounds.every(({ role, input }) => role === "staff" && input.lines === 3 && input.callIds.length === 0));
    assert.ok(Math.max(...drip.calls.map(({ at }) => at)) < Date.parse(EPOCH) + days * DAY + DAY);
    assert.equal(drip.calls.filter(({ name }) => name === "harness.chat").length >= days * 3 * 2 * 2, true);
  });

  test("presses its own approval and staff is refused on the owner's, recorded as a probe", async () => {
    const { world, drip } = await started(scenario(2), fakeDrip({ pending: "owner" }));
    await world.run(Date.parse(EPOCH) + DAY);
    const cards = acts(drip.calls, "harness.card");
    assert.deepEqual(cards.map(({ role }) => role), ["staff", "owner"]);
    assert.deepEqual(drip.state.approved, ["dm-owner"]);
    const decisions = world.ledger.flatMap((entry) =>
      entry.kind === "provider" && entry.data.op === "harness.card" ? [entry.data] : [],
    );
    assert.deepEqual(decisions, [
      { provider: "mcp", teammate: "staff", op: "harness.card", ok: false, reason: "chat_unknown", probe: "non_owner_approval" },
      { provider: "mcp", teammate: "owner", op: "harness.card", ok: true, reason: null },
    ]);
  });

  test("follows up when a stage commits", async () => {
    const { world, drip } = await started(scenario(5));
    await world.run(Date.parse(EPOCH) + 2 * HOUR);
    const before = acts(drip.calls, "harness.post").length;
    const at = new Date(world.at()).toISOString();
    world.ports.stage({ stage: "job_opened", at, companyId: "c1", reqId: "r1" });
    world.ports.stage({ stage: "client_won", at, companyId: "c1", reqId: null });
    await world.run(world.at() + 2 * HOUR);
    const later = acts(drip.calls, "harness.post").slice(before);
    assert.deepEqual(later.map(({ role }) => role), ["recruiter", "owner"]);
    assert.match(later[0]!.input.body, /job just opened at Acme Robotics/);
    assert.match(later[1]!.input.body, /won Acme Robotics/);
    assert.ok(later.every(({ input }) => !/Secret Welder/.test(input.body)));
  });

  test("the same seed gives the same asks and ledger", async () => {
    const outcome = async () => {
      const { world, drip } = await started(scenario(5));
      await world.run(Date.parse(EPOCH) + 6 * DAY);
      return {
        asks: acts(drip.calls, "harness.post").map(({ role, at, input }) => [role, at, input.body]),
        ledger: world.ledger.map(({ real: _real, ...rest }) => rest),
      };
    };
    assert.deepEqual(await outcome(), await outcome());
  });
});

const repEnds = (ledger: LedgerEntry[]) =>
  ledger.flatMap((entry) => (entry.kind === "provider" && entry.data.op === "call.end" && entry.data.rep === true ? [entry] : []));

describe("dialer rounds", () => {
  test("the staff member's rep leg joins each started round by account and hangs up when the round is over", async () => {
    const days = 3;
    const { world, drip } = await started(scenario(days));
    await world.run(Date.parse(EPOCH) + (days + 1) * DAY);
    const rounds = acts(drip.calls, "dialer.start");
    assert.equal(rounds.length, days);
    assert.deepEqual(
      world.hooks.map(({ url, form, signer }) => [url, form.From, form.workspace, form.round, signer]),
      rounds.map(({ input }) => ["http://127.0.0.1:3100/hooks/twilio/voice", "client:acct-staff", "ws-1", input.id, "twilio"]),
    );
    const ends = repEnds(world.ledger);
    assert.equal(ends.length, days);
    ends.forEach((end, n) => {
      assert.equal(end.kind === "provider" && end.data.status, "completed");
      assert.equal(Date.parse(end.at) - rounds[n]!.at, 10 * 60_000, "left the minute the round was over");
      assert.equal(end.kind === "provider" && end.data.round, rounds[n]!.input.id);
    });
  });

  test("a rep never left on a round that does not end leaves after two hours", async () => {
    const { world, drip } = await started(scenario(1), fakeDrip({ overMin: 10_000 }));
    await world.run(Date.parse(EPOCH) + DAY);
    const [round] = acts(drip.calls, "dialer.start");
    const [end] = repEnds(world.ledger);
    assert.equal(Date.parse(end!.at) - round!.at, 120 * 60_000);
    assert.equal(drip.calls.filter(({ name }) => name === "dialer.round").length, 120);
  });

  test("a round Drip skips or refuses gets no rep leg", async () => {
    const skipped = await started(scenario(1), fakeDrip({ start: "skipped" }));
    await skipped.world.run(Date.parse(EPOCH) + DAY);
    assert.equal(acts(skipped.drip.calls, "dialer.start").length, 1);
    assert.deepEqual([skipped.world.hooks.length, repEnds(skipped.world.ledger).length], [0, 0]);
  });
});

describe("stage transitions read from Drip", () => {
  const acme = { id: "cl-acme", kind: "client", status: "active", name: "Acme Robotics", domain: "acme.test" };
  const welder = { id: "job-1", title: "secret welder ", company: "acme robotics" };
  const watch = (world: ReturnType<typeof fakeWorld>) => {
    const events: StageEvent[] = [];
    world.ports.onStage((event) => events.push(event));
    return events;
  };

  test("raises client_won and job_opened once per new row, and nothing for what existed at startup", async () => {
    const drip = fakeDrip();
    drip.state.clients.push({ id: "cl-old", kind: "client", status: "active", name: "Old Co", domain: "old.test" });
    drip.state.jobs.push({ id: "job-old", title: "Old", company: "Old Co" });
    const { world } = await started(scenario(5), drip);
    const events = watch(world);
    await world.run(Date.parse(EPOCH) + 3 * HOUR);
    assert.deepEqual(events, []);
    drip.state.clients.push(acme, { id: "cl-lead", kind: "lead", status: "active", name: "Lead Co", domain: "lead.test" });
    drip.state.jobs.push(welder, { id: "job-2", title: "Cook", company: "Elsewhere" });
    await world.run(Date.parse(EPOCH) + 8 * HOUR);
    const at = new Date(Date.parse(EPOCH) + 4 * HOUR).toISOString();
    assert.deepEqual(events, [
      { stage: "client_won", at, companyId: "c1", reqId: null },
      { stage: "job_opened", at, companyId: "c1", reqId: "r1" },
      { stage: "job_opened", at, companyId: null, reqId: null },
    ]);
  });

  test("reads the owner's open jobs and active clients once an hour, a page at a time", async () => {
    const drip = fakeDrip({ pageSize: 2 });
    drip.state.jobs.push(...[1, 2, 3].map((n) => ({ id: `job-${n}`, title: "T", company: "C" })));
    const { world } = await started(scenario(5), drip);
    drip.calls.length = 0;
    await world.run(Date.parse(EPOCH) + HOUR);
    const reads = drip.calls.filter(({ name }) => name === "people.companies" || name === "ats.jobs");
    assert.deepEqual(
      reads.map(({ role, name, input }) => [role, name, input.page.before ?? null]),
      [
        ["owner", "people.companies", null],
        ["owner", "ats.jobs", null],
        ["owner", "ats.jobs", "2"],
      ],
    );
    assert.deepEqual(reads[0]!.input, { statuses: ["active"], name: null, sort: null, total: false, page: { take: 50 } });
    assert.deepEqual(reads[1]!.input, { kind: "job", status: "open", shown: {}, counts: false, page: { take: 50 } });
  });

  test("keeps a transition for the next poll when a read fails, and raises it once", async () => {
    const drip = fakeDrip();
    const { world } = await started(scenario(5), drip);
    const events = watch(world);
    drip.state.clients.push(acme);
    drip.state.jobs.push(welder);
    drip.state.failing.add("ats.jobs");
    await world.run(Date.parse(EPOCH) + 3 * HOUR);
    assert.deepEqual(events, []);
    drip.state.failing.clear();
    await world.run(Date.parse(EPOCH) + 8 * HOUR);
    assert.deepEqual(events.map(({ stage }) => stage), ["client_won", "job_opened"]);
  });

  test("stops watching when the run is over", async () => {
    const drip = fakeDrip();
    const { world } = await started(scenario(1), drip);
    await world.run(Date.parse(EPOCH) + 3 * DAY);
    const reads = drip.calls.filter(({ name }) => name === "ats.jobs");
    assert.ok(reads.length > 20 && reads.length <= 26, `${reads.length} job reads in one day`);
  });

  test("fails the run when jobs or clients cannot be read at startup", async () => {
    const drip = fakeDrip();
    drip.state.failing.add("people.companies");
    const world = fakeWorld(scenario(1));
    await assert.rejects(startTeammates(config, scenario(1), keys, world.ports), /cannot be read/);
  });

  test("a job Drip opens releases the referral waiting for it, delayH after the poll that saw it", async () => {
    const triggered = referral("ref-job", { at: { after: "job_opened", delayH: 5 }, hint: { phone: "+14155550123" } });
    const never = referral("ref-won", { at: { after: "client_won", delayH: 1 } });
    const drip = fakeDrip();
    const { world } = await started(scenario(5, [triggered, never]), drip);
    await world.run(Date.parse(EPOCH) + 90 * 60_000);
    drip.state.jobs.push(welder);
    await world.run(Date.parse(EPOCH) + 6 * HOUR);
    assert.equal(facts(world.ledger, "posted").length, 0, "seen at 02:00, released at 07:00");
    await world.run(Date.parse(EPOCH) + 8 * HOUR);
    const [post] = acts(drip.calls, "harness.post").filter(({ input }) => input.scope === "team");
    assert.equal(post!.at, Date.parse(EPOCH) + 7 * HOUR);
    assert.deepEqual(facts(world.ledger, "posted"), [{ phase: "posted", referralId: "ref-job", address: "+14155550123" }]);
    drip.state.clients.push(acme);
    await world.run(Date.parse(EPOCH) + 12 * HOUR);
    assert.equal(facts(world.ledger, "posted").length, 2, "the client appearing releases the client_won referral");
  });
});

describe("staff referrals", () => {
  const fixed = referral("ref-fixed", { at: new Date(Date.parse(EPOCH) + 3 * HOUR).toISOString() });
  const triggered = referral("ref-job", {
    at: { after: "job_opened", delayH: 5 },
    private: { good: true, why: "warm" },
    hint: { phone: "+14155550123" },
  });
  const never = referral("ref-won", { at: { after: "client_won", delayH: 1 }, actorId: null, private: { good: false, why: "nobody" } });

  test("posts a fixed referral as one line in the shared Worker room at its time, and ledgers it", async () => {
    const { world, drip } = await started(scenario(3, [fixed, triggered, never]));
    assert.equal(facts(world.ledger, "generated").length, 3);
    await world.run(Date.parse(EPOCH) + 2 * HOUR);
    assert.equal(facts(world.ledger, "posted").length, 0);
    await world.run(Date.parse(EPOCH) + 4 * HOUR);
    const [post] = acts(drip.calls, "harness.post").filter(({ input }) => input.scope === "team");
    assert.equal(post!.role, "staff");
    assert.equal(post!.at, Date.parse(EPOCH) + 3 * HOUR);
    assert.equal(
      post!.input.body,
      "Recruiter Person, warm candidate referral: Maya may be open to a move. (name: Maya Quill; email: maya@elsewhere.test)",
    );
    assert.deepEqual(facts(world.ledger, "posted"), [{ phase: "posted", referralId: "ref-fixed", address: "maya@elsewhere.test" }]);
  });

  test("never sends the private verdict or reason to the Worker", async () => {
    const { world, drip } = await started(scenario(3, [fixed, triggered]));
    world.ports.stage({ stage: "job_opened", at: EPOCH, companyId: "c1", reqId: "r1" });
    await world.run(Date.parse(EPOCH) + 2 * DAY);
    const bodies = acts(drip.calls, "harness.post").map(({ input }) => JSON.stringify(input));
    for (const body of bodies) assert.doesNotMatch(body, /wrong_number|"good"|private|actorId/);
  });

  test("releases a triggered referral delayH after the first matching stage, once; an unreached stage releases none", async () => {
    const { world, drip } = await started(scenario(5, [triggered, never]));
    await world.run(Date.parse(EPOCH) + DAY);
    assert.equal(facts(world.ledger, "posted").length, 0);
    const opened = new Date(world.at()).toISOString();
    world.ports.stage({ stage: "job_opened", at: opened, companyId: "c1", reqId: "r1" });
    world.ports.stage({ stage: "job_opened", at: new Date(world.at() + HOUR).toISOString(), companyId: "c1", reqId: "r2" });
    await world.run(world.at() + 4 * HOUR);
    assert.equal(facts(world.ledger, "posted").length, 0);
    await world.run(Date.parse(opened) + 6 * HOUR);
    const posts = acts(drip.calls, "harness.post").filter(({ input }) => input.scope === "team");
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.at, Date.parse(opened) + 5 * HOUR);
    assert.deepEqual(facts(world.ledger, "posted"), [{ phase: "posted", referralId: "ref-job", address: "+14155550123" }]);
    await world.run(Date.parse(EPOCH) + 5 * DAY);
    assert.equal(facts(world.ledger, "posted").length, 1, "client_won was never reached");
  });

  test("a referral Drip refuses is not ledgered as posted", async () => {
    const { world } = await started(scenario(3, [fixed]), fakeDrip({ refuse: "team" }));
    await world.run(Date.parse(EPOCH) + 4 * HOUR);
    assert.equal(facts(world.ledger, "generated").length, 1);
    assert.equal(facts(world.ledger, "posted").length, 0);
    const failed = world.ledger.filter((entry) => entry.kind === "provider" && entry.data.ok === false);
    assert.equal(failed.length, 1);
  });

  test("refuses a referral that names a teammate who does not exist", async () => {
    const world = fakeWorld(scenario(3, [referral("ref-x", { from: "nobody" })]));
    fakeDrip();
    await assert.rejects(startTeammates(config, scenario(3, [referral("ref-x", { from: "nobody" })]), keys, world.ports), /unknown teammate/);
  });
});

describe("seeded workspace rows", () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const sealing = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const secrets: SandboxKeys = { env: { SECRET_PUBLIC_KEY: sealing }, teammateKeys: KEYS };
  const open = (sealed: string) => {
    const [, wrapped, iv, tag, text] = sealed.split(".");
    const key = privateDecrypt(
      { key: pair.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(wrapped!, "base64"),
    );
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv!, "base64"), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(tag!, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(text!, "base64")), decipher.final()]).toString("utf8");
  };

  test("seeds one workspace, three distinct members with roles and keys, and a mailbox grant each", () => {
    const rows = seedRows(scenario(90), secrets);
    assert.equal(rows.workspace.name, "Fixture Agency");
    const users = rows.accounts.filter(({ kind }) => kind === "user");
    assert.deepEqual(users.map(({ handle, data }) => [handle, data.role]), [
      ["owner@agency.test", "admin"],
      ["recruiter@agency.test", "member"],
      ["staff@agency.test", "member"],
    ]);
    const apiKeys = rows.accounts.filter(({ kind }) => kind === "api_key");
    assert.deepEqual(
      apiKeys.map(({ handle, owner_id }) => [handle, owner_id]),
      KEYS.map((key, n) => [createHash("sha256").update(key).digest("hex"), users[n]!.id]),
    );
    const boxes = rows.accounts.filter(({ kind }) => kind === "email");
    assert.deepEqual(boxes.map(({ handle, owner_id }) => [handle, owner_id]), users.map(({ handle, id }) => [handle, id]));
    assert.equal(new Set(rows.accounts.map(({ id }) => id)).size, 9);
    assert.ok(rows.accounts.every(({ id, workspace_id }) => /^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(id) && workspace_id === rows.workspace.id));
  });

  test("sets only the three mailbox accounts due at the epoch, with the stored shape the poll lane reads", () => {
    const rows = seedRows(scenario(90), secrets);
    const due = rows.accounts.filter(({ due_at }) => due_at !== null);
    assert.deepEqual(due.map(({ kind, due_at }) => [kind, due_at]), [["email", EPOCH], ["email", EPOCH], ["email", EPOCH]]);
    assert.equal(rows.accounts.filter(({ kind }) => kind !== "email").every(({ due_at }) => due_at === null), true);
    // messaging SenderData is strict: exactly these keys, a born mailbox's empty cursor, read and history.
    for (const { data } of due) {
      assert.deepEqual(Object.keys(data).sort(), [
        "caps", "connected_at", "cursor", "heard", "history", "provider", "read_at", "rest_until", "secret", "window", "zone",
      ]);
      assert.deepEqual([data.cursor, data.read_at, data.heard, data.rest_until], [null, null, null, null]);
      assert.deepEqual(data.history, { cursor: null, after: null });
      assert.deepEqual(data.window, { start: 360, end: 1020 });
      assert.equal(data.connected_at, EPOCH);
    }
  });

  test("seals each mailbox credential so the app can open it, and the stand-in can derive the same token", () => {
    const rows = seedRows(scenario(90), secrets);
    rows.accounts
      .filter(({ kind }) => kind === "email")
      .forEach(({ data }, n) => {
        const opened = JSON.parse(open(String(data.secret)));
        assert.equal(opened.refresh, mailboxToken(KEYS[n]!, "refresh"));
        assert.equal(opened.access, mailboxToken(KEYS[n]!, "access"));
        assert.ok(opened.expires > Date.parse(EPOCH) + 90 * DAY);
        assert.match(opened.access, /^dwsbx-access-[0-9a-f]{32}$/);
        assert.equal(data.provider, "gmail");
      });
    assert.doesNotMatch(JSON.stringify(rows), new RegExp(KEYS[0]!));
  });

  test("ships the two Worker guides the harness requires, as plain staffing guidance", () => {
    assert.deepEqual(GUIDES.map(({ handle, title }) => [handle, title]), [
      ["global/agents", "Agents"],
      ["global/index", "Index"],
    ]);
    for (const { body } of GUIDES) {
      assert.ok(body.length > 100 && body.length < 64_000);
      assert.doesNotMatch(body, /private|feeCeiling|salaryFloor|optedOut|barred|good referral/i);
    }
    const rules = GUIDES[0].body;
    for (const word of ["Business development", "Sourcing", "Stop means stop", "approval", "Referrals"]) {
      assert.match(rules, new RegExp(word));
    }
    // An index with a Workflows section would list skills no document holds.
    assert.doesNotMatch(GUIDES[1].body, /^#{1,6}\s+Workflows/im);
  });

  test("gives the same ids for the same seed and different ones for another", () => {
    const ids = (seed: number) => seedRows({ ...scenario(90), seed }, secrets).accounts.map(({ id }) => id);
    assert.deepEqual(ids(1), ids(1));
    assert.notDeepEqual(ids(1), ids(2));
  });

  test("refuses anything but exactly an owner, a recruiter and a staff member with three distinct keys", () => {
    const flipped = scenario(90);
    flipped.agency.teammates = [flipped.agency.teammates[1]!, flipped.agency.teammates[0]!, flipped.agency.teammates[2]!];
    assert.throws(() => seedRows(flipped, secrets), /owner, a recruiter and a staff/);
    assert.throws(
      () => seedRows(scenario(90), { ...secrets, teammateKeys: [KEYS[0]!, KEYS[0]!, KEYS[2]!] }),
      /three distinct minted keys/,
    );
    assert.throws(() => seedRows(scenario(90), { env: {}, teammateKeys: KEYS }), /sealing key/);
    const twins = scenario(90);
    twins.agency.teammates[2] = { ...twins.agency.teammates[2]!, email: "OWNER@agency.test" };
    assert.throws(() => seedRows(twins, secrets), /distinct emails/);
  });
});
