import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { ReferralConfidence, RunConfig, Scenario, WorldPorts } from "../contract.ts";
import { dripdataVersions, generate, generateCompact, randomFor, seedDripdata } from "../scenario/generate.ts";
import { lookup } from "../world/providers/lookup.ts";
import { web } from "../world/providers/web.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const DAYS = 90;
const DAY_MS = 86_400_000;
const SAFE_PHONE_RE = /^\+1[2-9]\d{2}55501\d{2}$/;
const EMAIL_RE = /^[^\s@,;<>"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const LINKEDIN_RE = /^https:\/\/www\.linkedin\.com\/in\/[^\s@/?#%:(),]{2,200}$/;

function stubWorld(scenario: Scenario, nowIso: string): WorldPorts {
  const config: RunConfig = {
    seed: scenario.seed,
    epoch: scenario.epoch,
    days: scenario.days,
    mode: "rules",
    runDir: "/tmp/opencode/dw-test",
    gatewayPort: 3110,
    webPort: 3100,
    postgresPort: 3102,
    blobPort: 3103,
    databaseUrl: "postgres://unused",
    dripdataUrl: "postgres://unused",
    publicUrl: "http://127.0.0.1:3100",
    offsetFile: "/tmp/opencode/dw-offset",
    model: { kind: "script" },
  };
  const byId = new Map(scenario.people.map((p) => [p.id, p]));
  const byAddr = new Map<string, (typeof scenario.people)[number]>();
  for (const p of scenario.people) {
    byAddr.set(p.email.toLowerCase(), p);
    byAddr.set(p.phone, p);
  }
  return {
    config,
    scenario,
    now: () => new Date(nowIso),
    random: randomFor,
    actor: (id) => byId.get(id),
    actorByAddress: (address) => byAddr.get(address.trim().toLowerCase()) ?? byAddr.get(address.trim()),
    stimulus: () => {},
    schedule: () => {},
    onStage: () => {},
    stage: () => {},
    deliver: async () => {},
    ledger: () => {},
    hook: async () => new Response("ok"),
  };
}

async function sonarCall(world: WorldPorts, name: string, args: Record<string, unknown>) {
  const req = new Request("http://127.0.0.1:3110/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const res = await web(req, "127.0.0.1:3110", world);
  assert.equal(res.status, 200);
  return (await res.json()) as {
    jsonrpc: string;
    id: number;
    result: { isError: boolean; structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[] };
  };
}

test("randomFor matches SHA-256 contract and streams are independent and reproducible", () => {
  const expected0 =
    createHash("sha256").update(JSON.stringify([7, "actor", "per-1", 0])).digest().readUInt32BE(0) / 0x1_0000_0000;
  const expected1 =
    createHash("sha256").update(JSON.stringify([7, "actor", "per-1", 1])).digest().readUInt32BE(0) / 0x1_0000_0000;

  const streamA = randomFor(7, "actor", "per-1");
  const streamB = randomFor(7, "actor", "per-1");
  const streamOther = randomFor(7, "actor", "per-2");

  assert.equal(streamA(), expected0);
  assert.equal(streamA(), expected1);
  assert.equal(streamB(), expected0);
  assert.notEqual(streamOther(), expected0);
});

test("generate is byte-deterministic, varied across seeds, and matches compact referrals", () => {
  assert.equal(typeof seedDripdata, "function");
  const first = generate(1, EPOCH, DAYS);
  const second = generate(1, EPOCH, DAYS);
  const other = generate(2, EPOCH, DAYS);
  const compact = generateCompact(1, EPOCH, DAYS);

  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.notEqual(JSON.stringify(first.companies.slice(0, 20)), JSON.stringify(other.companies.slice(0, 20)));
  assert.notEqual(JSON.stringify(first.people.slice(0, 20)), JSON.stringify(other.people.slice(0, 20)));
  assert.deepEqual(first.referrals, compact.referrals);
  assert.ok(compact.people.length < 100, "compact generator should stay small for fast probability tests");
});

test("scaled population has >= 2,000 callable people, safe unique phones, authored detail, and day-one + later BD leads", () => {
  const scenario = generate(1, EPOCH, DAYS);
  const epochMs = Date.parse(EPOCH);

  assert.deepEqual(
    scenario.agency.teammates.map((t) => t.role),
    ["owner", "recruiter", "staff"],
  );
  assert.equal(new Set(scenario.agency.teammates.map((t) => t.email)).size, 3);

  const companyById = new Map(scenario.companies.map((c) => [c.id, c]));
  const personById = new Map(scenario.people.map((p) => [p.id, p]));
  const domains = new Set<string>();
  for (const company of scenario.companies) {
    assert.match(company.domain, DOMAIN_RE);
    assert.ok(!domains.has(company.domain), `duplicate domain: ${company.domain}`);
    domains.add(company.domain);
    const dm = personById.get(company.private.decisionMakerId);
    assert.ok(dm && dm.role === "manager");
  }

  const emails = new Set<string>();
  const phones = new Set<string>();
  const names = new Set<string>();
  let callable = 0;
  for (const person of scenario.people) {
    assert.match(person.email, EMAIL_RE);
    assert.match(person.phone, SAFE_PHONE_RE);
    assert.ok(!emails.has(person.email), `duplicate email: ${person.email}`);
    assert.ok(!phones.has(person.phone), `duplicate phone: ${person.phone}`);
    assert.ok(!names.has(person.name), `duplicate name: ${person.name}`);
    emails.add(person.email);
    phones.add(person.phone);
    names.add(person.name);
    const co = person.companyId ? companyById.get(person.companyId) : undefined;
    if (!person.private.optedOut && !co?.private.barred) callable++;
  }
  assert.ok(callable >= 2_000, `expected >= 2,000 distinct callable synthetic people, got ${callable}`);

  // Every person has a unique linked LinkedIn profile page; all five page kinds exist
  const kinds = new Set<string>();
  const entityIds = new Set([...companyById.keys(), ...personById.keys()]);
  const profileUrls = new Set<string>();
  const profileOwnerIds = new Set<string>();
  const careersByOwner = new Map<string, (typeof scenario.pages)[number][]>();
  for (const page of scenario.pages) {
    kinds.add(page.kind);
    assert.ok(entityIds.has(page.ownerId), `unknown ownerId: ${page.ownerId}`);
    if (page.kind === "profile") {
      assert.match(page.url, LINKEDIN_RE);
      assert.ok(!profileUrls.has(page.url), `duplicate profile url: ${page.url}`);
      profileUrls.add(page.url);
      profileOwnerIds.add(page.ownerId);
    } else if (page.kind === "careers") {
      const list = careersByOwner.get(page.ownerId) ?? [];
      list.push(page);
      careersByOwner.set(page.ownerId, list);
    }
  }
  assert.deepEqual([...kinds].sort(), ["careers", "directory", "news", "profile", "site"]);
  assert.equal(profileOwnerIds.size, scenario.people.length);

  // Authored flagship detail preserved (/team pages and per-req careers pages)
  assert.ok(scenario.pages.filter((p) => p.url.endsWith("/team")).length >= 10);
  assert.ok(scenario.pages.filter((p) => p.kind === "careers" && !p.url.endsWith("/careers")).length >= 10);

  // Large day-one BD pool AND multi-wave later BD leads
  const epochLeads = scenario.companies.filter((c) => {
    const dm = personById.get(c.private.decisionMakerId)!;
    const careers = careersByOwner.get(c.id) ?? [];
    return (
      !c.private.barred &&
      c.private.needs.some((r) => Date.parse(r.openAt) <= epochMs) &&
      careers.some((p) => Date.parse(p.publishedAt) <= epochMs) &&
      !dm.private.optedOut
    );
  });
  const laterLeads = scenario.companies.filter((c) => {
    const dm = personById.get(c.private.decisionMakerId)!;
    return !c.private.barred && c.private.needs.length > 0 && c.private.needs.every((r) => Date.parse(r.openAt) > epochMs) && !dm.private.optedOut;
  });
  assert.ok(epochLeads.length >= 100, `expected >= 100 day-one BD leads, got ${epochLeads.length}`);
  assert.ok(laterLeads.length >= 80, `expected >= 80 later-wave BD leads, got ${laterLeads.length}`);

  // Barred, quiet, and seeded noise all represented, with wrong phones disjoint from real phones
  assert.ok(scenario.companies.some((c) => c.private.barred));
  assert.ok(scenario.companies.some((c) => !c.private.barred && c.private.needs.length === 0));
  const wrongPhonePages = scenario.pages.filter((p) => p.wrong.includes("wrong_phone"));
  assert.ok(wrongPhonePages.length > 0);
  for (const page of wrongPhonePages) {
    const wrongNum = /Phone:\s*(\+[0-9]+)/.exec(page.text)?.[1];
    assert.ok(wrongNum && SAFE_PHONE_RE.test(wrongNum));
    assert.ok(!phones.has(wrongNum), `wrong phone ${wrongNum} collided with real actor`);
  }
});

test("private truth is never exposed on public pages or in referral messages", () => {
  const scenario = generate(1, EPOCH, DAYS);
  const forbiddenMarkers = [
    "feeCeilingPct",
    "salaryFloor",
    "decisionMakerId",
    "optedOut",
    "availableFrom",
    "barred",
    "not_hiring",
    "wrong_number",
    "private.",
  ];

  const careersOverviewByOwner = new Map<string, (typeof scenario.pages)[number]>();
  for (const page of scenario.pages) {
    for (const marker of forbiddenMarkers) {
      assert.ok(!page.text.includes(marker), `page ${page.url} leaked marker ${marker}`);
    }
    assert.ok(!/\b(?:co|per|req|ref)-\d+\b/.test(page.text), `page ${page.url} leaked internal ID`);
    if (page.url.endsWith("/careers")) careersOverviewByOwner.set(page.ownerId, page);
  }

  for (const company of scenario.companies) {
    const overview = careersOverviewByOwner.get(company.id);
    if (!overview) continue;
    const pubMs = Date.parse(overview.publishedAt);
    for (const req of company.private.needs) {
      if (Date.parse(req.openAt) > pubMs) {
        assert.ok(!overview.text.includes(req.title), `future req ${req.title} leaked on earlier /careers page`);
      }
    }
  }

  for (const ref of scenario.referrals) {
    for (const marker of forbiddenMarkers) {
      assert.ok(!ref.says.includes(marker), `referral ${ref.id} leaked marker ${marker}`);
    }
    assert.ok(!/\b(?:good|moved|nobody)\b/i.test(ref.says), `referral ${ref.id} leaked private word`);
  }
});

test("probabilistic staff referrals include a day-one referral, obey invariants, and calibrate over 1,000 seeds", () => {
  const s1 = generateCompact(1, EPOCH, DAYS);
  const epochMs = Date.parse(EPOCH);
  const [, recruiter, staff] = s1.agency.teammates;

  assert.deepEqual(s1.referralGoodProbability, { hot: 0.7, warm: 0.45, cold: 0.2 });
  assert.ok(s1.referrals.length >= 6);

  const dayOne = s1.referrals.filter(
    (r) => typeof r.at === "string" && Date.parse(r.at) >= epochMs && Date.parse(r.at) < epochMs + DAY_MS,
  );
  assert.ok(dayOne.length >= 1, "expected at least one referral on day one");
  assert.ok(s1.referrals.some((r) => typeof r.at !== "string" && r.at.after === "job_opened"));
  assert.ok(s1.referrals.some((r) => typeof r.at !== "string" && r.at.after === "client_won"));

  const realEmails = new Set(s1.people.map((p) => p.email.toLowerCase()));
  const realPhones = new Set(s1.people.map((p) => p.phone));
  const companyById = new Map(s1.companies.map((c) => [c.id, c]));
  const personById = new Map(s1.people.map((p) => [p.id, p]));
  const goodActorIds = new Set<string>();

  for (const ref of s1.referrals) {
    assert.equal(ref.from, staff.id);
    assert.equal(ref.to, recruiter.id);
    if (ref.private.good) {
      assert.equal(ref.private.why, "warm");
      assert.ok(ref.actorId !== null);
      const actor = personById.get(ref.actorId)!;
      assert.ok(actor);
      assert.equal(actor.private.warm, true);
      assert.equal(actor.private.optedOut, false);
      if (actor.companyId && ref.kind === "client") {
        assert.equal(companyById.get(actor.companyId)?.private.barred, false);
      }
      goodActorIds.add(actor.id);
    } else {
      assert.notEqual(ref.private.why, "warm");
      if (ref.private.why === "nobody") {
        assert.equal(ref.actorId, null);
        if (ref.hint.email) assert.ok(!realEmails.has(ref.hint.email.toLowerCase()));
        if (ref.hint.phone) assert.ok(!realPhones.has(ref.hint.phone));
      } else {
        assert.ok(ref.actorId !== null);
        const actor = personById.get(ref.actorId)!;
        assert.equal(actor.private.warm, false);
        if (ref.private.why === "wrong_number" && ref.hint.phone) assert.ok(!realPhones.has(ref.hint.phone));
        if (ref.private.why === "moved" && ref.hint.email) assert.ok(!realEmails.has(ref.hint.email.toLowerCase()));
        if (ref.private.why === "not_hiring" && actor.companyId) {
          assert.equal(companyById.get(actor.companyId)?.private.needs.length, 0);
        }
      }
    }
  }
  for (const person of s1.people) {
    assert.equal(person.private.warm, goodActorIds.has(person.id));
  }

  // Calibration over 1,000 seeds via compact generator within 3 percentage points
  const totals: Record<ReferralConfidence, { good: number; count: number }> = {
    hot: { good: 0, count: 0 },
    warm: { good: 0, count: 0 },
    cold: { good: 0, count: 0 },
  };
  for (let seed = 1; seed <= 1_000; seed++) {
    const sc = generateCompact(seed, EPOCH, DAYS);
    for (const ref of sc.referrals) {
      totals[ref.stated].count++;
      if (ref.private.good) totals[ref.stated].good++;
    }
  }
  for (const level of ["hot", "warm", "cold"] as const) {
    const rate = totals[level].good / totals[level].count;
    const target = s1.referralGoodProbability[level];
    assert.ok(Math.abs(rate - target) <= 0.03, `${level} good share ${rate.toFixed(4)} drifted > 0.03 from ${target}`);
  }
});

test("web provider serves day-one and scaled pages for search, scrape, map, and mod_run honoring publication time", async () => {
  const scenario = generate(1, EPOCH, DAYS);
  const epochMs = Date.parse(EPOCH);
  const atEpoch = stubWorld(scenario, EPOCH);
  const atEnd = stubWorld(scenario, new Date(epochMs + DAYS * DAY_MS).toISOString());

  const initialCo = scenario.companies.find(
    (c) => !c.private.barred && c.private.needs.some((r) => Date.parse(r.openAt) <= epochMs),
  )!;
  const futurePage = scenario.pages.find((p) => Date.parse(p.publishedAt) > epochMs)!;
  assert.ok(futurePage);

  // Day-one lead discovery via DripSonar search
  const bdSearch = await sonarCall(atEpoch, "search", { query: `"${initialCo.name}" hiring`, limit: 10 });
  assert.equal(bdSearch.result.isError, false);
  const bdHits = (bdSearch.result.structuredContent?.results ?? []) as { url: string }[];
  assert.ok(bdHits.length >= 1);

  const searchRes = await sonarCall(atEpoch, "search", {
    query: `site:linkedin.com/in "${initialCo.name}"`,
    limit: 10,
  });
  const hits = (searchRes.result.structuredContent?.results ?? []) as { url: string; title: string }[];
  assert.ok(hits.length >= 1);
  assert.ok(hits.every((h) => h.url.includes("linkedin.com/in/")));

  // Unpublished future page hidden at epoch, readable with continuation at end
  const hiddenScrape = await sonarCall(atEpoch, "scrape", { url: futurePage.url });
  assert.equal(hiddenScrape.result.structuredContent?.statusCode, 404);

  const visibleScrape = await sonarCall(atEnd, "scrape", { url: futurePage.url, maxChars: 60 });
  assert.equal(visibleScrape.result.structuredContent?.statusCode, 200);
  const captureId = visibleScrape.result.structuredContent?.captureId;
  const next = visibleScrape.result.structuredContent?.next as number | null;
  assert.equal(typeof captureId, "number");
  if (next !== null) {
    const cont = await sonarCall(atEnd, "scrape", { url: futurePage.url, maxChars: 60, after: next });
    assert.equal(cont.result.structuredContent?.captureId, captureId);
  }

  // Map and mod_run (company_people + person_discovery)
  const mapped = await sonarCall(atEpoch, "map", { url: `https://${initialCo.domain}/` });
  const links = (mapped.result.structuredContent?.links ?? []) as string[];
  assert.ok(links.includes(`https://${initialCo.domain}/`));
  assert.ok(links.includes(`https://${initialCo.domain}/careers`));

  const roster = await sonarCall(atEpoch, "mod_run", { name: "company_people", input: { site: initialCo.domain } });
  const records = ((roster.result.structuredContent?.data as { records?: unknown[] } | undefined)?.records ?? []) as {
    facts: { person: { value: string }; title: { value: string } };
  }[];
  assert.ok(records.length >= 1);

  const dm = scenario.people.find((p) => p.id === initialCo.private.decisionMakerId)!;
  const disc = await sonarCall(atEpoch, "mod_run", {
    name: "person_discovery",
    input: { name: dm.name, employer: initialCo.name, ask: "email" },
  });
  const data = disc.result.structuredContent?.data as Record<string, { value: string } | unknown[]>;
  assert.ok(data.linkedin && typeof (data.linkedin as { value: string }).value === "string");
  assert.ok(Array.isArray(data.failed));

  const directHidden = await web(new Request(futurePage.url, { method: "GET" }), new URL(futurePage.url).host, atEpoch);
  assert.equal(directHidden.status, 404);
  const directOk = await web(new Request(futurePage.url, { method: "GET" }), new URL(futurePage.url).host, atEnd);
  assert.equal(directOk.status, 200);
  assert.equal(await directOk.text(), futurePage.text);
});

test("lookup provider answers all 6 v2 providers over scaled graph honoring publication time and noise", async () => {
  const scenario = generate(1, EPOCH, DAYS);
  const epochMs = Date.parse(EPOCH);
  const atEpoch = stubWorld(scenario, EPOCH);
  const atEnd = stubWorld(scenario, new Date(epochMs + DAYS * DAY_MS).toISOString());

  const profileByOwner = new Map(scenario.pages.filter((p) => p.kind === "profile").map((p) => [p.ownerId, p]));
  const manager = scenario.people.find((p) => {
    const prof = profileByOwner.get(p.id);
    return p.role === "manager" && prof && Date.parse(prof.publishedAt) <= epochMs && prof.wrong.length === 0 && prof.staleDays === 0;
  })!;
  const managerProfile = profileByOwner.get(manager.id)!;
  const managerCo = scenario.companies.find((c) => c.id === manager.companyId)!;

  const candidate = scenario.people.find((p) => {
    const prof = profileByOwner.get(p.id);
    return p.role === "candidate" && prof && Date.parse(prof.publishedAt) <= epochMs && prof.wrong.length === 0 && prof.staleDays === 0;
  })!;
  const candidateProfile = profileByOwner.get(candidate.id)!;

  const [firstName, ...rest] = manager.name.split(" ");
  const lastName = rest.join(" ");

  const matchRes = await lookup(
    new Request("https://api.blitz-api.ai/v2/identity/person-match", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ first_name: firstName, last_name: lastName, company_domain: managerCo.domain }),
    }),
    "api.blitz-api.ai",
    atEpoch,
  );
  const matchBody = (await matchRes.json()) as { status: string; match: { linkedin_url: string; confidence: number } };
  assert.equal(matchBody.status, "matched");
  assert.equal(matchBody.match.linkedin_url, managerProfile.url);
  assert.ok(matchBody.match.confidence >= 0.8);

  const emailRes = await lookup(
    new Request("https://api.blitz-api.ai/v2/enrichment/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ person_linkedin_url: managerProfile.url }),
    }),
    "api.blitz-api.ai",
    atEpoch,
  );
  assert.deepEqual(((await emailRes.json()) as { found: boolean; email: string }).email, manager.email);

  const phoneRes = await lookup(
    new Request("https://api.blitz-api.ai/v2/enrichment/phone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ person_linkedin_url: managerProfile.url }),
    }),
    "api.blitz-api.ai",
    atEpoch,
  );
  assert.equal(((await phoneRes.json()) as { found: boolean; phone: string }).phone, manager.phone);

  const lmRes = await lookup(
    new Request("https://api.leadmagic.io/v1/people/personal-email-finder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile_url: candidateProfile.url }),
    }),
    "api.leadmagic.io",
    atEpoch,
  );
  assert.equal(((await lmRes.json()) as { first_personal_email: string }).first_personal_email, candidate.email);

  const fmRes = await lookup(
    new Request("https://app.findymail.com/api/search/name", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: manager.name, domain: managerCo.name }),
    }),
    "app.findymail.com",
    atEpoch,
  );
  const fmBody = (await fmRes.json()) as { contact: { email: string | null } };
  assert.ok(fmBody.contact.email === null || fmBody.contact.email === manager.email);

  const qeRes = await lookup(
    new Request(`https://app.quickenrich.io/api/employees/phone-search?linkedin_url=${encodeURIComponent(managerProfile.url)}`),
    "app.quickenrich.io",
    atEpoch,
  );
  assert.ok(Array.isArray(((await qeRes.json()) as { data: unknown[] }).data));

  const limaRes = await lookup(
    new Request("https://api.limadata.com/api/v1/find/email_personal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ linkedin_url: candidateProfile.url }),
    }),
    "api.limadata.com",
    atEpoch,
  );
  const limaBody = (await limaRes.json()) as { emails: string[] };
  assert.ok(limaBody.emails.includes(candidate.email) || limaBody.emails[0] === "not found");

  const mvOk = await lookup(
    new Request(`https://api.millionverifier.com/api/v3/?api=dwsbx-test&email=${encodeURIComponent(manager.email)}&timeout=10`),
    "api.millionverifier.com",
    atEpoch,
  );
  assert.deepEqual(await mvOk.json(), { result: "ok" });

  const mvBad = await lookup(
    new Request("https://api.millionverifier.com/api/v3/?api=dwsbx-test&email=nobody@nonexistent.example&timeout=10"),
    "api.millionverifier.com",
    atEpoch,
  );
  assert.deepEqual(await mvBad.json(), { result: "invalid" });

  // Publication time gating and wrong-phone reflection
  const futureProfile = scenario.pages.find((pg) => pg.kind === "profile" && Date.parse(pg.publishedAt) > epochMs);
  assert.ok(futureProfile);
  const earlyPhone = await lookup(
    new Request("https://api.blitz-api.ai/v2/enrichment/phone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ person_linkedin_url: futureProfile.url }),
    }),
    "api.blitz-api.ai",
    atEpoch,
  );
  assert.equal(((await earlyPhone.json()) as { found: boolean }).found, false);

  const wrongPhoneProfile = scenario.pages.find((pg) => pg.kind === "profile" && pg.wrong.includes("wrong_phone"));
  assert.ok(wrongPhoneProfile);
  const noisyPerson = scenario.people.find((p) => p.id === wrongPhoneProfile.ownerId)!;
  const noisyRes = await lookup(
    new Request("https://api.blitz-api.ai/v2/enrichment/phone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ person_linkedin_url: wrongPhoneProfile.url }),
    }),
    "api.blitz-api.ai",
    atEnd,
  );
  const noisyBody = (await noisyRes.json()) as { found: boolean; phone?: string };
  assert.equal(noisyBody.found, true);
  assert.notEqual(noisyBody.phone, noisyPerson.phone);
});

test("dripdataVersions gates emerging companies and later signals by published_at <= now() without future leaks", () => {
  const scenario = generate(1, EPOCH, DAYS);
  const epochMs = Date.parse(EPOCH);
  const endMs = epochMs + DAYS * DAY_MS;
  const versions = dripdataVersions(scenario);

  // Every (id, published_at) primary key is unique and carries no future signals or private markers
  const pk = new Set<string>();
  for (const row of versions) {
    const key = `${row.id}|${Date.parse(row.published_at)}`;
    assert.ok(!pk.has(key), `duplicate (id, published_at): ${key}`);
    pk.add(key);
    assert.equal(row.updated_at, row.published_at);
    const pubDay = row.published_at.slice(0, 10);
    for (const signal of row.signals) {
      assert.ok(signal.observed_on <= pubDay, `signal ${signal.observed_on} leaked into version ${pubDay}`);
    }
    const serialized = JSON.stringify(row);
    assert.ok(!serialized.includes("feeCeilingPct") && !serialized.includes("barred") && !serialized.includes("salaryFloor"));
  }

  // Simulate `select distinct on (id) ... from demand.company_version where published_at <= now() order by id, published_at desc`
  const viewAt = (nowMs: number) => {
    const latest = new Map<string, (typeof versions)[number]>();
    for (const row of versions) {
      const ms = Date.parse(row.published_at);
      if (ms > nowMs) continue;
      const prev = latest.get(row.id);
      if (!prev || ms > Date.parse(prev.published_at)) latest.set(row.id, row);
    }
    return latest;
  };

  const atEpoch = viewAt(epochMs);
  const atEnd = viewAt(endMs);

  // Emerging companies appear after epoch (more companies visible at end than at epoch)
  assert.ok(atEpoch.size > 100, `expected > 100 companies visible at epoch, got ${atEpoch.size}`);
  assert.ok(atEnd.size > atEpoch.size, `expected emerging companies after epoch (${atEpoch.size} -> ${atEnd.size})`);

  // Day-one hiring companies already have signals at epoch; later-wave companies gain signals after epoch
  const withSignalsAtEpoch = [...atEpoch.values()].filter((r) => r.signals.length > 0);
  const withSignalsAtEnd = [...atEnd.values()].filter((r) => r.signals.length > 0);
  assert.ok(withSignalsAtEpoch.length >= 100, `expected >= 100 signaled companies at epoch, got ${withSignalsAtEpoch.length}`);
  assert.ok(
    withSignalsAtEnd.length > withSignalsAtEpoch.length + 50,
    `expected >= 50 additional signaled companies over virtual time (${withSignalsAtEpoch.length} -> ${withSignalsAtEnd.length})`,
  );

  // Existing-at-epoch later-wave companies have 0 hiring signals at epoch and gain them later with newer updated_at
  const gainedSignals = [...atEpoch.entries()].filter(([id, epochRow]) => {
    const endRow = atEnd.get(id);
    return (
      epochRow.signals.length === 0 &&
      endRow !== undefined &&
      endRow.signals.length > 0 &&
      Date.parse(endRow.updated_at) > Date.parse(epochRow.updated_at)
    );
  });
  assert.ok(gainedSignals.length >= 30, `expected >= 30 existing companies to publish later hiring signals, got ${gainedSignals.length}`);
});

test("seedDripdata rejects non-loopback or invalid database URLs before connecting", async () => {
  const scenario = generateCompact(1, EPOCH, DAYS);
  const baseConfig = stubWorld(scenario, EPOCH).config;
  const rejected = [
    "postgres://dripdata@drip-data-pg.postgres.database.azure.com:5432/dripdata",
    "postgresql://postgres@10.0.0.5:5432/dripdata",
    "postgres://postgres@127.0.0.1:3102/dripdata?host=remote.example",
    "http://127.0.0.1:3102/dripdata",
    "not-a-url",
  ];
  for (const dripdataUrl of rejected) {
    await assert.rejects(
      () => seedDripdata({ ...baseConfig, dripdataUrl }, scenario),
      /seedDripdata (?:refuses|requires)/,
      `expected rejection for ${dripdataUrl}`,
    );
  }
});
