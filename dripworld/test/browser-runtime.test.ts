import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RunConfig, WorldPorts } from "../contract.ts";
import { humanRoutes, liveStats, stressWorld } from "../image/run.ts";
import { generateCompact } from "../scenario/generate.ts";
import { routes } from "../world/gateway.ts";
import { assemble } from "../world/main.ts";
import { model } from "../world/providers/model.ts";

test("human runs deny both Worker backends without changing the other seats or providers", async () => {
  const human = humanRoutes();
  for (const host of ["api.anthropic.com", "api.river.ai"]) {
    const res = await human[host](new Request(`https://${host}/`), host, {} as WorldPorts);
    assert.equal(res.status, 403);
    assert.equal(routes[host], model);
  }
  assert.equal(human["api.twilio.com"], routes["api.twilio.com"]);
});

test("live stats follow the world's actual referral touches and preserve private conversions", async (t) => {
  const runDir = mkdtempSync(join(tmpdir(), "dw-runtime-"));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const epoch = "2026-01-01T00:00:00.000Z";
  const scenario = generateCompact(1, epoch, 1);
  const ref = scenario.referrals.find((r) => r.actorId !== null)!;
  ref.private.good = true;
  const actorId = ref.actorId!;
  const world = assemble({ runDir } as RunConfig, scenario, {
    clock: () => ({
      now: () => new Date(epoch), quiescent: async () => true,
      jump: async () => assert.fail("browser runs must not jump"),
    }),
    decide: () => async () => [], email: async () => {}, phone: async () => {},
  });
  const ports = world.ports;
  const stats = liveStats(ports);
  ports.ledger({ kind: "referral", data: { phase: "generated", referral: ref } });
  ports.ledger({ kind: "referral", data: { phase: "posted", referralId: ref.id, address: null } });
  const initial = stats();
  const done = Promise.withResolvers<void>();
  const summary = await stressWorld(world, async (signal) => {
    signal.addEventListener("abort", () => done.reject(signal.reason), { once: true });
    for (const thread of ["first", "second"]) {
      ports.stimulus({ actorId, thread, at: epoch, channel: "email", kind: "send", body: "", meta: {} });
    }
    ports.schedule(epoch, () => {
      ports.ledger({ kind: "agreed", what: "meeting", actorIds: [actorId], facts: {} });
      done.resolve();
    });
    await done.promise;
    return { status: "done", steps: 2 };
  }, "browse");
  assert.equal(summary.steps, 2);
  assert.deepEqual(initial, { posted: 1, touches: 0, agreed: 0 });
  assert.deepEqual(stats(), { posted: 1, touches: 2, agreed: 1 });
  assert.match(readFileSync(join(runDir, "truth.jsonl"), "utf8"), /"phase":"converted"/);
});
