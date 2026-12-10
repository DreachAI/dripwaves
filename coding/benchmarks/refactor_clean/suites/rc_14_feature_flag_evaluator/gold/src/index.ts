import { computeBucket, matchesCondition, resolveTarget } from "./eval.ts";

export { computeBucket };
export type AttributeValue = string | number | boolean;
export type ConditionOperator = "eq" | "neq" | "in" | "not_in" | "contains" | "starts_with" | "ends_with" | "gt" | "gte" | "lt" | "lte";
export interface FlagCondition { readonly attribute: string; readonly op: ConditionOperator; readonly value: AttributeValue | readonly AttributeValue[]; readonly negate?: boolean }
export interface RolloutWeight { readonly variant: string; readonly weight: number }
export type RuleTarget = { readonly kind: "fixed"; readonly variant: string } | { readonly kind: "rollout"; readonly salt?: string; readonly weights: readonly RolloutWeight[] };
export interface FlagRule { readonly id: string; readonly conditions: readonly FlagCondition[]; readonly target: RuleTarget }
export interface FlagPrerequisite { readonly flagKey: string; readonly requiredVariant: string }
export interface FlagDefinition {
  readonly key: string; readonly enabled: boolean; readonly offVariant: string; readonly salt?: string;
  readonly prerequisites?: readonly FlagPrerequisite[];
  readonly workspaceOverrides?: Readonly<Record<string, string>>;
  readonly userOverrides?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly rules?: readonly FlagRule[]; readonly fallthrough: RuleTarget;
}
export interface EvaluationContext {
  readonly workspaceId: string; readonly userId: string; readonly plan?: string;
  readonly country?: string; readonly attributes?: Readonly<Record<string, AttributeValue>>;
}
export type EvaluationReason =
  | "FLAG_NOT_FOUND" | "DISABLED" | "PREREQUISITE_FAILED" | "PREREQUISITE_CYCLE"
  | "USER_OVERRIDE" | "WORKSPACE_OVERRIDE" | "RULE_MATCH" | "FALLTHROUGH" | "ROLLOUT_MISS";
export interface EvaluationResult {
  readonly flagKey: string; readonly variant: string | null; readonly reason: EvaluationReason;
  readonly ruleId: string | null; readonly bucket: number | null;
}

const own = <T>(rec: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  rec !== undefined && Object.hasOwn(rec, key) ? rec[key] : undefined;

const evalOne = (flags: Readonly<Record<string, FlagDefinition>>, flagKey: string, ctx: EvaluationContext, stack: Set<string>): EvaluationResult => {
  if (!ctx.workspaceId.trim() || !ctx.userId.trim()) throw new RangeError("workspaceId and userId must be non-empty");
  const flag = own(flags, flagKey);
  if (!flag) return { flagKey, variant: null, reason: "FLAG_NOT_FOUND", ruleId: null, bucket: null };
  if (!flag.enabled) return { flagKey, variant: flag.offVariant, reason: "DISABLED", ruleId: null, bucket: null };
  if (stack.has(flagKey)) return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_CYCLE", ruleId: null, bucket: null };

  stack.add(flagKey);
  try {
    for (const p of flag.prerequisites ?? []) {
      if (stack.has(p.flagKey)) return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_CYCLE", ruleId: null, bucket: null };
      const dep = evalOne(flags, p.flagKey, ctx, stack);
      if (dep.reason === "PREREQUISITE_CYCLE") return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_CYCLE", ruleId: null, bucket: null };
      if (dep.variant !== p.requiredVariant) return { flagKey, variant: flag.offVariant, reason: "PREREQUISITE_FAILED", ruleId: null, bucket: null };
    }
  } finally {
    stack.delete(flagKey);
  }

  const userOv = own(own(flag.userOverrides, ctx.workspaceId), ctx.userId);
  if (userOv !== undefined) return { flagKey, variant: userOv, reason: "USER_OVERRIDE", ruleId: null, bucket: null };
  const wsOv = own(flag.workspaceOverrides, ctx.workspaceId);
  if (wsOv !== undefined) return { flagKey, variant: wsOv, reason: "WORKSPACE_OVERRIDE", ruleId: null, bucket: null };

  const salt = flag.salt ?? flag.key;
  for (const rule of flag.rules ?? []) {
    if (rule.conditions.every((c) => matchesCondition(c, ctx))) {
      const out = resolveTarget(rule.target, salt, flag.offVariant, ctx);
      return { flagKey, variant: out.variant, reason: out.missed ? "ROLLOUT_MISS" : "RULE_MATCH", ruleId: rule.id, bucket: out.bucket };
    }
  }
  const out = resolveTarget(flag.fallthrough, salt, flag.offVariant, ctx);
  return { flagKey, variant: out.variant, reason: out.missed ? "ROLLOUT_MISS" : "FALLTHROUGH", ruleId: null, bucket: out.bucket };
};

export function evaluateFlag(flags: Readonly<Record<string, FlagDefinition>>, flagKey: string, ctx: EvaluationContext): EvaluationResult {
  return evalOne(flags, flagKey, ctx, new Set());
}

export function evaluateAllFlags(flags: Readonly<Record<string, FlagDefinition>>, ctx: EvaluationContext): Readonly<Record<string, EvaluationResult>> {
  const out: Record<string, EvaluationResult> = {};
  for (const key of Object.keys(flags).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) out[key] = evalOne(flags, key, ctx, new Set());
  return out;
}
