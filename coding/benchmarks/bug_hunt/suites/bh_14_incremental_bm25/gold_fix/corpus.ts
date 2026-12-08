export interface Document {
  readonly docId: string;
  readonly title: string;
  readonly text: string;
  readonly category: string;
  readonly available: boolean;
}

export interface IndexedDocument {
  readonly document: Document;
  readonly length: number;
  readonly frequencies: ReadonlyMap<string, number>;
}

export function tokenize(raw: string): string[] {
  return raw.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export class Corpus {
  private readonly vectors = new Map<string, IndexedDocument>();
  private readonly tombstones = new Set<string>();
  private readonly documentFrequency = new Map<string, number>();
  private length = 0;

  get count(): number {
    return this.vectors.size - this.tombstones.size;
  }

  get averageLength(): number {
    return this.count === 0 ? 0 : this.length / this.count;
  }

  frequency(term: string): number {
    return this.documentFrequency.get(term) ?? 0;
  }

  index(document: Document): void {
    if (!document.docId.trim() || !document.category.trim()) {
      throw new RangeError("document id and category are required");
    }
    const { docId } = document;
    const previous = this.vectors.get(docId);
    if (previous && !this.tombstones.has(docId)) {
      this.length -= previous.length;
      this.decrement(previous);
    }
    const terms = tokenize(`${document.title} ${document.text}`);
    const frequencies = new Map<string, number>();
    for (const term of terms) {
      frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
    for (const term of frequencies.keys()) {
      this.documentFrequency.set(term, this.frequency(term) + 1);
    }
    this.length += terms.length;
    this.vectors.set(docId, { document: { ...document }, length: terms.length, frequencies });
    this.tombstones.delete(docId);
  }

  delete(docId: string): boolean {
    const indexed = this.vectors.get(docId);
    if (!indexed || this.tombstones.has(docId)) {
      return false;
    }
    this.tombstones.add(docId);
    this.length -= indexed.length;
    this.decrement(indexed);
    return true;
  }

  *active(): Iterable<IndexedDocument> {
    for (const [docId, indexed] of this.vectors) {
      if (!this.tombstones.has(docId)) {
        yield indexed;
      }
    }
  }

  private decrement(indexed: IndexedDocument): void {
    for (const term of indexed.frequencies.keys()) {
      const count = this.frequency(term);
      if (count <= 1) {
        this.documentFrequency.delete(term);
      } else {
        this.documentFrequency.set(term, count - 1);
      }
    }
  }
}
