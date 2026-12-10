import type { AttributeValue, EvaluationContext, FlagCondition, RuleTarget } from "./index.ts";

const ENCODER = new TextEncoder();

export function computeBucket(salt: string, workspaceId: string, subjectKey: string): number {
  let hash = 0x811c9dc5;
  for (const b of ENCODER.encode(`${salt}:${workspaceId}:${subjectKey}`)) {
    hash = Math.imul(hash ^ b, 0x01000193) >>> 0;
  }
  return (hash >>> 0) % 10000;
}

const readAttr = (ctx: EvaluationContext, attr: string): AttributeValue | undefined => {
  if (attr === "workspaceId") return ctx.workspaceId;
  if (attr === "userId") return ctx.userId;
  if (attr === "plan") return ctx.plan;
  if (attr === "country") return ctx.country;
  return ctx.attributes && Object.hasOwn(ctx.attributes, attr) ? ctx.attributes[attr] : undefined;
};

export function matchesCondition(cond: FlagCondition, ctx: EvaluationContext): boolean {
  const actual = readAttr(ctx, cond.attribute);
  const expected = cond.value;
  if (cond.op === "gt" || cond.op === "gte" || cond.op === "lt" || cond.op === "lte") {
    if (typeof actual !== "number" || !Number.isFinite(actual) || typeof expected !== "number" || !Number.isFinite(expected)) {
      return false;
    }
    const cmp = cond.op === "gt" ? actual > expected : cond.op === "gte" ? actual >= expected : cond.op === "lt" ? actual < expected : actual <= expected;
    return cond.negate ? !cmp : cmp;
  }
  let matched = false;
  if (actual !== undefined) {
    switch (cond.op) {
      case "eq": matched = !Array.isArray(expected) && actual === expected; break;
      case "neq": matched = !Array.isArray(expected) && actual !== expected; break;
      case "in": matched = Array.isArray(expected) && expected.includes(actual); break;
      case "not_in": matched = Array.isArray(expected) && !expected.includes(actual); break;
      case "contains": matched = typeof actual === "string" && typeof expected === "string" && actual.includes(expected); break;
      case "starts_with": matched = typeof actual === "string" && typeof expected === "string" && actual.startsWith(expected); break;
      case "ends_with": matched = typeof actual === "string" && typeof expected === "string" && actual.endsWith(expected); break;
    }
  }
  return cond.negate ? !matched : matched;
}

export function resolveTarget(
  target: RuleTarget,
  defaultSalt: string,
  offVariant: string,
  ctx: EvaluationContext,
): { readonly variant: string; readonly bucket: number | null; readonly missed: boolean } {
  if (target.kind === "fixed") return { variant: target.variant, bucket: null, missed: false };
  let total = 0;
  for (const w of target.weights) {
    if (!Number.isSafeInteger(w.weight) || w.weight < 0) throw new RangeError("Rollout weights must be non-negative integers");
    total += w.weight;
  }
  if (total > 10000) throw new RangeError("Rollout weights cannot exceed 10000 basis points");
  const bucket = computeBucket(target.salt ?? defaultSalt, ctx.workspaceId, ctx.userId);
  let sum = 0;
  for (const w of target.weights) {
    sum += w.weight;
    if (bucket < sum) return { variant: w.variant, bucket, missed: false };
  }
  return { variant: offVariant, bucket, missed: true };
}
