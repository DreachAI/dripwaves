import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Page, RunConfig, Scenario, WorldPorts } from "../contract.ts";
import { generateCompact, randomFor } from "../scenario/generate.ts";
import { publicWeb, web } from "../world/providers/web.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const DAYS = 30;
const DAY_MS = 86_400_000;

function stubWorld(scenario: Scenario, nowIso: string): WorldPorts {
  const config: RunConfig = {
    seed: scenario.seed,
    epoch: scenario.epoch,
    days: scenario.days,
    mode: "rules",
    runDir: "/tmp/opencode/dw-browser-web-test",
    gatewayPort: 3110,
    webPort: 3100,
    postgresPort: 3102,
    blobPort: 3103,
    databaseUrl: "postgres://unused",
    dripdataUrl: "postgres://unused",
    publicUrl: "http://127.0.0.1:3100",
    offsetFile: "/tmp/opencode/dw-browser-web-offset",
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

function assertNoRemoteAssets(html: string): void {
  assert.doesNotMatch(html, /<(?:script|img|link|iframe|object|embed|video|audio|source)\b/i);
  assert.doesNotMatch(html, /@import\b|url\(\s*['"]?https?:/i);
}

describe("publicWeb", () => {
  test("renders an accessible, offline research home with search form, staff inbox link, and published highlights", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const epochMs = Date.parse(EPOCH);
    const world = stubWorld(scenario, EPOCH);
    const futurePage = scenario.pages.find((p) => Date.parse(p.publishedAt) > epochMs);
    assert.ok(futurePage, "expected at least one future page in scenario");

    const res = publicWeb(new URL("https://search.test/"), world, []);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);

    const html = await res.text();
    assertNoRemoteAssets(html);
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<a class="skip" href="#main">Skip to content<\/a>/);
    assert.match(html, /<main id="main">/);
    assert.match(html, /<form class="hero-search" role="search" method="GET" action="https:\/\/search\.test\/">/);
    assert.match(html, /<label class="sr-only" for="q">/);
    assert.match(html, /<input id="q" name="q" type="search"/);
    assert.match(html, /href="https:\/\/search\.test\/staff"/);
    assert.ok(!html.includes(futurePage.url), "home page must not expose future unpublished URLs");
  });

  test("searches published pages with site/phrase/kind filters and hides future pages until publishedAt", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const epochMs = Date.parse(EPOCH);
    const atEpoch = stubWorld(scenario, EPOCH);
    const atEnd = stubWorld(scenario, new Date(epochMs + DAYS * DAY_MS).toISOString());

    const initialCo = scenario.companies.find(
      (c) => !c.private.barred && c.private.needs.some((r) => Date.parse(r.openAt) <= epochMs),
    )!;
    const futurePage = scenario.pages.find((p) => p.kind === "news" && Date.parse(p.publishedAt) > epochMs)!;
    assert.ok(initialCo && futurePage);

    const hitRes = publicWeb(
      new URL(`https://search.test/?q=${encodeURIComponent(`"${initialCo.name}"`)}`),
      atEpoch,
      [],
    );
    assert.equal(hitRes.status, 200);
    const hitHtml = await hitRes.text();
    assertNoRemoteAssets(hitHtml);
    assert.ok(hitHtml.includes(`https://${initialCo.domain}/`));

    const profileRes = publicWeb(
      new URL(`https://search.test/?q=${encodeURIComponent(`site:linkedin.com/in "${initialCo.name}"`)}&kind=profile`),
      atEpoch,
      [],
    );
    const profileHtml = await profileRes.text();
    assert.ok(profileHtml.includes("https://www.linkedin.com/in/"));
    assert.ok(!profileHtml.includes(`href="https://${initialCo.domain}/"`));

    const futureQuery = futurePage.text.split("\n")[0]!;
    const earlySearch = await publicWeb(
      new URL(`https://search.test/?q=${encodeURIComponent(`"${futureQuery}"`)}`),
      atEpoch,
      [],
    ).text();
    assert.ok(!earlySearch.includes(futurePage.url), "future page must not appear in search before publishedAt");

    const lateSearch = await publicWeb(
      new URL(`https://search.test/?q=${encodeURIComponent(`"${futureQuery}"`)}`),
      atEnd,
      [],
    ).text();
    assert.ok(lateSearch.includes(futurePage.url), "page must appear in search once published");

    const missHtml = await publicWeb(new URL("https://search.test/?q=zxqvnotarealterm999"), atEpoch, []).text();
    assert.match(missHtml, /No published pages matched/);
  });

  test("staff inbox exposes only posted public lines, tracks live updates, and never leaks scenario referrals", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const world = stubWorld(scenario, EPOCH);
    const posted: string[] = [];

    const emptyRes = publicWeb(new URL("https://search.test/staff"), world, posted);
    assert.equal(emptyRes.status, 200);
    const emptyHtml = await emptyRes.text();
    assertNoRemoteAssets(emptyHtml);
    assert.match(emptyHtml, /No staff notes have been posted yet/);
    for (const ref of scenario.referrals) {
      assert.ok(!emptyHtml.includes(ref.says), `unposted referral ${ref.id} leaked into staff inbox`);
    }

    const firstProfile = scenario.pages.find((p) => p.kind === "profile" && Date.parse(p.publishedAt) <= Date.parse(EPOCH))!;
    posted.push(`Recruiter, hot client referral: Warm intro (${firstProfile.url}).`);

    const liveRes = publicWeb(new URL("https://search.test/?tab=staff"), world, posted);
    assert.equal(liveRes.status, 200);
    const liveHtml = await liveRes.text();
    assert.ok(liveHtml.includes("Staff Note #1"));
    assert.ok(liveHtml.includes(`<a href="${firstProfile.url}">${firstProfile.url}</a>`));
    assert.ok(liveHtml.includes('aria-label="1 posted notes">1</span>'));

    const homeHtml = await publicWeb(new URL("https://search.test/"), world, posted).text();
    assert.ok(homeHtml.includes("Staff Note #1"));
    assert.ok(homeHtml.includes("View all (1)"));
  });

  test("renders structured hierarchy for profile, company site/team, careers/job, news, and directory pages", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const epochMs = Date.parse(EPOCH);
    const atEpoch = stubWorld(scenario, EPOCH);
    const atEnd = stubWorld(scenario, new Date(epochMs + DAYS * DAY_MS).toISOString());

    const initialCo = scenario.companies.find(
      (c) => !c.private.barred && c.private.needs.some((r) => Date.parse(r.openAt) <= epochMs),
    )!;
    const siteUrl = `https://${initialCo.domain}/`;
    const teamUrl = `https://${initialCo.domain}/team`;
    const careersUrl = `https://${initialCo.domain}/careers`;
    const jobPage = scenario.pages.find(
      (p) => p.ownerId === initialCo.id && p.kind === "careers" && p.url !== careersUrl && Date.parse(p.publishedAt) <= epochMs,
    )!;
    const newsPage = scenario.pages.find(
      (p) => p.ownerId === initialCo.id && p.kind === "news" && Date.parse(p.publishedAt) <= epochMs,
    )!;
    const dmProfile = scenario.pages.find((p) => p.ownerId === initialCo.private.decisionMakerId && p.kind === "profile")!;
    const dirPage = scenario.pages.find((p) => p.kind === "directory" && Date.parse(p.publishedAt) <= epochMs)!;
    assert.ok(jobPage && newsPage && dmProfile && dirPage);

    // Company overview: subnav + published open roles + company news sidebar
    const siteHtml = await publicWeb(new URL(siteUrl), atEpoch, []).text();
    assertNoRemoteAssets(siteHtml);
    assert.match(siteHtml, /<nav class="subnav" aria-label="Company sections">/);
    assert.ok(siteHtml.includes(`href="${teamUrl}"`));
    assert.ok(siteHtml.includes(`href="${careersUrl}"`));
    assert.ok(siteHtml.includes(`href="${jobPage.url}"`));
    assert.ok(siteHtml.includes(`href="${newsPage.url}"`));

    // Team page: Leadership Team cards with linked profiles
    const teamHtml = await publicWeb(new URL(teamUrl), atEpoch, []).text();
    assert.match(teamHtml, /Leadership Team/);
    assert.ok(teamHtml.includes(`href="${dmProfile.url}"`));

    // Careers overview + individual job detail with skills pills and role overview callout
    const careersHtml = await publicWeb(new URL(careersUrl), atEpoch, []).text();
    assert.match(careersHtml, /Open Positions/);
    assert.ok(careersHtml.includes(`href="${jobPage.url}"`));

    const jobHtml = await publicWeb(new URL(jobPage.url), atEpoch, []).text();
    assert.match(jobHtml, /<ul class="tags">/);
    assert.match(jobHtml, /Role Overview/);
    assert.ok(jobHtml.includes(`href="${dmProfile.url}"`));

    // News article: editorial quote + featured company sidebar
    const newsHtml = await publicWeb(new URL(newsPage.url), atEpoch, []).text();
    assert.match(newsHtml, /<blockquote class="quote">/);
    assert.match(newsHtml, /Featured Company/);
    assert.ok(newsHtml.includes(`href="${siteUrl}"`));

    // Profile: initials avatar, skills tags, company & hiring + related news sidebar
    const profileHtml = await publicWeb(new URL(dmProfile.url), atEpoch, []).text();
    assert.match(profileHtml, /<div class="avatar" aria-hidden="true">/);
    assert.match(profileHtml, /<ul class="tags">/);
    assert.match(profileHtml, /Company &amp; Hiring/);
    assert.ok(profileHtml.includes(`href="${siteUrl}"`));
    assert.ok(profileHtml.includes(`href="${newsPage.url}"`));

    // Directory: listing count, entry cards, sibling directories
    const dirHtml = await publicWeb(new URL(dirPage.url), atEpoch, []).text();
    assert.match(dirHtml, /Directory Entries/);
    assert.match(dirHtml, /More Directories/);

    // Future job & news pages must NOT leak into a published company site's sidebar before publishedAt
    const hostOf = (raw: string) => new URL(raw).hostname.toLowerCase();
    let laterFixture: { site: Page; futureJob: Page; futureNews: Page } | undefined;
    for (const site of scenario.pages) {
      if (site.kind !== "site" || new URL(site.url).pathname !== "/" || Date.parse(site.publishedAt) > epochMs) continue;
      const host = hostOf(site.url);
      const futureJob = scenario.pages.find(
        (p) =>
          p.kind === "careers" &&
          hostOf(p.url) === host &&
          new URL(p.url).pathname.startsWith("/careers/") &&
          Date.parse(p.publishedAt) > epochMs,
      );
      const futureNews = scenario.pages.find(
        (p) => p.kind === "news" && p.text.includes(`https://${host}/`) && Date.parse(p.publishedAt) > epochMs,
      );
      if (futureJob && futureNews) {
        laterFixture = { site, futureJob, futureNews };
        break;
      }
    }
    assert.ok(laterFixture, "expected a published company site with both future job and future news");
    const earlyLaterSiteHtml = await publicWeb(new URL(laterFixture.site.url), atEpoch, []).text();
    assert.ok(!earlyLaterSiteHtml.includes(laterFixture.futureJob.url), "future job leaked on company overview before publishedAt");
    assert.ok(!earlyLaterSiteHtml.includes(laterFixture.futureNews.url), "future news leaked on company overview before publishedAt");
    const lateLaterSiteHtml = await publicWeb(new URL(laterFixture.site.url), atEnd, []).text();
    assert.ok(lateLaterSiteHtml.includes(laterFixture.futureJob.url), "published job should appear once publishedAt arrives");
    assert.ok(lateLaterSiteHtml.includes(laterFixture.futureNews.url), "published news should appear once publishedAt arrives");
  });

  test("fails closed with identical 404 HTML for future, unknown, and disallowed URLs", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const epochMs = Date.parse(EPOCH);
    const atEpoch = stubWorld(scenario, EPOCH);
    const atEnd = stubWorld(scenario, new Date(epochMs + DAYS * DAY_MS).toISOString());

    const futurePage = scenario.pages.find((p) => Date.parse(p.publishedAt) > epochMs)!;
    assert.ok(futurePage);

    const futureRes = publicWeb(new URL(futurePage.url), atEpoch, []);
    const unknownRes = publicWeb(new URL("https://does-not-exist.example/nope"), atEpoch, []);
    assert.equal(futureRes.status, 404);
    assert.equal(unknownRes.status, 404);
    const futureHtml = await futureRes.text();
    const unknownHtml = await unknownRes.text();
    assert.equal(futureHtml, unknownHtml, "future unpublished pages must be indistinguishable from unknown pages");
    assert.ok(!futureHtml.includes(futurePage.text.split("\n")[0]!));

    const publishedRes = publicWeb(new URL(futurePage.url), atEnd, []);
    assert.equal(publishedRes.status, 200);

    const disallowed = [
      "https://search.test/admin",
      "http://search.test/",
      "https://search.test:8443/",
      "https://user:pass@search.test/",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ];
    for (const raw of disallowed) {
      const res = publicWeb(new URL(raw), atEpoch, []);
      assert.equal(res.status, 404, `expected 404 for ${raw}`);
    }
  });

  test("escapes HTML injection payloads across query, staff inbox, and synthetic page content", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const xssPage: Page = {
      url: "https://xss-check.example/profile",
      ownerId: scenario.companies[0]!.id,
      kind: "profile",
      text: [
        `<script>alert("h1")</script> - <img src=x onerror=alert(1)> | LinkedIn`,
        `Location: <b>Austin & "TX"</b>`,
        `Skills: <svg/onload=alert(1)>, TypeScript`,
        `Role Overview: 'quoted' & <iframe src="https://evil.example"></iframe>`,
        `- <a href="javascript:alert(1)">click</a> | https://xss-check.example/profile`,
        `Plain <script>bad()</script> and javascript:alert(2) and https://xss-check.example/profile"`,
      ].join("\n"),
      staleDays: 0,
      wrong: [],
      publishedAt: EPOCH,
    };
    const world = stubWorld({ ...scenario, pages: [...scenario.pages, xssPage] }, EPOCH);
    const evilQuery = `"><script>alert('q')</script><img src=x onerror=alert(1)>`;
    const evilLines = [
      `Staff <script>alert("line")</script> & <img src=x onerror=alert(1)> javascript:alert(3) https://xss-check.example/profile`,
    ];

    const responses = [
      publicWeb(new URL(`https://search.test/?q=${encodeURIComponent(evilQuery)}`), world, evilLines),
      publicWeb(new URL("https://search.test/staff"), world, evilLines),
      publicWeb(new URL(xssPage.url), world, evilLines),
    ];

    for (const res of responses) {
      assert.equal(res.status, 200);
      const html = await res.text();
      assertNoRemoteAssets(html);
      assert.ok(!html.includes("<script>"), "raw <script> tag must never appear");
      assert.ok(!html.includes("<svg"), "raw <svg> tag must never appear");
      assert.ok(!html.includes('href="javascript:'), "javascript: href must never appear");
    }

    const pageHtml = await publicWeb(new URL(xssPage.url), world, evilLines).text();
    assert.ok(pageHtml.includes("&lt;script&gt;alert(&quot;h1&quot;)&lt;/script&gt;"));
    assert.ok(pageHtml.includes("&lt;svg/onload=alert(1)&gt;"));
    assert.ok(pageHtml.includes("&#39;quoted&#39;"));

    const staffHtml = await publicWeb(new URL("https://search.test/staff"), world, evilLines).text();
    assert.ok(staffHtml.includes("&lt;script&gt;alert(&quot;line&quot;)&lt;/script&gt;"));
    assert.ok(staffHtml.includes(`<a href="${xssPage.url}">${xssPage.url}</a>`));
  });

  test("never leaks private scenario truth or page metadata and preserves existing web provider API", async () => {
    const scenario = generateCompact(1, EPOCH, DAYS);
    const canaryCompany = {
      ...scenario.companies[0]!,
      private: {
        ...scenario.companies[0]!.private,
        needs: [
          {
            ...scenario.companies[0]!.private.needs[0]!,
            title: "CANARY_PRIVATE_REQ_TITLE",
            openAt: EPOCH,
          },
        ],
      },
    };
    const canaryReferral = {
      ...scenario.referrals[0]!,
      says: "CANARY_UNPOSTED_REFERRAL_TEXT",
    };
    const canaryPages = scenario.pages.map((p, idx) =>
      idx === 0 ? { ...p, wrong: ["CANARY_WRONG_TAG"] } : p,
    );
    const world = stubWorld(
      {
        ...scenario,
        companies: [canaryCompany, ...scenario.companies.slice(1)],
        referrals: [canaryReferral, ...scenario.referrals.slice(1)],
        pages: canaryPages,
      },
      EPOCH,
    );

    const samplePage = canaryPages[0]!;
    const htmls = await Promise.all([
      publicWeb(new URL("https://search.test/"), world, []).text(),
      publicWeb(new URL("https://search.test/staff"), world, []).text(),
      publicWeb(new URL(`https://search.test/?q=${encodeURIComponent(canaryCompany.name)}`), world, []).text(),
      publicWeb(new URL(samplePage.url), world, []).text(),
    ]);
    const forbidden = [
      "CANARY_PRIVATE_REQ_TITLE",
      "CANARY_UNPOSTED_REFERRAL_TEXT",
      "CANARY_WRONG_TAG",
      "feeCeilingPct",
      "salaryFloor",
      "decisionMakerId",
      "optedOut",
      "barred",
      samplePage.ownerId,
    ];
    for (const html of htmls) {
      for (const marker of forbidden) {
        assert.ok(!html.includes(marker), `publicWeb leaked private marker: ${marker}`);
      }
    }

    // Existing web provider GET (plain text) and POST JSON-RPC remain intact
    const plainGet = await web(new Request(samplePage.url, { method: "GET" }), new URL(samplePage.url).host, world);
    assert.equal(plainGet.status, 200);
    assert.equal(plainGet.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await plainGet.text(), samplePage.text);

    const rpc = await web(
      new Request("http://127.0.0.1:3110/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "search", arguments: { query: `"${canaryCompany.name}"`, limit: 5 } },
        }),
      }),
      "127.0.0.1:3110",
      world,
    );
    assert.equal(rpc.status, 200);
    const body = (await rpc.json()) as { id: number; result: { isError: boolean; structuredContent?: { results: unknown[] } } };
    assert.equal(body.id, 7);
    assert.equal(body.result.isError, false);
    assert.ok((body.result.structuredContent?.results.length ?? 0) >= 1);
  });
});
