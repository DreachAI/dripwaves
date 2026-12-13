import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  LedgerEntry,
  NewLedgerEntry,
  Referral,
  RunConfig,
  SandboxKeys,
  Scenario,
  StageEvent,
  WorldPorts,
} from "../contract.ts";
import { generateCompact } from "../scenario/generate.ts";
import { assemble } from "../world/main.ts";
import { browserStaff, referralLine } from "../world/teammates.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEYS: SandboxKeys["teammateKeys"] = [
  `drip_${"a".repeat(43)}`,
  `drip_${"b".repeat(43)}`,
  `drip_${"c".repeat(43)}`,
];
const ROLE_OF = new Map(KEYS.map((key, n) => [key, (["owner", "recruiter", "staff"] as const)[n]!]));

const config = {
  seed: 1,
  epoch: EPOCH,
  days: 3,
  mode: "rules",
  publicUrl: "http://127.0.0.1:3100",
} as unknown as RunConfig;
const keys = { env: {}, teammateKeys: KEYS } as SandboxKeys;

function makeScenario(referrals: Referral[]): Scenario {
  const person = (role: "owner" | "recruiter" | "staff") => ({
    id: `t-${role}`,
    name: `${role[0]!.toUpperCase()}${role.slice(1)} Person`,
    email: `${role}@agency.test`,
    role,
  });
  return {
    seed: 1,
    epoch: EPOCH,
    days: 3,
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

function makeReferral(id: string, over: Partial<Referral>): Referral {
  return {
    id,
    at: new Date(Date.parse(EPOCH) + 3 * HOUR).toISOString(),
    from: "t-staff",
    to: "t-recruiter",
    kind: "client",
    actorId: "p1",
    says: "Warm lead: Jordan Patel at Acme Robotics may need recruiting help.",
    hint: { name: "Jordan Patel", company: "Acme Robotics", email: "jordan@acme.test" },
    stated: "hot",
    private: { good: true, why: "warm" },
    ...over,
  };
}

function fakeWorld(scene: Scenario) {
  let clock = Date.parse(EPOCH);
  let order = 0;
  let stageHandlers = 0;
  const queue: { at: number; order: number; fn: () => Promise<void> | void }[] = [];
  const ledger: LedgerEntry[] = [];
  const ports = {
    config,
    scenario: scene,
    now: () => new Date(clock),
    schedule: (at: string, fn: () => Promise<void> | void) => queue.push({ at: Date.parse(at), order: order++, fn }),
    onStage: (_handler: (event: StageEvent) => void) => {
      stageHandlers += 1;
    },
    stage: (_event: StageEvent) => {},
    ledger: (entry: NewLedgerEntry) =>
      ledger.push({ seq: ledger.length + 1, at: new Date(clock).toISOString(), real: EPOCH, ...entry } as LedgerEntry),
  } as unknown as WorldPorts;
  return {
    ports,
    ledger,
    stageHandlers: () => stageHandlers,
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

const restore: (() => void)[] = [];
afterEach(() => restore.splice(0).reverse().forEach((fn) => fn()));

function fakeDrip(options: { worker?: boolean; failFetch?: boolean } = {}) {
  const calls: { role: string; tool: string; name: string; input: Record<string, unknown> }[] = [];
  let hasWorker = options.worker ?? false;
  const answer = (body: object, isError = false) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(body) }], isError } }));
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    if (options.failFetch) throw new Error("unexpected MCP call");
    const key = String((init.headers as Record<string, string>).authorization).replace("Bearer ", "");
    const role = ROLE_OF.get(key);
    if (!role) return new Response(null, { status: 401 });
    const { params } = JSON.parse(String(init.body));
    const { name: tool, arguments: args } = params;
    if (tool === "search") {
      calls.push({ role, tool, name: "search", input: {} });
      return answer({ status: "found", workspaces: [{ id: "ws-1", kind: "client", name: "Fixture Agency" }] });
    }
    const { name, input } = args;
    calls.push({ role, tool, name, input });
    switch (name) {
      case "platform.members":
        return answer({ status: "listed", rows: ["owner", "recruiter", "staff"].map((one) => ({ id: `acct-${one}`, email: `${one}@agency.test` })) });
      case "messaging.senders":
        return answer({ status: "listed", rows: [{ handle: `${role}@agency.test`, kind: "email" }] });
      case "harness.chats":
        return answer({ status: "listed", team: hasWorker ? [{ id: "worker-1" }] : [], agents: [], defaultWorkerId: null });
      case "platform.agent":
        hasWorker = true;
        return answer({ status: "added", id: input.id });
      default:
        return answer({ status: "refused", reason: `unexpected_${name}` }, true);
    }
  }) as typeof fetch;
  restore.push(() => {
    globalThis.fetch = real;
  });
  return { calls };
}

const referralFacts = (ledger: readonly LedgerEntry[], phase: string) =>
  ledger.flatMap((entry) => (entry.kind === "referral" && entry.data.phase === phase ? [entry.data] : []));

describe("browserStaff", () => {
  test("releases one day-one staff->recruiter referral immediately, marks accelerated release, mutates lines on later timed releases, and leaks no early hints or private truth", async () => {
    const ownerRef = makeReferral("ref-owner", {
      at: new Date(Date.parse(EPOCH) + HOUR).toISOString(),
      from: "t-owner",
      to: "t-recruiter",
      says: "Owner early note.",
      hint: { name: "Owner Hint", email: "owner-hint@elsewhere.test" },
    });
    const day1 = makeReferral("ref-day1", {
      at: new Date(Date.parse(EPOCH) + 3 * HOUR).toISOString(),
      says: "Jordan at Acme may be hiring.",
      hint: { name: "Jordan Patel", email: "jordan@acme.test" },
      private: { good: false, why: "wrong_number" },
    });
    const laterDay1 = makeReferral("ref-later", {
      at: new Date(Date.parse(EPOCH) + 10 * HOUR).toISOString(),
      says: "Second day-one lead.",
      hint: { name: "Later Lead", phone: "+14155550199" },
      private: { good: false, why: "moved" },
    });
    const day2 = makeReferral("ref-day2", {
      at: new Date(Date.parse(EPOCH) + 30 * HOUR).toISOString(),
      says: "Day two candidate.",
      kind: "candidate",
      hint: { name: "Day Two", email: "day2@elsewhere.test" },
    });
    const staged = makeReferral("ref-stage", {
      at: { after: "job_opened", delayH: 4 },
      says: "Stage-gated candidate.",
      kind: "candidate",
      hint: { name: "Stage Secret", email: "stage@elsewhere.test" },
    });
    const scene = makeScenario([ownerRef, laterDay1, day1, day2, staged]);
    const world = fakeWorld(scene);
    fakeDrip({ failFetch: true });

    const lines = await browserStaff(config, scene, keys, world.ports, "human");
    assert.equal(world.stageHandlers(), 0, "browser path must never register onStage");
    assert.deepEqual(lines, [referralLine(day1, scene.agency.teammates)]);
    assert.equal(
      lines[0],
      "Recruiter Person, hot client referral: Jordan at Acme may be hiring. (name: Jordan Patel; email: jordan@acme.test)",
    );
    assert.doesNotMatch(lines.join("\n"), /wrong_number|moved|private|actorId|Secret Welder|Later Lead|Owner Hint|Day Two|Stage Secret/);

    assert.equal(referralFacts(world.ledger, "generated").length, 5);
    assert.deepEqual(referralFacts(world.ledger, "posted"), [
      { phase: "posted", referralId: "ref-day1", address: "jordan@acme.test" },
    ]);
    const accelerated = world.ledger.filter(
      (entry) => entry.kind === "provider" && entry.data.op === "referral.accelerated",
    );
    assert.deepEqual(
      accelerated.map((entry) => entry.kind === "provider" && entry.data),
      [{ provider: "browser_staff", op: "referral.accelerated", referralId: "ref-day1", scheduledAt: day1.at }],
    );

    await world.run(Date.parse(EPOCH) + 2 * HOUR);
    assert.equal(lines.length, 2, "returned array mutates in place on timed release");
    assert.equal(lines[1], referralLine(ownerRef, scene.agency.teammates));

    await world.run(Date.parse(EPOCH) + 12 * HOUR);
    assert.equal(lines.length, 3);
    assert.equal(lines[2], referralLine(laterDay1, scene.agency.teammates));

    await world.run(Date.parse(EPOCH) + 2 * DAY);
    assert.equal(lines.length, 4);
    assert.equal(lines[3], referralLine(day2, scene.agency.teammates));
    assert.deepEqual(
      referralFacts(world.ledger, "posted").map((fact) => ("referralId" in fact ? fact.referralId : null)),
      ["ref-day1", "ref-owner", "ref-later", "ref-day2"],
    );
    assert.doesNotMatch(lines.join("\n"), /Stage Secret|wrong_number|moved|private/);
    assert.equal(
      world.ledger.filter((entry) => entry.kind === "provider" && entry.data.op === "referral.accelerated").length,
      1,
      "only the accelerated day-one referral is marked accelerated",
    );
  });

  test("does not mark acceleration when the day-one referral is already due at epoch", async () => {
    const due = makeReferral("ref-due", { at: EPOCH });
    const scene = makeScenario([due]);
    const world = fakeWorld(scene);
    const lines = await browserStaff(config, scene, keys, world.ports, "human");
    assert.equal(lines.length, 1);
    assert.equal(
      world.ledger.filter((entry) => entry.kind === "provider" && entry.data.op === "referral.accelerated").length,
      0,
    );
  });

  test("human seat makes no MCP calls; worker seat only runs seeded verification and hires the Worker once without background actions", async () => {
    const ref = makeReferral("ref-1", {});
    const scene = makeScenario([ref]);

    const humanWorld = fakeWorld(scene);
    const humanDrip = fakeDrip();
    await browserStaff(config, scene, keys, humanWorld.ports, "human");
    await humanWorld.run(Date.parse(EPOCH) + 2 * DAY);
    assert.equal(humanDrip.calls.length, 0);

    const workerWorld = fakeWorld(scene);
    const workerDrip = fakeDrip({ worker: false });
    await browserStaff(config, scene, keys, workerWorld.ports, "worker");
    await workerWorld.run(Date.parse(EPOCH) + 2 * DAY);
    assert.deepEqual(
      workerDrip.calls.map(({ role, tool, name }) => `${role}:${tool}:${name}`),
      [
        "owner:search:search",
        "recruiter:search:search",
        "staff:search:search",
        "owner:read:platform.members",
        "owner:read:messaging.senders",
        "recruiter:read:messaging.senders",
        "staff:read:messaging.senders",
        "owner:read:harness.chats",
        "owner:act:platform.agent",
      ],
    );

    const existingWorld = fakeWorld(scene);
    const existingDrip = fakeDrip({ worker: true });
    await browserStaff(config, scene, keys, existingWorld.ports, "worker");
    assert.equal(existingDrip.calls.filter(({ name }) => name === "platform.agent").length, 0);
  });

  test("fails fast on an unknown referral teammate before hiring or ledgering", async () => {
    const bad = makeScenario([makeReferral("ref-bad", { from: "nobody" })]);
    const world = fakeWorld(bad);
    const drip = fakeDrip({ worker: false });
    await assert.rejects(browserStaff(config, bad, keys, world.ports, "worker"), /unknown teammate/);
    assert.equal(drip.calls.length, 0);
    assert.equal(world.ledger.length, 0);
  });

  test("assembled world follows real time with no clock jumps and records referral touch and conversion only for posted referrals", async (t) => {
    const runDir = mkdtempSync(join(tmpdir(), "dw-browser-staff-"));
    t.after(() => rmSync(runDir, { recursive: true, force: true }));
    const scene = generateCompact(1, EPOCH, 1);
    const postedRef = scene.referrals[0]!;
    const futureRef = scene.referrals[1]!;
    assert.equal(typeof postedRef.at, "string");
    assert.equal(typeof futureRef.at, "string");
    postedRef.actorId = scene.people[0]!.id;
    postedRef.private = { good: true, why: "warm" };
    futureRef.actorId = scene.people[1]!.id;
    futureRef.private = { good: true, why: "warm" };

    const world = assemble({ ...config, runDir }, scene, {
      clock: () => ({
        now: () => new Date(EPOCH),
        quiescent: async () => true,
        jump: async () => assert.fail("browser runs must not jump"),
      }),
      decide: () => async () => [],
      email: async () => {},
      phone: async () => {},
    });

    const lines = await browserStaff({ ...config, runDir }, scene, keys, world.ports, "human");
    assert.deepEqual(lines, [referralLine(postedRef, scene.agency.teammates)]);

    const running = world.run();
    await sleep(70);
    const done = Promise.withResolvers<void>();
    world.ports.stimulus({
      at: EPOCH,
      actorId: postedRef.actorId,
      channel: "email",
      kind: "send",
      thread: "t-posted",
      body: "Hello",
      meta: {},
    });
    world.ports.stimulus({
      at: EPOCH,
      actorId: futureRef.actorId,
      channel: "email",
      kind: "send",
      thread: "t-future",
      body: "Hello",
      meta: {},
    });
    world.ports.schedule(EPOCH, () => {
      world.ports.ledger({ kind: "agreed", what: "meeting", actorIds: [postedRef.actorId!], facts: {} });
      done.resolve();
    });
    await done.promise;
    await world.stop();
    await running;

    const entries = readFileSync(join(runDir, "truth.jsonl"), "utf8")
      .trimEnd()
      .split("\n")
      .map((row) => JSON.parse(row) as LedgerEntry);
    assert.equal(referralFacts(entries, "generated").length, scene.referrals.length);
    assert.deepEqual(
      referralFacts(entries, "posted").map((fact) => ("referralId" in fact ? fact.referralId : null)),
      [postedRef.id],
    );
    assert.deepEqual(
      referralFacts(entries, "touch").map((fact) => ("referralId" in fact ? fact.referralId : null)),
      [postedRef.id],
      "unposted future referral is not counted as touched",
    );
    assert.deepEqual(
      referralFacts(entries, "converted").map((fact) => ("referralId" in fact ? fact.referralId : null)),
      [postedRef.id],
    );
  });
});
