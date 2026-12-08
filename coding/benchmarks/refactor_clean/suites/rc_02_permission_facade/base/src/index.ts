import { PermissionFacade } from "./facade.ts";
import { ACTIONS } from "./model.ts";
import type { Action, Actor, Decision, Resource } from "./model.ts";
export type { Action, Actor, Decision, Resource } from "./model.ts";

export function decidePermission(actor: Actor, resource: Resource, action: string): Decision {
  const facade = new PermissionFacade();
  const request = { actor: actor, resource: resource, action: action };
  return facade.check(request);
}
export function allowedActions(actor: Actor, resource: Resource): Action[] {
  const actions: Action[] = [];
  for (const action of ACTIONS) {
    const result = decidePermission(actor, resource, action);
    if (result.allowed) {
      actions.push(action);
    }
  }
  return actions;
}
