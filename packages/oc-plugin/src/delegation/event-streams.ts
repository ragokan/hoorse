import type { Context } from "@opencode/plugin/promise/plugin";
import type { NativeEvent, OwnServiceClient } from "../runtime/own-service.js";
import { sharedEvents, SharedEventStreamError } from "../runtime/event-hub.js";
import { problemTransition } from "../runtime/diagnostics.js";
import { nativeEventTypes } from "./changes.js";

type Transition = ReturnType<typeof problemTransition>;
interface LocalState {
  context: { current: Context };
  transition: Transition;
}
const sharedKey = Symbol.for("opencode-improved.delegation.local-stream.v1");
const globals = globalThis as typeof globalThis & { [sharedKey]?: LocalState };
const types = nativeEventTypes.join(",");

/**
 * Every local watcher reads this process's events through one shared native stream. A failure is
 * one `delegation.local_events` problem, not one per watched child.
 *
 * The key is process-wide on purpose. A development entry evaluates a copy of the plugin for each
 * Location, each with its own own-service client object, so keying on the client would open one
 * stream per folder. `ownService()` only ever accepts this process's own server, so every copy's
 * client reaches the same endpoint.
 */
export function localEvents(
  ctx: Context,
  client: Pick<OwnServiceClient, "event">,
  signal: AbortSignal,
): AsyncIterable<NativeEvent> {
  const local = (globals[sharedKey] ??= {
    context: { current: ctx },
    transition: problemTransition(() => globals[sharedKey]?.context.current, {
      code: "delegation.local_events",
      message: "Local delegation event stream unavailable",
    }),
  });
  local.context.current = ctx;
  return sharedEvents(
    `own:${types}`,
    (stream) => client.event.subscribe({ signal: stream, types: nativeEventTypes }),
    signal,
    {
      connected: () => local.transition.recovered(),
      closed: (error) => failed(local.transition, error),
    },
  );
}

async function failed(transition: Transition, error: SharedEventStreamError) {
  if (error.ended) await transition.failed("events", undefined, "stream_ended");
  else await transition.failed("events", error.cause);
}

/** The shared native stream already reports its own failures. */
export function sharedFailure(error: unknown) {
  return error instanceof Error && error.name === "SharedEventStreamError";
}
