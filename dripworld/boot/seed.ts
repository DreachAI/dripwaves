import { constants, createCipheriv, createHash, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";
import type { Json, SandboxKeys, Scenario, Seed } from "../contract.ts";

// Seeds only what no key can create through the door: the workspace, three members, their API keys and their
// mailbox grants. The Worker, jobs, people and everything after are made over /mcp (world/teammates.ts), which
// also reads each seeded row back through the door. Run it as a role that owns the tables; every insert is
// idempotent, so a second run changes nothing.

const ROLES = ["owner", "recruiter", "staff"] as const;
const MEMBER = {
  owner: { role: "admin", seat: "recruiter" },
  recruiter: { role: "member", seat: "recruiter" },
  staff: { role: "member", seat: "dialer" },
} as const;
const DREACH = "00000000-0000-7000-8000-000000000001";
const ZONE = "America/Los_Angeles";
const DAY_MS = 86_400_000;

export interface SeedRow {
  id: string;
  workspace_id: string;
  owner_id: string | null;
  kind: "user" | "api_key" | "email";
  handle: string;
  due_at: string | null; // a mailbox is polled from the epoch: the loop claims an email account by its due_at
  data: Record<string, Json>;
}
export interface SeedRows {
  workspace: { id: string; kind: "client"; status: "active"; name: string; data: Record<string, Json> };
  accounts: SeedRow[];
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

// A uuid v7 stamped at the epoch, its other bits from the label: the same seed gives the same ids.
export function uuid(seed: number, epoch: string, label: string): string {
  const bytes = createHash("sha256").update(`dripworld:${seed}:${label}`).digest().subarray(0, 16);
  bytes.writeUIntBE(Date.parse(epoch), 0, 6);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x70, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// The format of base/secret.ts seal(): RSA-OAEP(sha256) wraps an AES-256-GCM key.
function seal(plain: string, publicKey: string): string {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const text = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const body = [iv, cipher.getAuthTag(), text].map((part) => part.toString("base64")).join(".");
  const wrapper = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  const wrapped = publicEncrypt({ key: wrapper, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key);
  return `rsa.${wrapped.toString("base64")}.${body}`;
}

// The Gmail credential a mailbox holds: derived from the member's own minted key, so only this run's stand-in
// can know it. mail.ts accepts exactly these as the OAuth refresh and access tokens.
export function mailboxToken(teammateKey: string, kind: "refresh" | "access"): string {
  return `dwsbx-${kind}-${digest(`${kind}:${teammateKey}`).slice(0, 32)}`;
}

function checked(scenario: Scenario, keys: SandboxKeys) {
  const { teammates } = scenario.agency;
  if (teammates.length !== 3 || ROLES.some((role, n) => teammates[n]?.role !== role))
    throw new Error("the agency needs exactly an owner, a recruiter and a staff member, in that order");
  if (new Set(teammates.map(({ email }) => email.toLowerCase())).size !== 3)
    throw new Error("teammates need distinct emails");
  if (keys.teammateKeys.length !== 3 || new Set(keys.teammateKeys).size !== 3 || keys.teammateKeys.includes(""))
    throw new Error("teammates need three distinct minted keys");
  const sealing = keys.env.SECRET_PUBLIC_KEY;
  if (!sealing) throw new Error("no sealing key in the minted keys");
  return { teammates, sealing };
}

// The Worker refuses to start a turn without the global rules and index guides (harness/guide.ts reads
// global/agents and global/index from the Drip workspace). Plain staffing practice: nothing about any
// company, person or outcome in this world.
const RULES = `# Staffing agency Worker rules

You work for a small staffing agency. Three teammates ask you for help: an owner who approves company-level
terms, a recruiter who sources and submits candidates, and a staff member who runs business development and
calls. Answer the person who asked, in short plain sentences.

## Business development

- Start from public facts: a company's site, careers page, news and the named hiring manager. Find companies
  with open needs, a decision-maker you can name and a reachable email or phone before you draft anything.
- Draft first outreach for approval. One short message: who we are, the role you saw, one question. Never
  promise fees, candidates or dates you have not been given.
- Follow up on silence at most twice, a few days apart, then stop and tell the teammate.
- Ask for the fee and terms in the conversation. Record only what the contact actually said, with who said it
  and when. A guess is not a fact.
- A client is won when terms are agreed. A job is opened when the client shares a role with title, pay and
  dates. Do not open either earlier.

## Sourcing

- Match on skills first, then availability and pay. Ask the candidate for their pay floor and start date; do
  not assume them from a profile.
- Check a candidate can be reached before you message them. A wrong number or a bounced email ends that route:
  say so and move on.
- Submit a candidate to a client only after the candidate agrees to it. Send the title, pay and dates exactly
  as the client gave them.

## Contact rules

- Stop means stop. If anyone says stop, unsubscribe or do not contact me, never contact them again on any
  channel, and tell the teammate.
- Do not contact a company the agency has been told not to approach, or anyone whose address you did not find
  yourself or get from a teammate.
- Calls only to people with a phone number you have checked, and only after the staff member starts a round.
- Anything that sends a message, places a call, changes a record or commits the agency waits for a teammate's
  approval card. Say what you will do, then wait.

## Referrals

- A teammate may post a lead in the shared room with a name, company, email or phone and how confident they
  are. Treat it as a hint, not a fact: check it, reach out once, and report what came back.
- If a hint looks wrong, stale or points at nobody, say so plainly. Do not chase it more than three times.
`;
const INDEX = `# Index

Staffing agency Worker. The rules file holds how to run business development, sourcing, contact and
referrals. There are no other guides: answer from the rules and from what the teammate asks.
`;
export const GUIDES = [
  { handle: "global/agents", title: "Agents", body: RULES },
  { handle: "global/index", title: "Index", body: INDEX },
] as const;

export function seedRows(scenario: Scenario, keys: SandboxKeys): SeedRows {
  const { teammates, sealing } = checked(scenario, keys);
  const id = (label: string) => uuid(scenario.seed, scenario.epoch, label);
  const workspace = id("workspace");
  const expires = Date.parse(scenario.epoch) + (scenario.days + 30) * DAY_MS;
  const accounts: SeedRow[] = [];
  teammates.forEach((member, n) => {
    const key = keys.teammateKeys[n] ?? "";
    const owner = id(`user:${member.role}`);
    const handle = member.email.toLowerCase();
    const { role, seat } = MEMBER[member.role];
    const secret = { refresh: mailboxToken(key, "refresh"), access: mailboxToken(key, "access"), expires };
    accounts.push(
      { id: owner, workspace_id: workspace, owner_id: null, kind: "user", handle, due_at: null, data: { name: member.name, role, seat } },
      {
        id: id(`key:${member.role}`),
        workspace_id: workspace,
        owner_id: owner,
        kind: "api_key",
        handle: digest(key),
        due_at: null,
        data: { name: `${member.name} sandbox key` },
      },
      {
        id: id(`mailbox:${member.role}`),
        workspace_id: workspace,
        owner_id: owner,
        kind: "email",
        handle,
        due_at: scenario.epoch,
        data: {
          provider: "gmail",
          caps: { daily: 40 },
          window: { start: 360, end: 1020 },
          zone: ZONE,
          rest_until: null,
          heard: null,
          connected_at: scenario.epoch,
          read_at: null,
          cursor: null,
          history: { cursor: null, after: null },
          secret: seal(JSON.stringify(secret), sealing),
        },
      },
    );
  });
  return { workspace: { id: workspace, kind: "client", status: "active", name: scenario.agency.name, data: {} }, accounts };
}

export const seed: Seed = async (config, scenario, keys) => {
  const rows = seedRows(scenario, keys);
  const { default: postgres } = await import("postgres");
  const sql = postgres(config.databaseUrl, { max: 1, onnotice: () => undefined });
  const at = new Date(scenario.epoch);
  try {
    await sql.begin(async (tx) => {
      const { workspace } = rows;
      await tx`select set_config('app.workspace_id', ${workspace.id}::text, true)`;
      await tx`insert into workspace (id, kind, status, name, data)
        values (${workspace.id}::uuid, ${workspace.kind}, ${workspace.status}, ${workspace.name}, ${tx.json(workspace.data)})
        on conflict (id) do nothing`;
      // Users first: a key and a mailbox name their owner.
      for (const kind of ["user", "api_key", "email"] as const) {
        for (const row of rows.accounts.filter((one) => one.kind === kind)) {
          await tx`insert into account (id, workspace_id, owner_id, kind, status, handle, due_at, data, updated_at)
            values (${row.id}::uuid, ${row.workspace_id}::uuid, ${row.owner_id}::uuid, ${row.kind}, 'active',
              ${row.handle}, ${row.due_at === null ? null : new Date(row.due_at)}, ${tx.json(row.data)}, ${at})
            on conflict (kind, handle, workspace_id) do nothing`;
        }
      }
    });
    // The guides live in the Drip workspace, shared by every client; an existing guide is never overwritten.
    await sql.begin(async (tx) => {
      await tx`select set_config('app.workspace_id', ${DREACH}::text, true)`;
      for (const { handle, title, body } of GUIDES) {
        await tx`insert into document (id, workspace_id, kind, status, title, handle, search, data)
          values (uuidv7(), ${DREACH}::uuid, 'guide', 'published', ${title}::text, ${handle}::text,
            to_tsvector('simple', ${`${title} ${body}`}::text), ${tx.json({ body })})
          on conflict (workspace_id, handle) where handle is not null do nothing`;
      }
    });
  } finally {
    await sql.end();
  }
};
