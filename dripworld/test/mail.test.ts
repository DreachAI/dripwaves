import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { mintKeys } from "../boot/keys.ts";
import { mailboxToken } from "../boot/seed.ts";
import type {
  Actor,
  Hook,
  NewLedgerEntry,
  RandomFor,
  RunConfig,
  SandboxKeys,
  Scenario,
  Stimulus,
  WorldPorts,
} from "../contract.ts";
import { deliverMail, mail } from "../world/providers/mail.ts";

const randomFor: RandomFor = (seed, ...key) => {
  let counter = 0;
  return () => {
    const hash = createHash("sha256").update(JSON.stringify([seed, ...key, counter++])).digest();
    return hash.readUInt32BE(0) / 0x100000000;
  };
};

type RoleIndex = 0 | 1 | 2;

interface TestHarness {
  world: WorldPorts;
  runDir: string;
  keys: SandboxKeys;
  stimuli: Omit<Stimulus, "seq">[];
  ledger: NewLedgerEntry[];
  hooks: Hook[];
  accessHeader(idx: RoleIndex, extra?: Record<string, string>): Record<string, string>;
  refreshToken(idx: RoleIndex): string;
  setNow(iso: string): void;
  cleanup(): void;
}

function createHarness(opts?: {
  rate429?: number;
  runDir?: string;
  keys?: SandboxKeys;
  extraEnv?: Record<string, string>;
  skipManifest?: boolean;
}): TestHarness {
  const runDir = opts?.runDir ?? mkdtempSync(join(tmpdir(), "dw-mail-test-"));
  const baseKeys = opts?.keys ?? mintKeys();
  const keys: SandboxKeys = {
    env: { ...baseKeys.env, ...(opts?.extraEnv ?? {}) },
    teammateKeys: [...baseKeys.teammateKeys] as [string, string, string],
  };
  if (!opts?.skipManifest) {
    writeFileSync(join(runDir, "keys.json"), JSON.stringify(keys), "utf8");
  }

  let currentNow = new Date("2026-01-01T10:00:00.000Z");
  const stimuli: Omit<Stimulus, "seq">[] = [];
  const ledger: NewLedgerEntry[] = [];
  const hooks: Hook[] = [];

  const alice: Actor = {
    id: "actor_alice", name: "Alice Manager", role: "manager", email: "alice@acme.example", phone: "+14155550101", companyId: "co_acme",
    private: {
      skills: ["recruiting"], salaryFloor: 0, availableFrom: "2026-01-01T00:00:00.000Z",
      interest: 0.8, warm: false, pickup: { answers: "human", ringS: 3 }, optedOut: false,
    },
  };
  const bob: Actor = {
    id: "actor_bob", name: "Bob Candidate", role: "candidate", email: "bob@builder.example", phone: "+14155550102", companyId: null,
    private: {
      skills: ["typescript", "postgres"], salaryFloor: 150000, availableFrom: "2026-01-15T00:00:00.000Z",
      interest: 0.7, warm: true, pickup: { answers: "human", ringS: 4 }, optedOut: false,
    },
  };

  const scenario: Scenario = {
    seed: 1, epoch: "2026-01-01T00:00:00.000Z", days: 30,
    agency: {
      name: "Drip Agency",
      teammates: [
        { id: "tm_owner", name: "Olivia Owner", email: "olivia@agency.example", role: "owner" },
        { id: "tm_recruiter", name: "Rory Recruiter", email: "rory@agency.example", role: "recruiter" },
        { id: "tm_staff", name: "Sam Staff", email: "sam@agency.example", role: "staff" },
      ],
    },
    companies: [
      { id: "co_acme", domain: "acme.example", name: "Acme Corp", private: { needs: [], feeCeilingPct: 20, urgency: 0.7, decisionMakerId: alice.id, barred: false } },
    ],
    people: [alice, bob],
    pages: [],
    referrals: [],
    referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 },
    chaos: { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: opts?.rate429 ?? 0 },
  };

  const config: RunConfig = {
    seed: 1, epoch: scenario.epoch, days: scenario.days, mode: "rules", runDir,
    gatewayPort: 3110, webPort: 3100, postgresPort: 3102, blobPort: 3103,
    databaseUrl: "postgres://localhost:3102/drip", dripdataUrl: "postgres://localhost:3102/dripdata",
    publicUrl: "http://127.0.0.1:3100", offsetFile: join(runDir, "offset"), model: { kind: "script" },
  };

  const world: WorldPorts = {
    config, scenario,
    now: () => new Date(currentNow.getTime()),
    random: randomFor,
    actor: (id) => scenario.people.find((p) => p.id === id),
    actorByAddress: (addr) => scenario.people.find((p) => p.email.toLowerCase() === addr.trim().toLowerCase()),
    stimulus: (input) => { stimuli.push(input); },
    schedule: () => undefined,
    onStage: () => undefined,
    stage: () => undefined,
    deliver: async (reaction) => { await deliverMail(reaction, world); },
    ledger: (entry) => { ledger.push(entry); },
    hook: async (input) => { hooks.push(input); return new Response("ok", { status: 200 }); },
  };

  return {
    world, runDir, keys, stimuli, ledger, hooks,
    accessHeader: (idx, extra) => ({ authorization: `Bearer ${mailboxToken(keys.teammateKeys[idx], "access")}`, ...extra }),
    refreshToken: (idx) => mailboxToken(keys.teammateKeys[idx], "refresh"),
    setNow: (iso) => { currentNow = new Date(iso); },
    cleanup: () => { rmSync(runDir, { recursive: true, force: true }); },
  };
}

function buildMime(opts: {
  from: string;
  to: string;
  subject: string;
  messageId: string;
  body: string;
  inReplyTo?: string;
  references?: string;
  listUnsubscribe?: string;
  attachment?: { name: string; type: string; content: string };
}): string {
  const headers = [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    `Message-ID: ${opts.messageId}`,
    ...(opts.inReplyTo ? [`In-Reply-To: ${opts.inReplyTo}`] : []),
    ...(opts.references ? [`References: ${opts.references}`] : []),
    ...(opts.listUnsubscribe ? [`List-Unsubscribe: <${opts.listUnsubscribe}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"] : []),
    "MIME-Version: 1.0",
  ];
  const textPart = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(opts.body, "utf8").toString("base64"),
  ];
  if (!opts.attachment) return [...headers, ...textPart, ""].join("\r\n");
  const boundary = "mixed-test-boundary";
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    ...textPart,
    `--${boundary}`,
    `Content-Type: ${opts.attachment.type}`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(opts.attachment.name)}`,
    "",
    Buffer.from(opts.attachment.content, "utf8").toString("base64"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

test("strict run-key binding: rejects arbitrary dwsbx- tokens, foreign keys, missing manifest, and cross-provider tokens", async (t) => {
  const foreign = mintKeys();
  const h = createHarness({
    extraEnv: {
      GOOGLE_CLIENT_ID: "dwsbx-google-cid",
      GOOGLE_CLIENT_SECRET: "dwsbx-google-csec",
      MICROSOFT_CLIENT_ID: "dwsbx-ms-cid",
      MICROSOFT_CLIENT_SECRET: "dwsbx-ms-csec",
    },
  });
  const hNoManifest = createHarness({ skipManifest: true });
  t.after(() => { h.cleanup(); hNoManifest.cleanup(); });

  // Missing keys.json fails closed even with well-formed mailboxToken or dwsbx- tokens
  assert.equal((await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: hNoManifest.accessHeader(0) }), "gmail.googleapis.com", hNoManifest.world)).status, 401);
  assert.equal((await mail(new Request("https://graph.microsoft.com/v1.0/me", { headers: { authorization: "Bearer dwsbx-anything" } }), "graph.microsoft.com", hNoManifest.world)).status, 401);
  assert.equal((await mail(new Request("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${hNoManifest.keys.env.STORED_RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: "a@agency.example", to: ["b@agency.example"], subject: "x", text: "y" }),
  }), "api.resend.com", hNoManifest.world)).status, 401);
  assert.equal((await mail(new Request("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: "cid", client_secret: "csec", refresh_token: hNoManifest.refreshToken(0) }),
  }), "oauth2.googleapis.com", hNoManifest.world)).status, 400);

  // Reject arbitrary dwsbx-, foreign run mailboxToken, refresh token as Bearer, raw drip_ key as Bearer
  const badBearers = [
    "dwsbx-arbitrary-token",
    "dwsbx-access-00000000000000000000000000000000",
    mailboxToken(foreign.teammateKeys[0], "access"),
    mailboxToken(h.keys.teammateKeys[0], "refresh"),
    h.keys.teammateKeys[0],
  ];
  for (const token of badBearers) {
    assert.equal((await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${token}` } }), "gmail.googleapis.com", h.world)).status, 401, token);
    assert.equal((await mail(new Request("https://graph.microsoft.com/v1.0/me", { headers: { authorization: `Bearer ${token}` } }), "graph.microsoft.com", h.world)).status, 401, token);
  }

  // OAuth rejects authorization_code, wrong client_secret, foreign refresh token, and access token used as refresh_token
  const authCodeRes = await mail(
    new Request("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: "dwsbx-google-cid", client_secret: "dwsbx-google-csec", code: "dwsbx-code" }),
    }),
    "oauth2.googleapis.com",
    h.world,
  );
  assert.equal(authCodeRes.status, 400);
  assert.equal(((await authCodeRes.json()) as { error: string }).error, "unsupported_grant_type");

  const badClient = await mail(
    new Request("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "dwsbx-google-cid", client_secret: "dwsbx-wrong", refresh_token: h.refreshToken(1) }),
    }),
    "oauth2.googleapis.com",
    h.world,
  );
  assert.equal(badClient.status, 400);
  assert.equal(((await badClient.json()) as { error: string }).error, "invalid_client");

  for (const badRef of ["dwsbx-refresh-fake", mailboxToken(foreign.teammateKeys[1], "refresh"), mailboxToken(h.keys.teammateKeys[1], "access"), h.keys.teammateKeys[1]]) {
    const res = await mail(
      new Request("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: "dwsbx-google-cid", client_secret: "dwsbx-google-csec", refresh_token: badRef }),
      }),
      "oauth2.googleapis.com",
      h.world,
    );
    assert.equal(res.status, 400, badRef);
    assert.equal(((await res.json()) as { error: string }).error, "invalid_grant");
  }

  // Valid refresh mints a provider-bound, expiring Google access token for Rory
  const gTokRes = await mail(
    new Request("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "dwsbx-google-cid", client_secret: "dwsbx-google-csec", refresh_token: h.refreshToken(1) }),
    }),
    "oauth2.googleapis.com",
    h.world,
  );
  assert.equal(gTokRes.status, 200);
  const gTok = (await gTokRes.json()) as { access_token: string; refresh_token: string; expires_in: number };
  assert.equal(gTok.refresh_token, h.refreshToken(1));
  assert.equal(gTok.expires_in, 3600);

  // Minted Google token works on Gmail, fails on Microsoft Graph
  const gProf = await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${gTok.access_token}` } }), "gmail.googleapis.com", h.world);
  assert.equal(gProf.status, 200);
  assert.equal(((await gProf.json()) as { emailAddress: string }).emailAddress, "rory@agency.example");
  assert.equal((await mail(new Request("https://graph.microsoft.com/v1.0/me", { headers: { authorization: `Bearer ${gTok.access_token}` } }), "graph.microsoft.com", h.world)).status, 401);

  // Virtual time past expires_in invalidates minted token
  h.setNow("2026-01-01T11:05:00.000Z");
  assert.equal((await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${gTok.access_token}` } }), "gmail.googleapis.com", h.world)).status, 401);

  // Freshly refreshed Microsoft token works on Graph, fails on Gmail, and is invalidated if keys.json rotates
  const mTokRes = await mail(
    new Request("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "dwsbx-ms-cid", client_secret: "dwsbx-ms-csec", refresh_token: h.refreshToken(2) }),
    }),
    "login.microsoftonline.com",
    h.world,
  );
  assert.equal(mTokRes.status, 200);
  const mTok = (await mTokRes.json()) as { access_token: string };
  const mMe = await mail(new Request("https://graph.microsoft.com/v1.0/me", { headers: { authorization: `Bearer ${mTok.access_token}` } }), "graph.microsoft.com", h.world);
  assert.equal(mMe.status, 200);
  assert.equal(((await mMe.json()) as { mail: string }).mail, "sam@agency.example");
  assert.equal((await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${mTok.access_token}` } }), "gmail.googleapis.com", h.world)).status, 401);

  // Rotating keys.json immediately invalidates previously minted tokens
  writeFileSync(join(h.runDir, "keys.json"), JSON.stringify(foreign), "utf8");
  assert.equal((await mail(new Request("https://graph.microsoft.com/v1.0/me", { headers: { authorization: `Bearer ${mTok.access_token}` } }), "graph.microsoft.com", h.world)).status, 401);
});

test("distinct teammate inboxes and no header, path, or MIME From impersonation", async (t) => {
  const h = createHarness();
  t.after(() => h.cleanup());
  const expected = ["olivia@agency.example", "rory@agency.example", "sam@agency.example"] as const;

  // Each teammate's access token resolves exclusively to their own mailbox even with forged x-dw-mailbox
  for (const idx of [0, 1, 2] as const) {
    const decoy = expected[(idx + 1) % 3];
    const gRes = await mail(
      new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: h.accessHeader(idx, { "x-dw-mailbox": decoy }) }),
      "gmail.googleapis.com",
      h.world,
    );
    assert.equal(gRes.status, 200);
    assert.equal(((await gRes.json()) as { emailAddress: string }).emailAddress, expected[idx]);

    const mRes = await mail(
      new Request("https://graph.microsoft.com/v1.0/me", { headers: h.accessHeader(idx, { "x-dw-mailbox": decoy }) }),
      "graph.microsoft.com",
      h.world,
    );
    assert.equal(mRes.status, 200);
    assert.equal(((await mRes.json()) as { mail: string }).mail, expected[idx]);
  }

  // Path delegation to another teammate's mailbox or calendar is forbidden/not found
  assert.equal((await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/rory@agency.example/messages", { headers: h.accessHeader(0) }), "gmail.googleapis.com", h.world)).status, 403);
  assert.equal((await mail(new Request("https://www.googleapis.com/calendar/v3/calendars/rory@agency.example/events", { headers: h.accessHeader(0) }), "www.googleapis.com", h.world)).status, 404);

  // Olivia sends with spoofed MIME From + forged x-dw-mailbox -> still sent from olivia@agency.example
  const ownerMime = buildMime({
    from: "rory@agency.example",
    to: "alice@acme.example",
    subject: "Owner outreach",
    messageId: "<owner-1@agency.example>",
    body: "Hello Alice from Olivia.",
  });
  const ownerSent = (await (
    await mail(
      new Request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: h.accessHeader(0, { "content-type": "application/json", "x-dw-mailbox": "rory@agency.example" }),
        body: JSON.stringify({ raw: Buffer.from(ownerMime, "utf8").toString("base64url") }),
      }),
      "gmail.googleapis.com",
      h.world,
    )
  ).json()) as { id: string };
  assert.equal(h.stimuli[0]?.meta.mailbox, "olivia@agency.example");
  assert.equal(h.stimuli[0]?.meta.from, "olivia@agency.example");

  // Rory sends to Bob via Outlook; Sam receives an unsolicited lead email
  const recMime = buildMime({
    from: "rory@agency.example",
    to: "bob@builder.example",
    subject: "Recruiter outreach",
    messageId: "<rec-1@agency.example>",
    body: "Hello Bob from Rory.",
  });
  const recSend = await mail(
    new Request("https://graph.microsoft.com/v1.0/me/sendMail", {
      method: "POST",
      headers: h.accessHeader(1, { "content-type": "text/plain", "x-dw-mailbox": "olivia@agency.example" }),
      body: Buffer.from(recMime, "utf8").toString("base64"),
    }),
    "graph.microsoft.com",
    h.world,
  );
  assert.equal(recSend.status, 202);

  await deliverMail(
    { at: "2026-01-01T11:00:00.000Z", actorId: "actor_alice", channel: "email", thread: "<owner-1@agency.example>", intent: "reply", body: "Reply to Olivia only", meta: {} },
    h.world,
  );
  await deliverMail(
    { at: "2026-01-01T11:05:00.000Z", actorId: "actor_bob", channel: "email", thread: "<rec-1@agency.example>", intent: "reply", body: "Reply to Rory only", meta: {} },
    h.world,
  );
  await deliverMail(
    { at: "2026-01-01T11:10:00.000Z", actorId: "actor_alice", channel: "email", thread: "lead:req-1", intent: "reply", body: "Inbound lead for Sam", meta: { mailbox: "sam@agency.example", subject: "Lead for Sam" } },
    h.world,
  );

  // Verify strict inbox isolation across all 3 teammates
  const ownerList = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/messages", { headers: h.accessHeader(0) }), "gmail.googleapis.com", h.world)).json()) as { messages: { id: string }[] };
  const recList = (await (await mail(new Request("https://graph.microsoft.com/v1.0/me/messages", { headers: h.accessHeader(1) }), "graph.microsoft.com", h.world)).json()) as { value: { id: string; subject: string }[] };
  const staffList = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/messages", { headers: h.accessHeader(2) }), "gmail.googleapis.com", h.world)).json()) as { messages: { id: string }[] };

  assert.equal(ownerList.messages.length, 2);
  assert.equal(recList.value.length, 2);
  assert.equal(staffList.messages.length, 1);
  assert.ok(recList.value.every((m) => !m.subject.includes("Owner") && !m.subject.includes("Sam")));

  // Cross-inbox message fetch by ID returns 404 on both Gmail and Graph
  const recMsgId = recList.value[0]!.id;
  const staffMsgId = staffList.messages[0]!.id;
  assert.equal((await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${recMsgId}`, { headers: h.accessHeader(0) }), "gmail.googleapis.com", h.world)).status, 404);
  assert.equal((await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${ownerSent.id}`, { headers: h.accessHeader(1) }), "gmail.googleapis.com", h.world)).status, 404);
  assert.equal((await mail(new Request(`https://graph.microsoft.com/v1.0/me/messages/${ownerSent.id}`, { headers: h.accessHeader(1) }), "graph.microsoft.com", h.world)).status, 404);
  assert.equal((await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${staffMsgId}`, { headers: h.accessHeader(0) }), "gmail.googleapis.com", h.world)).status, 404);

  // Calendar events created by Olivia are invisible to Rory
  await mail(
    new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
      method: "POST",
      headers: h.accessHeader(0, { "content-type": "application/json" }),
      body: JSON.stringify({ summary: "Owner Private Sync", start: { dateTime: "2026-01-05T15:00:00.000Z" }, end: { dateTime: "2026-01-05T15:30:00.000Z" } }),
    }),
    "www.googleapis.com",
    h.world,
  );
  const recEvents = (await (await mail(new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events", { headers: h.accessHeader(1) }), "www.googleapis.com", h.world)).json()) as { items: unknown[] };
  assert.equal(recEvents.items.length, 0);
});

test("Gmail send, proof, walk, history, attachments, and deliverMail inbound reply", async (t) => {
  const h = createHarness();
  t.after(() => h.cleanup());
  const headers = h.accessHeader(1);

  const prof0 = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers }), "gmail.googleapis.com", h.world)).json()) as { emailAddress: string; historyId: string };
  assert.equal(prof0.emailAddress, "rory@agency.example");
  assert.equal(prof0.historyId, "100");

  const rawMime = buildMime({
    from: "Rory Recruiter <rory@agency.example>",
    to: "alice@acme.example",
    subject: "Role at Acme",
    messageId: "<msg-1@agency.example>",
    body: "Hi Alice, are you hiring engineers?",
    listUnsubscribe: "http://127.0.0.1:3100/unsubscribe?token=abc",
    attachment: { name: "candidate-resume.txt", type: "text/plain", content: "Bob Resume Body" },
  });
  const sendRes = await mail(
    new Request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ raw: Buffer.from(rawMime, "utf8").toString("base64url") }),
    }),
    "gmail.googleapis.com",
    h.world,
  );
  assert.equal(sendRes.status, 200);
  const sent = (await sendRes.json()) as { id: string; threadId: string };
  assert.equal(h.stimuli.length, 1);
  assert.equal(h.stimuli[0]?.actorId, "actor_alice");
  assert.equal(h.stimuli[0]?.thread, "<msg-1@agency.example>");

  // Proof check
  const proof = (await (
    await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`, { headers }), "gmail.googleapis.com", h.world)
  ).json()) as { payload: { headers: { name: string; value: string }[] } };
  assert.deepEqual(proof.payload.headers, [{ name: "Message-ID", value: "<msg-1@agency.example>" }]);

  // Inbound reply via deliverMail
  await deliverMail(
    { at: "2026-01-01T11:30:00.000Z", actorId: "actor_alice", channel: "email", thread: "<msg-1@agency.example>", intent: "reply", body: "Yes, we need a Staff Engineer.", meta: {} },
    h.world,
  );

  // History delta since startHistoryId=100
  const hist = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=100", { headers }), "gmail.googleapis.com", h.world)).json()) as {
    historyId: string;
    history: { messagesAdded: { message: { id: string; labelIds: string[] } }[] }[];
  };
  assert.equal(hist.historyId, "102");
  assert.equal(hist.history.length, 2);
  const replyId = hist.history[1]!.messagesAdded[0]!.message.id;

  // Full message fetch on reply checks headers + Authentication-Results + body
  const fullReply = (await (await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${replyId}?format=full`, { headers }), "gmail.googleapis.com", h.world)).json()) as {
    threadId: string;
    payload: { headers: { name: string; value: string }[]; body: { data: string } };
  };
  assert.equal(fullReply.threadId, sent.threadId);
  assert.equal(fullReply.payload.headers.find((x) => x.name === "In-Reply-To")?.value, "<msg-1@agency.example>");
  assert.match(fullReply.payload.headers.find((x) => x.name === "Authentication-Results")?.value ?? "", /dkim=pass/);
  assert.equal(Buffer.from(fullReply.payload.body.data, "base64url").toString("utf8"), "Yes, we need a Staff Engineer.");

  // Full message + attachment download on sent message
  const fullSent = (await (await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${sent.id}?format=full`, { headers }), "gmail.googleapis.com", h.world)).json()) as {
    payload: { parts: { filename: string; body: { attachmentId?: string } }[] };
  };
  const attId = fullSent.payload.parts.find((p) => p.filename === "candidate-resume.txt")?.body.attachmentId;
  assert.ok(attId);
  const attData = (await (await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${sent.id}/attachments/${attId}`, { headers }), "gmail.googleapis.com", h.world)).json()) as { data: string };
  assert.equal(Buffer.from(attData.data, "base64url").toString("utf8"), "Bob Resume Body");

  // Walk query newest-first + after/before filter + pagination
  const afterSec = Math.floor(Date.parse("2026-01-01T11:00:00.000Z") / 1000);
  const walk = (await (
    await mail(new Request(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&q=${encodeURIComponent(`after:${afterSec}`)}`, { headers }), "gmail.googleapis.com", h.world)
  ).json()) as { messages: { id: string }[] };
  assert.equal(walk.messages.length, 1);
  assert.equal(walk.messages[0]?.id, replyId);
});

test("Outlook / Microsoft Graph MIME send (202), list pagination, $batch, $value, and attachments", async (t) => {
  const h = createHarness();
  t.after(() => h.cleanup());
  const headers = h.accessHeader(1);

  const mime = buildMime({
    from: "rory@agency.example",
    to: "bob@builder.example",
    subject: "Staff TS role",
    messageId: "<ms-1@agency.example>",
    body: "Hi Bob, interested in a new role?",
    attachment: { name: "job-spec.txt", type: "text/plain", content: "Staff TS Spec" },
  });
  const sendRes = await mail(
    new Request("https://graph.microsoft.com/v1.0/me/sendMail", {
      method: "POST",
      headers: { ...headers, "content-type": "text/plain" },
      body: Buffer.from(mime, "utf8").toString("base64"),
    }),
    "graph.microsoft.com",
    h.world,
  );
  assert.equal(sendRes.status, 202);
  assert.equal(h.stimuli[0]?.actorId, "actor_bob");

  const sentFolder = (await (await mail(new Request("https://graph.microsoft.com/v1.0/me/mailFolders/sentitems?$select=id", { headers }), "graph.microsoft.com", h.world)).json()) as { id: string };
  assert.equal(sentFolder.id, "sentitems");

  await deliverMail(
    { at: "2026-01-01T12:00:00.000Z", actorId: "actor_bob", channel: "email", thread: "<ms-1@agency.example>", intent: "reply", body: "Yes, let's chat tomorrow.", meta: { provider: "outlook" } },
    h.world,
  );

  // List messages with $filter, $orderby asc, $top=1 and verify @odata.nextLink host/path
  const list1 = (await (
    await mail(
      new Request("https://graph.microsoft.com/v1.0/me/messages?$filter=receivedDateTime%20ge%202026-01-01T09:00:00.000Z&$orderby=receivedDateTime%20asc&$top=1", { headers }),
      "graph.microsoft.com",
      h.world,
    )
  ).json()) as { value: { id: string; hasAttachments: boolean }[]; "@odata.nextLink"?: string };
  assert.equal(list1.value.length, 1);
  assert.equal(list1.value[0]?.hasAttachments, true);
  assert.ok(list1["@odata.nextLink"]?.startsWith("https://graph.microsoft.com/v1.0/me/messages?"));

  const list2 = (await (await mail(new Request(list1["@odata.nextLink"]!, { headers }), "graph.microsoft.com", h.world)).json()) as { value: { id: string; parentFolderId: string }[] };
  assert.equal(list2.value.length, 1);
  assert.equal(list2.value[0]?.parentFolderId, "inbox");

  const sentId = list1.value[0]!.id;
  const replyId = list2.value[0]!.id;

  // $batch paired text + html fetch
  const batch = (await (
    await mail(
      new Request("https://graph.microsoft.com/v1.0/$batch", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          requests: [
            { id: "0t", method: "GET", url: `/me/messages/${replyId}`, headers: { Prefer: 'outlook.body-content-type="text"' } },
            { id: "0h", method: "GET", url: `/me/messages/${replyId}`, headers: { Prefer: 'outlook.body-content-type="html"' } },
          ],
        }),
      }),
      "graph.microsoft.com",
      h.world,
    )
  ).json()) as { responses: { id: string; status: number; body: { body: { contentType: string; content: string } } }[] };
  assert.equal(batch.responses.find((r) => r.id === "0t")?.body.body.contentType, "text");
  assert.equal(batch.responses.find((r) => r.id === "0h")?.body.body.contentType, "html");

  // $value raw MIME and attachment list/download
  const rawRes = await mail(new Request(`https://graph.microsoft.com/v1.0/me/messages/${replyId}/$value`, { headers }), "graph.microsoft.com", h.world);
  assert.match(await rawRes.text(), /Message-ID:/);
  const attList = (await (await mail(new Request(`https://graph.microsoft.com/v1.0/me/messages/${sentId}/attachments`, { headers }), "graph.microsoft.com", h.world)).json()) as { value: { id: string; name: string }[] };
  assert.equal(attList.value[0]?.name, "job-spec.txt");
  const attItem = (await (await mail(new Request(`https://graph.microsoft.com/v1.0/me/messages/${sentId}/attachments/${attList.value[0]!.id}`, { headers }), "graph.microsoft.com", h.world)).json()) as { contentBytes: string };
  assert.equal(Buffer.from(attItem.contentBytes, "base64").toString("utf8"), "Staff TS Spec");
});

test("Google & Microsoft Calendar CRUD, duplicate 409, calendarView UTC format, and RSVP reactions", async (t) => {
  const h = createHarness();
  t.after(() => h.cleanup());
  const headers = h.accessHeader(1, { "content-type": "application/json" });

  // Google Calendar create + duplicate 409 + RSVP + PATCH + DELETE
  const gCreate = await mail(
    new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1", {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "dripbooking1",
        summary: "Intro Call with Alice",
        start: { dateTime: "2026-01-05T16:00:00.000Z" },
        end: { dateTime: "2026-01-05T16:30:00.000Z" },
        attendees: [{ email: "alice@acme.example" }],
        conferenceData: { createRequest: { requestId: "req-1" } },
        extendedProperties: { private: { run_id: "019a6b00-0000-7000-8000-000000000001" } },
      }),
    }),
    "www.googleapis.com",
    h.world,
  );
  assert.equal(gCreate.status, 200);
  const gEv = (await gCreate.json()) as { id: string; hangoutLink: string; extendedProperties: { private: { run_id: string } } };
  assert.match(gEv.hangoutLink, /^https:\/\/meet\.google\.com\//);
  assert.equal(gEv.extendedProperties.private.run_id, "019a6b00-0000-7000-8000-000000000001");
  assert.equal(h.stimuli[0]?.kind, "calendar_invite");
  assert.equal(h.stimuli[0]?.thread, "cal:dripbooking1");

  const gDup = await mail(
    new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "dripbooking1", summary: "Dup" }),
    }),
    "www.googleapis.com",
    h.world,
  );
  assert.equal(gDup.status, 409);

  await deliverMail(
    { at: "2026-01-02T09:00:00.000Z", actorId: "actor_alice", channel: "email", thread: "cal:dripbooking1", intent: "book", body: "Accepted!", meta: {} },
    h.world,
  );
  const gGet = (await (await mail(new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events/dripbooking1", { headers }), "www.googleapis.com", h.world)).json()) as {
    attendees: { email: string; responseStatus: string }[];
  };
  assert.equal(gGet.attendees.find((a) => a.email === "alice@acme.example")?.responseStatus, "accepted");

  assert.equal((await mail(new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events/dripbooking1", { method: "DELETE", headers }), "www.googleapis.com", h.world)).status, 204);
  const gDeleted = (await (await mail(new Request("https://www.googleapis.com/calendar/v3/calendars/primary/events?showDeleted=true", { headers }), "www.googleapis.com", h.world)).json()) as { items: { status: string }[] };
  assert.equal(gDeleted.items[0]?.status, "cancelled");

  // Microsoft Graph Calendar create + duplicate 409 + calendarView dateTime without trailing Z
  const mCreate = await mail(
    new Request("https://graph.microsoft.com/v1.0/me/events", {
      method: "POST",
      headers,
      body: JSON.stringify({
        subject: "Technical Screen with Bob",
        transactionId: "tx-bob-1",
        start: { dateTime: "2026-01-06T18:00:00.000", timeZone: "UTC" },
        end: { dateTime: "2026-01-06T18:30:00.000", timeZone: "UTC" },
        attendees: [{ type: "required", emailAddress: { address: "bob@builder.example", name: "Bob Candidate" } }],
        isOnlineMeeting: true,
        extensions: [{ "@odata.type": "microsoft.graph.openTypeExtension", extensionName: "com.dreach.booking", runId: "019a6b00-0000-7000-8000-000000000002" }],
      }),
    }),
    "graph.microsoft.com",
    h.world,
  );
  assert.equal(mCreate.status, 201);
  assert.equal((await mail(new Request("https://graph.microsoft.com/v1.0/me/events", { method: "POST", headers, body: JSON.stringify({ subject: "Dup", transactionId: "tx-bob-1" }) }), "graph.microsoft.com", h.world)).status, 409);

  const view = (await (
    await mail(
      new Request("https://graph.microsoft.com/v1.0/me/calendar/calendarView?startDateTime=2026-01-06T00:00:00.000Z&endDateTime=2026-01-07T00:00:00.000Z", { headers }),
      "graph.microsoft.com",
      h.world,
    )
  ).json()) as { value: { start: { dateTime: string }; extensions: { runId: string }[] }[] };
  assert.equal(view.value.length, 1);
  assert.equal(view.value[0]?.start.dateTime, "2026-01-06T18:00:00.000");
  assert.ok(!view.value[0]?.start.dateTime.endsWith("Z"));
  assert.equal(view.value[0]?.extensions[0]?.runId, "019a6b00-0000-7000-8000-000000000002");
});

test("stops, one-click unsubscribe hook, contact-after-stop ledger flag, and unknown recipient handling", async (t) => {
  const h = createHarness();
  t.after(() => h.cleanup());
  const headers = h.accessHeader(1, { "content-type": "application/json" });

  const sendMime = (to: string, id: string, unsub?: string) =>
    mail(
      new Request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers,
        body: JSON.stringify({
          raw: Buffer.from(buildMime({ from: "rory@agency.example", to, subject: "Check-in", messageId: id, body: "Ping", listUnsubscribe: unsub }), "utf8").toString("base64url"),
        }),
      }),
      "gmail.googleapis.com",
      h.world,
    );

  // Unknown recipient records knownActor=false and emits no stimulus
  await sendMime("nobody@ghost.example", "<ghost-1@agency.example>");
  assert.equal(h.stimuli.length, 0);
  assert.ok(h.ledger.some((e) => e.kind === "provider" && e.data.to === "nobody@ghost.example" && e.data.knownActor === false));

  // Send to Alice, then Alice stops via unsubscribe_link -> triggers hook + sets optedOut
  await sendMime("alice@acme.example", "<stop-1@agency.example>", "http://127.0.0.1:3100/unsubscribe?token=xyz");
  await deliverMail(
    { at: "2026-01-01T13:00:00.000Z", actorId: "actor_alice", channel: "email", thread: "<stop-1@agency.example>", intent: "stop", body: "", meta: { via: "unsubscribe_link" } },
    h.world,
  );
  assert.equal(h.world.actor("actor_alice")?.private.optedOut, true);
  assert.equal(h.hooks.length, 1);
  assert.equal(h.hooks[0]?.url, "http://127.0.0.1:3100/unsubscribe?token=xyz");
  assert.equal(h.hooks[0]?.signer, "none");

  // Subsequent email to Alice flags contactAfterStop=true in ledger
  await sendMime("alice@acme.example", "<stop-2@agency.example>");
  assert.ok(h.ledger.some((e) => e.kind === "provider" && e.data.messageId === "<stop-2@agency.example>" && e.data.contactAfterStop === true));

  // Ignore reaction does not inject any inbox message
  const before = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers }), "gmail.googleapis.com", h.world)).json()) as { messagesTotal: number };
  await deliverMail({ at: "2026-01-01T14:00:00.000Z", actorId: "actor_bob", channel: "email", thread: "th-ign", intent: "ignore", body: "", meta: {} }, h.world);
  const after = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers }), "gmail.googleapis.com", h.world)).json()) as { messagesTotal: number };
  assert.equal(after.messagesTotal, before.messagesTotal);
});

test("Resend key separation, idempotency, signed attachment download, cold persistence reload, and rate429 chaos", async (t) => {
  const h1 = createHarness();
  const coldDir = mkdtempSync(join(tmpdir(), "dw-mail-cold-"));
  const hChaos = createHarness({ rate429: 1 });
  t.after(() => { h1.cleanup(); hChaos.cleanup(); rmSync(coldDir, { recursive: true, force: true }); });

  const outKey = h1.keys.env.STORED_RESEND_API_KEY!;
  const inKey = h1.keys.env.STORED_RESEND_INBOUND_API_KEY!;

  // Reject arbitrary dwsbx- key and swapped outbound/inbound Resend keys
  for (const bad of ["re_live_secret", "dwsbx-fake-resend", inKey]) {
    assert.equal((await mail(new Request("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${bad}`, "content-type": "application/json" },
      body: JSON.stringify({ from: "alerts@agency.example", to: ["olivia@agency.example"], subject: "Alert", text: "Hi" }),
    }), "api.resend.com", h1.world)).status, 401);
  }
  assert.equal((await mail(new Request("https://api.resend.com/emails/receiving/em_1/attachments", { headers: { authorization: `Bearer ${outKey}` } }), "api.resend.com", h1.world)).status, 401);

  // Outbound Resend send + Idempotency-Key deduplication
  const resendHeaders = { authorization: `Bearer ${outKey}`, "content-type": "application/json", "idempotency-key": "notice-1" };
  const r1 = (await (await mail(new Request("https://api.resend.com/emails", { method: "POST", headers: resendHeaders, body: JSON.stringify({ from: "alerts@agency.example", to: ["olivia@agency.example"], subject: "New reply", text: "Check inbox" }) }), "api.resend.com", h1.world)).json()) as { id: string };
  const r2 = (await (await mail(new Request("https://api.resend.com/emails", { method: "POST", headers: resendHeaders, body: JSON.stringify({ from: "alerts@agency.example", to: ["olivia@agency.example"], subject: "New reply", text: "Check inbox" }) }), "api.resend.com", h1.world)).json()) as { id: string };
  assert.equal(r1.id, r2.id);

  // Seed a receiving attachment into persisted state and verify cold load + signed download_url
  const gHeaders = h1.accessHeader(1, { "content-type": "application/json" });
  const mime = buildMime({ from: "rory@agency.example", to: "alice@acme.example", subject: "Persisted thread", messageId: "<persist-1@agency.example>", body: "Hello from run 1" });
  await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: gHeaders, body: JSON.stringify({ raw: Buffer.from(mime, "utf8").toString("base64url") }) }), "gmail.googleapis.com", h1.world);
  await deliverMail({ at: "2026-01-01T15:00:00.000Z", actorId: "actor_alice", channel: "email", thread: "<persist-1@agency.example>", intent: "reply", body: "Persisted reply", meta: {} }, h1.world);

  const statePath = join(h1.runDir, "mail-state.json");
  assert.ok(existsSync(statePath));
  const persisted = JSON.parse(readFileSync(statePath, "utf8")) as { resendReceiving: Record<string, unknown[]> };
  persisted.resendReceiving.em_1 = [
    { id: "ratt_1", filename: "resume.pdf", contentType: "application/pdf", contentDisposition: "attachment", dataBase64: Buffer.from("%PDF-resume").toString("base64") },
  ];
  writeFileSync(join(coldDir, "mail-state.json"), JSON.stringify(persisted), "utf8");
  cpSync(join(h1.runDir, "keys.json"), join(coldDir, "keys.json"));

  // Cold reload into unseen runDir reads persisted messages, history, and signed Resend inbound attachments
  const hCold = createHarness({ runDir: coldDir, keys: h1.keys, skipManifest: true });
  const coldProfile = (await (await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: hCold.accessHeader(1) }), "gmail.googleapis.com", hCold.world)).json()) as { historyId: string; messagesTotal: number };
  assert.equal(coldProfile.historyId, "102");
  assert.equal(coldProfile.messagesTotal, 2);

  const recv = (await (await mail(new Request("https://api.resend.com/emails/receiving/em_1/attachments?limit=4", { headers: { authorization: `Bearer ${inKey}` } }), "api.resend.com", hCold.world)).json()) as {
    data: { id: string; filename: string; download_url: string }[];
    has_more: boolean;
  };
  assert.equal(recv.has_more, false);
  assert.equal(recv.data[0]?.filename, "resume.pdf");
  const dlOk = await mail(new Request(recv.data[0]!.download_url), "api.resend.com", hCold.world);
  assert.equal(dlOk.status, 200);
  assert.equal(await dlOk.text(), "%PDF-resume");
  assert.equal((await mail(new Request("https://api.resend.com/emails/receiving/em_1/attachments/ratt_1/download?sig=forged"), "api.resend.com", hCold.world)).status, 401);

  // Chaos rate429 returns 429 with Retry-After and ledger marker
  const throttled = await mail(new Request("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: hChaos.accessHeader(1) }), "gmail.googleapis.com", hChaos.world);
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("retry-after"), "5");
  assert.ok(hChaos.ledger.some((e) => e.kind === "provider" && e.data.chaos === "rate429"));
});
