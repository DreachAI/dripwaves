import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { defineConfig } from "vitest/config";
import MODULES from "./style/modules.json" with { type: "json" };

const WORKER_BYTES = 1_250_000_000;
const WORKERS_MAX = 4;

function memoryBudget(): number {
  try {
    const limit = Number(readFileSync("/sys/fs/cgroup/memory.max", "utf8"));
    return Number.isFinite(limit) ? Math.min(limit, totalmem()) : totalmem();
  } catch {
    return totalmem();
  }
}

export default defineConfig({
  root: import.meta.dirname,
  test: {
    pool: "forks",
    isolate: true,
    maxWorkers: Math.max(1, Math.min(WORKERS_MAX, Math.floor(memoryBudget() / WORKER_BYTES))),
    restoreMocks: true,
    unstubGlobals: true,
    expect: { requireAssertions: true },
    testTimeout: 10_000,
    projects: [
      ...MODULES.map((name) => ({ test: { name, include: [`${name}/test/*.test.ts`] } })),
      { test: { name: "web", include: ["apps/web/test/*.test.ts"] } },
      { test: { name: "style", include: ["style/test/*.test.ts"] } },
    ],
  },
});
