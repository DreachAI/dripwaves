import { Corpus, tokenize } from "./corpus.ts";
import type { Document, IndexedDocument } from "./corpus.ts";

export interface Query {
  readonly text: string;
  readonly limit: number;
  readonly mode?: "all" | "any";
  readonly category?: string;
  readonly availableOnly?: boolean;
}

export interface Hit {
  readonly docId: string;
  readonly title: string;
  readonly score: number;
}

function facetMatches(doc: Document, query: Query): boolean {
  return (query.category === undefined || query.category === doc.category)
    && (!query.availableOnly || doc.available);
}

const K1 = 1.2;
const B = 0.75;

export class CatalogSearch {
  private readonly corpus = new Corpus();

  put(document: Document): void {
    this.corpus.index(document);
  }

  remove(docId: string): boolean {
    return this.corpus.delete(docId);
  }

  top(query: Query): readonly Hit[] {
    if (!Number.isSafeInteger(query.limit) || query.limit < 0) {
      throw new RangeError("limit must be a nonnegative integer");
    }
    const terms = [...new Set(tokenize(query.text))];
    if (terms.length === 0) {
      return [];
    }
    const hits: Hit[] = [];
    for (const indexed of this.corpus.active()) {
      if (!this.matches(indexed, terms, query)) {
        continue;
      }
      const { docId, title } = indexed.document;
      hits.push({ docId, title, score: this.score(indexed, terms) });
    }
    return hits.sort((a, b) => (b.score - a.score)
      || (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0)).slice(0, query.limit);
  }

  private matches(indexed: IndexedDocument, terms: readonly string[], query: Query): boolean {
    if (!facetMatches(indexed.document, query)) {
      return false;
    }
    const has = (term: string) => indexed.frequencies.has(term);
    return query.mode === "any" ? terms.some(has) : terms.every(has);
  }

  private score(indexed: IndexedDocument, terms: readonly string[]): number {
    let score = 0;
    for (const term of terms) {
      const tf = indexed.frequencies.get(term) ?? 0;
      if (!tf) {
        continue;
      }
      const df = this.corpus.frequency(term);
      const idf = Math.log1p((this.corpus.count - df + 0.5) / (df + 0.5));
      const normalization = K1 * (1 - B + B * indexed.length / this.corpus.averageLength);
      score += idf * tf * (K1 + 1) / (tf + normalization);
    }
    return score / terms.length;
  }
}
