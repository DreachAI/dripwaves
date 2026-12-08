export type DraftStatus = "draft" | "scheduled" | "published" | "archived";

export interface DraftFields {
  readonly title: string;
  readonly labels: readonly string[];
  readonly status: DraftStatus;
}

export interface Draft extends DraftFields {
  readonly id: string;
  readonly revision: number;
}

export interface ExpectedDraft {
  readonly revision: number;
  readonly labels: readonly string[];
}

export interface EditDraft {
  readonly title?: string;
  readonly labels?: readonly string[];
  readonly status?: DraftStatus;
}

const transitions: Record<DraftStatus, readonly DraftStatus[]> = {
  draft: ["scheduled", "archived"],
  scheduled: ["draft", "published"],
  published: ["archived"],
  archived: [],
};

export function titleValue(raw: string): string {
  const title = raw.trim();
  if (!title) {
    throw new RangeError("title is required");
  }
  return title;
}

export function labelSet(labels: readonly string[]): string[] {
  const normalized = labels.map((label) => label.trim());
  if (normalized.some((label) => !label)) {
    throw new RangeError("empty label");
  }
  return [...new Set(normalized)].sort();
}

export function sameLabels(left: readonly string[], right: readonly string[]): boolean {
  const expected = labelSet(left);
  const actual = labelSet(right);
  return expected.length === actual.length && expected.every((label, i) => label === actual[i]);
}

export function validateTransition(from: DraftStatus, to: DraftStatus): void {
  if (from !== to && !transitions[from].includes(to)) {
    throw new RangeError(`invalid transition ${from} to ${to}`);
  }
}
