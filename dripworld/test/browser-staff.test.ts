import assert from "node:assert/strict";
import test from "node:test";
import type { RunConfig, SandboxKeys, WorldPorts } from "../contract.ts";
import { generateCompact } from "../scenario/generate.ts";
import { connectBrowser } from "../world/teammates.ts";

test("only the worker seat connects through MCP, hiring once without directing the Worker", async (t) => {
  const scenario = generateCompact(1, "2026-01-01T00:00:00.000Z", 1);
  const keys: SandboxKeys = { env: {}, teammateKeys: ["owner", "recruiter", "staff"] };
  const world = {
    config: { publicUrl: "https://app.test" } as RunConfig, scenario, now: () => new Date(scenario.epoch),
    ledger: () => {},
  } as unknown as WorldPorts;
  const calls: string[] = [];
  let hired = false;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { params } = JSON.parse(String(init.body));
    const name = params.arguments.name ?? params.name;
    calls.push(name);
    const replies: Record<string, object> = {
      search: { workspaces: [{ id: "ws", name: scenario.agency.name }] },
      "platform.members": { rows: scenario.agency.teammates },
      "messaging.senders": { rows: scenario.agency.teammates },
      "harness.chats": { team: hired ? [{ id: "worker" }] : [] },
      "platform.agent": { status: "added" },
    };
    if (name === "platform.agent") hired = true;
    return Response.json({ result: { content: [{ text: JSON.stringify(replies[name]) }] } });
  });
  await connectBrowser("human", keys, world);
  assert.deepEqual(calls, []);
  const reads = ["search", "search", "search", "platform.members",
    "messaging.senders", "messaging.senders", "messaging.senders", "harness.chats"];
  await connectBrowser("worker", keys, world);
  await connectBrowser("worker", keys, world);
  assert.deepEqual(calls, [...reads, "platform.agent", ...reads]);
});
