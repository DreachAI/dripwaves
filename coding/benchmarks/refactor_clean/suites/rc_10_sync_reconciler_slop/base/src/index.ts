import { SyncOrchestrator } from "./orchestrator.ts";
import type { Entry, Input, Policy, Reconciled } from "./model.ts";
export type { Conflict, Entry, Policy, Reconciled } from "./model.ts";

class SyncManager {
  private readonly orchestrator = new SyncOrchestrator();

  run(input: Input): Reconciled {
    if (input.policy !== "local" && input.policy !== "remote" && input.policy !== "newer") {
      throw new RangeError("BAD_POLICY");
    }
    const result = this.orchestrator.calculate(input);
    return result;
  }
}
export function reconcile(
  tenant: string,
  base: readonly Entry[],
  local: readonly Entry[],
  remote: readonly Entry[],
  policy: Policy = "newer",
): Reconciled {
  const input = { tenant: tenant, base: base, local: local, remote: remote, policy: policy };
  const manager = new SyncManager();
  return manager.run(input);
}
