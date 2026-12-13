import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  Actor, CreateClock, CreateDecide, Deliver, Gateway, NewLedgerEntry, RunConfig, SandboxKeys, Scenario, StageEvent,
  Stimulus, World, WorldPorts,
} from "../contract.ts";
import { randomFor } from "../scenario/generate.ts";
import { contact, deliver, permitted } from "./actors.ts";

// The world: one queue ordered by (at, insertion sequence) that stimuli, reactions and scheduled
// callbacks share. The loop runs what is due, and otherwise asks the clock to jump to the next
// event; the clock stops at an earlier open Drip due row, so the loop re-reads the queue and clock
// after every jump (teammates register stage handlers; without them the loop only follows real time).
// World time events: a manager's "lead" stimulus when a need opens after epoch,
// and a "start_date" stimulus when an offer is accepted (see actors.deliver).

export interface Parts {
  browse?: boolean;
  clock: CreateClock;
  decide: CreateDecide;
  email: Deliver;
  phone: Deliver;
}

interface Item {
  at: number;
  n: number;
  run: () => Promise<void> | void;
}

const before = (a: Item, b: Item): boolean => a.at < b.at || (a.at === b.at && a.n < b.n);

// Addresses compare as lowercase email or E.164 phone.
function address(raw: string): string {
  const bracket = /<([^>]+)>/.exec(raw);
  const value = (bracket ? bracket[1] : raw).trim().replace(/^mailto:/i, "");
  if (value.includes("@")) return value.toLowerCase();
  const digits = value.replace(/\D/g, "");
  return digits.length === 10 ? `+1${digits}` : `+${digits}`;
}

const WORLD_FACTS = new Set(["stimulus", "reaction", "agreed", "referral"]);

export function assemble(config: RunConfig, given: Scenario, parts: Parts): World {
  const scenario = structuredClone(given); // actors mutate (stop), so the world owns its copy
  const people = new Map<string, Actor>(scenario.people.map((p) => [p.id, p]));
  const byAddress = new Map<string, Actor>();
  for (const p of scenario.people) byAddress.set(address(p.email), p).set(address(p.phone), p);
  const truth = join(config.runDir, "truth.jsonl");
  mkdirSync(config.runDir, { recursive: true });
  writeFileSync(truth, "");

  const queue: Item[] = [];
  const handlers: ((event: StageEvent) => void)[] = [];
  // Referral facts, grounded in ledger lines: a touch counts only after the referral was posted, a
  // conversion only for a good referral that was posted, touched, and then reached an agreed outcome.
  const posted = new Set<string>();
  const touched = new Set<string>();
  const converted = new Set<string>();
  let inserted = 0;
  let stimuli = 0;
  let lines = 0;
  let eventAt: string | undefined; // virtual time of the queue item being processed
  let processing = false;
  let stopped = false;
  let failure: unknown;
  let gateway: Gateway | undefined;
  let running: Promise<void> | undefined;
  let jumpTarget: number | undefined;

  const clock = parts.clock(
    config,
    () => processing || stopped || failure !== undefined ||
      (jumpTarget !== undefined && (queue[0]?.at ?? Infinity) < jumpTarget) ||
      (gateway ? gateway.inFlight() + gateway.hooksInFlight() > 0 : false),
    (entry) => ports.ledger(entry),
  );

  function enqueue(at: string, run: () => Promise<void> | void): void {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) throw new Error(`invalid event time: ${at}`);
    const item = { at: ms, n: ++inserted, run };
    let i = queue.push(item) - 1;
    for (let up = (i - 1) >> 1; i > 0 && before(item, queue[up]); up = (i - 1) >> 1) {
      queue[i] = queue[up];
      i = up;
    }
    queue[i] = item;
  }

  // Binary min-heap on (at, insertion sequence): queue[0] is the next event; thousands of calls stay O(log n).
  function dequeue(): void {
    const last = queue.pop()!;
    if (queue.length === 0) return;
    let i = 0;
    for (let c = 1; c < queue.length; c = 2 * i + 1) {
      if (c + 1 < queue.length && before(queue[c + 1], queue[c])) c++;
      if (!before(queue[c], last)) break;
      queue[i] = queue[c];
      i = c;
    }
    queue[i] = last;
  }

  const ports: WorldPorts = {
    config,
    scenario,
    now: () => clock.now(),
    random: randomFor,
    actor: (id) => people.get(id),
    actorByAddress: (raw) => byAddress.get(address(raw)),
    stimulus(input) {
      const s: Stimulus = { ...input, seq: ++stimuli };
      enqueue(s.at, () => receive(s));
    },
    schedule: enqueue,
    onStage: (handler) => void handlers.push(handler),
    stage: (event) => handlers.forEach((handler) => handler(event)),
    async deliver(reaction) {
      if (reaction.channel === "email") await parts.email(reaction, ports);
      else if (reaction.channel === "sms" || reaction.channel === "call") await parts.phone(reaction, ports);
    },
    ledger(entry: NewLedgerEntry) {
      const at = eventAt && WORLD_FACTS.has(entry.kind) ? eventAt : clock.now().toISOString();
      appendFileSync(truth, JSON.stringify({ seq: ++lines, at, real: new Date().toISOString(), ...entry }) + "\n");
      // The gateway already answered 503; any unrouted request also fails the run, normal or stress.
      if (entry.kind === "unrouted") failure ??= new Error(`unrouted request: ${JSON.stringify(entry.data)}`);
      if (entry.kind === "referral" && entry.data.phase === "posted") posted.add(entry.data.referralId);
      if (entry.kind !== "agreed") return;
      for (const ref of scenario.referrals) {
        const actor = ref.actorId === null ? undefined : people.get(ref.actorId);
        if (!actor || !entry.actorIds.includes(actor.id) || !ref.private.good || !touched.has(ref.id) || converted.has(ref.id)) continue;
        converted.add(ref.id);
        ports.ledger({ kind: "referral", data: { phase: "converted", referralId: ref.id, address: actor.email } });
      }
    },
    hook: async () => {
      throw new Error("gateway not attached");
    },
  };

  const decide = parts.decide(config, scenario);

  // Resolve the actor, record the stimulus, and queue the reactions the private truth permits.
  async function receive(s: Stimulus): Promise<void> {
    const actor = people.get(s.actorId);
    if (!actor) throw new Error(`unknown actor ${s.actorId}`);
    ports.ledger({
      kind: "stimulus",
      data: { seq: s.seq, at: s.at, actorId: s.actorId, channel: s.channel, kind: s.kind, thread: s.thread, body: s.body, meta: s.meta },
    });
    if (contact(s)) {
      for (const ref of scenario.referrals.filter((r) => r.actorId === actor.id && posted.has(r.id))) {
        touched.add(ref.id);
        ports.ledger({ kind: "referral", data: { phase: "touch", referralId: ref.id, address: actor.email } });
      }
    }
    const allowed = permitted(s, actor, scenario);
    for (const reaction of await decide(s, actor, allowed)) {
      if (reaction.actorId !== actor.id || !allowed.includes(reaction.intent)) {
        throw new Error(`rejected reaction ${reaction.intent} for ${actor.id}`);
      }
      enqueue(Date.parse(reaction.at) < Date.parse(s.at) ? s.at : reaction.at, () => deliver(reaction, ports));
    }
  }

  function startLeads(): void {
    for (const company of scenario.companies) {
      const manager = people.get(company.private.decisionMakerId);
      if (!manager) throw new Error(`unknown decision maker ${company.private.decisionMakerId}`);
      for (const need of company.private.needs.filter((n) => n.openAt > scenario.epoch)) {
        ports.stimulus({
          at: need.openAt, actorId: manager.id, channel: "email", kind: "lead", thread: `lead:${need.id}`,
          body: `${need.title} opens.`, meta: { world: true, reqId: need.id, companyId: company.id },
        });
      }
    }
  }

  async function loop(): Promise<void> {
    const end = Date.parse(scenario.epoch) + scenario.days * 86_400_000;
    if (!parts.browse) startLeads();
    while (!stopped && failure === undefined) {
      const now = clock.now().getTime();
      const head = queue[0];
      if (head && head.at <= Math.min(now, end)) {
        dequeue();
        eventAt = new Date(head.at).toISOString();
        processing = true;
        try {
          await head.run();
        } catch (error) {
          failure ??= error;
        } finally {
          processing = false;
          eventAt = undefined;
        }
        continue;
      }
      if (now >= end) break;
      // Without teammates (no stage handler) nothing drives the run, e.g. a dialer stress: follow real
      // time and never jump, so virtual days cannot pass under a running test. stop() ends it.
      if (handlers.length === 0) {
        await sleep(50);
        continue;
      }
      // The clock checks idleness once; its busy callback also fences an earlier
      // event enqueued while those checks or the database read are in flight.
      const target = Math.min(head?.at ?? end, end);
      if (gateway && gateway.inFlight() + gateway.hooksInFlight() > 0) {
        await sleep(100);
        continue;
      }
      jumpTarget = target;
      try {
        await clock.jump(new Date(target));
      } finally {
        jumpTarget = undefined;
      }
    }
    if (failure !== undefined) throw failure;
  }

  return {
    ports,
    attachGateway(g) {
      gateway = g;
    },
    run() {
      if (running) throw new Error("world already running");
      running = loop();
      return running;
    },
    async stop() {
      stopped = true;
      if (running) await Promise.race([running.catch(() => undefined), sleep(5_000)]);
    },
  };
}

export async function createWorld(config: RunConfig, scenario: Scenario, _keys: SandboxKeys, browse = false): Promise<World> {
  const [{ createClock }, { createDecide }, { deliverMail }, { deliverTwilio }] = await Promise.all([
    import("./clock.ts"),
    import("./ai.ts"),
    import("./providers/mail.ts"),
    import("./providers/twilio.ts"),
  ]);
  return assemble(config, scenario, { browse, clock: createClock, decide: createDecide, email: deliverMail, phone: deliverTwilio });
}
