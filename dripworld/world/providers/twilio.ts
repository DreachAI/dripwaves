import { createHash } from "node:crypto";
import type { Actor, Deliver, Meta, PhonePersona, Provider, WorldPorts } from "../../contract.ts";

// Twilio stand-in: calls, conferences, recordings, numbers and texts, plus a TwiML interpreter.
// Everything that takes time is scheduled on the world's queue (virtual time), one continuation per event, so
// the world awaits the whole step. The only real-time wait is the ambiguous-create response delay.

type Status = "queued" | "ringing" | "in-progress" | "completed" | "busy" | "failed" | "no-answer" | "canceled";
interface Node { name: string; attrs: Record<string, string>; text: string; kids: Node[] }
interface Dialing { nodes: Node[]; i: number; tok: number }
interface Call {
  sid: string; to: string; from: string; dir: string; status: Status; url: string; base: string;
  statusCb: string | null; events: Set<string>; detect: string | null; asyncCb: string | null; timeout: number;
  actor: Actor | undefined; answers: PhonePersona["answers"]; leg: string; round: string; rep: boolean;
  created: Date; started: Date | null; ended: Date | null; seconds: number; by: string | null;
  price: string | null; priceAt: Date | null; tok: number; hops: number; hopT: number;
  party: Part | null; peer: Call | null; dialing: Dialing | null; onDocEnd: (() => Promise<void>) | null; bridged: boolean;
  recs: string[]; heard: boolean;
}
interface Conf { sid: string; name: string; parts: Map<string, Part>; started: boolean; ended: boolean }
interface Part {
  call: Call; conf: Conf; start: boolean; endOnExit: boolean; muted: boolean; hold: boolean; coach: string | null;
  waitUrl: string; cb: string; events: Set<string>; connected: boolean; waitTok: number; done: (status: string) => Promise<void>;
}
interface Rec {
  sid: string; call: string; status: "in-progress" | "completed" | "absent"; started: Date; seconds: number | null;
  cb: string | null; events: Set<string>; channels: number; source: string;
}
interface Num { sid: string; phone: string; voiceUrl: string; smsUrl: string; name: string; created: Date }
interface Msg { sid: string; to: string; from: string; body: string; status: string; created: Date }
interface State {
  n: number; account: string; calls: Map<string, Call>; confs: Map<string, Conf>; live: Map<string, Conf>;
  recs: Map<string, Rec>; nums: Map<string, Num>; msgs: Map<string, Msg>; tries: Map<string, number>;
  lastFrom: Map<string, string>;
}
interface Ctx { w: WorldPorts; s: State; acct: string; q: URLSearchParams; f: URLSearchParams }

export const RATE_TENTHS_OF_CENT = 140; // $0.0140 per started minute
const E164 = /^\+[1-9]\d{6,14}$/;
const API = /^\/(?:2010-04-01\/)?Accounts\/([^/]+)(\/.*)$/;
const VERSION = "2010-04-01";
const SIP: Record<string, string> = { completed: "200", busy: "486", "no-answer": "480", failed: "404", canceled: "487" };
const SPEECH: Record<PhonePersona["answers"], string> = {
  human: "Hello?",
  machine: "You have reached the voicemail of the person you are calling. Please leave a message after the tone.",
  screener: "Hi, this is a call screening service. Please state your name and why you are calling.",
  menu: "Thank you for calling. For sales, press 1. For support, press 2.",
  no_answer: "", busy: "", failed: "",
};

const states = new WeakMap<WorldPorts, State>();
function stateOf(w: WorldPorts): State {
  let s = states.get(w);
  if (!s) {
    s = { n: 0, account: `AC${"0".repeat(32)}`, calls: new Map(), confs: new Map(), live: new Map(), recs: new Map(),
      nums: new Map(), msgs: new Map(), tries: new Map(), lastFrom: new Map() };
    states.set(w, s);
  }
  return s;
}
const mint = (s: State, prefix: string): string => `${prefix}${(++s.n).toString(16).padStart(32, "0")}`;
const count = (s: State, key: string): number => { const n = s.tries.get(key) ?? 0; s.tries.set(key, n + 1); return n; };
const iso = (d: Date): string => d.toISOString();
const rfc = (d: Date | null): string | null => (d ? d.toUTCString().replace("GMT", "+0000") : null);
const words = (v: string | null | undefined): Set<string> => new Set((v ?? "").split(/\s+/).filter(Boolean));
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, code: number, message: string): Response =>
  json(status, { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status });
const notFound = (): Response => fail(404, 20404, "The requested resource was not found");
const notLive = (): Response => fail(400, 21220, "Call is not in-progress");
// The ledger never holds a URL's host, query or credentials (callback queries carry signed tokens) nor raw error text.
const where = (url: string): string => (URL.canParse(url) ? new URL(url).pathname : "invalid");
const why = (error: unknown): string => (error instanceof Error ? error.name : "error");
// Leg and round values come from URL query strings. The pinned app uses UUIDs, which are kept so ledger lines
// still correlate; anything else is replaced by a deterministic digest. Conference names are `dial:<round>`.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const safe = (v: string): string => (v === "" || UUID.test(v) ? v : `h:${createHash("sha256").update(v).digest("hex").slice(0, 12)}`);
const safeRoom = (name: string): string => (name.startsWith("dial:") ? `dial:${safe(name.slice(5))}` : safe(name));
const led = (w: WorldPorts, data: Meta): void => w.ledger({ kind: "provider", data: { host: "api.twilio.com", ...data } });
const at = (w: WorldPorts, seconds: number, fn: () => Promise<void> | void): void =>
  w.schedule(iso(new Date(w.now().getTime() + seconds * 1000)), fn);

// ---- TwiML ----

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (text: string): string => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITY[name] ?? "");
const TAG = /<(\/?)([A-Za-z]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

// The verbs inside <Response>, or null when the body is not TwiML.
function parse(xml: string): Node[] | null {
  const root: Node = { name: "#", attrs: {}, text: "", kids: [] };
  const stack = [root];
  for (const m of xml.replace(/<\?[\s\S]*?\?>/g, "").matchAll(TAG)) {
    const top = stack[stack.length - 1]!;
    if (m[5] !== undefined) { top.text += unescapeXml(m[5]); continue; }
    if (m[1] === "/") { if (stack.length > 1) stack.pop(); continue; }
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? "").matchAll(ATTR)) attrs[a[1]!] = unescapeXml(a[2] ?? a[3] ?? "");
    const node: Node = { name: m[2]!, attrs, text: "", kids: [] };
    top.kids.push(node);
    if (m[4] !== "/") stack.push(node);
  }
  const response = root.kids[0];
  return response?.name === "Response" ? response.kids : null;
}

const secs = (n: Node, key: string, otherwise: number): number => {
  const v = Number(n.attrs[key]);
  return Number.isFinite(v) && v >= 0 ? v : otherwise;
};
const resolve = (c: Call, url: string): string => new URL(url.trim(), c.base).toString();

// ---- Calls ----

const callForm = (w: WorldPorts, c: Call): Record<string, string> => ({
  CallSid: c.sid, AccountSid: stateOf(w).account, From: c.from, To: c.to, Called: c.to, Caller: c.from,
  Direction: c.dir, CallStatus: c.status, ApiVersion: VERSION,
});

// Fire-and-forget callback: late, duplicated or reordered by the seeded chaos. Never raises.
async function post(w: WorldPorts, url: string, form: Record<string, string>): Promise<void> {
  const chaos = w.scenario.chaos;
  const key = `${form.CallSid ?? form.ConferenceSid ?? form.MessageSid ?? ""}|${
    form.CallStatus ?? form.StatusCallbackEvent ?? form.AnsweredBy ?? form.RecordingStatus ?? form.MessageStatus ?? ""}`;
  const r = w.random(w.scenario.seed, "twilio.hook", key, count(stateOf(w), `hook:${key}`));
  const [reorder, delay, duplicate] = [r(), r(), r()];
  const wait = reorder < chaos.reorder ? delay * chaos.delayMaxS : 0;
  const send = async (): Promise<void> => {
    try { await w.hook({ url, form, signer: "twilio" }); } catch (error) { led(w, { op: "hook.error", path: where(url), error: why(error) }); }
  };
  if (wait > 0) at(w, wait, send); else await send();
  if (duplicate < chaos.duplicate) at(w, wait + 1, send);
}
const notify = (w: WorldPorts, c: Call, url: string, extra: Record<string, string>): Promise<void> =>
  post(w, url, { ...callForm(w, c), ...extra });

async function event(w: WorldPorts, c: Call, name: string): Promise<void> {
  if (c.statusCb && c.events.has(name)) await notify(w, c, c.statusCb, {});
}

interface Placing {
  to: string; from: string; dir: string; url: string; statusCb: string | null; events: Set<string>;
  detect: string | null; asyncCb: string | null; timeout: number; leg: string; round: string; rep?: boolean;
}
function place(w: WorldPorts, o: Placing): Call {
  const s = stateOf(w);
  const actor = o.to ? w.actorByAddress(o.to) : undefined;
  const c: Call = {
    sid: mint(s, "CA"), to: o.to, from: o.from, dir: o.dir, status: "queued", url: o.url, base: o.url, statusCb: o.statusCb,
    events: o.events, detect: o.detect, asyncCb: o.asyncCb, timeout: o.timeout, actor, answers: actor?.private.pickup.answers ?? "failed",
    leg: o.leg, round: o.round, rep: o.rep ?? false, created: w.now(), started: null, ended: null, seconds: 0, by: null,
    price: null, priceAt: null, tok: 0, hops: 0, hopT: 0, party: null, peer: null, dialing: null, onDocEnd: null, bridged: false, recs: [], heard: false,
  };
  s.calls.set(c.sid, c);
  if (o.dir === "outbound-api") s.lastFrom.set(c.to, c.from);
  at(w, 0.5, () => ring(w, c));
  return c;
}

async function ring(w: WorldPorts, c: Call): Promise<void> {
  if (c.status !== "queued") return;
  c.status = "ringing";
  await event(w, c, "ringing");
  const ringS = c.actor?.private.pickup.ringS ?? 1;
  if (c.answers === "failed") at(w, 1, () => finish(w, c, "failed"));
  else if (c.answers === "busy") at(w, Math.min(ringS, 3), () => finish(w, c, "busy"));
  else if (c.answers === "no_answer" || ringS >= c.timeout) at(w, c.timeout, () => finish(w, c, "no-answer"));
  else at(w, ringS, () => answer(w, c));
}

function detected(c: Call): string | null {
  if (c.detect === null) return null;
  if (c.answers === "machine") return c.detect === "Enable" ? "machine_start" : "machine_end_beep";
  return c.answers === "menu" ? "unknown" : "human";
}

async function answer(w: WorldPorts, c: Call): Promise<void> {
  if (c.status !== "ringing") return;
  c.status = "in-progress";
  c.started = w.now();
  c.by = detected(c);
  led(w, { op: "call.answer", sid: c.sid, to: c.to, leg: safe(c.leg), round: safe(c.round), answers: c.answers, by: c.by });
  await event(w, c, "answered");
  if (c.dir === "outbound-dial") {
    if (c.url === "") return bridge(w, c);
    c.onDocEnd = () => bridge(w, c);
  }
  const tok = c.tok;
  if (c.asyncCb !== null && c.by !== null) {
    const by = c.by;
    const cb = c.asyncCb;
    at(w, 3, async () => { if (!c.ended) await notify(w, c, cb, { AnsweredBy: by, MachineDetectionDuration: "3000" }); });
    return load(w, c, c.url, {}, tok);
  }
  if (c.by !== null) {
    const by = c.by;
    return at(w, 2, async () => { if (c.tok === tok && !c.ended) await load(w, c, c.url, { AnsweredBy: by }, tok); });
  }
  return load(w, c, c.url, {}, tok);
}

// Ask the application for TwiML. Twilio ends the call on any answer it cannot run.
async function fetchTwiml(w: WorldPorts, c: Call, url: string, extra: Record<string, string>, keep = true): Promise<Node[] | null> {
  let response: Response;
  try {
    response = await w.hook({ url, form: { ...callForm(w, c), ...extra }, signer: "twilio" });
  } catch (error) {
    led(w, { op: "twiml.error", sid: c.sid, path: where(url), error: why(error) });
    return null;
  }
  const nodes = response.ok ? parse(await response.text()) : null;
  if (nodes === null) led(w, { op: "twiml.error", sid: c.sid, path: where(url), status: response.status });
  else if (keep) c.base = url;
  return nodes;
}

async function load(w: WorldPorts, c: Call, url: string, extra: Record<string, string>, tok: number): Promise<void> {
  const t = w.now().getTime();
  if (t !== c.hopT) { c.hopT = t; c.hops = 0; }
  if (++c.hops > 200) return finish(w, c, "failed");
  const nodes = await fetchTwiml(w, c, url, extra);
  if (c.ended || c.tok !== tok) return;
  if (nodes === null) return finish(w, c, "completed");
  return exec(w, c, nodes, 0, ++c.tok);
}

async function exec(w: WorldPorts, c: Call, nodes: Node[], from: number, tok: number): Promise<void> {
  const next = (i: number, seconds: number): void =>
    at(w, seconds, async () => { if (c.tok === tok && !c.ended) await exec(w, c, nodes, i + 1, tok); });
  for (let i = from; i < nodes.length; i++) {
    if (c.tok !== tok || c.ended) return;
    const n = nodes[i]!;
    if (n.name === "Pause") return next(i, secs(n, "length", 1));
    if (n.name === "Say") return next(i, 2);
    if (n.name === "Play") return next(i, n.attrs.digits ? 0.5 : 2);
    if (n.name === "Hangup") return finish(w, c, "completed");
    if (n.name === "Reject") return finish(w, c, "busy");
    if (n.name === "Redirect") return load(w, c, resolve(c, n.text), {}, tok);
    if (n.name === "Gather") return gather(w, c, nodes, i, tok);
    if (n.name === "Record") return record(w, c, nodes, i, tok);
    if (n.name === "Dial") return dial(w, c, { nodes, i, tok });
  }
  return c.onDocEnd ? c.onDocEnd() : finish(w, c, "completed");
}

async function gather(w: WorldPorts, c: Call, nodes: Node[], i: number, tok: number): Promise<void> {
  const n = nodes[i]!;
  const speech = (n.attrs.input ?? "dtmf").includes("speech");
  const heard = speech ? SPEECH[c.answers] : c.answers === "human" ? "1" : "";
  at(w, 3, async () => {
    if (c.tok !== tok || c.ended) return;
    if (heard === "") return exec(w, c, nodes, i + 1, tok);
    if (speech && n.attrs.partialResultCallback) {
      await notify(w, c, resolve(c, n.attrs.partialResultCallback), { UnstableSpeechResult: heard, StableSpeechResult: "" });
    }
    const answered: Record<string, string> = speech ? { SpeechResult: heard, Confidence: "0.9" } : { Digits: heard };
    const next = await fetchTwiml(w, c, n.attrs.action ? resolve(c, n.attrs.action) : c.base, answered);
    if (c.ended || c.tok !== tok) return;
    return next === null ? finish(w, c, "completed") : exec(w, c, next, 0, ++c.tok);
  });
}

async function record(w: WorldPorts, c: Call, nodes: Node[], i: number, tok: number): Promise<void> {
  const n = nodes[i]!;
  const s = stateOf(w);
  const seconds = Math.min(secs(n, "maxLength", 120), 10);
  const rec = openRecording(w, s, c, "RecordVerb", n.attrs.recordingStatusCallback ? resolve(c, n.attrs.recordingStatusCallback) : null, "completed");
  at(w, seconds, async () => {
    if (c.tok !== tok || c.ended) return;
    await closeRecording(w, rec, seconds);
    const shown = { RecordingSid: rec.sid, RecordingUrl: `https://api.twilio.com/${VERSION}/Accounts/${s.account}/Recordings/${rec.sid}`, RecordingDuration: String(seconds) };
    if (!n.attrs.action) return exec(w, c, nodes, i + 1, tok);
    const next = await fetchTwiml(w, c, resolve(c, n.attrs.action), shown);
    if (c.ended || c.tok !== tok) return;
    return next === null ? finish(w, c, "completed") : exec(w, c, next, 0, ++c.tok);
  });
}

// ---- Dial, conferences and bridged legs ----

async function dial(w: WorldPorts, c: Call, d: Dialing): Promise<void> {
  const node = d.nodes[d.i]!;
  c.dialing = d;
  const conference = node.kids.find((k) => k.name === "Conference");
  const number = node.kids.find((k) => k.name === "Number");
  if (conference) return join(w, c, d, conference);
  if (number) {
    const child = place(w, { to: number.text.trim(), from: node.attrs.callerId ?? c.to, dir: "outbound-dial", url: number.attrs.url ? resolve(c, number.attrs.url) : "",
      statusCb: number.attrs.statusCallback ? resolve(c, number.attrs.statusCallback) : null, events: words(number.attrs.statusCallbackEvent),
      detect: null, asyncCb: null, timeout: secs(node, "timeout", 30), leg: c.leg, round: c.round });
    child.peer = c;
    c.peer = child;
    return;
  }
  // Client and Sip targets have no registered endpoint in the stand-in: nobody picks up.
  at(w, secs(node, "timeout", 30), async () => { if (c.tok === d.tok) await afterDial(w, c, d, "no-answer"); });
}

async function afterDial(w: WorldPorts, c: Call, d: Dialing, status: string): Promise<void> {
  if (c.tok !== d.tok || c.ended) return;
  const action = d.nodes[d.i]!.attrs.action;
  if (!action) return exec(w, c, d.nodes, d.i + 1, d.tok);
  const next = await fetchTwiml(w, c, resolve(c, action), { DialCallStatus: status });
  if (c.ended || c.tok !== d.tok) return;
  return next === null ? finish(w, c, "completed") : exec(w, c, next, 0, ++c.tok);
}

async function bridge(w: WorldPorts, child: Call): Promise<void> {
  const parent = child.peer;
  if (!parent || parent.ended) return finish(w, child, "completed");
  parent.bridged = child.bridged = true;
  led(w, { op: "bridge", via: "number", sids: [parent.sid, child.sid], round: safe(child.round) });
  hangupLater(w, child);
  heard(w, parent);
}

// A human the world's actor now talks to: one stimulus per outbound call, never for rep, machine, inbound or forwarded-child legs.
function heard(w: WorldPorts, c: Call): void {
  if (c.heard || !c.actor || c.rep || c.dir !== "outbound-api" || c.answers !== "human") return;
  c.heard = true;
  w.stimulus({ at: iso(w.now()), actorId: c.actor.id, channel: "call", kind: "call_connected", thread: `call:${c.actor.id}`,
    body: "The agency's call connected to you.", meta: { to: c.from, call: c.sid, round: safe(c.round) } });
}

function hangupLater(w: WorldPorts, c: Call): void {
  if (!c.actor || c.rep) return;
  const n = count(stateOf(w), `talk:${c.actor.id}`);
  const seconds = 20 + Math.floor(w.random(w.scenario.seed, "twilio.talk", c.actor.id, n)() * 100);
  at(w, seconds, async () => { if (c.bridged) await finish(w, c, "completed"); });
}

async function join(w: WorldPorts, c: Call, d: Dialing, node: Node): Promise<void> {
  const s = stateOf(w);
  const name = node.text.trim();
  let conf = s.live.get(name);
  if (!conf || conf.ended) {
    conf = { sid: mint(s, "CF"), name, parts: new Map(), started: false, ended: false };
    s.live.set(name, conf);
    s.confs.set(conf.sid, conf);
  }
  const p: Part = {
    call: c, conf, start: (node.attrs.startConferenceOnEnter ?? "true") !== "false", endOnExit: node.attrs.endConferenceOnExit === "true",
    muted: node.attrs.muted === "true", hold: false, coach: node.attrs.coach ?? null, waitUrl: node.attrs.waitUrl ? resolve(c, node.attrs.waitUrl) : "",
    cb: node.attrs.statusCallback ? resolve(c, node.attrs.statusCallback) : "", events: words(node.attrs.statusCallbackEvent),
    connected: false, waitTok: 0, done: (status) => afterDial(w, c, d, status),
  };
  conf.parts.set(c.sid, p);
  c.party = p;
  led(w, { op: "conf.join", sid: c.sid, conference: conf.sid, name: safeRoom(name), round: safe(c.round), rep: c.rep });
  if (p.cb && p.events.has("join")) {
    await post(w, p.cb, { StatusCallbackEvent: "participant-join", ConferenceSid: conf.sid, FriendlyName: name, CallSid: c.sid,
      AccountSid: s.account, Timestamp: rfc(w.now())! });
  }
  if (c.party !== p) return;
  if (p.start && !conf.started) {
    conf.started = true;
    for (const q of conf.parts.values()) q.connected = true;
  } else if (conf.started) {
    p.connected = true;
  } else {
    if (p.waitUrl) await waiting(w, p, p.waitUrl, ++p.waitTok);
    // A human who gets no rep within the patience window hangs up.
    if (c.actor && !c.rep) at(w, 30, async () => { if (!p.connected && c.party === p) await finish(w, c, "completed"); });
  }
  const talkers = [...conf.parts.values()].filter((q) => q.connected && q.coach === null);
  if (talkers.length >= 2) {
    led(w, { op: "bridge", via: "conference", conference: conf.sid, sids: talkers.map((q) => q.call.sid), round: safe(c.round) });
    for (const q of talkers) if (!q.call.bridged) { q.call.bridged = true; hangupLater(w, q.call); heard(w, q.call); }
  }
}

// Hold music: fetch the wait TwiML, wait out its Pause/Play, fetch again, until the participant is connected.
async function waiting(w: WorldPorts, p: Part, url: string, wt: number): Promise<void> {
  if (p.waitTok !== wt || p.connected || p.call.ended) return;
  const nodes = await fetchTwiml(w, p.call, url, {}, false);
  if (nodes === null || p.waitTok !== wt || p.connected || p.call.ended) return;
  let seconds = 0;
  let again = url;
  for (const n of nodes) {
    if (n.name === "Pause") seconds += secs(n, "length", 1);
    else if (n.name === "Play" || n.name === "Say") seconds += 2;
    else if (n.name === "Redirect") again = resolve(p.call, n.text);
  }
  at(w, seconds > 0 ? seconds : 5, () => waiting(w, p, again, wt));
}

async function leave(w: WorldPorts, c: Call): Promise<void> {
  const p = c.party;
  if (!p) return;
  c.party = null;
  p.conf.parts.delete(c.sid);
  if (p.cb && p.events.has("leave")) {
    await post(w, p.cb, { StatusCallbackEvent: "participant-leave", ConferenceSid: p.conf.sid, FriendlyName: p.conf.name, CallSid: c.sid });
  }
  if (p.endOnExit && !p.conf.ended) await endConference(w, p.conf);
  else if (p.conf.parts.size === 0) closeConference(w, p.conf);
}

function closeConference(w: WorldPorts, conf: Conf): void {
  conf.ended = true;
  const s = stateOf(w);
  if (s.live.get(conf.name) === conf) s.live.delete(conf.name);
  led(w, { op: "conf.end", conference: conf.sid, name: safeRoom(conf.name) });
}

async function endConference(w: WorldPorts, conf: Conf): Promise<void> {
  closeConference(w, conf);
  for (const p of [...conf.parts.values()]) {
    conf.parts.delete(p.call.sid);
    p.call.party = null;
    p.connected = false;
    await p.done("completed");
  }
}

async function finish(w: WorldPorts, c: Call, status: Status): Promise<void> {
  if (c.ended) return;
  c.ended = w.now();
  c.status = status;
  c.tok++;
  c.seconds = c.started ? Math.round((c.ended.getTime() - c.started.getTime()) / 1000) : 0;
  if (status === "completed" && c.seconds > 0) {
    const n = Math.ceil(c.seconds / 60) * RATE_TENTHS_OF_CENT;
    c.price = `-${Math.floor(n / 10000)}.${String(n % 10000).padStart(4, "0")}`;
    const lag = w.random(w.scenario.seed, "twilio.price", c.to, count(stateOf(w), `price:${c.to}`))();
    c.priceAt = new Date(c.ended.getTime() + (30 + lag * 90) * 1000);
  }
  led(w, { op: "call.end", sid: c.sid, to: c.to, from: c.from, dir: c.dir, status, seconds: c.seconds, answered: c.started !== null,
    by: c.by, answers: c.answers, bridged: c.bridged, price: c.price, priceAt: c.priceAt ? iso(c.priceAt) : null, leg: safe(c.leg), round: safe(c.round), rep: c.rep,
    known: c.actor !== undefined });
  const peer = c.peer;
  c.peer = null;
  for (const sid of c.recs) { const rec = stateOf(w).recs.get(sid); if (rec?.status === "in-progress") await closeRecording(w, rec, c.seconds); }
  await leave(w, c);
  if (peer) {
    peer.peer = null;
    if (c.dir === "outbound-dial") { if (peer.dialing) await afterDial(w, peer, peer.dialing, status); }
    else await finish(w, peer, "completed");
  }
  if (c.statusCb && c.events.has("completed")) {
    await notify(w, c, c.statusCb, { CallDuration: String(c.seconds), Duration: String(Math.ceil(c.seconds / 60)), SipResponseCode: SIP[status] ?? "" });
  }
}

// ---- Recordings ----

function openRecording(w: WorldPorts, s: State, c: Call, source: string, cb: string | null, events: string): Rec {
  const rec: Rec = { sid: mint(s, "RE"), call: c.sid, status: "in-progress", started: w.now(), seconds: null, cb, events: words(events), channels: 1, source };
  s.recs.set(rec.sid, rec);
  c.recs.push(rec.sid);
  return rec;
}

async function closeRecording(w: WorldPorts, rec: Rec, seconds: number): Promise<void> {
  if (rec.status !== "in-progress") return;
  rec.status = "completed";
  rec.seconds = seconds;
  led(w, { op: "recording.complete", sid: rec.sid, call: rec.call, seconds });
  if (rec.cb && rec.events.has("completed")) {
    const account = stateOf(w).account;
    await post(w, rec.cb, { CallSid: rec.call, AccountSid: account, RecordingSid: rec.sid, RecordingStatus: "completed",
      RecordingDuration: String(seconds), RecordingUrl: `https://api.twilio.com/${VERSION}/Accounts/${account}/Recordings/${rec.sid}` });
  }
}

const recJson = (s: State, r: Rec) => ({
  sid: r.sid, account_sid: s.account, call_sid: r.call, status: r.status, channels: r.channels, source: r.source,
  duration: r.seconds === null ? null : String(r.seconds), start_time: rfc(r.started), date_created: rfc(r.started),
  uri: `/${VERSION}/Accounts/${s.account}/Recordings/${r.sid}.json`,
});

// ---- Resource JSON ----

function callJson(x: Ctx, c: Call) {
  const priced = c.price !== null && c.priceAt !== null && x.w.now() >= c.priceAt;
  return {
    sid: c.sid, account_sid: x.s.account, status: c.status, direction: c.dir, from: c.from, to: c.to,
    date_created: rfc(c.created), date_updated: rfc(c.ended ?? c.started ?? c.created), start_time: rfc(c.started), end_time: rfc(c.ended),
    duration: c.ended ? String(c.seconds) : null, price: priced ? c.price : null, price_unit: priced ? "USD" : null,
    answered_by: c.by, uri: `/${VERSION}/Accounts/${x.s.account}/Calls/${c.sid}.json`,
  };
}

const partJson = (s: State, p: Part) => ({
  account_sid: s.account, conference_sid: p.conf.sid, call_sid: p.call.sid, muted: p.muted, hold: p.hold, coaching: p.coach !== null,
  call_sid_to_coach: p.coach, status: p.connected ? "connected" : "queued", end_conference_on_exit: p.endOnExit, start_conference_on_enter: p.start,
});

// ---- Handlers ----

type Handler = (x: Ctx, m: string[]) => Promise<Response> | Response;

async function create(x: Ctx): Promise<Response> {
  const { w, s, f } = x;
  const to = f.get("To") ?? "";
  const from = f.get("From") ?? "";
  const url = f.get("Url") ?? "";
  if (to.startsWith("client:")) {
    // The rep's browser leg, as the pinned Voice SDK would place it: From/To client:<rep>, plus the round it joins.
    const [workspace, round] = [f.get("workspace"), f.get("round")];
    if (!workspace || !round) return fail(400, 21205, "workspace and round are required for a client leg");
    const sid = await repJoin(w, { workspace, round, rep: to.slice("client:".length) });
    return json(201, callJson(x, s.calls.get(sid)!));
  }
  if (!E164.test(to)) return fail(400, 21211, `The 'To' number ${to} is not a valid phone number.`);
  if (!E164.test(from)) return fail(400, 21212, `The 'From' number ${from} is not a valid phone number.`);
  if (!URL.canParse(url)) return fail(400, 21205, "Url is not a valid URL.");
  const q = new URL(url).searchParams;
  const leg = q.get("call") ?? `${from}>${to}`;
  const attempt = count(s, `create:${leg}`);
  const r = w.random(w.scenario.seed, "twilio.create", leg, attempt);
  const [limited, unavailable, placed, slow] = [r(), r(), r(), r()];
  const chaos = w.scenario.chaos;
  const base = { op: "call.create", to, from, leg: safe(leg), round: safe(q.get("round") ?? ""), attempt, known: w.actorByAddress(to) !== undefined };
  if (limited < chaos.rate429) {
    led(w, { ...base, sid: null, status: 429, placed: false });
    return fail(429, 20429, "Too Many Requests");
  }
  const down = unavailable < chaos.hook503;
  const call = down && placed >= 0.5 ? null : place(w, {
    to, from, dir: "outbound-api", url, statusCb: f.get("StatusCallback"), events: words(f.get("StatusCallbackEvent") || "completed"),
    detect: f.get("MachineDetection"), asyncCb: f.get("AsyncAmd") === "true" ? f.get("AsyncAmdStatusCallback") : null,
    timeout: Number(f.get("Timeout") ?? 60) || 60, leg, round: q.get("round") ?? "" });
  if (down) {
    led(w, { ...base, sid: call?.sid ?? null, status: 503, placed: call !== null });
    return fail(503, 20503, "Service Unavailable");
  }
  const ambiguous = slow < chaos.ambiguousCreate;
  led(w, { ...base, sid: call!.sid, status: 201, placed: true, ambiguous });
  // The call is placed but the answer is slower than the caller will wait.
  if (ambiguous) await new Promise((done) => setTimeout(done, Number(process.env.DW_TWILIO_AMBIGUOUS_MS ?? 2500)));
  return json(201, callJson(x, call!));
}

function list(x: Ctx): Response {
  const { to, from, status } = Object.fromEntries(["To", "From", "Status"].map((k) => [k.toLowerCase(), x.q.get(k)]));
  const size = Math.min(Math.max(Number(x.q.get("PageSize") ?? 50) || 50, 1), 1000);
  const page = Math.max(Number(x.q.get("Page") ?? 0) || 0, 0);
  const all = [...x.s.calls.values()].filter((c) => (!to || c.to === to) && (!from || c.from === from) && (!status || c.status === status)).reverse();
  const rest = all.length > (page + 1) * size;
  const next = new URLSearchParams(x.q);
  next.set("Page", String(page + 1));
  next.set("PageSize", String(size));
  return json(200, { calls: all.slice(page * size, (page + 1) * size).map((c) => callJson(x, c)), page, page_size: size,
    next_page_uri: rest ? `/${VERSION}/Accounts/${x.acct}/Calls.json?${next}` : null });
}

async function updateCall(x: Ctx, m: string[]): Promise<Response> {
  const { w, f } = x;
  const c = x.s.calls.get(m[1]!);
  if (!c) return notFound();
  const wanted = f.get("Status");
  const twiml = f.get("Twiml");
  const url = f.get("Url");
  led(w, { op: "call.update", sid: c.sid, status: wanted, twiml: twiml !== null, path: url === null ? null : where(url), was: c.status });
  if (wanted) {
    if (wanted !== "completed" && wanted !== "canceled") return fail(400, 21201, "Invalid Status value");
    if (c.ended) return wanted === "completed" ? json(200, callJson(x, c)) : notLive();
    if (wanted === "canceled" && c.status === "in-progress") return notLive();
    await finish(w, c, c.status === "in-progress" ? "completed" : "canceled");
    return json(200, callJson(x, c));
  }
  if (twiml === null && url === null) return json(200, callJson(x, c));
  const nodes = twiml === null ? null : parse(twiml);
  if (twiml !== null && nodes === null) return fail(400, 12100, "Document parse failure");
  if (c.ended || c.status !== "in-progress") return notLive();
  await leave(w, c);
  const tok = ++c.tok;
  at(w, 0.1, async () => {
    if (c.ended || c.tok !== tok) return;
    if (nodes) await exec(w, c, nodes, 0, ++c.tok);
    else await load(w, c, resolve(c, url!), {}, tok);
  });
  return json(200, callJson(x, c));
}

function participant(x: Ctx, m: string[]): Response {
  const conf = x.s.confs.get(m[1]!);
  const p = conf?.parts.get(m[2]!);
  if (!conf || !p) return notFound();
  const { w, f } = x;
  if (x.f.size > 0) {
    if (f.has("Muted")) p.muted = f.get("Muted") === "true";
    if (f.has("Hold")) p.hold = f.get("Hold") === "true";
    if (f.has("Coaching")) p.coach = f.get("Coaching") === "true" ? (f.get("CallSidToCoach") ?? p.coach) : null;
    const announce = f.get("AnnounceUrl");
    if (announce) led(w, { op: "conf.announce", conference: conf.sid, sid: p.call.sid, path: where(announce) });
  }
  return json(200, partJson(x.s, p));
}

function startRecording(x: Ctx, m: string[]): Response {
  const c = x.s.calls.get(m[1]!);
  if (!c) return notFound();
  if (c.status !== "in-progress") return notLive();
  const rec = openRecording(x.w, x.s, c, "StartCallRecordingAPI", x.f.get("RecordingStatusCallback"), x.f.get("RecordingStatusCallbackEvent") || "completed");
  rec.channels = x.f.get("RecordingChannels") === "dual" ? 2 : 1;
  led(x.w, { op: "recording.start", sid: rec.sid, call: c.sid });
  if (rec.cb && rec.events.has("in-progress")) {
    void post(x.w, rec.cb, { CallSid: c.sid, AccountSid: x.s.account, RecordingSid: rec.sid, RecordingStatus: "in-progress" });
  }
  return json(201, recJson(x.s, rec));
}

async function deleteRecording(x: Ctx, m: string[]): Promise<Response> {
  const rec = x.s.recs.get(m[1]!);
  if (!rec) return notFound();
  x.s.recs.delete(rec.sid);
  led(x.w, { op: "recording.delete", sid: rec.sid, call: rec.call });
  return new Response(null, { status: 204 });
}

function available(x: Ctx, m: string[]): Response {
  const area = x.q.get("AreaCode") ?? "";
  const taken = new Set([...x.s.nums.values()].map((n) => n.phone));
  if (m[1] !== "US" && m[1] !== "CA") return json(200, { available_phone_numbers: [] });
  let phone = "";
  do phone = `+1${area}999${String(count(x.s, `number:${area}`) % 10000).padStart(4, "0")}`; while (taken.has(phone) || x.w.actorByAddress(phone));
  return json(200, { available_phone_numbers: [{ phone_number: phone, friendly_name: phone }] });
}

const numJson = (s: State, n: Num) => ({
  sid: n.sid, account_sid: s.account, phone_number: n.phone, friendly_name: n.name, voice_url: n.voiceUrl, voice_method: "POST",
  sms_url: n.smsUrl, sms_method: "POST", capabilities: { voice: true, sms: true, mms: false }, date_created: rfc(n.created),
});

function buyNumber(x: Ctx): Response {
  const phone = x.f.get("PhoneNumber") ?? "";
  if (!E164.test(phone)) return fail(400, 21452, "Invalid phone number");
  if ([...x.s.nums.values()].some((n) => n.phone === phone) || x.w.actorByAddress(phone)) return fail(400, 21422, "Phone number is not available");
  const n: Num = { sid: mint(x.s, "PN"), phone, voiceUrl: x.f.get("VoiceUrl") ?? "", smsUrl: x.f.get("SmsUrl") ?? "", name: x.f.get("FriendlyName") ?? phone, created: x.w.now() };
  x.s.nums.set(n.sid, n);
  led(x.w, { op: "number.buy", sid: n.sid, phone });
  return json(201, numJson(x.s, n));
}

function editNumber(x: Ctx, m: string[]): Response {
  const n = x.s.nums.get(m[1]!);
  if (!n) return notFound();
  n.voiceUrl = x.f.get("VoiceUrl") ?? n.voiceUrl;
  n.smsUrl = x.f.get("SmsUrl") ?? n.smsUrl;
  n.name = x.f.get("FriendlyName") ?? n.name;
  return json(200, numJson(x.s, n));
}

function sendMessage(x: Ctx): Response {
  const { w, s, f } = x;
  const to = f.get("To") ?? "";
  const from = f.get("From") ?? "";
  if (!E164.test(to)) return fail(400, 21211, `The 'To' number ${to} is not a valid phone number.`);
  const actor = w.actorByAddress(to);
  if (actor?.private.optedOut) return fail(400, 21610, "Attempt to send to unsubscribed recipient");
  const m: Msg = { sid: mint(s, "SM"), to, from, body: f.get("Body") ?? "", status: "queued", created: w.now() };
  s.msgs.set(m.sid, m);
  s.lastFrom.set(to, from);
  led(w, { op: "sms.send", sid: m.sid, to, from, known: actor !== undefined });
  const cb = f.get("StatusCallback");
  const step = (status: string, seconds: number, extra: Record<string, string> = {}, then?: () => void): void =>
    at(w, seconds, async () => {
      m.status = status;
      if (cb) await post(w, cb, { MessageSid: m.sid, SmsSid: m.sid, AccountSid: s.account, From: from, To: to, MessageStatus: status, SmsStatus: status, ...extra });
      then?.();
    });
  step("sent", 1);
  // The person has the text: the world's actor reads it, once, only after Twilio reports it delivered.
  if (actor) step("delivered", 3, {}, () => w.stimulus({ at: iso(w.now()), actorId: actor.id, channel: "sms", kind: "sms_delivered",
    thread: `sms:${actor.id}`, body: m.body, meta: { to: from, message: m.sid } }));
  else step("undelivered", 3, { ErrorCode: "30003" });
  return json(201, msgJson(s, m));
}

const msgJson = (s: State, m: Msg) => ({
  sid: m.sid, account_sid: s.account, to: m.to, from: m.from, body: m.body, status: m.status, direction: "outbound-api",
  date_created: rfc(m.created), uri: `/${VERSION}/Accounts/${s.account}/Messages/${m.sid}.json`,
});

const table: [string, RegExp, Handler][] = [
  ["POST", /^\/Calls\.json$/, create],
  ["GET", /^\/Calls\.json$/, list],
  ["GET", /^\/Calls\/(CA[0-9a-f]{32})\.json$/, (x, m) => { const c = x.s.calls.get(m[1]!); return c ? json(200, callJson(x, c)) : notFound(); }],
  ["POST", /^\/Calls\/(CA[0-9a-f]{32})\.json$/, updateCall],
  ["POST", /^\/Calls\/(CA[0-9a-f]{32})\/Recordings\.json$/, startRecording],
  ["GET", /^\/Calls\/(CA[0-9a-f]{32})\/Recordings\.json$/, (x, m) =>
    x.s.calls.has(m[1]!) ? json(200, { recordings: [...x.s.recs.values()].filter((r) => r.call === m[1]).map((r) => recJson(x.s, r)) }) : notFound()],
  ["GET", /^\/Conferences\/(CF[0-9a-f]{32})\.json$/, (x, m) => {
    const conf = x.s.confs.get(m[1]!);
    return conf ? json(200, { sid: conf.sid, friendly_name: conf.name, status: conf.ended ? "completed" : "in-progress", account_sid: x.s.account }) : notFound();
  }],
  ["GET", /^\/Conferences\/(CF[0-9a-f]{32})\/Participants\/(CA[0-9a-f]{32})\.json$/, participant],
  ["POST", /^\/Conferences\/(CF[0-9a-f]{32})\/Participants\/(CA[0-9a-f]{32})\.json$/, participant],
  ["GET", /^\/Recordings\/(RE[0-9a-f]{32})\.json$/, (x, m) => { const r = x.s.recs.get(m[1]!); return r ? json(200, recJson(x.s, r)) : notFound(); }],
  ["GET", /^\/Recordings\/(RE[0-9a-f]{32})\.(?:mp3|wav)$/, (x, m) =>
    x.s.recs.has(m[1]!) ? new Response(new Uint8Array(16), { headers: { "content-type": "audio/mpeg" } }) : notFound()],
  ["DELETE", /^\/Recordings\/(RE[0-9a-f]{32})\.json$/, deleteRecording],
  ["GET", /^\/AvailablePhoneNumbers\/([A-Z]{2})\/Local\.json$/, available],
  ["POST", /^\/IncomingPhoneNumbers\.json$/, buyNumber],
  ["GET", /^\/IncomingPhoneNumbers\.json$/, (x) => {
    const phone = x.q.get("PhoneNumber");
    return json(200, { incoming_phone_numbers: [...x.s.nums.values()].filter((n) => !phone || n.phone === phone).map((n) => numJson(x.s, n)), next_page_uri: null });
  }],
  ["GET", /^\/IncomingPhoneNumbers\/(PN[0-9a-f]{32})\.json$/, (x, m) => { const n = x.s.nums.get(m[1]!); return n ? json(200, numJson(x.s, n)) : notFound(); }],
  ["POST", /^\/IncomingPhoneNumbers\/(PN[0-9a-f]{32})\.json$/, editNumber],
  ["DELETE", /^\/IncomingPhoneNumbers\/(PN[0-9a-f]{32})\.json$/, (x, m) => {
    if (!x.s.nums.delete(m[1]!)) return notFound();
    led(x.w, { op: "number.release", sid: m[1]! });
    return new Response(null, { status: 204 });
  }],
  ["POST", /^\/Messages\.json$/, sendMessage],
  ["GET", /^\/Messages\.json$/, (x) => {
    const [to, from] = [x.q.get("To"), x.q.get("From")];
    return json(200, { messages: [...x.s.msgs.values()].filter((m) => (!to || m.to === to) && (!from || m.from === from)).map((m) => msgJson(x.s, m)), next_page_uri: null });
  }],
  ["GET", /^\/Messages\/(SM[0-9a-f]{32})\.json$/, (x, m) => { const msg = x.s.msgs.get(m[1]!); return msg ? json(200, msgJson(x.s, msg)) : notFound(); }],
];

export const twilio: Provider = async (asked, host, w) => {
  const url = new URL(asked.url);
  if (host === "pricing.twilio.com" && url.pathname.startsWith("/v1/PhoneNumbers/Countries/")) {
    return json(200, { country: url.pathname.split("/").pop(), price_unit: "USD",
      phone_number_prices: [{ number_type: "local", base_price: "1.00", current_price: "1.15" }] });
  }
  const m = host === "api.twilio.com" ? API.exec(url.pathname) : null;
  const route = m && table.find(([method, pattern]) => method === asked.method && pattern.test(m[2]!));
  if (!m || !route) {
    led(w, { op: "unimplemented", host, method: asked.method, path: url.pathname });
    return fail(404, 20404, `${host} ${asked.method} ${url.pathname} is not served by the stand-in`);
  }
  const s = stateOf(w);
  s.account = m[1]!;
  const form = asked.method === "POST" ? new URLSearchParams(await asked.text()) : new URLSearchParams();
  return route[2]({ w, s, acct: m[1]!, q: url.searchParams, f: form }, route[1].exec(m[2]!) ?? []);
};

// ---- Driving the stand-in from the world ----

/** The rep's browser leg: the stand-in posts the voice hook as `client:<rep>` and follows the TwiML into the conference. */
export async function repJoin(w: WorldPorts, input: { workspace: string; round: string; rep: string }): Promise<string> {
  const c = place(w, { to: `client:${input.rep}`, from: `client:${input.rep}`, dir: "inbound", url: `${w.config.publicUrl}/hooks/twilio/voice`, statusCb: null,
    events: new Set(), detect: null, asyncCb: null, timeout: 60, leg: "", round: input.round, rep: true });
  c.status = "in-progress";
  c.started = w.now();
  await load(w, c, c.url, { workspace: input.workspace, round: input.round }, c.tok);
  return c.sid;
}

/** The rep hangs up. */
export async function repHangup(w: WorldPorts, sid: string): Promise<void> {
  const c = stateOf(w).calls.get(sid);
  if (c) await finish(w, c, "completed");
}

export const deliverTwilio: Deliver = async (reaction, w) => {
  const actor = w.actor(reaction.actorId);
  if (!actor) throw new Error(`unknown actor ${reaction.actorId}`);
  if (reaction.channel !== "sms" && reaction.channel !== "call") throw new Error(`twilio cannot deliver a ${reaction.channel} reaction`);
  if (reaction.intent === "ignore") return;
  const s = stateOf(w);
  const ours = typeof reaction.meta.to === "string" ? reaction.meta.to : s.lastFrom.get(actor.phone);
  if (!ours) throw new Error(`no Twilio number has contacted ${actor.phone}`);
  const sms = reaction.channel === "sms";
  const stop = reaction.intent === "stop";
  led(w, { op: sms ? "sms.inbound" : "call.inbound", from: actor.phone, to: ours, intent: reaction.intent, actor: actor.id });
  if (sms) {
    const sid = mint(s, "SM");
    await w.hook({ url: `${w.config.publicUrl}/hooks/twilio/text`, signer: "twilio", form: {
      MessageSid: sid, SmsSid: sid, AccountSid: s.account, From: actor.phone, To: ours, Body: stop ? "STOP" : reaction.body, NumMedia: "0",
      MessageStatus: "received", SmsStatus: "received", ApiVersion: VERSION, ...(stop ? { OptOutType: "STOP" } : {}) } });
    return;
  }
  const c = place(w, { to: ours, from: actor.phone, dir: "inbound", url: `${w.config.publicUrl}/hooks/twilio/voice`, statusCb: null,
    events: new Set(), detect: null, asyncCb: null, timeout: 60, leg: "", round: "" });
  c.status = "in-progress";
  c.started = w.now();
  c.by = null;
  await load(w, c, c.url, { CallStatus: "ringing" }, c.tok);
};
