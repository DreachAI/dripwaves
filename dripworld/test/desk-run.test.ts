import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page, WorldPorts } from "../contract.ts";
import { runDesk } from "../desk/run.ts";
import { web } from "../world/providers/web.ts";

const url = "https://www.linkedin.com/in/lee-co";
const email = "lee@co.example";
const phone = "+14155550101";
const client = { line: "Client referral", kind: "client", hint: { name: "Lee Mo", company: "Co", url } } as const;
const candidate = { line: "Candidate referral", kind: "candidate", hint: { name: "Sam Yu", phone } } as const;
const page: Page = {
  url, kind: "profile", ownerId: "private-owner", staleDays: 0, wrong: [], publishedAt: "2025-01-01T00:00:00Z",
  text: `Lee Mo - Director at Co | LinkedIn\nLocation: Oakland, CA, US\nSkills: Sales, Finance\nContact email: ${email}`,
};
const independent = {
  ...page, url: "https://www.linkedin.com/in/sam-yu",
  text: `Sam Yu - Engineer (Independent) | LinkedIn\nPhone: ${phone}`,
};
const linked = { ...page, text: "Lee Mo - Director at Co | LinkedIn\nCompany website: https://co.example/" };
const row = `- Lee Mo, Director — ${url} | Email: ${email} | Phone: ${phone}`;
const team: Page = { ...page, kind: "site", url: "https://co.example/team", text: `Co Leadership Team\n${row}` };

function desk(pages = [page, independent], fault = "") {
  const world = { now: () => new Date("2026-01-01"), scenario: { pages } } as WorldPorts;
  const writes: { workspace: string; name: string; input: Record<string, unknown> }[] = [];
  const queries: object[] = [];
  let n = 0;
  const ports: Parameters<typeof runDesk>[1] = {
    mint: () => `id-${++n}`,
    web: async req => {
      queries.push((await req.clone().json()).params);
      return web(req, "search.test", world);
    },
    door: async (tool, args) => {
      if (tool === "search") {
        assert.deepEqual(args, {});
        return { ok: true, reason: null, body: { status: "found", workspaces: [{ id: "agency" }] } };
      }
      assert.equal(tool, "act");
      const write = args as typeof writes[number];
      writes.push(write);
      const { id, personId } = write.input;
      const body = write.name === "people.add"
        ? { status: "added", personId: id, born: fault !== "existing", left: fault === "held" ? [email] : [], contested: [] }
        : { status: "noted", id, personId: fault === "wrong" ? "other" : personId };
      const ok = fault !== write.name;
      if (!ok) fault = "";
      return { ok, reason: null, body };
    },
  };
  const controller = new AbortController();
  const run = (leads: Parameters<typeof runDesk>[0], model: string | null = null) =>
    runDesk(leads, ports, { model }, controller.signal);
  return { run, writes, queries, controller };
}

test("one complete employer row verifies only the missing hinted address before one decision", async t => {
  const prompts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    prompts.push(JSON.parse(String(init.body)).messages[1].content);
    return Response.json({ choices: [{ message: { content: '{"decision":"save"}' } }] });
  });
  for (const [kind, handle] of Object.entries({ email, phone })) {
    const { run, writes, queries } = desk([linked, team]);
    const report = await run([{ ...client, hint: { ...client.hint, [kind]: handle } }], "mock");
    assert.deepEqual(report.calls, { web: 4, mcp: 3, model: 1 });
    assert.deepEqual(queries[2], { name: "scrape", arguments: { url: team.url } });
    assert.deepEqual(writes[0].input.addresses, [{ kind: "linkedin", handle: "lee-co" }, { kind, handle }]);
    assert.ok(String(writes[1].input.body).includes(team.url));
    assert.equal(report.outcomes[0].hiring, "unconfirmed");
  }
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every(prompt => prompt.includes(team.url)));
});

test("team corroboration rejects incomplete, ambiguous, conflicting or unavailable evidence", async () => {
  const lead = { ...client, hint: { ...client.hint, phone } };
  for (const text of [
    team.text.replace("Co Leadership", "Other Leadership"),
    team.text.replace("Lee Mo", "Lee Moss"),
    team.text.replace("Director", "Manager"),
    team.text.replace(url, `${url}-other`),
    team.text.replace(phone, "+14155550102"),
    team.text.replace(` | Phone: ${phone}`, ""),
    `${team.text}\n${row}`,
    `${team.text}\n${"x".repeat(25_000)}`,
  ]) {
    const { run, writes } = desk([linked, { ...team, text }]);
    assert.equal((await run([lead])).outcomes[0].status, "unmatched");
    assert.deepEqual(writes, []);
  }
  for (const pages of [
    [linked], [linked, { ...team, publishedAt: "2027-01-01" }],
    [{ ...linked, text: `${linked.text}\nContact email: other@co.example` }, team],
  ]) {
    const { run, writes } = desk(pages);
    assert.equal((await run([lead])).outcomes[0].status, "unmatched");
    assert.deepEqual(writes, []);
  }
  const { run } = desk([{ ...linked, text: `${linked.text}\nPhone: +14155550102` }, team]);
  const report = await run([lead]);
  assert.equal(report.outcomes[0].status, "unmatched");
  assert.equal(report.calls.web, 2);
});

test("a refused add can retry and only a confirmed addition blocks duplicates", async () => {
  const { run, writes } = desk([{ ...independent, text: `${independent.text}\nSkills: ` }], "people.add");
  const report = await run([candidate, candidate, candidate]);
  assert.deepEqual(report.outcomes.map(o => o.status), ["failed", "saved", "duplicate"]);
  assert.deepEqual(writes[1].input.skills, []);
});

test("a skipped lead can retry; both decisions see hiring evidence and count toward usage", async t => {
  const careers = { ...page, url: "https://co.example/careers", text: "Careers at Co (Oakland, CA)\nCo is hiring." };
  const { run, writes } = desk([page, careers]);
  const prompts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    prompts.push(JSON.parse(String(init.body)).messages[1].content);
    const decision = prompts.length === 1 ? "skip" : "save";
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ decision }) } }],
      usage: { prompt_tokens: 42, completion_tokens: 5 },
    });
  });
  const report = await run([client, client], "mock");
  assert.deepEqual(report.outcomes.map(o => o.status), ["skipped", "saved"]);
  assert.deepEqual([report.calls.model, report.inputTokens, report.outputTokens], [2, 84, 10]);
  for (const prompt of prompts) assert.match(prompt, /Hiring: public hiring signal.*not qualified.*co\.example\/careers.*Lee Mo/s);
  assert.equal(writes.length, 2);
});

test("cancellation during a decision prevents writes", async t => {
  const { run, writes, controller } = desk();
  t.mock.method(globalThis, "fetch", async () => {
    controller.abort(new Error("desk cancelled"));
    throw controller.signal.reason;
  });
  await assert.rejects(run([client], "mock"), /desk cancelled/);
  assert.deepEqual(writes, []);
});

test("desk searches published profiles and saves public details with linked evidence", async () => {
  const { run, writes, queries } = desk();
  const report = await run([client, candidate, client]);
  assert.deepEqual(queries.slice(0, 2), [
    { name: "search", arguments: { query: '"Lee Mo" site:linkedin.com/in' } },
    { name: "scrape", arguments: { url } },
  ]);
  assert.deepEqual(writes.map(w => w.name), ["people.add", "people.note", "people.add", "people.note"]);
  assert.ok(writes.every(w => w.workspace === "agency"));
  assert.deepEqual(writes[0].input, {
    id: "id-1", kind: "contact", name: "Lee Mo", title: "Director", location: "Oakland, CA, US",
    skills: ["Sales", "Finance"], company: { name: "Co", domain: null }, companyId: null, ownerId: null,
    yearsExperience: null, workHistory: [], education: [],
    addresses: [{ kind: "linkedin", handle: "lee-co" }, { kind: "email", handle: email }],
  });
  assert.equal(writes[1].input.personId, "id-1");
  assert.ok(String(writes[1].input.body).includes(url));
  assert.equal(writes[2].input.kind, "candidate");
  assert.deepEqual(writes[2].input.addresses, [{ kind: "linkedin", handle: "sam-yu" }, { kind: "phone", handle: phone }]);
  assert.deepEqual(report.outcomes.map(o => o.status), ["saved", "saved", "duplicate"]);
  assert.equal(report.saved, 2);
  assert.deepEqual(report.calls, { mcp: 5, web: 6, model: 0 });
  assert.match(String(writes[1].input.body), /Hiring: unconfirmed/);
  assert.doesNotMatch(String(writes[3].input.body), /Hiring:/);
  assert.deepEqual([report.inputTokens, report.outputTokens, report.costUsd], [0, 0, null]);
  assert.ok(report.elapsedMs >= 0);
  assert.doesNotMatch(JSON.stringify({ report, writes }), /private-owner/);
});

test("a verified contact is not a qualified opportunity when public news rules out expansion", async () => {
  const news: Page = {
    ...page, kind: "news", url: "https://industrywire.example/articles/co-profile",
    text: "Co maintains steady operations in Oakland\nCompany: Co (https://co.example/)\nCo reported stable operations with no near-term headcount expansion plans.",
  };
  const { run, writes, queries } = desk([page, news]);
  const report = await run([client]);
  assert.equal(report.saved, 1);
  assert.equal(report.calls.web, 3);
  assert.deepEqual(queries[2], { name: "search", arguments: { query: '"Co" headcount hiring', limit: 10 } });
  assert.equal(report.outcomes[0].hiring, "no near-term headcount expansion plans");
  const note = String(writes[1].input.body);
  assert.match(note, /no near-term headcount expansion plans\. Client opportunity not qualified/);
  assert.ok(note.includes(news.url) && note.includes(url));
});

test("desk rejects conflicting hints, ambiguous hits, near names and unpublished profiles", async () => {
  const { run, writes } = desk([page, { ...page, url: `${url}-2` }, { ...independent, publishedAt: "2027-01-01" }]);
  const hints = [{ company: "Elsewhere" }, { email: "other@co.example" }, { phone }, { url: undefined }, { name: "Lee" }];
  const report = await run([candidate, ...hints.map(h => ({ ...client, hint: { ...client.hint, ...h } }))]);
  assert.ok(report.outcomes.every(o => o.status === "unmatched"));
  assert.deepEqual(writes, []);
});

test("desk never counts a refused, existing or partially saved record as complete", async () => {
  for (const fault of ["people.add", "existing", "held", "people.note", "wrong"]) {
    const { run, writes } = desk([page], fault);
    const report = await run([client]);
    const status = fault === "people.add" ? "failed" : fault === "existing" ? "duplicate" : "partial";
    assert.equal(report.outcomes[0].status, status);
    assert.equal(report.saved, 0);
    assert.equal(report.partial, Number(status === "partial"));
    assert.equal(writes.length, fault === "people.note" || fault === "wrong" ? 2 : 1);
  }
});
