import { createHash } from "node:crypto";
import type { Page, Provider } from "../../contract.ts";

const RESULTS_MAX = 20;
const TITLE_MAX = 300;
const SNIPPET_MAX = 1_000;
const DEFAULT_MAX_CHARS = 24_000;
const STOPWORDS = new Set(["a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

interface IndexedPage {
  readonly page: Page;
  readonly normUrl: string;
  readonly bareUrl: string;
  readonly host: string;
  readonly title: string;
  readonly lowerTitle: string;
  readonly lowerText: string;
  readonly pubMs: number;
}

interface WebIndex {
  readonly entries: readonly IndexedPage[];
  readonly byUrl: ReadonlyMap<string, IndexedPage>;
  readonly byHost: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly profilesByHost: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly profilesByName: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly profiles: readonly IndexedPage[];
  readonly sites: readonly IndexedPage[];
}

const indexCache = new WeakMap<readonly Page[], WebIndex>();

function captureIdOf(page: Page): number {
  return createHash("sha256").update(`${page.url}|${page.publishedAt}`).digest().readUInt32BE(0) & 0x7fff_ffff;
}

function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const host = u.host.toLowerCase();
    const path = u.pathname === "" ? "/" : u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "/";
    return `${u.protocol.toLowerCase()}//${host}${path}${u.search}`;
  } catch {
    return raw.trim();
  }
}

function stripHost(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
}

function pageTitle(page: Page): string {
  const first = page.text.split("\n").find((line) => line.trim() !== "") ?? page.url;
  return first.trim().slice(0, TITLE_MAX);
}

function pageSnippet(page: Page): string {
  const lines = page.text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const body = lines.length > 1 ? lines.slice(1).join(" · ") : (lines[0] ?? "");
  return body.slice(0, SNIPPET_MAX);
}

function indexOf(pages: readonly Page[]): WebIndex {
  const cached = indexCache.get(pages);
  if (cached) return cached;

  const entries: IndexedPage[] = [];
  const byUrl = new Map<string, IndexedPage>();
  const byHost = new Map<string, IndexedPage[]>();
  const profilesByHost = new Map<string, IndexedPage[]>();
  const profilesByName = new Map<string, IndexedPage[]>();
  const profiles: IndexedPage[] = [];
  const sites: IndexedPage[] = [];

  for (const page of pages) {
    const normUrl = normalizeUrl(page.url);
    const bareUrl = stripHost(page.url);
    const host = bareUrl.split("/")[0] ?? "";
    const title = pageTitle(page);
    const entry: IndexedPage = {
      page,
      normUrl,
      bareUrl,
      host,
      title,
      lowerTitle: title.toLowerCase(),
      lowerText: page.text.toLowerCase(),
      pubMs: Date.parse(page.publishedAt),
    };
    entries.push(entry);
    byUrl.set(normUrl, entry);
    const hostList = byHost.get(host);
    if (hostList) hostList.push(entry);
    else byHost.set(host, [entry]);
    if (page.kind === "profile") {
      profiles.push(entry);
      const nameKey = (entry.lowerTitle.split(/\s+[-–—]\s+/u, 2)[0] ?? "").trim();
      if (nameKey) {
        const list = profilesByName.get(nameKey);
        if (list) list.push(entry);
        else profilesByName.set(nameKey, [entry]);
      }
      const webMatch = /company website:\s*(https?:\/\/[^\s]+)/i.exec(page.text)?.[1];
      if (webMatch) {
        const coHost = stripHost(webMatch).split("/")[0] ?? "";
        if (coHost) {
          const list = profilesByHost.get(coHost);
          if (list) list.push(entry);
          else profilesByHost.set(coHost, [entry]);
        }
      }
    } else if (page.kind === "site") {
      sites.push(entry);
    }
  }

  const built: WebIndex = { entries, byUrl, byHost, profilesByHost, profilesByName, profiles, sites };
  indexCache.set(pages, built);
  return built;
}

function parseQuery(raw: string): { sites: string[]; phrases: string[]; terms: string[] } {
  const sites: string[] = [];
  const phrases: string[] = [];
  let rest = raw;

  rest = rest.replace(/\bsite:([^\s"]+)/gi, (_, site: string) => {
    sites.push(stripHost(site));
    return " ";
  });
  rest = rest.replace(/"([^"]+)"/g, (_, phrase: string) => {
    const clean = phrase.trim().toLowerCase();
    if (clean) phrases.push(clean);
    return " ";
  });

  const terms = rest
    .toLowerCase()
    .split(/[^a-z0-9.+_-]+/u)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));

  return { sites, phrases, terms };
}

function searchPages(index: WebIndex, nowMs: number, query: string, limit: number) {
  const { sites, phrases, terms } = parseQuery(query);
  if (sites.length === 0 && phrases.length === 0 && terms.length === 0) return { results: [] };

  const scored: { entry: IndexedPage; score: number }[] = [];
  for (const entry of index.entries) {
    if (entry.pubMs > nowMs) continue;
    if (sites.length > 0 && !sites.some((site) => entry.bareUrl.startsWith(site))) continue;

    let score = 0;
    for (const phrase of phrases) {
      if (entry.lowerTitle.includes(phrase)) score += 12;
      else if (entry.lowerText.includes(phrase)) score += 8;
      else if (entry.bareUrl.includes(phrase)) score += 6;
    }
    for (const term of terms) {
      if (entry.lowerTitle.includes(term)) score += 5;
      else if (entry.bareUrl.includes(term)) score += 4;
      else if (entry.lowerText.includes(term)) score += 2;
    }

    if (phrases.length === 0 && terms.length === 0 && sites.length > 0) score = 1;
    if (score === 0) continue;

    scored.push({ entry, score: score + (entry.page.staleDays === 0 ? 0.5 : 0) });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.entry.pubMs - a.entry.pubMs ||
      a.entry.page.url.localeCompare(b.entry.page.url),
  );

  const cap = Math.min(Math.max(1, Math.floor(limit || 10)), RESULTS_MAX);
  return {
    results: scored.slice(0, cap).map(({ entry }) => ({
      url: entry.page.url,
      title: entry.title,
      description: pageSnippet(entry.page),
    })),
  };
}

function scrapePage(index: WebIndex, nowMs: number, url: string, maxChars?: number, after?: number) {
  const entry = index.byUrl.get(normalizeUrl(url));
  if (!entry || entry.pubMs > nowMs) {
    return { statusCode: 404, title: "Not Found", content: "", captureId: null, next: null, truncated: false };
  }
  const { page } = entry;
  const offset = typeof after === "number" && Number.isFinite(after) && after >= 0 ? Math.floor(after) : 0;
  const limit =
    typeof maxChars === "number" && Number.isFinite(maxChars) && maxChars > 0
      ? Math.floor(maxChars)
      : DEFAULT_MAX_CHARS;
  const content = page.text.slice(offset, offset + limit);
  const end = offset + content.length;
  const truncated = end < page.text.length;
  return {
    statusCode: 200,
    title: entry.title,
    content,
    captureId: captureIdOf(page),
    next: truncated ? end : null,
    truncated,
  };
}

function mapSite(index: WebIndex, nowMs: number, rawUrl: string) {
  let targetHost = "";
  try {
    targetHost = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    targetHost = stripHost(rawUrl).split("/")[0] ?? "";
  }
  const links = new Set<string>();
  for (const entry of index.byHost.get(targetHost) ?? []) {
    if (entry.pubMs > nowMs) continue;
    links.add(entry.page.url);
    for (const match of entry.page.text.matchAll(/https?:\/\/[^\s)>,|]+/g)) {
      const linked = index.byUrl.get(normalizeUrl(match[0]));
      if (linked && linked.pubMs <= nowMs) links.add(linked.page.url);
    }
  }
  return { links: [...links].sort(), partial: false, failed: 0, truncated: false };
}

function modCompanyPeople(index: WebIndex, nowMs: number, site: string) {
  const domain = stripHost(site).split("/")[0] ?? "";
  if (!domain) return { data: { records: [] }, provenance: { source: "dripworld", mod: "company_people" } };

  const seen = new Set<string>();
  const records: { facts: { person: { value: string }; title: { value: string } } }[] = [];
  const push = (person: string, title: string) => {
    const cleanName = person.trim();
    const cleanTitle = title.trim();
    const key = cleanName.toLowerCase();
    if (!cleanName || !cleanTitle || seen.has(key)) return;
    seen.add(key);
    records.push({ facts: { person: { value: cleanName }, title: { value: cleanTitle } } });
  };

  for (const entry of index.byHost.get(domain) ?? []) {
    if (entry.pubMs > nowMs) continue;
    for (const line of entry.page.text.split("\n")) {
      const teamMatch = /^-\s+([^,\n—]+),\s*([^—|\n]+)/u.exec(line.trim());
      if (teamMatch) push(teamMatch[1]!, teamMatch[2]!);
    }
  }
  for (const entry of index.profilesByHost.get(domain) ?? []) {
    if (entry.pubMs > nowMs) continue;
    const title = entry.title.replace(/\s*\|\s*LinkedIn$/iu, "");
    const [name, rolePart] = title.split(/\s+[-–—]\s+/u, 2);
    if (name && rolePart) push(name, rolePart.replace(/\s+(?:at|@)\s+.+$/iu, ""));
  }

  return { data: { records }, provenance: { source: "dripworld", mod: "company_people" } };
}

function modPersonDiscovery(index: WebIndex, nowMs: number, input: Record<string, unknown>, readAt: string) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const employer = typeof input.employer === "string" ? input.employer.trim() : "";
  const domainFilter = typeof input.domain === "string" ? stripHost(input.domain).split("/")[0] ?? "" : "";
  if (!name) return { data: { failed: [] }, provenance: { source: "dripworld", mod: "person_discovery" } };

  const nameLower = name.toLowerCase();
  const employerLower = employer.toLowerCase();

  let profile: IndexedPage | undefined;
  let fallback: IndexedPage | undefined;
  const candidates = index.profilesByName.get(nameLower) ?? index.profiles;
  for (const entry of candidates) {
    if (entry.pubMs > nowMs) continue;
    if (!fallback && entry.lowerTitle.startsWith(nameLower)) fallback = entry;
    if (!entry.lowerText.includes(nameLower)) continue;
    if (domainFilter && !entry.lowerText.includes(domainFilter)) continue;
    if (employerLower && !entry.lowerText.includes(employerLower)) continue;
    profile = entry;
    break;
  }
  profile ??= fallback;

  const data: Record<string, unknown> = { failed: [] };

  if (profile) {
    const { page } = profile;
    const cid = captureIdOf(page);
    const slugMatch = /linkedin\.com\/in\/([^/?#]+)/i.exec(page.url);
    if (slugMatch?.[1]) {
      data.linkedin = { value: slugMatch[1].toLowerCase(), url: page.url, captureId: cid, readAt };
    }
    const headline = profile.title.replace(/\s*\|\s*LinkedIn$/iu, "");
    const atMatch = /\s+(?:at|@)\s+([^|·\n]+)$/iu.exec(headline);
    if (atMatch?.[1]) {
      data.employer = { value: atMatch[1].trim(), url: page.url, captureId: cid, readAt };
    }
    const siteMatch = /Company website:\s*(https?:\/\/[^\s]+)/i.exec(page.text);
    if (siteMatch?.[1]) {
      const foundDomain = stripHost(siteMatch[1]).split("/")[0] ?? "";
      if (foundDomain) data.domain = { value: foundDomain, url: page.url, captureId: cid, readAt };
    }
    const profileEmail = /Contact email:\s*([^\s|,]+@[^\s|,]+)/i.exec(page.text)?.[1];
    if (profileEmail) {
      data.email = { value: profileEmail.toLowerCase(), url: page.url, captureId: cid, readAt };
    }
  }

  if (data.email === undefined) {
    for (const entry of index.sites) {
      if (entry.pubMs > nowMs || !entry.lowerText.includes(nameLower)) continue;
      for (const line of entry.page.text.split("\n")) {
        if (!line.toLowerCase().includes(nameLower)) continue;
        const emailMatch = /Email:\s*([^\s|,]+@[^\s|,]+)/i.exec(line);
        if (emailMatch?.[1]) {
          const cid = captureIdOf(entry.page);
          data.email = { value: emailMatch[1].toLowerCase(), url: entry.page.url, captureId: cid, readAt };
          if (data.domain === undefined && entry.host) {
            data.domain = { value: entry.host, url: entry.page.url, captureId: cid, readAt };
          }
          break;
        }
      }
      if (data.email !== undefined) break;
    }
  }

  return { data, provenance: { source: "dripworld", mod: "person_discovery" } };
}

function rpcOk(id: unknown, structuredContent: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? 1, result: { isError: false, structuredContent } });
}

function rpcError(id: unknown, code: string, message: string, status = 200): Response {
  return Response.json(
    { jsonrpc: "2.0", id: id ?? 1, result: { isError: true, content: [{ type: "text", text: `${code}: ${message}` }] } },
    { status },
  );
}

export const web: Provider = async (asked, host, world) => {
  const now = world.now();
  const nowMs = now.getTime();
  const index = indexOf(world.scenario.pages);

  if (asked.method === "GET") {
    const reqUrl = new URL(asked.url);
    const effectiveHost = (host || reqUrl.host).toLowerCase();
    const entry = index.byUrl.get(normalizeUrl(`https://${effectiveHost}${reqUrl.pathname}${reqUrl.search}`));
    if (!entry || entry.pubMs > nowMs) {
      return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } });
    }
    return new Response(entry.page.text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  if (asked.method !== "POST") return Response.json({ error: "method_not_allowed" }, { status: 405 });

  let body: unknown;
  try {
    body = await asked.json();
  } catch {
    return rpcError(1, "INVALID_JSON", "Request body must be valid JSON.", 400);
  }

  const rpc = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const id = rpc?.id ?? 1;
  const params = rpc?.params && typeof rpc.params === "object" ? (rpc.params as Record<string, unknown>) : null;
  const tool = typeof params?.name === "string" ? params.name : "";
  const args = params?.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};

  if (tool === "search") {
    const query = typeof args.query === "string" ? args.query : "";
    const limit = typeof args.limit === "number" ? args.limit : 10;
    return rpcOk(id, searchPages(index, nowMs, query, limit));
  }
  if (tool === "scrape") {
    const url = typeof args.url === "string" ? args.url : "";
    const maxChars = typeof args.maxChars === "number" ? args.maxChars : undefined;
    const after = typeof args.after === "number" ? args.after : undefined;
    return rpcOk(id, scrapePage(index, nowMs, url, maxChars, after));
  }
  if (tool === "map") {
    const url = typeof args.url === "string" ? args.url : "";
    return rpcOk(id, mapSite(index, nowMs, url));
  }
  if (tool === "mod_run") {
    const modName = typeof args.name === "string" ? args.name : "";
    const input = args.input && typeof args.input === "object" ? (args.input as Record<string, unknown>) : {};
    if (modName === "company_people") {
      return rpcOk(id, modCompanyPeople(index, nowMs, typeof input.site === "string" ? input.site : ""));
    }
    if (modName === "person_discovery") {
      return rpcOk(id, modPersonDiscovery(index, nowMs, input, now.toISOString()));
    }
    return rpcError(id, "MOD_NOT_FOUND", `Unknown DripSonar mod: ${modName}`);
  }

  return rpcError(id, "UNKNOWN_TOOL", `Unknown DripSonar tool: ${tool}`, 400);
};
