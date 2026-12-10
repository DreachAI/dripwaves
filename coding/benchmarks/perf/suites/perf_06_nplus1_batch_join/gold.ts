export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
}

export interface CompanyRow {
  readonly id: string;
  readonly name: string;
  readonly domain: string;
}

export interface PersonRow {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

export interface NoteRow {
  readonly id: string;
  readonly applicationId: string;
  readonly createdAt: number;
}

export interface ApplicationRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly personId: string;
  readonly companyId: string | null;
  readonly stage: string;
}

export interface HydratedApplication {
  readonly id: string;
  readonly workspaceName: string;
  readonly personName: string;
  readonly personEmail: string;
  readonly companyName: string | null;
  readonly companyDomain: string | null;
  readonly stage: string;
  readonly noteCount: number;
  readonly latestNoteAt: number | null;
}

export interface HydrationInput {
  readonly applications: readonly ApplicationRow[];
  readonly workspaces: readonly WorkspaceRow[];
  readonly people: readonly PersonRow[];
  readonly companies: readonly CompanyRow[];
  readonly notes: readonly NoteRow[];
  readonly includeArchived?: boolean;
}

/**
 * Single-pass indexed hash join + pre-aggregated note stats. O(W + P + C + N + A).
 */
export function hydrateApplications(input: HydrationInput): HydratedApplication[] {
  const { applications, workspaces, people, companies, notes, includeArchived = false } = input;

  // Preserve first-match semantics of Array.prototype.find
  const wsMap = new Map<string, WorkspaceRow>();
  for (let i = 0; i < workspaces.length; i++) {
    const w = workspaces[i];
    if (!wsMap.has(w.id)) wsMap.set(w.id, w);
  }

  const personMap = new Map<string, PersonRow>();
  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    if (!personMap.has(p.id)) personMap.set(p.id, p);
  }

  const companyMap = new Map<string, CompanyRow>();
  for (let i = 0; i < companies.length; i++) {
    const c = companies[i];
    if (!companyMap.has(c.id)) companyMap.set(c.id, c);
  }

  // Single-pass note aggregation into parallel arrays indexed by slot
  const noteCountMap = new Map<string, number>();
  const noteLatestMap = new Map<string, number>();
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    const appId = note.applicationId;
    const prevCount = noteCountMap.get(appId);
    if (prevCount === undefined) {
      noteCountMap.set(appId, 1);
      noteLatestMap.set(appId, note.createdAt);
    } else {
      noteCountMap.set(appId, prevCount + 1);
      const prevLatest = noteLatestMap.get(appId) ?? note.createdAt;
      if (note.createdAt > prevLatest) {
        noteLatestMap.set(appId, note.createdAt);
      }
    }
  }

  const out: HydratedApplication[] = [];
  for (let i = 0; i < applications.length; i++) {
    const app = applications[i];
    const ws = wsMap.get(app.workspaceId);
    if (ws === undefined || (ws.archived && !includeArchived)) continue;

    const person = personMap.get(app.personId);
    if (person === undefined) continue;

    const company = app.companyId !== null ? companyMap.get(app.companyId) : undefined;
    const noteCount = noteCountMap.get(app.id) ?? 0;
    const latestNoteAt = noteCount > 0 ? (noteLatestMap.get(app.id) ?? null) : null;

    out.push({
      id: app.id,
      workspaceName: ws.name,
      personName: `${person.firstName} ${person.lastName}`,
      personEmail: person.email,
      companyName: company !== undefined ? company.name : null,
      companyDomain: company !== undefined ? company.domain : null,
      stage: app.stage,
      noteCount,
      latestNoteAt,
    });
  }

  return out;
}
