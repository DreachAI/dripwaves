import type { Command, DraftReceipt, Receipt, Usage } from "./receipt.ts";
import { commandReceipt, copy, usageReceipt } from "./receipt.ts";

export interface MeterRollup {
  readonly meter: string;
  readonly units: bigint;
  readonly cents: bigint;
}

export interface LedgerReport {
  readonly commands: number;
  readonly charges: number;
  readonly billableCents: bigint;
  readonly meters: readonly MeterRollup[];
}

export class ReceiptLedger {
  private readonly journal: Receipt[] = [];
  private readonly byKey = new Map<string, Receipt>();

  recordCommand(command: Command): Receipt {
    return this.append(commandReceipt(command));
  }

  recordUsage(usage: Usage): Receipt {
    return this.append(usageReceipt(usage));
  }

  history(afterSequence = 0): readonly Receipt[] {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      throw new RangeError("sequence must be a nonnegative safe integer");
    }
    return this.journal.slice(afterSequence).map(copy);
  }

  report(): LedgerReport {
    const meters = new Map<string, MeterRollup>();
    let commands = 0;
    let charges = 0;
    let billableCents = 0n;
    for (const receipt of this.journal) {
      if (receipt.kind === "command") {
        commands++;
        continue;
      }
      const { label, units, cents } = receipt.detail;
      const prior = meters.get(label);
      meters.set(label, {
        meter: label,
        units: (prior?.units ?? 0n) + units,
        cents: (prior?.cents ?? 0n) + cents,
      });
      billableCents += cents;
      charges++;
    }
    return { commands, charges, billableCents, meters: [...meters.values()] };
  }

  private append(draft: DraftReceipt): Receipt {
    const key = draft.requestKey.trim() ? JSON.stringify([draft.kind, draft.requestKey]) : undefined;
    const existing = key === undefined ? undefined : this.byKey.get(key);
    if (existing) {
      return copy(existing);
    }
    const receipt = { ...draft, sequence: this.journal.length + 1 };
    this.journal.push(receipt);
    if (key !== undefined) {
      this.byKey.set(key, receipt);
    }
    return copy(receipt);
  }
}
