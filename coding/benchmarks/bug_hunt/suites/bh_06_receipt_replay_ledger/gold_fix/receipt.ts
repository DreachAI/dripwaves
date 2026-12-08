export interface Command {
  readonly requestKey: string;
  readonly action: string;
}

export interface Usage {
  readonly requestKey: string;
  readonly meter: string;
  readonly units: bigint;
  readonly unitCents: bigint;
}

export interface Receipt {
  readonly sequence: number;
  readonly kind: "command" | "usage";
  readonly requestKey: string;
  readonly detail: {
    readonly label: string;
    readonly units: bigint;
    readonly cents: bigint;
  };
}

export type DraftReceipt = Omit<Receipt, "sequence">;

export function commandReceipt(command: Command): DraftReceipt {
  if (!command.action.trim()) {
    throw new RangeError("command must identify an action");
  }
  return {
    kind: "command",
    requestKey: command.requestKey,
    detail: { label: command.action, units: 0n, cents: 0n },
  };
}

export function usageReceipt(usage: Usage): DraftReceipt {
  if (!usage.meter.trim() || usage.units <= 0n || usage.unitCents < 0n) {
    throw new RangeError("usage must identify a meter and bill positive units");
  }
  return {
    kind: "usage",
    requestKey: usage.requestKey,
    detail: { label: usage.meter, units: usage.units, cents: usage.units * usage.unitCents },
  };
}

export function copy(receipt: Receipt): Receipt {
  return { ...receipt, detail: { ...receipt.detail } };
}
