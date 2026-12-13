// This entrypoint runs only in the isolated world container, never on the host.
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Routes, RunConfig, SandboxKeys, Scenario, StressOptions, World, WorldPorts } from "../contract.ts";
import type { Browse, Stats } from "../browser/contract.ts";
import type { deskOf } from "../cli.ts";
import type { plan } from "../boot/agency.ts";
import type { snapshot } from "../score/agency.ts";
import { validateKeys } from "../boot/keys.ts";
import { routes, startGateway } from "../world/gateway.ts";
import { model } from "../world/providers/model.ts";

type AgencyPlan = ReturnType<typeof plan>;
type AgencyBaseline = Awaited<ReturnType<typeof snapshot>>;
type FinishOps = {
  report: (config: RunConfig, baseline: AgencyBaseline) => Promise<unknown>;
  score: (config: RunConfig) => Promise<{ total: number }>;
};

export function stressScenario(scenario: Scenario, chaos: number): Scenario {
  return { ...scenario, chaos: { ...scenario.chaos, duplicate: chaos, reorder: chaos,
    ambiguousCreate: chaos, hook503: chaos, rate429: chaos } };
}

export function coldStart(scenario: Scenario): void {
  scenario.referrals = [];
  for (const person of scenario.people) person.private.warm = false;
}

export async function agencyWorkspace(runDir: string, mode: string | undefined): Promise<boolean> {
  if (mode !== "browse") return false;
  let raw: string;
  try {
    raw = await readFile(resolve(runDir, "agency.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== "object" || parsed === null || (parsed as { workspace?: unknown }).workspace !== "agency") {
    throw new Error("invalid agency flag");
  }
  return true;
}

export async function finishRun(
  config: RunConfig,
  browse: boolean,
  baseline?: AgencyBaseline,
  ops: FinishOps = {
    report: async (cfg, base) => (await import("../score/agency.ts")).report(cfg, base),
    score: async (cfg) => (await import("../score/score.ts")).score(cfg),
  },
): Promise<void> {
  if (baseline) {
    await ops.report(config, baseline);
    return;
  }
  // score writes the private report itself; publish only its total to the viewer.
  const { total } = await ops.score({ ...config, databaseUrl: "postgres://dw_score@127.0.0.1:3102/postgres" });
  if (browse) {
    const path = resolve(config.runDir, "watch/score.json");
    await writeFile(`${path}.tmp`, JSON.stringify({ total }) + "\n");
    await rename(`${path}.tmp`, path);
  }
}

// Even if a human hires a Worker through the UI, it cannot take a model turn.
export function humanRoutes(): Routes {
  const table = { ...routes };
  for (const host in table) {
    if (table[host] === model) table[host] = async () => Response.json({ error: "human_seat" }, { status: 403 });
  }
  return table;
}

// Count events, including repeated touches, only after the world recorded them.
export function liveStats(ports: WorldPorts): () => Stats {
  const ledger = ports.ledger;
  const counts = { posted: 0, touches: 0, agreed: 0 };
  ports.ledger = (entry) => {
    ledger(entry);
    if (entry.kind === "agreed") counts.agreed++;
    if (entry.kind === "referral") {
      if (entry.data.phase === "posted") counts.posted++;
      if (entry.data.phase === "touch") counts.touches++;
    }
  };
  return () => ({ ...counts });
}

// Without stage handlers the world follows real time. Stop it when the driver ends.
// If the world fails first, the driver is cancelled and has fully settled before the world is stopped.
export async function stressWorld<T>(world: World, drive: (quit: AbortSignal) => Promise<T>, mode = "stress"): Promise<T> {
  const quit = new AbortController();
  const running = world.run().then(() => { throw new Error(`world stopped during ${mode}`); });
  const driving = drive(quit.signal);
  try {
    return await Promise.race([driving, running]);
  } catch (error) {
    quit.abort();
    await Promise.allSettled([driving]);
    throw error;
  } finally {
    await world.stop();
  }
}

async function main(): Promise<void> {
  const config = JSON.parse(await readFile("/run/dw/config.json", "utf8")) as RunConfig;
  const keys = JSON.parse(await readFile("/run/dw/keys.json", "utf8")) as SandboxKeys;
  validateKeys(keys, {});
  const { generate, seedDripdata } = await import("../scenario/generate.ts");
  const { seed } = await import("../boot/seed.ts");
  const { createWorld } = await import("../world/main.ts");
  const mode = process.argv[2];
  const options = mode === "stress" ? JSON.parse(process.argv[3]) as StressOptions : undefined;
  const browse = mode === "browse" ? JSON.parse(await readFile("/run/dw/browse.json", "utf8")) as Browse : undefined;
  const desk = mode === "desk" ? JSON.parse(await readFile("/run/dw/desk-options.json", "utf8")) as ReturnType<typeof deskOf> : undefined;
  if (desk && config.mode !== "rules") throw new Error("desk requires rules mode");
  const generated = generate(config.seed, config.epoch, config.days);
  const scenario = options ? stressScenario(generated, options.chaos) : generated;
  let agency: AgencyPlan | undefined;
  if (browse) {
    coldStart(scenario);
    if (await agencyWorkspace(config.runDir, mode)) {
      const { plan } = await import("../boot/agency.ts");
      agency = plan(scenario);
    }
  }
  await writeFile("/run/dw/scenario.json", JSON.stringify(scenario, null, 2) + "\n");
  await seedDripdata(config, scenario);
  const world = await createWorld(config, scenario, keys, !!browse);
  const gateway = await startGateway(config, keys, world.ports, desk || browse?.seat === "human" ? humanRoutes() : routes);
  world.attachGateway(gateway);
  let driverOwnsStop = false;
  let baseline: AgencyBaseline | undefined;
  try {
    await seed(config, scenario, keys);
    if (agency) {
      const { populate } = await import("../boot/agency.ts");
      await populate(config, agency, keys);
    }
    if (options) {
      const { stress } = await import("../stress/dialer.ts");
      driverOwnsStop = true;
      const report = await stressWorld(world, (quit) => stress(config, options, quit));
      await writeFile("/run/dw/stress.json", JSON.stringify(report, null, 2) + "\n");
      return;
    }
    if (desk) {
      const { deskStaff, door, mintAt } = await import("../world/teammates.ts");
      const { web } = await import("../world/providers/web.ts");
      const { runDesk } = await import("../desk/run.ts");
      const leads = deskStaff(world.ports, desk.leads);
      driverOwnsStop = true;
      const report = await stressWorld(world, (quit) => {
        const signal = AbortSignal.any([quit, AbortSignal.timeout(120_000)]);
        return runDesk(leads, {
          door: door(config.publicUrl, keys.teammateKeys[1], signal),
          mint: mintAt(world.ports),
          web: (req) => web(req, "search.test", world.ports),
        }, { model: desk.model }, signal);
      }, "desk");
      await writeFile("/run/dw/desk.json", JSON.stringify(report, null, 2) + "\n");
    } else if (browse) {
      const { connectBrowser } = await import("../world/teammates.ts");
      const { drive } = await import("../browser/loop.ts");
      const stats = liveStats(world.ports);
      await connectBrowser(browse.seat, keys, world.ports);
      if (agency) {
        const { snapshot } = await import("../score/agency.ts");
        baseline = await snapshot(config);
      }
      driverOwnsStop = true;
      await stressWorld(world, (quit) => drive(config, world.ports, browse, stats, quit), "browse");
    } else {
      const { startTeammates } = await import("../world/teammates.ts");
      await startTeammates(config, scenario, keys, world.ports);
      await world.run();
    }
  } finally {
    if (!driverOwnsStop) await world.stop();
    await gateway.close();
  }
  await finishRun(config, !!browse, baseline);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
