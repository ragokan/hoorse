import { Effect, Schedule } from "effect";
import type { Context } from "@opencode/plugin/promise/plugin";
import { isSessionNotFound } from "../delegation/native-errors.js";
import { tryLocked } from "../runtime/locks.js";
import { ownService, type OwnServiceClient } from "../runtime/own-service.js";
import { scopedPromise } from "../runtime/promise.js";
import { pluginService } from "../runtime/service.js";
import { serviceRole } from "../runtime/service-role.js";
import { operationPrefix } from "./operations.js";
import { PAIR_PREFIX, RATE_PREFIX, recentSends } from "./state.js";

type Storage = Pick<Context, "storage">;
interface ReadSessions {
  session: Pick<OwnServiceClient["session"], "get">;
}
interface Cursor {
  rate?: string;
  pair?: string;
}

const INTERVAL = 60_000;
const PAGE = 16;

/** At most one page per kind per pass. Recheck inside the same locks used by sends. */
export async function sweepPeerStorage(
  ctx: Storage,
  client: ReadSessions,
  cursor: Cursor,
  now: number,
  signal: AbortSignal,
) {
  const rates = await ctx.storage.scan({ prefix: RATE_PREFIX, after: cursor.rate, limit: PAGE });
  for (const { key } of rates.entries) {
    await tryLocked(
      key,
      async () => {
        if (recentSends(await ctx.storage.get(key), now).length === 0)
          await ctx.storage.remove(key);
      },
      signal,
    );
  }
  const pairs = await ctx.storage.scan({ prefix: PAIR_PREFIX, after: cursor.pair, limit: PAGE });
  for (const { key } of pairs.entries) {
    const [left, right, extra] = key.slice(PAIR_PREFIX.length).split("/");
    if (!left || !right || extra !== undefined) continue;
    await tryLocked(
      key,
      async () => {
        const deleted = (sessionID: string) =>
          client.session.get({ sessionID }, { signal }).then(
            () => false,
            (error: unknown) => {
              signal.throwIfAborted();
              // An unreadable endpoint does not block cleanup of the rest of the page.
              return isSessionNotFound(error);
            },
          );
        if (!(await deleted(left)) && !(await deleted(right))) return;
        const operations = await ctx.storage.scan({ prefix: operationPrefix(key), limit: PAGE });
        for (const row of operations.entries) await ctx.storage.remove(row.key);
        // Leave the pair as an anchor for the next pass if operation rows remain.
        if (!operations.next) await ctx.storage.remove(key);
      },
      signal,
    );
  }
  return { rate: rates.next, pair: pairs.next };
}

const sweepKey = Symbol.for("opencode-improved.peers.sweep.v1");
const globals = globalThis as typeof globalThis & { [sweepKey]?: { ctx: Storage } };

export function startPeerCleanup(ctx: Storage) {
  if (serviceRole(process.argv) !== "owner") return;
  const current = globals[sweepKey];
  if (current) {
    current.ctx = ctx;
    return;
  }
  const sweep = (globals[sweepKey] = { ctx });
  let cursor: Cursor = {};
  pluginService().fork(
    scopedPromise(async (owner) => {
      const signal = AbortSignal.any([owner, AbortSignal.timeout(10_000)]);
      const client = await ownService();
      cursor = await sweepPeerStorage(sweep.ctx, client, cursor, Date.now(), signal);
    }).pipe(
      Effect.catch(() => Effect.void),
      Effect.repeat(Schedule.spaced(INTERVAL)),
      Effect.delay(INTERVAL),
    ),
  );
}
