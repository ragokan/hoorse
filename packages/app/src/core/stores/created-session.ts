// A just-created session's grace window (opencode/created-session.ts): a session this client
// created exists, so a read that answers "not found" moments later raced the write or reached
// a lagging replica; it is not a deletion (the session's own `session.deleted` event is). Reads
// for such a session repeat on a short backoff instead of being believed, and a catalog sync
// that has not caught up yet does not drop the record. Past the window a not-found is believed.
import { isNotFound } from "../api";

export const CREATED_GRACE_MS = 30_000;
const RETRY_DELAYS_MS = [200, 400, 800, 1_600, 3_200, 6_400] as const;

export interface CreatedSessions<Info extends { id: string }> {
  remember(info: Info): void;
  get(id: string): Info | undefined;
  /** Inside the window in which a not-found read is not believed. */
  recent(id: string): boolean;
  /** The records still inside their window (a lagging catalog sync keeps listing these). */
  recentRecords(): Info[];
  /** An authoritative deletion ends the grace period too. */
  remove(id: string): void;
}

/** The sessions one client created lately (per host store). */
export function createdSessions<Info extends { id: string }>(now: () => number = Date.now): CreatedSessions<Info> {
  const records = new Map<string, Info>();
  const times = new Map<string, number>();
  const recent = (id: string) => {
    const at = times.get(id);
    return at !== undefined && now() - at < CREATED_GRACE_MS;
  };
  return {
    remember(info) {
      for (const [id, at] of times) if (now() - at >= CREATED_GRACE_MS) times.delete(id);
      records.set(info.id, info);
      times.set(info.id, now());
    },
    get: (id) => records.get(id),
    recent,
    recentRecords: () => [...records.values()].filter((info) => recent(info.id)),
    remove(id) {
      records.delete(id);
      times.delete(id);
    },
  };
}

/**
 * Runs a read naming `sessionID`, and runs it again while it answers "not found" for a session
 * created lately. Every other failure, and a not-found once the window has passed, is the
 * read's own answer. (The source also matches the error's session id; NSH's not-found carries
 * none, and these reads are session-scoped.)
 */
export async function readWhileJustCreated<Value>(
  recent: () => boolean,
  read: () => Promise<Value>,
  signal?: AbortSignal,
  onMissing?: (attempt: number) => void,
): Promise<Value> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (failure) {
      if (!isNotFound(failure) || !recent() || attempt >= RETRY_DELAYS_MS.length) throw failure;
      onMissing?.(attempt);
      await wait(RETRY_DELAYS_MS[attempt]!, signal);
    }
  }
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", stop, { once: true });
  });
}
