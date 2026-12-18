import type { Context } from "@opencode/plugin/promise/plugin";
import { isAttentionNotice, observeAttention } from "./attention.js";
import { pendingAttention } from "./attention-wire.js";
import { subtree } from "./ancestry.js";
import { ownService } from "./service.js";
import type { Edge } from "./state.js";
import { watch } from "./wake.js";
import { activeWork, working } from "./active-work.js";
import { observeDescendants } from "./settlement.js";
import type { Observation } from "./runtime.js";
import { localEvents } from "./event-streams.js";

export async function localInputSnapshot(ctx: Context, edge: Edge, signal: AbortSignal) {
  const client = await ownService(signal);
  const session = await client.session.get({ sessionID: edge.sessionID }, { signal });
  if (session.time.archived !== undefined)
    return {
      session,
      status: "completed",
      running: false,
      pendingInput: [],
      attentionComplete: true,
      terminal: true,
      nativeSessionIDs: [edge.sessionID],
    };
  const attention = await observeAttention(ctx, client, edge.sessionID, signal);
  const work = await activeWork(client, signal);
  const descendants = await subtree(edge.sessionID, signal, 256, client);
  const nativeSessionIDs = [edge.sessionID, ...descendants.map((child) => child.id)];
  const inbox = await client.session.inbox.list({ sessionID: edge.sessionID }, { signal });
  const settlement = await observeDescendants(ctx, client, edge.sessionID, work, signal);
  const running =
    nativeSessionIDs.some((sessionID) => working(work, sessionID)) ||
    inbox.some((item) => !isAttentionNotice(item)) ||
    settlement.running;
  // Settlement rereads native input after attention. Its newer complete proof, or a known
  // active/queued execution, survives a partial detail read; a stopped turn stays unknown.
  const latestSession = settlement.root ?? session;
  const terminal = !running && !settlement.unknown && latestSession.outcome !== undefined;
  let status = "unknown";
  if (terminal) status = "completed";
  else if (running) status = "running";
  return {
    session: latestSession,
    ...attention,
    nativeSessionIDs,
    status,
    running,
    terminal,
  };
}

/** Native owns local completion; the process watcher owns only input notices. */
export async function watchLocalInput(ctx: Context, edge: Edge, signal?: AbortSignal) {
  return watch(
    ctx,
    edge,
    (active) => localInputSnapshot(ctx, edge, active),
    async function* (active) {
      // One shared native stream serves every watched child; see runtime/event-hub.ts.
      yield* localEvents(ctx, await ownService(active), active);
    },
    signal,
  );
}

/** Native invalidations drive the shared snapshot, including forms holding an agent loop open. */
export async function waitForInput(observation: Observation | undefined, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    if (!observation) return { status: "unknown", terminal: false };
    const version = observation.version;
    const snapshot = observation.latest;
    if (!snapshot) {
      if (observation.closed) return { status: "unknown", terminal: false };
      await observation.changed(version, signal);
      continue;
    }
    const pendingInput = pendingAttention(snapshot.pendingInput);
    if (pendingInput.length) return { ...snapshot, status: "pending-input", pendingInput };
    if (snapshot.terminal === true || snapshot.status === "unknown") return snapshot;
    if (observation.closed) return { ...snapshot, status: "unknown", terminal: false };
    await observation.changed(version, signal);
  }
}
