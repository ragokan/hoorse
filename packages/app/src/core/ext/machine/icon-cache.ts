import type { MachineIconResult } from "@hoorse/protocol/machine";

interface CachedIcon {
  png: string | null;
  expires: number;
}

export class MachineIconCache {
  private readonly hosts = new Map<string, Map<string, CachedIcon>>();
  private readonly pending = new Map<string, Promise<string | null | undefined>>();

  constructor(
    private readonly hostLimit = 4,
    private readonly keyLimit = 48,
  ) {}

  peek(host: string, key: string): string | null | undefined {
    const entry = this.hosts.get(host)?.get(key);
    return entry && entry.expires > Date.now() ? entry.png : undefined;
  }

  read(host: string, key: string, fetch: () => Promise<MachineIconResult>) {
    const cached = this.hosts.get(host)?.get(key);
    if (cached && cached.expires > Date.now()) {
      this.store(host, key, cached.png, cached.expires);
      return Promise.resolve(cached.png);
    }
    const id = JSON.stringify([host, key]);
    const pending = this.pending.get(id);
    if (pending) return pending;
    if (this.pending.size >= 8) return Promise.resolve(undefined);
    const request = fetch()
      .then(({ png, retryable }) => {
        if (retryable) return undefined;
        this.store(host, key, png);
        return png;
      })
      .catch(() => {
        // Leave the local fallback in place; a fresh snapshot can retry the RPC.
        return undefined;
      })
      .finally(() => {
        this.pending.delete(id);
      });
    this.pending.set(id, request);
    return request;
  }

  private store(
    host: string,
    key: string,
    png: string | null,
    expires = Date.now() + (png === null ? 15_000 : 300_000),
  ) {
    const entries = this.hosts.get(host) ?? new Map<string, CachedIcon>();
    this.hosts.delete(host);
    this.hosts.set(host, entries);
    entries.delete(key);
    // Old daemons did not distinguish a temporary null. Retry their misses after a short TTL.
    entries.set(key, { png, expires });
    for (const head of entries.keys()) {
      if (entries.size <= this.keyLimit) break;
      entries.delete(head);
    }
    for (const head of this.hosts.keys()) {
      if (this.hosts.size <= this.hostLimit) break;
      this.hosts.delete(head);
    }
  }
}
