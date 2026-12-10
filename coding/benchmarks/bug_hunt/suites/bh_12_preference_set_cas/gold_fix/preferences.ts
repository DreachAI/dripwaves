export type Channel = "email" | "dashboard";
export type Delivery = "off" | "immediate" | "digest";

export interface Preferences {
  readonly topics: readonly string[];
  readonly channel: Channel;
  readonly delivery: Delivery;
}

export interface Profile extends Preferences {
  readonly id: string;
  readonly version: number;
}

export interface Snapshot {
  readonly topics: readonly string[];
  readonly version: number;
}

export interface SubscriptionFilter {
  readonly channel?: Channel;
  readonly delivery?: Exclude<Delivery, "off">;
}

export function matchesSubscription(profile: Profile, topic: string, filter: SubscriptionFilter): boolean {
  return profile.delivery !== "off"
    && (filter.channel === undefined || filter.channel === profile.channel)
    && (filter.delivery === undefined || filter.delivery === profile.delivery)
    && profile.topics.includes(topic);
}

export function normalizeTopics(topics: readonly string[]): string[] {
  const values = topics.map((topic) => topic.trim());
  if (values.some((topic) => topic === "")) {
    throw new RangeError("topic must not be blank");
  }
  return [...new Set(values)].sort();
}

export function equalTopics(expected: readonly string[], actual: readonly string[]): boolean {
  const left = normalizeTopics(expected);
  const right = normalizeTopics(actual);
  return left.length === right.length && left.every((topic, i) => topic === right[i]);
}

export function validate(preferences: Preferences): void {
  if (preferences.delivery === "digest" && preferences.channel !== "email") {
    throw new RangeError("digest requires the email channel");
  }
  if (preferences.delivery !== "off" && preferences.topics.length === 0) {
    throw new RangeError("active delivery requires at least one topic");
  }
}

export function normalizePreferences(preferences: Preferences): Preferences {
  return { ...preferences, topics: normalizeTopics(preferences.topics) };
}

export function copy(profile: Profile): Profile {
  return { ...profile, topics: [...profile.topics] };
}
