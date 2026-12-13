import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunConfig, SandboxKeys, StressOptions } from "./contract.ts";
import type { Browse } from "./browser/contract.ts";
import { mintKeys, validateKeys } from "./boot/keys.ts";

const root = dirname(fileURLToPath(import.meta.url));
const run = resolve(root, "run");
const project = `dripworld-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`;
const pin = JSON.parse(readFileSync(resolve(root, "pin.json"), "utf8")) as { sha: string };
export function scrubEnv(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(["PATH", "HOME", "USER", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]
    .flatMap((name) => env[name] === undefined ? [] : [[name, env[name]!]]));
}
const childEnv = scrubEnv(process.env);
childEnv.DW_PROJECT = project;
childEnv.DW_SHA = pin.sha;
childEnv.DW_UID = String(process.getuid?.() ?? 1000);
childEnv.DW_GID = String(process.getgid?.() ?? 1000);

function command(program: string, args: string[], capture = false): string {
  const result = spawnSync(program, args, { cwd: root, env: childEnv, encoding: "utf8", stdio: capture ? "pipe" : "inherit" });
  if (result.error || result.status !== 0) throw new Error(`${program} failed: ${result.error?.message ?? result.stderr ?? result.status}`);
  return (result.stdout ?? "").trim();
}

function compose(args: string[], capture = false): string {
  return command("docker", ["compose", "--project-name", project, "-f", resolve(root, "compose.yaml"), ...args], capture);
}

function flags(args: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith("--") || args[i + 1] === undefined || args[i + 1].startsWith("--")) {
      throw new Error("expected --name value");
    }
    const name = args[i].slice(2);
    if (name in result) throw new Error(`duplicate option: ${name}`);
    result[name] = args[i + 1];
  }
  return result;
}

function integer(value: string | undefined, fallback: number, name: string, minimum = 1): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < minimum) throw new Error(`invalid ${name}`);
  return n;
}

export function browseOf(options: Record<string, string>): Browse {
  const seat = options.seat ?? "human";
  const driver = options.driver ?? "manual";
  if (seat !== "human" && seat !== "worker") throw new Error("invalid seat");
  if (driver !== "manual" && driver !== "vision") throw new Error("invalid driver");
  const goal = options.goal?.trim() ?? "You work at a staffing agency. Run your desk.";
  if (!goal) throw new Error("invalid goal");
  const seconds = integer(options.seconds, 900, "seconds");
  if (seconds * 1000 > 2 ** 31 - 1) throw new Error("invalid seconds");
  return { seat, driver, goal, steps: integer(options.steps, 40, "steps"), seconds };
}

export type Workspace = "cold" | "agency";

export function workspaceOf(options: Record<string, string>): Workspace {
  const workspace = options.workspace ?? "cold";
  if (workspace !== "cold" && workspace !== "agency") throw new Error("invalid workspace");
  return workspace;
}

export function deskOf(options: Record<string, string>) {
  const leads = integer(options.leads, 1, "leads");
  if (leads > 5) throw new Error("invalid leads");
  if (options.model !== undefined && !options.model.trim()) throw new Error("invalid model");
  return { leads, model: options.model?.trim() ?? null };
}

export function configOf(options: Record<string, string>, stress = false, browser = false): RunConfig {
  const mode = options.mode ?? "rules";
  if (mode !== "rules" && mode !== "ai") throw new Error("invalid mode");
  const url = options["model-url"] === undefined ? undefined : URL.parse(options["model-url"]);
  if (options["model-url"] !== undefined && (!url || !["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || !url.pathname.replace(/\/+$/, "").endsWith("/v1"))) {
    throw new Error("model URL must be an unauthenticated loopback HTTP(S) endpoint ending in /v1");
  }
  if (mode === "ai" && !url) throw new Error("ai mode requires --model-url");
  const epoch = options.epoch ?? (browser ? new Date().toISOString() :
    stress ? "2026-01-05T18:00:00.000Z" : "2026-01-01T00:00:00.000Z");
  if (!Number.isFinite(Date.parse(epoch)) || new Date(epoch).toISOString() !== epoch) throw new Error("invalid epoch");
  return {
    seed: integer(options.seed, 1, "seed", 0), epoch, days: integer(options.days, browser ? 1 : 90, "days"), mode,
    runDir: "/run/dw", gatewayPort: 3110, webPort: 3100, postgresPort: 3102, blobPort: 3103,
    databaseUrl: "postgres://postgres@127.0.0.1:3102/postgres",
    dripdataUrl: "postgres://postgres@127.0.0.1:3102/dripdata", publicUrl: "http://127.0.0.1:3100",
    offsetFile: "/clock/offset", model: url ? { kind: "local", url: url.href } : { kind: "script" },
  };
}

export function offsetAt(epoch: number, now: number): string {
  const seconds = (epoch - now) / 1000;
  return `${seconds >= 0 ? "+" : ""}${seconds.toFixed(3)}s\n`;
}

export async function browserFiles(dir: string, config: RunConfig, browse?: Browse, workspace: Workspace = "cold"): Promise<void> {
  function publish(name: string, content: string) {
    const path = resolve(dir, name);
    writeFileSync(`${path}.tmp`, content, { mode: 0o600, flag: "wx" });
    renameSync(`${path}.tmp`, path);
  }
  rmSync(resolve(dir, "agency.json"), { force: true });
  if (!browse) return publish("browser.env", "");
  const { generate } = await import("./scenario/generate.ts");
  const [, recruiter] = generate(config.seed, config.epoch, config.days).agency.teammates;
  const ticket = randomBytes(32).toString("hex");
  publish("browser.env", `DW_BROWSER_TICKET=${ticket}\nDW_BROWSER_EMAIL=${recruiter.email}\n`);
  publish("browse.json", JSON.stringify(browse) + "\n");
  if (workspace === "agency") publish("agency.json", JSON.stringify({ workspace }) + "\n");
}

async function up(
  options: Record<string, string>,
  stress: boolean,
  browse?: Browse,
  desk?: ReturnType<typeof deskOf>,
  workspace: Workspace = "cold",
): Promise<void> {
  const config = configOf(options, stress, !!browse);
  const keys = mintKeys();
  validateKeys(keys, childEnv);
  const source = resolve(options.source ?? process.env.DRIP_SOURCE ?? "");
  if (!options.source && !process.env.DRIP_SOURCE) throw new Error("set DRIP_SOURCE or pass --source with the pinned v2 checkout");
  const sha = command("git", ["-C", source, "rev-parse", "HEAD"], true);
  if (sha !== pin.sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error("v2 source does not match pin");
  if (command("git", ["-C", source, "status", "--porcelain", "--untracked-files=no"], true)) throw new Error("v2 source has tracked changes");
  // A compose project with running containers must never lose its private run data.
  if (command("docker", ["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`], true)) {
    throw new Error("stack already exists; down before up");
  }
  rmSync(run, { recursive: true, force: true });
  mkdirSync(resolve(run, "source"), { recursive: true, mode: 0o700 });
  mkdirSync(resolve(run, "clock"), { mode: 0o777 });
  chmodSync(resolve(run, "clock"), 0o777);
  writeFileSync(resolve(run, "keys.json"), JSON.stringify(keys), { mode: 0o600 });
  writeFileSync(resolve(run, "keys.env"), Object.entries(keys.env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
  writeFileSync(resolve(run, "config.json"), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  if (desk) writeFileSync(resolve(run, "desk-options.json"), JSON.stringify(desk) + "\n", { mode: 0o600 });
  const archive = resolve(run, "source.tar");
  command("git", ["-C", source, "archive", "--format=tar", `--output=${archive}`, sha]);
  command("tar", ["-xf", archive, "-C", resolve(run, "source")]);
  rmSync(archive);
  if (browse) {
    const { prepare } = await import("./browser/login.ts");
    await prepare(resolve(run, "source"));
  }
  await browserFiles(run, config, browse, workspace);
  command("docker", ["build", "-f", resolve(run, "source/infra/azure/Dockerfile"), "-t", `${project}-base`, resolve(run, "source")]);
  const baseId = command("docker", ["image", "inspect", "--format", "{{.Id}}", `${project}-base`], true);
  command("docker", ["build", "--pull=false", "-f", "image/Dockerfile", "--build-arg", `BASE_IMAGE=${project}-base`,
    "--build-arg", `BROWSER=${!!browse}`, "-t", `${project}-app`, "."]);
  command("docker", ["build", "-f", "image/Dockerfile.postgres", "-t", `${project}-postgres`, "."]);
  const imageId = command("docker", ["image", "inspect", "--format", "{{.Id}}", `${project}-app`], true);
  writeFileSync(resolve(run, "image.json"), JSON.stringify({ sha, baseId, imageId }, null, 2) + "\n", { mode: 0o600 });
  writeFileSync(resolve(run, "clock/offset"), offsetAt(Date.parse(config.epoch), Date.now()), { mode: 0o666 });
  chmodSync(resolve(run, "clock/offset"), 0o666);
  compose(["up", "-d", "--wait"]);
  compose(["exec", "-T", "world", "node", "/dw/image/isolation.mjs"]);
  for (let attempt = 0; attempt < 120; attempt++) {
    if (!compose(["ps", "-q", "worker"], true)) throw new Error("worker stopped during startup");
    const logs = compose(["logs", "--no-color", "--no-log-prefix", "worker"], true);
    if (logs.split("\n").some((line) => {
      try { return JSON.parse(line).event === "worker"; } catch { return false; }
    })) return;
    await sleep(500);
  }
  throw new Error("worker did not report startup");
}

export async function main(args: string[]): Promise<void> {
  const [action, ...rest] = args;
  if (action === "down") {
    if (rest.length) throw new Error("down takes no options");
    compose(["down", "--remove-orphans"]);
    return;
  }
  const stress = action === "stress";
  if (!["up", "run", "browse", "stress", "desk"].includes(action ?? "")) throw new Error("expected up, down, run, browse, desk or stress dialer");
  if (stress && rest.shift() !== "dialer") throw new Error("expected stress dialer");
  const options = flags(rest);
  const browser = action === "browse" || (action === "up" && options.driver !== undefined);
  const desk = action === "desk" || (action === "up" && (options.leads !== undefined || options.model !== undefined));
  const allowed = desk ? ["source", "seed", "leads", "model"] :
    ["source", "seed", "epoch", "days", "mode", "model-url", ...(stress ? ["reps", "lines", "calls", "chaos"] : []),
    ...(browser ? ["driver", "seat", "goal", "steps", "seconds", "workspace"] : [])];
  for (const name of Object.keys(options)) if (!allowed.includes(name)) throw new Error(`unknown option: ${name}`);
  let stressOptions: StressOptions | undefined;
  if (stress) {
    const chaos = Number(options.chaos ?? "0.2");
    if (!Number.isFinite(chaos) || chaos < 0 || chaos > 1) throw new Error("invalid chaos");
    stressOptions = { reps: integer(options.reps, 3, "reps"), lines: integer(options.lines, 5, "lines"),
      calls: integer(options.calls, 2000, "calls"), chaos };
  }
  await up(options, stress, browser ? browseOf(options) : undefined, desk ? deskOf(options) : undefined,
    browser ? workspaceOf(options) : "cold");
  if (action !== "up") {
    const keys = JSON.parse(readFileSync(resolve(run, "keys.json"), "utf8")) as SandboxKeys;
    validateKeys(keys, childEnv);
    compose(["exec", "-T", "world", "node", "/dw/image/run.ts", action, ...(stressOptions ? [JSON.stringify(stressOptions)] : [])]);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
