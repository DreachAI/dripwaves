import type { Company, Page, Person, Provider, Scenario, WorldPorts } from "../../contract.ts";

const MAILBOX_HOSTS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com",
  "proton.me", "protonmail.com", "pm.me", "gmx.com", "mail.com", "zoho.com",
  "fastmail.com", "hey.com", "yandex.com", "qq.com", "163.com", "comcast.net", "verizon.net",
]);

interface ProfileEntry {
  readonly page: Page;
  readonly pubMs: number;
}

interface LookupIndex {
  readonly companyById: ReadonlyMap<string, Company>;
  readonly personById: ReadonlyMap<string, Person>;
  readonly personByEmail: ReadonlyMap<string, Person>;
  readonly peopleByName: ReadonlyMap<string, readonly Person[]>;
  readonly profileBySlug: ReadonlyMap<string, ProfileEntry>;
  readonly profileByOwner: ReadonlyMap<string, ProfileEntry>;
  readonly earliestPubMsByOwner: ReadonlyMap<string, number>;
}

const indexCache = new WeakMap<Scenario, LookupIndex>();

function isPersonalEmail(email: string): boolean {
  const host = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return MAILBOX_HOSTS.has(host);
}

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[:/].*$/, "");
}

function extractSlug(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /linkedin\.com\/in\/([^/?#]+)/i.exec(trimmed);
  const slug = (match?.[1] ?? trimmed).replace(/\/+$/, "").toLowerCase();
  return slug || null;
}

function indexOf(scenario: Scenario): LookupIndex {
  const cached = indexCache.get(scenario);
  if (cached) return cached;

  const companyById = new Map<string, Company>(scenario.companies.map((c) => [c.id, c]));
  const personById = new Map<string, Person>();
  const personByEmail = new Map<string, Person>();
  const peopleByName = new Map<string, Person[]>();
  for (const person of scenario.people) {
    personById.set(person.id, person);
    personByEmail.set(person.email.toLowerCase(), person);
    const key = person.name.toLowerCase();
    const list = peopleByName.get(key);
    if (list) list.push(person);
    else peopleByName.set(key, [person]);
  }

  const profileBySlug = new Map<string, ProfileEntry>();
  const profileByOwner = new Map<string, ProfileEntry>();
  const earliestPubMsByOwner = new Map<string, number>();
  for (const page of scenario.pages) {
    const pubMs = Date.parse(page.publishedAt);
    const prev = earliestPubMsByOwner.get(page.ownerId);
    if (prev === undefined || pubMs < prev) earliestPubMsByOwner.set(page.ownerId, pubMs);
    if (page.kind === "profile") {
      const entry: ProfileEntry = { page, pubMs };
      profileByOwner.set(page.ownerId, entry);
      const slug = extractSlug(page.url);
      if (slug) profileBySlug.set(slug, entry);
    }
  }

  const built: LookupIndex = {
    companyById,
    personById,
    personByEmail,
    peopleByName,
    profileBySlug,
    profileByOwner,
    earliestPubMsByOwner,
  };
  indexCache.set(scenario, built);
  return built;
}

function isPublished(person: Person, index: LookupIndex, nowMs: number): boolean {
  const personPub = index.earliestPubMsByOwner.get(person.id);
  if (personPub !== undefined && personPub <= nowMs) return true;
  if (person.companyId !== null) {
    const coPub = index.earliestPubMsByOwner.get(person.companyId);
    if (coPub !== undefined && coPub <= nowMs) return true;
  }
  return false;
}

function findBySlug(slug: string, index: LookupIndex, nowMs: number): { person: Person; profile: Page } | null {
  const entry = index.profileBySlug.get(slug);
  if (!entry || entry.pubMs > nowMs) return null;
  const person = index.personById.get(entry.page.ownerId);
  return person ? { person, profile: entry.page } : null;
}

function findByIdentity(
  fullName: string,
  companyName: string,
  companyDomain: string,
  index: LookupIndex,
  nowMs: number,
): { person: Person; profile: Page | undefined; company: Company | undefined } | null {
  const targetName = fullName.trim().toLowerCase();
  if (!targetName) return null;
  const targetCoName = companyName.trim().toLowerCase();
  const targetDomain = companyDomain ? normalizeHost(companyDomain) : "";

  for (const person of index.peopleByName.get(targetName) ?? []) {
    if (!isPublished(person, index, nowMs)) continue;
    const company = person.companyId ? index.companyById.get(person.companyId) : undefined;
    if (targetDomain && company?.domain.toLowerCase() !== targetDomain) continue;
    if (targetCoName) {
      const coLower = company?.name.toLowerCase() ?? "";
      if (!coLower || (!coLower.includes(targetCoName) && !targetCoName.includes(coLower))) continue;
    }
    const prof = index.profileByOwner.get(person.id);
    return { person, profile: prof && prof.pubMs <= nowMs ? prof.page : undefined, company };
  }
  return null;
}

function profileTitle(profile: Page | undefined): string {
  if (!profile) return "Team Lead";
  const first = profile.text.split("\n")[0] ?? "";
  const cleaned = first.replace(/\s*\|\s*LinkedIn$/iu, "");
  const parts = cleaned.split(/\s+[-–—]\s+/u);
  const rolePart = parts[1] ?? "";
  return rolePart.replace(/\s+(?:at|@)\s+.+$/iu, "").trim() || "Team Lead";
}

function resolveValue(
  provider: string,
  ask: "email" | "personal_email" | "phone",
  person: Person,
  profile: Page | undefined,
  world: WorldPorts,
): string | null {
  const clean = profile !== undefined && profile.wrong.length === 0 && profile.staleDays === 0;
  const roll = world.random(world.scenario.seed, "lookup", provider, ask, person.id)();

  if (ask === "email") {
    if (isPersonalEmail(person.email)) return null;
    if (profile?.wrong.includes("old_email")) {
      const stale = /Contact email:\s*([^\s|,]+@[^\s|,]+)/i.exec(profile.text)?.[1]?.toLowerCase() ?? null;
      return roll < 0.5 ? stale : null;
    }
    if (provider === "blitz" && clean) return person.email;
    return roll < 0.2 ? null : person.email;
  }

  if (ask === "personal_email") {
    if (!isPersonalEmail(person.email)) return null;
    if (provider === "leadmagic" && clean) return person.email;
    return roll < 0.2 ? null : person.email;
  }

  if (profile?.wrong.includes("wrong_phone")) {
    return /Phone:\s*(\+[0-9]+)/i.exec(profile.text)?.[1] ?? null;
  }
  if (provider === "blitz" && clean) return person.phone;
  return roll < 0.2 ? null : person.phone;
}

async function readJson(asked: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await asked.json();
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const lookup: Provider = async (asked, host, world) => {
  const url = new URL(asked.url);
  const effectiveHost = normalizeHost(host || url.host);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const nowMs = world.now().getTime();
  const index = indexOf(world.scenario);

  if (effectiveHost === "api.blitz-api.ai") {
    const body = await readJson(asked);
    if (path === "/v2/identity/person-match") {
      const first = typeof body.first_name === "string" ? body.first_name.trim() : "";
      const last = typeof body.last_name === "string" ? body.last_name.trim() : "";
      const hit = findByIdentity(
        `${first} ${last}`.trim(),
        typeof body.company_name === "string" ? body.company_name : "",
        typeof body.company_domain === "string" ? body.company_domain : "",
        index,
        nowMs,
      );
      if (!hit || !hit.profile) {
        return Response.json({ status: "not_found", match: null, fair_usage: { records_used: 0, records_remaining: 5000 } });
      }
      return Response.json({
        status: "matched",
        match: { linkedin_url: hit.profile.url, confidence: 0.92 },
        fair_usage: { records_used: 1, records_remaining: 5000 },
      });
    }

    const slug = extractSlug(body.person_linkedin_url);
    const hit = slug ? findBySlug(slug, index, nowMs) : null;

    if (path === "/v2/enrichment/email") {
      const email = hit ? resolveValue("blitz", "email", hit.person, hit.profile, world) : null;
      if (!email) return Response.json({ found: false, fair_usage: { records_used: 0, records_remaining: 5000 } });
      return Response.json({
        found: true,
        email,
        all_emails: [{ email, mx: true, job_order_in_profile: 0 }],
        fair_usage: { records_used: 1, records_remaining: 5000 },
      });
    }

    if (path === "/v2/enrichment/phone") {
      const phone = hit ? resolveValue("blitz", "phone", hit.person, hit.profile, world) : null;
      if (!phone) return Response.json({ found: false, fair_usage: { records_used: 0, records_remaining: 5000 } });
      return Response.json({ found: true, phone, fair_usage: { records_used: 1, records_remaining: 5000 } });
    }
  }

  if (effectiveHost === "app.findymail.com") {
    const body = await readJson(asked);
    if (path === "/api/search/name") {
      const name = typeof body.name === "string" ? body.name : "";
      const rawDomain = typeof body.domain === "string" ? body.domain.trim() : "";
      const looksLikeDomain = rawDomain.includes(".") && !rawDomain.includes(" ");
      const hit = findByIdentity(
        name,
        looksLikeDomain ? "" : rawDomain,
        looksLikeDomain ? rawDomain : "",
        index,
        nowMs,
      );
      const email = hit ? resolveValue("findymail", "email", hit.person, hit.profile, world) : null;
      return Response.json({ contact: { email }, credits_used: email ? 1 : 0 });
    }
    if (path === "/api/search/business-profile") {
      const slug = extractSlug(body.linkedin_url);
      const hit = slug ? findBySlug(slug, index, nowMs) : null;
      const email = hit ? resolveValue("findymail", "email", hit.person, hit.profile, world) : null;
      return Response.json({ contact: { email }, credits_used: email ? 1 : 0 });
    }
  }

  if (effectiveHost === "app.quickenrich.io") {
    const slug = extractSlug(url.searchParams.get("linkedin_url"));
    const hit = slug ? findBySlug(slug, index, nowMs) : null;
    const company = hit?.person.companyId ? index.companyById.get(hit.person.companyId) : undefined;

    if (path === "/api/employees/search") {
      const email = hit ? resolveValue("quickenrich", "email", hit.person, hit.profile, world) : null;
      if (!hit || !email) return Response.json({ data: [], meta: { credits_used: 0, remaining_credits: 5000 } });
      return Response.json({
        data: [{ employee_linkedin: hit.profile.url, email, company_name: company?.name ?? null, title: profileTitle(hit.profile), country_code: "US" }],
        meta: { credits_used: 1, remaining_credits: 5000 },
      });
    }

    if (path === "/api/employees/phone-search") {
      const phone = hit ? resolveValue("quickenrich", "phone", hit.person, hit.profile, world) : null;
      if (!hit || !phone) return Response.json({ data: [], meta: { credits_used: 0, remaining_credits: 5000 } });
      return Response.json({
        data: [{ employee_linkedin: hit.profile.url, employee_phone: phone, company_name: company?.name ?? null, title: profileTitle(hit.profile), country_code: "US" }],
        meta: { credits_used: 1, remaining_credits: 5000 },
      });
    }
  }

  if (effectiveHost === "api.leadmagic.io" && path === "/v1/people/personal-email-finder") {
    const body = await readJson(asked);
    const slug = extractSlug(body.profile_url);
    const hit = slug ? findBySlug(slug, index, nowMs) : null;
    const email = hit ? resolveValue("leadmagic", "personal_email", hit.person, hit.profile, world) : null;
    if (!email) return Response.json({ first_personal_email: null, personal_emails: [], credits_consumed: 0 });
    return Response.json({ first_personal_email: email, personal_emails: [email], credits_consumed: 1 });
  }

  if (effectiveHost === "api.limadata.com" && path === "/api/v1/find/email_personal") {
    const body = await readJson(asked);
    const slug = extractSlug(body.linkedin_url);
    const hit = slug ? findBySlug(slug, index, nowMs) : null;
    const email = hit ? resolveValue("limadata", "personal_email", hit.person, hit.profile, world) : null;
    if (!email) return Response.json({ emails: ["not found"], credits_used: 0 });
    return Response.json({ emails: [email], credits_used: 1 });
  }

  if (effectiveHost === "api.millionverifier.com" && path === "/api/v3") {
    const email = (url.searchParams.get("email") ?? "").trim().toLowerCase();
    const person = email ? index.personByEmail.get(email) : undefined;
    const valid = person !== undefined && isPublished(person, index, nowMs);
    return Response.json({ result: valid ? "ok" : "invalid" });
  }

  return Response.json({ error: "not_found" }, { status: 404 });
};
