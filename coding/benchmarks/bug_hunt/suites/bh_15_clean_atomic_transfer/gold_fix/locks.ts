/** Per-account exclusive leases. Every multi-account caller uses the same acquisition order. */
export class OrderedLocks {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(ids: readonly string[], operation: () => T): Promise<T> {
    const unlock: Array<() => void> = [];
    try {
      for (const id of [...new Set(ids)].sort()) {
        unlock.push(await this.acquire(id));
      }
      return await operation();
    } finally {
      for (const release of unlock.reverse()) {
        release();
      }
    }
  }

  private async acquire(id: string): Promise<() => void> {
    const previous = this.tails.get(id);
    let finish = () => {};
    const tail = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.tails.set(id, tail);
    await previous;
    return () => {
      // Do not remove the queue if someone joined behind this lease.
      if (this.tails.get(id) === tail) {
        this.tails.delete(id);
      }
      finish();
    };
  }
}
