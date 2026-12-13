import { createHash } from "node:crypto";
import postgres from "postgres";
import type { RunConfig, SandboxKeys, Scenario } from "../contract.ts";
import { history } from "./history.ts";
import { seedRows } from "./seed.ts";

// The CRM knows published profiles, not the simulator's address book or hiring intentions.
export function plan(scenario: Scenario) {
  const published = scenario.pages.filter(page => page.publishedAt <= scenario.epoch && !page.wrong.length);
  const profiles = new Map(published.filter(p => p.kind === "profile").map(p => [p.ownerId, p]));
  const sites = new Set(published.filter(p => p.kind === "site").map(p => p.ownerId));
  const companies = new Map(scenario.companies.filter(c => sites.has(c.id) && !c.private.barred)
    .map(({ id, name, domain }) => [id, { id, name, domain }]));
  const people = scenario.people.flatMap(person => {
    const profile = profiles.get(person.id);
    if (!profile || person.private.optedOut || (person.role === "manager" && !companies.has(person.companyId!))) return [];
    const { text, url } = profile;
    return [{
      id: person.id, name: person.name, role: person.role, companyId: person.companyId,
      title: text.split("\n")[0].split(" - ")[1].split(/ at | \(Independent\)| \|/)[0],
      location: /^Location: (.+)$/m.exec(text)![1], focus: /^Focus: (.+)$/m.exec(text)![1],
      skills: /^Skills: (.+)$/m.exec(text)![1].split(", "),
      linkedin: url.split("/").at(-1)!, email: /^Contact email: (.+)$/m.exec(text)?.[1],
      phone: /^Phone: (.+)$/m.exec(text)?.[1],
    }];
  }).sort((a, b) => Number(!!b.email) - Number(!!a.email));
  const managers = people.filter(p => p.role === "manager");
  const candidates = people.filter(p => p.role === "candidate").slice(0, 540);
  const pool = new Set(candidates);
  const jobs = [];
  for (const page of published) {
    if (page.kind !== "careers" || !page.url.endsWith("/careers")) continue;
    const contact = managers.find(p => p.companyId === page.ownerId && p.email);
    const opening = /^- (.+?) \((.+?)\) —/m.exec(page.text);
    if (!contact || !opening) continue;
    const shortlist = [...pool].filter(p => p.focus === contact.focus && p.companyId !== contact.companyId).slice(0, 9);
    if (shortlist.length < 9) continue;
    for (const candidate of shortlist) pool.delete(candidate);
    jobs.push({ contact, title: opening[1], skills: opening[2], shortlist });
    if (jobs.length === 30) break;
  }
  const clients = new Set(jobs.map(o => o.contact.companyId));
  const contacts = [...new Set([...jobs.map(o => o.contact), ...managers])].slice(0, 160);
  const prospects = new Set(contacts.filter(p => !clients.has(p.companyId) && p.email));
  const campaigns = [];
  for (const { shortlist } of jobs) {
    const candidate = shortlist[1];
    const buyers = [...prospects].filter(p => p.focus === candidate.focus && p.companyId !== candidate.companyId).slice(0, 3);
    if (!buyers.length) continue;
    campaigns.push({ candidate, buyers });
    for (const buyer of buyers) prospects.delete(buyer);
    if (campaigns.length === 8) break;
  }
  if (candidates.length < 500 || contacts.length < 130 || jobs.length !== 30
      || campaigns.length !== 8) throw new Error("Insufficient published agency population");

  // A directory listing or unworked prospect alone is not a relationship.
  const known = new Set(jobs.flatMap(j => [j.contact.id, ...j.shortlist.slice(0, 8).map(p => p.id)]));
  const warmEmails = people.flatMap(p => known.has(p.id) && p.email ? [p.email] : []);
  for (const person of scenario.people) if (known.has(person.id)) person.private.warm = true;
  const firms = [...new Set(contacts.map(p => p.companyId!))].map(id => ({ ...companies.get(id)!, client: clients.has(id) }));
  // seedRows needs the roster and run coordinates, never the market itself.
  const roster: Scenario = { ...scenario, companies: [], people: [], pages: [], referrals: [] };
  return { roster, firms, candidates, contacts, jobs, campaigns, warmEmails };
}

export async function populate(config: RunConfig, agency: ReturnType<typeof plan>, keys: SandboxKeys) {
  if (!/^postgres(?:ql)?:\/\/postgres@127\.0\.0\.1:(?:3102\/postgres|\d+\/dripworld_agency_test)$/.test(config.databaseUrl)
      || Number(new URL(config.databaseUrl).port) !== config.postgresPort) throw new Error("Expected sandbox postgres URL");
  const { roster, firms, candidates, contacts, jobs, campaigns } = agency;
  const { workspace, accounts } = seedRows(roster, keys);
  const member = roster.agency.teammates[1];
  const workspace_id = workspace.id;
  const recruiter = accounts.find(a => a.kind === "user" && a.handle === member.email.toLowerCase())!;
  const mailbox = accounts.find(a => a.kind === "email" && a.owner_id === recruiter.id)!;
  const owned = { workspace_id, owner_id: recruiter.id };
  const ago = (days: number) => new Date(Date.parse(roster.epoch) - days * 86_400_000).toISOString();
  const id = (key: string, at = ago(180)) => {
    const hex = createHash("sha256").update(`${workspace_id}:${key}`).digest("hex");
    const stamp = Date.parse(at).toString(16).padStart(12, "0");
    return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${hex.slice(0, 3)}-8${hex.slice(3, 6)}-${hex.slice(6, 18)}`;
  };
  const buyers = new Set(campaigns.flatMap(c => c.buyers));
  // Two past finalists per search (including each MPC), never the hire. History uses these same dates in replies.
  const available = new Map(jobs.flatMap(({ shortlist }) => shortlist.slice(1, 3))
    .map((p, i) => [p.id, ago(-1 - i % 12).slice(0, 10)]));
  const sql = postgres(config.databaseUrl, { max: 1 });
  try {
    await sql.begin(async tx => {
      await tx`select set_config('app.workspace_id', ${workspace_id}, true)`;
      await tx`update account set data = data || '{"seat":"dialer"}'::jsonb
        where workspace_id = ${workspace_id} and id = ${recruiter.id} and kind = 'user' and data->>'role' = 'member'`;
      await tx`insert into account (id, workspace_id, kind, status, handle, data, updated_at)
        values (${id("employer")}, ${workspace_id}, 'employer', 'active', ${workspace_id},
          ${tx.json({ name: workspace.name })}, ${ago(180)})`;
      await tx`insert into company ${tx(firms.map(f => ({
        ...owned, id: id(f.id), name: f.name, domain: f.domain, kind: f.client ? "client" : "prospect",
        status: f.client ? "active" : "lead", name_key: `name/${f.name.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
      })))}`;
      const people = [...candidates, ...contacts];
      await tx`insert into person (id, workspace_id, owner_id, company_id, kind, status, name, search, data, updated_at)
        select p.id, ${workspace_id}, ${recruiter.id}, p.company_id, p.kind, 'active', p.name,
          to_tsvector('simple', p.words), p.data, ${ago(180)}
        from jsonb_to_recordset(${tx.json(people.map(p => ({
          id: id(p.id), company_id: p.role === "manager" ? id(p.companyId!) : null,
          kind: p.role === "candidate" ? "candidate" : buyers.has(p) ? "buyer" : "contact", name: p.name,
          words: [p.name, p.title, p.location, ...p.skills].join(" "),
          data: { title: p.title, location: p.location, skills: p.skills, available_from: available.get(p.id) },
        })))}) as p(id uuid, company_id uuid, kind text, name text, words text, data jsonb)`;
      await tx`insert into affiliation ${tx(contacts.map(p => ({
        workspace_id, id: id(`affiliation:${p.id}`), person_id: id(p.id), company_id: id(p.companyId!),
        kind: "contact", status: "current", data: tx.json({ title: p.title }),
      })))}`;
      const address = { workspace_id, status: "unverified", created_at: ago(180), updated_at: ago(180) };
      await tx`insert into identity ${tx([
        ...firms.map(f => ({ ...address, kind: "domain", handle: f.domain, person_id: null, company_id: id(f.id) })),
        ...people.flatMap(p => (["linkedin", "email", "phone"] as const).flatMap(kind => p[kind]
          ? [{ ...address, kind, handle: p[kind], person_id: id(p.id), company_id: null }] : [])),
      ])}`;

      const orders = jobs.flatMap((job, i) => [true, false].map(closed => ({
        ...job, closed, age: closed ? 130 - i * 2 : 10 + i % 8,
        company_id: id(job.contact.companyId!), shortlist: closed ? job.shortlist.slice(0, 6) : job.shortlist.slice(6),
      })));
      const pipelines = orders.map(o => ({
        ...owned, id: id(`job:${o.company_id}:${o.closed}`, ago(o.age)), company_id: o.company_id, kind: "job",
        title: o.title, status: o.closed ? "closed" : "open",
        data: tx.json({ contact_id: id(o.contact.id), location: o.contact.location, description: `${o.title}: ${o.skills}.` }),
      }));
      const agents = campaigns.map(({ candidate }) => ({
        ...owned, id: id(`mpc:${candidate.id}`, ago(6)), company_id: null, kind: "campaign", status: "open",
        title: `MPC: ${candidate.name} — ${candidate.title}`,
        data: tx.json({ candidate_id: id(candidate.id), description: `Introduce ${candidate.name} to ${candidate.focus} teams looking for ${candidate.skills.join(", ")}.` }),
      }));
      await tx`insert into job ${tx([...pipelines, ...agents])}`;
      const cards = orders.flatMap((o, n) => o.shortlist.map((p, i) => {
        const age = o.age - i - 2;
        const status = o.closed ? (i === 0 && n % 6 === 0 ? "placed" : "rejected") : ["interview", "submitted", "sourced"][i];
        const at = ago(age);
        const updated_at = o.closed ? ago(o.age - 16) : at;
        const submittal = { at, to: id(o.contact.id), owner_id: recruiter.id,
          profile: `${p.name}, ${p.title} based in ${p.location}. Relevant skills: ${p.skills.join(", ")}.` };
        return { workspace_id, id: id(`application:${p.id}`, ago(age + 1)), job_id: pipelines[n].id,
          person_id: id(p.id), kind: "sourced", status, stage: status, updated_at,
          data: tx.json(status === "sourced" ? { staged_at: at } : { staged_at: updated_at, submittal }) };
      }));
      await tx`insert into application ${tx([...cards, ...campaigns.flatMap((c, i) => c.buyers.map(p => ({
        workspace_id, id: id(`buyer:${p.id}`, ago(4)), job_id: agents[i].id, person_id: id(p.id),
        kind: "sourced", status: "sourced", stage: "sourced", updated_at: ago(4),
        data: tx.json({ staged_at: ago(4), why_now: `${p.title} in ${p.focus}; explore fit for ${c.candidate.title}.` }),
      })))])}`;
      await tx`insert into placement ${tx(cards.filter(c => c.status === "placed").map(c => ({
        workspace_id, id: id(`placement:${c.id}`, c.updated_at),
        application_id: c.id, employer_id: id("employer"), bill_to_id: pipelines.find(j => j.id === c.job_id)!.company_id,
        kind: "permanent", status: "active", starts_on: new Date(Date.parse(c.updated_at) + 14 * 86_400_000).toISOString().slice(0, 10),
        data: tx.json({ placed_on: c.updated_at.slice(0, 10), placed_by: recruiter.id, currency: "USD",
          fee: "32000", fee_percent: null, guarantee_days: 60, installments: [], fell_off: null,
          splits: [{ name: member.name, memberAccountId: recruiter.id, share: 100 }] }),
      })))}`;
      await history(tx, workspace_id, recruiter.id, mailbox.id, { epoch: roster.epoch, warmEmails: agency.warmEmails });
    });
  } finally {
    await sql.end();
  }
}
