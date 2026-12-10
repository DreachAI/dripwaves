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
export type Decision = { ok: true; workflow: Workflow } | {
  ok: false;
  code: "TENANT" | "VERSION" | "TRANSITION" | "ACTOR" | "NOTE";
};
export type Context = {
  workflow: Workflow;
  actor: Actor;
  request: Request;
};
