export type Status = "draft" | "review" | "approved" | "closed";
export type Action = "submit" | "approve" | "reject" | "cancel" | "archive";
export type Actor = {
  tenant: string;
  id: string;
  roles: readonly string[];
};
export type Audit = {
  by: string;
  from: Status;
  to: Status;
  action: Action;
  version: number;
  note?: string;
};
export type Workflow = {
  tenant: string;
  owner: string;
  status: Status;
  version: number;
  audit: readonly Audit[];
};
export type Request = {
  action: Action;
  expectedVersion: number;
  note?: string;
};
type Code = "TENANT" | "VERSION" | "TRANSITION" | "ACTOR" | "NOTE";
export type Decision = { ok: true; workflow: Workflow } | { ok: false; code: Code };

type Transition = {
  to: Status;
  actor: "owner" | "reviewer" | "admin";
  requireNote?: true;
};
const transitions: Record<Status, Partial<Record<Action, Transition>>> = {
  draft: {
    submit: { to: "review", actor: "owner" },
    cancel: { to: "closed", actor: "owner" },
  },
  review: {
    approve: { to: "approved", actor: "reviewer" },
    reject: { to: "draft", actor: "reviewer", requireNote: true },
    cancel: { to: "closed", actor: "owner" },
  },
  approved: {
    archive: { to: "closed", actor: "admin" },
  },
  closed: {},
};
const MAX_NOTE = 128;
const deny = (code: Code): Decision => ({ ok: false, code });

function canAct(rule: Transition, owner: string, actor: Actor): boolean {
  if (rule.actor === "owner") return actor.id === owner;
  return actor.roles.includes(rule.actor) && (rule.actor !== "reviewer" || actor.id !== owner);
}
export function advanceWorkflow(workflow: Workflow, actor: Actor, request: Request): Decision {
  if (actor.tenant !== workflow.tenant) return deny("TENANT");
  const { version, status } = workflow;
  if (version !== request.expectedVersion || !Number.isSafeInteger(version) || version === Number.MAX_SAFE_INTEGER) {
    return deny("VERSION");
  }
  const { action } = request;
  if (typeof status !== "string" || !Object.hasOwn(transitions, status)) return deny("TRANSITION");
  const choices = transitions[status];
  const rule = typeof action === "string" && Object.hasOwn(choices, action) ? choices[action] : undefined;
  if (!rule) return deny("TRANSITION");
  if (!canAct(rule, workflow.owner, actor)) return deny("ACTOR");
  const note = request.note?.trim() ?? "";
  if (note.length > MAX_NOTE || (rule.requireNote && !note)) return deny("NOTE");
  const nextVersion = version + 1;
  const event: Audit = {
    by: actor.id,
    from: status,
    to: rule.to,
    action,
    version: nextVersion,
    ...(note ? { note } : {}),
  };
  return {
    ok: true,
    workflow: { ...workflow, version: nextVersion, status: rule.to, audit: [...workflow.audit, event] },
  };
}
