export type Entry = {
  tenant: string;
  id: string;
  revision: number;
  value: string | null;
};
export type Policy = "local" | "remote" | "newer";
export type Conflict = {
  id: string;
  winner: "local" | "remote";
  revision: number;
};
export type Reconciled = {
  entries: Entry[];
  conflicts: Conflict[];
};
export type Snapshot = ReadonlyMap<string, Entry>;
export type Side = "base" | "local" | "remote";
export type Input = {
  tenant: string;
  base: readonly Entry[];
  local: readonly Entry[];
  remote: readonly Entry[];
  policy: Policy;
};
export type Comparison = {
  id: string;
  base: Entry | undefined;
  local: Entry | undefined;
  remote: Entry | undefined;
};
