import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { BrowserContext } from "playwright";
import type { RunConfig } from "../contract.ts";

const origin = "http://127.0.0.1:3100";
const ticketPattern = /^[A-Za-z0-9_-]{32,}$/;
const emailPattern = /^[a-z]+\.[a-z]+@[a-z0-9-]+\.example$/;

// This replaces the server adapter, not the app's membership or permission checks.
export const adapter = `
import type { AuthenticationResponse } from "@workos-inc/node";
import { cookiesOf, type Caller } from "./site.ts";

export type Arrived = Pick<AuthenticationResponse, "user" | "impersonator">;
export async function load(request: Request): Promise<Caller> {
  const env = process.env;
  const ticket = env.DW_BROWSER_TICKET;
  const email = env.DW_BROWSER_EMAIL;
  const origin = "${origin}";
  const from = request.headers.get("origin");
  if (env.DRIP_SHA !== "f826b29df937f847325c9579fa678bb98e2cfe53" ||
      env.HOST !== "127.0.0.1" || env.PGHOST !== "127.0.0.1" ||
      env.PUBLIC_URL !== origin || new URL(request.url).origin !== origin ||
      (from !== null && from !== origin) ||
      !email || !${emailPattern}.test(email) ||
      !ticket || !${ticketPattern}.test(ticket) || cookiesOf(request).get("dw-browser") !== ticket)
    return { signed: null, name: null, session: null, expiresAt: null };
  const expiresAt = new Date(Date.now() + 15 * 60_000);
  return { signed: { email, emailVerified: true }, name: email, session: "dw-browser", expiresAt };
}

export function sessionUnavailable(_error: unknown) { return false; }
export function documentRequest(_request: Request) { return false; }
export async function signIn(_request: Request, _options: unknown) { return new Response(null, { status: 403 }); }
export async function callback(_request: Request, _arrive: unknown) { return new Response(null, { status: 403 }); }
export async function signOut(_returnTo: string): Promise<string> { throw new Error("Sandbox session is fixed"); }
`;

export async function prepare(source: string): Promise<void> {
  const run = resolve(import.meta.dirname, "../run");
  const path = resolve(source, "apps/web/adapters/workos.ts");
  if (resolve(source) !== resolve(run, "source") || await realpath(path) !== path || (await lstat(path)).nlink !== 1)
    throw new Error("Expected disposable DripWorld archive");
  for (let dir = dirname(path); dir !== dirname(run); dir = dirname(dir)) {
    if ((await readdir(dir)).includes(".git")) throw new Error("Refusing a checkout");
  }
  const hash = createHash("sha256").update(await readFile(path)).digest("hex");
  if (hash !== "abc287840091d2eb934794ae4ecc99e5c199353e38d9788d07396fd04edc3259")
    throw new Error("Expected pinned web adapter");
  await writeFile(path, adapter);
}

export async function login(context: BrowserContext, config: RunConfig): Promise<void> {
  const { DW_BROWSER_TICKET: value, DW_BROWSER_EMAIL: email } = process.env;
  if (config.publicUrl !== origin || !value || !ticketPattern.test(value) || !email || !emailPattern.test(email))
    throw new Error("Expected local DripWorld browser session");
  await context.addCookies([{ name: "dw-browser", value, url: origin, httpOnly: true, sameSite: "Strict" }]);
}
