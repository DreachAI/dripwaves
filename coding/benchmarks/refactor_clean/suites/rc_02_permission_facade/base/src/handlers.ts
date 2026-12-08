import type { PermissionRequest } from "./model.ts";
import { RoleInspector } from "./roles.ts";

export class CapabilityHandler {
  private readonly roles = new RoleInspector();

  canRead(request: PermissionRequest): boolean {
    const actor = request.actor;
    if (this.roles.hasViewer(actor) || this.roles.hasEditor(actor)) {
      return true;
    }
    if (this.roles.hasPublisher(actor) || this.roles.hasAdmin(actor)) {
      return true;
    }
    return request.resource.owner === actor.user;
  }
  canEdit(request: PermissionRequest): boolean {
    const actor = request.actor;
    if (this.roles.hasEditor(actor) || this.roles.hasAdmin(actor)) {
      return true;
    }
    return request.resource.owner === actor.user;
  }
  canPublish(request: PermissionRequest): boolean {
    if (this.roles.hasPublisher(request.actor)) {
      return true;
    }
    return this.roles.hasAdmin(request.actor);
  }
  canArchive(request: PermissionRequest): boolean {
    if (this.roles.hasAdmin(request.actor)) {
      return true;
    }
    return false;
  }
}
