import type { Context } from "@opencode/plugin/promise/plugin";
import { Effect, Fiber } from "effect";
import { watchLocalInput } from "./input.js";
import { runtime } from "./runtime.js";
import type { Edge } from "./state.js";

/** A terminal read already in flight must finish before a follow-up installs its watcher. */
export async function restartLocalInput(ctx: Context, edge: Edge, signal: AbortSignal) {
  const previous = runtime.watchers.get(edge.operationID);
  if (previous)
    await Promise.all(previous.fibers.map((fiber) => Effect.runPromise(Fiber.interrupt(fiber))));
  await ctx.storage.set(`delegation/result/${edge.operationID}`, {
    status: "pending",
    observedAt: Date.now(),
  });
  await watchLocalInput(ctx, edge, signal);
}
