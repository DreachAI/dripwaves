import { RequestGuard } from "./guards.ts";
import { CapabilityHandler } from "./handlers.ts";
import type { Decision, PermissionRequest } from "./model.ts";

export class PermissionFacade {
  private readonly guard = new RequestGuard();
  private readonly handler = new CapabilityHandler();

  check(request: PermissionRequest): Decision {
    const precondition = this.guard.beforeHandler(request);
    if (precondition !== undefined) {
      return precondition;
    }
    let allowed: boolean;
    switch (request.action) {
      case "read":
        allowed = this.handler.canRead(request);
        break;
      case "edit":
        allowed = this.handler.canEdit(request);
        break;
      case "publish":
        allowed = this.handler.canPublish(request);
        break;
      default:
        allowed = this.handler.canArchive(request);
        break;
    }
    if (allowed) {
      return { allowed: true };
    }
    return { allowed: false, reason: "CAPABILITY" };
  }
}
