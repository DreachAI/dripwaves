import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import postgres from "postgres";
import type { RunConfig, Scenario, SandboxKeys, StressOptions, StressReport } from "../contract.ts";

/** A provider-only probe. It is not a dialer acceptance test. */
export async function burst(url: string, forms: readonly URLSearchParams[], concurrency: number,
  headers: Record<string, string> = {}): Promise<{ status: number; sid: string | null }[]> {
  const target = new URL(url);
  if (target.protocol !== "http:" || !["127.0.0.1", "::1", "[::1]", "localhost"].includes(target.hostname) ||
      target.username || target.password) throw new Error("burst requires a loopback HTTP URL");
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("invalid burst concurrency");
  const results: { status: number; sid: string | null }[] = Array(forms.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, forms.length) }, async () => {
    while (next < forms.length) {
      const index = next++;
      const response = await fetch(target, {
        method: "POST",
        headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
        body: forms[index],
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      const body = await response.json().catch(() => null) as { sid?: unknown } | null;
      results[index] = { status: response.status, sid: typeof body?.sid === "string" ? body.sid : null };
    }
  }));
  return results;
}


export interface Leg {
  id: string; round: string; person: string; to: string | null; sid: string | null; end: string | null;
  askedAt: string | null; bridgedAt: string | null; endedAt: string | null; rep: string | null;
}
export interface Round { id: string; status: string; abandoned: number; prices: Record<string, string> }
export interface Placed { sid: string; to: string; direction: string; price: string | null }
export interface HookLine { verb: string; sid: string; event: string | null; failed: boolean }
export interface Facts {
  legs: Leg[]; rounds: Round[]; spend: { step: string; status: string; usd: string }[]; placed: Placed[];
  stops: { to: string; at: string; consent: string }[]; hooks: HookLine[]; humans: ReadonlySet<string>; web5xx: number;
  chaos: number; ambiguousCreates: number; // the stand-in ledger's call.create lines with ambiguous true
}

const micros = (usd: string): bigint => {
  const [whole = "0", fraction = ""] = usd.replace(/^-/, "").split(".");
  return BigInt(whole || "0") * 1_000_000n + BigInt(fraction.padEnd(6, "0").slice(0, 6));
};
const after = (stamp: string | null, at: string) => stamp !== null && Date.parse(stamp) > Date.parse(at);

/** The invariants of acceptance 6. Each check lists what broke it; an empty list is a pass. */
export function reconcile(f: Facts): Record<string, string[]> {
  const prospects = f.placed.filter((call) => call.direction === "outbound-api");
  const price = new Map(f.placed.map((call) => [call.sid, call.price]));
  const legsOf = new Map<string, Leg[]>();
  for (const leg of f.legs) if (leg.sid !== null) legsOf.set(leg.sid, [...(legsOf.get(leg.sid) ?? []), leg]);
  const placedSids = new Set(prospects.map((call) => call.sid));
  const asked = f.legs.filter((leg) => leg.askedAt !== null);
  const recorded = f.rounds.flatMap((round) => Object.entries(round.prices));
  const settled = f.spend.filter((row) => row.step === "call" && row.status === "settled");
  const billedRows = settled.filter((row) => micros(row.usd) > 0n);
  const sum = (usds: string[]) => usds.reduce((total, usd) => total + micros(usd), 0n);

  const sidless = [...Map.groupBy(asked, (leg) => `${leg.round}/${leg.person}`)].filter(([, legs]) =>
    legs.toSorted((x, y) => Date.parse(x.askedAt!) - Date.parse(y.askedAt!)).slice(0, -1).some((leg) => leg.sid === null))
    .map(([key]) => `${key} rung again after an unrecovered create`);
  const rungTo = Map.groupBy(prospects, (call) => call.to);
  const askedTo = Map.groupBy(asked, (leg) => leg.to ?? "");
  const rungTooOften = [...rungTo].filter(([to, calls]) => calls.length > (askedTo.get(to)?.length ?? 0))
    .map(([to, calls]) => `${to} rung ${calls.length} times for ${askedTo.get(to)?.length ?? 0} legs`);

  const overlaps = [...Map.groupBy(f.legs.filter((leg) => leg.rep !== null && leg.bridgedAt !== null), (leg) => leg.rep!)].flatMap(([rep, legs]) => {
    const ordered = legs.toSorted((a, b) => Date.parse(a.bridgedAt!) - Date.parse(b.bridgedAt!));
    return ordered.flatMap((leg, n) => {
      const before = ordered[n - 1];
      return before && (before.endedAt === null || Date.parse(leg.bridgedAt!) < Date.parse(before.endedAt)) ? [`${rep} bridged ${leg.id} before ${before.id} ended`] : [];
    });
  });

  const toOf = new Map(prospects.map((call) => [call.sid, call.to]));
  const answered = new Set(f.hooks.filter((h) => h.verb === "answer" && !h.failed && f.humans.has(toOf.get(h.sid) ?? "")).map((h) => h.sid));
  const joined = new Set(f.hooks.filter((h) => h.verb === "room" && h.event === "participant-join").map((h) => h.sid));
  const ledgerAbandoned = [...answered].filter((sid) => !joined.has(sid)).length;
  const abandoned = f.rounds.reduce((total, round) => total + round.abandoned, 0);

  return {
    oneLegPerSid: [
      ...prospects.filter((call) => legsOf.get(call.sid)?.length !== 1).map((call) => `${call.sid} maps to ${legsOf.get(call.sid)?.length ?? 0} legs`),
      ...[...legsOf].filter(([sid]) => !placedSids.has(sid)).map(([sid]) => `leg sid ${sid} is not a stand-in call`),
    ],
    noRingAfterAmbiguous: [...sidless, ...rungTooOften],
    legsTerminal: [
      ...asked.filter((leg) => leg.end === null).map((leg) => `leg ${leg.id} has no end`),
      ...f.rounds.filter((round) => ["requested", "running"].includes(round.status)).map((round) => `round ${round.id} is ${round.status}`),
    ],
    spendMatchesPrices: [
      ...recorded.filter(([sid, usd]) => price.get(sid) == null || micros(price.get(sid)!) !== micros(usd))
        .map(([sid, usd]) => `${sid} v2 ${usd} stand-in ${price.get(sid) ?? "none"}`),
      ...prospects.filter((call) => call.price !== null && micros(call.price) > 0n && !recorded.some(([sid]) => sid === call.sid))
        .map((call) => `${call.sid} priced ${call.price} but not billed`),
      ...(sum(settled.map((row) => row.usd)) === sum(recorded.map(([, usd]) => usd))
        ? [] : ["call spend rows do not sum to the recorded prices"]),
    ],
    oneBillPerSid: [
      ...(billedRows.length === recorded.filter(([, usd]) => micros(usd) > 0n).length ? [] : [`${billedRows.length} bills for ${recorded.length} priced SIDs`]),
      ...[...Map.groupBy(recorded, ([sid]) => sid)].filter(([, rows]) => rows.length > 1).map(([sid]) => `${sid} priced in two rounds`),
    ],
    noHoldLeft: f.spend.filter((row) => row.status === "held").map((row) => `${row.step} hold left`),
    noContactAfterStop: f.stops.flatMap((stop) => f.legs.filter((leg) => leg.to === stop.to && (after(leg.askedAt, stop.at) || after(leg.bridgedAt, stop.at)))
      .map((leg) => `${stop.to} ${leg.askedAt} after STOP at ${stop.at}`)),
    stopsRecorded: f.stops.filter((stop) => stop.consent === "consented").map((stop) => `${stop.to} still consented`),
    oneBridgePerRep: overlaps,
    abandonedMatchesLedger: ledgerAbandoned === abandoned ? [] : [`v2 abandoned ${abandoned}, stand-in ledger ${ledgerAbandoned}`],
    // Chaos that never fired proves nothing: say so instead of passing. No chaos asks for no ambiguous create.
    ambiguousExercised: f.chaos > 0 && f.ambiguousCreates === 0 ? [`chaos ${f.chaos} but no ambiguous call.create reached the stand-in ledger`] : [],
    noWebFailure: [...f.hooks.filter((h) => h.failed).map((h) => `${h.verb} hook ${h.sid} failed`), ...(f.web5xx > 0 ? [`${f.web5xx} own requests answered 5xx`] : [])],
  };
}

type Json = Record<string, unknown>;
const sign = (token: string, url: string, form: URLSearchParams) =>
  createHmac("sha1", token).update(url + [...form].sort(([a], [b]) => Number(a > b) - Number(a < b)).map(([k, v]) => k + v).join("")).digest("base64");
const p95 = (ms: number[]) => ms.length ? ms.toSorted((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1]! : 0;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
/**
 * Waits for the driver and its background tasks together. If any fails, `quit` is aborted and every task is
 * awaited before the error is thrown, so nothing outlives the caller's database connection.
 */
export async function together(quit: AbortController, tasks: Promise<unknown>[]): Promise<void> {
  try {
    await Promise.all(tasks);
  } catch (error) {
    quit.abort();
    await Promise.allSettled(tasks);
    throw error;
  }
}
const SETTLED = ["done", "failed", "cancelled"];

/**
 * Real dialer stress: the pinned v2 web and worker place legs on the real `twilio` lane against the stand-in; the
 * driver plays only what no provider owns (each rep's press, talk and hang-up, and STOP texts), then reconciles
 * PostgreSQL with the stand-in's own call records and the callbacks the gateway ledgered.
 *
 * Needs from the stack: `run/keys.json`, `run/scenario.json` with `chaos` set from `--chaos` and at least `--calls`
 * callable people, the seeded workspace with its three teammate API keys (first is admin) and a world clock inside
 * calling hours; the gateway's `hook` ledger lines in `run/truth.jsonl`; and a stand-in that (a) takes a rep leg as
 * `POST Calls.json` with `To=client:<account>`, `workspace`, `round`, answers `{sid}`, posts the voice hook with
 * `From=client:<account>` and follows its TwiML, and ends it on `POST Calls/<sid>.json Status=completed`, (b) uses
 * the same conference SID for the rep and the winner, (c) lists calls with `to`, `price` and `next_page_uri`.
 */
export async function stress(config: RunConfig, options: StressOptions, cancel?: AbortSignal): Promise<StressReport> {
  const keys = JSON.parse(await readFile(`${config.runDir}/keys.json`, "utf8")) as SandboxKeys;
  const scenario = JSON.parse(await readFile(`${config.runDir}/scenario.json`, "utf8")) as Scenario;
  if (options.reps > 3) throw new Error("the stack has three teammate keys, so at most three reps");
  if (Math.abs(scenario.chaos.ambiguousCreate - options.chaos) > 1e-9) {
    throw new Error("the scenario's chaos was not set from --chaos; the stand-in would not misbehave as asked");
  }
  const sql = postgres(config.databaseUrl, { max: 6, onnotice: () => {} });
  const web = new URL(config.publicUrl).origin;
  const origin = `http://127.0.0.1:${config.gatewayPort}`;
  const account = `/2010-04-01/Accounts/${keys.env.TWILIO_ACCOUNT_SID}`;
  const auth = `Basic ${Buffer.from(`${keys.env.TWILIO_API_KEY_SID}:${keys.env.STORED_TWILIO_KEY_SECRET}`).toString("base64")}`;
  const hookMs: number[] = [];
  let web5xx = 0;
  const quit = new AbortController();
  cancel?.addEventListener("abort", () => quit.abort(cancel.reason), { once: true });
  cancel?.throwIfAborted();
  const within = (ms: number) => AbortSignal.any([AbortSignal.timeout(ms), quit.signal]);
  const idle = (ms: number) => sleep(ms, undefined, { signal: quit.signal });

  const standIn = async (path: string, form?: Record<string, string>): Promise<Json> => {
    const response = await fetch(`${origin}${account}${path}`, {
      method: form ? "POST" : "GET", headers: { authorization: auth, "x-dw-host": "api.twilio.com" },
      ...(form ? { body: new URLSearchParams(form) } : {}), redirect: "error", signal: within(30_000),
    });
    if (!response.ok) throw new Error(`stand-in ${path} answered ${response.status}`);
    return await response.json() as Json;
  };
  const tool = async (bearer: string, name: string, args: Json): Promise<Json> => {
    const response = await fetch(`${web}/mcp`, {
      method: "POST", signal: within(120_000),
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${bearer}`,
        "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": name },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "dripworld-stress", version: "1" } } } }),
    });
    if (response.status >= 500) web5xx++;
    const raw = await response.text();
    if (response.status !== 200) throw new Error(`mcp ${name} answered ${response.status}`);
    const { result } = JSON.parse(/^data: (.+)$/m.exec(raw)?.[1] ?? raw) as { result: { content: { text: string }[] } };
    return JSON.parse(result.content[0]!.text) as Json;
  };
  const hook = async (path: string, form: Record<string, string>): Promise<number> => {
    const url = `${web}${path}`;
    const body = new URLSearchParams(form);
    const started = performance.now();
    const response = await fetch(url, { method: "POST", body, redirect: "manual", signal: within(30_000), headers: {
      "x-twilio-signature": sign(keys.env.STORED_TWILIO_AUTH_TOKEN!, url, body), "x-azure-fdid": keys.env.FRONT_DOOR_ID ?? "dripworld" } });
    hookMs.push(performance.now() - started);
    await response.arrayBuffer();
    if (response.status >= 500) web5xx++;
    return response.status;
  };

  try {
    const [teammate] = await sql<{ workspace: string }[]>`
      select workspace_id as workspace from account where kind = 'api_key' and handle = ${digest(keys.teammateKeys[0])}`;
    if (!teammate) throw new Error("the first teammate key is not seeded");
    const ws = teammate.workspace;
    const reps = await Promise.all(keys.teammateKeys.slice(0, options.reps).map(async (key) => {
      const [row] = await sql<{ rep: string }[]>`select owner_id as rep from account where kind = 'api_key' and handle = ${digest(key)}`;
      if (!row) throw new Error("a teammate key is not seeded");
      return { key, id: row.rep };
    }));

    const callable = scenario.people.filter((person) => /^\+\d{8,15}$/.test(person.phone) && !person.private.optedOut &&
      !scenario.companies.some((company) => company.id === person.companyId && company.private.barred));
    const seen = new Set<string>();
    const cast = callable.filter((person) => !seen.has(person.phone) && seen.add(person.phone)).slice(0, options.calls);
    if (cast.length < options.calls) throw new Error(`the scenario has ${cast.length} distinct callable phones; --calls ${options.calls} needs that many`);
    const rows = cast.map((person) => ({ id: person.id, name: person.name, phone: person.phone }));
    // A calling number takes CALLS_DAY (60) calls a day and the world clock does not cross a day here.
    const numbers = Array.from({ length: Math.min(100, Math.max(5, options.lines * options.reps * 2, Math.ceil(options.calls * 2 / 60))) },
      (_, n) => `+1415557${String(n).padStart(4, "0")}`);
    // Only the dialer seat may use the dialer (seed.ts gives two of the three members the recruiter seat), and no
    // key can change a seat, so the rows no key can create are written the way seed.ts writes them.
    await sql.begin(async (tx) => {
      await tx`select set_config('app.workspace_id', ${ws}::text, true)`;
      await tx`update account set data = data || '{"seat": "dialer"}'::jsonb
        where workspace_id = ${ws}::uuid and kind = 'user' and id in ${tx(reps.map((rep) => rep.id))}`;
      await tx`with made as (
          insert into person (id, workspace_id, kind, status, name, data, updated_at)
          select uuidv7(), ${ws}::uuid, 'contact', 'active', v.name, jsonb_build_object('dw', v.id), now()
          from jsonb_to_recordset(${tx.json(rows)}) as v(id text, name text) returning id, data->>'dw' as dw)
        insert into identity (workspace_id, kind, handle, person_id, status, consent, data, created_at, updated_at)
        select ${ws}::uuid, 'phone', v.phone, m.id, 'unverified', 'consented', '{"rank": 0}'::jsonb, now(), now()
        from made m join jsonb_to_recordset(${tx.json(rows)}) as v(id text, phone text) on v.id = m.dw`;
      await tx`insert into account (id, workspace_id, owner_id, kind, status, handle, data, updated_at)
        select uuidv7(), ${ws}::uuid, null, 'phone', 'active', n, '{"text_ready": true, "rest_until": null, "heard": null}', now()
        from jsonb_array_elements_text(${tx.json(numbers)}) n on conflict do nothing`;
    });
    const seated = await sql<{ n: number }[]>`select count(*)::int as n from account
      where workspace_id = ${ws}::uuid and kind = 'user' and data->>'seat' = 'dialer' and id in ${sql(reps.map((rep) => rep.id))}`;
    if (seated[0]!.n !== reps.length) throw new Error("not every rep holds the dialer seat");
    const queued = await sql<{ id: string; phone: string }[]>`
      select p.id, i.handle as phone from person p join identity i on i.person_id = p.id and i.kind = 'phone'
      where p.workspace_id = ${ws}::uuid and p.data->>'dw' = any(array(select jsonb_array_elements_text(${sql.json(cast.map((person) => person.id))}))) order by i.handle`;
    for (const [n, rep] of reps.entries()) {
      const mine = queued.filter((_, at) => at % reps.length === n).map((person) => person.id);
      for (let at = 0; at < mine.length; at += 500) {
        const added = await tool(reps[0]!.key, "act", { workspace: ws, name: "dialer.add", input: { personIds: mine.slice(at, at + 500), ownerId: rep.id } });
        if ("ok" in added && added.ok === false) throw new Error(`dialer.add refused: ${JSON.stringify(added)}`);
      }
    }

    // STOP texts arrive through the real inbound-text hook while rounds are running.
    const stopCount = Math.ceil(options.calls * options.chaos / 10);
    const stopped = Array.from({ length: stopCount }, (_, n) => queued[Math.floor(n * queued.length / stopCount)]!);
    const stops: Facts["stops"] = [];
    const started = performance.now();
    let probing = true;
    let elapsedMin = 0;
    const stopper = (async () => {
      for (const [n, person] of stopped.entries()) {
        await idle(n === 0 ? 1000 : 3000);
        const status = await hook("/hooks/twilio/text", { MessageStatus: "received", MessageSid: `SM${randomUUID().replaceAll("-", "")}`,
          From: person.phone, To: numbers[0]!, Body: "STOP", NumMedia: "0", OptOutType: "STOP" });
        if (status >= 500) throw new Error(`STOP text answered ${status}`);
        const [{ now }] = await sql<{ now: Date }[]>`select now()`;
        stops.push({ to: person.phone, at: now.toISOString(), consent: "" });
      }
    })();
    const prober = (async () => {
      const unknown = randomUUID();
      while (probing) {
        await hook(`/hooks/twilio/${ws}/wait?round=${unknown}`, { CallSid: `CA${"0".repeat(32)}` });
        await idle(250);
      }
    })();

    const until = async (what: string, ms: number, done: () => Promise<boolean>) => {
      for (const end = Date.now() + ms; Date.now() < end; await idle(250)) if (await done()) return;
      throw new Error(`timed out waiting for ${what}`);
    };
    const drive = async (rep: { key: string; id: string }) => {
      while (!quit.signal.aborted) {
        const [id] = (await tool(rep.key, "ids", { count: 1 })).ids as string[];
        const press = await tool(rep.key, "act", { workspace: ws, name: "dialer.start", input: { id, lines: options.lines, callIds: [], ownerId: rep.id } });
        if (press.status !== "started") {
          if (press.reason === "nobody_due" || press.status === "skipped") return;
          throw new Error(`dialer.start refused: ${JSON.stringify(press)}`);
        }
        // The rep leg is the account v2 recorded on the round, whichever account the key resolves to.
        const [{ caller }] = await sql<{ caller: string }[]>`select data->>'rep' as caller from run where id = ${id}::uuid`;
        const call = await standIn("/Calls.json", { To: `client:${caller}`, From: `client:${caller}`, workspace: ws, round: id });
        const roundState = () => sql<{ status: string; bridged: boolean }[]>`
          select r.status, exists (select from activity a where a.run_id = r.id and a.data->>'bridged_at' is not null) as bridged
          from run r where r.id = ${id}::uuid`;
        let talked = false;
        await until(`round ${id}`, 600_000, async () => {
          const [round] = await roundState();
          if (!round) return false;
          if (round.bridged && !talked) {
            talked = true;
            await idle(500 + Math.random() * 1500);
            await standIn(`/Calls/${String(call.sid)}.json`, { Status: "completed" });
          }
          return SETTLED.includes(round.status);
        });
        if (!talked) await standIn(`/Calls/${String(call.sid)}.json`, { Status: "completed" });
      }
    };
    const driven = Promise.all(reps.map(drive)).then(() => {
      probing = false;
      elapsedMin = (performance.now() - started) / 60_000;
    });
    await together(quit, [driven, stopper, prober]);
    quit.signal.throwIfAborted();

    // A create with no answer is recovered or closed only after OVERDUE (90 s of world time), so wait that out.
    await until("every leg to end and every hold to settle", 300_000, async () => {
      const [open] = await sql<{ open: number }[]>`
        select (select count(*) from activity a join run r on r.id = a.run_id and r.kind = 'dial'
            where a.workspace_id = ${ws}::uuid and a.kind = 'call' and a.data->>'asked_at' is not null and a.data->>'end' is null)
          + (select count(*) from run where workspace_id = ${ws}::uuid and kind = 'dial' and status in ('requested', 'running'))
          + (select count(*) from spend where workspace_id = ${ws}::uuid and status = 'held') as open`;
      return Number(open!.open) === 0;
    });

    const placed: Placed[] = [];
    for (let next: string | null = "/Calls.json?PageSize=1000"; next !== null;) {
      const page = await standIn(next);
      for (const call of page.calls as { sid: string; to: string; direction: string; price: string | null }[]) {
        placed.push({ sid: call.sid, to: call.to, direction: call.direction, price: call.price ?? null });
      }
      const more = page.next_page_uri;
      if (typeof more === "string" && more !== "") {
        // The Basic credential goes only to this exact provider origin and account, never to a URL the provider names.
        const target = new URL(more, origin);
        if (target.origin !== origin || !target.pathname.startsWith(`${account}/Calls.json`)) throw new Error(`stand-in paged outside itself: ${more}`);
        next = `${target.pathname.slice(account.length)}${target.search}`;
      } else next = null;
    }
    const legs = await sql<Leg[]>`
      select a.id, a.run_id as round, a.person_id as person, a.data->>'to' as to, a.data->>'sid' as sid, a.data->>'end' as end,
        a.data->>'asked_at' as "askedAt", a.data->>'bridged_at' as "bridgedAt", a.data->>'ended_at' as "endedAt", a.data->>'rep' as rep
      from activity a join run r on r.id = a.run_id and r.kind = 'dial' where a.workspace_id = ${ws}::uuid and a.kind = 'call'`;
    const rounds = await sql<{ id: string; status: string; abandoned: number; prices: Record<string, string> | null }[]>`
      select id, status, coalesce((data->>'abandoned')::int, 0) as abandoned, data->'prices' as prices
      from run where workspace_id = ${ws}::uuid and kind = 'dial'`;
    const spend = await sql<Facts["spend"]>`select data->>'step' as step, status, amount_usd::text as usd from spend where workspace_id = ${ws}::uuid`;
    const consents = await sql<{ handle: string; consent: string }[]>`
      select handle, consent from identity where workspace_id = ${ws}::uuid and kind = 'phone' and handle = any(array(select jsonb_array_elements_text(${sql.json(stops.map((stop) => stop.to))})))`;
    const ledger = (await readFile(`${config.runDir}/truth.jsonl`, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as
      { kind: string; data: { url?: string; form?: Record<string, string>; status?: number; error?: string; op?: string; ambiguous?: boolean } });
    const ambiguousCreates = ledger.filter((line) => line.kind === "provider" && line.data.op === "call.create" && line.data.ambiguous === true).length;
    const hooks = ledger.filter((line) => line.kind === "hook" && line.data.url !== undefined).map((line): HookLine => ({
      verb: new URL(line.data.url!).pathname.split("/")[4] ?? "", sid: line.data.form?.CallSid ?? "",
      event: line.data.form?.StatusCallbackEvent ?? null, failed: line.data.error !== undefined || (line.data.status ?? 500) >= 500 }));
    const found = reconcile({
      legs, rounds: rounds.map((round) => ({ ...round, prices: round.prices ?? {} })), spend, placed,
      stops: stops.map((stop) => ({ ...stop, consent: consents.find((row) => row.handle === stop.to)?.consent ?? "missing" })),
      hooks, humans: new Set(scenario.people.filter((person) => person.private.pickup.answers === "human").map((person) => person.phone)), web5xx,
      chaos: options.chaos, ambiguousCreates,
    });
    const checks = Object.fromEntries(Object.entries(found).map(([name, broken]) => [name, { count: broken.length, first: broken.slice(0, 20) }]));
    const coverage = { distinctCallable: cast.length, calls: options.calls, chaos: options.chaos, ambiguousCreates };
    await writeFile(`${config.runDir}/stress-evidence.json`, JSON.stringify({ coverage, checks }, null, 2) + "\n");
    return {
      checks: Object.fromEntries(Object.entries(found).map(([name, broken]) => [name, broken.length === 0])),
      hookP95Ms: p95(hookMs), callsPerMinute: placed.filter((call) => call.direction === "outbound-api").length / elapsedMin,
    };
  } finally {
    await sql.end();
  }
}
