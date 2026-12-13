import { createHash } from "node:crypto";
import type { Browse } from "../browser/contract.ts";
import type { Company, IsoMoment, Referral, RunConfig, SandboxKeys, Scenario, StageEvent, StartTeammates, Teammate, WorldPorts } from "../contract.ts";
import { repHangup, repJoin } from "./providers/twilio.ts";

// Three world-played members direct the Drip Worker over /mcp, each with their own key. They ask for BD and
// sourcing from day one, sweep and press their own approval cards, follow up on stage events and start dialer
// rounds. Everything is a world.schedule callback: the world's one queue, no second scheduler. Nothing private
// (Referral.private, an actor's sheet) is ever put in a message.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ASK_EVERY_DAYS = 2;
const LINES = 3;
const POLL_MIN = 1; // a started round: how often the rep checks whether it is over
const REP_MAX_MIN = 120; // and when the rep leaves anyway
const STAGE_POLL_H = 1; // how often committed job and client transitions are read
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "dripworld", version: "1" },
};
const FIRST = { owner: 0.25, recruiter: 0.5, staff: 0.75 }; // hours after the epoch, then daily at 16:00Z + this

const ASKS = {
  owner: {
    first: "We are starting from an empty workspace. Find companies that are hiring and have a named decision-maker, then draft first outreach to the best ones and show it to me to approve.",
    later: [
      "Where are the client conversations? Follow up on anything waiting on us and show me what needs approval.",
      "Which opportunities are warm right now? Chase the open ones and line up the next outreach for approval.",
      "Find more companies with open needs and a reachable decision-maker, and draft outreach for approval.",
    ],
  },
  recruiter: {
    first: "Start sourcing now: find candidates with the skills the open roles need, check they can be reached, and queue first messages for approval.",
    later: [
      "Follow up with the candidates who have not answered and tell me who is ready to submit.",
      "Source more candidates for the roles that are still open and show me the shortlist.",
      "Anything waiting on me? Move the best candidates forward and bring me what needs approval.",
    ],
  },
  staff: {
    first: "I will take business development calls. Build a call list of hiring managers from the leads you find and tell me when it is ready.",
    later: [
      "Add any new hiring managers to the call list and tell me who picked up and what they said.",
      "Which leads have not been called yet? Put the best ones at the top of the list.",
      "Follow up on every call that ended with a next step and draft the emails for approval.",
    ],
  },
} as const;

type Told = { ok: boolean; reason: string | null; body: { [key: string]: any } };
interface Member {
  teammate: Teammate;
  key: string;
}

const iso = (ms: number): IsoMoment => new Date(ms).toISOString();
const planOf = (body: Told["body"]) => (body.rows || body.team || body.workspaces ? body : (body.plan ?? body));

// The id of the row that carries this email, wherever the plan nests its rows.
function accountOf(node: unknown, email: string): string | undefined {
  if (Array.isArray(node)) return node.map((one) => accountOf(one, email)).find(Boolean);
  if (node === null || typeof node !== "object") return undefined;
  const row = node as { [key: string]: unknown };
  if (typeof row.email === "string" && row.email.toLowerCase() === email.toLowerCase() && typeof row.id === "string")
    return row.id;
  return Object.values(row).map((one) => accountOf(one, email)).find(Boolean);
}

export function door(publicUrl: string, key: string, signal?: AbortSignal) {
  let n = 0;
  return async (tool: "search" | "read" | "act", args: object): Promise<Told> => {
    n += 1;
    try {
      const response = await fetch(`${publicUrl}/mcp`, {
        method: "POST",
        signal,
        redirect: "error",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": tool,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: tool, arguments: args, _meta: META } }),
      });
      if (response.status !== 200) return { ok: false, reason: `http_${response.status}`, body: {} };
      const raw = await response.text();
      const { result } = JSON.parse(/^data: (.+)$/m.exec(raw)?.[1] ?? raw);
      const body = JSON.parse(result.content[0].text);
      return { ok: !result.isError, reason: result.isError ? String(body.reason ?? body.status ?? "error") : null, body };
    } catch {
      signal?.throwIfAborted();
      return { ok: false, reason: "unreachable", body: {} };
    }
  };
}

export function referralLine(ref: Referral, teammates: readonly Teammate[]): string {
  const to = teammates.find((member) => member.id === ref.to);
  const hint = Object.entries(ref.hint)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
  return `${to?.name ?? "Recruiter"}, ${ref.stated} ${ref.kind} referral: ${ref.says}${hint ? ` (${hint})` : ""}`
    .replace(/\s+/g, " ");
}

function ledgerPosted(world: WorldPorts, ref: Referral) {
  world.ledger({ kind: "referral", data: { phase: "posted", referralId: ref.id, address: ref.hint.email ?? ref.hint.phone ?? null } });
}

// A uuid v7 at the world's now with bits from the label: replayable, and accepted by a clock-checked press id.
export function mintAt(world: WorldPorts) {
  return (label: string) => {
    const bytes = createHash("sha256").update(JSON.stringify([world.scenario.seed, "teammates", label])).digest().subarray(0, 16);
    bytes.writeUIntBE(world.now().getTime(), 0, 6);
    bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x70, 6);
    bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}

// Verify every seeded row through /mcp and hire the Worker once when none exists.
async function connect(config: RunConfig, scenario: Scenario, keys: SandboxKeys, world: WorldPorts) {
  const members: Member[] = scenario.agency.teammates.map((teammate, n) => ({ teammate, key: keys.teammateKeys[n] ?? "" }));
  const [owner, recruiter, staff] = members as [Member, Member, Member];
  const doors = new Map(members.map((member) => [member, door(config.publicUrl, member.key)]));
  let workspace = "";
  const mint = mintAt(world);

  // Every change is ledgered with its answer; a failed read is too. No ids: the ledger stays replayable.
  const call = async (member: Member, tool: "read" | "act", name: string, input: object, probe = false) => {
    const told = await doors.get(member)!(tool, { workspace, name, input });
    if (tool === "act" || !told.ok) {
      const data = { provider: "mcp", teammate: member.teammate.role, op: name, ok: told.ok, reason: told.reason };
      world.ledger({ kind: "provider", data: probe ? { ...data, probe: "non_owner_approval" } : data });
    }
    return told;
  };

  // Seeded rows, read back through the door: the workspace and key of each member, the users, the mailbox grants.
  const unseen = (what: string): never => {
    throw new Error(`seeded ${what} is not visible through the door`);
  };
  const found = new Set<string>();
  for (const member of members) {
    const listed = planOf((await doors.get(member)!("search", {})).body).workspaces ?? [];
    const mine = listed.filter((one: { name: string }) => one.name === scenario.agency.name);
    if (mine.length !== 1) unseen(`key of ${member.teammate.role}`);
    found.add(mine[0].id);
  }
  if (found.size !== 1) unseen("workspace");
  workspace = [...found][0]!;
  const users = await call(owner, "read", "platform.members", { kind: "user", page: { take: 50 } });
  const seen = JSON.stringify(users.body).toLowerCase();
  for (const { teammate } of members) if (!users.ok || !seen.includes(teammate.email.toLowerCase())) unseen(`member ${teammate.role}`);
  const repAccount = accountOf(users.body, staff.teammate.email) ?? unseen("account of staff");
  for (const member of members) {
    const boxes = await call(member, "read", "messaging.senders", { mine: true });
    if (!boxes.ok || !JSON.stringify(boxes.body).toLowerCase().includes(member.teammate.email.toLowerCase()))
      unseen(`mailbox of ${member.teammate.role}`);
  }

  const chats = planOf((await call(owner, "read", "harness.chats", {})).body);
  let worker: string = chats.defaultWorkerId ?? chats.team?.[0]?.id ?? chats.agents?.[0]?.id ?? "";
  if (worker === "") {
    const id = mint("worker");
    const made = await call(owner, "act", "platform.agent", { id, name: "Drip", title: "Assistant", status: "active" });
    if (!made.ok) throw new Error(`no Worker to direct: ${made.reason}`);
    worker = id;
  }

  return { members, owner, recruiter, staff, workspace, worker, repAccount, mint, call };
}

export const startTeammates: StartTeammates = async (config, scenario, keys, world) => {
  const { epoch, days } = scenario;
  const start = Date.parse(epoch);
  const { members, owner, recruiter, staff, workspace, worker, repAccount, mint, call } = await connect(config, scenario, keys, world);
  const ask = (member: Member, body: string, label: string, scope: "dm" | "team" = "dm") =>
    call(member, "act", "harness.post", { id: mint(label), body, agentId: worker, scope });

  // Drip emits no stage events, so the world reads for them: the owner lists open jobs and active clients and an
  // event is raised the first time an id appears. Whatever exists at startup is a baseline, not a transition.
  const seenJobs = new Set<string>();
  const seenClients = new Set<string>();
  let stages = 0;
  const readAll = async (name: string, input: object) => {
    const rows: any[] = [];
    for (let page: object = { take: 50 }; ; ) {
      const told = await call(owner, "read", name, { ...input, page });
      if (!told.ok) return null;
      const plan = planOf(told.body);
      rows.push(...(plan.rows ?? []));
      if (!plan.next) return rows;
      page = { take: 50, ...plan.next };
    }
  };
  const same = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.trim().toLowerCase() === b.trim().toLowerCase();
  const known = (name: unknown, domain?: unknown): Company | undefined =>
    scenario.companies.find((one) => same(one.name, name) || (domain != null && same(one.domain, domain)));
  const transitions = async (): Promise<StageEvent[] | null> => {
    const clients = await readAll("people.companies", { statuses: ["active"], name: null, sort: null, total: false });
    const jobs = await readAll("ats.jobs", { kind: "job", status: "open", shown: {}, counts: false });
    if (clients === null || jobs === null) return null;
    const at = world.now().toISOString();
    const events: StageEvent[] = [];
    for (const row of clients) {
      if (row.kind !== "client" || seenClients.has(row.id)) continue;
      seenClients.add(row.id);
      events.push({ stage: "client_won", at, companyId: known(row.name, row.domain)?.id ?? null, reqId: null });
    }
    for (const row of jobs) {
      if (seenJobs.has(row.id)) continue;
      seenJobs.add(row.id);
      const company = known(row.company);
      const need = company?.private.needs.find((one) => same(one.title, row.title));
      events.push({ stage: "job_opened", at, companyId: company?.id ?? null, reqId: need?.id ?? null });
    }
    return events;
  };
  const baseline = await transitions();
  if (baseline === null) throw new Error("jobs and clients cannot be read through the door");
  const watchStages = () =>
    world.schedule(iso(world.now().getTime() + STAGE_POLL_H * HOUR), async () => {
      for (const event of (await transitions()) ?? []) world.stage(event);
      if (world.now().getTime() < start + days * DAY) watchStages();
    });

  // Pending approval cards in a member's own rooms: each presses its own, and the owner's first is also tried
  // by staff, which Drip must refuse.
  let probed = false;
  const sweep = async (member: Member) => {
    for (const scope of ["dm", "team"]) {
      const told = await call(member, "read", "harness.chat", { agentId: worker, scope, page: { take: 50 } });
      const plan = planOf(told.body);
      for (const row of plan.rows ?? []) {
        if (row.approvalCard?.status !== "pending" || !row.approvalCard.approvable) continue;
        const press = { channelId: plan.channel?.id, lineId: row.id, act: { kind: "approve" } };
        if (member === owner && !probed) {
          probed = true;
          await call(staff, "act", "harness.card", press, true);
        }
        await call(member, "act", "harness.card", press);
      }
    }
  };
  // A started round has no rep until the rep's browser leg joins: the stand-in posts the voice hook as
  // client:<account> for it, and hangs up when the round is over (or after REP_MAX_MIN).
  const watch = (round: string, leg: string, until: number) =>
    world.schedule(iso(world.now().getTime() + POLL_MIN * 60_000), async () => {
      const shown = await call(staff, "read", "dialer.round", { id: round });
      if (planOf(shown.body).round?.over === true || world.now().getTime() >= until) await repHangup(world, leg);
      else watch(round, leg, until);
    });
  const round = async () => {
    const id = mint(`round:${world.now().toISOString()}`);
    const started = await call(staff, "act", "dialer.start", { id, lines: LINES, callIds: [] });
    if (planOf(started.body).status !== "started" || !started.ok) return;
    const leg = await repJoin(world, { workspace, round: id, rep: repAccount });
    watch(id, leg, world.now().getTime() + REP_MAX_MIN * 60_000);
  };

  // Daily chain: the first ask minutes after the epoch, then each day at 16:00Z. One callback schedules the next.
  const chain = (member: Member) => {
    const { role } = member.teammate;
    const step = (day: number) => {
      if (day >= days) return;
      const at = start + (day === 0 ? FIRST[role] * HOUR : day * DAY + 16 * HOUR + FIRST[role] * HOUR);
      world.schedule(iso(at), async () => {
        if (day % ASK_EVERY_DAYS === 0) {
          const { first, later } = ASKS[role];
          const draw = world.random(scenario.seed, "teammates", role, "ask", day)();
          await ask(member, day === 0 ? first : later[Math.floor(draw * later.length)]!, `ask:${role}:${day}`);
        }
        world.schedule(iso(at + 2 * HOUR), () => sweep(member));
        world.schedule(iso(at + 6 * HOUR), () => sweep(member));
        if (member === staff) world.schedule(iso(at + 3 * HOUR), round);
        step(day + 1);
      });
    };
    step(0);
  };

  // Referrals first, so a stage event releases them before the follow-up it also triggers.
  const bySender = new Map(members.map((member) => [member.teammate.id, member]));
  const post = async (ref: Referral) => {
    const from = bySender.get(ref.from)!;
    const told = await ask(from, referralLine(ref, scenario.agency.teammates), `referral:${ref.id}`, "team");
    if (told.ok) ledgerPosted(world, ref);
  };
  for (const ref of scenario.referrals) {
    if (!bySender.has(ref.from) || !bySender.has(ref.to)) throw new Error(`referral ${ref.id} names an unknown teammate`);
    world.ledger({ kind: "referral", data: { phase: "generated", referral: ref } });
    if (typeof ref.at === "string") {
      world.schedule(iso(Math.max(Date.parse(ref.at), world.now().getTime())), () => post(ref));
      continue;
    }
    const { after, delayH } = ref.at;
    let released = false;
    world.onStage((event) => {
      if (released || event.stage !== after) return;
      released = true;
      world.schedule(iso(Date.parse(event.at) + delayH * HOUR), () => post(ref));
    });
  }

  world.onStage((event) => {
    const name = scenario.companies.find(({ id }) => id === event.companyId)?.name ?? "that client";
    const [who, body] =
      event.stage === "client_won"
        ? [owner, `We just won ${name} as a client. Set up their terms and tell me what we need to open the job.`]
        : [recruiter, `A job just opened at ${name}. Source and rank candidates and prepare a submission for approval.`];
    const label = `stage:${++stages}:${event.stage}:${event.companyId ?? ""}:${event.reqId ?? ""}`;
    world.schedule(iso(Date.parse(event.at) + HOUR), async () => {
      await ask(who, body, label);
    });
  });
  for (const member of members) chain(member);
  watchStages();
};

function timedStaff(scenario: Scenario) {
  const byId = new Map(scenario.agency.teammates.map((member) => [member.id, member]));
  return scenario.referrals.filter((ref): ref is Referral & { at: string } => {
    if (!byId.has(ref.from) || !byId.has(ref.to)) throw new Error(`referral ${ref.id} names an unknown teammate`);
    return typeof ref.at === "string" && byId.get(ref.from)?.role === "staff" && byId.get(ref.to)?.role === "recruiter";
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function deskStaff(world: WorldPorts, count: number) {
  const { scenario } = world;
  return timedStaff(scenario).slice(0, count).map((ref) => {
    world.ledger({ kind: "referral", data: { phase: "generated", referral: ref } });
    ledgerPosted(world, ref);
    if (Date.parse(ref.at) > world.now().getTime()) {
      world.ledger({ kind: "provider", data: { provider: "desk_staff", op: "referral.accelerated", referralId: ref.id, scheduledAt: ref.at } });
    }
    return { line: referralLine(ref, scenario.agency.teammates), hint: ref.hint, kind: ref.kind };
  });
}

// Browser-seat staff feed: exposes public referral lines without MCP asks, approval sweeps, dialer
// rounds or stage listeners (no onStage, so the world follows real time and never jumps the clock).
// Releases at most one day-one staff->recruiter referral immediately for short real-time demos,
// marking accelerated releases in the ledger, and schedules later timed referrals at their real time.
export async function browserStaff(
  config: RunConfig,
  scenario: Scenario,
  keys: SandboxKeys,
  world: WorldPorts,
  seat: Browse["seat"],
): Promise<string[]> {
  const dayOneEnd = Date.parse(scenario.epoch) + DAY;
  const immediate = timedStaff(scenario).find((ref) => Date.parse(ref.at) < dayOneEnd);
  if (seat === "worker") await connect(config, scenario, keys, world);

  const lines: string[] = [];

  const release = (ref: Referral, accelerated = false) => {
    lines.push(referralLine(ref, scenario.agency.teammates));
    ledgerPosted(world, ref);
    if (accelerated && typeof ref.at === "string") {
      world.ledger({ kind: "provider", data: { provider: "browser_staff", op: "referral.accelerated", referralId: ref.id, scheduledAt: ref.at } });
    }
  };

  for (const ref of scenario.referrals) {
    world.ledger({ kind: "referral", data: { phase: "generated", referral: ref } });
    if (ref === immediate) continue;
    if (typeof ref.at === "string") {
      world.schedule(iso(Math.max(Date.parse(ref.at), world.now().getTime())), () => release(ref));
    }
  }
  if (immediate) release(immediate, Date.parse(immediate.at) > world.now().getTime());

  return lines;
}
