import type {
  Actor, Company, Decide, Id, Intent, Json, Meta, Outcome, Random, Reaction, Scenario, Stimulus, WorldPorts,
} from "../contract.ts";
import { randomFor } from "../scenario/generate.ts";

// Actor state machines. The private sheet decides what is permitted; words and
// timing come from a PRNG keyed (seed, actorId, stimulus.seq). Stimulus kinds
// "lead" and "start_date" are world time events (channel email / web, meta.world);
// every other stimulus is Drip contact. The topic of a Drip stimulus comes from
// its kind, or from its body when the kind is only a channel name.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export type Agreed = { key: string; what: Outcome; actorIds: Id[]; facts: Meta };
type Topic = "lead" | "meeting" | "req" | "terms" | "submittal" | "interview" | "offer" | "start" | "invoice" | "chat";

const TOPICS: [Topic, RegExp][] = [
  ["terms", /\b(terms|fees?|agreements?|contracts?)\b/i],
  ["offer", /\boffers?\b/i],
  ["interview", /\binterviews?\b/i],
  ["submittal", /\b(submit\w*|shortlist\w*|resumes?|cvs?)\b/i],
  ["invoice", /\binvoices?\b/i],
  ["meeting", /\b(meet\w*|calls?|calendar|schedul\w+|book\w*|intro|slots?)\b/i],
  ["req", /\b(roles?|openings?|reqs?|requisitions?|jobs?|positions?|hiring|vacanc\w+)\b/i],
];
const GENERIC = new Set(["email", "sms", "call", "message", "web", "link", "outreach", "reply", "followup"]);
const YES: Record<Topic, Intent> = {
  lead: "reply", meeting: "book", req: "share_req", terms: "sign_terms", submittal: "interview",
  interview: "interview", offer: "offer_accept", start: "start", invoice: "reply", chat: "reply",
};
const NO: Partial<Record<Topic, Intent>> = {
  meeting: "decline", req: "decline", terms: "decline", submittal: "decline", interview: "decline", offer: "offer_decline",
};
const WHAT: Partial<Record<Intent, Outcome>> = {
  book: "meeting", sign_terms: "terms", share_req: "req", interview: "interview", offer_accept: "offer", start: "start",
};
// Reply delay in minutes [min, max] by channel.
const DELAY: Record<string, [number, number]> = { email: [10, 480], sms: [1, 30], call: [0.1, 1], web: [0, 0], link: [0, 0] };

interface State {
  scenario: Scenario;
  seen: Set<number>; // contact stimulus seqs
  answered: number; // highest stimulus seq the actor engaged with
  agreed: Set<string>;
  accepted: Meta | null;
}
// State belongs to the actor object, so it lasts exactly as long as the run that owns the actor.
const states = new WeakMap<Actor, State>();

function stateOf(actor: Actor, scenario?: Scenario): State {
  let state = states.get(actor);
  if (!state) {
    if (!scenario) throw new Error("decide needs permitted() called first");
    state = { scenario, seen: new Set(), answered: 0, agreed: new Set(), accepted: null };
    states.set(actor, state);
  }
  if (scenario) state.scenario = scenario;
  return state;
}

export const contact = (s: Stimulus): boolean =>
  ["email", "sms", "call"].includes(s.channel) && s.kind !== "lead" && s.kind !== "start_date";

const text = (v: Json | undefined): string | undefined => (typeof v === "string" ? v : undefined);
const list = (v: Json | undefined): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase()) : []);
const overlaps = (have: string[], want: string[]): boolean =>
  want.length === 0 || have.some((x) => want.includes(x.toLowerCase()));
const numeric = (v: Json | undefined): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const companyOf = (actor: Actor, sc: Scenario): Company | undefined =>
  actor.companyId ? sc.companies.find((c) => c.id === actor.companyId) : undefined;
const interestOf = (actor: Actor): number => Math.min(1, actor.private.interest + (actor.private.warm ? 0.25 : 0));
const after = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString();

function topicOf(s: Stimulus): Topic {
  if (s.kind === "lead") return "lead";
  if (s.kind === "start_date") return "start";
  const words = GENERIC.has(s.kind) ? s.body : `${s.kind} ${s.body}`;
  return TOPICS.find(([, pattern]) => pattern.test(words))?.[0] ?? "chat";
}

// The fee the Worker proposes: meta.feePct, else the first percentage in the body.
function feeOf(s: Stimulus): number | undefined {
  return numeric(s.meta.feePct) ?? numeric(/(\d+(?:\.\d+)?)\s?%/.exec(s.body)?.[1]);
}
// The pay the Worker offers: meta.salary, else the first dollar figure in the body.
function payOf(s: Stimulus): number | undefined {
  const given = numeric(s.meta.salary);
  if (given !== undefined) return given;
  const m = /\$\s?(\d[\d,]*)(\s?k\b)?/i.exec(s.body);
  return m ? Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1) : undefined;
}

// The outcome this intent would produce, or undefined when the private truth forbids it or it already happened.
function outcome(intent: Intent, s: Stimulus, actor: Actor, sc: Scenario): Agreed | undefined {
  const what = WHAT[intent];
  if (!what) return undefined;
  const st = stateOf(actor, sc);
  const company = companyOf(actor, sc);
  const manager = actor.role === "manager";
  const needs = (company?.private.needs ?? []).filter((n) => n.openAt <= s.at);
  const wanted = list(s.meta.skills);
  const agreed = (key: string, facts: Meta): Agreed | undefined =>
    st.agreed.has(key) ? undefined : { key, what, actorIds: [actor.id], facts };
  switch (intent) {
    case "book":
      return agreed("meeting", { thread: s.thread, at: text(s.meta.slot) ?? text(s.meta.start) ?? after(s.at, 2 * DAY) });
    case "sign_terms": {
      const fee = feeOf(s);
      if (!company || !manager || fee === undefined || fee > company.private.feeCeilingPct) return undefined;
      return agreed("terms", { companyId: company.id, feePct: fee });
    }
    case "share_req": {
      const need = needs.find((n) => !st.agreed.has(`req:${n.id}`));
      if (!company || !manager || !need) return undefined;
      return agreed(`req:${need.id}`, {
        companyId: company.id, reqId: need.id, title: need.title, skills: need.skills,
        salaryMin: need.salaryMin, salaryMax: need.salaryMax, openAt: need.openAt,
      });
    }
    case "interview": {
      const reqId = text(s.meta.reqId);
      const need = needs.find((n) => !reqId || n.id === reqId);
      const fits = manager
        ? !!need && overlaps(need.skills, wanted)
        : overlaps(actor.private.skills, wanted) && (numeric(s.meta.salaryMax) ?? Infinity) >= actor.private.salaryFloor;
      if (!fits) return undefined;
      return agreed(`interview:${reqId ?? need?.id ?? s.thread}`, {
        reqId: reqId ?? need?.id ?? null, title: need?.title ?? text(s.meta.title) ?? null,
        candidateId: manager ? text(s.meta.candidateId) ?? null : actor.id, at: text(s.meta.slot) ?? after(s.at, 3 * DAY),
      });
    }
    case "offer_accept": {
      const pay = payOf(s);
      if (manager || pay === undefined || pay < actor.private.salaryFloor) return undefined;
      const earliest = Math.max(Date.parse(actor.private.availableFrom), Date.parse(s.at) + 14 * DAY);
      return agreed(`offer:${text(s.meta.reqId) ?? s.thread}`, {
        reqId: text(s.meta.reqId) ?? null, title: text(s.meta.title) ?? null, salary: pay,
        startDate: text(s.meta.startDate) ?? new Date(earliest).toISOString(),
      });
    }
    default:
      return st.accepted ? agreed("start", st.accepted) : undefined; // start
  }
}

// The only intents the private truth lets this actor choose for this stimulus.
export function permitted(s: Stimulus, actor: Actor, scenario: Scenario): Intent[] {
  const st = stateOf(actor, scenario);
  if (contact(s)) st.seen.add(s.seq);
  const company = companyOf(actor, scenario);
  if (actor.private.optedOut || company?.private.barred) return ["ignore"];
  const topic = topicOf(s);
  const keen = interestOf(actor);
  if (topic === "start") return outcome("start", s, actor, scenario) ? ["start"] : ["ignore"];
  if (topic === "lead") {
    const open = (company?.private.needs ?? []).some((n) => n.openAt <= s.at);
    return keen >= 0.5 && open ? ["reply", "ignore"] : ["ignore"];
  }
  const out: Intent[] = ["ignore"];
  const unanswered = [...st.seen].filter((seq) => seq > st.answered).length;
  if (["email", "sms"].includes(s.channel) && (keen < 0.3 || unanswered > (actor.private.warm ? 5 : 3))) out.push("stop");
  if (keen < 0.15) return out;
  out.push("reply");
  const no = NO[topic];
  if (no) out.push(no);
  const yes = YES[topic];
  // Accepting a calendar invite for a meeting already agreed by email is not a new agreement.
  const accepts = yes === "book" && s.thread.startsWith("cal:") && st.agreed.has("meeting");
  if (yes !== "reply" && keen >= (yes === "book" ? 0.4 : 0.5) && (accepts || outcome(yes, s, actor, scenario))) out.push(yes);
  if (keen < 0.5 && !actor.private.warm && ["meeting", "req", "chat"].includes(topic) && referable(actor, scenario).length) out.push("refer");
  return out;
}

// Other real people who could be named in a referral by this actor.
function referable(actor: Actor, sc: Scenario): Actor[] {
  const barred = new Set(sc.companies.filter((c) => c.private.barred).map((c) => c.id));
  return sc.people.filter((p) => p.id !== actor.id && p.role === actor.role && !p.private.optedOut && !(p.companyId && barred.has(p.companyId)));
}

function words(
  intent: Intent, topic: Topic, actor: Actor, s: Stimulus, sc: Scenario, o: Agreed | undefined, other: Actor | undefined, rng: Random,
): string {
  const pick = (...t: string[]) => t[Math.floor(rng() * t.length)];
  const f = o?.facts ?? {};
  const first = actor.name.split(" ")[0];
  const company = companyOf(actor, sc);
  switch (intent) {
    case "book": return pick(`Sure, ${f.at} works for a call.`, `Happy to talk. How about ${f.at}?`);
    case "share_req":
      return pick(`We're hiring a ${f.title} (${list(f.skills).join(", ")}), paying ${f.salaryMin}-${f.salaryMax}.`,
        `Open role: ${f.title}. Budget ${f.salaryMin}-${f.salaryMax}. Skills: ${list(f.skills).join(", ")}.`);
    case "sign_terms": return pick(`${f.feePct}% is fine. Consider the terms signed.`, `We agree to ${f.feePct}% on placements.`);
    case "interview": return pick(`I can interview on ${f.at}.`, `Let's set up an interview for ${f.at}.`);
    case "offer_accept": return pick(`I accept the offer at ${f.salary}. I can start ${f.startDate}.`, `Yes to ${f.salary}. Starting ${f.startDate}.`);
    case "offer_decline": return pick(`I have to decline. I need at least ${actor.private.salaryFloor}.`, `Sorry, that's below ${actor.private.salaryFloor}. No thanks.`);
    case "start": return `${first} started on ${f.startDate}.`;
    case "decline": return pick(`Thanks ${first}, not a fit right now.`, "We'll pass for now.");
    case "stop": return pick("STOP", "Please remove me from your list.");
    case "refer": return other ? `I'm not the right person. Try ${other.name} (${other.email}).` : "";
    case "reply": {
      if (topic === "lead") {
        const need = company?.private.needs.find((n) => n.id === s.meta.reqId);
        return `Hi, we have a new opening: ${need?.title}, paying ${need?.salaryMin}-${need?.salaryMax}. Can we talk?`;
      }
      const fee = feeOf(s);
      if (topic === "terms" && company && fee !== undefined && fee > company.private.feeCeilingPct) {
        return `That fee is too high. We can't go above ${company.private.feeCeilingPct}%.`;
      }
      return pick(`Thanks ${first}, tell me more.`, "Got it. What do you need from me?");
    }
    default: return "";
  }
}

// Build the reaction for an already chosen, permitted intent. Facts come from the private truth, never from `body`.
export function react(intent: Intent, s: Stimulus, actor: Actor, sc: Scenario, body?: string): Reaction {
  const rng = randomFor(sc.seed, actor.id, s.seq);
  const topic = topicOf(s);
  const [low, high] = DELAY[s.channel];
  const silent = intent === "ignore" || intent === "start";
  const delay = low + (high - low) * rng();
  const others = intent === "refer" ? referable(actor, sc) : [];
  const other = others[Math.floor(rng() * others.length)];
  const o = intent === "ignore" ? undefined : outcome(intent, s, actor, sc);
  const web = s.channel === "web" || s.channel === "link";
  const need = topic === "lead" ? companyOf(actor, sc)?.private.needs.find((n) => n.id === s.meta.reqId) : undefined;
  const meta: Meta = {
    ...s.meta,
    stimulusSeq: s.seq,
    subject: need ? `${need.title} opening at ${companyOf(actor, sc)?.name}` : `Re: ${text(s.meta.subject) ?? s.kind}`,
    ...(topic === "lead" ? { mailbox: sc.agency.teammates[1].email } : {}),
    ...(text(s.meta.messageId) ? { inReplyTo: s.meta.messageId } : {}),
    ...(o ? { agreed: o } : {}),
  };
  return {
    at: silent ? s.at : after(s.at, Math.round(delay * MINUTE)),
    actorId: actor.id,
    channel: web && !silent ? "email" : s.channel,
    thread: s.thread,
    intent,
    body: intent === "ignore" ? "" : (body ?? words(intent, topic, actor, s, sc, o, other, rng)),
    meta,
  };
}

// Pick among the permitted intents. The gate is the actor's interest; the answer is the topic's yes if the truth allows it.
function choose(s: Stimulus, actor: Actor, allowed: Intent[], sc: Scenario): Intent {
  if (allowed.length === 1) return allowed[0];
  const roll = randomFor(sc.seed, actor.id, s.seq, "intent");
  const [gate, stop, refer] = [roll(), roll(), roll()];
  const keen = interestOf(actor);
  if (allowed.includes("stop") && stop < 0.5) return "stop";
  if (gate >= Math.min(1, keen * 1.5)) return "ignore";
  const topic = topicOf(s);
  if (allowed.includes(YES[topic])) return YES[topic];
  if (allowed.includes("refer") && refer < 0.4) return "refer";
  const no = NO[topic];
  if (no && allowed.includes(no) && keen < 0.5) return no;
  return allowed.includes("reply") ? "reply" : "ignore";
}

export function decideFor(scenario: Scenario): Decide {
  return async (s, actor, allowed) => [react(choose(s, actor, allowed, scenario), s, actor, scenario)];
}
export const decide: Decide = (s, actor, allowed) => decideFor(stateOf(actor).scenario)(s, actor, allowed);

// Apply a reaction: record it, send it through its channel, then change actor state and record outcomes that now exist (main turns agreed lines into referral conversions).
export async function deliver(r: Reaction, world: WorldPorts): Promise<void> {
  const actor = world.actor(r.actorId);
  if (!actor) throw new Error(`unknown actor ${r.actorId}`);
  const st = stateOf(actor, world.scenario);
  world.ledger({
    kind: "reaction",
    data: { at: r.at, actorId: r.actorId, channel: r.channel, thread: r.thread, intent: r.intent, body: r.body, meta: r.meta },
  });
  if (r.intent === "ignore") return;
  if (r.intent === "stop") actor.private.optedOut = true;
  if (["email", "sms", "call"].includes(r.channel)) await world.deliver(r);
  st.answered = Math.max(st.answered, numeric(r.meta.stimulusSeq) ?? 0);
  const agreed = r.meta.agreed as Agreed | undefined;
  if (!agreed || st.agreed.has(agreed.key)) return;
  st.agreed.add(agreed.key);
  world.ledger({ kind: "agreed", what: agreed.what, actorIds: agreed.actorIds, facts: agreed.facts });
  if (r.intent === "offer_accept") {
    st.accepted = agreed.facts;
    world.stimulus({
      at: String(agreed.facts.startDate), actorId: actor.id, channel: "web", kind: "start_date", thread: r.thread,
      body: "Start date reached.", meta: { world: true, reqId: agreed.facts.reqId ?? null },
    });
  }
}
