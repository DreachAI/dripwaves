import type { Decision, PermissionRequest } from "./model.ts";
import { RoleInspector } from "./roles.ts";

export class RequestGuard {
  beforeHandler(request: PermissionRequest): Decision | undefined {
    if (request.actor.tenant !== request.resource.tenant) {
      return { allowed: false, reason: "TENANT" };
    }
    if (request.actor.suspended === true) {
      return { allowed: false, reason: "SUSPENDED" };
    }
    const action = request.action;
    if (action !== "read" && action !== "edit" && action !== "publish" && action !== "archive") {
      return { allowed: false, reason: "UNKNOWN_ACTION" };
    }
    if (request.resource.locked === true && action !== "read") {
      const roles = new RoleInspector();
      const isAdmin = roles.hasAdmin(request.actor);
      if (!isAdmin) {
        return { allowed: false, reason: "LOCKED" };
      }
    }
    return undefined;
  }
}
