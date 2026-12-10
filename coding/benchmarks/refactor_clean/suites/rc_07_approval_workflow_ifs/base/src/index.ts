import { LegacyController } from "./controller.ts";
import type { Actor, Context, Decision, Request, Workflow } from "./model.ts";
export type { Action, Actor, Audit, Decision, Request, Status, Workflow } from "./model.ts";

class ApprovalWorkflowFacade {
  private readonly controller = new LegacyController();

  advance(workflow: Workflow, actor: Actor, request: Request): Decision {
    const context: Context = {
      workflow: workflow,
      actor: actor,
      request: request,
    };
    return this.controller.apply(context);
  }
}
export function advanceWorkflow(workflow: Workflow, actor: Actor, request: Request): Decision {
  const facade = new ApprovalWorkflowFacade();
  const result = facade.advance(workflow, actor, request);
  return result;
}
