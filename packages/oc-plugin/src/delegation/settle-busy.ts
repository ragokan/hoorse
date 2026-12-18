import type { SessionInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { ownService, type OwnServiceClient } from "../runtime/own-service.js";
import { deleteInboxRow } from "./attention-inbox.js";

/**
 * OpenCode 2.6.1 records no idle for a turn a service shutdown interrupted, and only restart
 * recovery's resume settles it later. A session recovery does not resume keeps reading busy
 * while nothing runs, and `session.interrupt` has nothing to stop. Archive settles it: a
 * synthetic input starts a native run, and its first step interrupts it before any model call,
 * so native records the turn as interrupted and idle.
 */
const SOURCE = "opencode-improved.settle-busy";
const settleKey = (sessionID: string) => `delegation/settle-busy/${sessionID}`;

export function staleBusy(session: Pick<SessionInfo, "time">) {
  return (
    session.time.busy !== undefined &&
    (session.time.idle === undefined || session.time.busy > session.time.idle)
  );
}

export async function registerBusySettle(ctx: Plugin.Context) {
  await ctx.session.hook("experimental.step", async ({ sessionID, first }) => {
    if (!first || !(await ctx.storage.get(settleKey(sessionID)))) return;
    const client = await ownService();
    for (const item of await client.session.inbox.list({ sessionID }))
      if (item.type === "synthetic" && item.payload.metadata?.source === SOURCE)
        await deleteInboxRow(client, sessionID, item.id);
    await client.session.interrupt({ sessionID, resume: false });
  });
}

/** Best effort: a session that stays busy is archived anyway, as before. */
export async function settleStaleBusy(
  ctx: Plugin.Context,
  client: OwnServiceClient,
  session: SessionInfo,
  signal: AbortSignal,
) {
  if (!staleBusy(session)) return;
  const sessionID = session.id;
  if ((await client.session.active({ signal }))[sessionID] !== undefined) return;
  if (!staleBusy(await client.session.get({ sessionID }, { signal }))) return;
  await ctx.storage.set(settleKey(sessionID), true);
  try {
    await client.session.synthetic(
      {
        sessionID,
        text: "Settle the interrupted turn before archive.",
        metadata: { source: SOURCE },
        delivery: "steer",
      },
      { signal },
    );
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
      if (!staleBusy(await client.session.get({ sessionID }, { signal }))) return;
      await Bun.sleep(50);
    }
  } catch {
    signal.throwIfAborted();
  } finally {
    await ctx.storage.remove(settleKey(sessionID));
  }
}
