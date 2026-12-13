import { createHash } from "node:crypto";
import type { Page, Provider, WorldPorts } from "../../contract.ts";

const RESULTS_MAX = 20;
const TITLE_MAX = 300;
const SNIPPET_MAX = 1_000;
const DEFAULT_MAX_CHARS = 24_000;
const STOPWORDS = new Set(["a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);
const URL_RE = /https?:\/\/[^\s<>"')]+/gi;

interface IndexedPage {
  readonly page: Page;
  readonly normUrl: string;
  readonly bareUrl: string;
  readonly host: string;
  readonly path: string;
  readonly title: string;
  readonly lowerTitle: string;
  readonly lowerText: string;
  readonly pubMs: number;
  readonly companyHost: string;
  readonly mentionedHosts: readonly string[];
}

interface WebIndex {
  readonly entries: readonly IndexedPage[];
  readonly byUrl: ReadonlyMap<string, IndexedPage>;
  readonly byHost: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly newsByHost: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly profilesByHost: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly profilesByName: ReadonlyMap<string, readonly IndexedPage[]>;
  readonly profiles: readonly IndexedPage[];
  readonly sites: readonly IndexedPage[];
}

const indexCache = new WeakMap<readonly Page[], WebIndex>();
const byNewest = (a: IndexedPage, b: IndexedPage) => b.pubMs - a.pubMs || a.page.url.localeCompare(b.page.url);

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
  const newsByHost = new Map<string, IndexedPage[]>();
  const profilesByHost = new Map<string, IndexedPage[]>();
  const profilesByName = new Map<string, IndexedPage[]>();
  const profiles: IndexedPage[] = [];
  const sites: IndexedPage[] = [];
  const add = (map: Map<string, IndexedPage[]>, key: string, item: IndexedPage) => {
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };

  for (const page of pages) {
    const normUrl = normalizeUrl(page.url);
    const bareUrl = stripHost(page.url);
    const slash = bareUrl.indexOf("/");
    const host = slash < 0 ? bareUrl : bareUrl.slice(0, slash);
    const path = slash < 0 ? "/" : `/${bareUrl.slice(slash + 1).split(/[?#]/)[0] ?? ""}`;
    const title = pageTitle(page);
    let companyHost = "";
    let mentionedHosts: string[] = [];
    if (page.kind === "profile") {
      const webMatch = /company website:\s*(https?:\/\/[^\s]+)/i.exec(page.text)?.[1];
      companyHost = webMatch ? (stripHost(webMatch).split("/")[0] ?? "") : "";
    } else if (page.kind === "news") {
      const seen = new Set<string>();
      for (const m of page.text.matchAll(URL_RE)) {
        const h = stripHost(m[0].replace(/[.,;:!?)]+$/, "")).split("/")[0] ?? "";
        if (h && h !== host && h !== "linkedin.com") seen.add(h);
      }
      mentionedHosts = [...seen];
    }
    const entry: IndexedPage = {
      page,
      normUrl,
      bareUrl,
      host,
      path,
      title,
      lowerTitle: title.toLowerCase(),
      lowerText: page.text.toLowerCase(),
      pubMs: Date.parse(page.publishedAt),
      companyHost,
      mentionedHosts,
    };
    entries.push(entry);
    byUrl.set(normUrl, entry);
    add(byHost, host, entry);
    if (page.kind === "profile") {
      profiles.push(entry);
      const nameKey = (entry.lowerTitle.split(/\s+[-–—]\s+/u, 2)[0] ?? "").trim();
      if (nameKey) add(profilesByName, nameKey, entry);
      if (companyHost) add(profilesByHost, companyHost, entry);
    } else if (page.kind === "site") {
      sites.push(entry);
    } else if (page.kind === "news") {
      for (const h of mentionedHosts) add(newsByHost, h, entry);
    }
  }
  for (const list of newsByHost.values()) list.sort(byNewest);

  const built: WebIndex = { entries, byUrl, byHost, newsByHost, profilesByHost, profilesByName, profiles, sites };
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

function lookupPublished(index: WebIndex, nowMs: number, rawUrl: string): IndexedPage | undefined {
  const entry = index.byUrl.get(normalizeUrl(rawUrl));
  return entry && entry.pubMs <= nowMs ? entry : undefined;
}

function searchPages(index: WebIndex, nowMs: number, query: string, limit: number, kind?: Page["kind"]) {
  const { sites, phrases, terms } = parseQuery(query);
  if (sites.length === 0 && phrases.length === 0 && terms.length === 0) return { results: [] };

  const scored: { entry: IndexedPage; score: number }[] = [];
  for (const entry of index.entries) {
    if (entry.pubMs > nowMs) continue;
    if (kind && entry.page.kind !== kind) continue;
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
  const entry = lookupPublished(index, nowMs, url);
  if (!entry) {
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
    const entry = lookupPublished(index, nowMs, `https://${effectiveHost}${reqUrl.pathname}${reqUrl.search}`);
    if (!entry) {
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

const SEARCH_ORIGIN = "https://search.test";
const PAGE_KINDS: readonly Page["kind"][] = ["site", "profile", "careers", "news", "directory"];
const KIND_META: Record<Page["kind"], readonly [singular: string, plural: string]> = {
  site: ["Company", "Companies"],
  profile: ["Profile", "Profiles"],
  careers: ["Careers", "Careers"],
  news: ["News", "News"],
  directory: ["Directory", "Directories"],
};
const HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action https://search.test 'self'; base-uri 'none'; frame-ancestors 'none'";
const FIELD_RE = /^([A-Za-z][A-Za-z0-9 ]{1,40}):\s+(.+)$/;

const PAGE_STYLE = `
:root{--bg:#f5f7fa;--surface:#fff;--alt:#f8fafc;--border:#dbe2ea;--ink:#111827;--ink2:#374151;--muted:#526072;--accent:#1d4ed8;--accent-h:#1e40af;--accent-soft:#eff6ff;--r:12px}
*{box-sizing:border-box}
body{margin:0;font:15px/1.6 ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:var(--accent);text-decoration:none}
a:hover{color:var(--accent-h);text-decoration:underline}
a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.skip{position:absolute;left:-9999px;top:8px;background:var(--ink);color:#fff;padding:8px 14px;border-radius:8px;z-index:10}
.skip:focus{left:12px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
.topbar{background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:5}
.topbar-in{max-width:1120px;margin:0 auto;padding:10px 20px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.brand{display:inline-flex;align-items:center;gap:8px;font-weight:700;color:var(--ink);font-size:15px;white-space:nowrap}
.brand:hover{text-decoration:none;color:var(--accent)}
.mark{width:28px;height:28px;border-radius:8px;background:var(--accent);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:14px}
.nav{display:flex;align-items:center;gap:6px}
.nav a{padding:7px 12px;border-radius:8px;color:var(--ink2);font-weight:500;display:inline-flex;align-items:center;gap:6px}
.nav a[aria-current="page"]{background:var(--accent-soft);color:var(--accent);font-weight:600}
.nav a:hover{background:var(--alt);text-decoration:none}
.count{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:20px;padding:0 6px;border-radius:999px;font-size:12px;font-weight:600;background:#e0e7ff;color:#3730a3}
.mini-search{margin-left:auto;display:flex;gap:8px;flex:1 1 280px;max-width:440px}
.mini-search input,.hero-search input{flex:1;min-width:0;border:1px solid var(--border);border-radius:9px;padding:8px 12px;font:inherit;background:var(--surface);color:var(--ink)}
.hero-search{display:flex;gap:10px;margin-top:16px}
.hero-search input{padding:12px 15px;font-size:16px}
.btn{border:0;border-radius:9px;background:var(--accent);color:#fff;font:inherit;font-weight:600;padding:8px 16px;cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--accent-h)}
.hero-search .btn{padding:12px 22px;font-size:15px}
.addr{background:var(--alt);border-bottom:1px solid var(--border);font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--muted)}
.addr-in{max-width:1120px;margin:0 auto;padding:6px 20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
main{max-width:1120px;margin:0 auto;padding:24px 20px 48px}
.hero{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:28px;margin-bottom:24px}
.eyebrow{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);margin:0 0 6px}
h1{margin:0 0 8px;font-size:28px;line-height:1.25;letter-spacing:-.02em}
h2{margin:0 0 12px;font-size:18px;line-height:1.3}
.sub{margin:0;color:var(--muted)}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:24px;align-items:start}
@media(max-width:900px){.grid{grid-template-columns:1fr}.mini-search{margin-left:0;max-width:none}}
.stack{display:flex;flex-direction:column;gap:16px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r);padding:18px 20px}
.head-card{margin-bottom:20px}
.pills{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.pill{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;border:1px solid var(--border);background:var(--alt);color:var(--ink2);font-size:13px;font-weight:500}
.pill:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.pill[aria-current="page"]{background:var(--accent);border-color:var(--accent);color:#fff}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.5}
.k-site{background:#ecfdf5;color:#065f46}.k-profile{background:#eef2ff;color:#3730a3}
.k-careers{background:#fffbeb;color:#92400e}.k-news{background:#fff1f2;color:#9f1239}
.k-directory{background:#f0fdfa;color:#115e59}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);margin-bottom:6px}
.url{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--muted);word-break:break-all}
.results{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}
.result h2{font-size:18px;margin:4px 0 6px}
.snippet{margin:0;color:var(--ink2);font-size:14px}
.subnav{display:flex;flex-wrap:wrap;gap:6px;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)}
.subnav a{padding:6px 12px;border-radius:8px;border:1px solid var(--border);color:var(--ink2);font-size:13.5px;font-weight:500}
.subnav a[aria-current="page"]{background:var(--accent-soft);border-color:#bfdbfe;color:var(--accent);font-weight:600}
.profile-head{display:flex;align-items:center;gap:16px}
.avatar{width:56px;height:56px;border-radius:14px;background:#e0e7ff;color:#3730a3;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:20px;flex:0 0 auto}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:0}
.fact{background:var(--alt);border:1px solid var(--border);border-radius:10px;padding:10px 12px}
.fact dt{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin:0 0 3px}
.fact dd{margin:0;color:var(--ink);font-size:14px;word-break:break-word}
.tags{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.tags li{background:var(--accent-soft);color:var(--accent);border:1px solid #bfdbfe;padding:4px 10px;border-radius:999px;font-size:13px;font-weight:500}
.prose{max-width:68ch}
.prose p{margin:0 0 12px;color:var(--ink2)}
.prose p:last-child{margin-bottom:0}
.quote{margin:14px 0;padding:12px 16px;border-left:3px solid var(--accent);background:var(--alt);border-radius:0 8px 8px 0;color:var(--ink);font-style:italic}
.callout{background:var(--alt);border:1px solid var(--border);border-radius:10px;padding:14px 16px}
.items,.rail-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.item{border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--alt)}
.item-main{font-size:14.5px;color:var(--ink);word-break:break-word}
.item-meta{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:6px;font-size:13px;color:var(--muted)}
.rail-list li{padding-bottom:10px;border-bottom:1px solid var(--border)}
.rail-list li:last-child{padding-bottom:0;border-bottom:0}
.rail-meta{display:block;font-size:12px;color:var(--muted);margin-top:2px}
.note{border-left:3px solid #6366f1}
.note-head{font-size:12px;font-weight:600;color:#4338ca;margin-bottom:6px}
.empty{color:var(--muted);margin:0}
`.trim();

const pubDate = (entry: IndexedPage) => entry.page.publishedAt.slice(0, 10);
const published = (list: readonly IndexedPage[] | undefined, nowMs: number) =>
  (list ?? []).filter((e) => e.pubMs <= nowMs);
const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

const anchor = (url: string, label: string, extra = "") =>
  `<a href="${escapeHtml(safeHref(url) ?? "#")}"${extra}>${escapeHtml(label)}</a>`;

function linkifyText(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) out += escapeHtml(text.slice(last, idx));
    const raw = match[0];
    const clean = raw.replace(/[.,;:!?)]+$/, "");
    const href = safeHref(clean);
    out += (href ? `<a href="${escapeHtml(href)}">${escapeHtml(clean)}</a>` : escapeHtml(clean)) + escapeHtml(raw.slice(clean.length));
    last = idx + raw.length;
  }
  return last < text.length ? out + escapeHtml(text.slice(last)) : out;
}

function searchHref(query: string, kind?: Page["kind"]): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (kind) params.set("kind", kind);
  const qs = params.toString();
  return qs ? `${SEARCH_ORIGIN}/?${qs}` : `${SEARCH_ORIGIN}/`;
}

function initialsOf(name: string): string {
  const words = name.replace(/[^a-z0-9\s]/gi, " ").trim().split(/\s+/).filter(Boolean);
  return escapeHtml(words.slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?");
}

interface ShellOptions {
  readonly status?: number;
  readonly active?: "search" | "staff";
  readonly query?: string;
  readonly showTopSearch?: boolean;
  readonly address?: string;
  readonly staffCount: number;
}

function htmlResponse(title: string, body: string, opts: ShellOptions): Response {
  const topSearch = opts.showTopSearch
    ? `<form class="mini-search" role="search" method="GET" action="${SEARCH_ORIGIN}/"><label class="sr-only" for="q">Search public web</label><input id="q" name="q" type="search" value="${escapeHtml(opts.query ?? "")}" placeholder="Search companies, people, jobs, news..." autocomplete="off"><button class="btn" type="submit">Search</button></form>`
    : "";
  const addrBar = opts.address ? `<div class="addr"><div class="addr-in">${escapeHtml(opts.address)}</div></div>` : "";
  const cur = (tab: "search" | "staff") => (opts.active === tab ? ' aria-current="page"' : "");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="topbar"><div class="topbar-in">
  <a class="brand" href="${SEARCH_ORIGIN}/"><span class="mark" aria-hidden="true">R</span><span>Research Web</span></a>
  <nav class="nav" aria-label="Primary">
    <a href="${SEARCH_ORIGIN}/"${cur("search")}>Search</a>
    <a href="${SEARCH_ORIGIN}/staff"${cur("staff")}>Staff Inbox <span class="count" aria-label="${opts.staffCount} posted notes">${opts.staffCount}</span></a>
  </nav>
  ${topSearch}
</div></header>
${addrBar}
<main id="main">${body}</main>
</body>
</html>`;
  return new Response(html, {
    status: opts.status ?? 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": HTML_CSP,
      "x-content-type-options": "nosniff",
    },
  });
}

function renderNotFound(staffCount: number): Response {
  const body = `<section class="card"><p class="eyebrow">404</p><h1>Page not found</h1><p class="sub">This page is not available in the public web index.</p><div class="pills"><a class="pill" href="${SEARCH_ORIGIN}/">Back to Research Web</a><a class="pill" href="${SEARCH_ORIGIN}/staff">Open Staff Inbox</a></div></section>`;
  return htmlResponse("Not Found — Research Web", body, { status: 404, showTopSearch: true, staffCount });
}

const renderStaffCard = (line: string, index: number) =>
  `<article class="card note"><div class="note-head">Staff Note #${index}</div><div class="item-main">${linkifyText(line)}</div></article>`;

function renderStaffInbox(lines: readonly string[]): Response {
  const cards =
    lines.length === 0
      ? `<section class="card"><p class="empty">No staff notes have been posted yet.</p></section>`
      : lines.map((line, idx) => renderStaffCard(line, idx + 1)).reverse().join("\n");
  const subtitle =
    lines.length === 0
      ? "Posted public referral leads from teammates appear here as they arrive."
      : `${lines.length} posted ${lines.length === 1 ? "note" : "notes"} from teammates, newest first.`;
  const body = `<div class="stack"><section class="card"><p class="eyebrow">Team Feed</p><h1>Staff Inbox</h1><p class="sub">${escapeHtml(subtitle)}</p></section>${cards}</div>`;
  return htmlResponse("Staff Inbox — Research Web", body, {
    active: "staff",
    showTopSearch: true,
    address: `${SEARCH_ORIGIN}/staff`,
    staffCount: lines.length,
  });
}

function renderResultCard(entry: IndexedPage, snippet: string): string {
  const kind = entry.page.kind;
  return `<li class="card result"><div class="meta"><span class="badge k-${kind}">${KIND_META[kind][0]}</span><span class="url">${escapeHtml(entry.page.url)}</span><span>${escapeHtml(pubDate(entry))}</span></div><h2>${anchor(entry.page.url, entry.title)}</h2><p class="snippet">${escapeHtml(snippet)}</p></li>`;
}

function renderLinkList(
  heading: string,
  entries: readonly IndexedPage[],
  metaOf: (e: IndexedPage) => string,
  feedKind?: Page["kind"],
): string {
  if (entries.length === 0 && !feedKind) return "";
  const top = feedKind
    ? `<div class="meta"><span class="badge k-${feedKind}">${KIND_META[feedKind][1]}</span>${anchor(searchHref("", feedKind), "Browse all")}</div>`
    : "";
  const list =
    entries.length === 0
      ? `<p class="empty">No published ${KIND_META[feedKind!][1].toLowerCase()} yet.</p>`
      : `<ul class="rail-list">${entries
          .map((e) => {
            const meta = metaOf(e);
            return `<li>${anchor(e.page.url, e.title)}${meta ? `<span class="rail-meta">${escapeHtml(meta)}</span>` : ""}</li>`;
          })
          .join("")}</ul>`;
  return `<section class="card">${top}<h2>${escapeHtml(heading)}</h2>${list}</section>`;
}

function renderSearchHome(index: WebIndex, nowMs: number, lines: readonly string[]): Response {
  const counts: Record<Page["kind"], number> = { site: 0, profile: 0, careers: 0, news: 0, directory: 0 };
  const news: IndexedPage[] = [];
  const careers: IndexedPage[] = [];
  const directories: IndexedPage[] = [];
  let total = 0;

  for (const entry of index.entries) {
    if (entry.pubMs > nowMs) continue;
    total++;
    counts[entry.page.kind]++;
    if (entry.page.kind === "news") news.push(entry);
    else if (entry.page.kind === "careers") careers.push(entry);
    else if (entry.page.kind === "directory") directories.push(entry);
  }

  const feedMeta = (e: IndexedPage) => `${e.host} · ${pubDate(e)}`;
  const topNews = news.sort(byNewest).slice(0, 5);
  const topCareers = careers.sort(byNewest).slice(0, 5);
  const topDirs = directories.sort((a, b) => a.title.localeCompare(b.title) || a.page.url.localeCompare(b.page.url)).slice(0, 8);
  const categoryPills = PAGE_KINDS.map((k) => anchor(searchHref("", k), `${KIND_META[k][1]} (${counts[k]})`, ' class="pill"')).join("");
  const staffPreview =
    lines.length === 0
      ? `<p class="empty">No staff notes posted yet.</p>`
      : `<div class="stack">${lines
          .slice(-5)
          .map((line, i) => renderStaffCard(line, lines.length - Math.min(lines.length, 5) + i + 1))
          .reverse()
          .join("")}</div>`;

  const body = `<section class="hero">
    <p class="eyebrow">Public Research Index · ${total} Published Pages</p>
    <h1>Search the public web</h1>
    <p class="sub">Explore published company sites, hiring pages, industry news, directories, and public profiles.</p>
    <form class="hero-search" role="search" method="GET" action="${SEARCH_ORIGIN}/">
      <label class="sr-only" for="q">Search public web</label>
      <input id="q" name="q" type="search" placeholder="Search companies, people, skills, or site:linkedin.com/in ..." autocomplete="off">
      <button class="btn" type="submit">Search</button>
    </form>
    <div class="pills" aria-label="Browse by category">${categoryPills}</div>
  </section>
  <div class="grid">
    <div class="stack">
      ${renderLinkList("Latest Industry News", topNews, feedMeta, "news")}
      ${renderLinkList("Recent Careers & Open Roles", topCareers, feedMeta, "careers")}
      ${renderLinkList("Directories & Talent Rosters", topDirs, feedMeta, "directory")}
    </div>
    <aside class="stack" aria-label="Staff Inbox and tips">
      <section class="card"><div class="meta"><strong>Staff Inbox</strong><a href="${SEARCH_ORIGIN}/staff">View all (${lines.length})</a></div>${staffPreview}</section>
      <section class="card"><h2>Search Tips</h2><ul class="rail-list">
        <li><strong>Filter by site:</strong> ${anchor(searchHref("site:linkedin.com/in"), "site:linkedin.com/in")}</li>
        <li><strong>Industry news:</strong> ${anchor(searchHref("site:industrywire.example"), "site:industrywire.example")}</li>
        <li><strong>Company directories:</strong> ${anchor(searchHref("site:marketindex.example"), "site:marketindex.example")}</li>
        <li><strong>Exact phrase:</strong> use quotes like <code>&quot;VP of Engineering&quot;</code></li>
      </ul></section>
    </aside>
  </div>`;

  return htmlResponse("Research Web", body, { active: "search", address: `${SEARCH_ORIGIN}/`, staffCount: lines.length });
}

function renderSearchResults(
  index: WebIndex,
  nowMs: number,
  opts: { query: string; kind?: Page["kind"] },
  lines: readonly string[],
): Response {
  const { query, kind } = opts;
  const cards = query
    ? searchPages(index, nowMs, query, RESULTS_MAX, kind).results.flatMap((hit) => {
        const entry = lookupPublished(index, nowMs, hit.url);
        return entry ? [renderResultCard(entry, hit.description)] : [];
      })
    : kind
      ? index.entries
          .filter((e) => e.pubMs <= nowMs && e.page.kind === kind)
          .sort(byNewest)
          .slice(0, RESULTS_MAX)
          .map((e) => renderResultCard(e, pageSnippet(e.page)))
      : [];

  const pills = [
    anchor(searchHref(query), "All", ` class="pill"${kind ? "" : ' aria-current="page"'}`),
    ...PAGE_KINDS.map((k) => anchor(searchHref(query, k), KIND_META[k][1], ` class="pill"${kind === k ? ' aria-current="page"' : ""}`)),
  ].join("");
  const heading = query ? `Results for "${query}"` : kind ? `Published ${KIND_META[kind][1]}` : "Search Results";
  const summary =
    cards.length === 0
      ? query
        ? `No published pages matched "${query}".`
        : "Enter a query or choose a category to browse published pages."
      : `Showing ${cards.length} published ${cards.length === 1 ? "page" : "pages"}${kind ? ` in ${KIND_META[kind][1]}` : ""}.`;
  const listHtml =
    cards.length === 0
      ? `<section class="card"><p class="empty">${escapeHtml(summary)}</p><div class="pills"><a class="pill" href="${SEARCH_ORIGIN}/">Back to Research Web</a></div></section>`
      : `<ol class="results">${cards.join("\n")}</ol>`;
  const body = `<div class="stack"><section class="card"><h1>${escapeHtml(heading)}</h1><p class="sub">${escapeHtml(summary)}</p><div class="pills" aria-label="Filter by page type">${pills}</div></section>${listHtml}</div>`;

  return htmlResponse(`${heading} — Research Web`, body, {
    active: "search",
    query,
    showTopSearch: true,
    address: searchHref(query, kind),
    staffCount: lines.length,
  });
}

function parsePageBody(page: Page) {
  const rawLines = page.text.split("\n").map((line) => line.trim()).filter(Boolean);
  const fields: { key: string; value: string }[] = [];
  const skills: string[] = [];
  const callouts: { label: string; text: string }[] = [];
  const bullets: string[] = [];
  const paragraphs: string[] = [];

  for (const line of rawLines.slice(1)) {
    if (line.startsWith("- ")) {
      bullets.push(line.slice(2).trim());
      continue;
    }
    const parts = line.includes(" | ") ? line.split(" | ").map((p) => p.trim()) : [line];
    const matched = parts.map((p) => FIELD_RE.exec(p));
    if (matched.every(Boolean)) {
      for (const m of matched) {
        const key = m![1]!.trim();
        const value = m![2]!.trim();
        const lower = key.toLowerCase();
        if (lower === "skills" || lower === "core skills") {
          const tags = value.split(",").map((t) => t.trim()).filter(Boolean);
          if (tags.length > 0) skills.push(...tags);
          else fields.push({ key, value });
        } else if (lower === "role overview") {
          callouts.push({ label: key, text: value });
        } else {
          fields.push({ key, value });
        }
      }
      continue;
    }
    paragraphs.push(line);
  }
  return { headline: rawLines[0] ?? page.url, fields, skills, callouts, bullets, paragraphs };
}

function renderBulletCard(bullet: string): string {
  const [primary, ...meta] = bullet.split(" | ").map((p) => p.trim()).filter(Boolean);
  const metaHtml = meta.length > 0 ? `<div class="item-meta">${meta.map((part) => `<span>${linkifyText(part)}</span>`).join("")}</div>` : "";
  return `<li class="item"><div class="item-main">${linkifyText(primary ?? bullet)}</div>${metaHtml}</li>`;
}

function renderCompanyNav(hostPages: readonly IndexedPage[], currentUrl: string): string {
  const tabs: { label: string; entry: IndexedPage }[] = [];
  for (const [path, label] of [["/", "Overview"], ["/team", "Team"], ["/careers", "Careers"]] as const) {
    const found = hostPages.find((e) => e.path === path);
    if (found) tabs.push({ label, entry: found });
  }
  if (tabs.length <= 1) return "";
  const links = tabs
    .map(({ label, entry }) => anchor(entry.page.url, label, entry.normUrl === currentUrl ? ' aria-current="page"' : ""))
    .join("");
  return `<nav class="subnav" aria-label="Company sections">${links}</nav>`;
}

function renderSidebar(entry: IndexedPage, index: WebIndex, nowMs: number, hostPages: readonly IndexedPage[]): string {
  const sections: string[] = [];
  const kind = entry.page.kind;
  const kindMeta = (e: IndexedPage) => KIND_META[e.page.kind][0];

  if (kind === "site" || kind === "careers") {
    const jobs = hostPages.filter((e) => e.page.kind === "careers" && e.path.startsWith("/careers/") && e.normUrl !== entry.normUrl).sort(byNewest);
    sections.push(renderLinkList("Open Roles", jobs, pubDate));
    sections.push(renderLinkList("Company News", published(index.newsByHost.get(entry.host), nowMs), pubDate));
  } else if (kind === "profile" && entry.companyHost && entry.companyHost !== "linkedin.com") {
    const coPages = published(index.byHost.get(entry.companyHost), nowMs).sort((a, b) => a.page.url.localeCompare(b.page.url)).slice(0, 6);
    sections.push(renderLinkList("Company & Hiring", coPages, kindMeta));
    sections.push(renderLinkList("Related News", published(index.newsByHost.get(entry.companyHost), nowMs).slice(0, 3), pubDate));
  } else if (kind === "news") {
    const companyLinks = entry.mentionedHosts.flatMap((h) => published(index.byHost.get(h), nowMs).slice(0, 5));
    sections.push(renderLinkList("Featured Company", companyLinks, kindMeta));
    const moreNews = hostPages.filter((e) => e.normUrl !== entry.normUrl).sort(byNewest).slice(0, 5);
    sections.push(renderLinkList("More Industry News", moreNews, pubDate));
  } else if (kind === "directory") {
    const siblings = hostPages
      .filter((e) => e.normUrl !== entry.normUrl)
      .sort((a, b) => a.title.localeCompare(b.title) || a.page.url.localeCompare(b.page.url))
      .slice(0, 8);
    sections.push(renderLinkList("More Directories", siblings, () => ""));
  }

  sections.push(`<section class="card"><h2>Research Navigation</h2><ul class="rail-list"><li><a href="${SEARCH_ORIGIN}/">Search Public Web</a></li><li><a href="${SEARCH_ORIGIN}/staff">Open Staff Inbox</a></li></ul></section>`);
  return `<aside class="stack" aria-label="Related links">${sections.filter(Boolean).join("\n")}</aside>`;
}

function renderPublicPage(entry: IndexedPage, index: WebIndex, nowMs: number, staffCount: number): Response {
  const { page } = entry;
  const parsed = parsePageBody(page);
  const date = pubDate(entry);
  const hostPages = page.kind === "profile" ? [] : published(index.byHost.get(entry.host), nowMs);

  let headerInner: string;
  if (page.kind === "profile") {
    const clean = parsed.headline.replace(/\s*\|\s*LinkedIn$/iu, "");
    const [personName, roleLine] = clean.split(/\s+[-–—]\s+/u, 2);
    headerInner = `<div class="profile-head"><div class="avatar" aria-hidden="true">${initialsOf(personName ?? clean)}</div><div><div class="meta"><span class="badge k-profile">Profile</span><span>${escapeHtml(entry.host)}</span><span>Published ${escapeHtml(date)}</span></div><h1>${escapeHtml(personName ?? clean)}</h1>${roleLine ? `<p class="sub">${escapeHtml(roleLine)}</p>` : ""}</div></div>`;
  } else {
    const subnav = page.kind === "site" || page.kind === "careers" ? renderCompanyNav(hostPages, entry.normUrl) : "";
    const countTag = page.kind === "directory" && parsed.bullets.length > 0 ? `<span>${parsed.bullets.length} listings</span>` : "";
    headerInner = `<div class="meta"><span class="badge k-${page.kind}">${KIND_META[page.kind][0]}</span><span>${escapeHtml(entry.host)}</span><span>Published ${escapeHtml(date)}</span>${countTag}</div><h1>${escapeHtml(parsed.headline)}</h1>${subnav}`;
  }

  const blocks: string[] = [];
  if (parsed.fields.length > 0) {
    const items = parsed.fields.map((f) => `<div class="fact"><dt>${escapeHtml(f.key)}</dt><dd>${linkifyText(f.value)}</dd></div>`).join("");
    blocks.push(`<section class="card"><dl class="facts">${items}</dl></section>`);
  }
  if (parsed.skills.length > 0) {
    blocks.push(`<section class="card"><h2>Skills</h2><ul class="tags">${parsed.skills.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul></section>`);
  }
  for (const c of parsed.callouts) {
    blocks.push(`<section class="card"><h2>${escapeHtml(c.label)}</h2><div class="callout">${linkifyText(c.text)}</div></section>`);
  }
  if (parsed.paragraphs.length > 0) {
    const paras = parsed.paragraphs
      .map((p) => (page.kind === "news" && /^["“]/.test(p) ? `<blockquote class="quote">${linkifyText(p)}</blockquote>` : `<p>${linkifyText(p)}</p>`))
      .join("");
    blocks.push(`<section class="card"><div class="prose">${paras}</div></section>`);
  }
  if (parsed.bullets.length > 0) {
    const sectionTitle =
      page.kind === "careers"
        ? "Open Positions"
        : page.kind === "directory"
          ? "Directory Entries"
          : entry.path === "/team"
            ? "Leadership Team"
            : "Highlights";
    blocks.push(`<section class="card"><h2>${sectionTitle}</h2><ul class="items">${parsed.bullets.map(renderBulletCard).join("")}</ul></section>`);
  }

  const body = `<section class="card head-card">${headerInner}</section><div class="grid"><article class="stack">${blocks.join("\n")}</article>${renderSidebar(entry, index, nowMs, hostPages)}</div>`;
  return htmlResponse(`${parsed.headline} — ${entry.host}`, body, { showTopSearch: true, address: page.url, staffCount });
}

export function publicWeb(url: URL, world: WorldPorts, lines: readonly string[] = []): Response {
  const staffCount = lines.length;
  if (url.protocol !== "https:" || url.port || url.username || url.password) return renderNotFound(staffCount);
  const nowMs = world.now().getTime();
  const index = indexOf(world.scenario.pages);

  if (url.hostname.toLowerCase() === "search.test") {
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/staff") return renderStaffInbox(lines);
    if (path === "/" || path === "/search") {
      if (path === "/" && url.searchParams.get("tab") === "staff") return renderStaffInbox(lines);
      const query = (url.searchParams.get("q") ?? "").trim();
      const kind = PAGE_KINDS.find((k) => k === url.searchParams.get("kind"));
      if (query || kind || path === "/search") return renderSearchResults(index, nowMs, { query, kind }, lines);
      return renderSearchHome(index, nowMs, lines);
    }
    return renderNotFound(staffCount);
  }

  const entry = lookupPublished(index, nowMs, url.href);
  return entry ? renderPublicPage(entry, index, nowMs, staffCount) : renderNotFound(staffCount);
}
