import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { WatchEvent } from "../browser/contract.ts";

const HOST = "127.0.0.1";
export const DEFAULT_PORT = 4178;
const VIEWER_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_WATCH = resolve(VIEWER_DIR, "..", "run", "watch");
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "content-security-policy": CSP,
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

const ASSETS: Record<string, readonly [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

const browseSchema = z.object({
  seat: z.enum(["human", "worker"]),
  driver: z.enum(["manual", "vision"]),
  goal: z.string(),
  steps: z.int().min(1),
  seconds: z.int().min(1),
});

const statsSchema = z.object({
  posted: z.int().nonnegative(),
  touches: z.int().nonnegative(),
  agreed: z.int().nonnegative(),
  total: z.number().optional(),
});

const watchEventSchema = z.object({
  seq: z.int().min(1),
  ms: z.int().nonnegative(),
  kind: z.enum(["start", "frame", "input", "end"]),
  frame: z.int().nonnegative(),
  step: z.int().nonnegative(),
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  down: z.boolean(),
  tab: z.int().nonnegative(),
  tabs: z.int().nonnegative(),
  op: z.enum([
    "move", "click", "doubleClick", "drag", "wheel", "type", "key", "tab", "new", "close", "wait", "done",
  ]).optional(),
  count: z.int().nonnegative().optional(),
  dx: z.int().optional(),
  dy: z.int().optional(),
  status: z.string().optional(),
  stats: statsSchema.optional(),
  options: browseSchema.optional(),
});

export interface ViewerOptions {
  port?: number;
  assetsDir?: string;
}

export interface ViewerServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

type Opened = { ok: true; fd: FileHandle; stat: Stats } | { ok: false; status: 403 | 404 };
type ReadResult = { ok: true; data: Buffer } | { ok: false; status: 403 | 404 };
type EventCache = { dev: number; ino: number; offset: number; maxSeq: number; events: WatchEvent[] };

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

async function assertRoot(dir: string, allowMissing: boolean): Promise<void> {
  try {
    const stat = await lstat(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`not a real directory: ${dir}`);
  } catch (error) {
    if (allowMissing && errorCode(error) === "ENOENT") return;
    throw error;
  }
}

async function openRegular(root: string, name: string): Promise<Opened> {
  if (!name || name.includes("/") || name.includes("\\") || name.includes("\0") || name === "." || name === "..") {
    return { ok: false, status: 404 };
  }
  let rootStat: Stats;
  try {
    rootStat = await lstat(root);
  } catch (error) {
    return { ok: false, status: errorCode(error) === "ENOENT" ? 404 : 403 };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { ok: false, status: 403 };
  const target = join(root, name);
  let fd: FileHandle;
  try {
    fd = await open(target, OPEN_FLAGS);
  } catch (error) {
    return { ok: false, status: errorCode(error) === "ENOENT" ? 404 : 403 };
  }
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1) {
      await fd.close();
      return { ok: false, status: 403 };
    }
    const after = await lstat(root);
    if (after.isSymbolicLink() || !after.isDirectory() || after.dev !== rootStat.dev || after.ino !== rootStat.ino) {
      await fd.close();
      return { ok: false, status: 403 };
    }
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
    if (realTarget !== join(realRoot, name)) {
      await fd.close();
      return { ok: false, status: 403 };
    }
    return { ok: true, fd, stat };
  } catch (error) {
    await fd.close().catch(() => undefined);
    return { ok: false, status: errorCode(error) === "ENOENT" ? 404 : 403 };
  }
}

async function readRegular(root: string, name: string): Promise<ReadResult> {
  const opened = await openRegular(root, name);
  if (!opened.ok) return opened;
  try {
    return { ok: true, data: await opened.fd.readFile() };
  } catch (error) {
    return { ok: false, status: errorCode(error) === "ENOENT" ? 404 : 403 };
  } finally {
    await opened.fd.close().catch(() => undefined);
  }
}

function parseEvent(line: string): WatchEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const result = watchEventSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

function parseAfter(search: string): number | null {
  if (search === "") return 0;
  const match = /^after=(0|[1-9]\d*)$/.exec(search);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

function send(
  res: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, { ...SECURITY_HEADERS, ...extra, "content-type": type }).end(body);
}

function sendError(res: ServerResponse, status: number, extra: Record<string, string> = {}): void {
  send(res, status, "text/plain; charset=utf-8", "", extra);
}

export function parseArgs(argv: string[], defaultWatch = DEFAULT_WATCH): { watchDir: string; port: number } {
  let watchDir: string | undefined;
  let port: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--port") {
      if (port !== undefined) throw new Error("duplicate option: --port");
      const raw = argv[++i];
      if (raw === undefined || !/^(?:0|[1-9]\d*)$/.test(raw)) throw new Error("invalid port");
      const n = Number(raw);
      if (!Number.isSafeInteger(n) || n < 0 || n > 65535) throw new Error("invalid port");
      port = n;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      if (watchDir !== undefined) throw new Error("expected at most one watch directory");
      watchDir = arg;
    }
  }
  return { watchDir: resolve(watchDir ?? defaultWatch), port: port ?? DEFAULT_PORT };
}

export async function startViewer(watchDir = DEFAULT_WATCH, options: ViewerOptions = {}): Promise<ViewerServer> {
  const port = options.port ?? DEFAULT_PORT;
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error("invalid port");
  const watchRoot = resolve(watchDir);
  const assetsRoot = resolve(options.assetsDir ?? VIEWER_DIR);
  await assertRoot(assetsRoot, false);
  await assertRoot(watchRoot, true);

  let cache: EventCache | null = null;
  let queue: Promise<void> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work);
    queue = run.then(() => undefined, () => undefined);
    return run;
  };

  const readEvents = (after: number) =>
    serialize(async (): Promise<{ status: 200; events: WatchEvent[] } | { status: 403 }> => {
      const opened = await openRegular(watchRoot, "events.jsonl");
      if (!opened.ok) {
        cache = null;
        return opened.status === 404 ? { status: 200, events: [] } : { status: 403 };
      }
      try {
        const { dev, ino, size } = opened.stat;
        if (!cache || cache.dev !== dev || cache.ino !== ino || size < cache.offset) {
          cache = { dev, ino, offset: 0, maxSeq: 0, events: [] };
        }
        if (size > cache.offset) {
          const len = size - cache.offset;
          const buf = Buffer.alloc(len);
          let filled = 0;
          while (filled < len) {
            const { bytesRead } = await opened.fd.read(buf, filled, len - filled, cache.offset + filled);
            if (bytesRead === 0) break;
            filled += bytesRead;
          }
          const chunk = buf.subarray(0, filled);
          const lastNl = chunk.lastIndexOf(0x0a);
          if (lastNl >= 0) {
            const text = chunk.subarray(0, lastNl).toString("utf8");
            cache.offset += lastNl + 1;
            for (const rawLine of text.split("\n")) {
              const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
              if (!line) continue;
              const event = parseEvent(line);
              if (event) {
                cache.events.push(event);
                if (event.seq > cache.maxSeq) cache.maxSeq = event.seq;
              }
            }
          }
        }
        if (cache.events.length === 0 || after >= cache.maxSeq) return { status: 200, events: [] };
        return {
          status: 200,
          events: after === 0 ? cache.events.slice() : cache.events.filter((event) => event.seq > after),
        };
      } finally {
        await opened.fd.close().catch(() => undefined);
      }
    });

  let allowedHosts = new Set<string>();

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const host = req.headers.host?.toLowerCase();
    if (!host || !allowedHosts.has(host)) return sendError(res, 403);
    const origin = req.headers.origin;
    if (origin !== undefined && origin.toLowerCase() !== `http://${host}`) return sendError(res, 403);
    if (req.method !== "GET") return sendError(res, 405, { allow: "GET" });

    const raw = req.url ?? "";
    if (!raw.startsWith("/")) return sendError(res, 400);
    const q = raw.indexOf("?");
    const pathname = q < 0 ? raw : raw.slice(0, q);
    const search = q < 0 ? "" : raw.slice(q + 1);

    if (Object.hasOwn(ASSETS, pathname)) {
      if (search !== "") return sendError(res, 400);
      const [file, type] = ASSETS[pathname]!;
      const result = await readRegular(assetsRoot, file);
      if (!result.ok) return sendError(res, result.status);
      return send(res, 200, type, result.data);
    }

    if (pathname === "/events") {
      const after = parseAfter(search);
      if (after === null) return sendError(res, 400);
      const result = await readEvents(after);
      if (result.status === 403) return sendError(res, 403);
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify(result.events));
    }

    if (pathname === "/score.json") {
      if (search !== "") return sendError(res, 400);
      const result = await readRegular(watchRoot, "score.json");
      if (!result.ok) return sendError(res, result.status);
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.data.toString("utf8"));
      } catch {
        return sendError(res, 404);
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return sendError(res, 404);
      const total = (parsed as Record<string, unknown>).total;
      if (typeof total !== "number" || !Number.isFinite(total)) return sendError(res, 404);
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ total }));
    }

    const frameMatch = /^\/frames\/([1-9]\d*)\.jpg$/.exec(pathname);
    if (frameMatch) {
      if (search !== "") return sendError(res, 400);
      const frame = Number(frameMatch[1]);
      if (!Number.isSafeInteger(frame)) return sendError(res, 404);
      const result = await readRegular(watchRoot, `${frame}.jpg`);
      if (!result.ok) return sendError(res, result.status);
      return send(res, 200, "image/jpeg", result.data);
    }

    return sendError(res, 404);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendError(res, 500);
      else res.destroy();
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, HOST, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("failed to determine bound viewer address");
  }
  const boundPort = address.port;
  allowedHosts = new Set([`${HOST}:${boundPort}`, `localhost:${boundPort}`]);

  return {
    port: boundPort,
    url: `http://${HOST}:${boundPort}/`,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      }),
  };
}

export async function main(argv: string[]): Promise<ViewerServer> {
  const { watchDir, port } = parseArgs(argv);
  return startViewer(watchDir, { port });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((viewer) => {
      console.log(viewer.url);
      const stop = () => {
        void viewer.close().finally(() => process.exit(0));
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
