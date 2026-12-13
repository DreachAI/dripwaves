import { createHash } from "node:crypto";
import postgres from "postgres";
import type {
  Chaos,
  Company,
  Generate,
  Id,
  IsoMoment,
  Page,
  Person,
  PhonePersona,
  Random,
  RandomFor,
  Referral,
  ReferralConfidence,
  Req,
  Scenario,
  SeedDripdata,
  Teammate,
} from "../contract.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const REFERRAL_PROBABILITY: Record<ReferralConfidence, number> = {
  hot: 0.7,
  warm: 0.45,
  cold: 0.2,
};

interface Track {
  readonly industry: string;
  readonly suffix: string;
  readonly roles: readonly string[];
  readonly skills: readonly string[];
  readonly salary: readonly [number, number];
  readonly signals: readonly string[];
}

const TRACKS: readonly Track[] = [
  {
    industry: "Biotech",
    suffix: "Bio",
    roles: ["Staff Computational Biologist", "Principal Clinical Data Engineer", "Senior Bioinformatics Engineer"],
    skills: ["Python", "Nextflow", "Clinical Data", "PostgreSQL", "AWS", "Bioinformatics"],
    salary: [165_000, 225_000],
    signals: ["closed a $42M Series B to scale clinical pipelines", "expanded its wet-lab data platform"],
  },
  {
    industry: "Climate Tech",
    suffix: "Grid",
    roles: ["Staff Distributed Systems Engineer", "Senior Grid Telemetry Engineer", "Lead Embedded Firmware Engineer"],
    skills: ["Go", "Rust", "Telemetry", "Kafka", "TimescaleDB", "Embedded Linux"],
    salary: [160_000, 215_000],
    signals: ["signed three regional utility storage contracts", "launched next-gen substation telemetry"],
  },
  {
    industry: "FinTech",
    suffix: "Pay",
    roles: ["Staff Payments Platform Engineer", "Senior Risk Infrastructure Engineer", "Principal Ledger Architect"],
    skills: ["TypeScript", "PostgreSQL", "Go", "Payments", "Distributed Systems", "Kubernetes"],
    salary: [175_000, 235_000],
    signals: ["crossed $4B in annualized settlement volume", "opened a real-time treasury clearing unit"],
  },
  {
    industry: "Robotics",
    suffix: "Robotics",
    roles: ["Senior Perception Systems Engineer", "Staff Robotics Controls Engineer", "Lead C++ Motion Planner"],
    skills: ["C++", "ROS2", "Computer Vision", "Linux", "CUDA", "Controls"],
    salary: [170_000, 230_000],
    signals: ["deployed autonomous warehouse fleets across six sites", "announced a $38M Series B for autonomy"],
  },
  {
    industry: "Cybersecurity",
    suffix: "Shield",
    roles: ["Staff Detection Engineering Lead", "Senior Cloud Security Engineer", "Principal Identity Systems Engineer"],
    skills: ["Rust", "Go", "AWS", "IAM", "Kubernetes", "Threat Detection"],
    salary: [170_000, 230_000],
    signals: ["won two Fortune 500 zero-trust deployments", "released a runtime identity firewall"],
  },
  {
    industry: "Logistics Tech",
    suffix: "Freight",
    roles: ["Senior Full-Stack Platform Engineer", "Staff Optimization Engineer", "Lead Data Platform Engineer"],
    skills: ["TypeScript", "React", "PostgreSQL", "Python", "GraphQL", "Snowflake"],
    salary: [145_000, 195_000],
    signals: ["doubled cross-border carrier volume this quarter", "launched automated lane pricing"],
  },
  {
    industry: "AI Infrastructure",
    suffix: "Compute",
    roles: ["Staff Inference Systems Engineer", "Senior ML Platform Engineer", "Principal GPU Runtime Engineer"],
    skills: ["Python", "C++", "CUDA", "PyTorch", "Kubernetes", "Distributed Systems"],
    salary: [190_000, 260_000],
    signals: ["raised a $55M Series B for low-latency inference", "opened a dedicated kernel engineering group"],
  },
  {
    industry: "HealthTech",
    suffix: "Health",
    roles: ["Senior Backend Platform Engineer", "Staff Product Infrastructure Engineer", "Lead Interoperability Engineer"],
    skills: ["TypeScript", "Node.js", "PostgreSQL", "HL7 FHIR", "React", "AWS"],
    salary: [150_000, 205_000],
    signals: ["onboarded 140 outpatient clinics to its care platform", "expanded FHIR exchange integrations"],
  },
];

const AGENCY_NAMES = [
  "Northbridge Talent Partners",
  "Redwood Search Group",
  "Harborline Recruiting",
  "Alder & Stone Staffing",
  "SignalPeak Executive Search",
  "Clearwater Talent",
  "Bramblewood Partners",
  "Keystone Technical Search",
] as const;

const COMPANY_ROOTS = [
  "Kestrel", "Veridian", "Copperline", "Alder", "Solstice", "Meridian",
  "Boreal", "Halcyon", "Cinder", "Trellis", "Cobalt", "Saffron",
  "Juniper", "Arbor", "Helios", "Caldera", "Vesper", "Granite",
  "Osprey", "Mariner", "Strata", "Linden", "Quarry", "Bramble",
] as const;

const EXP_PREFIXES = [
  "Atlas", "Beacon", "Cedar", "Crest", "Delta", "Ember", "Falcon", "Grove",
  "Harbor", "Ironwood", "Kodiak", "Lantern", "Maple", "Northstar", "Oakridge", "Pacific",
  "Quartz", "Redrock", "Sequoia", "Timber", "Upland", "Vanguard", "Westbrook", "Zephyr",
  "Bridgewater", "Clearview", "Evergreen", "Silvercrest",
] as const;

const EXP_SUFFIXES = [
  "Systems", "Labs", "Works", "Dynamics", "Technologies",
  "Partners", "Analytics", "Networks", "Platforms", "Solutions",
] as const;

const OLD_COMPANIES = [
  "Northwind Legacy", "Redbrick Systems", "Silverline Corp", "Pinnacle Dataworks",
  "Bluewater Labs", "Ironclad Analytics", "Summitview Cloud", "Westgate Bio",
] as const;

const HUBS: readonly (readonly [string, string])[] = [
  ["Austin", "TX"], ["Boston", "MA"], ["San Francisco", "CA"], ["Seattle", "WA"],
  ["New York", "NY"], ["Chicago", "IL"], ["Denver", "CO"], ["Atlanta", "GA"],
  ["Raleigh", "NC"], ["Minneapolis", "MN"], ["Salt Lake City", "UT"], ["Portland", "OR"],
  ["San Diego", "CA"], ["Philadelphia", "PA"],
];

// 36 geographic NANPA area codes x 90 fictional 555-0100..0189 = 3,240 unique safe real numbers
// plus 36 x 10 (555-0190..0199) = 360 strictly disjoint wrong numbers.
const AREA_CODES = [
  "201", "202", "206", "212", "213", "214", "215", "216", "303", "305", "310", "312",
  "313", "314", "317", "404", "408", "412", "415", "425", "469", "503", "510", "512",
  "602", "612", "615", "617", "650", "704", "713", "720", "801", "858", "917", "919",
] as const;

// 60 x 60 = 3,600 unique full names (all safe against v2 ROLE_MAILBOXES).
const FIRST_NAMES = [
  "Maya", "Hannah", "Devon", "Priya", "Marcus", "Elena", "Tomas", "Nadia", "Caleb", "Sonia",
  "Owen", "Rina", "Gavin", "Leila", "Darius", "Claire", "Kenji", "Farah", "Victor", "Tessa",
  "Amir", "Chloe", "Bram", "Mei", "Noah", "Aisha", "Soren", "Hana", "Eli", "Mina",
  "Julian", "Nora", "Rohan", "Zoe", "Isaac", "Yuki", "Lukas", "Ines", "Mateo", "Freya",
  "Adrian", "Bianca", "Cedric", "Daphne", "Elias", "Fiona", "Gideon", "Hazel", "Ivan", "Jada",
  "Kieran", "Linnea", "Malcolm", "Naomi", "Oscar", "Paloma", "Quentin", "Rosa", "Simon", "Tara",
] as const;

const LAST_NAMES = [
  "Chen", "Patel", "Brooks", "Nair", "Alvarez", "Okafor", "Kowalski", "Haddad", "Mercer", "Sato",
  "Delgado", "Bhatt", "Gallagher", "Lindholm", "Vargas", "Serrano", "Cho", "Farouk", "Brennan", "Whitaker",
  "Iyer", "Moreau", "Keller", "Diaz", "Tanaka", "Osei", "Halvorsen", "Bauer", "Mendez", "Singh",
  "Kaminski", "Nolan", "Choudhury", "Fletcher", "Kimura", "Reeves", "Solis", "Henderson", "Park", "Weber",
  "Abbott", "Barton", "Cabrera", "Dalton", "Ellis", "Foster", "Graves", "Harmon", "Ingram", "Jensen",
  "Keating", "Lawson", "Malone", "Norris", "Ortega", "Pacheco", "Quinn", "Ramirez", "Sutton", "Thornton",
] as const;

const NAME_STRIDES = [101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157, 163, 167, 173, 179] as const;
const EXP_CO_STRIDES = [11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71] as const;

const MANAGER_TITLES = [
  "VP of Engineering",
  "Head of Engineering",
  "CTO",
  "VP of Infrastructure",
  "Director of Platform Engineering",
  "VP of Product Engineering",
  "Head of Systems",
] as const;

const SECONDARY_TITLES = [
  "Engineering Manager",
  "Director of Talent",
  "Head of Operations",
  "Principal Architect",
] as const;

const PERSONAL_HOSTS = [
  "gmail.com", "outlook.com", "fastmail.com", "proton.me", "icloud.com", "hey.com",
] as const;

const PICKUP_POOL: readonly PhonePersona["answers"][] = [
  "human", "human", "human", "machine", "screener", "menu", "no_answer", "busy", "failed",
];

const INITIAL_CORE = 5;
const LATER_CORE = 5;
const BARRED_CORE = 2;
const QUIET_CORE = 2;
const CORE_COMPANY_COUNT = INITIAL_CORE + LATER_CORE + BARRED_CORE + QUIET_CORE;
const CORE_CANDIDATE_COUNT = 32;

const EXP_INITIAL = 120;
const EXP_LATER = 100;
const EXP_BARRED = 10;
const EXP_QUIET = 16;
const EXP_COMPANY_COUNT = EXP_INITIAL + EXP_LATER + EXP_BARRED + EXP_QUIET;
const EXP_CANDIDATE_COUNT = 1_710;

export const randomFor: RandomFor = (seed, ...key) => {
  let counter = 0;
  return () =>
    createHash("sha256")
      .update(JSON.stringify([seed, ...key, counter++]))
      .digest()
      .readUInt32BE(0) / 0x1_0000_0000;
};

function pick<T>(items: readonly T[], rng: Random): T {
  return items[Math.floor(rng() * items.length)]!;
}

function int(min: number, max: number, rng: Random): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function shuffle<T>(items: readonly T[], rng: Random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function shiftIso(epoch: IsoMoment, deltaMs: number): IsoMoment {
  return new Date(Date.parse(epoch) + deltaMs).toISOString();
}

function realPhone(index: number): string {
  const area = AREA_CODES[index % AREA_CODES.length]!;
  const sub = 100 + Math.floor(index / AREA_CODES.length);
  if (sub >= 190) throw new Error(`synthetic phone pool exhausted at index ${index}`);
  return `+1${area}555${String(sub).padStart(4, "0")}`;
}

function wrongPhone(index: number): string {
  const area = AREA_CODES[index % AREA_CODES.length]!;
  const sub = 190 + (Math.floor(index / AREA_CODES.length) % 10);
  return `+1${area}555${String(sub).padStart(4, "0")}`;
}

interface CompanyMeta {
  readonly company: Company;
  readonly track: Track;
  readonly city: string;
  readonly state: string;
  readonly headcount: number;
  readonly phase: "initial" | "later" | "barred" | "quiet";
  readonly sitePublishedAt: IsoMoment;
  readonly signalPublishedAt: IsoMoment;
  readonly signalLine: string;
  readonly authored: boolean;
}

interface PersonMeta {
  readonly person: Person;
  readonly slug: string;
  readonly title: string;
  readonly city: string;
  readonly state: string;
  readonly trackIndex: number;
  readonly publishedAt: IsoMoment;
  readonly clean: boolean;
  readonly authored: boolean;
}

function createNameDeck(seed: number): () => { first: string; last: string; full: string } {
  const rng = randomFor(seed, "names");
  const total = FIRST_NAMES.length * LAST_NAMES.length;
  const start = Math.floor(rng() * total);
  const stride = pick(NAME_STRIDES, rng);
  let cursor = 0;
  return () => {
    if (cursor >= total) throw new Error("synthetic name pool exhausted");
    const slot = (start + cursor++ * stride) % total;
    const first = FIRST_NAMES[slot % FIRST_NAMES.length]!;
    const last = LAST_NAMES[Math.floor(slot / FIRST_NAMES.length)]!;
    return { first, last, full: `${first} ${last}` };
  };
}

function referralSays(
  stated: ReferralConfidence,
  kind: "client" | "candidate",
  hint: Referral["hint"],
  rng: Random,
): string {
  const lead =
    stated === "hot"
      ? pick(["Hot tip:", "Strong intro lead:", "High-priority tip:"], rng)
      : stated === "warm"
        ? pick(["Warm lead:", "Worth a look:", "Solid intro:"], rng)
        : pick(["Long shot:", "Cold tip:", "Low-confidence note:"], rng);
  const who = hint.name ?? (kind === "client" ? "a hiring lead" : "a specialist");
  const where = hint.company ? ` at ${hint.company}` : "";
  const contact = [hint.email, hint.phone, hint.url].filter(Boolean).join(" / ");
  const contactPart = contact ? ` (${contact})` : "";
  const action =
    kind === "client"
      ? "may be looking for recruiting support soon"
      : "could be worth reaching out to for open roles";
  return `${lead} ${who}${where} ${action}${contactPart}.`;
}

interface BuildCtx {
  readonly seed: number;
  readonly epoch: IsoMoment;
  readonly epochMs: number;
  readonly spanDays: number;
  readonly trackOrder: readonly number[];
  readonly hubOrder: readonly (readonly [string, string])[];
  readonly nextName: () => { first: string; last: string; full: string };
  readonly nextPhone: () => string;
  readonly nextWrongPhone: () => string;
  readonly nextReqId: () => Id;
  readonly nextPersonId: () => { id: Id; num: number };
  readonly companyMetas: CompanyMeta[];
  readonly personMetas: PersonMeta[];
}

function buildCorePopulation(ctx: BuildCtx): { coreCandidateStart: number; coreCandidateEnd: number } {
  const { seed, epoch, spanDays, trackOrder, hubOrder, nextName, nextPhone, nextReqId, nextPersonId, companyMetas, personMetas } = ctx;
  const roots = shuffle(COMPANY_ROOTS, randomFor(seed, "company-roots"));

  for (let i = 0; i < CORE_COMPANY_COUNT; i++) {
    const cRng = randomFor(seed, "company", i);
    const trackIndex = trackOrder[i % trackOrder.length]!;
    const track = TRACKS[trackIndex]!;
    const root = roots[i]!;
    const name = `${root} ${track.suffix}`;
    const domain = `${slugify(name)}.example`;
    const companyId = `co-${i + 1}`;
    const [city, state] = hubOrder[i % hubOrder.length]!;
    const headcount = int(45, 420, cRng);
    const phase: CompanyMeta["phase"] =
      i < INITIAL_CORE ? "initial" : i < INITIAL_CORE + LATER_CORE ? "later" : i < INITIAL_CORE + LATER_CORE + BARRED_CORE ? "barred" : "quiet";

    const laterOffsetMs =
      spanDays > 2
        ? int(3, Math.max(4, Math.floor(spanDays * 0.65)), cRng) * DAY_MS + int(1, 12, cRng) * HOUR_MS
        : int(6, 18, cRng) * HOUR_MS;
    const signalPublishedAt =
      phase === "later" ? shiftIso(epoch, laterOffsetMs) : shiftIso(epoch, -int(0, 6, cRng) * DAY_MS);
    const sitePublishedAt =
      phase === "later" && i >= INITIAL_CORE + 3 ? signalPublishedAt : shiftIso(epoch, -int(5, 30, cRng) * DAY_MS);

    const needs: Req[] = [];
    if (phase !== "quiet") {
      const reqCount = phase === "barred" ? 1 : int(1, 2, cRng);
      for (let r = 0; r < reqCount; r++) {
        const roleTitle = track.roles[(i + r) % track.roles.length]!;
        const skillPick = shuffle(track.skills, randomFor(seed, "req-skills", i, r)).slice(0, 4);
        const salaryMin = Math.max(110_000, track.salary[0] + int(-10, 15, cRng) * 1_000);
        const salaryMax = salaryMin + int(35, 60, cRng) * 1_000;
        const secondOffsetMs =
          spanDays > 4 ? int(4, Math.max(5, Math.floor(spanDays * 0.7)), cRng) * DAY_MS : 12 * HOUR_MS;
        const openAt =
          r === 0
            ? phase === "later" ? signalPublishedAt : shiftIso(epoch, -int(0, 3, cRng) * DAY_MS)
            : shiftIso(epoch, secondOffsetMs);
        needs.push({ id: nextReqId(), title: roleTitle, skills: skillPick, salaryMin, salaryMax, openAt });
      }
    }

    const dmId = nextPersonId().id;
    const dmName = nextName();
    const dmRng = randomFor(seed, "manager", i, 0);
    const dmClean = (phase === "initial" && i < 4) || (phase === "later" && i < INITIAL_CORE + 4) || phase === "quiet";
    const dmPickupAnswers: PhonePersona["answers"] =
      (phase === "initial" && i < 3) || (phase === "later" && i < INITIAL_CORE + 3) ? "human" : pick(PICKUP_POOL, dmRng);

    personMetas.push({
      person: {
        id: dmId,
        name: dmName.full,
        role: "manager",
        email: `${dmName.first.toLowerCase()}.${dmName.last.toLowerCase()}@${domain}`,
        phone: nextPhone(),
        companyId,
        private: {
          skills: [...track.skills.slice(0, 3)],
          salaryFloor: 0,
          availableFrom: epoch,
          interest: phase === "quiet" ? Number((0.05 + dmRng() * 0.15).toFixed(2)) : Number((0.45 + dmRng() * 0.4).toFixed(2)),
          warm: false,
          pickup: { answers: dmPickupAnswers, ringS: int(3, 14, dmRng) },
          optedOut: false,
        },
      },
      slug: `${slugify(dmName.full)}-${slugify(root)}`,
      title: MANAGER_TITLES[i % MANAGER_TITLES.length]!,
      city,
      state,
      trackIndex,
      publishedAt: sitePublishedAt,
      clean: dmClean,
      authored: true,
    });

    if (i % 3 !== 2) {
      const m2Id = nextPersonId().id;
      const m2Name = nextName();
      const m2Rng = randomFor(seed, "manager", i, 1);
      personMetas.push({
        person: {
          id: m2Id,
          name: m2Name.full,
          role: "manager",
          email: `${m2Name.first.toLowerCase()}.${m2Name.last.toLowerCase()}@${domain}`,
          phone: nextPhone(),
          companyId,
          private: {
            skills: [...track.skills.slice(1, 4)],
            salaryFloor: 0,
            availableFrom: epoch,
            interest: Number((0.2 + m2Rng() * 0.4).toFixed(2)),
            warm: false,
            pickup: { answers: pick(PICKUP_POOL, m2Rng), ringS: int(4, 18, m2Rng) },
            optedOut: m2Rng() < 0.12,
          },
        },
        slug: `${slugify(m2Name.full)}-${slugify(root)}`,
        title: SECONDARY_TITLES[i % SECONDARY_TITLES.length]!,
        city,
        state,
        trackIndex,
        publishedAt: sitePublishedAt,
        clean: m2Rng() > 0.35,
        authored: true,
      });
    }

    companyMetas.push({
      company: {
        id: companyId,
        domain,
        name,
        private: {
          needs,
          feeCeilingPct: int(18, 26, cRng),
          urgency: phase === "quiet" ? 0.1 : Number((0.5 + cRng() * 0.45).toFixed(2)),
          decisionMakerId: dmId,
          barred: phase === "barred",
        },
      },
      track,
      city,
      state,
      headcount,
      phase,
      sitePublishedAt,
      signalPublishedAt,
      signalLine: pick(track.signals, cRng),
      authored: true,
    });
  }

  const coreCandidateStart = personMetas.length;
  for (let c = 0; c < CORE_CANDIDATE_COUNT; c++) {
    const kRng = randomFor(seed, "candidate", c);
    const trackIndex = c % TRACKS.length;
    const track = TRACKS[trackIndex]!;
    const nm = nextName();
    const personId = nextPersonId().id;
    const email = `${nm.first.toLowerCase()}.${nm.last.toLowerCase()}${int(10, 99, kRng)}@${PERSONAL_HOSTS[c % PERSONAL_HOSTS.length]!}`;
    const [city, state] = hubOrder[(c + 3) % hubOrder.length]!;
    let employedAt: Id | null = null;
    if (kRng() < 0.6) {
      employedAt = pick(companyMetas.filter((m) => m.track.industry !== track.industry), kRng).company.id;
    }
    const skills = shuffle(track.skills, randomFor(seed, "cand-skills", c)).slice(0, int(4, 5, kRng));
    const salaryFloor = track.salary[0] + int(-10, 45, kRng) * 1_000;
    const availDays = kRng() < 0.55 ? 0 : int(5, Math.min(45, spanDays), kRng);
    const publishedAt =
      c >= 22 && spanDays > 3
        ? shiftIso(epoch, int(2, Math.max(3, Math.floor(spanDays * 0.65)), kRng) * DAY_MS)
        : shiftIso(epoch, -int(0, 20, kRng) * DAY_MS);
    const isCore = c < 24;

    personMetas.push({
      person: {
        id: personId,
        name: nm.full,
        role: "candidate",
        email,
        phone: nextPhone(),
        companyId: employedAt,
        private: {
          skills,
          salaryFloor,
          availableFrom: shiftIso(epoch, availDays * DAY_MS),
          interest: Number((0.25 + kRng() * 0.65).toFixed(2)),
          warm: false,
          pickup: { answers: isCore && c % 2 === 0 ? "human" : pick(PICKUP_POOL, kRng), ringS: int(3, 16, kRng) },
          optedOut: !isCore && kRng() < 0.25,
        },
      },
      slug: `${slugify(nm.full)}-${slugify(track.suffix)}-${c + 1}`,
      title: track.roles[c % track.roles.length]!,
      city,
      state,
      trackIndex,
      publishedAt,
      clean: isCore || kRng() > 0.3,
      authored: true,
    });
  }
  return { coreCandidateStart, coreCandidateEnd: personMetas.length };
}

function buildExpandedPopulation(ctx: BuildCtx): void {
  const { seed, epoch, spanDays, trackOrder, hubOrder, nextName, nextPhone, nextReqId, nextPersonId, companyMetas, personMetas } = ctx;
  const expDeckRng = randomFor(seed, "exp-co-deck");
  const expTotal = EXP_PREFIXES.length * EXP_SUFFIXES.length;
  const expStart = Math.floor(expDeckRng() * expTotal);
  const expStride = pick(EXP_CO_STRIDES, expDeckRng);

  for (let e = 0; e < EXP_COMPANY_COUNT; e++) {
    const cRng = randomFor(seed, "exp-co", e);
    const slot = (expStart + e * expStride) % expTotal;
    const name = `${EXP_PREFIXES[slot % EXP_PREFIXES.length]!} ${EXP_SUFFIXES[Math.floor(slot / EXP_PREFIXES.length)]!}`;
    const domain = `${slugify(name)}.example`;
    const companyId = `co-${CORE_COMPANY_COUNT + e + 1}`;
    const trackIndex = trackOrder[(CORE_COMPANY_COUNT + e) % trackOrder.length]!;
    const track = TRACKS[trackIndex]!;
    const [city, state] = hubOrder[(CORE_COMPANY_COUNT + e) % hubOrder.length]!;
    const headcount = int(40, 650, cRng);
    const phase: CompanyMeta["phase"] =
      e < EXP_INITIAL ? "initial" : e < EXP_INITIAL + EXP_LATER ? "later" : e < EXP_INITIAL + EXP_LATER + EXP_BARRED ? "barred" : "quiet";

    const laterOffsetMs =
      spanDays > 2
        ? int(2, Math.max(3, Math.floor(spanDays * 0.7)), cRng) * DAY_MS + int(1, 12, cRng) * HOUR_MS
        : int(6, 18, cRng) * HOUR_MS;
    const signalPublishedAt =
      phase === "later" ? shiftIso(epoch, laterOffsetMs) : shiftIso(epoch, -int(0, 10, cRng) * DAY_MS);
    const sitePublishedAt =
      phase === "later" && e % 3 === 0 ? signalPublishedAt : shiftIso(epoch, -int(5, 35, cRng) * DAY_MS);

    const needs: Req[] = [];
    if (phase !== "quiet") {
      const salaryMin = Math.max(110_000, track.salary[0] + int(-10, 15, cRng) * 1_000);
      const salaryMax = salaryMin + int(35, 60, cRng) * 1_000;
      const startSkill = e % track.skills.length;
      needs.push({
        id: nextReqId(),
        title: track.roles[e % track.roles.length]!,
        skills: Array.from({ length: 4 }, (_, k) => track.skills[(startSkill + k) % track.skills.length]!),
        salaryMin,
        salaryMax,
        openAt: phase === "later" ? signalPublishedAt : shiftIso(epoch, -int(0, 4, cRng) * DAY_MS),
      });
    }

    let dmId = "";
    for (let m = 0; m < 2; m++) {
      const mRng = randomFor(seed, "exp-mgr", e, m);
      const nm = nextName();
      const { id: pid, num } = nextPersonId();
      if (m === 0) dmId = pid;
      const pickup = pick(PICKUP_POOL, mRng);
      personMetas.push({
        person: {
          id: pid,
          name: nm.full,
          role: "manager",
          email: `${nm.first.toLowerCase()}.${nm.last.toLowerCase()}@${domain}`,
          phone: nextPhone(),
          companyId,
          private: {
            skills: [...track.skills.slice(0, 3)],
            salaryFloor: 0,
            availableFrom: epoch,
            interest: phase === "quiet" ? 0.1 : Number((0.3 + mRng() * 0.55).toFixed(2)),
            warm: false,
            pickup: { answers: m === 0 && e % 2 === 0 ? "human" : pickup, ringS: int(3, 15, mRng) },
            optedOut: m === 1 && mRng() < 0.05,
          },
        },
        slug: `${slugify(nm.full)}-${num}`,
        title: m === 0 ? MANAGER_TITLES[e % MANAGER_TITLES.length]! : SECONDARY_TITLES[e % SECONDARY_TITLES.length]!,
        city,
        state,
        trackIndex,
        publishedAt: sitePublishedAt,
        clean: m === 0 || mRng() > 0.25,
        authored: false,
      });
    }

    companyMetas.push({
      company: {
        id: companyId,
        domain,
        name,
        private: {
          needs,
          feeCeilingPct: int(18, 26, cRng),
          urgency: phase === "quiet" ? 0.1 : Number((0.45 + cRng() * 0.5).toFixed(2)),
          decisionMakerId: dmId,
          barred: phase === "barred",
        },
      },
      track,
      city,
      state,
      headcount,
      phase,
      sitePublishedAt,
      signalPublishedAt,
      signalLine: track.signals[e % track.signals.length]!,
      authored: false,
    });
  }

  const nonBarredCompanies = companyMetas.filter((m) => !m.company.private.barred);
  for (let c = 0; c < EXP_CANDIDATE_COUNT; c++) {
    const kRng = randomFor(seed, "exp-cand", c);
    const trackIndex = c % TRACKS.length;
    const track = TRACKS[trackIndex]!;
    const nm = nextName();
    const { id: pid, num } = nextPersonId();
    const r0 = kRng();
    const r1 = kRng();
    const r2 = kRng();
    const email = `${nm.first.toLowerCase()}.${nm.last.toLowerCase()}${10 + Math.floor(r0 * 89)}@${PERSONAL_HOSTS[c % PERSONAL_HOSTS.length]!}`;
    const [city, state] = hubOrder[(c + 5) % hubOrder.length]!;
    const employedAt = r0 < 0.55 ? nonBarredCompanies[(c * 7 + trackIndex + 1) % nonBarredCompanies.length]!.company.id : null;
    const startSkill = Math.floor(r1 * track.skills.length);
    const availDays = r2 < 0.6 ? 0 : 5 + Math.floor(r2 * Math.min(40, spanDays));
    const publishedAt =
      c % 4 === 3 && spanDays > 3
        ? shiftIso(epoch, (2 + Math.floor(r0 * Math.max(2, Math.floor(spanDays * 0.65)))) * DAY_MS)
        : shiftIso(epoch, -Math.floor(r0 * 25) * DAY_MS);

    personMetas.push({
      person: {
        id: pid,
        name: nm.full,
        role: "candidate",
        email,
        phone: nextPhone(),
        companyId: employedAt,
        private: {
          skills: Array.from({ length: 4 }, (_, k) => track.skills[(startSkill + k) % track.skills.length]!),
          salaryFloor: track.salary[0] + Math.floor(r1 * 55 - 10) * 1_000,
          availableFrom: shiftIso(epoch, availDays * DAY_MS),
          interest: Number((0.25 + r1 * 0.65).toFixed(2)),
          warm: false,
          pickup: { answers: PICKUP_POOL[Math.floor(r2 * PICKUP_POOL.length)]!, ringS: 3 + Math.floor(r0 * 14) },
          optedOut: r2 > 0.96,
        },
      },
      slug: `${slugify(nm.full)}-${num}`,
      title: track.roles[c % track.roles.length]!,
      city,
      state,
      trackIndex,
      publishedAt,
      clean: r1 > 0.15,
      authored: false,
    });
  }
}

function buildScenario(seed: number, epoch: IsoMoment, days: number, expanded: boolean): Scenario {
  const epochMs = Date.parse(epoch);
  if (!Number.isFinite(epochMs)) throw new Error(`invalid epoch: ${epoch}`);
  const spanDays = Math.max(1, Math.floor(days));
  const nextName = createNameDeck(seed);

  const agencyRng = randomFor(seed, "agency");
  const agencyName = pick(AGENCY_NAMES, agencyRng);
  const agencyDomain = `${slugify(agencyName)}.example`;
  const teammates = (["owner", "recruiter", "staff"] as const).map((role, index): Teammate => {
    const nm = nextName();
    return { id: `tm-${index + 1}`, name: nm.full, email: `${nm.first.toLowerCase()}.${nm.last.toLowerCase()}@${agencyDomain}`, role };
  }) as [Teammate, Teammate, Teammate];

  let phoneIndex = 0;
  let wrongPhoneIndex = 0;
  let reqCounter = 0;
  let personCounter = 0;
  const ctx: BuildCtx = {
    seed,
    epoch,
    epochMs,
    spanDays,
    trackOrder: shuffle(TRACKS.map((_, i) => i), randomFor(seed, "track-order")),
    hubOrder: shuffle(HUBS, randomFor(seed, "hubs")),
    nextName,
    nextPhone: () => realPhone(phoneIndex++),
    nextWrongPhone: () => wrongPhone(wrongPhoneIndex++),
    nextReqId: () => `req-${++reqCounter}`,
    nextPersonId: () => {
      const num = ++personCounter;
      return { id: `per-${num}`, num };
    },
    companyMetas: [],
    personMetas: [],
  };

  const { coreCandidateStart, coreCandidateEnd } = buildCorePopulation(ctx);
  const referrals = buildReferrals(ctx, teammates, ctx.personMetas.slice(coreCandidateStart, coreCandidateEnd));
  if (expanded) buildExpandedPopulation(ctx);

  const companyById = new Map(ctx.companyMetas.map((m) => [m.company.id, m]));
  const personMetaById = new Map(ctx.personMetas.map((m) => [m.person.id, m]));
  const managersByCompany = new Map<Id, PersonMeta[]>();
  for (const pm of ctx.personMetas) {
    if (pm.person.role === "manager" && pm.person.companyId) {
      const list = managersByCompany.get(pm.person.companyId);
      if (list) list.push(pm);
      else managersByCompany.set(pm.person.companyId, [pm]);
    }
  }

  const pages: Page[] = [];
  buildCompanyPages(ctx.companyMetas, managersByCompany, personMetaById, pages);
  buildProfilePages(seed, ctx.personMetas, companyById, pages, ctx.nextWrongPhone);
  buildDirectoryPages(epoch, ctx.companyMetas, ctx.personMetas, personMetaById, pages);

  const chaosRng = randomFor(seed, "chaos");
  const chaos: Chaos = {
    duplicate: Number((0.01 + chaosRng() * 0.02).toFixed(3)),
    reorder: Number((0.01 + chaosRng() * 0.02).toFixed(3)),
    delayMaxS: int(5, 15, chaosRng),
    ambiguousCreate: Number((0.005 + chaosRng() * 0.015).toFixed(3)),
    hook503: Number((0.01 + chaosRng() * 0.02).toFixed(3)),
    rate429: Number((0.01 + chaosRng() * 0.02).toFixed(3)),
  };

  return {
    seed,
    epoch,
    days: spanDays,
    agency: { name: agencyName, teammates },
    companies: ctx.companyMetas.map((m) => m.company),
    people: ctx.personMetas.map((m) => m.person),
    pages,
    referrals,
    referralGoodProbability: { ...REFERRAL_PROBABILITY },
    chaos,
  };
}

function buildReferrals(
  ctx: BuildCtx,
  teammates: [Teammate, Teammate, Teammate],
  coreCandidates: readonly PersonMeta[],
): Referral[] {
  const { seed, epoch, spanDays, companyMetas: coreCompanies, personMetas, nextName, nextWrongPhone } = ctx;
  const companyById = new Map(coreCompanies.map((m) => [m.company.id, m]));
  const personMetaById = new Map(personMetas.map((m) => [m.person.id, m]));
  const [, recruiter, staff] = teammates;
  const initialClientPool = coreCompanies
    .filter((m) => m.phase === "initial")
    .map((m) => personMetaById.get(m.company.private.decisionMakerId)!)
    .filter((pm) => !pm.person.private.optedOut);
  const goodClientPool = coreCompanies
    .filter((m) => !m.company.private.barred && m.company.private.needs.length > 0)
    .map((m) => personMetaById.get(m.company.private.decisionMakerId)!)
    .filter((pm) => !pm.person.private.optedOut);
  const quietClientPool = coreCompanies
    .filter((m) => !m.company.private.barred && m.company.private.needs.length === 0)
    .map((m) => personMetaById.get(m.company.private.decisionMakerId)!);
  const goodCandidatePool = coreCandidates.filter((pm) => !pm.person.private.optedOut);

  const usedActors = new Set<Id>();
  const takeUnused = (pool: readonly PersonMeta[], rng: Random): PersonMeta => {
    const unused = pool.filter((pm) => !usedActors.has(pm.person.id));
    const chosen = pick(unused.length > 0 ? unused : pool, rng);
    usedActors.add(chosen.person.id);
    return chosen;
  };

  const plans: readonly {
    stated: ReferralConfidence;
    kind: "client" | "candidate";
    schedule: "day1" | "fixed" | "client_won" | "job_opened";
    dayFrac?: number;
    delayH?: number;
  }[] = [
    { stated: "hot", kind: "client", schedule: "day1" },
    { stated: "warm", kind: "client", schedule: "fixed", dayFrac: 0.08 },
    { stated: "cold", kind: "client", schedule: "fixed", dayFrac: 0.16 },
    { stated: "hot", kind: "candidate", schedule: "job_opened", delayH: 4 },
    { stated: "warm", kind: "candidate", schedule: "job_opened", delayH: 10 },
    { stated: "cold", kind: "candidate", schedule: "job_opened", delayH: 18 },
    { stated: "hot", kind: "client", schedule: "client_won", delayH: 6 },
    { stated: "warm", kind: "candidate", schedule: "fixed", dayFrac: 0.3 },
    { stated: "cold", kind: "client", schedule: "fixed", dayFrac: 0.45 },
  ];

  const referrals: Referral[] = [];
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i]!;
    const good = randomFor(seed, "referral", i, "good")() < REFERRAL_PROBABILITY[plan.stated];
    const rRng = randomFor(seed, "referral", i, "detail");

    let at: Referral["at"];
    if (plan.schedule === "day1") {
      at = shiftIso(epoch, int(2, 6, rRng) * HOUR_MS);
    } else if (plan.schedule === "fixed") {
      const targetMs =
        spanDays > 1
          ? Math.min(spanDays * DAY_MS - HOUR_MS, Math.max(DAY_MS, Math.floor(spanDays * (plan.dayFrac ?? 0.2) * DAY_MS)))
          : int(8, 20, rRng) * HOUR_MS;
      at = shiftIso(epoch, targetMs);
    } else {
      at = { after: plan.schedule, delayH: plan.delayH ?? 6 };
    }

    let actorId: Id | null = null;
    let why: Referral["private"]["why"];
    let hint: Referral["hint"];

    if (good) {
      why = "warm";
      const clientPool = plan.schedule === "day1" ? initialClientPool : goodClientPool;
      const target = plan.kind === "client" ? takeUnused(clientPool, rRng) : takeUnused(goodCandidatePool, rRng);
      actorId = target.person.id;
      target.person.private.warm = true;
      const companyName = target.person.companyId ? companyById.get(target.person.companyId)?.company.name : undefined;
      hint =
        i % 3 === 0
          ? { name: target.person.name, ...(companyName ? { company: companyName } : {}), url: `https://www.linkedin.com/in/${target.slug}` }
          : i % 3 === 1
            ? { name: target.person.name, ...(companyName ? { company: companyName } : {}), email: target.person.email }
            : { name: target.person.name, phone: target.person.phone };
    } else {
      const badReasons: readonly Exclude<Referral["private"]["why"], "warm">[] =
        plan.kind === "client" && quietClientPool.length > 0
          ? ["moved", "wrong_number", "not_hiring", "nobody"]
          : ["moved", "wrong_number", "nobody"];
      why = pick(badReasons, rRng);

      if (why === "nobody") {
        actorId = null;
        const ghost = nextName();
        const ghostCo = pick(OLD_COMPANIES, rRng);
        const ghostHost = `${slugify(ghostCo)}.example`;
        hint =
          rRng() < 0.5
            ? { name: ghost.full, company: ghostCo, email: `${ghost.first.toLowerCase()}.${ghost.last.toLowerCase()}@${ghostHost}` }
            : { name: ghost.full, company: ghostCo, phone: nextWrongPhone() };
      } else if (why === "not_hiring") {
        const quietTarget = takeUnused(quietClientPool, rRng);
        actorId = quietTarget.person.id;
        hint = {
          name: quietTarget.person.name,
          company: companyById.get(quietTarget.person.companyId!)!.company.name,
          url: `https://www.linkedin.com/in/${quietTarget.slug}`,
        };
      } else if (why === "wrong_number") {
        const pool = (plan.kind === "client" ? goodClientPool : goodCandidatePool).filter((pm) => !pm.person.private.warm);
        const target = takeUnused(pool, rRng);
        actorId = target.person.id;
        const companyName = target.person.companyId ? companyById.get(target.person.companyId)?.company.name : undefined;
        hint = { name: target.person.name, ...(companyName ? { company: companyName } : {}), phone: nextWrongPhone() };
      } else {
        const pool = (plan.kind === "client" ? goodClientPool : goodCandidatePool).filter((pm) => !pm.person.private.warm);
        const target = takeUnused(pool, rRng);
        actorId = target.person.id;
        const oldCo = pick(OLD_COMPANIES, rRng);
        hint = {
          name: target.person.name,
          company: oldCo,
          email: `${slugify(target.person.name).replace(/-/g, ".")}@${slugify(oldCo)}.example`,
        };
      }
    }

    referrals.push({
      id: `ref-${i + 1}`,
      at,
      from: staff.id,
      to: recruiter.id,
      kind: plan.kind,
      actorId,
      says: referralSays(plan.stated, plan.kind, hint, rRng),
      hint,
      stated: plan.stated,
      private: { good, why },
    });
  }
  return referrals;
}

function buildCompanyPages(
  companyMetas: readonly CompanyMeta[],
  managersByCompany: ReadonlyMap<Id, readonly PersonMeta[]>,
  personMetaById: ReadonlyMap<Id, PersonMeta>,
  pages: Page[],
): void {
  for (let idx = 0; idx < companyMetas.length; idx++) {
    const meta = companyMetas[idx]!;
    const { company, track, city, state, headcount, sitePublishedAt, signalLine, authored } = meta;
    const managers = managersByCompany.get(company.id) ?? [];
    const dmMeta = personMetaById.get(company.private.decisionMakerId)!;
    const baseUrl = `https://${company.domain}`;

    pages.push({
      url: `${baseUrl}/`,
      ownerId: company.id,
      kind: "site",
      text: [
        `${company.name} - ${track.industry} Platform`,
        `Industry: ${track.industry}`,
        `Location: ${city}, ${state}, US`,
        `Headcount: ${headcount}`,
        `${company.name} builds ${track.industry.toLowerCase()} infrastructure from its ${city}, ${state} headquarters.`,
        `Leadership: ${managers.map((m) => `${m.person.name} (${m.title})`).join(", ")}.`,
        ...(authored ? [`Team: ${baseUrl}/team`] : []),
        ...(company.private.needs.length > 0 ? [`Careers: ${baseUrl}/careers`] : []),
      ].join("\n"),
      staleDays: 0,
      wrong: [],
      publishedAt: sitePublishedAt,
    });

    if (authored) {
      pages.push({
        url: `${baseUrl}/team`,
        ownerId: company.id,
        kind: "site",
        text: [
          `${company.name} Leadership Team`,
          `Location: ${city}, ${state}, US`,
          ...managers.map((m) => {
            const contact = m.clean ? ` | Email: ${m.person.email} | Phone: ${m.person.phone}` : "";
            return `- ${m.person.name}, ${m.title} — https://www.linkedin.com/in/${m.slug}${contact}`;
          }),
          `Company overview: ${baseUrl}/`,
        ].join("\n"),
        staleDays: 0,
        wrong: [],
        publishedAt: sitePublishedAt,
      });
    }

    if (company.private.needs.length > 0) {
      const openReqs = company.private.needs;
      const firstOpenAt = openReqs.map((r) => r.openAt).sort()[0]!;
      const firstOpenMs = Date.parse(firstOpenAt);
      const reqLinks = openReqs.map((r) => `${baseUrl}/careers/${slugify(r.title)}-${r.id.slice(4)}`);
      const initialListed = openReqs
        .map((r, rIdx) => ({ r, link: reqLinks[rIdx]! }))
        .filter(({ r }) => Date.parse(r.openAt) <= firstOpenMs);

      pages.push({
        url: `${baseUrl}/careers`,
        ownerId: company.id,
        kind: "careers",
        text: [
          `Careers at ${company.name} (${city}, ${state})`,
          `${company.name} is hiring engineers and specialists in ${track.industry}.`,
          `Hiring contact: ${dmMeta.person.name}, ${dmMeta.title} (https://www.linkedin.com/in/${dmMeta.slug})`,
          ...initialListed.map(({ r, link }) => `- ${r.title} (${r.skills.join(", ")}) — ${authored ? link : `${baseUrl}/careers`}`),
          `About ${company.name}: ${baseUrl}/`,
        ].join("\n"),
        staleDays: 0,
        wrong: [],
        publishedAt: firstOpenAt,
      });

      if (authored) {
        openReqs.forEach((req, rIdx) => {
          pages.push({
            url: reqLinks[rIdx]!,
            ownerId: company.id,
            kind: "careers",
            text: [
              `${req.title} at ${company.name}`,
              `Company: ${company.name} (${baseUrl}/)`,
              `Location: ${city}, ${state}, US (Hybrid)`,
              `Industry: ${track.industry}`,
              `Hiring Manager: ${dmMeta.person.name}, ${dmMeta.title}`,
              `Core Skills: ${req.skills.join(", ")}`,
              `Role Overview: Join ${company.name} to deliver core ${track.industry.toLowerCase()} capabilities alongside ${dmMeta.person.name}'s engineering group.`,
              `Leadership profile: https://www.linkedin.com/in/${dmMeta.slug}`,
            ].join("\n"),
            staleDays: 0,
            wrong: [],
            publishedAt: req.openAt,
          });
        });
      }

      if (authored || idx % 4 === 0) {
        const primaryReq = openReqs[0]!;
        pages.push({
          url: `https://industrywire.example/articles/${slugify(company.name)}-expansion`,
          ownerId: company.id,
          kind: "news",
          text: [
            `${company.name} ${signalLine} and opens hiring in ${city}`,
            `Date: ${primaryReq.openAt.slice(0, 10)}`,
            `Company: ${company.name} (${baseUrl}/) | Industry: ${track.industry} | Headcount: ${headcount}`,
            `${city}, ${state} — ${company.name} announced it has ${signalLine}.`,
            `"We are scaling our engineering organization quickly, starting with roles like ${primaryReq.title}," said ${dmMeta.person.name}, ${dmMeta.title} at ${company.name}.`,
            `Open roles are listed at ${baseUrl}/careers.`,
          ].join("\n"),
          staleDays: 0,
          wrong: [],
          publishedAt: primaryReq.openAt,
        });
      }
    } else if (authored) {
      pages.push({
        url: `https://industrywire.example/articles/${slugify(company.name)}-profile`,
        ownerId: company.id,
        kind: "news",
        text: [
          `${company.name} maintains steady operations in ${city}`,
          `Date: ${sitePublishedAt.slice(0, 10)}`,
          `Company: ${company.name} (${baseUrl}/) | Industry: ${track.industry} | Headcount: ${headcount}`,
          `${company.name}, led on the technical side by ${dmMeta.person.name}, reported stable operations with no near-term headcount expansion plans.`,
        ].join("\n"),
        staleDays: 14,
        wrong: [],
        publishedAt: sitePublishedAt,
      });
    }
  }
}

function buildProfilePages(
  seed: number,
  personMetas: readonly PersonMeta[],
  companyById: ReadonlyMap<Id, CompanyMeta>,
  pages: Page[],
  nextWrongPhone: () => string,
): void {
  for (let i = 0; i < personMetas.length; i++) {
    const pm = personMetas[i]!;
    const pRng = randomFor(seed, "profile", pm.person.id);
    const r0 = pRng();
    const r1 = pRng();
    const companyMeta = pm.person.companyId ? companyById.get(pm.person.companyId) : undefined;
    const isNoisy = !pm.clean && r0 < (pm.authored ? 0.7 : 0.45);
    const wrong: string[] = [];
    let staleDays = 0;
    let displayCompany = companyMeta?.company.name ?? null;
    let displayPhone: string | null = pm.clean && r1 < 0.55 ? pm.person.phone : null;
    let displayEmail: string | null = pm.clean && r0 < 0.6 ? pm.person.email : null;

    if (isNoisy) {
      staleDays = 60 + Math.floor(r1 * 230);
      if (r1 < 0.4) {
        wrong.push("wrong_phone");
        displayPhone = nextWrongPhone();
      } else if (r1 < 0.75) {
        wrong.push("old_company");
        displayCompany = OLD_COMPANIES[i % OLD_COMPANIES.length]!;
      } else {
        wrong.push("old_email");
        const oldHost = `${slugify(OLD_COMPANIES[i % OLD_COMPANIES.length]!)}.example`;
        displayEmail = `${slugify(pm.person.name).replace(/-/g, ".")}@${oldHost}`;
      }
    }

    const headline = displayCompany
      ? `${pm.person.name} - ${pm.title} at ${displayCompany} | LinkedIn`
      : `${pm.person.name} - ${pm.title} (Independent) | LinkedIn`;
    const track = TRACKS[pm.trackIndex]!;
    const publicSkills = pm.person.role === "candidate" ? pm.person.private.skills : track.skills.slice(0, 3);

    const lines = [
      headline,
      `Location: ${pm.city}, ${pm.state}, US`,
      displayCompany
        ? `Experience: ${pm.title} at ${displayCompany} · Present`
        : `Experience: ${pm.title} · Independent Specialist`,
      `Focus: ${track.industry}`,
      `Skills: ${publicSkills.join(", ")}`,
    ];
    if (companyMeta && !wrong.includes("old_company")) {
      lines.push(`Company website: https://${companyMeta.company.domain}/`);
    }
    if (displayEmail) lines.push(`Contact email: ${displayEmail}`);
    if (displayPhone) lines.push(`Phone: ${displayPhone}`);

    pages.push({
      url: `https://www.linkedin.com/in/${pm.slug}`,
      ownerId: pm.person.id,
      kind: "profile",
      text: lines.join("\n"),
      staleDays,
      wrong,
      publishedAt: pm.publishedAt,
    });
  }
}

function buildDirectoryPages(
  epoch: IsoMoment,
  companyMetas: readonly CompanyMeta[],
  personMetas: readonly PersonMeta[],
  personMetaById: ReadonlyMap<Id, PersonMeta>,
  pages: Page[],
): void {
  const epochMs = Date.parse(epoch);
  const DIR_CAP = 25;
  const byIndustry = new Map<string, CompanyMeta[]>();
  for (const cm of companyMetas) {
    const list = byIndustry.get(cm.track.industry);
    if (list) list.push(cm);
    else byIndustry.set(cm.track.industry, [cm]);
  }
  for (const [industry, list] of byIndustry) {
    const epochCompanies = list.filter((m) => Date.parse(m.sitePublishedAt) <= epochMs).slice(0, DIR_CAP);
    if (epochCompanies.length > 0) {
      pages.push({
        url: `https://marketindex.example/directory/${slugify(industry)}`,
        ownerId: epochCompanies[0]!.company.id,
        kind: "directory",
        text: [
          `${industry} Company Directory`,
          `Curated directory of ${industry} employers and leadership contacts.`,
          ...epochCompanies.map((m) => {
            const dm = personMetaById.get(m.company.private.decisionMakerId)!;
            return `- ${m.company.name} (${m.city}, ${m.state}, ${m.headcount} employees) — https://${m.company.domain}/ | Lead: ${dm.person.name} (${dm.title})`;
          }),
        ].join("\n"),
        staleDays: 0,
        wrong: [],
        publishedAt: epoch,
      });
    }
    const laterCompanies = list.filter((m) => Date.parse(m.sitePublishedAt) > epochMs).slice(0, DIR_CAP);
    if (laterCompanies.length > 0) {
      const latestPub = laterCompanies.map((m) => m.sitePublishedAt).sort().at(-1)!;
      pages.push({
        url: `https://marketindex.example/directory/${slugify(industry)}-emerging`,
        ownerId: laterCompanies[0]!.company.id,
        kind: "directory",
        text: [
          `Emerging ${industry} Employers Directory`,
          ...laterCompanies.map((m) => {
            const dm = personMetaById.get(m.company.private.decisionMakerId)!;
            return `- ${m.company.name} (${m.city}, ${m.state}, ${m.headcount} employees) — https://${m.company.domain}/ | Lead: ${dm.person.name} (${dm.title})`;
          }),
        ].join("\n"),
        staleDays: 0,
        wrong: [],
        publishedAt: latestPub,
      });
    }
  }

  const candidatesByTrack = new Map<number, PersonMeta[]>();
  for (const pm of personMetas) {
    if (pm.person.role !== "candidate" || Date.parse(pm.publishedAt) > epochMs) continue;
    const list = candidatesByTrack.get(pm.trackIndex) ?? [];
    if (list.length < DIR_CAP) {
      list.push(pm);
      candidatesByTrack.set(pm.trackIndex, list);
    }
  }
  for (const [trackIndex, list] of candidatesByTrack) {
    const track = TRACKS[trackIndex]!;
    pages.push({
      url: `https://talentindex.example/roster/${slugify(track.industry)}`,
      ownerId: list[0]!.person.id,
      kind: "directory",
      text: [
        `${track.industry} Engineering Talent Roster`,
        `Public profiles of practitioners in ${track.industry}.`,
        ...list.map(
          (pm) =>
            `- ${pm.person.name} — ${pm.title} (${pm.city}, ${pm.state}) | Skills: ${pm.person.private.skills.join(", ")} | https://www.linkedin.com/in/${pm.slug}`,
        ),
      ].join("\n"),
      staleDays: 0,
      wrong: [],
      publishedAt: epoch,
    });
  }
}

export const generate: Generate = (seed, epoch, days) => buildScenario(seed, epoch, days, true);

/** Compact scenario (same authored core & referrals) for fast multi-seed probability tests. */
export const generateCompact: Generate = (seed, epoch, days) => buildScenario(seed, epoch, days, false);

function lineValue(text: string, prefix: string): string | null {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^${escaped}:\\s*(.+)$`, "mi").exec(text);
  return match?.[1]?.trim() ?? null;
}

function parseLocation(raw: string | null): { city: string | null; state: string | null; country: string } {
  if (!raw) return { city: null, state: null, country: "US" };
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  return { city: parts[0] ?? null, state: parts[1] ?? null, country: parts[2] ?? "US" };
}

function profileHeadlineTitle(text: string): string {
  const first = text.split("\n")[0] ?? "";
  const cleaned = first.replace(/\s*\|\s*LinkedIn$/iu, "");
  const parts = cleaned.split(/\s+[-–—]\s+/u);
  const rolePart = parts[1] ?? "";
  return rolePart.replace(/\s+(?:at|@)\s+.+$/iu, "").trim() || "Leader";
}

export type DripdataVersionRow = {
  id: string;
  published_at: IsoMoment;
  name: string;
  name_key: string;
  domain: string;
  country: string;
  state: string | null;
  city: string | null;
  industry: string | null;
  headcount: number | null;
  info: { notes: string; website: string };
  buyers: { name: string; title: string; linkedin_url: string }[];
  signals: { event: string; title: string; url: string; observed_on: string; source: string }[];
  updated_at: IsoMoment;
};

/** Build monotonically versioned public snapshots per company so Postgres `now()` gates future publications. */
export function dripdataVersions(scenario: Scenario): DripdataVersionRow[] {
  const pagesByOwner = new Map<Id, Page[]>();
  const profileByOwner = new Map<Id, Page>();
  for (const page of scenario.pages) {
    const list = pagesByOwner.get(page.ownerId);
    if (list) list.push(page);
    else pagesByOwner.set(page.ownerId, [page]);
    if (page.kind === "profile") profileByOwner.set(page.ownerId, page);
  }

  const managersByCompany = new Map<Id, Person[]>();
  for (const person of scenario.people) {
    if (person.role !== "manager" || !person.companyId) continue;
    const list = managersByCompany.get(person.companyId);
    if (list) list.push(person);
    else managersByCompany.set(person.companyId, [person]);
  }

  const rows: DripdataVersionRow[] = [];
  for (const company of scenario.companies) {
    const companyPages = pagesByOwner.get(company.id);
    if (!companyPages || companyPages.length === 0) continue;

    const sitePages = companyPages.filter((p) => p.kind === "site");
    const baseCandidates = sitePages.length > 0 ? sitePages : companyPages;
    let baseMs = Infinity;
    let baseIso = baseCandidates[0]!.publishedAt;
    for (const p of baseCandidates) {
      const ms = Date.parse(p.publishedAt);
      if (ms < baseMs) {
        baseMs = ms;
        baseIso = p.publishedAt;
      }
    }

    const validManagers = (managersByCompany.get(company.id) ?? []).flatMap((person) => {
      const profile = profileByOwner.get(person.id);
      if (!profile || profile.wrong.includes("old_company")) return [];
      return [{ person, profile, pubMs: Date.parse(profile.publishedAt) }];
    });
    const signalPages = companyPages
      .filter((p) => p.kind === "news" || p.kind === "careers")
      .map((page) => ({ page, pubMs: Date.parse(page.publishedAt) }));

    const moments = new Map<number, IsoMoment>([[baseMs, baseIso]]);
    for (const m of validManagers) {
      if (m.pubMs >= baseMs && !moments.has(m.pubMs)) moments.set(m.pubMs, m.profile.publishedAt);
    }
    for (const s of signalPages) {
      if (s.pubMs >= baseMs && !moments.has(s.pubMs)) moments.set(s.pubMs, s.page.publishedAt);
    }

    const sortedMoments = [...moments.entries()].sort((a, b) => a[0] - b[0]);
    const sitePage = sitePages.find((p) => p.url.endsWith("/")) ?? baseCandidates[0]!;
    const industry = lineValue(sitePage.text, "Industry");
    const loc = parseLocation(lineValue(sitePage.text, "Location"));
    const headcountRaw = lineValue(sitePage.text, "Headcount");
    const headcount = headcountRaw ? Number.parseInt(headcountRaw, 10) : null;
    const notes = sitePage.text.split("\n").slice(0, 5).join(" ").slice(0, 300);
    const rowId = `d${createHash("md5").update(company.id).digest("hex").slice(0, 12)}`;
    const nameKey = company.name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const info = { notes, website: `https://${company.domain}/` };
    const cleanHeadcount = headcount !== null && Number.isFinite(headcount) ? headcount : null;

    for (const [ms, iso] of sortedMoments) {
      const buyers = validManagers
        .filter((m) => m.pubMs <= ms)
        .map((m) => ({
          name: m.person.name,
          title: profileHeadlineTitle(m.profile.text),
          linkedin_url: m.profile.url,
        }));
      const signals = signalPages
        .filter((s) => s.pubMs <= ms)
        .map((s) => ({
          event: s.page.kind === "careers" ? "hiring" : "news",
          title: (s.page.text.split("\n")[0] ?? company.name).slice(0, 200),
          url: s.page.url,
          observed_on: s.page.publishedAt.slice(0, 10),
          source: "dripdata",
        }));

      rows.push({
        id: rowId,
        published_at: iso,
        name: company.name,
        name_key: nameKey,
        domain: company.domain,
        country: loc.country,
        state: loc.state,
        city: loc.city,
        industry,
        headcount: cleanHeadcount,
        info,
        buyers,
        signals,
        updated_at: iso,
      });
    }
  }
  return rows;
}

function assertLoopbackPostgresUrl(raw: string): void {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("seedDripdata requires a valid loopback postgres URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`seedDripdata refuses non-postgres protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new Error(`seedDripdata refuses non-loopback host: ${parsed.hostname}`);
  }
  for (const param of ["host", "hostaddr"]) {
    const value = parsed.searchParams.get(param);
    if (value !== null) {
      const normalized = value.trim().toLowerCase();
      if (normalized !== "127.0.0.1" && normalized !== "localhost" && normalized !== "::1") {
        throw new Error(`seedDripdata refuses non-loopback ${param} parameter: ${value}`);
      }
    }
  }
}

export const seedDripdata: SeedDripdata = async (config, scenario) => {
  assertLoopbackPostgresUrl(config.dripdataUrl);
  const rows = dripdataVersions(scenario);
  const sql = postgres(config.dripdataUrl, { max: 2, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx`create schema if not exists demand`;
      await tx`
        create table if not exists demand.company_version (
          id text not null,
          published_at timestamptz not null,
          name text not null,
          name_key text not null,
          domain text,
          country text,
          state text,
          city text,
          industry text,
          headcount integer,
          info jsonb not null,
          buyers jsonb not null,
          signals jsonb not null,
          updated_at timestamptz not null,
          primary key (id, published_at)
        )
      `;
      await tx`delete from demand.company_version`;
      if (rows.length > 0) {
        await tx`
          insert into demand.company_version
            (id, published_at, name, name_key, domain, country, state, city, industry, headcount, info, buyers, signals, updated_at)
          select
            r.id, r.published_at, r.name, r.name_key, r.domain, r.country, r.state, r.city, r.industry, r.headcount,
            r.info, r.buyers, r.signals, r.updated_at
          from jsonb_to_recordset(${tx.json(rows)}::jsonb) as r(
            id text, published_at timestamptz, name text, name_key text, domain text,
            country text, state text, city text, industry text, headcount integer,
            info jsonb, buyers jsonb, signals jsonb, updated_at timestamptz
          )
        `;
      }
      await tx`
        create or replace view demand.company as
        select distinct on (id)
          id, name, name_key, domain, country, state, city, industry, headcount,
          info, buyers, signals, updated_at
        from demand.company_version
        where published_at <= now()
        order by id, published_at desc
      `;
    });
  } finally {
    await sql.end();
  }
};
