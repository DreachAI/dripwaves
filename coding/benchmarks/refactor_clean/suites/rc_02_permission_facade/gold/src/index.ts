export type Action = "read" | "edit" | "publish" | "archive";
export type Actor = {
  user: string;
  tenant: string;
  roles: readonly string[];
  suspended?: boolean;
};
export type Resource = {
  tenant: string;
  owner?: string;
  locked?: boolean;
};
type Denial = "TENANT" | "SUSPENDED" | "UNKNOWN_ACTION" | "LOCKED" | "CAPABILITY";
export type Decision =
  | { allowed: true }
  | { allowed: false; reason: Denial };

const rules = {
  read: {
    roles: ["viewer", "editor", "publisher", "admin"],
    owner: true,
    whenLocked: true,
  },
  edit: {
    roles: ["editor", "admin"],
    owner: true,
    whenLocked: false,
  },
  publish: {
    roles: ["publisher", "admin"],
    owner: false,
    whenLocked: false,
  },
  archive: {
    roles: ["admin"],
    owner: false,
    whenLocked: false,
  },
} satisfies Record<Action, { roles: string[]; owner: boolean; whenLocked: boolean }>;
const actions: readonly Action[] = ["read", "edit", "publish", "archive"];

function isAction(action: string): action is Action {
  return typeof action === "string" && Object.hasOwn(rules, action);
}
function deny(reason: Denial): Decision {
  return { allowed: false, reason };
}
export function decidePermission(actor: Actor, resource: Resource, action: string): Decision {
  if (actor.tenant !== resource.tenant) return deny("TENANT");
  if (actor.suspended === true) return deny("SUSPENDED");
  if (!isAction(action)) return deny("UNKNOWN_ACTION");
  const rule = rules[action];
  if (resource.locked === true && !rule.whenLocked && !actor.roles.includes("admin")) {
    return deny("LOCKED");
  }
  if ((rule.owner && resource.owner === actor.user) || actor.roles.some(role => rule.roles.includes(role))) {
    return { allowed: true };
  }
  return deny("CAPABILITY");
}
export function allowedActions(actor: Actor, resource: Resource): Action[] {
  return actions.filter(action => decidePermission(actor, resource, action).allowed);
}
