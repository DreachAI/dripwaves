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
export type Decision =
  | { allowed: true }
  | { allowed: false; reason: "TENANT" | "SUSPENDED" | "UNKNOWN_ACTION" | "LOCKED" | "CAPABILITY" };
export const ACTIONS: readonly Action[] = ["read", "edit", "publish", "archive"];
export interface PermissionRequest {
  actor: Actor;
  resource: Resource;
  action: string;
}
