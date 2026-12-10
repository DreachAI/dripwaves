import type { Preferences, Profile, Snapshot, SubscriptionFilter } from "./preferences.ts";
import { copy, equalTopics, matchesSubscription, normalizePreferences, validate } from "./preferences.ts";

export class VersionConflict extends Error {}

type Row = { -readonly [K in keyof Profile]: Profile[K] };

/** Asynchronous preparation must finish before the profile can be committed. */
type Prepare = (id: string, next: Preferences) => Promise<void>;

export class PreferenceStore {
  private readonly profiles = new Map<string, Row>();

  constructor(private readonly prepare: Prepare = async () => {}) {}

  initialize(id: string, preferences: Preferences): Profile {
    if (!id.trim() || this.profiles.has(id)) {
      throw new RangeError("profile id unavailable");
    }
    const fields = normalizePreferences(preferences);
    validate(fields);
    const profile = { ...fields, id, version: 1 };
    this.profiles.set(id, profile);
    return copy(profile);
  }

  get(id: string): Profile {
    return copy(this.row(id));
  }

  subscriptions(topic: string, filter: SubscriptionFilter = {}): readonly Profile[] {
    const name = topic.trim();
    return [...this.profiles.values()]
      .filter((profile) => matchesSubscription(profile, name, filter))
      .map(copy);
  }

  async replace(id: string, expected: Snapshot, preferences: Preferences): Promise<Profile> {
    const current = this.row(id);
    if (current.version !== expected.version || !equalTopics(expected.topics, current.topics)) {
      throw new VersionConflict("profile has changed");
    }
    const version = current.version;
    const next = normalizePreferences(preferences);
    validate(next);
    await this.prepare(id, { ...next, topics: [...next.topics] });
    if (current.version !== version) {
      throw new VersionConflict("profile changed during preparation");
    }
    current.topics = next.topics;
    current.channel = next.channel;
    current.delivery = next.delivery;
    current.version = version + 1;
    return copy(current);
  }

  private row(id: string): Row {
    const profile = this.profiles.get(id);
    if (!profile) {
      throw new RangeError("unknown profile");
    }
    return profile;
  }
}
