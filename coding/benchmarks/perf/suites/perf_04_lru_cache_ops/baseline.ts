interface Entry<K, V> {
  key: K;
  value: V;
}

/**
 * Naive array-backed LRU cache.
 * keys() returns entries from oldest (LRU) to newest (MRU).
 */
export class LruCache<K, V> {
  readonly capacity: number;
  private readonly entries: Entry<K, V>[] = [];

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 0) {
      throw new RangeError("capacity must be a non-negative integer");
    }
    this.capacity = capacity;
  }

  get size(): number {
    return this.entries.length;
  }

  has(key: K): boolean {
    for (let i = 0; i < this.entries.length; i++) {
      if (Object.is(this.entries[i].key, key)) return true;
    }
    return false;
  }

  get(key: K): V | undefined {
    for (let i = 0; i < this.entries.length; i++) {
      if (Object.is(this.entries[i].key, key)) {
        const [item] = this.entries.splice(i, 1);
        this.entries.push(item);
        return item.value;
      }
    }
    return undefined;
  }

  set(key: K, value: V): void {
    if (this.capacity === 0) return;
    for (let i = 0; i < this.entries.length; i++) {
      if (Object.is(this.entries[i].key, key)) {
        const [item] = this.entries.splice(i, 1);
        item.value = value;
        this.entries.push(item);
        return;
      }
    }
    if (this.entries.length >= this.capacity) {
      this.entries.shift();
    }
    this.entries.push({ key, value });
  }

  delete(key: K): boolean {
    for (let i = 0; i < this.entries.length; i++) {
      if (Object.is(this.entries[i].key, key)) {
        this.entries.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  clear(): void {
    this.entries.length = 0;
  }

  keys(): K[] {
    return this.entries.map((e) => e.key);
  }
}
