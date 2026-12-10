import { DeterministicBucketHasher } from "./hasher.ts";
import type { EvaluationContext, RolloutWeight, RuleTarget } from "./types.ts";

export interface RolloutOutcome {
  readonly variant: string;
  readonly bucket: number | null;
  readonly missed: boolean;
}

export class FixedVariantStrategy {
  private readonly variant: string;

  public constructor(variant: string) {
    this.variant = variant;
  }

  public select(): RolloutOutcome {
    return { variant: this.variant, bucket: null, missed: false };
  }
}

export class PercentageRolloutStrategy {
  private readonly weights: readonly RolloutWeight[];
  private readonly salt: string;
  private readonly offVariant: string;
  private readonly hasher: DeterministicBucketHasher;

  public constructor(
    weights: readonly RolloutWeight[],
    salt: string,
    offVariant: string,
    hasher: DeterministicBucketHasher,
  ) {
    this.weights = weights;
    this.salt = salt;
    this.offVariant = offVariant;
    this.hasher = hasher;
  }

  public select(ctx: EvaluationContext): RolloutOutcome {
    let total = 0;
    for (const item of this.weights) {
      if (!Number.isSafeInteger(item.weight) || item.weight < 0) {
        throw new RangeError("Rollout weights must be non-negative integers");
      }
      total += item.weight;
    }
    if (total > 10000) {
      throw new RangeError("Rollout weights cannot exceed 10000 basis points");
    }
    const bucket = this.hasher.computeBucket(this.salt, ctx.workspaceId, ctx.userId);
    let cumulative = 0;
    for (const item of this.weights) {
      cumulative += item.weight;
      if (bucket < cumulative) {
        return { variant: item.variant, bucket, missed: false };
      }
    }
    return { variant: this.offVariant, bucket, missed: true };
  }
}

export class RolloutStrategyFactory {
  private readonly hasher = new DeterministicBucketHasher();

  public resolveTarget(
    target: RuleTarget,
    defaultSalt: string,
    offVariant: string,
    ctx: EvaluationContext,
  ): RolloutOutcome {
    if (target.kind === "fixed") {
      return new FixedVariantStrategy(target.variant).select();
    }
    const salt = target.salt ?? defaultSalt;
    return new PercentageRolloutStrategy(target.weights, salt, offVariant, this.hasher).select(ctx);
  }
}
