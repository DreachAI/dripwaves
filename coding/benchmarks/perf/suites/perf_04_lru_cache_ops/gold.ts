/**
 * O(1) intrusive typed-array doubly-linked list + Map index LRU cache.
 * Zero per-operation node allocation and zero Map delete/re-insert churn on hits.
 */
export class LruCache<K, V> {
  readonly capacity: number;
  private readonly index = new Map<K, number>();
  private readonly prev: Int32Array;
  private readonly next: Int32Array;
  private readonly keySlots: (K | undefined)[];
  private readonly valSlots: (V | undefined)[];
  private readonly freeStack: Int32Array;
  private freeTop = 0;
  private allocated = 0;
  private head = -1; // LRU (oldest)
  private tail = -1; // MRU (newest)
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 0) {
      throw new RangeError("capacity must be a non-negative integer");
    }
    this.capacity = capacity;
    this.prev = new Int32Array(capacity);
    this.next = new Int32Array(capacity);
    this.keySlots = new Array<K | undefined>(capacity);
    this.valSlots = new Array<V | undefined>(capacity);
    this.freeStack = new Int32Array(capacity);
  }

  get size(): number {
    return this.count;
  }

  has(key: K): boolean {
    return this.index.has(key);
  }

  private moveToTail(slot: number): void {
    if (slot === this.tail) return;
    const p = this.prev[slot];
    const n = this.next[slot];
    if (p !== -1) {
      this.next[p] = n;
    } else {
      this.head = n;
    }
    if (n !== -1) {
      this.prev[n] = p;
    }
    this.prev[slot] = this.tail;
    this.next[slot] = -1;
    if (this.tail !== -1) {
      this.next[this.tail] = slot;
    } else {
      this.head = slot;
    }
    this.tail = slot;
  }

  get(key: K): V | undefined {
    const slot = this.index.get(key);
    if (slot === undefined) return undefined;
    this.moveToTail(slot);
    return this.valSlots[slot];
  }

  set(key: K, value: V): void {
    if (this.capacity === 0) return;

    const existing = this.index.get(key);
    if (existing !== undefined) {
      this.valSlots[existing] = value;
      this.moveToTail(existing);
      return;
    }

    let slot: number;
    if (this.count >= this.capacity) {
      // Reuse LRU head slot directly!
      slot = this.head;
      const evictedKey = this.keySlots[slot];
      if (evictedKey !== undefined) this.index.delete(evictedKey);
      this.keySlots[slot] = key;
      this.valSlots[slot] = value;
      this.index.set(key, slot);
      this.moveToTail(slot);
      return;
    }

    if (this.freeTop > 0) {
      slot = this.freeStack[--this.freeTop];
    } else {
      slot = this.allocated++;
    }

    this.keySlots[slot] = key;
    this.valSlots[slot] = value;
    this.index.set(key, slot);
    this.prev[slot] = this.tail;
    this.next[slot] = -1;
    if (this.tail !== -1) {
      this.next[this.tail] = slot;
    } else {
      this.head = slot;
    }
    this.tail = slot;
    this.count++;
  }

  delete(key: K): boolean {
    const slot = this.index.get(key);
    if (slot === undefined) return false;

    this.index.delete(key);
    this.keySlots[slot] = undefined;
    this.valSlots[slot] = undefined;

    const p = this.prev[slot];
    const n = this.next[slot];
    if (p !== -1) {
      this.next[p] = n;
    } else {
      this.head = n;
    }
    if (n !== -1) {
      this.prev[n] = p;
    } else {
      this.tail = p;
    }

    this.freeStack[this.freeTop++] = slot;
    this.count--;
    return true;
  }

  clear(): void {
    this.index.clear();
    this.keySlots.fill(undefined, 0, this.allocated);
    this.valSlots.fill(undefined, 0, this.allocated);
    this.freeTop = 0;
    this.allocated = 0;
    this.head = -1;
    this.tail = -1;
    this.count = 0;
  }

  keys(): K[] {
    const out = new Array<K>(this.count);
    let cur = this.head;
    let i = 0;
    while (cur !== -1) {
      const key = this.keySlots[cur];
      if (key !== undefined) out[i++] = key;
      cur = this.next[cur];
    }
    return out;
  }
}
