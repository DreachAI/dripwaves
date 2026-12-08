import type { Audit, Context, Decision, Status, Workflow } from "./model.ts";

export class HistoryAppender {
  private nextVersion(workflow: Workflow): number {
    const existing = workflow.version;
    const increment = 1;
    return existing + increment;
  }
  private entry(context: Context, destination: Status, version: number): Audit {
    return {
      by: context.actor.id,
      from: context.workflow.status,
      to: destination,
      action: context.request.action,
      version: version,
    };
  }
  withoutNote(context: Context, destination: Status): Decision {
    const version = this.nextVersion(context.workflow);
    const event = this.entry(context, destination, version);
    const audit = [...context.workflow.audit];
    audit.push(event);
    const next = { ...context.workflow, status: destination, version: version, audit: audit };
    return { ok: true, workflow: next };
  }
  withNote(context: Context, destination: Status, note: string): Decision {
    const version = this.nextVersion(context.workflow);
    const event = this.entry(context, destination, version);
    const audit = [...context.workflow.audit];
    audit.push({ ...event, note: note });
    const next = { ...context.workflow, status: destination, version: version, audit: audit };
    return { ok: true, workflow: next };
  }
}
