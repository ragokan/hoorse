import type { Dirent } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

// Identity distinguishes a replacement from an older entry of the same size.
export interface DiskEntry {
  size: number;
}

export class DiskLru extends Map<string, DiskEntry> {
  private bytes = 0;

  constructor(
    private readonly directory: string,
    private readonly limits: { bytes: number; entries?: number },
    private readonly skipRemovalFailures = false,
  ) {
    super();
  }

  async scan(
    name: RegExp,
    cleanup: (entry: Dirent, path: string) => Promise<void>,
    maxSize?: number,
  ) {
    const files: { key: string; size: number; at: number }[] = [];
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      const path = join(this.directory, entry.name);
      if (!entry.isFile() || !name.test(entry.name)) {
        await cleanup(entry, path);
        continue;
      }
      const { size, mtimeMs } = await Bun.file(path).stat();
      if (maxSize !== undefined && (!size || size > maxSize)) await rm(path, { force: true });
      else files.push({ key: entry.name, size, at: mtimeMs });
    }
    for (const { key, size } of files.sort((a, b) => a.at - b.at)) this.set(key, { size });
    await this.prune("", 0);
    return this;
  }

  override set(key: string, entry: DiskEntry) {
    this.delete(key);
    this.bytes += entry.size;
    return super.set(key, entry);
  }

  override delete(key: string) {
    this.bytes -= this.get(key)?.size ?? 0;
    return super.delete(key);
  }

  async prune(keep: string, adding: number, count = 0) {
    const fits = () =>
      this.bytes + adding <= this.limits.bytes &&
      this.size + count <= (this.limits.entries ?? Infinity);
    for (const key of this.keys()) {
      if (fits()) return true;
      if (key === keep) continue;
      try {
        await rm(join(this.directory, key), { force: true });
      } catch (error) {
        if (!this.skipRemovalFailures) throw error;
        continue;
      }
      this.delete(key);
    }
    return fits();
  }
}
