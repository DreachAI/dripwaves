import type { Referral } from "../contract.ts";
import { decide } from "./decision.ts";

type Lead = Pick<Referral, "kind" | "hint"> & { line: string };
type Hit = { title: string; url: string; description: string };
type Ports = {
  door: ReturnType<typeof import("../world/teammates.ts").door>;
  mint: (label: string) => string;
  web: (req: Request) => Promise<Response>;
};

async function profile(text: string, { hint, kind }: Lead, url: string, scrape: (url: string) => Promise<string | null>) {
  const [headline, ...lines] = text.split("\n");
  const match = /^(.+?) - (.+?)(?: at (.+)| \(Independent\)) \| LinkedIn$/.exec(headline);
  if (!match || match[1] !== hint.name) return null;
  const [, name, title, employer] = match;
  const field = (key: string) => lines.find(line => line.startsWith(`${key}: `))?.slice(key.length + 2);
  let email = field("Contact email");
  let phone = field("Phone");
  if ((hint.company && hint.company !== employer) || (hint.email && email && hint.email !== email) ||
      (hint.phone && phone && hint.phone !== phone)) return null;
  let citation = "";
  if ((hint.email && !email) || (hint.phone && !phone)) {
    const site = field("Company website");
    if (kind !== "client" || !employer || !site || !/^https:\/\/[\w.-]+\/$/.test(site)) return null;
    const teamUrl = `${site}team`;
    const team = await scrape(teamUrl);
    if (!team) return null;
    const [heading, ...rows] = team.split("\n");
    const prefix = `- ${name}, ${title} — `;
    const matches = rows.map(row => row.split(" | ")).filter(([id]) => id.startsWith(prefix) || id.endsWith(` — ${url}`));
    if (heading !== `${employer} Leadership Team` || matches.length !== 1) return null;
    const [identity, ...contacts] = matches[0];
    if (identity !== prefix + url) return null;
    const teamEmail = contacts.find(c => c.startsWith("Email: "))?.slice(7);
    const teamPhone = contacts.find(c => c.startsWith("Phone: "))?.slice(7);
    if (contacts.length !== Number(!!teamEmail) + Number(!!teamPhone)) return null;
    if ((email && teamEmail && email !== teamEmail) || (phone && teamPhone && phone !== teamPhone)) return null;
    if (hint.email && !email) email = teamEmail;
    if (hint.phone && !phone) phone = teamPhone;
    if ((hint.email && email !== hint.email) || (hint.phone && phone !== hint.phone)) return null;
    citation = `Address verified on ${employer} Leadership Team: ${teamUrl}\n`;
  }
  const addresses = [{ kind: "linkedin", handle: url.split("/").pop()! }];
  if (email) addresses.push({ kind: "email", handle: email });
  if (phone) addresses.push({ kind: "phone", handle: phone });
  const person = {
    name, title, addresses, location: field("Location") ?? null,
    skills: field("Skills")?.split(",").map(s => s.trim()).filter(Boolean) ?? [],
    company: employer ? { name: employer, domain: null } : null,
  };
  return { person, citation };
}

export async function runDesk(leads: Lead[], ports: Ports, options: { model: string | null }, signal: AbortSignal) {
  const started = performance.now();
  const calls = { mcp: 1, web: 0, model: 0 };
  let inputTokens: number | null = 0;
  let outputTokens: number | null = 0;
  signal.throwIfAborted();
  const landing = await ports.door("search", {});
  const spaces = landing.body.workspaces;
  if (!landing.ok || landing.body.status !== "found" || spaces?.length !== 1 || typeof spaces[0]?.id !== "string" || !spaces[0].id)
    throw new Error("Expected one recruiter workspace");
  const workspace = spaces[0].id;
  const act = async (name: string, input: object) => {
    signal.throwIfAborted();
    calls.mcp++;
    const told = await ports.door("act", { workspace, name, input });
    return told.ok ? told.body : null;
  };
  const web = async (name: string, args: object) => {
    signal.throwIfAborted();
    const response = await ports.web(new Request("https://search.test/mcp", {
      method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++calls.web, method: "tools/call", params: { name, arguments: args } }),
    }));
    const { result } = await response.json();
    if (!response.ok || result?.isError || !result?.structuredContent) throw new Error(`Web ${name} failed`);
    return result.structuredContent;
  };

  async function scrape(url: string): Promise<string | null> {
    const page = await web("scrape", { url });
    return page.statusCode === 200 && page.truncated === false ? page.content : null;
  }
  const seen = new Set<string>();
  async function processLead(lead: Lead) {
    const { hint, line, kind } = lead;
    const name = hint.name;
    if (!name) return { status: "unmatched" };
    const { results } = await web("search", { query: `"${name}" site:linkedin.com/in` });
    const hits = results.filter((hit: Hit) =>
      hit.title.startsWith(`${name} - `) && /^https:\/\/www\.linkedin\.com\/in\/[\w-]+$/.test(hit.url) &&
      (!hint.url || hit.url === hint.url));
    if (hits.length !== 1) return { status: "unmatched" };
    const url: string = hits[0].url;
    const slug = url.split("/").pop()!;
    if (seen.has(`linkedin:${slug.toLowerCase()}`)) return { url, status: "duplicate" };
    const text = await scrape(url);
    const verified = text && await profile(text, lead, url, scrape);
    if (!verified) return { url, status: "unmatched" };
    const { person, citation } = verified;
    const keys = person.addresses.map(a => `${a.kind}:${a.handle.trim().toLowerCase()}`);
    if (keys.some(key => seen.has(key))) return { url, status: "duplicate" };
    let hiring = kind === "client" ? "unconfirmed" : undefined;
    let evidence = "";
    if (kind === "client" && person.company) {
      const company = person.company.name;
      const { results }: { results: Hit[] } = await web("search", { query: `"${company}" headcount hiring`, limit: 10 });
      const news = results.filter(hit => hit.description.includes(`Company: ${company} (`));
      const negative = news.find(hit => hit.description.includes("no near-term headcount expansion plans"));
      const source = negative ?? news.find(hit => hit.title.includes("opens hiring")) ??
        results.find(hit => hit.title.startsWith(`Careers at ${company} (`));
      if (negative) hiring = "no near-term headcount expansion plans";
      else if (source) hiring = "public hiring signal";
      if (source) evidence = `\n${source.title}\nSource: ${source.url}`;
    }
    const context = hiring ? `Hiring: ${hiring}. Client opportunity not qualified.${evidence}\n` : "";
    const choice = await decide({ line, excerpt: context + citation + text }, options.model, signal);
    calls.model += choice.requests;
    inputTokens = inputTokens === null || choice.inputTokens === null ? null : inputTokens + choice.inputTokens;
    outputTokens = outputTokens === null || choice.outputTokens === null ? null : outputTokens + choice.outputTokens;
    if (!choice.save) return { url, hiring, status: "skipped" };
    const personId = ports.mint(`person:${url}`);
    const added = await act("people.add", {
      ...person, id: personId, kind: kind === "client" ? "contact" : "candidate",
      companyId: null, ownerId: null, yearsExperience: null, workHistory: [], education: [],
    });
    if (added?.status !== "added" || !added.personId) return { url, status: "failed" };
    if (added.born === false) return { url, status: "duplicate" };
    if (added.born !== true || added.personId !== personId || added.left?.length !== 0 || added.contested?.length !== 0)
      return { url, status: "partial" };
    for (const key of keys) seen.add(key);
    const id = ports.mint(`note:${url}`);
    const note = await act("people.note", {
      id, personId, companyId: null, jobId: null, applicationId: null, file: null,
      body: `${context}${citation}${kind} referral: ${hits[0].title}\nSource: ${url}`,
    });
    const saved = note?.status === "noted" && note.id === id && note.personId === personId;
    return { url, personId, hiring, status: saved ? "saved" : "partial" };
  }
  const outcomes = [];
  for (const lead of leads) outcomes.push({ kind: lead.kind, name: lead.hint.name, ...await processLead(lead) });
  signal.throwIfAborted();
  return {
    model: options.model, leads: leads.length, outcomes, saved: outcomes.filter(o => o.status === "saved").length,
    partial: outcomes.filter(o => o.status === "partial").length,
    calls, inputTokens, outputTokens, costUsd: null, elapsedMs: Math.round(performance.now() - started),
  };
}
