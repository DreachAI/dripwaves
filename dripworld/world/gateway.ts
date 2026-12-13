import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeStream } from "node:stream/web";
import type { Gateway, Hook, Provider, Routes, RunConfig, SandboxKeys, WorldPorts } from "../contract.ts";
import { model } from "./providers/model.ts";

// Other providers load on first use so this file stands alone while slices land.
const lazy =
  (file: string, name: string): Provider =>
  async (...args) =>
    (await import(`./providers/${file}.ts`))[name](...args);
const twilio = lazy("twilio", "twilio");
const mail = lazy("mail", "mail");
const web = lazy("web", "web");
const lookup = lazy("lookup", "lookup");

export const SONAR_HOST = "dripsonar.westus3.cloudapp.azure.com";

export const routes: Routes = {
  "api.anthropic.com": model,
  "api.river.ai": model,
  "api.twilio.com": twilio,
  "messaging.twilio.com": twilio,
  "pricing.twilio.com": twilio,
  "trusthub.twilio.com": twilio,
  "numbers.twilio.com": twilio,
  "numbers-upload.twilio.com": twilio,
  "intelligence.twilio.com": twilio,
  "gmail.googleapis.com": mail,
  "www.googleapis.com": mail,
  "oauth2.googleapis.com": mail,
  "accounts.google.com": mail,
  "graph.microsoft.com": mail,
  "login.microsoftonline.com": mail,
  "api.resend.com": mail,
  [SONAR_HOST]: web,
  "api.blitz-api.ai": lookup,
  "app.findymail.com": lookup,
  "api.millionverifier.com": lookup,
  "api.limadata.com": lookup,
  "app.quickenrich.io": lookup,
  "api.leadmagic.io": lookup,
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SKIPPED = new Set(["host", "connection", "keep-alive", "transfer-encoding", "content-length", "x-dw-host"]);

// Lookup lanes: [stored key env, where the pinned lane puts the key].
const LOOKUPS: Record<string, [env: string, via: "x-api-key" | "bearer" | "query"]> = {
  "api.blitz-api.ai": ["STORED_BLITZ_API_KEY", "x-api-key"],
  "app.findymail.com": ["STORED_FINDYMAIL_API_KEY", "bearer"],
  "app.quickenrich.io": ["STORED_QUICKENRICH_API_KEY", "bearer"],
  "api.leadmagic.io": ["STORED_LEADMAGIC_API_KEY", "x-api-key"],
  "api.limadata.com": ["STORED_LIMADATA_API_KEY", "x-api-key"],
  "api.millionverifier.com": ["STORED_MILLIONVERIFIER_API_KEY", "query"],
};

// What the request presents against the static key this run minted for its host. Hosts with no static key
// (OAuth tokens come from the mail stand-in) return null.
function credential(host: string, env: Record<string, string>, req: IncomingMessage) {
  const header = (name: string) => req.headers[name] as string | undefined;
  const bearer = (key?: string) => (key ? `Bearer ${key}` : undefined);
  if (host === "api.anthropic.com") return { given: header("x-api-key"), expected: env["STORED_ANTHROPIC_API_KEY"] };
  if (host === "api.river.ai") return { given: header("authorization"), expected: bearer(env["STORED_RIVER_API_KEY"]) };
  if (host === SONAR_HOST) return { given: header("authorization"), expected: bearer(env["STORED_LEADS_DRIPSONAR"]) };
  if (host.endsWith(".twilio.com")) {
    const [sid, secret] = [env["TWILIO_API_KEY_SID"], env["STORED_TWILIO_KEY_SECRET"]];
    const basic = sid && secret ? `Basic ${Buffer.from(`${sid}:${secret}`).toString("base64")}` : undefined;
    return { given: header("authorization"), expected: basic };
  }
  const lane = Object.hasOwn(LOOKUPS, host) ? LOOKUPS[host] : undefined;
  if (!lane) return null;
  const [name, via] = lane;
  const key = env[name];
  if (via === "x-api-key") return { given: header("x-api-key"), expected: key };
  if (via === "bearer") return { given: header("authorization"), expected: bearer(key) };
  return { given: new URL(req.url ?? "", "http://gateway").searchParams.get("api") ?? undefined, expected: key };
}

// Ledger lines never carry query values: the pinned lanes put keys there (MillionVerifier's `api`).
function shown(raw: string): { path: string; query: string[] } {
  const at = raw.indexOf("?");
  const path = at < 0 ? raw : raw.slice(0, at);
  const names = at < 0 ? [] : new URLSearchParams(raw.slice(at + 1)).keys();
  return { path: path.startsWith("/") ? path : "(invalid)", query: [...new Set(names)].sort() };
}

function logged(url: URL): { url: string; query: string[] } {
  const { path, query } = shown(url.pathname + url.search);
  return { url: url.origin + path, query };
}

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function asked(req: IncomingMessage, url: string, body: Buffer, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (!SKIPPED.has(name) && value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const method = req.method ?? "GET";
  const bodiless = method === "GET" || method === "HEAD";
  return new Request(url, { method, headers, signal, ...(bodiless ? {} : { body: new Uint8Array(body) }) });
}

// Twilio signature as the pinned web checks it: URL, then name+value pairs sorted by name.
function signature(token: string, url: URL, form: Record<string, string>): string {
  const pairs = Object.entries(form).sort(([a], [b]) => Number(a > b) - Number(a < b));
  const payload = `${url.protocol}//${url.host}${url.pathname}${url.search}${pairs.map(([k, v]) => k + v).join("")}`;
  return createHmac("sha1", token).update(payload).digest("base64");
}

export async function startGateway(
  config: RunConfig,
  keys: SandboxKeys,
  world: WorldPorts,
  table: Routes,
): Promise<Gateway> {
  let requests = 0;
  let hooks = 0;
  const publicOrigin = new URL(config.publicUrl).origin;
  const secrets = [...Object.values(keys.env), ...keys.teammateKeys]
    .filter((value) => value.length >= 8)
    .flatMap((value) => [value, encodeURIComponent(value)]);
  // Error text can echo a request URL: drop this run's secrets and every query value, foreign keys included.
  const scrub = (error: unknown) =>
    secrets
      .reduce((text, secret) => text.replaceAll(secret, "[redacted]"), String(error))
      .replace(/([?&][^=\s&"'#]+)=[^\s&"'#]*/g, "$1=[redacted]");

  // Callbacks go to the web service on loopback and nowhere else.
  world.hook = async ({ url, form, signer }: Hook): Promise<Response> => {
    const target = URL.canParse(url) ? new URL(url) : null;
    if (!target || !LOOPBACK.has(target.hostname) || target.origin !== publicOrigin) {
      world.ledger({ kind: "unrouted", data: target ? logged(target) : { url: "(invalid)" } });
      throw new Error(`hook refused: ${target?.origin ?? "(invalid)"} is not the loopback web service`);
    }
    const sent = { ...logged(target), form, signer };
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      "x-azure-fdid": keys.env["FRONT_DOOR_ID"] ?? "dripworld",
    };
    if (signer === "twilio") {
      headers["x-twilio-signature"] = signature(keys.env["STORED_TWILIO_AUTH_TOKEN"] ?? "", target, form);
    }
    hooks++;
    try {
      const response = await fetch(target, {
        method: "POST",
        headers,
        body: new URLSearchParams(form),
        redirect: "manual",
      });
      world.ledger({ kind: "hook", data: { ...sent, status: response.status } });
      return response;
    } catch (error) {
      const message = scrub(error);
      world.ledger({ kind: "hook", data: { ...sent, error: message } });
      throw new Error(message);
    } finally {
      hooks--;
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const aborted = new AbortController();
    res.on("close", () => aborted.abort());
    const path = req.url ?? "";
    const given = req.headers["x-dw-host"];
    // Only sonar may arrive direct on loopback (SONAR_ENDPOINT); everything else needs a routed host.
    const host = (typeof given === "string" ? given : path.split("?")[0] === "/mcp" ? SONAR_HOST : "").toLowerCase();
    const provider = Object.hasOwn(table, host) && path.startsWith("/") ? table[host] : undefined;
    const base = { host: host.slice(0, 253), method: req.method ?? "", ...shown(path) };
    if (!provider) {
      world.ledger({ kind: "unrouted", data: base });
      res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "unrouted" }));
      return;
    }
    const wanted = credential(host, keys.env, req);
    if (wanted && (!wanted.expected || wanted.given !== wanted.expected)) {
      world.ledger({ kind: "provider", data: { ...base, status: 401, refused: "credential" } });
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "credential" }));
      return;
    }
    let response: Response;
    try {
      const url = `https://${host}${path}`;
      response = await provider(asked(req, url, await bodyOf(req), aborted.signal), host, world);
    } catch (error) {
      world.ledger({ kind: "provider", data: { ...base, status: 500, error: scrub(error) } });
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "provider" }));
      return;
    }
    world.ledger({ kind: "provider", data: { ...base, status: response.status } });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body === null) res.end();
    else await pipeline(Readable.fromWeb(response.body as NodeStream), res).catch(() => undefined);
  };

  const server = createServer((req, res) => {
    requests++;
    handle(req, res)
      .catch(() => res.destroy())
      .finally(() => requests--);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.gatewayPort, "127.0.0.1", resolve);
  });

  return {
    inFlight: () => requests,
    hooksInFlight: () => hooks,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
