export interface Job {
  readonly id: string;
  readonly body: string;
}

export type JobState = "queued" | "claimed" | "delivered" | "failed";

interface RecordEntry {
  readonly job: Job;
  state: JobState;
}

export class JobBatch {
  private readonly records = new Map<string, RecordEntry>();

  enqueue(job: Job): void {
    if (!job.id.trim() || this.records.has(job.id)) {
      throw new RangeError("job id unavailable");
    }
    this.records.set(job.id, { job: { ...job }, state: "queued" });
  }

  claim(limit: number): Job[] {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError("claim limit must be a positive integer");
    }
    const jobs: Job[] = [];
    for (const record of this.records.values()) {
      if (record.state === "queued") {
        record.state = "claimed";
        jobs.push({ ...record.job });
        if (jobs.length === limit) {
          break;
        }
      }
    }
    return jobs;
  }

  settle(id: string, state: "delivered" | "failed"): void {
    const record = this.records.get(id);
    if (!record || record.state !== "claimed") {
      throw new RangeError("only claimed jobs can settle");
    }
    record.state = state;
  }

  release(jobs: readonly Job[]): void {
    for (const { id } of jobs) {
      const record = this.records.get(id);
      if (record?.state === "claimed") {
        record.state = "queued";
      }
    }
  }

  state(id: string): JobState | undefined {
    return this.records.get(id)?.state;
  }
}
