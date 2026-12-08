import type { Bucket, Event } from "./model.ts";

export class WindowClock {
  tick(bucket: Bucket, proposed: number, windowMs: number): number {
    if (proposed > bucket.latest) {
      bucket.latest = proposed;
    }
    const effective = bucket.latest;
    const floor = effective - windowMs;
    const pending: Event[] = [];
    for (const request of bucket.requests) {
      if (request.at <= floor) {
        continue;
      } else {
        pending.push(request);
      }
    }
    bucket.requests = pending;
    return effective;
  }
}
