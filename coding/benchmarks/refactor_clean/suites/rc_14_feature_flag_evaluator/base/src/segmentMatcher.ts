import type { AttributeValue, EvaluationContext, FlagCondition, FlagRule } from "./types.ts";

export class ContextAttributeResolver {
  public resolve(ctx: EvaluationContext, attribute: string): AttributeValue | undefined {
    if (attribute === "workspaceId") return ctx.workspaceId;
    if (attribute === "userId") return ctx.userId;
    if (attribute === "plan") return ctx.plan;
    if (attribute === "country") return ctx.country;
    if (ctx.attributes !== undefined && Object.hasOwn(ctx.attributes, attribute)) {
      return ctx.attributes[attribute];
    }
    return undefined;
  }
}

export class SegmentMatcherEngine {
  private readonly resolver = new ContextAttributeResolver();

  public matchesRule(rule: FlagRule, ctx: EvaluationContext): boolean {
    for (const condition of rule.conditions) {
      if (!this.matchesCondition(condition, ctx)) {
        return false;
      }
    }
    return true;
  }

  public matchesCondition(condition: FlagCondition, ctx: EvaluationContext): boolean {
    const actual = this.resolver.resolve(ctx, condition.attribute);
    let base = false;
    if (actual !== undefined) {
      base = this.evaluateOperator(condition, actual);
    }
    if (
      condition.op === "gt" ||
      condition.op === "gte" ||
      condition.op === "lt" ||
      condition.op === "lte"
    ) {
      if (typeof actual !== "number" || !Number.isFinite(actual)) {
        return false;
      }
      if (typeof condition.value !== "number" || !Number.isFinite(condition.value)) {
        return false;
      }
    }
    return condition.negate === true ? !base : base;
  }

  private evaluateOperator(condition: FlagCondition, actual: AttributeValue): boolean {
    const expected = condition.value;
    switch (condition.op) {
      case "eq":
        return !Array.isArray(expected) && actual === expected;
      case "neq":
        return !Array.isArray(expected) && actual !== expected;
      case "in":
        return Array.isArray(expected) && expected.includes(actual);
      case "not_in":
        return Array.isArray(expected) && !expected.includes(actual);
      case "contains":
        return typeof actual === "string" && typeof expected === "string" && actual.includes(expected);
      case "starts_with":
        return typeof actual === "string" && typeof expected === "string" && actual.startsWith(expected);
      case "ends_with":
        return typeof actual === "string" && typeof expected === "string" && actual.endsWith(expected);
      case "gt":
        return typeof actual === "number" && typeof expected === "number" && actual > expected;
      case "gte":
        return typeof actual === "number" && typeof expected === "number" && actual >= expected;
      case "lt":
        return typeof actual === "number" && typeof expected === "number" && actual < expected;
      case "lte":
        return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    }
  }
}
