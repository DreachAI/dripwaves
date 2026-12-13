// This entrypoint runs only in the isolated world container, never on the host.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunConfig, SandboxKeys, Scenario, StressOptions, StressReport, World } from "../contract.ts";
import { validateKeys } from "../boot/keys.ts";

export function stressScenario(scenario: Scenario, chaos: number): Scenario {
  return { ...scenario, chaos: { ...scenario.chaos, duplicate: chaos, reorder: chaos,
    ambiguousCreate: chaos, hook503: chaos, rate429: chaos } };
}

// With no teammates registered, the world processes events without jumping time.
// Stop it when the driver ends; waiting for its 90-day horizon would hang stress.
// If the world fails first, the driver is cancelled and has fully settled before the world is stopped.
export async function stressWorld(world: World, drive: (quit: AbortSignal) => Promise<StressReport>): Promise<StressReport> {
  const quit = new AbortController();
  const running = world.run().then(() => { throw new Error("world stopped during stress"); });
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
  const { routes, startGateway } = await import("../world/gateway.ts");
  const options = process.argv[2] === "stress" ? JSON.parse(process.argv[3]) as StressOptions : undefined;
  const generated = generate(config.seed, config.epoch, config.days);
  const scenario = options ? stressScenario(generated, options.chaos) : generated;
  await writeFile("/run/dw/scenario.json", JSON.stringify(scenario, null, 2) + "\n");
  await seedDripdata(config, scenario);
  const world = await createWorld(config, scenario, keys);
  const gateway = await startGateway(config, keys, world.ports, routes);
  world.attachGateway(gateway);
  let stopped = false;
  try {
    await seed(config, scenario, keys);
    if (options) {
      const { stress } = await import("../stress/dialer.ts");
      const report = await stressWorld(world, (quit) => stress(config, options, quit));
      stopped = true;
      await writeFile("/run/dw/stress.json", JSON.stringify(report, null, 2) + "\n");
    } else {
      const { startTeammates } = await import("../world/teammates.ts");
      await startTeammates(config, scenario, keys, world.ports);
      await world.run();
      await world.stop();
      stopped = true;
      const { score } = await import("../score/score.ts");
      const scoreConfig = { ...config, databaseUrl: "postgres://dw_score@127.0.0.1:3102/postgres" };
      await writeFile("/run/dw/score.json", JSON.stringify(await score(scoreConfig), null, 2) + "\n");
    }
  } finally {
    if (!stopped) await world.stop();
    await gateway.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
