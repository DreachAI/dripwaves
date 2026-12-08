import type { Activity, ActivityKind, FeedQuery, Page } from "./position.ts";
import { compareRecent, decodePosition, encodePosition, validateTimestamp } from "./position.ts";

export interface ActivityCard {
  readonly title: string;
  readonly recordedAt: number;
  readonly id: string;
}

const verbs: Record<ActivityKind, string> = {
  opened: "opened",
  commented: "commented on",
  closed: "closed",
};

export class ActivityFeed {
  private readonly entries = new Map<string, Activity>();

  constructor(initial: Iterable<Activity> = []) {
    for (const entry of initial) {
      this.append(entry);
    }
  }

  append(entry: Activity): void {
    validateTimestamp(entry.recordedAt);
    if (!entry.id.trim() || !entry.actor.trim() || !entry.summary.trim()) {
      throw new RangeError("activity requires an id, actor and summary");
    }
    if (this.entries.has(entry.id)) {
      throw new RangeError("activity id already exists");
    }
    this.entries.set(entry.id, { ...entry });
  }

  read(query: FeedQuery): Page<Activity> {
    return this.page(query, (entry) => ({ ...entry }));
  }

  readCards(query: FeedQuery): Page<ActivityCard> {
    return this.page(query, (entry) => ({
      title: `${entry.actor} ${verbs[entry.kind]} ${entry.summary}`,
      recordedAt: entry.recordedAt,
      id: entry.id,
    }));
  }

  private page<T>(query: FeedQuery, project: (entry: Activity) => T): Page<T> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 0) {
      throw new RangeError("limit must be a nonnegative integer");
    }
    const cursor = query.cursor === undefined ? undefined : decodePosition(query.cursor);
    const matching = Array.from(this.entries.values()).filter((entry) => {
      if (query.kind !== undefined && entry.kind !== query.kind) {
        return false;
      }
      return cursor === undefined || entry.recordedAt < cursor.recordedAt;
    });
    matching.sort(compareRecent);
    const selected = query.limit ? matching.slice(0, query.limit) : matching;
    return this.finishPage(matching.length, selected, project);
  }

  private finishPage<T>(
    matching: number,
    selected: readonly Activity[],
    project: (entry: Activity) => T,
  ): Page<T> {
    const last = selected.at(-1);
    return {
      items: selected.map(project),
      nextCursor: last && matching > selected.length ? encodePosition(last) : null,
    };
  }
}
