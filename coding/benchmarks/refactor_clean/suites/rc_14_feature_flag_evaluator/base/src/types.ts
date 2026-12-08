export type AttributeValue = string | number | boolean;
export type ConditionOperator = "eq" | "neq" | "in" | "not_in" | "contains" | "starts_with" | "ends_with" | "gt" | "gte" | "lt" | "lte";
export interface FlagCondition { readonly attribute: string; readonly op: ConditionOperator; readonly value: AttributeValue | readonly AttributeValue[]; readonly negate?: boolean }
export interface RolloutWeight { readonly variant: string; readonly weight: number }
export type RuleTarget =
  | { readonly kind: "fixed"; readonly variant: string }
  | { readonly kind: "rollout"; readonly salt?: string; readonly weights: readonly RolloutWeight[] };
export interface FlagRule { readonly id: string; readonly conditions: readonly FlagCondition[]; readonly target: RuleTarget }
export interface FlagPrerequisite { readonly flagKey: string; readonly requiredVariant: string }
export interface FlagDefinition {
  readonly key: string;
  readonly enabled: boolean;
  readonly offVariant: string;
  readonly salt?: string;
  readonly prerequisites?: readonly FlagPrerequisite[];
  readonly workspaceOverrides?: Readonly<Record<string, string>>;
  readonly userOverrides?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly rules?: readonly FlagRule[];
  readonly fallthrough: RuleTarget;
}
export interface EvaluationContext {
  readonly workspaceId: string;
  readonly userId: string;
  readonly plan?: string;
  readonly country?: string;
  readonly attributes?: Readonly<Record<string, AttributeValue>>;
}
export type EvaluationReason =
  | "FLAG_NOT_FOUND" | "DISABLED" | "PREREQUISITE_FAILED" | "PREREQUISITE_CYCLE"
  | "USER_OVERRIDE" | "WORKSPACE_OVERRIDE" | "RULE_MATCH" | "FALLTHROUGH" | "ROLLOUT_MISS";
export interface EvaluationResult {
  readonly flagKey: string;
  readonly variant: string | null;
  readonly reason: EvaluationReason;
  readonly ruleId: string | null;
  readonly bucket: number | null;
}
