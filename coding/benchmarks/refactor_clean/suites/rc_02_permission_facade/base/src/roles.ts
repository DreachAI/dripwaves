import type { Actor } from "./model.ts";

export class RoleInspector {
  hasViewer(actor: Actor): boolean {
    for (const role of actor.roles) {
      if (role === "viewer") {
        return true;
      }
    }
    return false;
  }
  hasEditor(actor: Actor): boolean {
    for (const role of actor.roles) {
      if (role === "editor") {
        return true;
      }
    }
    return false;
  }
  hasPublisher(actor: Actor): boolean {
    for (const role of actor.roles) {
      if (role === "publisher") {
        return true;
      }
    }
    return false;
  }
  hasAdmin(actor: Actor): boolean {
    for (const role of actor.roles) {
      if (role === "admin") {
        return true;
      }
    }
    return false;
  }
}
