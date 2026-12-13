import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mailboxToken } from "../../boot/seed.ts";
import type { Deliver, IsoMoment, Meta, Provider, Reaction, SandboxKeys, WorldPorts } from "../../contract.ts";

const GOOGLE_SCOPES =
  "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly " +
  "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events";
const MICROSOFT_SCOPES = "openid profile email offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite";
const BOOKING_EXT_PREFIX = "Microsoft.OutlookServices.OpenTypeExtension.";
const TOKEN_TTL_S = 3600;
const STATE_FILE = "mail-state.json";

type MailProviderKind = "gmail" | "outlook";
interface HeaderPair { name: string; value: string }
interface StoredAttachment { id: string; name: string; type: string; dataBase64: string; inline: boolean; contentId: string | null }
interface HistoryRecord { id: number; messageId: string; threadId: string; labelIds: string[] }
interface CalendarAttendee { email: string; name: string | null; self: boolean; resource: boolean; responseStatus: string }
interface StoredMessage {
  id: string; threadId: string; direction: "sent" | "received"; at: IsoMoment; internalDateMs: number;
  from: string; fromName: string | null; to: string[]; cc: string[]; bcc: string[]; subject: string;
  messageId: string; inReplyTo: string | null; references: string[]; text: string; html: string | null;
  listUnsubscribe: string | null; extraHeaders: HeaderPair[]; attachments: StoredAttachment[]; rawMime: string | null;
}
interface StoredCalendarEvent {
  id: string; calendarId: string; iCalUid: string; status: "confirmed" | "cancelled"; summary: string;
  description: string | null; startIso: IsoMoment; endIso: IsoMoment; allDay: boolean; attendees: CalendarAttendee[];
  meetingLink: string | null; location: string | null; runId: string | null; transactionId: string | null;
  extensions: { id: string; extensionName?: string; runId?: string }[];
}
interface MailboxState {
  email: string; provider: MailProviderKind; historyId: number;
  messages: StoredMessage[]; history: HistoryRecord[]; events: StoredCalendarEvent[];
}
interface ThreadRef {
  provider: MailProviderKind; mailbox: string; threadId: string; subject: string;
  lastMessageId: string; references: string[]; listUnsubscribe: string | null;
}
interface TokenRecord { mailbox: string; provider: MailProviderKind; refreshToken: string; expiresAtMs: number }
interface ResendSentRecord {
  id: string; at: IsoMoment; from: string; to: string[]; subject: string;
  text: string | null; html: string | null; idempotencyKey: string | null;
}
interface ResendInboundAttachment { id: string; filename: string; contentType: string; contentDisposition: string; dataBase64: string }
interface MailStore {
  seq: number; requestSeq: number; saveSeq: number;
  mailboxes: Record<string, MailboxState>; threads: Record<string, ThreadRef>;
  tokens: Record<string, TokenRecord>; optedOut: string[];
  resendSent: ResendSentRecord[]; resendReceiving: Record<string, ResendInboundAttachment[]>;
}
interface MailContext { store: MailStore; world: WorldPorts; mailbox: string }
interface RunCredentials {
  env: Record<string, string>;
  access: Map<string, string>;
  refresh: Map<string, string>;
}
interface ParsedMime {
  from: string | null; fromName: string | null; to: string[]; cc: string[]; bcc: string[]; subject: string;
  messageId: string | null; inReplyTo: string | null; references: string[]; listUnsubscribe: string | null;
  text: string; html: string | null; attachments: StoredAttachment[]; extraHeaders: HeaderPair[];
}

const stores = new Map<string, MailStore>();

const emptyStore = (): MailStore => ({
  seq: 0, requestSeq: 0, saveSeq: 0, mailboxes: {}, threads: {}, tokens: {}, optedOut: [], resendSent: [], resendReceiving: {},
});

function loadStore(runDir: string): MailStore {
  const cached = stores.get(runDir);
  if (cached !== undefined) return cached;
  const file = join(runDir, STATE_FILE);
  let loaded = emptyStore();
  if (existsSync(file)) {
    try {
      loaded = { ...emptyStore(), ...(JSON.parse(readFileSync(file, "utf8")) as Partial<MailStore>) };
    } catch {
      loaded = emptyStore();
    }
  }
  stores.set(runDir, loaded);
  return loaded;
}

function saveStore(runDir: string, store: MailStore): void {
  mkdirSync(runDir, { recursive: true });
  store.saveSeq += 1;
  const file = join(runDir, STATE_FILE);
  const tmp = join(runDir, `${STATE_FILE}.${process.pid}.${store.saveSeq}.tmp`);
  writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  renameSync(tmp, file);
}

const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();
const nextId = (store: MailStore, prefix: string): string => `${prefix}_${++store.seq}`;

function deterministicHex(world: WorldPorts, key: (string | number)[], words = 4): string {
  const rng = world.random(world.config.seed, "mail", ...key);
  let out = "";
  for (let i = 0; i < words; i += 1) out += Math.floor(rng() * 0x100000000).toString(16).padStart(8, "0");
  return out;
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Per-run manifest (<runDir>/keys.json) is the sole source of accepted credentials.
// Seeded teammate tokens are bound 1:1 via boot/seed.ts mailboxToken(); missing manifest fails closed.
function readRunCredentials(world: WorldPorts): RunCredentials | null {
  const file = join(world.config.runDir, "keys.json");
  if (!existsSync(file)) return null;
  let parsed: Partial<SandboxKeys>;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<SandboxKeys>;
  } catch {
    return null;
  }
  const teammates = world.scenario.agency.teammates;
  if (!Array.isArray(parsed.teammateKeys) || parsed.teammateKeys.length !== teammates.length) return null;
  const env: Record<string, string> = {};
  if (parsed.env && typeof parsed.env === "object") {
    for (const [k, v] of Object.entries(parsed.env)) {
      if (typeof v === "string") env[k] = v;
    }
  }
  const access = new Map<string, string>();
  const refresh = new Map<string, string>();
  const seenEmails = new Set<string>();
  const seenKeys = new Set<string>();
  for (let idx = 0; idx < teammates.length; idx += 1) {
    const key = parsed.teammateKeys[idx];
    const member = teammates[idx];
    if (typeof key !== "string" || key === "" || seenKeys.has(key) || member === undefined) return null;
    seenKeys.add(key);
    const email = normalizeEmail(member.email);
    if (seenEmails.has(email)) return null;
    seenEmails.add(email);
    access.set(mailboxToken(key, "access"), email);
    refresh.set(mailboxToken(key, "refresh"), email);
  }
  return { env, access, refresh };
}

function ensureMailbox(store: MailStore, email: string, provider: MailProviderKind = "gmail"): MailboxState {
  const normalized = normalizeEmail(email);
  return (store.mailboxes[normalized] ??= { email: normalized, provider, historyId: 100, messages: [], history: [], events: [] });
}

function defaultMailbox(world: WorldPorts): string {
  const teammates = world.scenario.agency.teammates;
  return normalizeEmail((teammates.find((m) => m.role === "recruiter") ?? teammates[0]).email);
}

const jsonResponse = (body: unknown, status = 200, headers?: Record<string, string>): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

async function readJson<T>(asked: Request): Promise<T | null> {
  try {
    return (await asked.json()) as T;
  } catch {
    return null;
  }
}

const googleError = (status: number, message: string, reason: string, headers?: Record<string, string>): Response =>
  jsonResponse({ error: { code: status, message, errors: [{ reason, message }] } }, status, headers);

const graphError = (status: number, code: string, message: string, headers?: Record<string, string>): Response =>
  jsonResponse({ error: { code, message } }, status, headers);

const bearerOf = (asked: Request): string | null =>
  /^Bearer\s+(\S+)$/i.exec((asked.headers.get("authorization") ?? "").trim())?.[1] ?? null;

function validateOAuthBearer(asked: Request, provider: MailProviderKind, store: MailStore, world: WorldPorts): { mailbox: string } | Response {
  const deny = () =>
    provider === "gmail"
      ? googleError(401, "Invalid Credentials", "authError")
      : graphError(401, "InvalidAuthenticationToken", "Access token is missing or invalid.");
  const token = bearerOf(asked);
  const creds = readRunCredentials(world);
  if (token === null || creds === null) return deny();
  const issued = store.tokens[token];
  if (issued !== undefined) {
    const valid =
      issued.provider === provider &&
      world.now().getTime() < issued.expiresAtMs &&
      creds.refresh.get(issued.refreshToken) === issued.mailbox;
    return valid ? { mailbox: issued.mailbox } : deny();
  }
  const seeded = creds.access.get(token);
  return seeded !== undefined ? { mailbox: seeded } : deny();
}

function validateResendKey(asked: Request, creds: RunCredentials | null, inbound: boolean): string | null {
  const token = bearerOf(asked);
  if (token === null || creds === null) return null;
  const expected = creds.env[inbound ? "STORED_RESEND_INBOUND_API_KEY" : "STORED_RESEND_API_KEY"];
  return expected && token === expected ? expected : null;
}

const resendSig = (key: string, emailId: string, attId: string): string =>
  createHmac("sha256", key).update(`${emailId}:${attId}`).digest("hex").slice(0, 32);

function checkRateChaos(host: string, provider: "google" | "graph" | "resend", store: MailStore, world: WorldPorts): Response | null {
  if (world.scenario.chaos.rate429 <= 0) return null;
  if (world.random(world.config.seed, "mail", "chaos", host, store.requestSeq)() >= world.scenario.chaos.rate429) return null;
  world.ledger({ kind: "provider", data: { provider, host, status: 429, chaos: "rate429" } });
  const headers = { "retry-after": "5" };
  if (provider === "google") return googleError(429, "Rate Limit Exceeded", "rateLimitExceeded", headers);
  if (provider === "graph") return graphError(429, "ApplicationThrottled", "Too many requests", headers);
  return jsonResponse({ statusCode: 429, name: "rate_limit_exceeded", message: "Too many requests" }, 429, headers);
}

function paginateGraph<T>(items: readonly T[], url: URL, path: string, defaultTop: number): { slice: T[]; nextLink?: string } {
  const top = Math.min(Math.max(Number(url.searchParams.get("$top") ?? defaultTop) || defaultTop, 1), 500);
  const skip = Math.max(Number(url.searchParams.get("$skip") ?? 0) || 0, 0);
  const slice = items.slice(skip, skip + top);
  if (skip + slice.length >= items.length) return { slice };
  const nextUrl = new URL(`https://graph.microsoft.com${path}`);
  url.searchParams.forEach((v, k) => nextUrl.searchParams.set(k, v));
  nextUrl.searchParams.set("$skip", String(skip + slice.length));
  return { slice, nextLink: nextUrl.toString() };
}

// --- MIME & Headers ---

function decodeHeaderWords(value: string): string {
  return value.replace(
    /=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=(?:\s+(?==\?[^?\s]+\?[bq]\?[^?\s]*\?=))?/gi,
    (full, charset: string, enc: string, text: string) => {
      const bytes =
        enc.toLowerCase() === "b"
          ? Buffer.from(text, "base64")
          : Buffer.from(
              text.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
              "latin1",
            );
      try {
        return new TextDecoder(charset).decode(bytes);
      } catch {
        return full;
      }
    },
  );
}

function extractAddresses(raw: string | null): string[] {
  if (!raw?.trim()) return [];
  const found: string[] = [];
  for (const part of raw.split(",")) {
    const addr = normalizeEmail((/<([^<>]+)>/.exec(part)?.[1] ?? part).replace(/^["']|["']$/g, ""));
    if (addr.includes("@") && !found.includes(addr)) found.push(addr);
  }
  return found;
}

function extractDisplayName(raw: string | null): string | null {
  const match = raw ? /^(.*)<[^<>]+>\s*$/.exec(raw.trim()) : null;
  if (!match) return null;
  const decoded = decodeHeaderWords(match[1].trim()).replace(/^"(.*)"$/, "$1").replace(/\\(["\\])/g, "$1").trim();
  return decoded || null;
}

function parseHeaders(headText: string): HeaderPair[] {
  const headers: HeaderPair[] = [];
  for (const line of headText.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }
  return headers;
}

const headerValue = (headers: readonly HeaderPair[], name: string): string | null =>
  headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;

function decodeTransferBody(body: string, encoding: string): Buffer {
  const enc = encoding.trim().toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64");
  if (enc === "quoted-printable") {
    return Buffer.from(
      body.replace(/=\r?\n/g, "").replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
      "latin1",
    );
  }
  return Buffer.from(body, "utf8");
}

function paramInHeader(value: string, name: string): string | null {
  const match = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`, "i").exec(value);
  return match?.[1] ?? match?.[2] ?? null;
}

function collectMimeParts(
  rawPart: string,
  out: { text: string | null; html: string | null; attachments: StoredAttachment[] },
  store: MailStore,
): void {
  const sep = /\r?\n\r?\n/.exec(rawPart);
  const headers = parseHeaders(sep ? rawPart.slice(0, sep.index) : rawPart);
  const body = sep ? rawPart.slice(sep.index + sep[0].length) : "";
  const ct = headerValue(headers, "content-type") ?? "text/plain; charset=UTF-8";
  const mimeType = ct.split(";")[0]?.trim().toLowerCase() ?? "text/plain";
  const disposition = headerValue(headers, "content-disposition") ?? "";
  if (mimeType.startsWith("multipart/")) {
    const boundary = paramInHeader(ct, "boundary");
    if (!boundary) return;
    for (const chunk of body.split(`--${boundary}`).slice(1)) {
      if (chunk.startsWith("--")) break;
      collectMimeParts(chunk.replace(/^\r?\n/, "").replace(/\r?\n$/, ""), out, store);
    }
    return;
  }
  const bytes = decodeTransferBody(body, headerValue(headers, "content-transfer-encoding") ?? "");
  const extName = /;\s*filename\*\s*=\s*(?:[^']*'[^']*')([^;\s]+)/i.exec(disposition)?.[1];
  const filename = extName ? decodeSafe(extName) : (paramInHeader(disposition, "filename") ?? paramInHeader(ct, "name"));
  if (filename !== null || /^attachment\b/i.test(disposition)) {
    out.attachments.push({
      id: nextId(store, "att"), name: filename ?? "attachment.bin", type: mimeType, dataBase64: bytes.toString("base64"),
      inline: /^inline\b/i.test(disposition), contentId: headerValue(headers, "content-id")?.replace(/^<|>$/g, "") ?? null,
    });
    return;
  }
  if (mimeType === "text/plain" && out.text === null) out.text = bytes.toString("utf8");
  else if (mimeType === "text/html" && out.html === null) out.html = bytes.toString("utf8");
}

const STANDARD_HEADERS = new Set([
  "from", "to", "cc", "bcc", "subject", "date", "message-id", "in-reply-to",
  "references", "mime-version", "content-type", "content-transfer-encoding",
]);

function parseMime(rawMime: string, store: MailStore): ParsedMime {
  const sep = /\r?\n\r?\n/.exec(rawMime);
  const headers = parseHeaders(sep ? rawMime.slice(0, sep.index) : rawMime);
  const collected = { text: null as string | null, html: null as string | null, attachments: [] as StoredAttachment[] };
  collectMimeParts(rawMime, collected, store);
  const fromRaw = headerValue(headers, "from");
  return {
    from: extractAddresses(fromRaw)[0] ?? null,
    fromName: extractDisplayName(fromRaw),
    to: extractAddresses(headerValue(headers, "to")),
    cc: extractAddresses(headerValue(headers, "cc")),
    bcc: extractAddresses(headerValue(headers, "bcc")),
    subject: decodeHeaderWords(headerValue(headers, "subject") ?? ""),
    messageId: headerValue(headers, "message-id")?.match(/<[^<>\s]+>/)?.[0] ?? null,
    inReplyTo: headerValue(headers, "in-reply-to")?.match(/<[^<>\s]+>/)?.[0] ?? null,
    references: [...((headerValue(headers, "references") ?? "").match(/<[^<>\s]+>/g) ?? [])],
    listUnsubscribe: /<(https?:\/\/[^<>\s]+)>/i.exec(headerValue(headers, "list-unsubscribe") ?? "")?.[1] ?? null,
    text: collected.text ?? "",
    html: collected.html,
    attachments: collected.attachments,
    extraHeaders: headers.filter((h) => !STANDARD_HEADERS.has(h.name.toLowerCase())),
  };
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");

const formatFromLine = (email: string, name: string | null): string =>
  name ? `"${name.replace(/(["\\])/g, "\\$1")}" <${email}>` : email;

function composeRawMime(msg: StoredMessage): string {
  if (msg.rawMime !== null) return msg.rawMime;
  return [
    `From: ${formatFromLine(msg.from, msg.fromName)}`,
    `To: ${msg.to.join(", ")}`,
    ...(msg.cc.length > 0 ? [`Cc: ${msg.cc.join(", ")}`] : []),
    `Subject: ${msg.subject}`,
    `Date: ${new Date(msg.internalDateMs).toUTCString()}`,
    `Message-ID: ${msg.messageId}`,
    ...(msg.inReplyTo ? [`In-Reply-To: ${msg.inReplyTo}`] : []),
    ...(msg.references.length > 0 ? [`References: ${msg.references.join(" ")}`] : []),
    ...msg.extraHeaders.map((h) => `${h.name}: ${h.value}`),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    msg.text,
  ].join("\r\n");
}

function messageHeaders(msg: StoredMessage, provider: MailProviderKind): HeaderPair[] {
  const domain = msg.from.split("@")[1] ?? "example.com";
  const headers: HeaderPair[] = [
    { name: "From", value: formatFromLine(msg.from, msg.fromName) },
    { name: "To", value: msg.to.join(", ") },
    ...(msg.cc.length > 0 ? [{ name: "Cc", value: msg.cc.join(", ") }] : []),
    { name: "Subject", value: msg.subject },
    { name: "Date", value: new Date(msg.internalDateMs).toUTCString() },
    { name: "Message-ID", value: msg.messageId },
    ...(msg.inReplyTo ? [{ name: "In-Reply-To", value: msg.inReplyTo }] : []),
    ...(msg.references.length > 0 ? [{ name: "References", value: msg.references.join(" ") }] : []),
  ];
  if (msg.direction === "received") {
    headers.push({
      name: "Authentication-Results",
      value:
        provider === "gmail"
          ? `mx.google.com; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}`
          : `spf=pass; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}; compauth=pass`,
    });
  }
  for (const extra of msg.extraHeaders) {
    if (!headers.some((h) => h.name.toLowerCase() === extra.name.toLowerCase())) headers.push(extra);
  }
  return headers;
}

// --- Core State Mutations ---

function appendMessage(box: MailboxState, msg: StoredMessage): void {
  box.messages.push(msg);
  box.historyId += 1;
  box.history.push({ id: box.historyId, messageId: msg.id, threadId: msg.threadId, labelIds: msg.direction === "sent" ? ["SENT"] : ["INBOX", "UNREAD"] });
}

function findThreadByRefs(store: MailStore, inReplyTo: string | null, refs: readonly string[]): { key: string; ref: ThreadRef } | null {
  const ids = new Set([...(inReplyTo ? [inReplyTo] : []), ...refs]);
  if (ids.size === 0) return null;
  for (const [key, ref] of Object.entries(store.threads)) {
    if (ids.has(key) || ids.has(ref.lastMessageId) || ref.references.some((r) => ids.has(r))) return { key, ref };
  }
  return null;
}

function recordOutbound(
  ctx: MailContext,
  provider: MailProviderKind,
  parsed: ParsedMime,
  rawMime: string,
  requestedThreadId: string | null,
): StoredMessage {
  const { store, world, mailbox } = ctx;
  const box = ensureMailbox(store, mailbox, provider);
  box.provider = provider;
  const now = world.now();
  const at = now.toISOString();
  const id = nextId(store, provider === "gmail" ? "gm" : "ms");
  const messageId = parsed.messageId ?? `<${id}@${mailbox.split("@")[1] ?? "dripworld.example"}>`;
  const existing = findThreadByRefs(store, parsed.inReplyTo, parsed.references);
  const threadId = requestedThreadId ?? existing?.ref.threadId ?? nextId(store, "th");
  const threadKey = existing?.key ?? messageId;
  const msg: StoredMessage = {
    id, threadId, direction: "sent", at, internalDateMs: now.getTime(), from: mailbox, fromName: parsed.fromName,
    to: parsed.to, cc: parsed.cc, bcc: parsed.bcc, subject: parsed.subject, messageId, inReplyTo: parsed.inReplyTo,
    references: parsed.references, text: parsed.text, html: parsed.html, listUnsubscribe: parsed.listUnsubscribe,
    extraHeaders: parsed.extraHeaders, attachments: parsed.attachments, rawMime,
  };
  appendMessage(box, msg);
  store.threads[threadKey] = {
    provider, mailbox, threadId, subject: parsed.subject || existing?.ref.subject || "", lastMessageId: messageId,
    references: [...new Set([...(existing?.ref.references ?? []), ...parsed.references, messageId])],
    listUnsubscribe: parsed.listUnsubscribe ?? existing?.ref.listUnsubscribe ?? null,
  };

  for (const recipient of new Set([...parsed.to, ...parsed.cc, ...parsed.bcc])) {
    const actor = world.actorByAddress(recipient);
    const optedOut = (actor?.private.optedOut ?? false) || store.optedOut.includes(recipient);
    world.ledger({
      kind: "provider",
      data: {
        provider, action: "send", mailbox, from: mailbox, to: recipient, subject: parsed.subject, messageId, threadId,
        knownActor: actor !== undefined, actorId: actor?.id ?? null, optedOut, ...(optedOut ? { contactAfterStop: true } : {}),
      },
    });
    if (actor !== undefined) {
      const meta: Meta = {
        provider, mailbox, from: mailbox, to: recipient, subject: parsed.subject, messageId, threadId,
        ...(parsed.inReplyTo !== null ? { inReplyTo: parsed.inReplyTo } : {}),
        ...(parsed.listUnsubscribe !== null ? { listUnsubscribe: parsed.listUnsubscribe } : {}),
      };
      world.stimulus({ at, actorId: actor.id, channel: "email", kind: "email", thread: threadKey, body: parsed.text, meta });
    } else if (recipient !== mailbox && world.scenario.agency.teammates.some((t) => normalizeEmail(t.email) === recipient)) {
      const peerBox = ensureMailbox(store, recipient, store.mailboxes[recipient]?.provider ?? provider);
      appendMessage(peerBox, { ...msg, id: nextId(store, "in"), direction: "received", bcc: [] });
    }
  }
  saveStore(world.config.runDir, store);
  return msg;
}

function notifyCalendarInvite(ctx: MailContext, provider: "google_calendar" | "microsoft_calendar", ev: StoredCalendarEvent): void {
  const { store, world, mailbox } = ctx;
  const at = world.now().toISOString();
  world.ledger({
    kind: "provider",
    data: { provider, action: "create_event", mailbox, eventId: ev.id, summary: ev.summary, start: ev.startIso, end: ev.endIso, attendees: ev.attendees.map((a) => a.email) },
  });
  store.threads[`cal:${ev.id}`] = {
    provider: provider === "google_calendar" ? "gmail" : "outlook",
    mailbox, threadId: `cal:${ev.id}`, subject: ev.summary, lastMessageId: `<${ev.iCalUid}>`, references: [`<${ev.iCalUid}>`], listUnsubscribe: null,
  };
  for (const attendee of ev.attendees) {
    if (attendee.self) continue;
    const actor = world.actorByAddress(attendee.email);
    if (actor === undefined) continue;
    world.stimulus({
      at, actorId: actor.id, channel: "email", kind: "calendar_invite", thread: `cal:${ev.id}`,
      body: `Calendar invite: ${ev.summary} (${ev.startIso} to ${ev.endIso})`,
      meta: { provider, mailbox, eventId: ev.id, summary: ev.summary, start: ev.startIso, end: ev.endIso },
    });
  }
}

// --- Formatters ---

function formatGmailMessage(msg: StoredMessage, format: string, metadataHeaders: readonly string[]): Record<string, unknown> {
  const labelIds = msg.direction === "sent" ? ["SENT"] : ["INBOX", "UNREAD"];
  const base = { id: msg.id, threadId: msg.threadId, labelIds, snippet: msg.text.slice(0, 140), internalDate: String(msg.internalDateMs) };
  const allHeaders = messageHeaders(msg, "gmail");
  if (format === "metadata") {
    const wanted = new Set(metadataHeaders.map((h) => h.toLowerCase()));
    const headers = wanted.size > 0 ? allHeaders.filter((h) => wanted.has(h.name.toLowerCase())) : allHeaders;
    return { ...base, payload: { mimeType: "text/plain", headers } };
  }
  const plainBytes = Buffer.from(msg.text, "utf8");
  const textBody = { size: plainBytes.byteLength, data: plainBytes.toString("base64url") };
  if (msg.html === null && msg.attachments.length === 0) {
    return { ...base, payload: { partId: "", mimeType: "text/plain", filename: "", headers: allHeaders, body: textBody } };
  }
  const parts: Record<string, unknown>[] = [
    { partId: "0", mimeType: "text/plain", filename: "", headers: [{ name: "Content-Type", value: "text/plain; charset=UTF-8" }], body: textBody },
  ];
  if (msg.html !== null) {
    const htmlBytes = Buffer.from(msg.html, "utf8");
    parts.push({ partId: "1", mimeType: "text/html", filename: "", headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }], body: { size: htmlBytes.byteLength, data: htmlBytes.toString("base64url") } });
  }
  for (const [idx, att] of msg.attachments.entries()) {
    parts.push({
      partId: String(idx + 2), mimeType: att.type, filename: att.name,
      headers: [
        { name: "Content-Type", value: att.type },
        { name: "Content-Disposition", value: `${att.inline ? "inline" : "attachment"}; filename="${att.name}"` },
        ...(att.contentId ? [{ name: "Content-ID", value: `<${att.contentId}>` }] : []),
      ],
      body: { attachmentId: att.id, size: Buffer.from(att.dataBase64, "base64").byteLength },
    });
  }
  return { ...base, payload: { partId: "", mimeType: "multipart/mixed", filename: "", headers: allHeaders, body: { size: 0 }, parts } };
}

function formatGraphMessage(msg: StoredMessage, wantHtml: boolean): Record<string, unknown> {
  return {
    id: msg.id, receivedDateTime: msg.at, isDraft: false, parentFolderId: msg.direction === "sent" ? "sentitems" : "inbox",
    from: { emailAddress: { address: msg.from, ...(msg.fromName ? { name: msg.fromName } : {}) } },
    toRecipients: msg.to.map((address) => ({ emailAddress: { address } })),
    ccRecipients: msg.cc.map((address) => ({ emailAddress: { address } })),
    subject: msg.subject,
    body: wantHtml ? { contentType: "html", content: msg.html ?? `<p>${escapeHtml(msg.text)}</p>` } : { contentType: "text", content: msg.text },
    bodyPreview: msg.text.slice(0, 255),
    internetMessageId: msg.messageId,
    internetMessageHeaders: messageHeaders(msg, "outlook"),
    hasAttachments: msg.attachments.length > 0,
  };
}

function formatGoogleEvent(ev: StoredCalendarEvent, mailbox: string): Record<string, unknown> {
  return {
    id: ev.id, iCalUID: ev.iCalUid, status: ev.status, transparency: "opaque", summary: ev.summary,
    ...(ev.description !== null ? { description: ev.description } : {}),
    ...(ev.location !== null ? { location: ev.location } : {}),
    start: ev.allDay ? { date: ev.startIso.slice(0, 10) } : { dateTime: ev.startIso },
    end: ev.allDay ? { date: ev.endIso.slice(0, 10) } : { dateTime: ev.endIso },
    organizer: { email: mailbox, self: true },
    attendees: ev.attendees.map(({ email, self, resource, responseStatus }) => ({ email, self, resource, responseStatus })),
    ...(ev.meetingLink !== null ? { hangoutLink: ev.meetingLink, conferenceData: { entryPoints: [{ entryPointType: "video", uri: ev.meetingLink }] } } : {}),
    ...(ev.runId !== null ? { extendedProperties: { private: { run_id: ev.runId } } } : {}),
  };
}

function formatGraphEvent(ev: StoredCalendarEvent): Record<string, unknown> {
  return {
    id: ev.id, iCalUId: ev.iCalUid, subject: ev.summary,
    start: { dateTime: ev.startIso.replace(/Z$/, ""), timeZone: "UTC" },
    end: { dateTime: ev.endIso.replace(/Z$/, ""), timeZone: "UTC" },
    isAllDay: ev.allDay, isCancelled: ev.status === "cancelled", isOrganizer: true,
    responseStatus: { response: "organizer" }, showAs: "busy",
    attendees: ev.attendees.map((a) => ({
      type: a.resource ? "resource" : "required",
      status: { response: a.responseStatus },
      emailAddress: { address: a.email, ...(a.name ? { name: a.name } : {}) },
    })),
    ...(ev.meetingLink !== null ? { onlineMeeting: { joinUrl: ev.meetingLink } } : {}),
    ...(ev.location !== null ? { location: { displayName: ev.location } } : {}),
    ...(ev.transactionId !== null ? { transactionId: ev.transactionId } : {}),
    ...(ev.extensions.length > 0 ? { extensions: ev.extensions } : {}),
  };
}

function parseIsoOrDate(when: { dateTime?: string; date?: string } | undefined, fallback: IsoMoment): IsoMoment {
  if (when?.dateTime !== undefined) {
    const ms = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(when.dateTime) ? when.dateTime : `${when.dateTime}Z`);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  if (when?.date !== undefined) {
    const ms = Date.parse(`${when.date}T00:00:00.000Z`);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return fallback;
}

function overlapsWindow(ev: StoredCalendarEvent, startIso: string | null, endIso: string | null): boolean {
  const evStart = Date.parse(ev.startIso);
  const evEnd = Date.parse(ev.endIso);
  if (startIso !== null) {
    const minMs = Date.parse(startIso);
    if (!Number.isNaN(minMs) && (evEnd === evStart ? evStart < minMs : evEnd <= minMs)) return false;
  }
  if (endIso !== null) {
    const maxMs = Date.parse(endIso);
    if (!Number.isNaN(maxMs) && evStart >= maxMs) return false;
  }
  return true;
}

// --- OAuth Token Refresh ---

async function handleOAuthToken(asked: Request, provider: MailProviderKind, store: MailStore, world: WorldPorts): Promise<Response> {
  if (asked.method !== "POST") return jsonResponse({ error: "invalid_request" }, 405);
  const params = new URLSearchParams(await asked.text());
  if (params.get("grant_type") !== "refresh_token") return jsonResponse({ error: "unsupported_grant_type" }, 400);
  const creds = readRunCredentials(world);
  if (creds === null) return jsonResponse({ error: "invalid_grant" }, 400);

  const clientId = params.get("client_id") ?? "";
  const clientSecret = params.get("client_secret") ?? "";
  const idKey = provider === "gmail" ? "GOOGLE_CLIENT_ID" : "MICROSOFT_CLIENT_ID";
  const secretKey = provider === "gmail" ? "GOOGLE_CLIENT_SECRET" : "MICROSOFT_CLIENT_SECRET";
  const hasConfiguredClient = creds.env[idKey] !== undefined || creds.env[secretKey] !== undefined;
  const validClient = hasConfiguredClient
    ? clientId === creds.env[idKey] && clientSecret === creds.env[secretKey]
    : clientId.trim() !== "" && clientSecret.trim() !== "";
  if (!validClient) return jsonResponse({ error: "invalid_client", error_description: "Invalid OAuth client." }, 400);

  const given = params.get("refresh_token") ?? "";
  const mailbox = creds.refresh.get(given);
  if (mailbox === undefined) return jsonResponse({ error: "invalid_grant" }, 400);

  ensureMailbox(store, mailbox, provider);
  store.seq += 1;
  const accessToken = `dwsbx-${provider}-acc-${deterministicHex(world, ["access", provider, mailbox, store.seq])}`;
  const scope = provider === "gmail" ? GOOGLE_SCOPES : MICROSOFT_SCOPES;
  store.tokens[accessToken] = { mailbox, provider, refreshToken: given, expiresAtMs: world.now().getTime() + TOKEN_TTL_S * 1000 };
  saveStore(world.config.runDir, store);
  world.ledger({ kind: "provider", data: { provider: `${provider}_oauth`, action: "token", grantType: "refresh_token", mailbox } });
  return jsonResponse({ access_token: accessToken, refresh_token: given, expires_in: TOKEN_TTL_S, token_type: "Bearer", scope });
}

// --- Gmail API ---

function filterGmailMessages(messages: readonly StoredMessage[], query: string, labelFilter: string | null): StoredMessage[] {
  const afterSec = /\bafter:(\d+)\b/i.exec(query)?.[1];
  const beforeSec = /\bbefore:(\d+)\b/i.exec(query)?.[1];
  const fromFilter = /\bfrom:([^\s]+)/i.exec(query)?.[1]?.toLowerCase();
  const toFilter = /\bto:([^\s]+)/i.exec(query)?.[1]?.toLowerCase();
  const inInbox = /\bin:inbox\b/i.test(query);
  const inSent = /\bin:sent\b/i.test(query);
  return messages.filter((msg) => {
    if (afterSec !== undefined && msg.internalDateMs < Number(afterSec) * 1000) return false;
    if (beforeSec !== undefined && msg.internalDateMs >= Number(beforeSec) * 1000) return false;
    if (fromFilter !== undefined && !msg.from.toLowerCase().includes(fromFilter)) return false;
    if (toFilter !== undefined && !msg.to.some((addr) => addr.toLowerCase().includes(toFilter))) return false;
    if ((inInbox || labelFilter === "INBOX") && msg.direction !== "received") return false;
    if ((inSent || labelFilter === "SENT") && msg.direction !== "sent") return false;
    return true;
  });
}

async function handleGmail(asked: Request, url: URL, ctx: MailContext): Promise<Response> {
  const { store, mailbox } = ctx;
  const box = ensureMailbox(store, mailbox, "gmail");
  const userMatch = /^\/gmail\/v1\/users\/([^/]+)(\/.*)$/.exec(url.pathname);
  if (!userMatch) return googleError(404, "Not Found", "notFound");
  const userId = decodeSafe(userMatch[1]).toLowerCase();
  if (userId !== "me" && userId !== mailbox) return googleError(403, "Delegation denied", "forbidden");
  const sub = userMatch[2];

  if (asked.method === "GET" && sub === "/profile") {
    return jsonResponse({
      emailAddress: box.email, messagesTotal: box.messages.length,
      threadsTotal: new Set(box.messages.map((m) => m.threadId)).size, historyId: String(box.historyId),
    });
  }
  if (asked.method === "POST" && sub === "/messages/send") {
    const body = await readJson<{ raw?: string; threadId?: string }>(asked);
    if (!body || typeof body.raw !== "string" || !body.raw.trim()) {
      return googleError(400, "Invalid or missing raw message", "invalidArgument");
    }
    const rawMime = Buffer.from(body.raw, "base64url").toString("utf8");
    const msg = recordOutbound(ctx, "gmail", parseMime(rawMime, store), rawMime, typeof body.threadId === "string" ? body.threadId : null);
    return jsonResponse({ id: msg.id, threadId: msg.threadId, labelIds: ["SENT"] });
  }
  if (asked.method === "GET" && sub === "/messages") {
    const maxResults = Math.min(Math.max(Number(url.searchParams.get("maxResults") ?? 100) || 100, 1), 500);
    const pageToken = url.searchParams.get("pageToken");
    const offset = pageToken === null ? 0 : Number(pageToken);
    if (pageToken !== null && (!Number.isInteger(offset) || offset < 0)) return googleError(400, "Invalid pageToken", "invalidArgument");
    const filtered = filterGmailMessages(box.messages, url.searchParams.get("q") ?? "", url.searchParams.get("labelIds")).slice().reverse();
    const slice = filtered.slice(offset, offset + maxResults);
    return jsonResponse({
      messages: slice.map((m) => ({ id: m.id, threadId: m.threadId })),
      ...(offset + slice.length < filtered.length ? { nextPageToken: String(offset + slice.length) } : {}),
      resultSizeEstimate: filtered.length,
    });
  }
  if (asked.method === "GET" && sub === "/history") {
    const rawStart = url.searchParams.get("startHistoryId") ?? "";
    if (!/^\d{1,20}$/.test(rawStart) || Number(rawStart) < 100) return googleError(404, "History not found", "notFound");
    const maxResults = Math.min(Math.max(Number(url.searchParams.get("maxResults") ?? 500) || 500, 1), 500);
    const pageToken = url.searchParams.get("pageToken");
    const offset = pageToken === null ? 0 : Number(pageToken);
    if (pageToken !== null && (!Number.isInteger(offset) || offset < 0)) return googleError(400, "Invalid pageToken", "invalidArgument");
    const matching = box.history.filter((rec) => rec.id > Number(rawStart));
    const slice = matching.slice(offset, offset + maxResults);
    return jsonResponse({
      historyId: String(box.historyId),
      ...(slice.length > 0
        ? { history: slice.map((rec) => ({ id: String(rec.id), messagesAdded: [{ message: { id: rec.messageId, threadId: rec.threadId, labelIds: rec.labelIds } }] })) }
        : {}),
      ...(offset + slice.length < matching.length ? { nextPageToken: String(offset + slice.length) } : {}),
    });
  }
  const attMatch = asked.method === "GET" ? /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(sub) : null;
  if (attMatch) {
    const att = box.messages.find((m) => m.id === decodeSafe(attMatch[1]))?.attachments.find((a) => a.id === decodeSafe(attMatch[2]));
    if (!att) return googleError(404, "Attachment not found", "notFound");
    const bytes = Buffer.from(att.dataBase64, "base64");
    return jsonResponse({ size: bytes.byteLength, data: bytes.toString("base64url") });
  }
  const msgMatch = asked.method === "GET" ? /^\/messages\/([^/]+)$/.exec(sub) : null;
  if (msgMatch) {
    const msg = box.messages.find((m) => m.id === decodeSafe(msgMatch[1]));
    if (!msg) return googleError(404, "Requested entity was not found.", "notFound");
    return jsonResponse(formatGmailMessage(msg, url.searchParams.get("format") ?? "full", url.searchParams.getAll("metadataHeaders")));
  }
  return googleError(404, `Unknown Gmail path: ${sub}`, "notFound");
}

// --- Google Calendar v3 ---

async function handleGoogleCalendar(asked: Request, url: URL, ctx: MailContext): Promise<Response> {
  const { store, world, mailbox } = ctx;
  const box = ensureMailbox(store, mailbox, "gmail");
  const path = url.pathname;
  const validCal = (raw: string) => decodeSafe(raw) === "primary" || normalizeEmail(decodeSafe(raw)) === mailbox;

  if (asked.method === "GET" && path === "/calendar/v3/users/me/calendarList") {
    return jsonResponse({ items: [{ id: mailbox, primary: true, dataOwner: mailbox, summary: mailbox }] });
  }
  const calMeta = asked.method === "GET" ? /^\/calendar\/v3\/calendars\/([^/]+)$/.exec(path) : null;
  if (calMeta) {
    return validCal(calMeta[1]) ? jsonResponse({ id: mailbox, summary: mailbox, timeZone: "UTC" }) : googleError(404, "Calendar not found", "notFound");
  }
  const eventsRoot = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path);
  if (eventsRoot) {
    if (!validCal(eventsRoot[1])) return googleError(404, "Calendar not found", "notFound");
    if (asked.method === "GET") {
      const showDeleted = url.searchParams.get("showDeleted") === "true";
      const maxResults = Math.min(Math.max(Number(url.searchParams.get("maxResults") ?? 250) || 250, 1), 2500);
      const offset = Number(url.searchParams.get("pageToken") ?? 0) || 0;
      const matched = box.events.filter(
        (ev) => (showDeleted || ev.status !== "cancelled") && overlapsWindow(ev, url.searchParams.get("timeMin"), url.searchParams.get("timeMax")),
      );
      const slice = matched.slice(offset, offset + maxResults);
      return jsonResponse({
        items: slice.map((ev) => formatGoogleEvent(ev, mailbox)),
        ...(offset + slice.length < matched.length ? { nextPageToken: String(offset + slice.length) } : {}),
      });
    }
    if (asked.method === "POST") {
      const body = await readJson<{
        id?: string; summary?: string; description?: string; location?: string;
        start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
        attendees?: { email?: string; resource?: boolean; responseStatus?: string }[];
        conferenceData?: { createRequest?: { requestId?: string } };
        extendedProperties?: { private?: Record<string, string> };
      }>(asked);
      if (!body) return googleError(400, "Invalid JSON", "invalidArgument");
      const id = body.id?.trim() || nextId(store, "gev");
      if (box.events.some((ev) => ev.id === id)) return googleError(409, "Event already exists", "duplicate");
      const startIso = parseIsoOrDate(body.start, world.now().toISOString());
      const endIso = parseIsoOrDate(body.end, new Date(Date.parse(startIso) + 30 * 60_000).toISOString());
      const ev: StoredCalendarEvent = {
        id, calendarId: mailbox, iCalUid: `${id}@google.com`, status: "confirmed", summary: body.summary ?? "Meeting",
        description: body.description ?? null, startIso, endIso, allDay: body.start?.date !== undefined && body.start.dateTime === undefined,
        attendees: (body.attendees ?? []).flatMap((a) => {
          if (typeof a.email !== "string") return [];
          const email = normalizeEmail(a.email);
          return [{ email, name: null, self: email === mailbox, resource: a.resource === true, responseStatus: a.responseStatus ?? (email === mailbox ? "accepted" : "needsAction") }];
        }),
        meetingLink: body.conferenceData?.createRequest ? `https://meet.google.com/dw-${id.slice(0, 10)}` : null,
        location: body.location ?? null, runId: body.extendedProperties?.private?.run_id ?? null, transactionId: null, extensions: [],
      };
      box.events.push(ev);
      notifyCalendarInvite(ctx, "google_calendar", ev);
      saveStore(world.config.runDir, store);
      return jsonResponse(formatGoogleEvent(ev, mailbox));
    }
  }
  const eventItem = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(path);
  if (eventItem) {
    if (!validCal(eventItem[1])) return googleError(404, "Calendar not found", "notFound");
    const ev = box.events.find((e) => e.id === decodeSafe(eventItem[2]));
    if (!ev) return googleError(404, "Event not found", "notFound");
    if (asked.method === "GET") return jsonResponse(formatGoogleEvent(ev, mailbox));
    if (asked.method === "PATCH" || asked.method === "PUT") {
      const patch = await readJson<{ summary?: string; description?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string }; status?: "confirmed" | "cancelled" }>(asked);
      if (!patch) return googleError(400, "Invalid JSON", "invalidArgument");
      if (patch.summary !== undefined) ev.summary = patch.summary;
      if (patch.description !== undefined) ev.description = patch.description;
      if (patch.start !== undefined) ev.startIso = parseIsoOrDate(patch.start, ev.startIso);
      if (patch.end !== undefined) ev.endIso = parseIsoOrDate(patch.end, ev.endIso);
      if (patch.status === "confirmed" || patch.status === "cancelled") ev.status = patch.status;
      world.ledger({ kind: "provider", data: { provider: "google_calendar", action: "update_event", mailbox, eventId: ev.id } });
      saveStore(world.config.runDir, store);
      return jsonResponse(formatGoogleEvent(ev, mailbox));
    }
    if (asked.method === "DELETE") {
      ev.status = "cancelled";
      world.ledger({ kind: "provider", data: { provider: "google_calendar", action: "delete_event", mailbox, eventId: ev.id } });
      saveStore(world.config.runDir, store);
      return new Response(null, { status: 204 });
    }
  }
  return googleError(404, `Unknown Google Calendar path: ${path}`, "notFound");
}

// --- Microsoft Graph (Mail + Calendar + $batch) ---

async function handleGraphCalendar(asked: Request, url: URL, ctx: MailContext, box: MailboxState): Promise<Response | null> {
  const { store, world, mailbox } = ctx;
  const path = url.pathname;
  const defaultCalId = `cal-${mailbox}`;

  if (asked.method === "GET" && path === "/v1.0/me/calendar") {
    return jsonResponse({ id: defaultCalId, name: "Calendar", isDefaultCalendar: true, owner: { address: mailbox } });
  }
  if (asked.method === "GET" && path === "/v1.0/me/calendars") {
    return jsonResponse({ value: [{ id: defaultCalId, name: "Calendar", isDefaultCalendar: true, owner: { address: mailbox } }] });
  }
  if (asked.method === "GET" && /^\/v1\.0\/me\/(?:calendar|calendars\/[^/]+)\/calendarView$/i.test(path)) {
    const matched = box.events.filter((ev) => overlapsWindow(ev, url.searchParams.get("startDateTime"), url.searchParams.get("endDateTime")));
    const { slice, nextLink } = paginateGraph(matched, url, path, 100);
    return jsonResponse({ value: slice.map(formatGraphEvent), ...(nextLink ? { "@odata.nextLink": nextLink } : {}) });
  }
  if (asked.method === "POST" && path === "/v1.0/me/events") {
    const body = await readJson<{
      subject?: string; body?: { content?: string }; transactionId?: string;
      start?: { dateTime?: string }; end?: { dateTime?: string };
      attendees?: { type?: string; emailAddress?: { address?: string; name?: string } }[];
      isOnlineMeeting?: boolean; extensions?: { extensionName?: string; runId?: string }[];
    }>(asked);
    if (!body) return graphError(400, "ErrorInvalidRequest", "Invalid JSON payload.");
    if (body.transactionId && box.events.some((ev) => ev.transactionId === body.transactionId)) {
      return graphError(409, "ErrorConflict", "An event with this transactionId already exists.");
    }
    const id = nextId(store, "mev");
    const startIso = parseIsoOrDate(body.start, world.now().toISOString());
    const endIso = parseIsoOrDate(body.end, new Date(Date.parse(startIso) + 30 * 60_000).toISOString());
    const ev: StoredCalendarEvent = {
      id, calendarId: defaultCalId, iCalUid: `${id}@outlook.com`, status: "confirmed", summary: body.subject ?? "Meeting",
      description: body.body?.content ?? null, startIso, endIso, allDay: false,
      attendees: (body.attendees ?? []).flatMap((a) => {
        const addr = a.emailAddress?.address;
        if (!addr) return [];
        const email = normalizeEmail(addr);
        return [{ email, name: a.emailAddress?.name ?? null, self: email === mailbox, resource: a.type === "resource", responseStatus: email === mailbox ? "accepted" : "none" }];
      }),
      meetingLink: body.isOnlineMeeting ? `https://teams.microsoft.com/l/meetup-join/dw-${id}` : null,
      location: null, runId: body.extensions?.find((e) => e.runId !== undefined)?.runId ?? null,
      transactionId: body.transactionId ?? null,
      extensions: (body.extensions ?? []).map((e) => ({
        id: `${BOOKING_EXT_PREFIX}${e.extensionName ?? "com.dreach.booking"}`,
        ...(e.extensionName !== undefined ? { extensionName: e.extensionName } : {}),
        ...(e.runId !== undefined ? { runId: e.runId } : {}),
      })),
    };
    box.events.push(ev);
    notifyCalendarInvite(ctx, "microsoft_calendar", ev);
    saveStore(world.config.runDir, store);
    return jsonResponse(formatGraphEvent(ev), 201);
  }
  const eventMatch = /^\/v1\.0\/me\/events\/([^/]+)$/i.exec(path);
  if (eventMatch) {
    const ev = box.events.find((e) => e.id === decodeSafe(eventMatch[1]));
    if (!ev) return graphError(404, "ErrorItemNotFound", "Event not found.");
    if (asked.method === "GET") return jsonResponse(formatGraphEvent(ev));
    if (asked.method === "PATCH") {
      const patch = await readJson<{ subject?: string; start?: { dateTime?: string }; end?: { dateTime?: string }; isCancelled?: boolean }>(asked);
      if (!patch) return graphError(400, "ErrorInvalidRequest", "Invalid JSON payload.");
      if (patch.subject !== undefined) ev.summary = patch.subject;
      if (patch.start !== undefined) ev.startIso = parseIsoOrDate(patch.start, ev.startIso);
      if (patch.end !== undefined) ev.endIso = parseIsoOrDate(patch.end, ev.endIso);
      if (patch.isCancelled !== undefined) ev.status = patch.isCancelled ? "cancelled" : "confirmed";
      world.ledger({ kind: "provider", data: { provider: "microsoft_calendar", action: "update_event", mailbox, eventId: ev.id } });
      saveStore(world.config.runDir, store);
      return jsonResponse(formatGraphEvent(ev));
    }
    if (asked.method === "DELETE") {
      ev.status = "cancelled";
      world.ledger({ kind: "provider", data: { provider: "microsoft_calendar", action: "delete_event", mailbox, eventId: ev.id } });
      saveStore(world.config.runDir, store);
      return new Response(null, { status: 204 });
    }
  }
  return null;
}

async function handleGraphSingle(asked: Request, url: URL, ctx: MailContext): Promise<Response> {
  const { store, world, mailbox } = ctx;
  const box = ensureMailbox(store, mailbox, "outlook");
  const path = url.pathname;
  const wantHtml = /outlook\.body-content-type\s*=\s*"?html"?/i.test(asked.headers.get("prefer") ?? "");

  if (asked.method === "GET" && path === "/v1.0/me") {
    const member = world.scenario.agency.teammates.find((t) => normalizeEmail(t.email) === mailbox);
    return jsonResponse({
      id: createHash("sha256").update(mailbox).digest("hex").slice(0, 24),
      mail: mailbox, userPrincipalName: mailbox, displayName: member?.name ?? mailbox,
    });
  }
  if (asked.method === "POST" && path === "/v1.0/me/sendMail") {
    const encoded = (await asked.text()).trim();
    if (!encoded) return graphError(400, "ErrorInvalidRequest", "Missing MIME payload.");
    const rawMime = Buffer.from(encoded, "base64").toString("utf8");
    recordOutbound(ctx, "outlook", parseMime(rawMime, store), rawMime, null);
    return new Response(null, { status: 202 });
  }
  const folderMatch = asked.method === "GET" ? /^\/v1\.0\/me\/mailFolders\/([^/]+)$/i.exec(path) : null;
  if (folderMatch) {
    const folder = decodeSafe(folderMatch[1]).toLowerCase();
    return jsonResponse({ id: folder, displayName: folder === "sentitems" ? "Sent Items" : "Inbox" });
  }
  const listMatch = asked.method === "GET" ? /^\/v1\.0\/me(?:\/mailFolders\/([^/]+))?\/messages$/i.exec(path) : null;
  if (listMatch) {
    const folder = listMatch[1] ? decodeSafe(listMatch[1]).toLowerCase() : null;
    const filter = url.searchParams.get("$filter") ?? "";
    const geMs = Date.parse(/receivedDateTime\s+ge\s+(\S+)/i.exec(filter)?.[1] ?? "");
    const ltMs = Date.parse(/receivedDateTime\s+lt\s+(\S+)/i.exec(filter)?.[1] ?? "");
    const desc = /desc$/i.test((url.searchParams.get("$orderby") ?? "").trim());
    const filtered = box.messages
      .filter((m) =>
        (folder !== "inbox" || m.direction === "received") &&
        (folder !== "sentitems" || m.direction === "sent") &&
        (Number.isNaN(geMs) || m.internalDateMs >= geMs) &&
        (Number.isNaN(ltMs) || m.internalDateMs < ltMs),
      )
      .sort((a, b) => (desc ? b.internalDateMs - a.internalDateMs : a.internalDateMs - b.internalDateMs));
    const { slice, nextLink } = paginateGraph(filtered, url, path, 50);
    return jsonResponse({ value: slice.map((m) => formatGraphMessage(m, wantHtml)), ...(nextLink ? { "@odata.nextLink": nextLink } : {}) });
  }
  const valueMatch = asked.method === "GET" ? /^\/v1\.0\/me\/messages\/([^/]+)\/\$value$/i.exec(path) : null;
  if (valueMatch) {
    const msg = box.messages.find((m) => m.id === decodeSafe(valueMatch[1]));
    return msg ? new Response(composeRawMime(msg), { status: 200, headers: { "content-type": "text/plain" } }) : graphError(404, "ErrorItemNotFound", "Message not found.");
  }
  const attItemMatch = asked.method === "GET" ? /^\/v1\.0\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/i.exec(path) : null;
  if (attItemMatch) {
    const att = box.messages.find((m) => m.id === decodeSafe(attItemMatch[1]))?.attachments.find((a) => a.id === decodeSafe(attItemMatch[2]));
    if (!att) return graphError(404, "ErrorItemNotFound", "Attachment not found.");
    return jsonResponse({
      "@odata.type": "#microsoft.graph.fileAttachment", id: att.id, name: att.name, contentType: att.type,
      size: Buffer.from(att.dataBase64, "base64").byteLength, isInline: att.inline, contentId: att.contentId, contentBytes: att.dataBase64,
    });
  }
  const attListMatch = asked.method === "GET" ? /^\/v1\.0\/me\/messages\/([^/]+)\/attachments$/i.exec(path) : null;
  if (attListMatch) {
    const msg = box.messages.find((m) => m.id === decodeSafe(attListMatch[1]));
    if (!msg) return graphError(404, "ErrorItemNotFound", "Message not found.");
    const { slice, nextLink } = paginateGraph(msg.attachments, url, path, 50);
    return jsonResponse({
      value: slice.map((a) => ({ id: a.id, name: a.name, contentType: a.type, size: Buffer.from(a.dataBase64, "base64").byteLength, isInline: a.inline, contentId: a.contentId })),
      ...(nextLink ? { "@odata.nextLink": nextLink } : {}),
    });
  }
  const msgMatch = asked.method === "GET" ? /^\/v1\.0\/me\/messages\/([^/]+)$/i.exec(path) : null;
  if (msgMatch) {
    const msg = box.messages.find((m) => m.id === decodeSafe(msgMatch[1]));
    return msg ? jsonResponse(formatGraphMessage(msg, wantHtml)) : graphError(404, "ErrorItemNotFound", "Message not found.");
  }
  return (await handleGraphCalendar(asked, url, ctx, box)) ?? graphError(404, "ResourceNotFound", `Unknown Graph path: ${path}`);
}

async function handleGraph(asked: Request, url: URL, ctx: MailContext): Promise<Response> {
  if (asked.method === "POST" && url.pathname === "/v1.0/$batch") {
    const batch = await readJson<{ requests?: { id: string; method: string; url: string; headers?: Record<string, string>; body?: unknown }[] }>(asked);
    if (!batch) return graphError(400, "ErrorInvalidRequest", "Invalid batch JSON.");
    const responses: { id: string; status: number; headers: Record<string, string>; body: unknown }[] = [];
    for (const sub of batch.requests ?? []) {
      const subPath = sub.url.startsWith("/v1.0/") ? sub.url : `/v1.0${sub.url.startsWith("/") ? "" : "/"}${sub.url}`;
      const subUrl = new URL(`https://graph.microsoft.com${subPath}`);
      const subHeaders = new Headers(sub.headers ?? {});
      const auth = asked.headers.get("authorization");
      if (auth && !subHeaders.has("authorization")) subHeaders.set("authorization", auth);
      const subReq = new Request(subUrl.toString(), {
        method: sub.method, headers: subHeaders,
        ...(sub.body !== undefined && sub.method !== "GET" ? { body: JSON.stringify(sub.body) } : {}),
      });
      const subRes = await handleGraphSingle(subReq, subUrl, ctx);
      const text = await subRes.text();
      let parsedBody: unknown = text;
      try { parsedBody = text === "" ? null : JSON.parse(text); } catch { parsedBody = text; }
      responses.push({ id: sub.id, status: subRes.status, headers: { "content-type": "application/json" }, body: parsedBody });
    }
    return jsonResponse({ responses });
  }
  return handleGraphSingle(asked, url, ctx);
}

// --- Resend API ---

async function handleResend(asked: Request, url: URL, store: MailStore, world: WorldPorts): Promise<Response> {
  const path = url.pathname;
  const creds = readRunCredentials(world);
  if (asked.method === "POST" && path === "/emails") {
    if (!validateResendKey(asked, creds, false)) return jsonResponse({ statusCode: 401, name: "missing_api_key", message: "Invalid API key" }, 401);
    const idempotencyKey = asked.headers.get("idempotency-key");
    const prior = idempotencyKey ? store.resendSent.find((r) => r.idempotencyKey === idempotencyKey) : undefined;
    if (prior) return jsonResponse({ id: prior.id });
    const body = await readJson<{ from?: string; to?: string | string[]; subject?: string; text?: string; html?: string }>(asked);
    if (!body) return jsonResponse({ statusCode: 400, message: "Invalid JSON" }, 400);
    const to = Array.isArray(body.to) ? body.to.map(normalizeEmail) : typeof body.to === "string" ? [normalizeEmail(body.to)] : [];
    const from = normalizeEmail(body.from ?? "noreply@dripworld.example");
    const id = nextId(store, "re");
    store.resendSent.push({ id, at: world.now().toISOString(), from, to, subject: body.subject ?? "", text: body.text ?? null, html: body.html ?? null, idempotencyKey });
    saveStore(world.config.runDir, store);
    world.ledger({ kind: "provider", data: { provider: "resend", action: "send", id, from, to, subject: body.subject ?? "" } });
    return jsonResponse({ id });
  }
  const dlMatch = asked.method === "GET" ? /^\/emails\/receiving\/([^/]+)\/attachments\/([^/]+)\/download$/.exec(path) : null;
  if (dlMatch) {
    const emailId = decodeSafe(dlMatch[1]);
    const attId = decodeSafe(dlMatch[2]);
    const inboundKey = creds?.env.STORED_RESEND_INBOUND_API_KEY;
    if (!inboundKey || url.searchParams.get("sig") !== resendSig(inboundKey, emailId, attId)) {
      return jsonResponse({ statusCode: 401, message: "Invalid download signature" }, 401);
    }
    const att = (store.resendReceiving[emailId] ?? []).find((a) => a.id === attId);
    if (!att) return jsonResponse({ statusCode: 404, message: "Not found" }, 404);
    const bytes = Buffer.from(att.dataBase64, "base64");
    return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": att.contentType, "content-length": String(bytes.byteLength) } });
  }
  const recvMatch = asked.method === "GET" ? /^\/emails\/receiving\/([^/]+)\/attachments$/.exec(path) : null;
  if (recvMatch) {
    const inboundKey = validateResendKey(asked, creds, true);
    if (!inboundKey) return jsonResponse({ statusCode: 401, name: "missing_api_key", message: "Invalid API key" }, 401);
    const emailId = decodeSafe(recvMatch[1]);
    const list = store.resendReceiving[emailId] ?? [];
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 4) || 4, 1), 100);
    const after = url.searchParams.get("after");
    const afterIdx = after === null ? -1 : list.findIndex((a) => a.id === after);
    const startIdx = after === null ? 0 : afterIdx < 0 ? list.length : afterIdx + 1;
    const slice = list.slice(startIdx, startIdx + limit);
    return jsonResponse({
      data: slice.map((a) => ({
        id: a.id, filename: a.filename, content_type: a.contentType, content_disposition: a.contentDisposition,
        download_url: `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(a.id)}/download?sig=${resendSig(inboundKey, emailId, a.id)}`,
      })),
      has_more: startIdx + slice.length < list.length,
    });
  }
  return jsonResponse({ statusCode: 404, message: `Unknown Resend path: ${path}` }, 404);
}

// --- Public Exports ---

export const mail: Provider = async (asked, host, world) => {
  const normalizedHost = host.toLowerCase().replace(/:\d+$/, "");
  const store = loadStore(world.config.runDir);
  store.requestSeq += 1;
  const url = new URL(asked.url);

  if (
    (normalizedHost === "oauth2.googleapis.com" && url.pathname === "/token") ||
    (normalizedHost === "accounts.google.com" && url.pathname === "/o/oauth2/token")
  ) {
    return handleOAuthToken(asked, "gmail", store, world);
  }
  if (normalizedHost === "login.microsoftonline.com" && /^\/[^/]+\/oauth2\/v2\.0\/token$/i.test(url.pathname)) {
    return handleOAuthToken(asked, "outlook", store, world);
  }
  if (normalizedHost === "gmail.googleapis.com" || (normalizedHost === "www.googleapis.com" && url.pathname.startsWith("/calendar/v3/"))) {
    const auth = validateOAuthBearer(asked, "gmail", store, world);
    if (auth instanceof Response) return auth;
    const throttled = checkRateChaos(normalizedHost, "google", store, world);
    if (throttled) return throttled;
    const ctx: MailContext = { store, world, mailbox: auth.mailbox };
    return normalizedHost === "gmail.googleapis.com" ? handleGmail(asked, url, ctx) : handleGoogleCalendar(asked, url, ctx);
  }
  if (normalizedHost === "graph.microsoft.com") {
    const auth = validateOAuthBearer(asked, "outlook", store, world);
    if (auth instanceof Response) return auth;
    const throttled = checkRateChaos(normalizedHost, "graph", store, world);
    return throttled ?? handleGraph(asked, url, { store, world, mailbox: auth.mailbox });
  }
  if (normalizedHost === "api.resend.com") {
    return checkRateChaos(normalizedHost, "resend", store, world) ?? handleResend(asked, url, store, world);
  }
  return jsonResponse({ error: `Unsupported mail host: ${normalizedHost}` }, 503);
};

export const deliverMail: Deliver = async (reaction: Reaction, world: WorldPorts) => {
  if (reaction.intent === "ignore") return;
  const actor = world.actor(reaction.actorId);
  if (!actor) throw new Error(`Unknown actor ${reaction.actorId}`);

  const store = loadStore(world.config.runDir);
  const actorEmail = normalizeEmail(actor.email);
  const thread = store.threads[reaction.thread];
  const mailbox = (typeof reaction.meta.mailbox === "string" ? normalizeEmail(reaction.meta.mailbox) : null) ?? thread?.mailbox ?? defaultMailbox(world);
  const metaProvider = reaction.meta.provider === "outlook" || reaction.meta.provider === "gmail" ? reaction.meta.provider : null;
  const provider: MailProviderKind = metaProvider ?? thread?.provider ?? store.mailboxes[mailbox]?.provider ?? "gmail";
  const box = ensureMailbox(store, mailbox, provider);

  if (reaction.thread.startsWith("cal:")) {
    const attendee = box.events.find((e) => e.id === reaction.thread.slice(4))?.attendees.find((a) => a.email === actorEmail);
    if (attendee && (reaction.intent === "book" || reaction.intent === "decline")) {
      attendee.responseStatus = reaction.intent === "book" ? "accepted" : "declined";
    }
  }
  if (reaction.intent === "stop") {
    actor.private.optedOut = true;
    if (!store.optedOut.includes(actorEmail)) store.optedOut.push(actorEmail);
    if (reaction.meta.via === "unsubscribe_link" && thread?.listUnsubscribe) {
      await world.hook({ url: thread.listUnsubscribe, form: { "List-Unsubscribe": "One-Click" }, signer: "none" });
    }
  }

  const atDate = Number.isNaN(Date.parse(reaction.at)) ? world.now() : new Date(reaction.at);
  const id = nextId(store, provider === "gmail" ? "gm" : "ms");
  const messageId = `<${id}@${actorEmail.split("@")[1] ?? "actor.example"}>`;
  const threadId = (typeof reaction.meta.threadId === "string" ? reaction.meta.threadId : null) ?? thread?.threadId ?? nextId(store, "th");
  const inReplyTo = (typeof reaction.meta.inReplyTo === "string" ? reaction.meta.inReplyTo : null) ?? thread?.lastMessageId ?? null;
  const references = [...new Set([...(thread?.references ?? []), ...(inReplyTo ? [inReplyTo] : [])])];
  const baseSubject =
    typeof reaction.meta.subject === "string"
      ? reaction.meta.subject
      : thread?.subject
        ? (/^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`)
        : "Re: Following up";
  const text = reaction.body.trim() || (reaction.intent === "stop" ? "Unsubscribe — please remove me from future emails." : "");

  appendMessage(box, {
    id, threadId, direction: "received", at: atDate.toISOString(), internalDateMs: atDate.getTime(),
    from: actorEmail, fromName: actor.name, to: [mailbox], cc: [], bcc: [], subject: baseSubject,
    messageId, inReplyTo, references, text, html: null, listUnsubscribe: null, extraHeaders: [], attachments: [], rawMime: null,
  });
  store.threads[reaction.thread] = {
    provider, mailbox, threadId, subject: baseSubject, lastMessageId: messageId,
    references: [...new Set([...references, messageId])], listUnsubscribe: thread?.listUnsubscribe ?? null,
  };
  saveStore(world.config.runDir, store);
  world.ledger({
    kind: "provider",
    data: {
      provider, action: "inbound", mailbox, from: actorEmail, to: mailbox, actorId: actor.id,
      intent: reaction.intent, messageId, threadId, ...(inReplyTo !== null ? { inReplyTo } : {}),
    },
  });
};
