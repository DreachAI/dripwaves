import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import type { Chaos, Gateway, NewLedgerEntry, Person, RandomFor, Reaction, RunConfig, Scenario, Stimulus, WorldPorts } from "../contract.ts";
import { routes, startGateway } from "../world/gateway.ts";
import { deliverTwilio, repHangup, repJoin } from "../world/providers/twilio.ts";

// Real HTTP all the way round: client -> gateway (x-dw-host) -> stand-in -> signed hooks -> a small Drip-shaped web app.
// Time is virtual: the test world owns one event queue and `drain` plays it.

type D = Record<string, any>;
type Persona = "human" | "machine" | "screener" | "menu" | "no_answer" | "busy" | "failed";
interface Seen { verb: string; query: Record<string, string>; form: Record<string, string>; valid: boolean }
interface Round { winner: string | null; repCall: string | null; dropped: number; expected: number | null; ended: Set<string> }

const ACCOUNT = `AC${"a".repeat(32)}`;
const TOKEN = "dwsbx-twilio-token";
const KEY = { TWILIO_API_KEY_SID: `SK${"b".repeat(32)}`, STORED_TWILIO_KEY_SECRET: "dwsbx-key-secret" };
const EPOCH = Date.parse("2026-01-01T00:00:00.000Z");
const NO_CHAOS: Chaos = { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: 0 };
const HANGUP = "<Response><Hangup/></Response>";
const LET_GO = "<Response><Say>Sorry we missed you.</Say><Hangup/></Response>";
const VOICEMAIL = '<Response><Say>Leave a message.</Say><Record maxLength="30" action="/hooks/twilio/ws/incoming?call=c1" recordingStatusCallback="/hooks/twilio/ws/recording?run=r1"/><Hangup/></Response>';

const randomFor: RandomFor = (seed, ...key) => {
  let n = 0;
  return () => createHash("sha256").update(JSON.stringify([seed, ...key, n++])).digest().readUInt32BE(0) / 2 ** 32;
};
const phone = (i: number): string => `+1415555${String(i).padStart(4, "0")}`;
const person = (i: number, answers: Persona, ringS = 2, optedOut = false): Person => ({
  id: `p${i}`, name: `Person ${i}`, role: "candidate", email: `p${i}@example.test`, phone: phone(i), companyId: null,
  private: { skills: [], salaryFloor: 0, availableFrom: "2026-01-01T00:00:00.000Z", interest: 1, warm: false, pickup: { answers, ringS }, optedOut },
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

async function stack(people: Person[], chaos: Partial<Chaos> = {}, override: (verb: string, q: Record<string, string>, form: Record<string, string>) => string | undefined = () => undefined) {
  const rounds = new Map<string, Round>();
  const round = (id: string): Round => {
    if (!rounds.has(id)) rounds.set(id, { winner: null, repCall: null, dropped: 0, expected: null, ended: new Set() });
    return rounds.get(id)!;
  };
  const seen: Seen[] = [];
  const room = (r: string, rep: boolean): string => {
    const hook = (verb: string, extra = "") => `/hooks/twilio/ws/${verb}?round=${r}${extra}`;
    const dial = rep ? `<Dial action="${hook("end", "&amp;seq=0")}">` : "<Dial>";
    return `<Response>${dial}<Conference startConferenceOnEnter="${!rep}" endConferenceOnExit="true" beep="false" waitUrl="${rep ? hook("wait") : ""}" ` +
      `statusCallback="${hook("room", "&amp;seq=0")}" statusCallbackEvent="join" statusCallbackMethod="POST">dial:${r}</Conference></Dial></Response>`;
  };
  // The Drip stand-in: the first human wins the round's conference, later humans are let go.
  const app = (verb: string, q: Record<string, string>, form: Record<string, string>): string => {
    const custom = override(verb, q, form);
    if (custom !== undefined) return custom;
    if (verb === "voice") {
      if (!form.From?.startsWith("client:")) return VOICEMAIL;
      round(form.round!).repCall = form.CallSid!;
      return room(form.round!, true);
    }
    if (verb === "wait") {
      return `<Response><Pause length="2"/><Redirect method="POST">/hooks/twilio/ws/wait?round=${q.round}</Redirect></Response>`;
    }
    if (verb === "answer") {
      const r = round(q.round!);
      if (form.AnsweredBy && form.AnsweredBy !== "human") return HANGUP;
      if (r.winner !== null || r.repCall === null) { r.dropped++; return LET_GO; }
      r.winner = q.call!;
      return room(q.round!, false);
    }
    if (verb === "end" && q.round && q.seq === undefined) round(q.round).ended.add(form.CallSid!);
    return "<Response/>";
  };
  let serverErrors = 0;
  const web: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const fields = [...form].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const expected = createHmac("sha1", TOKEN).update(`${url.protocol}//${url.host}${url.pathname}${url.search}${fields.map(([k, v]) => k + v).join("")}`).digest();
    const given = Buffer.from(String(req.headers["x-twilio-signature"] ?? ""), "base64");
    const valid = given.length === expected.length && timingSafeEqual(given, expected) && Boolean(req.headers["x-azure-fdid"]);
    const entry: Seen = { verb: url.pathname.split("/").pop()!, query: Object.fromEntries(url.searchParams), form: Object.fromEntries(form), valid };
    seen.push(entry);
    try {
      if (!valid) return void res.writeHead(403).end();
      res.writeHead(200, { "content-type": "text/xml" }).end(app(entry.verb, entry.query, entry.form));
    } catch (error) {
      serverErrors++;
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
  const webOrigin = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;

  let clock = EPOCH;
  let counter = 0;
  const queue: { at: number; seq: number; fn: () => unknown }[] = [];
  const ledger: NewLedgerEntry[] = [];
  const stimuli: Omit<Stimulus, "seq">[] = [];
  const scenario = {
    seed: 7, epoch: new Date(EPOCH).toISOString(), days: 1, agency: { name: "Test", teammates: [] }, companies: [], people, pages: [], referrals: [],
    referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 }, chaos: { ...NO_CHAOS, ...chaos },
  } as unknown as Scenario;
  const config: RunConfig = {
    seed: 7, epoch: scenario.epoch, days: 1, mode: "rules", runDir: "", gatewayPort: await freePort(), webPort: 0, postgresPort: 0, blobPort: 0,
    databaseUrl: "", dripdataUrl: "", publicUrl: webOrigin, offsetFile: "", model: { kind: "script" },
  };
  const world: WorldPorts = {
    config, scenario, now: () => new Date(clock), random: randomFor,
    actor: (id) => people.find((p) => p.id === id),
    actorByAddress: (address) => people.find((p) => p.phone === address || p.email === address),
    stimulus: (input) => { stimuli.push(input); }, schedule: (at, fn) => { queue.push({ at: Date.parse(at), seq: counter++, fn }); },
    onStage: () => {}, stage: () => {}, deliver: async () => {}, ledger: (entry) => { ledger.push(entry); },
    hook: async () => { throw new Error("gateway not started"); },
  };
  const gateway: Gateway = await startGateway(config, { env: { ...KEY, STORED_TWILIO_AUTH_TOKEN: TOKEN, FRONT_DOOR_ID: "fd" }, teammateKeys: ["a", "b", "c"] }, world, routes);

  const drain = async (until = Infinity): Promise<void> => {
    for (let n = 0; queue.length; n++) {
      assert.ok(n < 50_000, "the event queue never drained");
      queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
      if (queue[0]!.at > until) break;
      const event = queue.shift()!;
      clock = Math.max(clock, event.at);
      await event.fn();
    }
    if (Number.isFinite(until)) clock = Math.max(clock, until);
  };
  const runFor = (ms: number): Promise<void> => drain(clock + ms);
  const settled = async (): Promise<void> => { while (gateway.inFlight() > 0) await sleep(10); };
  // Play the queue out. A rep waits in its conference until its driver hangs up, so once every placed leg of a round
  // has ended the rep goes home (the pinned dialer ends the rep's call the same way).
  const finishRounds = async (reps: Map<string, string>): Promise<void> => {
    while (queue.length) {
      await runFor(5_000);
      for (const [id, sid] of reps) {
        const r = round(id);
        if (r.expected !== null && r.ended.size >= r.expected) await repHangup(world, sid);
      }
    }
  };

  const basic = `Basic ${Buffer.from(`${KEY.TWILIO_API_KEY_SID}:${KEY.STORED_TWILIO_KEY_SECRET}`).toString("base64")}`;
  const api = async (method: string, path: string, form?: Record<string, string>, over: { host?: string; signal?: AbortSignal; authorization?: string } = {}) => {
    const response = await fetch(`http://127.0.0.1:${config.gatewayPort}${over.host === "pricing.twilio.com" ? "" : `/2010-04-01/Accounts/${ACCOUNT}`}${path}`, {
      method, signal: over.signal, body: form ? new URLSearchParams(form) : undefined,
      headers: { authorization: over.authorization ?? basic, "x-dw-host": over.host ?? "api.twilio.com", ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as D };
  };
  const hookUrl = (verb: string, r: string, leg: string): string => `${webOrigin}/hooks/twilio/ws/${verb}?${new URLSearchParams({ round: r, call: leg })}`;
  // The request the pinned lane makes to create one leg (dialer/lanes/twilioCalls.ts `place`).
  const ring = (to: string, r: string, leg: string, detect: "Enable" | "DetectMessageEnd" | null = null, signal?: AbortSignal) =>
    api("POST", "/Calls.json", {
      To: to, From: "+14155550100", Timeout: "30", Url: hookUrl("answer", r, leg), StatusCallback: hookUrl("end", r, leg),
      ...(detect === null ? {} : { MachineDetection: detect, ...(detect === "Enable" ? { AsyncAmd: "true", AsyncAmdStatusCallback: hookUrl("detect", r, leg) } : {}),
        MachineDetectionTimeout: "30", MachineDetectionSpeechThreshold: "2400", MachineDetectionSpeechEndThreshold: "500", MachineDetectionSilenceTimeout: "3000" }),
    }, { signal });
  const ops = (name: string): D[] => ledger.flatMap((e) => (e.kind === "provider" && e.data.op === name ? [e.data as D] : []));
  const hooks = (verb: string): Seen[] => seen.filter((h) => h.verb === verb);
  const close = async (): Promise<void> => {
    await gateway.close();
    await new Promise((done) => (web.close(done), web.closeAllConnections()));
  };
  return { world, gateway, api, ring, ops, hooks, seen, round, drain, runFor, settled, finishRounds, stimuli, hookUrl, close, ledger, config, webOrigin, errors: () => serverErrors, now: () => clock };
}

async function using<T>(people: Person[], chaos: Partial<Chaos>, run: (s: Awaited<ReturnType<typeof stack>>) => Promise<T>, override?: Parameters<typeof stack>[2]): Promise<T> {
  const s = await stack(people, chaos, override);
  try { return await run(s); } finally { await s.close(); }
}

const price = (seconds: number): string => `-${(Math.ceil(seconds / 60) * 0.014).toFixed(4)}`;

describe("twilio stand-in call lifecycle over signed HTTP", () => {
  it("bridges the first human to the rep, ends both legs and prices the call after it ends", async () => {
    await using([person(1, "human", 2)], {}, async (s) => {
      const rep = await repJoin(s.world, { workspace: "ws", round: "R1", rep: "rep-1" });
      const created = await s.ring(phone(1), "R1", "L1");
      assert.equal(created.status, 201);
      assert.match(created.body.sid, /^CA[0-9a-f]{32}$/);
      assert.equal(created.body.status, "queued");
      await s.drain(s.now() + 10_000);
      // answered, bridged into the rep's conference, call still live
      const live = await s.api("GET", `/Calls/${created.body.sid}.json`);
      assert.equal(live.body.status, "in-progress");
      const [bridge] = s.ops("bridge");
      assert.equal(bridge!.via, "conference");
      assert.deepEqual([...bridge!.sids].sort(), [rep, created.body.sid].sort());
      const peer = await s.api("GET", `/Conferences/${s.ops("conf.join")[0]!.conference}/Participants/${rep}.json`);
      assert.equal(peer.status, 200);
      assert.equal(peer.body.status, "connected");
      assert.equal(peer.body.call_sid, rep);

      await s.drain();
      const [end] = s.ops("call.end").filter((d) => d.sid === created.body.sid);
      assert.equal(end!.status, "completed");
      assert.ok(end!.seconds >= 20 && end!.seconds < 120, `talk ${end!.seconds}s`);
      assert.equal(end!.price, price(end!.seconds));
      // exactly one end callback for the human; the rep's Dial action fired once and the rep hung up
      const ends = s.hooks("end").filter((h) => h.form.CallSid === created.body.sid);
      assert.equal(ends.length, 1);
      assert.equal(ends[0]!.form.CallStatus, "completed");
      assert.equal(ends[0]!.form.CallDuration, String(end!.seconds));
      assert.equal(ends[0]!.form.SipResponseCode, "200");
      assert.equal(s.hooks("end").filter((h) => h.query.seq === "0" && h.form.CallSid === rep).length, 1);
      assert.equal(s.hooks("room").length, 2);
      assert.ok(s.hooks("wait").length >= 1);
      assert.ok(s.seen.every((h) => h.valid), "every hook carries a valid Twilio signature");
      assert.equal(s.errors(), 0);
      // the world's actor heard a human, once: not the rep leg, with the agency number to answer
      assert.equal(s.stimuli.length, 1);
      assert.deepEqual(s.stimuli[0], { at: s.stimuli[0]!.at, actorId: "p1", channel: "call", kind: "call_connected", thread: "call:p1",
        body: s.stimuli[0]!.body, meta: { to: "+14155550100", call: created.body.sid, round: s.stimuli[0]!.meta.round } });
      assert.match(String(s.stimuli[0]!.meta.round), /^h:[0-9a-f]{12}$/);
      assert.ok(s.stimuli[0]!.body.length > 0);
      const repEnd = s.ops("call.end").find((d) => d.sid === rep);
      assert.equal(repEnd!.status, "completed");

      // Twilio prices a call after it ends.
      const early = await s.api("GET", `/Calls/${created.body.sid}.json`);
      assert.equal(early.body.status, "completed");
      assert.equal(early.body.duration, String(end!.seconds));
      assert.equal(early.body.price, null);
      await s.runFor(200_000);
      const late = await s.api("GET", `/Calls/${created.body.sid}.json`);
      assert.equal(late.body.price, end!.price);
      assert.equal(late.body.price_unit, "USD");
    });
  });

  it("places the rep leg through Calls.json as client:<rep>, keeps client: in the list and ends it by SID", async () => {
    await using([person(1, "human", 2)], {}, async (s) => {
      const form = { To: "client:rep-1", From: "client:rep-1", workspace: "ws", round: "R1" };
      assert.equal((await s.api("POST", "/Calls.json", { ...form, round: "" })).body.code, 21205);
      const created = await s.api("POST", "/Calls.json", form);
      assert.equal(created.status, 201);
      assert.deepEqual([created.body.status, created.body.from, created.body.to], ["in-progress", "client:rep-1", "client:rep-1"]);
      const voice = s.hooks("voice")[0]!;
      assert.deepEqual([voice.valid, voice.form.From, voice.form.workspace, voice.form.round, voice.form.CallSid], [true, "client:rep-1", "ws", "R1", created.body.sid]);
      const listed = await s.api("GET", `/Calls.json?${new URLSearchParams({ From: "client:rep-1", Status: "in-progress" })}`);
      assert.deepEqual(listed.body.calls.map((c: D) => c.sid), [created.body.sid]);
      // a prospect joins the rep's conference; no stimulus is made for the rep
      const sid = (await s.ring(phone(1), "R1", "L1")).body.sid as string;
      await s.drain(s.now() + 10_000);
      assert.equal(s.ops("bridge").length, 1);
      assert.deepEqual(s.stimuli.map((x) => x.actorId), ["p1"]);
      const done = await s.api("POST", `/Calls/${created.body.sid}.json`, { Status: "completed" });
      assert.equal(done.body.status, "completed");
      assert.equal((await s.api("GET", `/Calls/${sid}.json`)).body.status, "completed");
      assert.equal(s.ops("conf.end").length, 1);
    });
  });

  it("hears an outbound human once when its call is forwarded to a cell, and never the forwarded child", async () => {
    const forward = (verb: string, q: Record<string, string>) => verb === "answer" && q.call === "L1"
      ? `<Response><Dial timeout="30" callerId="+14155550100"><Number>${phone(2)}</Number></Dial></Response>` : undefined;
    await using([person(1, "human", 1), person(2, "human", 1)], {}, async (s) => {
      const sid = (await s.ring(phone(1), "R", "L1")).body.sid as string;
      await s.drain();
      const [via] = s.ops("bridge");
      assert.equal(via!.via, "number");
      assert.equal(via!.sids[0], sid);
      assert.deepEqual(s.stimuli.map((x) => [x.actorId, x.channel, x.kind, x.meta.to, x.meta.call]), [["p1", "call", "call_connected", "+14155550100", sid]]);
      assert.equal(s.ops("call.end").filter((d) => d.status === "completed").length, 2);
    }, forward);
  });

  it("keeps URLs, queries, tokens and raw error text out of every provider ledger line", async () => {
    await using([person(1, "human", 2)], {}, async (s) => {
      await repJoin(s.world, { workspace: "ws", round: "R1", rep: "rep-1" });
      const sid = (await s.api("POST", "/Calls.json", { To: phone(1), From: "+14155550100", Timeout: "30",
        Url: `${s.hookUrl("answer", "R1", "L1")}&token=SECRETTOKEN`, StatusCallback: `${s.hookUrl("end", "R1", "L1")}&mac=SECRETCB` })).body.sid as string;
      await s.drain(s.now() + 10_000);
      const conference = s.ops("conf.join")[0]!.conference as string;
      await s.api("POST", `/Conferences/${conference}/Participants/${sid}.json`, { AnnounceUrl: `${s.webOrigin}/x.wav?mac=SECRETANNOUNCE` });
      // every hook now fails with an error whose text names the URL
      s.world.hook = async ({ url }) => { throw new Error(`connect ECONNREFUSED ${url}`); };
      await s.api("POST", `/Calls/${sid}.json`, { Url: `${s.webOrigin}/hooks/twilio/ws/next?mac=SECRETUPDATE` });
      await s.drain();
      for (const op of ["twiml.error", "hook.error", "call.update", "conf.announce"]) assert.ok(s.ops(op).length > 0, op);
      assert.deepEqual(s.ops("conf.announce").map((d) => d.path), ["/x.wav"]);
      assert.ok(s.ops("call.update").some((d) => d.path === "/hooks/twilio/ws/next"));
      const mine = JSON.stringify(s.ledger.flatMap((e) => (e.kind === "provider" && e.data.op ? [e.data] : [])));
      for (const leak of ["SECRET", "mac=", "token=", "127.0.0.1", "ECONNREFUSED", "?"]) assert.ok(!mine.includes(leak), `ledger leaks ${leak}`);
    });
  });

  it("hides non-UUID leg and round values from the ledger and the actor's stimulus, keeping UUIDs for correlation", async () => {
    const secret = "round-SECRETROUND&x=1";
    const leg = "leg-SECRETLEG";
    const uuid = randomUUID();
    await using([person(1, "human", 2), person(2, "busy", 1)], {}, async (s) => {
      const rep = await repJoin(s.world, { workspace: "ws", round: secret, rep: "rep-1" });
      const sid = (await s.ring(phone(1), secret, leg)).body.sid as string;
      await s.ring(phone(2), uuid, uuid);
      await s.drain();
      const mine = JSON.stringify([s.ledger.flatMap((e) => (e.kind === "provider" && e.data.op ? [e.data] : [])), s.stimuli]);
      for (const leak of ["SECRET", "round-", "leg-", "&x=1"]) assert.ok(!mine.includes(leak), `leaks ${leak}`);
      // routing is untouched: the web still got the raw values, and the actor was heard
      assert.ok(s.hooks("answer").some((h) => h.query.round === secret && h.query.call === leg));
      assert.equal(s.stimuli.length, 1);
      const joined = s.ops("conf.join");
      assert.equal(new Set(joined.map((d) => d.name)).size, 1);
      assert.match(joined[0]!.name, /^dial:h:[0-9a-f]{12}$/);
      const end = s.ops("call.end").find((d) => d.sid === sid)!;
      assert.deepEqual([end.round, end.leg, s.ops("call.create")[0]!.round], [joined[0]!.round, s.ops("call.create")[0]!.leg, joined[0]!.round]);
      assert.ok(s.ops("call.end").some((d) => d.sid === rep && d.round === joined[0]!.round));
      // a UUID round and leg pass through so the stress run can still correlate
      const busy = s.ops("call.create").find((d) => d.to === phone(2))!;
      assert.deepEqual([busy.round, busy.leg], [uuid, uuid]);
    });
  });

  it("makes no stimulus for unanswered, machine, no-rep or cell-forward legs", async () => {
    await using([person(1, "no_answer", 1), person(2, "machine", 1), person(3, "busy", 1), person(4, "human", 1)], {}, async (s) => {
      await s.ring(phone(1), "R", "L1");
      await s.ring(phone(2), "R", "L2", "DetectMessageEnd");
      await s.ring(phone(3), "R", "L3");
      await s.ring(phone(4), "R", "L4"); // answers, but no rep is in the round: let go, never connected
      await s.drain();
      assert.equal(s.ops("call.answer").length, 2);
      assert.deepEqual(s.stimuli, []);
    });
  });

  it("rejects the same hook with a bad signature, so the stand-in's signing is what the web checks", async () => {
    await using([person(1, "human")], {}, async (s) => {
      const bad = await fetch(`${s.webOrigin}/hooks/twilio/ws/end?round=R1`, { method: "POST", body: new URLSearchParams({ CallSid: "CA1" }), headers: { "x-twilio-signature": "AAAA", "x-azure-fdid": "fd" } });
      assert.equal(bad.status, 403);
    });
  });

  it("ends unanswered, busy, failed and unknown-number legs with the right status and SIP code", async () => {
    const people = [person(1, "no_answer", 5), person(2, "busy", 1), person(3, "failed", 1), person(4, "human", 90)];
    await using(people, {}, async (s) => {
      for (const [i, p] of people.entries()) assert.equal((await s.ring(p.phone, "R", `L${i}`)).status, 201);
      assert.equal((await s.ring("+14155559999", "R", "Lx")).status, 201);
      await s.drain();
      const by = (to: string) => s.hooks("end").find((h) => h.form.To === to)!.form;
      assert.deepEqual([by(phone(1)).CallStatus, by(phone(1)).SipResponseCode], ["no-answer", "480"]);
      assert.deepEqual([by(phone(2)).CallStatus, by(phone(2)).SipResponseCode], ["busy", "486"]);
      assert.deepEqual([by(phone(3)).CallStatus, by(phone(3)).SipResponseCode], ["failed", "404"]);
      // rang past Timeout=30: no answer at the timeout
      assert.equal(by(phone(4)).CallStatus, "no-answer");
      assert.equal(by("+14155559999").CallStatus, "failed");
      assert.equal(s.ops("call.create").find((d) => d.to === "+14155559999")!.known, false);
      assert.equal(s.ops("call.answer").length, 0);
      assert.equal(s.hooks("answer").length, 0);
      for (const d of s.ops("call.end")) assert.equal(d.price, null);
    });
  });

  it("detects machines: sync AnsweredBy on the answer hook, async AnsweredBy on its own callback", async () => {
    const long = (verb: string, q: Record<string, string>) => (verb === "answer" && q.call === "async" ? '<Response><Pause length="10"/><Hangup/></Response>' : undefined);
    await using([person(1, "machine", 1), person(2, "machine", 1), person(3, "menu", 1)], {}, async (s) => {
      await s.ring(phone(1), "R", "sync", "DetectMessageEnd");
      await s.ring(phone(2), "R", "async", "Enable");
      await s.ring(phone(3), "R", "menu", "DetectMessageEnd");
      await s.drain();
      assert.equal(s.hooks("answer").find((h) => h.query.call === "sync")!.form.AnsweredBy, "machine_end_beep");
      assert.equal(s.hooks("answer").find((h) => h.query.call === "menu")!.form.AnsweredBy, "unknown");
      assert.equal(s.hooks("answer").find((h) => h.query.call === "async")!.form.AnsweredBy, undefined);
      const detect = s.hooks("detect")[0]!;
      assert.equal(detect.query.call, "async");
      assert.equal(detect.form.AnsweredBy, "machine_start");
      assert.equal(detect.form.CallSid, s.hooks("answer").find((h) => h.query.call === "async")!.form.CallSid);
      assert.equal(s.ops("call.end").filter((d) => d.status === "completed").length, 3);
    }, long);
  });

  it("stops legs on request: cancel while ringing, hang up while live, refuse the rest like Twilio", async () => {
    const hold = (verb: string) => (verb === "answer" ? '<Response><Pause length="600"/></Response>' : undefined);
    await using([person(1, "human", 20), person(2, "human", 1)], {}, async (s) => {
      const ringing = (await s.ring(phone(1), "R", "L1")).body.sid as string;
      const live = (await s.ring(phone(2), "R", "L2")).body.sid as string;
      await s.drain(s.now() + 5_000);
      assert.equal((await s.api("GET", `/Calls/${ringing}.json`)).body.status, "ringing");
      assert.equal((await s.api("GET", `/Calls/${live}.json`)).body.status, "in-progress");
      assert.equal((await s.api("POST", `/Calls/${live}.json`, { Status: "canceled" })).body.code, 21220);

      const canceled = await s.api("POST", `/Calls/${ringing}.json`, { Status: "completed" });
      assert.equal(canceled.body.status, "canceled");
      const completed = await s.api("POST", `/Calls/${live}.json`, { Status: "completed" });
      assert.equal(completed.body.status, "completed");
      assert.equal(completed.body.duration, "4");
      assert.equal((await s.api("POST", `/Calls/${live}.json`, { Status: "completed" })).status, 200);
      const tooLate = await s.api("POST", `/Calls/${live}.json`, { Twiml: HANGUP });
      assert.deepEqual([tooLate.status, tooLate.body.code], [400, 21220]);
      assert.deepEqual([(await s.api("POST", "/Calls/CA" + "0".repeat(32) + ".json", { Status: "completed" })).status], [404]);

      await s.drain();
      assert.deepEqual(s.hooks("end").map((h) => h.form.CallStatus).sort(), ["canceled", "completed"]);
      assert.equal(s.hooks("answer").filter((h) => h.form.CallSid === ringing).length, 0, "a canceled leg never reaches the answer hook");
    }, hold);
  });

  it("replaces a live call's TwiML, unescaping attributes and signing the redirected URL", async () => {
    const hold = (verb: string) => (verb === "answer" ? '<Response><Pause length="600"/></Response>' : verb === "echo" ? HANGUP : undefined);
    await using([person(1, "human", 1)], {}, async (s) => {
      const sid = (await s.ring(phone(1), "R", "L1")).body.sid as string;
      await s.drain(s.now() + 3_000);
      const twiml = `<Response><Say>Tom &amp; Jerry</Say><Redirect method="POST">${s.webOrigin}/hooks/twilio/ws/echo?x=1&amp;y=2</Redirect></Response>`;
      assert.equal((await s.api("POST", `/Calls/${sid}.json`, { Twiml: twiml })).status, 200);
      assert.equal((await s.api("POST", `/Calls/${sid}.json`, { Twiml: "not xml" })).status, 400);
      await s.drain();
      const echo = s.hooks("echo");
      assert.equal(echo.length, 1);
      assert.deepEqual([echo[0]!.query.x, echo[0]!.query.y, echo[0]!.valid, echo[0]!.form.CallSid], ["1", "2", true, sid]);
      assert.equal(s.ops("call.end").find((d) => d.sid === sid)!.status, "completed");
      assert.equal((await s.api("GET", `/Calls/${sid}.json`)).body.status, "completed");
    }, hold);
  });

  it("refuses bad numbers and foreign credentials before placing anything", async () => {
    await using([person(1, "human")], {}, async (s) => {
      const bad = await s.api("POST", "/Calls.json", { To: "415", From: "+14155550100", Url: hookUrl0(s, "x") });
      assert.deepEqual([bad.status, bad.body.code], [400, 21211]);
      const foreign = await s.api("POST", "/Calls.json", { To: phone(1), From: "+14155550100", Url: hookUrl0(s, "x") }, { authorization: "Basic Zm9yZWlnbjprZXk=" });
      assert.equal(foreign.status, 401);
      assert.equal((await s.api("GET", "/Calls/CA" + "0".repeat(32) + ".json")).body.code, 20404);
      assert.equal(s.ops("call.create").length, 0);
      const elsewhere = await s.api("GET", "/Nope.json");
      assert.equal(elsewhere.status, 404);
      assert.equal(s.ops("unimplemented").length, 1);
    });
  });
});

const hookUrl0 = (s: { webOrigin: string }, leg: string): string => `${s.webOrigin}/hooks/twilio/ws/answer?round=R&call=${leg}`;

describe("twilio stand-in create failures", () => {
  it("answers 429 without placing, and 503 sometimes with the call placed", async () => {
    await using([person(1, "human")], { rate429: 1 }, async (s) => {
      const limited = await s.ring(phone(1), "R", "L1");
      assert.deepEqual([limited.status, limited.body.code], [429, 20429]);
      assert.equal((await s.api("GET", "/Calls.json")).body.calls.length, 0);
      assert.equal(s.ops("call.create")[0]!.placed, false);
    });
    const people = Array.from({ length: 24 }, (_, i) => person(i, "human"));
    await using(people, { hook503: 1 }, async (s) => {
      for (const [i, p] of people.entries()) assert.equal((await s.ring(p.phone, "R", `L${i}`)).status, 503);
      const placed = s.ops("call.create").filter((d) => d.placed);
      assert.ok(placed.length > 0 && placed.length < 24, `${placed.length} of 24 placed behind a 503`);
      const listed = (await s.api("GET", "/Calls.json?PageSize=100")).body.calls as D[];
      assert.deepEqual(listed.map((c) => c.sid).sort(), placed.map((d) => d.sid).sort());
    });
  });

  it("places a call whose create timed out, lists it for recovery, and ledgers a second ring on that leg", async () => {
    process.env.DW_TWILIO_AMBIGUOUS_MS = "300";
    try {
      await using([person(1, "human", 90)], { ambiguousCreate: 1 }, async (s) => {
        await assert.rejects(s.ring(phone(1), "R", "L1", null, AbortSignal.timeout(80)));
        await s.settled();
        const listed = await s.api("GET", `/Calls.json?${new URLSearchParams({ From: "+14155550100", To: phone(1), Status: "queued" })}`);
        assert.equal(listed.body.calls.length, 1);
        assert.equal(listed.body.next_page_uri, null);
        assert.equal(listed.body.calls[0].to, phone(1));
        const [first] = s.ops("call.create");
        assert.deepEqual([first!.placed, first!.ambiguous, first!.attempt], [true, true, 0]);
        assert.match(first!.leg, /^h:[0-9a-f]{12}$/);
        // a driver that rings the leg again is visible in the ledger: same leg, later attempt, a different SID
        const again = await s.ring(phone(1), "R", "L1");
        assert.equal(again.status, 201);
        const creates = s.ops("call.create");
        assert.deepEqual(creates.map((d) => d.attempt), [0, 1]);
        assert.equal(creates[0]!.leg, creates[1]!.leg, "a digested leg still correlates");
        assert.notEqual(creates[0]!.sid, creates[1]!.sid);
      });
    } finally {
      delete process.env.DW_TWILIO_AMBIGUOUS_MS;
    }
  });

  it("pages the call list", async () => {
    const people = Array.from({ length: 5 }, (_, i) => person(i, "busy"));
    await using(people, {}, async (s) => {
      for (const [i, p] of people.entries()) await s.ring(p.phone, "R", `L${i}`);
      const first = (await s.api("GET", "/Calls.json?PageSize=2")).body;
      assert.equal(first.calls.length, 2);
      assert.match(first.next_page_uri, /Page=1/);
      const last = (await s.api("GET", "/Calls.json?PageSize=2&Page=2")).body;
      assert.deepEqual([last.calls.length, last.next_page_uri], [1, null]);
    });
  });
});

describe("twilio stand-in recordings, numbers and texts", () => {
  it("records a live call, completes the recording when it ends, and lets the lane archive and delete it", async () => {
    await using([person(1, "human", 2)], {}, async (s) => {
      await repJoin(s.world, { workspace: "ws", round: "R1", rep: "rep-1" });
      const sid = (await s.ring(phone(1), "R1", "L1")).body.sid as string;
      await s.drain(s.now() + 10_000);
      const form = { RecordingChannels: "dual", RecordingStatusCallback: `${s.webOrigin}/hooks/twilio/ws/recording?run=r1`, RecordingStatusCallbackEvent: "in-progress completed absent" };
      const started = await s.api("POST", `/Calls/${sid}/Recordings.json`, form);
      assert.equal(started.status, 201);
      assert.match(started.body.sid, /^RE[0-9a-f]{32}$/);
      const listed = await s.api("GET", `/Calls/${sid}/Recordings.json`);
      assert.deepEqual(listed.body.recordings.map((r: D) => r.status), ["in-progress"]);
      await s.drain();
      const end = s.ops("call.end").find((d) => d.sid === sid)!;
      const done = await s.api("GET", `/Recordings/${started.body.sid}.json`);
      assert.deepEqual([done.body.status, done.body.duration], ["completed", String(end.seconds)]);
      assert.deepEqual(s.hooks("recording").map((h) => h.form.RecordingStatus), ["in-progress", "completed"]);
      assert.ok(s.hooks("recording").every((h) => h.valid && h.form.RecordingSid === started.body.sid && h.form.CallSid === sid));
      const media = await fetch(`http://127.0.0.1:${s.config.gatewayPort}/2010-04-01/Accounts/${ACCOUNT}/Recordings/${started.body.sid}.mp3`, {
        headers: { "x-dw-host": "api.twilio.com", authorization: `Basic ${Buffer.from(`${KEY.TWILIO_API_KEY_SID}:${KEY.STORED_TWILIO_KEY_SECRET}`).toString("base64")}` },
      });
      assert.equal(media.status, 200);
      assert.equal((await s.api("DELETE", `/Recordings/${started.body.sid}.json`)).status, 204);
      assert.equal((await s.api("GET", `/Recordings/${started.body.sid}.json`)).status, 404);
      assert.equal((await s.api("DELETE", `/Recordings/${started.body.sid}.json`)).status, 404);
      // an ended call cannot be recorded
      assert.deepEqual([(await s.api("POST", `/Calls/${sid}/Recordings.json`, form)).body.code], [21220]);
    });
  });

  it("buys, finds and releases a number, quoting the price first", async () => {
    await using([person(1, "human")], {}, async (s) => {
      const price = await s.api("GET", "/v1/PhoneNumbers/Countries/US", undefined, { host: "pricing.twilio.com" });
      assert.deepEqual([price.body.price_unit, price.body.phone_number_prices[0].current_price], ["USD", "1.15"]);
      const offered = (await s.api("GET", `/AvailablePhoneNumbers/US/Local.json?${new URLSearchParams({ AreaCode: "415", VoiceEnabled: "true", PageSize: "1" })}`)).body.available_phone_numbers;
      const handle = offered[0].phone_number as string;
      assert.match(handle, /^\+1415\d{7}$/);
      const bought = await s.api("POST", "/IncomingPhoneNumbers.json", { PhoneNumber: handle, VoiceUrl: `${s.webOrigin}/hooks/twilio/voice`, VoiceMethod: "POST", SmsUrl: `${s.webOrigin}/hooks/twilio/text`, SmsMethod: "POST" });
      assert.equal(bought.status, 201);
      assert.match(bought.body.sid, /^PN[0-9a-f]{32}$/);
      assert.equal((await s.api("POST", "/IncomingPhoneNumbers.json", { PhoneNumber: handle })).body.code, 21422);
      const found = (await s.api("GET", `/IncomingPhoneNumbers.json?${new URLSearchParams({ PhoneNumber: handle })}`)).body.incoming_phone_numbers;
      assert.deepEqual([found.length, found[0].sid, found[0].sms_url], [1, bought.body.sid, `${s.webOrigin}/hooks/twilio/text`]);
      const next = (await s.api("GET", "/AvailablePhoneNumbers/US/Local.json?AreaCode=415")).body.available_phone_numbers[0].phone_number;
      assert.notEqual(next, handle);
      assert.equal((await s.api("DELETE", `/IncomingPhoneNumbers/${bought.body.sid}.json`)).status, 204);
      assert.equal((await s.api("DELETE", `/IncomingPhoneNumbers/${bought.body.sid}.json`)).status, 404);
      assert.equal((await s.api("GET", `/IncomingPhoneNumbers.json?${new URLSearchParams({ PhoneNumber: handle })}`)).body.incoming_phone_numbers.length, 0);
    });
  });

  it("sends texts with signed status callbacks, refuses opted-out people, and flags unknown numbers undelivered", async () => {
    await using([person(1, "human"), person(2, "human", 2, true)], {}, async (s) => {
      const cb = `${s.webOrigin}/hooks/twilio/text?message=m1&askedAt=2026-01-01T00:00:00.000Z`;
      const sent = await s.api("POST", "/Messages.json", { To: phone(1), From: "+14155550100", Body: "Hello", StatusCallback: cb });
      assert.deepEqual([sent.status, sent.body.status], [201, "queued"]);
      const refused = await s.api("POST", "/Messages.json", { To: phone(2), From: "+14155550100", Body: "Hello", StatusCallback: cb });
      assert.deepEqual([refused.status, refused.body.code], [400, 21610]);
      await s.api("POST", "/Messages.json", { To: "+14155559999", From: "+14155550100", Body: "Hello", StatusCallback: cb });
      await s.drain();
      const texts = s.hooks("text");
      assert.deepEqual(texts.filter((h) => h.form.MessageSid === sent.body.sid).map((h) => h.form.MessageStatus), ["sent", "delivered"]);
      const lost = texts.filter((h) => h.form.To === "+14155559999");
      assert.deepEqual([lost[1]!.form.MessageStatus, lost[1]!.form.ErrorCode], ["undelivered", "30003"]);
      assert.ok(texts.every((h) => h.valid && h.query.message === "m1"));
      assert.equal((await s.api("GET", `/Messages.json?To=${encodeURIComponent(phone(1))}`)).body.messages.length, 1);
      assert.equal((await s.api("GET", `/Messages/${sent.body.sid}.json`)).body.status, "delivered");
      // exactly one stimulus: the delivered text to a known actor; not the refused, undelivered or unknown ones
      assert.equal(s.stimuli.length, 1);
      const [stimulus] = s.stimuli;
      assert.deepEqual([stimulus!.actorId, stimulus!.channel, stimulus!.thread, stimulus!.body, stimulus!.meta.to, stimulus!.meta.message],
        ["p1", "sms", "sms:p1", "Hello", "+14155550100", sent.body.sid]);
      // the actor's reaction goes back through the agency number named in the stimulus, signed, STOP included
      const back = (intent: Reaction["intent"], body: string): Reaction =>
        ({ at: stimulus!.at, actorId: stimulus!.actorId, channel: "sms", thread: stimulus!.thread, intent, body, meta: { to: stimulus!.meta.to! } });
      await deliverTwilio(back("reply", "Sure, call me"), s.world);
      await deliverTwilio(back("stop", ""), s.world);
      const received = s.hooks("text").filter((h) => h.form.MessageStatus === "received");
      assert.deepEqual(received.map((h) => [h.valid, h.form.From, h.form.To, h.form.Body, h.form.OptOutType]),
        [[true, phone(1), "+14155550100", "Sure, call me", undefined], [true, phone(1), "+14155550100", "STOP", "STOP"]]);
      assert.equal(s.stimuli.length, 1, "an inbound reply never feeds back as a stimulus");
    });
  });

  it("delivers an actor's STOP text and callback voicemail to the web through signed hooks", async () => {
    await using([person(1, "human")], {}, async (s) => {
      await s.api("POST", "/Messages.json", { To: phone(1), From: "+14155550100", Body: "Hi" });
      const reaction = (channel: "sms" | "call", intent: Reaction["intent"], extra: Reaction["meta"] = {}): Reaction =>
        ({ at: new Date(s.now()).toISOString(), actorId: "p1", channel, thread: "t", intent, body: "thanks", meta: extra });
      await deliverTwilio(reaction("sms", "ignore"), s.world);
      assert.equal(s.hooks("text").length, 0, "ignore sends nothing");
      await deliverTwilio(reaction("sms", "stop"), s.world);
      const [stop] = s.hooks("text");
      assert.deepEqual([stop!.valid, stop!.form.Body, stop!.form.OptOutType, stop!.form.From, stop!.form.To, stop!.form.MessageStatus],
        [true, "STOP", "STOP", phone(1), "+14155550100", "received"]);
      await deliverTwilio(reaction("sms", "reply"), s.world);
      assert.equal(s.hooks("text")[1]!.form.Body, "thanks");

      await deliverTwilio(reaction("call", "reply", { to: "+14155550100" }), s.world);
      await s.drain();
      const [voice] = s.hooks("voice");
      assert.deepEqual([voice!.valid, voice!.form.From, voice!.form.To, voice!.form.Direction], [true, phone(1), "+14155550100", "inbound"]);
      const [action] = s.hooks("incoming");
      assert.match(action!.form.RecordingSid!, /^RE[0-9a-f]{32}$/);
      assert.equal(action!.form.RecordingDuration, "10");
      assert.equal(s.hooks("recording")[0]!.form.RecordingStatus, "completed");
      assert.equal(s.ops("call.end").find((d) => d.dir === "inbound")!.status, "completed");

      await assert.rejects(deliverTwilio({ ...reaction("sms", "reply"), actorId: "nobody" }, s.world), /unknown actor/);
      await assert.rejects(deliverTwilio({ ...reaction("sms", "reply"), channel: "email" }, s.world), /cannot deliver/);
    });
  });

  it("forwards a callback to a cell: screens it, bridges on 1, and ends the caller's leg when the cell hangs up", async () => {
    const screen = (verb: string) => verb === "voice"
      ? `<Response><Dial answerOnBridge="true" timeout="30" callerId="+14155550100" action="${s0()}/hooks/twilio/ws/after"><Number url="${s0()}/hooks/twilio/ws/screen" statusCallback="${s0()}/hooks/twilio/ws/child" statusCallbackEvent="completed">${phone(2)}</Number></Dial></Response>`
      : verb === "screen" ? `<Response><Gather input="dtmf" numDigits="1" action="/hooks/twilio/ws/accept"><Say>Press 1</Say></Gather><Hangup/></Response>` : undefined;
    let origin = "";
    const s0 = () => origin;
    await using([person(1, "human"), person(2, "human", 1)], {}, async (s) => {
      origin = s.webOrigin;
      await deliverTwilio({ at: "", actorId: "p1", channel: "call", thread: "t", intent: "reply", body: "", meta: { to: "+14155550100" } }, s.world);
      await s.drain();
      assert.deepEqual(s.hooks("accept").map((h) => h.form.Digits), ["1"]);
      assert.equal(s.ops("bridge").find((d) => d.via === "number")!.sids.length, 2);
      const child = s.hooks("child")[0]!;
      assert.deepEqual([child.valid, child.form.CallStatus, child.form.To], [true, "completed", phone(2)]);
      assert.equal(s.hooks("after")[0]!.form.DialCallStatus, "completed");
      assert.equal(s.ops("call.end").filter((d) => d.status === "completed").length, 2);
      assert.deepEqual(s.stimuli, [], "an inbound parent and its forwarded child are never heard by the world");
    }, (verb) => verb === "voice" || verb === "screen" ? screen(verb) : undefined);
  });
});

describe("twilio stand-in dialer stress", () => {
  // Reps ring five lines at once, three rounds each, with every kind of chaos on. Checks come from the stand-in's
  // ledger, the signed hooks the web saw and the Twilio API itself: the same evidence the real stress run reconciles.
  it("keeps every leg accounted for under 20% chaos", async () => {
    process.env.DW_TWILIO_AMBIGUOUS_MS = "150";
    const reps = 4, rounds = 3, lines = 5;
    const personas: Persona[] = ["human", "machine", "human", "no_answer", "menu", "busy", "human", "failed", "screener", "human"];
    const people = Array.from({ length: reps * rounds * lines }, (_, i) => person(i, personas[i % personas.length]!, 1 + ((i * 7) % 6)));
    const chaos = { duplicate: 0.2, reorder: 0.2, delayMaxS: 20, ambiguousCreate: 0.2, hook503: 0.2, rate429: 0.2 };
    try {
      await using(people, chaos, async (s) => {
        const repSids: string[] = [];
        const allIds: string[] = [];
        for (let r = 0; r < rounds; r++) {
          const ids = Array.from({ length: reps }, () => randomUUID());
          allIds.push(...ids);
          const joined = await Promise.all(ids.map((id) => repJoin(s.world, { workspace: "ws", round: id, rep: `rep-${id}` })));
          repSids.push(...joined);
          await Promise.all(ids.flatMap((id, k) => Array.from({ length: lines }, (_, l) => {
            const p = people[(r * reps + k) * lines + l]!;
            return s.ring(p.phone, id, randomUUID(), "DetectMessageEnd", AbortSignal.timeout(60)).catch(() => null);
          })));
          await s.settled();
          for (const id of ids) s.round(id).expected = s.ops("call.create").filter((d) => d.round === id && d.placed).length;
          await s.finishRounds(new Map<string, string>(ids.map((id, k): [string, string] => [id, joined[k]!])));
        }
        await s.runFor(300_000);

        const created = s.ops("call.create");
        const placed = created.filter((d) => d.placed);
        assert.ok(placed.length > 20, `${placed.length} placed`);
        assert.ok(created.some((d) => d.ambiguous) && created.some((d) => d.status === 429) && created.some((d) => d.status === 503));
        // every stand-in SID maps to exactly one leg and every leg was rung at most once
        const listed = (await s.api("GET", "/Calls.json?PageSize=1000")).body.calls as D[];
        const prospects = listed.filter((c) => !repSids.includes(c.sid));
        assert.deepEqual(prospects.map((c) => c.sid).sort(), placed.map((d) => d.sid).sort());
        assert.equal(new Set(placed.map((d) => d.leg)).size, placed.length, "a leg was rung twice");
        // every placed leg reaches exactly one terminal end; no rep call is left live
        const ends = s.ops("call.end");
        for (const c of listed) {
          assert.equal(ends.filter((d) => d.sid === c.sid).length, 1, `${c.sid} ${c.status}`);
          assert.ok(!["queued", "ringing", "in-progress"].includes(c.status), `${c.sid} still ${c.status}`);
        }
        // spend equals the stand-in's prices exactly, one bill per SID
        let ledgerTenths = 0, apiTenths = 0;
        for (const d of ends) {
          const got = listed.find((c) => c.sid === d.sid)!;
          assert.equal(got.price, d.price, d.sid);
          assert.equal(got.duration, String(d.seconds));
          if (d.price !== null) { ledgerTenths += Math.round(Number(d.price.slice(1)) * 10_000); apiTenths += Math.round(Number(got.price.slice(1)) * 10_000); }
        }
        assert.equal(ledgerTenths, apiTenths);
        assert.ok(ledgerTenths > 0);
        // each placed leg's end callback arrived (late, twice or out of order) and agrees with Twilio
        for (const d of placed) {
          const got = listed.find((c) => c.sid === d.sid)!;
          const callbacks = s.hooks("end").filter((h) => h.form.CallSid === d.sid);
          assert.ok(callbacks.length >= 1, `no end callback for ${d.sid}`);
          assert.ok(callbacks.every((h) => h.form.CallStatus === got.status && h.form.CallDuration === got.duration));
        }
        // one bridged human per rep round, and abandoned pickups equal the ledger's
        const bridges = s.ops("bridge");
        assert.ok(bridges.length > 0);
        for (const b of bridges) assert.equal(b.sids.filter((sid: string) => !repSids.includes(sid)).length, 1);
        assert.equal(new Set(bridges.map((b) => b.round)).size, bridges.length, "two bridges in one round");
        // the world's actors hear each bridged human exactly once, whatever the callbacks did
        const heard = s.ops("call.end").filter((d) => !d.rep && d.bridged && d.answers === "human").map((d) => `p${d.to.slice(-4).replace(/^0+(?=\d)/, "")}`);
        assert.deepEqual(s.stimuli.map((x) => x.actorId).sort(), heard.sort());
        assert.ok(s.stimuli.every((x) => x.channel === "call"));
        const abandoned = s.ops("call.end").filter((d) => !d.rep && d.by === "human" && !d.bridged).length;
        let dropped = 0;
        for (const id of allIds) dropped += s.round(id).dropped;
        assert.equal(dropped, abandoned);
        assert.ok(abandoned > 0, "the run never abandoned a pickup, so the check proved nothing");
        // the web never failed, every hook was signed, and the stand-in raised nothing
        assert.equal(s.errors(), 0);
        assert.ok(s.seen.every((h) => h.valid));
        for (const name of ["twiml.error", "hook.error", "unimplemented"]) assert.equal(s.ops(name).length, 0, name);
      });
    } finally {
      delete process.env.DW_TWILIO_AMBIGUOUS_MS;
    }
  });

  it("is repeatable: the same seed and chaos give the same ledger of outcomes", async () => {
    const run = () => using(Array.from({ length: 12 }, (_, i) => person(i, (["human", "no_answer", "busy"] as Persona[])[i % 3]!, 1 + (i % 4))),
      { duplicate: 0.3, reorder: 0.3, delayMaxS: 9, hook503: 0.3, rate429: 0.2 }, async (s) => {
        const rep = await repJoin(s.world, { workspace: "ws", round: "R", rep: "rep" });
        for (let i = 0; i < 12; i++) await s.ring(phone(i), "R", `L${i}`);
        s.round("R").expected = s.ops("call.create").filter((d) => d.placed).length;
        await s.finishRounds(new Map([["R", rep]]));
        return s.ops("call.end").map((d) => [d.to, d.status, d.seconds, d.price]).sort();
      });
    assert.deepEqual(await run(), await run());
  });

  it("ends a rep that hangs up with its conference and the human bridged to it, without firing the rep's own Dial action", async () => {
    await using([person(1, "human", 2)], {}, async (s) => {
      const rep = await repJoin(s.world, { workspace: "ws", round: "R1", rep: "rep-1" });
      const sid = (await s.ring(phone(1), "R1", "L1")).body.sid as string;
      await s.drain(s.now() + 10_000);
      assert.deepEqual([(await s.api("GET", `/Calls/${rep}.json`)).body.status, (await s.api("GET", `/Calls/${sid}.json`)).body.status], ["in-progress", "in-progress"]);
      await repHangup(s.world, rep);
      assert.deepEqual([(await s.api("GET", `/Calls/${rep}.json`)).body.status, (await s.api("GET", `/Calls/${sid}.json`)).body.status], ["completed", "completed"]);
      assert.equal(s.ops("conf.end").length, 1);
      assert.equal(s.hooks("end").filter((h) => h.form.CallSid === rep).length, 0);
      assert.deepEqual(s.hooks("end").filter((h) => h.form.CallSid === sid).map((h) => h.form.CallStatus), ["completed"]);
    });
  });
});

// The pinned lane against the stand-in. Set DRIP_V2_DIR to a v2 checkout with dependencies installed
// (`pin.json` sha) to run it; the dripworld package alone has no way to import the lane.
describe("pinned dialer lane against the stand-in", { skip: process.env.DRIP_V2_DIR ? false : "DRIP_V2_DIR is not set" }, () => {
  it("places legs, reads their end and price, and stops a ringing leg", async () => {
    await using([person(1, "human", 2), person(2, "no_answer", 30)], {}, async (s) => {
      const { ringCalls } = await import(`${process.env.DRIP_V2_DIR}/dialer/lanes/twilioCalls.ts`);
      Object.assign(process.env, { TWILIO_ACCOUNT_SID: ACCOUNT, TWILIO_API_KEY_SID: KEY.TWILIO_API_KEY_SID, STORED_TWILIO_KEY_SECRET: KEY.STORED_TWILIO_KEY_SECRET, PUBLIC_URL: s.webOrigin });
      const real = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        return url.hostname === "api.twilio.com"
          ? real(`http://127.0.0.1:${s.config.gatewayPort}${url.pathname}${url.search}`, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-dw-host": url.hostname } })
          : real(input, init);
      }) as typeof fetch;
      try {
        const legs = [randomUUID(), randomUUID()];
        const plan = (over: object) => ({ status: "ringing", lane: "twilio", workspace: "ws", round: "R", place: [], detect: null, stop: [], read: [], readAt: null, lost: [], drop: [], ...over });
        const placing = legs.map((leg, i) => ({ leg, to: phone(i + 1), from: "+14155550100" }));
        const dispatch = async (_deadline: AbortSignal, send: (ids: string[], at: Date, keep: (proof: string) => Promise<boolean>) => Promise<unknown>) => send(legs, new Date(), async () => true);
        const placed = await ringCalls(plan({ place: placing, dispatch }), AbortSignal.timeout(5_000));
        assert.deepEqual(placed.placed.map((p: D) => [p.leg, p.refused, /^CA[0-9a-f]{32}$/.test(p.sid)]), legs.map((leg) => [leg, false, true]));
        const [answered, unanswered] = placed.placed.map((p: D) => p.sid as string);
        await s.drain(s.now() + 5_000);
        const stopped = await ringCalls(plan({ stop: [{ leg: legs[1], sid: unanswered, through: false, menu: false, step: null, digits: null, started: false, listen: null }] }), AbortSignal.timeout(5_000));
        assert.deepEqual(stopped.unstopped, []);
        assert.equal(stopped.records[0].end, "canceled");
        await s.drain();
        await s.runFor(300_000);
        const read = await ringCalls(plan({ read: [answered, unanswered] }), AbortSignal.timeout(5_000));
        const ended = s.ops("call.end").find((d) => d.sid === answered)!;
        const record = read.records.find((r: D) => r.sid === answered);
        assert.equal(record.end, "completed");
        assert.equal(record.usage.billed_usd, String(ended.price).replace(/^-/, ""));
        assert.equal(read.records.find((r: D) => r.sid === unanswered).end, "canceled");
      } finally {
        globalThis.fetch = real;
      }
    });
  });
});
