import { strict as assert } from "node:assert";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import type { Actor, Hook, RunConfig, SandboxKeys, Scenario, WorldPorts } from "../contract.ts";
import { burst } from "../stress/dialer.ts";
import { twilio } from "../world/providers/twilio.ts";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no loopback address");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function request(req: IncomingMessage, origin: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return new Request(origin + req.url, {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([key, value]): [string, string][] =>
      value === undefined ? [] : [[key, Array.isArray(value) ? value.join(", ") : value]]),
    body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
  });
}

async function respond(res: ServerResponse, response: Response): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

function signature(token: string, url: string, form: URLSearchParams): string {
  const fields = [...form].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHmac("sha1", token).update(url + fields.map(([name, value]) => name + value).join("")).digest("base64");
}

// DW_BURST=2000 scales this provider-only burst (it is not the stack stress below, which is DW_STRESS).
const burstSize = Number(process.env.DW_BURST) || 24;

test(`loopback burst of ${burstSize} calls exercises Twilio callbacks over signed HTTP`, { timeout: 600_000 }, async () => {
  const token = "dwsbx-test-token";
  const received: { sid: string; signature: boolean }[] = [];
  let callbackOrigin = "";
  const callback = createServer(async (req, res) => {
    const asked = await request(req, callbackOrigin);
    const form = new URLSearchParams(await asked.text());
    const expected = Buffer.from(signature(token, asked.url, form), "base64");
    const given = Buffer.from(asked.headers.get("x-twilio-signature") ?? "", "base64");
    const valid = asked.headers.get("x-azure-fdid") === "test" &&
      given.length === expected.length && timingSafeEqual(given, expected);
    received.push({ sid: form.get("CallSid") ?? "", signature: valid });
    res.writeHead(valid ? 200 : 403, { "content-type": "text/xml" });
    res.end("<Response><Hangup/></Response>");
  });
  callbackOrigin = await listen(callback);
  let providerOrigin = "";
  const pending: (() => Promise<void> | void)[] = [];
  const actor = (n: number): Actor => ({
    id: `person-${n}`, name: `Person ${n}`, role: "candidate", email: `p${n}@example.test`,
    phone: `+1415555${String(n).padStart(4, "0")}`, companyId: null,
    private: { skills: [], salaryFloor: 0, availableFrom: "2026-01-01T00:00:00.000Z", interest: 1,
      warm: false, pickup: { answers: "human", ringS: 1 }, optedOut: false },
  });
  const people = Array.from({ length: burstSize }, (_, i) => actor(i));
  const scenario: Scenario = {
    seed: 1, epoch: "2026-01-01T00:00:00.000Z", days: 1,
    agency: { name: "Test", teammates: [
      { id: "a", name: "a", email: "a@example.test", role: "owner" },
      { id: "b", name: "b", email: "b@example.test", role: "recruiter" },
      { id: "c", name: "c", email: "c@example.test", role: "staff" },
    ] }, companies: [], people, pages: [], referrals: [],
    referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 },
    chaos: { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: 0 },
  };
  const config: RunConfig = {
    seed: 1, epoch: scenario.epoch, days: 1, mode: "rules", runDir: "", gatewayPort: 0, webPort: 0,
    postgresPort: 0, blobPort: 0, databaseUrl: "", dripdataUrl: "", publicUrl: callbackOrigin,
    offsetFile: "", model: { kind: "script" },
  };
  const hook = async (input: Hook): Promise<Response> => {
    const form = new URLSearchParams(input.form);
    return fetch(input.url, { method: "POST", body: form, headers: {
      "x-twilio-signature": signature(token, input.url, form), "x-azure-fdid": "test",
    } });
  };
  const world: WorldPorts = {
    config, scenario, now: () => new Date(scenario.epoch), random: () => () => 0.99,
    actor: (id) => people.find((person) => person.id === id),
    actorByAddress: (address) => people.find((person) => person.phone === address || person.email === address),
    stimulus: () => {}, schedule: (_at, fn) => { pending.push(fn); },
    onStage: () => {}, stage: () => {}, deliver: async () => {}, ledger: () => {}, hook,
  };
  const provider = createServer(async (req, res) => {
    try {
      await respond(res, await twilio(await request(req, providerOrigin), "api.twilio.com", world));
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  providerOrigin = await listen(provider);
  try {
    const forms = people.map((person) => new URLSearchParams({
      To: person.phone, From: "+14155559999", Url: `${callbackOrigin}/answer?round=one`,
      StatusCallback: `${callbackOrigin}/end?round=one`,
    }));
    const results = await burst(`${providerOrigin}/2010-04-01/Accounts/AC${"a".repeat(32)}/Calls.json`, forms, burstSize > 100 ? 32 : 8);
    assert.equal(results.length, people.length);
    assert.ok(results.every((result) => result.status === 201 && /^CA[0-9a-f]{32}$/.test(result.sid ?? "")));
    assert.equal(new Set(results.map((result) => result.sid)).size, people.length);
    for (let n = 0; pending.length && n < burstSize * 50; n++) await pending.shift()!();
    assert.equal(pending.length, 0, "the provider event queue must drain");
    assert.ok(received.length >= people.length, "the provider must deliver callbacks");
    assert.ok(received.every((item) => item.signature && item.sid), "all callbacks must carry a valid signature and SID");
    const sids = new Set(results.map((result) => result.sid));
    assert.ok(received.every((item) => sids.has(item.sid)), "callbacks must refer to placed calls");
    assert.equal(new Set(received.filter((item) => item.signature).map((item) => item.sid)).size, burstSize,
      "every distinct SID must get a validly signed callback");
    const bad = await fetch(`${callbackOrigin}/end?round=one`, {
      method: "POST", body: new URLSearchParams({ CallSid: "bad" }),
      headers: { "x-twilio-signature": "bad", "x-azure-fdid": "test" },
    });
    assert.equal(bad.status, 403);
  } finally {
    await close(provider);
    await close(callback);
  }
});

test("burst refuses non-loopback and invalid concurrency", async () => {
  await assert.rejects(burst("https://api.twilio.com/Calls.json", [], 1), /loopback/);
  await assert.rejects(burst("http://127.0.0.1/", [], 0), /concurrency/);
});

// Optional scale run against a live stack: `DW_STRESS=1`. It needs the stack up (`node cli.ts up`) and runs inside
// the world container, which holds /run/dw (config, keys), so the stand-in's world is built here from 2,000
// distinct synthetic contacts and the same scenario is what the driver seeds into Postgres.
// DW_STRESS_CALLS, DW_STRESS_REPS, DW_STRESS_LINES and DW_STRESS_CHAOS override 2000, 3, 5 and 0.2.
test("dialer stress: 2,000 distinct contacts on the real Twilio lane", { skip: !process.env.DW_STRESS, timeout: 3_600_000 }, async () => {
  const { readFile, writeFile } = await import("node:fs/promises");
  const [{ generate }, { seed }, { createWorld }, { routes, startGateway }, { stressScenario, stressWorld }, { stress }, { validateKeys }] =
    await Promise.all([import("../scenario/generate.ts"), import("../boot/seed.ts"), import("../world/main.ts"),
      import("../world/gateway.ts"), import("../image/run.ts"), import("../stress/dialer.ts"), import("../boot/keys.ts")]);
  const runDir = process.env.DW_RUN_DIR ?? "/run/dw";
  const config = JSON.parse(await readFile(`${runDir}/config.json`, "utf8")) as RunConfig;
  const keys = JSON.parse(await readFile(`${runDir}/keys.json`, "utf8")) as SandboxKeys;
  validateKeys(keys, {});
  const options = {
    reps: Number(process.env.DW_STRESS_REPS ?? 3), lines: Number(process.env.DW_STRESS_LINES ?? 5),
    calls: Number(process.env.DW_STRESS_CALLS ?? 2000), chaos: Number(process.env.DW_STRESS_CHAOS ?? 0.2),
  };
  const answers = ["human", "human", "human", "human", "human", "human", "machine", "no_answer", "busy", "screener"] as const;
  const people: Actor[] = Array.from({ length: options.calls }, (_, n) => ({
    id: `contact-${n}`, name: `Contact ${n}`, role: "candidate", email: `contact${n}@example.test`,
    phone: `+1202555${String(n).padStart(4, "0")}`, companyId: null,
    private: { skills: [], salaryFloor: 0, availableFrom: config.epoch, interest: 1, warm: false,
      pickup: { answers: answers[n % answers.length]!, ringS: 3 + (n % 5) }, optedOut: false },
  }));
  assert.equal(new Set(people.map((person) => person.phone)).size, options.calls, "contacts must be distinct");
  const scenario = stressScenario({ ...generate(config.seed, config.epoch, config.days), people, companies: [], pages: [], referrals: [] }, options.chaos);
  await writeFile(`${runDir}/scenario.json`, JSON.stringify(scenario, null, 2) + "\n");
  const world = await createWorld(config, scenario, keys);
  const gateway = await startGateway(config, keys, world.ports, routes);
  world.attachGateway(gateway);
  try {
    await seed(config, scenario, keys);
    const report = await stressWorld(world, (quit) => stress(config, options, quit));
    await writeFile(`${runDir}/stress.json`, JSON.stringify(report, null, 2) + "\n");
    assert.deepEqual(Object.entries(report.checks).filter(([, ok]) => !ok).map(([name]) => name), [], "see stress-evidence.json");
    assert.ok(report.callsPerMinute > 0 && report.hookP95Ms > 0);
  } finally {
    await gateway.close();
  }
});
