import type { Bucket } from "./model.ts";

class TenantCache {
  readonly registry = new Map<string, Map<string, Bucket>>();
  byTenant(tenant: string): Map<string, Bucket> {
    let entries = this.registry.get(tenant);
    if (entries === undefined) {
      entries = new Map();
      this.registry.set(tenant, entries);
    }
    return entries;
  }
}
export class WindowCache {
  private readonly tenants = new TenantCache();

  get(tenant: string): Bucket {
    const windows = this.tenants.byTenant(tenant);
    let entry = windows.get("current");
    if (entry === undefined) {
      entry = {
        latest: 0,
        requests: [],
      };
      windows.set("current", entry);
    }
    return entry;
  }
}
