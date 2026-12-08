import type { Draft, DraftFields, EditDraft, ExpectedDraft } from "./draft.ts";
import { labelSet, sameLabels, titleValue, validateTransition } from "./draft.ts";

export class RevisionConflict extends Error {}

type WorkingDraft = { -readonly [K in keyof Draft]: Draft[K] };
type Preflight = (id: string) => Promise<void>;

function copy(draft: Draft): Draft {
  return { ...draft, labels: [...draft.labels] };
}

export class DraftRepository {
  private readonly drafts = new Map<string, WorkingDraft>();
  private readonly preflight: Preflight;

  constructor(preflight: Preflight = async () => {}) {
    this.preflight = preflight;
  }

  create(id: string, fields: DraftFields): Draft {
    if (!id.trim() || this.drafts.has(id)) {
      throw new RangeError("draft id unavailable");
    }
    const record: Draft = {
      id,
      revision: 1,
      title: titleValue(fields.title),
      labels: labelSet(fields.labels),
      status: fields.status,
    };
    this.drafts.set(id, record);
    return copy(record);
  }

  read(id: string): Draft {
    return copy(this.requireDraft(id));
  }

  async save(id: string, expected: ExpectedDraft, edit: EditDraft): Promise<Draft> {
    const record = this.requireDraft(id);
    if (record.revision !== expected.revision || !sameLabels(expected.labels, record.labels)) {
      throw new RevisionConflict("draft changed since it was read");
    }
    const revision = record.revision;
    const title = edit.title === undefined ? record.title : titleValue(edit.title);
    const labels = edit.labels === undefined ? record.labels : labelSet(edit.labels);
    const status = edit.status ?? record.status;
    await this.preflight(id);
    if (record.revision !== revision) {
      throw new RevisionConflict("draft changed during preflight");
    }
    validateTransition(record.status, status);
    record.title = title;
    record.labels = labels;
    record.status = status;
    record.revision = revision + 1;
    return copy(record);
  }

  private requireDraft(id: string): WorkingDraft {
    const draft = this.drafts.get(id);
    if (!draft) {
      throw new RangeError("unknown draft");
    }
    return draft;
  }
}
