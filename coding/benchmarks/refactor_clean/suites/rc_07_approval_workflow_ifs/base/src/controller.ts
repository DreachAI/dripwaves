import { HistoryAppender } from "./audit.ts";
import type { Context, Decision, Status } from "./model.ts";

export class LegacyController {
  private readonly history = new HistoryAppender();

  private withoutRequiredNote(context: Context, destination: Status): Decision {
    const original = context.request.note;
    let trimmed = "";
    if (original !== undefined) {
      trimmed = original.trim();
    }
    if (trimmed.length > 128) {
      return { ok: false, code: "NOTE" };
    }
    if (trimmed.length === 0) {
      return this.history.withoutNote(context, destination);
    }
    return this.history.withNote(context, destination, trimmed);
  }
  apply(context: Context): Decision {
    const { workflow, actor, request } = context;
    if (actor.tenant === workflow.tenant) {
      if (request.expectedVersion === workflow.version &&
          Number.isSafeInteger(workflow.version) && workflow.version < Number.MAX_SAFE_INTEGER) {
        if (workflow.status === "draft") {
          if (request.action === "submit") {
            if (actor.id === workflow.owner) {
              return this.withoutRequiredNote(context, "review");
            } else {
              return { ok: false, code: "ACTOR" };
            }
          } else if (request.action === "cancel") {
            if (actor.id === workflow.owner) {
              const note = request.note?.trim() ?? "";
              if (note.length > 128) {
                return { ok: false, code: "NOTE" };
              }
              if (note.length > 0) {
                return this.history.withNote(context, "closed", note);
              } else {
                return this.history.withoutNote(context, "closed");
              }
            } else {
              return { ok: false, code: "ACTOR" };
            }
          } else {
            return { ok: false, code: "TRANSITION" };
          }
        } else if (workflow.status === "review") {
          if (request.action === "approve") {
            if (actor.id !== workflow.owner) {
              if (actor.roles.includes("reviewer")) {
                const note = request.note?.trim() ?? "";
                if (note.length > 128) {
                  return { ok: false, code: "NOTE" };
                }
                if (note === "") {
                  return this.history.withoutNote(context, "approved");
                }
                return this.history.withNote(context, "approved", note);
              }
              return { ok: false, code: "ACTOR" };
            }
            return { ok: false, code: "ACTOR" };
          } else if (request.action === "reject") {
            if (actor.id !== workflow.owner) {
              if (actor.roles.includes("reviewer")) {
                const note = request.note?.trim() ?? "";
                if (note.length > 128 || note.length === 0) {
                  return { ok: false, code: "NOTE" };
                }
                return this.history.withNote(context, "draft", note);
              } else {
                return { ok: false, code: "ACTOR" };
              }
            } else {
              return { ok: false, code: "ACTOR" };
            }
          } else if (request.action === "cancel") {
            if (actor.id === workflow.owner) {
              const supplied = request.note;
              if (supplied !== undefined) {
                const trimmed = supplied.trim();
                if (trimmed.length > 128) {
                  return { ok: false, code: "NOTE" };
                } else if (trimmed.length > 0) {
                  return this.history.withNote(context, "closed", trimmed);
                }
              }
              return this.history.withoutNote(context, "closed");
            } else {
              return { ok: false, code: "ACTOR" };
            }
          } else {
            return { ok: false, code: "TRANSITION" };
          }
        } else if (workflow.status === "approved") {
          if (request.action === "archive") {
            if (actor.roles.includes("admin")) {
              const optional = request.note;
              if (optional === undefined) {
                return this.history.withoutNote(context, "closed");
              } else {
                const normalized = optional.trim();
                if (normalized.length === 0) {
                  return this.history.withoutNote(context, "closed");
                } else if (normalized.length > 128) {
                  return { ok: false, code: "NOTE" };
                } else {
                  return this.history.withNote(context, "closed", normalized);
                }
              }
            } else {
              return { ok: false, code: "ACTOR" };
            }
          } else {
            return { ok: false, code: "TRANSITION" };
          }
        } else {
          return { ok: false, code: "TRANSITION" };
        }
      } else {
        return { ok: false, code: "VERSION" };
      }
    } else {
      return { ok: false, code: "TENANT" };
    }
  }
}
