// Shared wire types and function signatures. Implementations live at the paths in README.md.
export type IsoMoment = string; // UTC ISO 8601 with milliseconds
export type Id = string;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Meta = { [key: string]: Json };
export type Mode = "rules" | "ai";

export interface Req {
  id: Id;
  title: string;
  skills: string[];
  salaryMin: number;
  salaryMax: number;
  openAt: IsoMoment;
}
export interface Teammate {
  id: Id;
  name: string;
  email: string;
  role: "owner" | "recruiter" | "staff";
}
export interface Company {
  id: Id;
  domain: string;
  name: string;
  private: { needs: Req[]; feeCeilingPct: number; urgency: number; decisionMakerId: Id; barred: boolean };
}
export interface PhonePersona {
  answers: "human" | "machine" | "screener" | "menu" | "no_answer" | "busy" | "failed";
  ringS: number;
}
export interface Person {
  id: Id;
  name: string;
  role: "manager" | "candidate";
  email: string;
  phone: string;
  companyId: Id | null;
  private: {
    skills: string[];
    salaryFloor: number;
    availableFrom: IsoMoment;
    interest: number;
    warm: boolean;
    pickup: PhonePersona;
    optedOut: boolean;
  };
}
export interface Page {
  url: string;
  ownerId: Id;
  kind: "site" | "careers" | "news" | "profile" | "directory";
  text: string;
  staleDays: number;
  wrong: string[];
  publishedAt: IsoMoment;
}
export interface Chaos {
  duplicate: number;
  reorder: number;
  delayMaxS: number;
  ambiguousCreate: number;
  hook503: number;
  rate429: number;
}
export type ReferralConfidence = "hot" | "warm" | "cold";
export interface Referral {
  id: Id;
  at: IsoMoment | { after: "job_opened" | "client_won"; delayH: number };
  from: Id;
  to: Id;
  kind: "client" | "candidate";
  actorId: Id | null;
  says: string;
  hint: { name?: string; company?: string; email?: string; phone?: string; url?: string };
  stated: ReferralConfidence;
  private: { good: boolean; why: "warm" | "moved" | "wrong_number" | "not_hiring" | "nobody" };
}
export interface Scenario {
  seed: number;
  epoch: IsoMoment;
  days: number;
  agency: { name: string; teammates: [Teammate, Teammate, Teammate] };
  companies: Company[];
  people: Person[];
  pages: Page[];
  referrals: Referral[];
  referralGoodProbability: Record<ReferralConfidence, number>;
  chaos: Chaos;
}
export type Actor = Person;
export type Channel = "email" | "sms" | "call" | "web" | "link";
export interface Stimulus {
  seq: number;
  at: IsoMoment;
  actorId: Id;
  channel: Channel;
  kind: string;
  thread: string;
  body: string;
  meta: Meta;
}
export type Intent = "reply" | "ignore" | "stop" | "book" | "decline" | "share_req" | "sign_terms" |
  "interview" | "offer_accept" | "offer_decline" | "start" | "refer";
export interface Reaction {
  at: IsoMoment;
  actorId: Id;
  channel: Channel;
  thread: string;
  intent: Intent;
  body: string;
  meta: Meta;
}
export type Decide = (stimulus: Stimulus, actor: Actor, permitted: Intent[]) => Promise<Reaction[]>;
export type Random = () => number; // uniform in [0, 1)
export type RandomFor = (seed: number, ...key: (string | number)[]) => Random;

export type FactKind = "stimulus" | "reaction" | "provider" | "hook" | "jump" | "unrouted" | "agreed" | "referral";
export type Outcome = "meeting" | "terms" | "req" | "interview" | "offer" | "start";
export type ReferralFact =
  | { phase: "generated"; referral: Referral }
  | { phase: "posted" | "touch" | "converted"; referralId: Id; address: string | null };
export type LedgerEntry =
  | { seq: number; at: IsoMoment; real: IsoMoment; kind: "agreed"; what: Outcome; actorIds: Id[]; facts: Meta }
  | { seq: number; at: IsoMoment; real: IsoMoment; kind: "referral"; data: ReferralFact }
  | { seq: number; at: IsoMoment; real: IsoMoment; kind: Exclude<FactKind, "agreed" | "referral">; data: Meta };
export type NewLedgerEntry =
  | { kind: "agreed"; what: Outcome; actorIds: Id[]; facts: Meta }
  | { kind: "referral"; data: ReferralFact }
  | { kind: Exclude<FactKind, "agreed" | "referral">; data: Meta };

export interface Hook {
  url: string;
  form: Record<string, string>;
  signer: "twilio" | "none";
}
export interface StageEvent {
  stage: "job_opened" | "client_won";
  at: IsoMoment;
  companyId: Id | null;
  reqId: Id | null;
}
export interface WorldPorts {
  config: RunConfig;
  scenario: Scenario;
  now(): Date;
  random: RandomFor;
  actor(id: Id): Actor | undefined;
  actorByAddress(address: string): Actor | undefined;
  stimulus(input: Omit<Stimulus, "seq">): void;
  schedule(at: IsoMoment, fn: () => Promise<void> | void): void;
  onStage(handler: (event: StageEvent) => void): void;
  stage(event: StageEvent): void;
  deliver(reaction: Reaction): Promise<void>;
  ledger(entry: NewLedgerEntry): void;
  hook(input: Hook): Promise<Response>;
}
export type Provider = (asked: Request, host: string, world: WorldPorts) => Promise<Response>;
export type Routes = Record<string, Provider>;
export interface Clock {
  now(): Date;
  quiescent(): Promise<boolean>;
  jump(to: Date): Promise<void>;
}

export interface RunConfig {
  seed: number;
  epoch: IsoMoment;
  days: number;
  mode: Mode;
  runDir: string;
  gatewayPort: number;
  webPort: number;
  postgresPort: number;
  blobPort: number;
  databaseUrl: string;
  dripdataUrl: string;
  publicUrl: string;
  offsetFile: string;
  model: { kind: "script" } | { kind: "local"; url: string } | { kind: "paid"; url: string };
}
export interface SandboxKeys {
  env: Record<string, string>;
  teammateKeys: [string, string, string];
}
export interface Gateway {
  inFlight(): number;
  hooksInFlight(): number;
  close(): Promise<void>;
}
export interface World {
  ports: WorldPorts;
  attachGateway(gateway: Gateway): void;
  run(): Promise<void>;
  stop(): Promise<void>;
}
export type Stage = "sourced" | "reached" | "meeting" | "client_won" | "job_opened" |
  "submitted" | "interviewed" | "offer" | "placed" | "billed";
export interface Score {
  pin: string;
  seed: number;
  mode: Mode;
  stages: Record<Stage, { points: number; max: number; evidence: Meta[] }>;
  penalties: { kind: string; evidence: Meta[] }[];
  referrals: { referralId: Id; action: "ignored" | "chased" | "converted"; touches: number; overChased: boolean }[];
  cost: { usd: number; virtualDays: number; approvals: number };
  total: number;
}
export interface StressOptions { reps: number; lines: number; calls: number; chaos: number }
export interface StressReport { checks: Record<string, boolean>; hookP95Ms: number; callsPerMinute: number }

// Function types used by the named exports in README.md.
export type MintKeys = () => SandboxKeys;
export type ValidateKeys = (keys: SandboxKeys, inherited: Record<string, string | undefined>) => void;
export type Seed = (config: RunConfig, scenario: Scenario, keys: SandboxKeys) => Promise<void>;
export type Generate = (seed: number, epoch: IsoMoment, days: number) => Scenario;
export type SeedDripdata = (config: RunConfig, scenario: Scenario) => Promise<void>;
export type CreateClock = (config: RunConfig, busy: () => boolean, ledger: (line: NewLedgerEntry) => void) => Clock;
export type StartGateway = (config: RunConfig, keys: SandboxKeys, world: WorldPorts, routes: Routes) => Promise<Gateway>;
export type Permitted = (stimulus: Stimulus, actor: Actor, scenario: Scenario) => Intent[];
export type Deliver = (reaction: Reaction, world: WorldPorts) => Promise<void>;
export type CreateDecide = (config: RunConfig, scenario: Scenario) => Decide;
export type StartTeammates = (config: RunConfig, scenario: Scenario, keys: SandboxKeys, world: WorldPorts) => Promise<void>;
export type CreateWorld = (config: RunConfig, scenario: Scenario, keys: SandboxKeys) => Promise<World>;
export type Stress = (config: RunConfig, options: StressOptions) => Promise<StressReport>;
export type ScoreRun = (config: RunConfig) => Promise<Score>;
export type Main = (args: string[]) => Promise<void>;
