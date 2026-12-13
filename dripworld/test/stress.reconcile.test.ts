import { strict as assert } from "node:assert";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { stressWorld } from "../image/run.ts";
import type { StressReport, World } from "../contract.ts";
import { reconcile, together, type Facts } from "../stress/dialer.ts";

const sid = (n: number) => `CA${String(n).padStart(32, "0")}`;
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 17, 0, s)).toISOString();

// Two rounds, two reps. Round A bridges the human at +1 and drops the one at +2; round B bridges and ends.
function clean(): Facts {
  const leg = (n: number, extra: Partial<Facts["legs"][number]> = {}) => ({
    id: `leg${n}`, round: n < 3 ? "A" : "B", person: `p${n}`, to: `+1415000000${n}`, sid: sid(n), end: "completed",
    askedAt: at(n), bridgedAt: null, endedAt: at(n + 20), rep: n < 3 ? "rep1" : "rep2", ...extra,
  });
  return {
    legs: [leg(1, { bridgedAt: at(5), endedAt: at(15) }), leg(2), leg(3, { bridgedAt: at(6), endedAt: at(16) })],
    rounds: [
      { id: "A", status: "done", abandoned: 1, prices: { [sid(1)]: "0.014", [sid(2)]: "0.007", [sid(10)]: "0.004" } },
      { id: "B", status: "done", abandoned: 0, prices: { [sid(3)]: "0.014" } },
    ],
    spend: [
      { step: "call", status: "settled", usd: "0.014000" }, { step: "call", status: "settled", usd: "0.007000" },
      { step: "call", status: "settled", usd: "0.014000" }, { step: "call", status: "settled", usd: "0.004000" },
      { step: "room", status: "settled", usd: "0.000000" },
    ],
    placed: [
      { sid: sid(1), to: "+14150000001", direction: "outbound-api", price: "-0.01400" }, { sid: sid(2), to: "+14150000002", direction: "outbound-api", price: "-0.00700" },
      { sid: sid(3), to: "+14150000003", direction: "outbound-api", price: "-0.01400" }, { sid: sid(10), to: "", direction: "inbound", price: "-0.00400" },
    ],
    stops: [{ to: "+14150000009", at: at(0), consent: "opted_out" }],
    hooks: [
      { verb: "answer", sid: sid(1), event: null, failed: false }, { verb: "room", sid: sid(1), event: "participant-join", failed: false },
      { verb: "answer", sid: sid(2), event: null, failed: false }, { verb: "answer", sid: sid(3), event: null, failed: false },
      { verb: "room", sid: sid(3), event: "participant-join", failed: false },
    ],
    humans: new Set(["+14150000001", "+14150000002", "+14150000003"]),
    web5xx: 0,
    chaos: 0.2, ambiguousCreates: 3,
  };
}
const broken = (facts: Facts) => Object.entries(reconcile(facts)).filter(([, found]) => found.length).map(([name]) => name);

test("a clean run passes every check", () => assert.deepEqual(broken(clean()), []));

test("a stand-in call no leg owns is a second ring", () => {
  const f = clean();
  f.placed.push({ sid: sid(4), to: "+14150000001", direction: "outbound-api", price: null });
  assert.deepEqual(broken(f), ["oneLegPerSid", "noRingAfterAmbiguous"]);
});

test("a person rung again after an unrecovered create is caught", () => {
  const f = clean();
  f.legs[1] = { ...f.legs[1]!, sid: null, end: "unplaced" };
  f.legs.push({ ...f.legs[1]!, id: "again", sid: sid(11), askedAt: at(30) });
  f.placed = f.placed.filter((call) => call.sid !== sid(2));
  f.placed.push({ sid: sid(11), to: "+14150000002", direction: "outbound-api", price: null });
  assert.ok(broken(f).includes("noRingAfterAmbiguous"));
});

test("a leg that never ends or a round left running is not terminal", () => {
  const f = clean();
  f.legs[1] = { ...f.legs[1]!, end: null };
  f.rounds[1] = { ...f.rounds[1]!, status: "running" };
  assert.deepEqual(broken(f), ["legsTerminal"]);
});

test("spend must equal the stand-in's prices, once per SID, with no hold left", () => {
  const priced = clean();
  priced.placed[0] = { ...priced.placed[0]!, price: "-0.01500" };
  assert.ok(broken(priced).includes("spendMatchesPrices"));
  const twice = clean();
  twice.spend.push({ step: "call", status: "settled", usd: "0.014000" });
  assert.deepEqual(broken(twice), ["spendMatchesPrices", "oneBillPerSid"]);
  const held = clean();
  held.spend.push({ step: "call", status: "held", usd: "0.014000" });
  assert.deepEqual(broken(held), ["noHoldLeft"]);
  const unbilled = clean();
  unbilled.placed.push({ sid: sid(5), to: "+14150000005", direction: "outbound-api", price: "-0.01400" });
  unbilled.legs.push({ ...unbilled.legs[1]!, id: "leg5", sid: sid(5), person: "p5", to: "+14150000005" });
  assert.deepEqual(broken(unbilled), ["spendMatchesPrices"]);
});

test("nothing is placed or bridged after a STOP, and the STOP must have taken", () => {
  const f = clean();
  f.stops = [{ to: "+14150000002", at: at(0), consent: "consented" }];
  assert.deepEqual(broken(f), ["noContactAfterStop", "stopsRecorded"]);
  f.stops = [{ to: "+14150000001", at: at(5), consent: "opted_out" }];
  assert.deepEqual(broken(f), []);
  f.stops = [{ to: "+14150000001", at: at(4), consent: "opted_out" }];
  assert.deepEqual(broken(f), ["noContactAfterStop"]);
});

test("a rep bridges one human at a time", () => {
  const f = clean();
  f.legs[2] = { ...f.legs[2]!, rep: "rep1", bridgedAt: at(10) };
  assert.deepEqual(broken(f), ["oneBridgePerRep"]);
});

test("abandoned pickups equal the stand-in's, and a 5xx anywhere fails", () => {
  const f = clean();
  f.rounds[0] = { ...f.rounds[0]!, abandoned: 0 };
  assert.deepEqual(broken(f), ["abandonedMatchesLedger"]);
  const g = clean();
  g.hooks.push({ verb: "end", sid: sid(1), event: null, failed: true });
  assert.deepEqual(broken(g), ["noWebFailure"]);
  const h = clean();
  h.web5xx = 1;
  assert.deepEqual(broken(h), ["noWebFailure"]);
});

test("a failed driver cancels its background tasks and they finish before the error leaves", async () => {
  const quit = new AbortController();
  const log: string[] = [];
  const background = async (name: string) => {
    try {
      while (!quit.signal.aborted) await sleep(5, undefined, { signal: quit.signal });
    } catch {
      // cancelled mid-sleep
    }
    await sleep(20);
    log.push(`${name} done`);
  };
  const driver = sleep(15).then(() => { throw new Error("driver failed"); });
  await assert.rejects(together(quit, [driver, background("prober"), background("stopper")]), /driver failed/);
  assert.equal(quit.signal.aborted, true);
  assert.deepEqual(log.toSorted(), ["prober done", "stopper done"]);
});

test("a clean run is not cancelled", async () => {
  const quit = new AbortController();
  await together(quit, [sleep(5), sleep(10)]);
  assert.equal(quit.signal.aborted, false);
});

test("a failing world cancels the driver, which settles before the world is stopped", async () => {
  const log: string[] = [];
  const world = {
    run: async () => { await sleep(15); throw new Error("world failed"); },
    stop: async () => { log.push("stop"); },
  } as unknown as World;
  const drive = async (quit: AbortSignal): Promise<StressReport> => {
    try {
      await sleep(10_000, undefined, { signal: quit });
    } finally {
      await sleep(20);
      log.push("driver settled");
    }
    return { checks: {}, hookP95Ms: 0, callsPerMinute: 0 };
  };
  await assert.rejects(stressWorld(world, drive), /world failed/);
  assert.deepEqual(log, ["driver settled", "stop"]);
});

test("a world that stops early also cancels the driver first", async () => {
  const log: string[] = [];
  const world = { run: async () => { await sleep(5); }, stop: async () => { log.push("stop"); } } as unknown as World;
  const drive = async (quit: AbortSignal): Promise<StressReport> => {
    try {
      await sleep(10_000, undefined, { signal: quit });
    } finally {
      log.push("driver settled");
    }
    return { checks: {}, hookP95Ms: 0, callsPerMinute: 0 };
  };
  await assert.rejects(stressWorld(world, drive), /world stopped during stress/);
  assert.deepEqual(log, ["driver settled", "stop"]);
});

test("chaos that never produced an ambiguous create is missing coverage, and no chaos asks for none", () => {
  const quiet = clean();
  quiet.ambiguousCreates = 0;
  assert.deepEqual(broken(quiet), ["ambiguousExercised"]);
  quiet.chaos = 0;
  assert.deepEqual(broken(quiet), []);
});
