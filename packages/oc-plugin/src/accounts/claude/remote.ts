import { join, resolve } from "node:path";
import { readConfigFile, remoteQuota, remoteStatus, resolvePaths } from "cc-proxy/control";

/**
 * The pool host this host uses instead of its own accounts (cc-proxy `remotePool`). Such a host
 * runs nothing of cc-proxy: Claude launches straight at the pool host, so there is no owner and
 * no event stream here.
 */
export function remotePoolOf(root: string): { url: string } | undefined {
  try {
    return readConfigFile(join(root, "config.json")).remotePool;
  } catch {
    // An unreadable config is reported where it is used.
    return undefined;
  }
}

/** One read of the pool host's status, in the in-process pool's quota and Check shapes. */
export async function readRemotePool(root: string, remote: { url: string }) {
  const quota = remoteQuota(await remoteStatus({ remote, paths: resolvePaths(resolve(root)) }));
  return {
    quota: () => quota,
    // Check cannot renew a login on the pool host; it rereads its status.
    async check(accountId: string) {
      const account = quota.accounts.find((item) => item.id === accountId) ?? null;
      return {
        accountId,
        ok: account?.state === "ok",
        steps: [{ step: "usage" as const, ok: true, detail: "Read the pool host's status" }],
        account,
      };
    },
  };
}

/** How often a remote pool host's status is read for changes. */
export const REMOTE_FOLLOW_MS = 30_000;

/**
 * Reads the pool host's status every `intervalMs` and calls `changed` when it moves. The pool host
 * serves its clients no event stream, so this stands in for the owner's quota and account events.
 * A read that fails after one that succeeded, and the reverse, are changes too, so a viewer sees
 * the pool host go away and come back. Its own time stamp is not a change.
 */
export function followRemoteStatus(o: {
  read: () => Promise<{ at: string }>;
  changed: () => void;
  intervalMs?: number;
}): () => void {
  let last: string | undefined;
  let reading = false;
  let stopped = false;
  async function tick() {
    if (reading) return;
    reading = true;
    let current: string;
    try {
      const { at: _at, ...status } = await o.read();
      current = JSON.stringify(status);
    } catch {
      current = "unavailable";
    } finally {
      reading = false;
    }
    if (stopped) return;
    if (last !== undefined && current !== last) o.changed();
    last = current;
  }
  void tick();
  const timer = setInterval(() => void tick(), o.intervalMs ?? REMOTE_FOLLOW_MS);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** Follows the pool host `root` uses; see followRemoteStatus. */
export function followRemotePool(
  root: string,
  remote: { url: string },
  changed: () => void,
  intervalMs?: number,
) {
  const paths = resolvePaths(resolve(root));
  return followRemoteStatus({ read: () => remoteStatus({ remote, paths }), changed, intervalMs });
}

/**
 * The placement-relevant part of a pool host's status: its accounts and whether they can serve,
 * and whether the pool is spent. Window utilization is excluded: it ticks with the requests a
 * turn makes, and a routing-marker bump on each tick would respawn Claude about as often as
 * having no event stream at all. The full status still drives the quota events in proxy-rpc.
 */
export function remotePlacement(status: Awaited<ReturnType<typeof remoteStatus>>) {
  return {
    accounts: status.accounts.map(({ id, enabled, state, eligible }) => ({
      id,
      enabled,
      state,
      eligible,
    })),
    spent: status.spentUntil !== null,
  };
}

/** Follows a pool host's placement; see remotePlacement and followRemoteStatus. */
export function followRemotePlacement(
  root: string,
  remote: { url: string },
  changed: () => void,
  intervalMs?: number,
) {
  const paths = resolvePaths(resolve(root));
  return followRemoteStatus({
    read: async () => ({ at: "", ...remotePlacement(await remoteStatus({ remote, paths })) }),
    changed,
    intervalMs,
  });
}
