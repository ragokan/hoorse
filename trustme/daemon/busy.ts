// The daemon's Trustme calls still running, kept in <root>/daemon/busy.json while there are any, so the pre-check
// (trustme/install/precheck.ts) can wait for them before a restart: a restart in the middle of a delete or an edit
// leaves it half done. The file names the daemon's pid, so one left by a daemon that died mid-call counts nothing.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "./agent-settings-files";

/** Calls that only read: a restart during one loses nothing. Every other method counts, a new one included. */
const READS = new Set([
  "trustme.agents.list",
  "trustme.agents.archived",
  "trustme.people.list",
  "trustme.agent.settings",
  "trustme.cards.list",
  "trustme.devices.list",
  "trustme.providers.list",
  "trustme.google.list",
]);

export class BusyCalls {
  private readonly file: string;
  private readonly running = new Map<number, { method: string; since: number }>();
  private next = 0;

  constructor(root: string) {
    this.file = join(root, "daemon", "busy.json");
  }

  async run<T>(method: string, call: () => Promise<T>): Promise<T> {
    if (READS.has(method)) return await call();
    const id = ++this.next;
    this.running.set(id, { method, since: Date.now() });
    this.write();
    try {
      return await call();
    } finally {
      this.running.delete(id);
      this.write();
    }
  }

  private write() {
    if (this.running.size === 0) rmSync(this.file, { force: true });
    else writeJson(this.file, { pid: process.pid, calls: [...this.running.values()] });
  }
}
