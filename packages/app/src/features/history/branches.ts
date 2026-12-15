// A folder's current branch for History's rows and search (history-session-metadata.ts
// `historyBranchQuery`): read once per folder from the host's vcs, only for git projects, and kept
// for five seconds before a newer read may replace it.
import { signal } from "nsh";
import type { HostStore } from "../../core";
import { branchOf } from "../../core/model/git";

const STALE_MS = 5000;
const branches = signal<ReadonlyMap<string, string>>(new Map());
const readAt = new Map<string, number>();

/** The folder's branch ("" until known); asks the host when `enabled` and the last read is stale. Reactive. */
export function folderBranch(host: HostStore | undefined, directory: string, enabled: boolean): string {
  if (!host) return "";
  const key = `${host.id}\0${directory}`;
  const known = branches().get(key) ?? "";
  const last = readAt.get(key);
  if (enabled && directory && host.connected() && (last === undefined || Date.now() - last > STALE_MS)) {
    readAt.set(key, Date.now());
    void host.git
      .vcs(directory)
      .then((info) => {
        const branch = branchOf(info);
        if ((branches().get(key) ?? "") === branch) return;
        const next = new Map(branches());
        next.set(key, branch);
        branches.set(next);
      })
      .catch(() => {});
  }
  return known;
}
