import { DeterministicBucketHasher } from "./hasher.ts";
import { RolloutStrategyFactory } from "./rollout.ts";
import { SegmentMatcherEngine } from "./segmentMatcher.ts";
import type {
  AttributeValue, ConditionOperator, EvaluationContext, EvaluationReason, EvaluationResult,
  FlagCondition, FlagDefinition, FlagPrerequisite, FlagRule, RolloutWeight, RuleTarget,
} from "./types.ts";

export type {
  AttributeValue, ConditionOperator, EvaluationContext, EvaluationReason, EvaluationResult,
  FlagCondition, FlagDefinition, FlagPrerequisite, FlagRule, RolloutWeight, RuleTarget,
};

class FeatureFlagManager {
  private readonly matcher = new SegmentMatcherEngine();
  private readonly rolloutFactory = new RolloutStrategyFactory();

  public evaluate(
    flags: Readonly<Record<string, FlagDefinition>>,
    flagKey: string,
    ctx: EvaluationContext,
    stack: Set<string> = new Set(),
  ): EvaluationResult {
    if (ctx.workspaceId.trim().length === 0 || ctx.userId.trim().length === 0) {
      throw new RangeError("workspaceId and userId must be non-empty");
    }
    const flag = Object.hasOwn(flags, flagKey) ? flags[flagKey] : undefined;
    if (flag === undefined) {
      return { flagKey, variant: null, reason: "FLAG_NOT_FOUND", ruleId: null, bucket: null };
    }
    if (!flag.enabled) {
      return { flagKey, variant: flag.offVariant, reason: "DISABLED", ruleId: null, bucket: null };
    }
    if (stack.has(flagKey)) {
      return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_CYCLE", ruleId: null, bucket: null };
    }
    stack.add(flagKey);
    try {
      for (const prereq of flag.prerequisites ?? []) {
        if (stack.has(prereq.flagKey)) {
          return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_CYCLE", ruleId: null, bucket: null };
        }
        const depResult = this.evaluate(flags, prereq.flagKey, ctx, stack);
        if (depResult.reason === "PREREQUISITE_CYCLE") {
          return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_CYCLE", ruleId: null, bucket: null };
        }
        if (depResult.variant !== prereq.requiredVariant) {
          return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_FAILED", ruleId: null, bucket: null };
        }
      }
    } finally {
      stack.delete(flagKey);
    }

    const wsUsers = flag.userOverrides !== undefined && Object.hasOwn(flag.userOverrides, ctx.workspaceId)
      ? flag.userOverrides[ctx.workspaceId] : undefined;
    const userOverride = wsUsers !== undefined && Object.hasOwn(wsUsers, ctx.userId) ? wsUsers[ctx.userId] : undefined;
    if (userOverride !== undefined) {
      return { flagKey, variant: userOverride, reason: "USER_OVERRIDE", ruleId: null, bucket: null };
    }
    const wsOverride = flag.workspaceOverrides !== undefined && Object.hasOwn(flag.workspaceOverrides, ctx.workspaceId)
      ? flag.workspaceOverrides[ctx.workspaceId] : undefined;
    if (wsOverride !== undefined) {
      return { flagKey, variant: wsOverride, reason: "WORKSPACE_OVERRIDE", ruleId: null, bucket: null };
    }

    const defaultSalt = flag.salt ?? flag.key;
    for (const rule of flag.rules ?? []) {
      if (this.matcher.matchesRule(rule, ctx)) {
        const outcome = this.rolloutFactory.resolveTarget(rule.target, defaultSalt, flag.offVariant, ctx);
        return { flagKey, variant: outcome.variant, reason: outcome.missed ? "ROLLOUT_MISS" : "RULE_MATCH", ruleId: rule.id, bucket: outcome.bucket };
      }
    }
    const fallback = this.rolloutFactory.resolveTarget(flag.fallthrough, defaultSalt, flag.offVariant, ctx);
    return { flagKey, variant: fallback.variant, reason: fallback.missed ? "ROLLOUT_MISS" : "FALLTHROUGH", ruleId: null, bucket: fallback.bucket };
  }
}

const DEFAULT_HASHER = new DeterministicBucketHasher();
const DEFAULT_MANAGER = new FeatureFlagManager();

export function computeBucket(salt: string, workspaceId: string, subjectKey: string): number {
  return DEFAULT_HASHER.computeBucket(salt, workspaceId, subjectKey);
}
export function evaluateFlag(flags: Readonly<Record<string, FlagDefinition>>, flagKey: string, ctx: EvaluationContext): EvaluationResult {
  return DEFAULT_MANAGER.evaluate(flags, flagKey, ctx);
}
export function evaluateAllFlags(flags: Readonly<Record<string, FlagDefinition>>, ctx: EvaluationContext): Readonly<Record<string, EvaluationResult>> {
  const results: Record<string, EvaluationResult> = {};
  for (const key of Object.keys(flags).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    results[key] = DEFAULT_MANAGER.evaluate(flags, key, ctx);
  }
  return results;
}
