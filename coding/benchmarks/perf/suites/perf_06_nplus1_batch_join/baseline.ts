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
 * Naive N+1 hydration using linear .find() and .filter() per application.
 */
export function hydrateApplications(input: HydrationInput): HydratedApplication[] {
  const { applications, workspaces, people, companies, notes, includeArchived = false } = input;
  const out: HydratedApplication[] = [];

  for (let i = 0; i < applications.length; i++) {
    const app = applications[i];
    const ws = workspaces.find((w) => w.id === app.workspaceId);
    if (!ws || (ws.archived && !includeArchived)) continue;

    const person = people.find((p) => p.id === app.personId);
    if (!person) continue;

    const company =
      app.companyId !== null ? companies.find((c) => c.id === app.companyId) ?? null : null;

    const appNotes = notes.filter((n) => n.applicationId === app.id);
    let latestNoteAt: number | null = null;
    for (let j = 0; j < appNotes.length; j++) {
      const ts = appNotes[j].createdAt;
      if (latestNoteAt === null || ts > latestNoteAt) {
        latestNoteAt = ts;
      }
    }

    out.push({
      id: app.id,
      workspaceName: ws.name,
      personName: `${person.firstName} ${person.lastName}`,
      personEmail: person.email,
      companyName: company !== null ? company.name : null,
      companyDomain: company !== null ? company.domain : null,
      stage: app.stage,
      noteCount: appNotes.length,
      latestNoteAt,
    });
  }

  return out;
}
