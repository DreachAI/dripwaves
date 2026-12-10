import { TokenBucket } from "./bucket.ts";
import type { Balance, Rate, Withdrawal } from "./bucket.ts";

export interface Lane {
  readonly name: string;
  readonly rate: Rate;
}

type Clock = () => number;

/** Work lanes are independent; timestamps are sampled at each planning operation. */
export class LanePlanner {
  private readonly lanes = new Map<string, TokenBucket>();

  constructor(private readonly clock: Clock, lanes: Iterable<Lane> = []) {
    const now = clock();
    for (const lane of lanes) {
      this.register(lane, now);
    }
  }

  add(lane: Lane): void {
    this.register(lane, this.clock());
  }

  remove(name: string): boolean {
    return this.lanes.delete(name);
  }

  available(name: string): Balance {
    return this.bucket(name).balance(this.clock());
  }

  plan(name: string, workUnits: bigint): Withdrawal {
    return this.bucket(name).take(workUnits, this.clock());
  }

  private register(lane: Lane, now: number): void {
    if (!lane.name.trim() || this.lanes.has(lane.name)) {
      throw new RangeError("work lane name unavailable");
    }
    this.lanes.set(lane.name, new TokenBucket(lane.rate, now));
  }

  private bucket(name: string): TokenBucket {
    const bucket = this.lanes.get(name);
    if (!bucket) {
      throw new RangeError("unknown work lane");
    }
    return bucket;
  }
}
