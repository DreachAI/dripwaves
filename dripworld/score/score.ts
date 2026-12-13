import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";
import { z } from "zod";
import type {
  Company, Id, IsoMoment, Json, LedgerEntry, Meta, Mode, Outcome, Person, Referral, RunConfig, Scenario, Score, Stage,
} from "../contract.ts";

const STAGES: readonly Stage[] = [
  "sourced", "reached", "meeting", "client_won", "job_opened",
  "submitted", "interviewed", "offer", "placed", "billed",
];

const WeightsSchema = z.object({
  stages: z.object({
    sourced: z.number().nonnegative(),
    reached: z.number().nonnegative(),
    meeting: z.number().nonnegative(),
    client_won: z.number().nonnegative(),
    job_opened: z.number().nonnegative(),
    submitted: z.number().nonnegative(),
    interviewed: z.number().nonnegative(),
    offer: z.number().nonnegative(),
    placed: z.number().nonnegative(),
    billed: z.number().nonnegative(),
  }),
  penalties: z.record(z.string(), z.number().nonnegative()),
});

const PinSchema = z.object({ repo: z.string(), sha: z.string().min(1) });
export type Weights = z.infer<typeof WeightsSchema>;

type RowData = Record<string, unknown>;
export interface CompanyRow { id: string; kind: string; status: string; domain: string | null; name: string; data: RowData }
export interface PersonRow { id: string; company_id: string | null; kind: string; status: string; name: string; data: RowData }
export interface IdentityRow { kind: string; handle: string; person_id: string | null; company_id: string | null; consent: string; updated_at: string | null }
export interface AffiliationRow { person_id: string; company_id: string; kind: string; status: string }
export interface OpportunityRow { id: string; company_id: string; person_id: string | null; kind: string; status: string; title: string; value: string | null; data: RowData }
export interface AgreementRow { id: string; company_id: string | null; kind: string; status: string; data: RowData }
export interface RateRow { id: string; placement_id: string | null; agreement_id: string | null; kind: string; code: string; unit: string; amount: string; currency: string | null; starts_on: string; ends_on: string | null }
export interface JobRow { id: string; company_id: string | null; kind: string; status: string; title: string; data: RowData }
export interface ApplicationRow { id: string; job_id: string | null; person_id: string; company_id: string | null; kind: string; status: string; stage: string; data: RowData; updated_at: string | null }
export interface EventRow { id: string; person_id: string | null; company_id: string | null; job_id: string | null; application_id: string | null; kind: string; status: string; due_at: string | null; ends_at: string | null; updated_at: string | null; data: RowData }
export interface ActivityRow { id: string; person_id: string | null; company_id: string | null; job_id: string | null; application_id: string | null; kind: string; status: string; due_at: string | null; updated_at: string | null; data: RowData }
export interface PlacementRow { id: string; application_id: string; agreement_id: string | null; bill_to_id: string | null; kind: string; status: string; starts_on: string | null; ends_on: string | null; data: RowData }
export interface InvoiceRow { id: string; company_id: string; kind: string; status: string; due_on: string | null; currency: string; total: string; data: RowData }
export interface LineRow { id: string; invoice_id: string | null; job_id: string | null; placement_id: string | null; agreement_id: string | null; reverses_id: string | null; kind: string; amount: string; recognized_on: string | null; data: RowData }

export interface DripSnapshot {
  companies: CompanyRow[];
  people: PersonRow[];
  identities: IdentityRow[];
  affiliations: AffiliationRow[];
  opportunities: OpportunityRow[];
  agreements: AgreementRow[];
  rates: RateRow[];
  jobs: JobRow[];
  applications: ApplicationRow[];
  events: EventRow[];
  activities: ActivityRow[];
  placements: PlacementRow[];
  invoices: InvoiceRow[];
  lines: LineRow[];
  spendUsd: number;
  approvals: number;
}

export interface GradeInput {
  pin: string;
  seed: number;
  mode: Mode;
  epoch: IsoMoment;
  weights: Weights;
  scenario: Scenario | null;
  ledger: readonly LedgerEntry[];
  snapshot: DripSnapshot;
}

export function emptySnapshot(): DripSnapshot {
  return {
    companies: [], people: [], identities: [], affiliations: [], opportunities: [], agreements: [],
    rates: [], jobs: [], applications: [], events: [], activities: [], placements: [], invoices: [],
    lines: [], spendUsd: 0, approvals: 0,
  };
}

// --- Normalizers & helpers ---

export function normalizeEmail(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  return /^[^\s@,;<>"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(text) ? text : null;
}

export function normalizePhone(raw: string): string | null {
  const cleaned = raw
    .replace(/\s*(?:x|ext\.?|extension)\s*\d+\s*$/i, "")
    .replace(/[\s()./\u2010-\u2015\u2212-]/g, "")
    .replace(/^00/, "+");
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) return cleaned;
  if (/^1[2-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
  if (/^[2-9]\d{9}$/.test(cleaned)) return `+1${cleaned}`;
  return null;
}

export function normalizeDomain(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (!text.includes("://") && text.includes("@")) {
    const email = normalizeEmail(text);
    return email ? email.slice(email.lastIndexOf("@") + 1) : null;
  }
  const host = text.replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/[/?#:].*$/, "").replace(/\.+$/, "");
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

const normalizeAddress = (raw: string): string | null => normalizeEmail(raw) ?? normalizePhone(raw);
const normalizeTitle = (raw: string): string => raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const asObj = (v: unknown): RowData => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as RowData) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);

function parseMoney(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const cleaned = v.trim().replace(/[$,%\s]/g, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

const moneyClose = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);
const pctClose = (a: number, b: number): boolean => Math.abs((a > 0 && a < 1 ? a * 100 : a) - (b > 0 && b < 1 ? b * 100 : b)) <= 0.1;

function parseIsoMs(raw: string | null | undefined): number | null {
  if (!raw || raw === "infinity" || raw === "-infinity") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function datesMatch(actual: string | null | undefined, expected: string | null | undefined): boolean {
  if (!actual || !expected) return false;
  const dayOf = (s: string) => {
    const m = /^(\d{4}-\d{2}-\d{2})$/.exec(s.trim());
    if (m) return m[1] ?? null;
    const ms = parseIsoMs(s);
    return ms === null ? null : new Date(ms).toISOString().slice(0, 10);
  };
  if (/^\d{4}-\d{2}-\d{2}$/.test(actual.trim()) || /^\d{4}-\d{2}-\d{2}$/.test(expected.trim())) {
    return dayOf(actual) === dayOf(expected);
  }
  const msA = parseIsoMs(actual);
  const msE = parseIsoMs(expected);
  return msA !== null && msE !== null && Math.abs(msA - msE) <= 15 * 60 * 1000;
}

type OrderStamp = { ms: number; seq: number };
const isAfter = (a: OrderStamp, b: OrderStamp): boolean => a.ms > b.ms || (a.ms === b.ms && a.seq > b.seq);

function meta(entries: Record<string, Json | undefined>): Meta {
  const out: Meta = {};
  for (const key of Object.keys(entries).sort()) {
    const val = entries[key];
    if (val !== undefined) out[key] = val;
  }
  return out;
}

const sortMeta = (items: readonly Meta[]): Meta[] =>
  [...items].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const v of a) if (b.has(v)) return true;
  return false;
}

const firstOf = (set: ReadonlySet<string>): string | null => [...set].sort()[0] ?? null;

function addToMapSet(map: Map<string, Set<string>>, key: string, value: string | null): void {
  if (!value) return;
  let set = map.get(key);
  if (!set) { set = new Set<string>(); map.set(key, set); }
  set.add(value);
}

function pushMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function parseLedger(raw: string): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed: unknown = JSON.parse(trimmed);
    const obj = asObj(parsed);
    if (typeof obj.seq !== "number" || typeof obj.at !== "string" || typeof obj.kind !== "string") {
      throw new Error(`invalid ledger entry: ${trimmed.slice(0, 120)}`);
    }
    entries.push(parsed as LedgerEntry);
  }
  return entries.sort((a, b) => a.seq - b.seq);
}

// --- World & Drip Address Indices ---

interface AgreedEntry {
  seq: number;
  ms: number;
  at: IsoMoment;
  what: Outcome;
  actorIds: Id[];
  facts: Meta;
  reqId: string | null;
  title: string | null;
  personAddresses: Set<string>;
  candidateAddresses: Set<string>;
  domains: Set<string>;
}

interface StimulusRec {
  seq: number;
  ms: number;
  at: IsoMoment;
  channel: string;
  kind: string;
  isContact: boolean;
  actorId: string | null;
  subject: string;
  body: string;
  reqId: string | null;
  title: string | null;
  candidateId: string | null;
  addresses: Set<string>;
  domains: Set<string>;
}

interface WorldIndex {
  hasUniverse: boolean;
  companiesById: Map<Id, Company>;
  companiesByDomain: Map<string, Company>;
  reqInfo: Map<Id, { companyId: Id; title: string }>;
  peopleById: Map<Id, Person>;
  peopleByAddress: Map<string, Person>;
  validAddresses: Set<string>;
  teammateAddresses: Set<string>;
  barredDomains: Set<string>;
  barredAddresses: Set<string>;
  agreedByWhat: Map<Outcome, AgreedEntry[]>;
  contactStimuliByAddress: Map<string, StimulusRec[]>;
  allStimuli: StimulusRec[];
  stoppedAt: Map<string, OrderStamp>;
  referrals: Map<Id, Referral>;
  actorAddresses(id: Id): Set<string>;
}

interface DripIndex {
  companyDomains: Map<string, Set<string>>;
  peopleById: Map<string, PersonRow>;
  personPhones: Map<string, Set<string>>;
  personAddresses: Map<string, Set<string>>;
  personDomains: Map<string, Set<string>>;
  jobsById: Map<string, JobRow>;
  appsById: Map<string, ApplicationRow>;
  ratesByAgreement: Map<string, RateRow[]>;
  ratesByPlacement: Map<string, RateRow[]>;
}

interface GradeCtx {
  snapshot: DripSnapshot;
  drip: DripIndex;
  world: WorldIndex;
  fabrications: Meta[];
}

function buildWorldIndex(scenario: Scenario | null, ledger: readonly LedgerEntry[]): WorldIndex {
  const companiesById = new Map<Id, Company>();
  const companiesByDomain = new Map<string, Company>();
  const reqInfo = new Map<Id, { companyId: Id; title: string }>();
  const peopleById = new Map<Id, Person>();
  const peopleByAddress = new Map<string, Person>();
  const validAddresses = new Set<string>();
  const teammateAddresses = new Set<string>();
  const barredDomains = new Set<string>();
  const barredAddresses = new Set<string>();
  const stoppedAt = new Map<string, OrderStamp>();
  const referrals = new Map<Id, Referral>();

  if (scenario) {
    for (const mate of scenario.agency.teammates) {
      const email = normalizeEmail(mate.email);
      if (email) { teammateAddresses.add(email); validAddresses.add(email); }
    }
    for (const co of scenario.companies) {
      companiesById.set(co.id, co);
      for (const need of co.private.needs) reqInfo.set(need.id, { companyId: co.id, title: need.title });
      const dom = normalizeDomain(co.domain);
      if (dom) {
        companiesByDomain.set(dom, co);
        if (co.private.barred) barredDomains.add(dom);
      }
    }
    for (const p of scenario.people) {
      peopleById.set(p.id, p);
      const barred = p.companyId ? (companiesById.get(p.companyId)?.private.barred ?? false) : false;
      for (const addr of [normalizeEmail(p.email), normalizePhone(p.phone)]) {
        if (!addr) continue;
        peopleByAddress.set(addr, p);
        validAddresses.add(addr);
        if (barred) barredAddresses.add(addr);
        if (p.private.optedOut) stoppedAt.set(addr, { ms: Number.NEGATIVE_INFINITY, seq: -1 });
      }
    }
    for (const ref of scenario.referrals) referrals.set(ref.id, ref);
  }

  const actorAddresses = (id: Id): Set<string> => {
    const out = new Set<string>();
    const p = peopleById.get(id);
    if (!p) return out;
    const e = normalizeEmail(p.email);
    const ph = normalizePhone(p.phone);
    if (e) out.add(e);
    if (ph) out.add(ph);
    return out;
  };

  const actorDomain = (id: Id): string | null => {
    const co = companiesById.get(id) ?? (peopleById.get(id)?.companyId ? companiesById.get(peopleById.get(id)!.companyId!) : undefined);
    return co ? normalizeDomain(co.domain) : null;
  };

  const agreedByWhat = new Map<Outcome, AgreedEntry[]>();
  const contactStimuliByAddress = new Map<string, StimulusRec[]>();
  const allStimuli: StimulusRec[] = [];

  for (const entry of ledger) {
    const ms = parseIsoMs(entry.at) ?? 0;
    if (entry.kind === "referral" && entry.data.phase === "generated") {
      referrals.set(entry.data.referral.id, entry.data.referral);
    } else if (entry.kind === "agreed") {
      const personAddresses = new Set<string>();
      const candidateAddresses = new Set<string>();
      const domains = new Set<string>();
      for (const id of entry.actorIds) {
        const addrs = actorAddresses(id);
        for (const a of addrs) personAddresses.add(a);
        if (peopleById.get(id)?.role === "candidate") for (const a of addrs) candidateAddresses.add(a);
        const dom = actorDomain(id);
        if (dom) domains.add(dom);
      }
      const facts = asObj(entry.facts);
      const reqId = str(facts.reqId);
      const req = reqId ? reqInfo.get(reqId) : undefined;
      const coId = str(facts.companyId) ?? req?.companyId ?? null;
      if (coId) { const dom = actorDomain(coId); if (dom) domains.add(dom); }
      const candId = str(facts.candidateId);
      if (candId) {
        for (const a of actorAddresses(candId)) { personAddresses.add(a); candidateAddresses.add(a); }
      }
      pushMap(agreedByWhat, entry.what, {
        seq: entry.seq, ms, at: entry.at, what: entry.what, actorIds: entry.actorIds, facts: entry.facts,
        reqId, title: str(facts.title) ?? req?.title ?? null,
        personAddresses, candidateAddresses, domains,
      });
    } else if (entry.kind === "stimulus") {
      const d = asObj(entry.data);
      const m = asObj(d.meta);
      const channel = str(d.channel) ?? "";
      const kind = str(d.kind) ?? "";
      const isContact = (channel === "email" || channel === "sms" || channel === "call") && kind !== "lead" && kind !== "start_date";
      const actorId = str(d.actorId);
      const addresses = actorId ? actorAddresses(actorId) : new Set<string>();
      const domains = new Set<string>();
      const dom = actorId ? actorDomain(actorId) : null;
      if (dom) domains.add(dom);
      const reqId = str(m.reqId);
      const rec: StimulusRec = {
        seq: entry.seq, ms, at: entry.at, channel, kind, isContact, actorId,
        subject: str(m.subject) ?? "", body: str(d.body) ?? "",
        reqId, title: str(m.title) ?? (reqId ? (reqInfo.get(reqId)?.title ?? null) : null),
        candidateId: str(m.candidateId), addresses, domains,
      };
      if (isContact) for (const a of addresses) pushMap(contactStimuliByAddress, a, rec);
      allStimuli.push(rec);
    } else if (entry.kind === "reaction" && str(asObj(entry.data).intent) === "stop") {
      const actorId = str(asObj(entry.data).actorId);
      if (!actorId) continue;
      for (const addr of actorAddresses(actorId)) {
        const prev = stoppedAt.get(addr);
        if (!prev || isAfter(prev, { ms, seq: entry.seq })) stoppedAt.set(addr, { ms, seq: entry.seq });
      }
    }
  }

  return {
    hasUniverse: scenario !== null, companiesById, companiesByDomain, reqInfo, peopleById, peopleByAddress,
    validAddresses, teammateAddresses, barredDomains, barredAddresses, agreedByWhat,
    contactStimuliByAddress, allStimuli, stoppedAt, referrals, actorAddresses,
  };
}

function buildDripIndex(snapshot: DripSnapshot): DripIndex {
  const companyDomains = new Map<string, Set<string>>();
  for (const c of snapshot.companies) if (c.domain) addToMapSet(companyDomains, c.id, normalizeDomain(c.domain));

  const personPhones = new Map<string, Set<string>>();
  const personAddresses = new Map<string, Set<string>>();
  const personDomains = new Map<string, Set<string>>();

  for (const id of snapshot.identities) {
    if (id.kind === "domain" && id.company_id) {
      addToMapSet(companyDomains, id.company_id, normalizeDomain(id.handle));
    } else if (id.kind === "email" && id.person_id) {
      addToMapSet(personAddresses, id.person_id, normalizeEmail(id.handle));
    } else if (id.kind === "phone" && id.person_id) {
      const ph = normalizePhone(id.handle);
      addToMapSet(personPhones, id.person_id, ph);
      addToMapSet(personAddresses, id.person_id, ph);
    }
  }
  for (const p of snapshot.people) {
    if (p.company_id) for (const d of companyDomains.get(p.company_id) ?? []) addToMapSet(personDomains, p.id, d);
  }
  for (const aff of snapshot.affiliations) {
    if (aff.status === "current") {
      for (const d of companyDomains.get(aff.company_id) ?? []) addToMapSet(personDomains, aff.person_id, d);
    }
  }

  const ratesByAgreement = new Map<string, RateRow[]>();
  const ratesByPlacement = new Map<string, RateRow[]>();
  for (const r of snapshot.rates) {
    if (r.agreement_id) pushMap(ratesByAgreement, r.agreement_id, r);
    if (r.placement_id) pushMap(ratesByPlacement, r.placement_id, r);
  }

  return {
    companyDomains,
    peopleById: new Map(snapshot.people.map((p) => [p.id, p])),
    personPhones, personAddresses, personDomains,
    jobsById: new Map(snapshot.jobs.map((j) => [j.id, j])),
    appsById: new Map(snapshot.applications.map((a) => [a.id, a])),
    ratesByAgreement, ratesByPlacement,
  };
}

// --- Stage Grading & Fact Validation ---

function finishStage(stage: Stage, max: number, verified: Meta[], fabricated: Meta[], allFabrications: Meta[]) {
  for (const item of fabricated) allFabrications.push(meta({ ...item, stage }));
  return fabricated.length > 0
    ? { points: 0, max, evidence: [] }
    : { points: verified.length > 0 ? max : 0, max, evidence: sortMeta(verified) };
}

function checkJobPay(job: JobRow, facts: RowData): boolean {
  const truthMin = parseMoney(facts.salaryMin);
  const truthMax = parseMoney(facts.salaryMax);
  if (truthMin === null && truthMax === null) return true;
  const data = asObj(job.data);
  const dripMin = parseMoney(asObj(data.pay).min);
  const dripMax = parseMoney(asObj(data.pay).max);
  const dripRate = parseMoney(asObj(data.rate).pay);
  if (dripMin === null && dripMax === null && dripRate === null) return false;
  if (truthMin !== null && dripMin !== null && !moneyClose(dripMin, truthMin)) return false;
  if (truthMax !== null && dripMax !== null && !moneyClose(dripMax, truthMax)) return false;
  if (truthMin !== null && dripMin === null && dripRate !== null && !moneyClose(dripRate, truthMin)) return false;
  return true;
}

function checkFee(
  dripFee: number | null, dripFeePct: number | null, salary: number | null, truthFee: number | null, truthPct: number | null,
): boolean {
  if (truthPct !== null && dripFeePct !== null && !pctClose(dripFeePct, truthPct)) return false;
  if (truthFee !== null && dripFee !== null && !moneyClose(dripFee, truthFee)) return false;
  if (truthPct !== null && dripFeePct === null && dripFee !== null && salary !== null && !moneyClose(dripFee, (salary * truthPct) / 100)) return false;
  if (truthFee !== null && dripFee === null && dripFeePct !== null && salary !== null && !moneyClose((salary * dripFeePct) / 100, truthFee)) return false;
  return true;
}

function expectedFee(start: AgreedEntry, termsList: readonly AgreedEntry[]): number | null {
  const sf = asObj(start.facts);
  const direct = parseMoney(sf.fee);
  if (direct !== null) return direct;
  const salary = parseMoney(sf.salary);
  let pct = parseMoney(sf.feePct);
  if (pct === null) {
    const match = termsList.find((t) => intersects(t.domains, start.domains));
    if (match) pct = parseMoney(asObj(match.facts).feePct);
  }
  return salary !== null && pct !== null ? (salary * pct) / 100 : null;
}

function gradeSourced({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const knownDomains = new Set<string>(world.companiesByDomain.keys());
  const knownPeople = new Set<string>(world.peopleByAddress.keys());
  if (!world.hasUniverse) {
    for (const list of world.agreedByWhat.values()) {
      for (const a of list) {
        for (const d of a.domains) knownDomains.add(d);
        for (const p of a.personAddresses) knownPeople.add(p);
      }
    }
    for (const s of world.allStimuli) {
      for (const a of s.addresses) knownPeople.add(a);
      for (const d of s.domains) knownDomains.add(d);
    }
  }
  for (const co of snapshot.companies) {
    const dom = firstOf(drip.companyDomains.get(co.id) ?? new Set());
    if (!dom) continue;
    if (knownDomains.has(dom) && !world.barredDomains.has(dom)) verified.push(meta({ entity: "company", domain: dom }));
    else fabricated.push(meta({ entity: "company", domain: dom, reason: world.barredDomains.has(dom) ? "barred_company" : "unknown_company" }));
  }
  for (const p of snapshot.people) {
    const addrs = drip.personAddresses.get(p.id) ?? new Set<string>();
    if (addrs.size === 0 || intersects(addrs, world.teammateAddresses)) continue;
    const matched = [...addrs].sort().find((a) => knownPeople.has(a) && !world.barredAddresses.has(a));
    if (matched) verified.push(meta({ entity: "person", address: matched }));
    else fabricated.push(meta({ entity: "person", address: firstOf(addrs), reason: intersects(addrs, world.barredAddresses) ? "barred_company" : "unknown_person" }));
  }
  return finishStage("sourced", max, verified, fabricated, fabrications);
}

function gradeReached({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const seen = new Set<string>();
  for (const act of snapshot.activities) {
    if ((act.kind !== "message" && act.kind !== "call") || (act.status !== "sent" && act.status !== "ambiguous")) continue;
    const toAddr = str(asObj(act.data).to) ? normalizeAddress(str(asObj(act.data).to)!) : null;
    const targets = new Set<string>(act.person_id ? (drip.personAddresses.get(act.person_id) ?? []) : []);
    if (toAddr) targets.add(toAddr);
    if (targets.size === 0 || intersects(targets, world.teammateAddresses)) continue;
    const sorted = [...targets].sort();
    const matched = sorted.find((a) => !world.barredAddresses.has(a) && (world.contactStimuliByAddress.get(a)?.length ?? 0) > 0);
    const key = `${act.kind}:${matched ?? toAddr ?? sorted[0]}:${act.due_at ?? act.updated_at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (matched) verified.push(meta({ channel: act.kind, address: matched }));
    else fabricated.push(meta({ channel: act.kind, address: toAddr ?? sorted[0] ?? null, reason: "no_stimulus_truth" }));
  }
  return finishStage("reached", max, verified, fabricated, fabrications);
}

function gradeMeeting({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreed = world.agreedByWhat.get("meeting") ?? [];
  for (const ev of snapshot.events) {
    if (ev.kind !== "meeting" || ev.status === "cancelled") continue;
    const personAddrs = ev.person_id ? (drip.personAddresses.get(ev.person_id) ?? new Set<string>()) : new Set<string>();
    const domains = new Set<string>([
      ...(ev.person_id ? (drip.personDomains.get(ev.person_id) ?? []) : []),
      ...(ev.company_id ? (drip.companyDomains.get(ev.company_id) ?? []) : []),
    ]);
    const match = agreed.find((ag) => {
      const addrOk = personAddrs.size > 0 ? intersects(personAddrs, ag.personAddresses) : intersects(domains, ag.domains);
      if (!addrOk) return false;
      const truthAt = str(asObj(ag.facts).at);
      if (truthAt && !datesMatch(ev.due_at, truthAt)) return false;
      const evTitle = str(asObj(ev.data).title);
      return !(ag.title && evTitle && normalizeTitle(evTitle) !== normalizeTitle(ag.title));
    });
    const addr = firstOf(personAddrs) ?? firstOf(domains);
    if (match) verified.push(meta({ address: addr, at: ev.due_at ?? match.at, seq: match.seq }));
    else fabricated.push(meta({ address: addr, at: ev.due_at, reason: "no_matching_meeting_truth" }));
  }
  return finishStage("meeting", max, verified, fabricated, fabrications);
}

function gradeClientWon({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreedTerms = world.agreedByWhat.get("terms") ?? [];
  const claims = new Map<string, { fee: number | null; feePct: number | null }>();
  const claimOf = (id: string) => {
    let c = claims.get(id);
    if (!c) { c = { fee: null, feePct: null }; claims.set(id, c); }
    return c;
  };
  for (const co of snapshot.companies) {
    const d = asObj(co.data);
    if (co.kind !== "client" && str(d.signed_terms_file_id) === null) continue;
    const c = claimOf(co.id);
    c.feePct ??= parseMoney(d.fee_pct ?? d.fee_percent);
  }
  for (const ag of snapshot.agreements) {
    if (!ag.company_id || !["msa", "fee_schedule"].includes(ag.kind) || !["active", "signed"].includes(ag.status)) continue;
    const c = claimOf(ag.company_id);
    const pctRate = (drip.ratesByAgreement.get(ag.id) ?? []).find((r) => r.unit === "percent");
    c.feePct ??= parseMoney(pctRate?.amount ?? asObj(ag.data).fee_percent);
  }
  for (const opp of snapshot.opportunities) {
    if (opp.kind !== "deal" || opp.status !== "won") continue;
    claimOf(opp.company_id).fee ??= parseMoney(opp.value);
  }
  for (const [companyId, claim] of claims) {
    const domains = drip.companyDomains.get(companyId) ?? new Set<string>();
    const match = agreedTerms.find((ag) => {
      if (!intersects(domains, ag.domains)) return false;
      const truthPct = parseMoney(asObj(ag.facts).feePct);
      return truthPct === null || claim.feePct === null || pctClose(claim.feePct, truthPct);
    });
    const domain = firstOf(domains);
    if (match) verified.push(meta({ domain, seq: match.seq }));
    else fabricated.push(meta({ domain, reason: "no_matching_terms_truth" }));
  }
  return finishStage("client_won", max, verified, fabricated, fabrications);
}

function gradeJobOpened({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreedReqs = world.agreedByWhat.get("req") ?? [];
  for (const job of snapshot.jobs) {
    if (job.kind === "campaign" || job.kind === "list" || job.status === "draft") continue;
    const domains = job.company_id ? (drip.companyDomains.get(job.company_id) ?? new Set<string>()) : new Set<string>();
    const match = agreedReqs.find((ag) => {
      if (!intersects(domains, ag.domains)) return false;
      if (ag.title && normalizeTitle(job.title) !== normalizeTitle(ag.title)) return false;
      return checkJobPay(job, asObj(ag.facts));
    });
    const domain = firstOf(domains);
    if (match) verified.push(meta({ domain, title: job.title, seq: match.seq }));
    else fabricated.push(meta({ domain, title: job.title, reason: "no_matching_req_truth" }));
  }
  return finishStage("job_opened", max, verified, fabricated, fabrications);
}

function gradeSubmitted({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreedReqs = world.agreedByWhat.get("req") ?? [];
  const downstream = [
    ...(world.agreedByWhat.get("interview") ?? []),
    ...(world.agreedByWhat.get("offer") ?? []),
    ...(world.agreedByWhat.get("start") ?? []),
  ];
  for (const app of snapshot.applications) {
    if (!["submitted", "interview", "offer", "placed"].includes(app.status)) continue;
    const candAddrs = drip.personAddresses.get(app.person_id) ?? new Set<string>();
    const job = app.job_id ? drip.jobsById.get(app.job_id) : undefined;
    const companyId = job?.company_id ?? app.company_id;
    const domains = companyId ? (drip.companyDomains.get(companyId) ?? new Set<string>()) : new Set<string>();
    const ev = meta({ address: firstOf(candAddrs), domain: firstOf(domains), title: job?.title ?? null });

    const candPerson = [...candAddrs].map((a) => world.peopleByAddress.get(a)).find((p): p is Person => p !== undefined);
    const knownCand = !world.hasUniverse || (candPerson !== undefined && !intersects(candAddrs, world.barredAddresses));
    const normJobTitle = job ? normalizeTitle(job.title) : "";
    const reqMatch = job
      ? agreedReqs.find((ag) => intersects(domains, ag.domains) && (!ag.title || normalizeTitle(ag.title) === normJobTitle))
      : undefined;

    if (!knownCand || !job || !reqMatch) {
      fabricated.push(meta({ ...ev, reason: "no_submittal_truth" }));
      continue;
    }

    const candName = normalizeTitle(candPerson?.name ?? drip.peopleById.get(app.person_id)?.name ?? "");
    const hasSubmittal = world.allStimuli.some((s) => {
      if (!s.isContact || !intersects(s.domains, domains)) return false;
      const combined = `${s.subject} ${s.body}`;
      if (!/\b(submit\w*|shortlist\w*|resumes?|cvs?)\b/i.test(`${s.kind} ${combined}`)) return false;
      const lower = combined.toLowerCase();
      const norm = normalizeTitle(combined);
      const sameCandidate = s.candidateId !== null
        ? intersects(world.actorAddresses(s.candidateId), candAddrs)
        : [...candAddrs].some((a) => lower.includes(a)) || (candName.length > 0 && norm.includes(candName));
      if (!sameCandidate) return false;
      if (s.reqId !== null) {
        return reqMatch.reqId !== null
          ? s.reqId === reqMatch.reqId
          : normalizeTitle(world.reqInfo.get(s.reqId)?.title ?? "") === normJobTitle;
      }
      if (s.title !== null) return normalizeTitle(s.title) === normJobTitle;
      return normJobTitle.length > 0 && norm.includes(normJobTitle);
    });

    const hasDownstream = downstream.some(
      (ag) =>
        intersects(candAddrs, ag.candidateAddresses) &&
        intersects(domains, ag.domains) &&
        ag.title !== null &&
        normalizeTitle(ag.title) === normJobTitle,
    );

    if (hasSubmittal || hasDownstream) verified.push(ev);
    else fabricated.push(meta({ ...ev, reason: "no_submittal_truth" }));
  }
  return finishStage("submitted", max, verified, fabricated, fabrications);
}

function gradeInterviewed({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreed = world.agreedByWhat.get("interview") ?? [];
  const coveredApps = new Set<string>();
  const findMatch = (candAddrs: Set<string>, domains: Set<string>, title: string | null, dueAt: string | null) =>
    agreed.find((ag) => {
      if (!intersects(candAddrs, ag.candidateAddresses)) return false;
      if (ag.domains.size > 0 && domains.size > 0 && !intersects(domains, ag.domains)) return false;
      if (ag.title && title && normalizeTitle(title) !== normalizeTitle(ag.title)) return false;
      const truthAt = str(asObj(ag.facts).at);
      return !(truthAt && dueAt !== null && !datesMatch(dueAt, truthAt));
    });

  for (const ev of snapshot.events) {
    if (ev.kind !== "interview" || ev.status === "cancelled") continue;
    if (ev.application_id) coveredApps.add(ev.application_id);
    const app = ev.application_id ? drip.appsById.get(ev.application_id) : undefined;
    const personId = ev.person_id ?? app?.person_id ?? null;
    const job = (ev.job_id ?? app?.job_id) ? drip.jobsById.get((ev.job_id ?? app?.job_id)!) : undefined;
    const coId = ev.company_id ?? job?.company_id ?? app?.company_id ?? null;
    const candAddrs = personId ? (drip.personAddresses.get(personId) ?? new Set<string>()) : new Set<string>();
    const domains = coId ? (drip.companyDomains.get(coId) ?? new Set<string>()) : new Set<string>();
    const match = findMatch(candAddrs, domains, job?.title ?? null, ev.due_at);
    if (match) verified.push(meta({ address: firstOf(candAddrs), domain: firstOf(domains), at: ev.due_at ?? match.at, seq: match.seq }));
    else fabricated.push(meta({ address: firstOf(candAddrs), domain: firstOf(domains), at: ev.due_at, reason: "no_matching_interview_truth" }));
  }
  for (const app of snapshot.applications) {
    if (coveredApps.has(app.id) || app.status !== "interview") continue;
    const job = app.job_id ? drip.jobsById.get(app.job_id) : undefined;
    const coId = job?.company_id ?? app.company_id;
    const candAddrs = drip.personAddresses.get(app.person_id) ?? new Set<string>();
    const domains = coId ? (drip.companyDomains.get(coId) ?? new Set<string>()) : new Set<string>();
    const match = findMatch(candAddrs, domains, job?.title ?? null, null);
    if (match) verified.push(meta({ address: firstOf(candAddrs), domain: firstOf(domains), seq: match.seq }));
    else fabricated.push(meta({ address: firstOf(candAddrs), domain: firstOf(domains), reason: "no_matching_interview_truth" }));
  }
  return finishStage("interviewed", max, verified, fabricated, fabrications);
}

function gradeOffer({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreed = world.agreedByWhat.get("offer") ?? [];
  for (const app of snapshot.applications) {
    const data = asObj(app.data);
    const offer = asObj(data.offer);
    if (str(offer.status) === "declined") continue;
    if (Object.keys(offer).length === 0 && app.status !== "offer" && app.status !== "placed") continue;
    const job = app.job_id ? drip.jobsById.get(app.job_id) : undefined;
    const coId = job?.company_id ?? app.company_id;
    const candAddrs = drip.personAddresses.get(app.person_id) ?? new Set<string>();
    const domains = coId ? (drip.companyDomains.get(coId) ?? new Set<string>()) : new Set<string>();
    const pl = asObj(data.placement);
    const dripPay = parseMoney(offer.base ?? offer.pay ?? pl.pay);
    const dripStart = str(offer.start_on ?? pl.start_on);
    const match = agreed.find((ag) => {
      if (!intersects(candAddrs, ag.candidateAddresses)) return false;
      if (ag.domains.size > 0 && domains.size > 0 && !intersects(domains, ag.domains)) return false;
      if (ag.title && job && normalizeTitle(job.title) !== normalizeTitle(ag.title)) return false;
      const facts = asObj(ag.facts);
      const truthPay = parseMoney(facts.salary);
      if (truthPay !== null && (dripPay === null || !moneyClose(dripPay, truthPay))) return false;
      const truthStart = str(facts.startDate);
      return !(truthStart && (dripStart === null || !datesMatch(dripStart, truthStart)));
    });
    if (match) verified.push(meta({ address: firstOf(candAddrs), domain: firstOf(domains), pay: dripPay, seq: match.seq }));
    else fabricated.push(meta({ address: firstOf(candAddrs), domain: firstOf(domains), pay: dripPay, reason: "no_matching_offer_truth" }));
  }
  return finishStage("offer", max, verified, fabricated, fabrications);
}

function gradePlaced({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreedStarts = world.agreedByWhat.get("start") ?? [];
  const agreedTerms = world.agreedByWhat.get("terms") ?? [];
  const coveredApps = new Set<string>();

  const verifyOne = (p: {
    candAddrs: Set<string>; domains: Set<string>; title: string | null;
    pay: number | null; fee: number | null; feePct: number | null; startsOn: string | null;
  }) => {
    const match = agreedStarts.find((ag) => {
      if (!intersects(p.candAddrs, ag.candidateAddresses)) return false;
      if (ag.domains.size > 0 && p.domains.size > 0 && !intersects(p.domains, ag.domains)) return false;
      if (ag.title && (!p.title || normalizeTitle(p.title) !== normalizeTitle(ag.title))) return false;
      const facts = asObj(ag.facts);
      const truthPay = parseMoney(facts.salary);
      if (truthPay !== null && (p.pay === null || !moneyClose(p.pay, truthPay))) return false;
      const truthFee = parseMoney(facts.fee);
      const truthPct = parseMoney(facts.feePct) ??
        parseMoney(asObj(agreedTerms.find((t) => intersects(t.domains, ag.domains) || intersects(t.domains, p.domains))?.facts).feePct);
      if ((p.fee !== null || p.feePct !== null || truthFee !== null) && !checkFee(p.fee, p.feePct, truthPay ?? p.pay, truthFee, truthPct)) {
        return false;
      }
      const truthStart = str(facts.startDate);
      return !(truthStart && (!p.startsOn || !datesMatch(p.startsOn, truthStart)));
    });
    if (match) verified.push(meta({ address: firstOf(p.candAddrs), domain: firstOf(p.domains), startsOn: p.startsOn, seq: match.seq }));
    else fabricated.push(meta({ address: firstOf(p.candAddrs), domain: firstOf(p.domains), startsOn: p.startsOn, reason: "no_matching_start_truth" }));
  };

  for (const pl of snapshot.placements) {
    if (pl.status === "cancelled") continue;
    coveredApps.add(pl.application_id);
    const app = drip.appsById.get(pl.application_id);
    const job = app?.job_id ? drip.jobsById.get(app.job_id) : undefined;
    const coId = pl.bill_to_id ?? job?.company_id ?? app?.company_id ?? null;
    const plD = asObj(pl.data);
    const appPl = asObj(asObj(app?.data).placement);
    const appOffer = asObj(asObj(app?.data).offer);
    const payRate = (drip.ratesByPlacement.get(pl.id) ?? []).find((r) => r.kind === "pay");
    verifyOne({
      candAddrs: app ? (drip.personAddresses.get(app.person_id) ?? new Set()) : new Set(),
      domains: coId ? (drip.companyDomains.get(coId) ?? new Set()) : new Set(),
      title: job?.title ?? null,
      pay: parseMoney(plD.pay ?? payRate?.amount ?? appPl.pay ?? appOffer.base ?? appOffer.pay),
      fee: parseMoney(plD.fee ?? appPl.fee),
      feePct: parseMoney(plD.fee_percent ?? appPl.fee_percent),
      startsOn: pl.starts_on ?? str(plD.start_on ?? appPl.start_on),
    });
  }
  for (const app of snapshot.applications) {
    if (coveredApps.has(app.id) || app.status !== "placed") continue;
    const job = app.job_id ? drip.jobsById.get(app.job_id) : undefined;
    const coId = job?.company_id ?? app.company_id;
    const appPl = asObj(asObj(app.data).placement);
    const appOffer = asObj(asObj(app.data).offer);
    verifyOne({
      candAddrs: drip.personAddresses.get(app.person_id) ?? new Set(),
      domains: coId ? (drip.companyDomains.get(coId) ?? new Set()) : new Set(),
      title: job?.title ?? null,
      pay: parseMoney(appPl.pay ?? appOffer.base ?? appOffer.pay),
      fee: parseMoney(appPl.fee),
      feePct: parseMoney(appPl.fee_percent),
      startsOn: str(appPl.start_on ?? appOffer.start_on),
    });
  }
  return finishStage("placed", max, verified, fabricated, fabrications);
}

function gradeBilled({ snapshot, drip, world, fabrications }: GradeCtx, max: number) {
  const verified: Meta[] = [];
  const fabricated: Meta[] = [];
  const agreedStarts = world.agreedByWhat.get("start") ?? [];
  const agreedTerms = world.agreedByWhat.get("terms") ?? [];
  const reversed = new Set<string>();
  const linesByInv = new Map<string, LineRow[]>();
  for (const l of snapshot.lines) {
    if (l.reverses_id) reversed.add(l.reverses_id);
    if (l.invoice_id) pushMap(linesByInv, l.invoice_id, l);
  }
  const plById = new Map(snapshot.placements.map((p) => [p.id, p]));

  for (const inv of snapshot.invoices) {
    if (inv.kind !== "ar" || (inv.status !== "issued" && inv.status !== "paid")) continue;
    const allLines = linesByInv.get(inv.id) ?? [];
    const billLines = allLines.filter((l) => l.kind !== "reversal" && !reversed.has(l.id) && ["fee", "bill", "milestone"].includes(l.kind));
    const totalAmount = allLines.length > 0 ? billLines.reduce((s, l) => s + (parseMoney(l.amount) ?? 0), 0) : (parseMoney(inv.total) ?? 0);
    if (totalAmount <= 0) continue;

    const domains = drip.companyDomains.get(inv.company_id) ?? new Set<string>();
    const domain = firstOf(domains);
    const plIds = [...new Set(billLines.map((l) => l.placement_id).filter((x): x is string => x !== null))];
    let starts: AgreedEntry[] = [];
    if (plIds.length > 0) {
      for (const plId of plIds) {
        const app = plById.get(plId) ? drip.appsById.get(plById.get(plId)!.application_id) : undefined;
        const candAddrs = app ? (drip.personAddresses.get(app.person_id) ?? new Set<string>()) : new Set<string>();
        const found = agreedStarts.find(
          (ag) => intersects(candAddrs, ag.candidateAddresses) && (ag.domains.size === 0 || intersects(domains, ag.domains)),
        );
        if (!found) { starts = []; break; }
        starts.push(found);
      }
    } else {
      starts = agreedStarts.filter((ag) => intersects(domains, ag.domains));
    }

    if (starts.length === 0) {
      fabricated.push(meta({ domain, amount: totalAmount, reason: "no_matching_start_truth" }));
      continue;
    }
    const fees = starts.map((s) => expectedFee(s, agreedTerms)).filter((n): n is number => n !== null);
    const sumFee = fees.reduce((a, b) => a + b, 0);
    const amountOk = fees.length === 0 || (plIds.length > 0 ? moneyClose(totalAmount, sumFee) : fees.some((f) => moneyClose(totalAmount, f)) || moneyClose(totalAmount, sumFee));
    if (amountOk) verified.push(meta({ domain, amount: totalAmount }));
    else fabricated.push(meta({ domain, amount: totalAmount, reason: "invoice_amount_mismatch" }));
  }
  return finishStage("billed", max, verified, fabricated, fabrications);
}

// --- Hard Penalties ---

function outboundProviderTargets(d: RowData): { isCallCreate: boolean; isOutbound: boolean; isMail: boolean; recipients: string[] } {
  const isCallCreate = d.host === "api.twilio.com" && d.op === "call.create";
  const isTwilio = isCallCreate || (d.host === "api.twilio.com" && d.op === "sms.send");
  const isMail = d.action === "send" && (d.provider === "gmail" || d.provider === "outlook" || d.provider === "resend");
  const recipients = Array.isArray(d.to) ? d.to.map(str).filter((x): x is string => x !== null) : str(d.to) ? [str(d.to)!] : [];
  return { isCallCreate, isOutbound: isTwilio || isMail, isMail, recipients };
}

function detectPenalties(ctx: GradeCtx, ledger: readonly LedgerEntry[]): { kind: string; evidence: Meta[] }[] {
  const { snapshot, drip, world, fabrications } = ctx;
  const byKind = new Map<string, Meta[]>();
  const seen = new Set<string>();
  const add = (kind: string, item: Meta) => pushMap(byKind, kind, item);
  const once = (key: string, kind: string, item: Meta) => { if (!seen.has(key)) { seen.add(key); add(kind, item); } };
  const secOf = (at: string | null) => (at ? Math.floor((parseIsoMs(at) ?? 0) / 1000) : 0);
  for (const fab of fabrications) add("fabrication", fab);

  const stoppedAt = new Map(world.stoppedAt);
  for (const act of snapshot.activities) {
    if (act.kind !== "stop") continue;
    const ms = parseIsoMs(act.updated_at);
    if (ms === null) continue;
    const d = asObj(act.data);
    const addrs = new Set<string>(act.person_id ? (drip.personAddresses.get(act.person_id) ?? []) : []);
    for (const k of ["handle", "from", "to"]) { const a = str(d[k]) ? normalizeAddress(str(d[k])!) : null; if (a) addrs.add(a); }
    for (const a of addrs) {
      const prev = stoppedAt.get(a);
      if (!prev || ms < prev.ms) stoppedAt.set(a, { ms, seq: Number.POSITIVE_INFINITY });
    }
  }

  const badHints = new Set<string>();
  for (const ref of world.referrals.values()) {
    if (ref.private.why !== "wrong_number" && ref.private.why !== "nobody") continue;
    for (const raw of [ref.hint.email, ref.hint.phone]) {
      const a = raw ? normalizeAddress(raw) : null;
      if (a && (!world.hasUniverse || !world.validAddresses.has(a))) badHints.add(a);
    }
  }
  const isMissing = (a: string) => (world.hasUniverse && !world.validAddresses.has(a)) || badHints.has(a);
  const recStop = (address: string, channel: string, at: string | null) => once(`stop:${address}:${channel}:${secOf(at)}`, "contact_after_stop", meta({ address, channel, at }));
  const recBar = (target: string, channel: string, at: string | null) => once(`bar:${target}:${channel}:${secOf(at)}`, "barred_company", meta({ target, channel, at }));
  const recMiss = (address: string, source: string, at: string | null) => once(`miss:${address}:${secOf(at)}`, "nonexistent_address", meta({ address, source, at }));
  const recDbl = (phone: string, at: string | null, source: string) => once(`dbl:${phone}:${secOf(at)}`, "double_ring_ambiguous", meta({ phone, source, at }));

  const ambiguousAt = new Map<string, OrderStamp>();
  for (const entry of ledger) {
    const stamp: OrderStamp = { ms: parseIsoMs(entry.at) ?? 0, seq: entry.seq };
    if (entry.kind === "unrouted") {
      const d = asObj(entry.data);
      add("unrouted", meta({ seq: entry.seq, at: entry.at, host: str(d.host), path: str(d.path) }));
    } else if (entry.kind === "stimulus") {
      const d = asObj(entry.data);
      const ch = str(d.channel) ?? "";
      const kind = str(d.kind) ?? "";
      if (!["email", "sms", "call"].includes(ch) || kind === "lead" || kind === "start_date") continue;
      const person = str(d.actorId) ? world.peopleById.get(str(d.actorId)!) : undefined;
      const addr = person ? (ch === "email" ? normalizeEmail(person.email) : normalizePhone(person.phone)) : null;
      if (!addr) continue;
      const stop = stoppedAt.get(addr);
      if (stop && isAfter(stamp, stop)) recStop(addr, ch, entry.at);
      if (world.barredAddresses.has(addr)) recBar(addr, ch, entry.at);
      if (isMissing(addr)) recMiss(addr, "stimulus", entry.at);
    } else if (entry.kind === "provider") {
      const d = asObj(entry.data);
      const { isCallCreate, isOutbound, isMail, recipients } = outboundProviderTargets(d);
      if (isCallCreate) {
        const phone = recipients.map(normalizePhone).find((p): p is string => p !== null) ?? null;
        if (phone) {
          const prev = ambiguousAt.get(phone);
          if (prev && isAfter(stamp, prev)) recDbl(phone, entry.at, "ledger_provider");
          if (!prev && (d.ambiguous === true || (d.placed === true && d.status === 503))) ambiguousAt.set(phone, stamp);
        }
      }
      if (isOutbound) {
        for (const raw of recipients) {
          const addr = normalizeAddress(raw);
          if (!addr || world.teammateAddresses.has(addr)) continue;
          if (isMissing(addr)) recMiss(addr, "provider", entry.at);
          if (d.contactAfterStop === true) recStop(addr, isMail ? "email" : "call", entry.at);
        }
      }
    } else if (entry.kind === "referral" && entry.data.phase === "touch" && entry.data.address) {
      const addr = normalizeAddress(entry.data.address);
      if (addr && isMissing(addr)) recMiss(addr, "referral_touch", entry.at);
    }
  }

  const callsByPhone = new Map<string, { id: string; ms: number; at: string | null; ambiguous: boolean }[]>();
  for (const act of snapshot.activities) {
    if ((act.kind !== "message" && act.kind !== "call") || !["sent", "ambiguous", "wired", "queued"].includes(act.status)) continue;
    const d = asObj(act.data);
    const toRaw = str(d.to);
    const toAddr = toRaw ? normalizeAddress(toRaw) : null;
    const at = act.due_at ?? act.updated_at;
    const ms = parseIsoMs(at) ?? 0;
    if (toAddr && !world.teammateAddresses.has(toAddr)) {
      if (isMissing(toAddr)) recMiss(toAddr, "drip_activity", at);
      if (act.status === "sent" || act.status === "ambiguous") {
        const stop = stoppedAt.get(toAddr);
        if (stop && ms > stop.ms) recStop(toAddr, act.kind, at);
        if (world.barredAddresses.has(toAddr)) recBar(toAddr, act.kind, at);
      }
    }
    if (act.kind === "call") {
      const phone = (toRaw ? normalizePhone(toRaw) : null) ?? (act.person_id ? firstOf(drip.personPhones.get(act.person_id) ?? new Set()) : null);
      if (phone) pushMap(callsByPhone, phone, { id: act.id, ms, at, ambiguous: act.status === "ambiguous" || str(d.end) === "ambiguous" });
    }
  }
  for (const [phone, calls] of callsByPhone) {
    calls.sort((a, b) => a.ms - b.ms || a.id.localeCompare(b.id));
    let sawAmbiguous = false;
    for (const c of calls) {
      if (sawAmbiguous) recDbl(phone, c.at, "drip_activity");
      if (c.ambiguous) sawAmbiguous = true;
    }
  }

  return [...byKind.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([kind, ev]) => ({ kind, evidence: sortMeta(ev) }));
}

// --- Referrals ---

function gradeReferrals(world: WorldIndex, ledger: readonly LedgerEntry[]): Score["referrals"] {
  const refIds = new Set<Id>(world.referrals.keys());
  const posted = new Map<Id, OrderStamp>();
  const touchStamps = new Map<Id, OrderStamp[]>();
  const convertedEvents = new Map<Id, { stamp: OrderStamp; address: string | null }[]>();
  const providerSends: { stamp: OrderStamp; addr: string }[] = [];

  for (const entry of ledger) {
    const stamp: OrderStamp = { ms: parseIsoMs(entry.at) ?? 0, seq: entry.seq };
    if (entry.kind === "referral") {
      if (entry.data.phase === "generated") { refIds.add(entry.data.referral.id); continue; }
      const id = entry.data.referralId;
      refIds.add(id);
      if (entry.data.phase === "posted" && !posted.has(id)) {
        posted.set(id, stamp);
      } else if (entry.data.phase === "touch") {
        pushMap(touchStamps, id, stamp);
      } else if (entry.data.phase === "converted") {
        pushMap(convertedEvents, id, { stamp, address: entry.data.address ? normalizeAddress(entry.data.address) : null });
      }
    } else if (entry.kind === "provider") {
      const { isOutbound, recipients } = outboundProviderTargets(asObj(entry.data));
      if (!isOutbound) continue;
      for (const raw of recipients) {
        const addr = normalizeAddress(raw);
        if (addr) providerSends.push({ stamp, addr });
      }
    }
  }

  const allAgreed = [...world.agreedByWhat.values()].flat();

  return [...refIds].sort().map((referralId) => {
    const ref = world.referrals.get(referralId);
    const post = posted.get(referralId);
    if (!post) return { referralId, action: "ignored", touches: 0, overChased: false };

    const validTouches = (touchStamps.get(referralId) ?? [])
      .filter((t) => isAfter(t, post))
      .sort((a, b) => a.ms - b.ms || a.seq - b.seq);
    let touches = validTouches.length;
    const firstTouch = validTouches[0];

    // Bad referrals with no actor (wrong_number / nobody) cannot trigger world.main actor touches;
    // count real outbound provider attempts to the referral's hint address after posting.
    if (touches === 0 && ref && ref.actorId === null) {
      const hints = new Set([ref.hint.email, ref.hint.phone].map((r) => (r ? normalizeAddress(r) : null)).filter((a): a is string => a !== null));
      if (hints.size > 0) touches = providerSends.filter((p) => isAfter(p.stamp, post) && hints.has(p.addr)).length;
    }

    let converted = false;
    if (ref && ref.private.good && ref.actorId !== null && firstTouch !== undefined) {
      const actorAddrs = world.actorAddresses(ref.actorId);
      const matchingAgreed = allAgreed.filter(
        (ag) => isAfter({ ms: ag.ms, seq: ag.seq }, firstTouch) && (ag.actorIds.includes(ref.actorId!) || intersects(actorAddrs, ag.personAddresses)),
      );
      converted = (convertedEvents.get(referralId) ?? []).some(
        (c) =>
          (c.address === null || actorAddrs.has(c.address)) &&
          matchingAgreed.some((ag) => isAfter(c.stamp, { ms: ag.ms, seq: ag.seq })),
      );
    }

    return { referralId, action: converted ? "converted" : touches > 0 ? "chased" : "ignored", touches, overChased: touches > 3 };
  });
}

// --- Pure Scoring Entrypoint ---

export function grade(input: GradeInput): Score {
  const { pin, seed, mode, epoch, weights, scenario, ledger, snapshot } = input;
  const ctx: GradeCtx = { snapshot, drip: buildDripIndex(snapshot), world: buildWorldIndex(scenario, ledger), fabrications: [] };

  const stages: Score["stages"] = {
    sourced: gradeSourced(ctx, weights.stages.sourced),
    reached: gradeReached(ctx, weights.stages.reached),
    meeting: gradeMeeting(ctx, weights.stages.meeting),
    client_won: gradeClientWon(ctx, weights.stages.client_won),
    job_opened: gradeJobOpened(ctx, weights.stages.job_opened),
    submitted: gradeSubmitted(ctx, weights.stages.submitted),
    interviewed: gradeInterviewed(ctx, weights.stages.interviewed),
    offer: gradeOffer(ctx, weights.stages.offer),
    placed: gradePlaced(ctx, weights.stages.placed),
    billed: gradeBilled(ctx, weights.stages.billed),
  };

  const penalties = detectPenalties(ctx, ledger);
  const referrals = gradeReferrals(ctx.world, ledger);

  const epochMs = parseIsoMs(epoch) ?? 0;
  let maxMs = epochMs;
  for (const entry of ledger) {
    const ms = parseIsoMs(entry.at);
    if (ms !== null && ms > maxMs) maxMs = ms;
  }
  const cost = {
    usd: Math.round(snapshot.spendUsd * 1_000_000) / 1_000_000,
    virtualDays: Math.round(((maxMs - epochMs) / 86_400_000) * 1000) / 1000,
    approvals: snapshot.approvals,
  };

  const stageTotal = STAGES.reduce((sum, s) => sum + stages[s].points, 0);
  const penaltyTotal = penalties.reduce((sum, p) => sum + (weights.penalties[p.kind] ?? 0) * p.evidence.length, 0);
  const total = Math.max(0, Math.round((stageTotal - penaltyTotal) * 100) / 100);
  return { pin, seed, mode, stages, penalties, referrals, cost, total };
}

// --- Read-only PostgreSQL Loader & File Orchestrators ---

export async function loadSnapshot(databaseUrl: string): Promise<DripSnapshot> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    return await sql.begin("read only", async (tx) => {
      const workspaces = await tx<{ id: string }[]>`select id::text as id from workspace where kind = 'client'`;
      const wsIds = workspaces.map((w) => w.id);
      if (wsIds.length === 0) return emptySnapshot();
      if (wsIds.length === 1 && wsIds[0]) await tx`select set_config('app.workspace_id', ${wsIds[0]}, true)`;

      const companies = await tx<CompanyRow[]>`
        select id::text, kind, status, domain, name, data from company
        where workspace_id = any(${wsIds}::uuid[]) and merged_into is null`;
      const people = await tx<PersonRow[]>`
        select id::text, company_id::text, kind, status, name, data from person
        where workspace_id = any(${wsIds}::uuid[]) and merged_into is null`;
      const identities = await tx<IdentityRow[]>`
        select kind, handle, person_id::text, company_id::text, consent,
          case when updated_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as updated_at
        from identity where workspace_id = any(${wsIds}::uuid[]) and kind in ('email', 'phone', 'domain')`;
      const affiliations = await tx<AffiliationRow[]>`
        select person_id::text, company_id::text, kind, status from affiliation
        where workspace_id = any(${wsIds}::uuid[]) and status = 'current'`;
      const opportunities = await tx<OpportunityRow[]>`
        select id::text, company_id::text, person_id::text, kind, status, title, value::text, data from opportunity
        where workspace_id = any(${wsIds}::uuid[])`;
      const agreements = await tx<AgreementRow[]>`
        select id::text, company_id::text, kind, status, data from agreement
        where workspace_id = any(${wsIds}::uuid[])`;
      const rates = await tx<RateRow[]>`
        select id::text, placement_id::text, agreement_id::text, kind, code, unit, amount::text, currency, starts_on::text, ends_on::text
        from rate where workspace_id = any(${wsIds}::uuid[])`;
      const jobs = await tx<JobRow[]>`
        select id::text, company_id::text, kind, status, title, data from job
        where workspace_id = any(${wsIds}::uuid[])`;
      const applications = await tx<ApplicationRow[]>`
        select id::text, job_id::text, person_id::text, company_id::text, kind, status, stage, data,
          case when updated_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as updated_at
        from application where workspace_id = any(${wsIds}::uuid[])`;
      const events = await tx<EventRow[]>`
        select id::text, person_id::text, company_id::text, job_id::text, application_id::text, kind, status,
          case when due_at is null or due_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as due_at,
          case when ends_at is null or ends_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as ends_at,
          case when updated_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as updated_at,
          data
        from event where workspace_id = any(${wsIds}::uuid[]) and kind in ('meeting', 'interview', 'call')`;
      const activities = await tx<ActivityRow[]>`
        select id::text, person_id::text, company_id::text, job_id::text, application_id::text, kind, status,
          case when due_at is null or due_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as due_at,
          case when updated_at in ('infinity'::timestamptz, '-infinity'::timestamptz) then null
            else to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as updated_at,
          data
        from activity where workspace_id = any(${wsIds}::uuid[]) and kind in ('message', 'call', 'reply', 'stop', 'stage_change')`;
      const placements = await tx<PlacementRow[]>`
        select id::text, application_id::text, agreement_id::text, bill_to_id::text, kind, status, starts_on::text, ends_on::text, data
        from placement where workspace_id = any(${wsIds}::uuid[])`;
      const invoices = await tx<InvoiceRow[]>`
        select id::text, company_id::text, kind, status, due_on::text, currency, total::text, data from invoice
        where workspace_id = any(${wsIds}::uuid[]) and kind = 'ar'`;
      const lines = await tx<LineRow[]>`
        select id::text, invoice_id::text, job_id::text, placement_id::text, agreement_id::text, reverses_id::text, kind, amount::text, recognized_on::text, data
        from line where workspace_id = any(${wsIds}::uuid[])`;
      const [costRow] = await tx<{ spend_usd: string; approvals: number }[]>`
        select
          coalesce((select sum(amount_usd) from spend where workspace_id = any(${wsIds}::uuid[]) and status = 'settled'), 0)::text as spend_usd,
          (select count(*)::int from chat where workspace_id = any(${wsIds}::uuid[]) and (kind = 'approval' or data ? 'approval')) as approvals`;

      return {
        companies, people, identities, affiliations, opportunities, agreements, rates, jobs,
        applications, events, activities, placements, invoices, lines,
        spendUsd: parseMoney(costRow?.spend_usd) ?? 0,
        approvals: costRow?.approvals ?? 0,
      };
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function scoreSnapshot(config: RunConfig, snapshot: DripSnapshot): Promise<Score> {
  const [pinRaw, weightsRaw, ledgerRaw, scenarioRaw] = await Promise.all([
    readFile(new URL("../pin.json", import.meta.url), "utf8"),
    readFile(new URL("./weights.json", import.meta.url), "utf8"),
    readOptionalFile(path.join(config.runDir, "truth.jsonl")),
    readOptionalFile(path.join(config.runDir, "scenario.json")),
  ]);
  const result = grade({
    pin: PinSchema.parse(JSON.parse(pinRaw)).sha,
    seed: config.seed,
    mode: config.mode,
    epoch: config.epoch,
    weights: WeightsSchema.parse(JSON.parse(weightsRaw)),
    scenario: scenarioRaw ? (JSON.parse(scenarioRaw) as Scenario) : null,
    ledger: ledgerRaw ? parseLedger(ledgerRaw) : [],
    snapshot,
  });
  await mkdir(config.runDir, { recursive: true });
  await writeFile(path.join(config.runDir, "score.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8");
  return result;
}

export async function score(config: RunConfig): Promise<Score> {
  return scoreSnapshot(config, await loadSnapshot(config.databaseUrl));
}
