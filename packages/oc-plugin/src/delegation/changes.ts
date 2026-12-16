import type { Rpc } from "@opencode/plugin";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { RpcRegistration } from "@opencode/plugin/promise/rpc";

/** Native changes invalidate receipt-authorized snapshots; no input contents travel over SSE. */
export const nativeEventTypes = [
  "location.shutdown",
  "form.created",
  "form.replied",
  "form.cancelled",
  "permission.asked",
  "permission.replied",
  "session.created",
  "session.forked",
  "session.archived",
  "session.unarchived",
  "session.deleted",
  "session.synthetic",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.inbox.delivery.changed",
  "rpc.opencode-improved.delegation.changed",
] as const;

interface Publisher {
  registration: RpcRegistration<Rpc.PortableDefinition>;
}

const key = Symbol.for("opencode-improved.delegation-publishers.v1");
const globals = globalThis as typeof globalThis & { [key]?: Map<string, Publisher> };
// Watchers survive Location eviction. Resolve the live registration, not their original Context.
const publishers = (globals[key] ??= new Map());

function activePublisher(ctx: Context) {
  // The event is host-wide and carries only an invalidation ID. A process-owned watcher can
  // outlive its Location; any surviving registration of this same event can relay its change.
  return publishers.get(ctx.location.directory) ?? publishers.values().next().value;
}

export async function publishDelegationChange(ctx: Context, sessionID: string) {
  await activePublisher(ctx)?.registration.events.emit("delegation.changed", { sessionID });
}

export async function publishEdgesChange(ctx: Context) {
  await activePublisher(ctx)?.registration.events.emit("edges.changed", {});
}

export function createDelegationChanges(ctx: Context) {
  let publisher: Publisher | undefined;
  let closed = false;
  return {
    events: {
      "edges.changed": {
        schema: { type: "object", properties: {}, required: [], additionalProperties: false },
      },
      "delegation.changed": {
        schema: {
          type: "object",
          properties: { sessionID: { type: "string" } },
          required: ["sessionID"],
          additionalProperties: false,
        },
      },
    } as const,
    onRegistered(registration: RpcRegistration<Rpc.PortableDefinition>) {
      if (closed) return;
      publisher = { registration };
      publishers.set(ctx.location.directory, publisher);
    },
    close() {
      closed = true;
      if (publisher !== undefined && publishers.get(ctx.location.directory) === publisher)
        publishers.delete(ctx.location.directory);
    },
  };
}
