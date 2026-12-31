import type { Plugin, Rpc } from "@opencode/plugin";
import type { RpcCallContext, RpcHandlers, RpcRegistration } from "@opencode/plugin/promise/rpc";
import type { SessionInfo } from "@opencode/client";
import { activeWork, working } from "../delegation/active-work";
import { isAttentionNotice } from "../delegation/attention";
import { isSessionNotFound } from "../delegation/native-errors";
import { createSettlementRpc } from "../delegation/settlement-rpc";
import { locked, tryLocked } from "../runtime/locks";
import { ownService, type NativeEvent, type OwnServiceClient } from "../runtime/own-service";
import { diagnosticReason, reportProblem } from "../runtime/problems";
import { pluginService } from "../runtime/service";
import { serviceSubscription } from "../runtime/subscription";
import { isRecord } from "../shared/record";
import { marksDatabase, publishMarksSource } from "./marks-database";
import { openMarksStore, type MarkAction } from "./marks-store";
import { AnnotationError, empty, policyErrors, revision as revisionSchema, text } from "./policy";
import { readAnnotation } from "./record";

const lifecycleEvents = [
  "session.deleted",
  "session.archived",
  "session.unarchived",
  "session.execution.started",
  "session.retry.scheduled",
  "session.inbox.enqueued",
  "session.synthetic",
  "session.shell.started",
  "session.compaction.started",
  "permission.asked",
  "form.created",
  "session.metadata.updated",
  "session.moved",
] as const;

type Store = ReturnType<typeof openMarksStore>;
type Registration = RpcRegistration<Rpc.PortableDefinition>;
const key = Symbol.for("opencode-improved.marks.v1");
const globals = globalThis as typeof globalThis & {
  [key]?: {
    open?: Promise<Store>;
    watch?: Promise<void>;
    publishers: Set<Registration>;
    published: number;
  };
};
const state = (globals[key] ??= { publishers: new Set<Registration>(), published: 0 });

function report(code: string, error: unknown) {
  reportProblem({
    code: `marks.${code}`,
    message: `Session marks ${code} (${diagnosticReason(error)}).`,
  });
}

function openStore(client: OwnServiceClient) {
  state.open ??= (async () => {
    const database = await marksDatabase((await client.server.info()).version);
    const store = openMarksStore(database);
    state.published = store.revision();
    pluginService().add(store.close);
    // Only for marks another OpenCode process wrote: this one publishes its own at once.
    const poll = setInterval(() => void publish(store), 1000);
    poll.unref();
    pluginService().add(() => clearInterval(poll));
    await publishMarksSource(database).catch((error: unknown) =>
      report("source_unavailable", error),
    );
    return store;
  })().catch((error: unknown) => {
    state.open = undefined;
    throw error;
  });
  return state.open;
}

async function publish(store: Store) {
  try {
    await tryLocked("marks:publish", async () => {
      const publisher = state.publishers.values().next().value;
      const event = publisher && store.changeSince(state.published);
      if (!event) return;
      await publisher.events.emit("marks.changed", { ...event, change: { ...event.change } });
      state.published = event.revision;
    });
  } catch (error) {
    // The write committed already. The next poll retries publication.
    if (!pluginService().closed) report("publish_failed", error);
  }
}

function stay(info: SessionInfo) {
  return Math.max(info.time.created, info.time.busy ?? 0, info.time.idle ?? 0);
}

function quiet(info: SessionInfo) {
  const viewed = info.time.viewed ?? 0;
  return (
    info.time.archived === undefined &&
    (!!info.parentID ||
      ((readAnnotation(info)?.unread?.at ?? -1) < viewed && (info.time.idle ?? 0) <= viewed))
  );
}

async function clear(store: Store, row: NonNullable<ReturnType<Store["row"]>>, pin: boolean) {
  const change = store.apply(row.sessionID, {
    op: "clear",
    atRevision: row.revision,
    pin,
  });
  if (change) await publish(store);
}

async function reconcile(client: OwnServiceClient, store: Store, signal: AbortSignal) {
  let active: Awaited<ReturnType<typeof activeWork>> | undefined;
  for (const { sessionID } of store.snapshot().rows) {
    const row = store.row(sessionID);
    if (!row) continue;
    try {
      const info = await client.session.get({ sessionID }, { signal });
      if (info.time.archived !== undefined) await clear(store, row, true);
      else if (row.doneStay !== null) {
        if (
          stay(info) !== row.doneStay ||
          !quiet(info) ||
          working((active ??= await activeWork(client, signal)), sessionID)
        ) {
          await clear(store, row, false);
          continue;
        }
        const [inbox, forms, permits] = await Promise.all([
          client.session.inbox.list({ sessionID }, { signal }),
          client.session.form.list({ sessionID }, { signal }),
          client.permission.list({ sessionID }, { signal }),
        ]);
        if (forms.length || permits.length || inbox.some((item) => !isAttentionNotice(item)))
          await clear(store, row, false);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (isSessionNotFound(error)) await clear(store, row, true);
      else report("reconcile_failed", error);
    }
  }
}

async function observed(
  client: OwnServiceClient,
  store: Store,
  event: NativeEvent,
  signal: AbortSignal,
) {
  const id =
    event.data.sessionID ??
    (isRecord(event.data.form) ? event.data.form.sessionID : undefined) ??
    (isRecord(event.data.info) ? event.data.info.id : undefined);
  if (typeof id !== "string") return;
  await locked(
    `marks:${id}`,
    async () => {
      const row = store.row(id);
      if (!row) return;
      if (
        event.type === "session.archived" ||
        event.type === "session.unarchived" ||
        event.type === "session.deleted"
      ) {
        await clear(store, row, true);
        return;
      }
      if (
        row.doneStay === null ||
        (typeof event.created === "number" && event.created < row.doneStay)
      )
        return;
      if (event.type === "session.metadata.updated") {
        const current = await client.session.get({ sessionID: id }, { signal });
        if (quiet(current) && stay(current) === row.doneStay) return;
      }
      await clear(store, row, false);
    },
    signal,
  );
}

function watch(client: OwnServiceClient, store: Store) {
  state.watch ??= serviceSubscription(
    pluginService(),
    async (signal, lifecycle) => {
      for await (const event of client.event.subscribe({ types: lifecycleEvents, signal })) {
        if (event.type === "server.connected") {
          lifecycle.ready();
          await reconcile(client, store, signal);
          lifecycle.reconciled();
          continue;
        }
        try {
          await observed(client, store, event, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (!isSessionNotFound(error)) report("event_failed", error);
        }
      }
    },
    { label: "Session marks", delay: 1000 },
  ).catch((error: unknown) => {
    state.watch = undefined;
    throw error;
  });
  return state.watch;
}

const time = { type: "number", minimum: 0 } as const;
const nullableTime = { anyOf: [time, { type: "null" }] } as const;
const mark = {
  type: "object",
  additionalProperties: false,
  required: ["sessionID", "pinnedAt", "doneStay"],
  properties: { sessionID: text, pinnedAt: nullableTime, doneStay: nullableTime },
} as const;

const markVersion = { epoch: text, revision: revisionSchema } as const;
function isMarkAction(action: unknown): action is MarkAction {
  if (!isRecord(action)) return false;
  switch (action.op) {
    case "pin.set":
      return typeof action.pinned === "boolean";
    case "pin.move":
      return typeof action.pinnedAt === "number";
    case "done.set":
      return typeof action.stay === "number";
    default:
      return false;
  }
}

const actionSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["op", "pinned"],
      properties: {
        op: { const: "pin.set" },
        pinned: { type: "boolean" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["op", "pinnedAt"],
      properties: {
        op: { const: "pin.move" },
        pinnedAt: time,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["op", "stay"],
      properties: {
        op: { const: "done.set" },
        stay: time,
      },
    },
  ],
} as const;

const methods = {
  "marks.snapshot": {
    input: empty,
    output: {
      type: "object",
      additionalProperties: false,
      required: ["epoch", "revision", "rows"],
      properties: { ...markVersion, rows: { type: "array", items: mark } },
    },
    errors: policyErrors,
  },
  "marks.apply": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["sessionID", "action"],
      properties: { sessionID: text, action: actionSchema },
    },
    output: empty,
    errors: policyErrors,
  },
} as const;

const events = {
  "marks.changed": {
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["epoch", "revision"],
      properties: { ...markVersion, change: mark },
    },
  },
} as const;

export function createMarksRpc(ctx: Plugin.Context) {
  let publisher: Registration | undefined;
  const settlement = createSettlementRpc(ctx).handlers["sessions.settlement"];
  const idleOnly = () =>
    new AnnotationError("not_idle", "Only an Idle session can be marked as done");
  const stale = () =>
    new AnnotationError("stale_stay", "The session changed; try again when it is Idle");
  async function guard<T>(
    call: RpcCallContext<{ input: {}; output: {}; errors: typeof policyErrors }>,
    run: (client: OwnServiceClient, store: Store) => Promise<T>,
  ) {
    try {
      const client = await ownService();
      return await run(client, await openStore(client));
    } catch (error) {
      if (error instanceof AnnotationError)
        return call.error("annotations.policy", error.message, { code: error.code });
      if (isSessionNotFound(error))
        return call.error("annotations.policy", "Session not found", { code: "session_not_found" });
      throw error;
    }
  }

  const handlers: RpcHandlers<{
    id: "opencode-improved";
    methods: typeof methods;
    events: typeof events;
  }> = {
    "marks.snapshot": (_input, call) => guard(call, async (_client, store) => store.snapshot()),
    "marks.apply": (input, call) =>
      guard(call, async (client, store) => {
        if (!isRecord(input) || typeof input.sessionID !== "string" || !isMarkAction(input.action))
          throw new AnnotationError("bad_request");
        const { sessionID, action } = input;
        await watch(client, store);
        await locked(
          `marks:${sessionID}`,
          async () => {
            const read = () =>
              client.session.get({ sessionID }, { signal: call.signal }).catch((error: unknown) => {
                if (action.op === "done.set" && isSessionNotFound(error)) throw idleOnly();
                throw error;
              });
            const info = await read();
            if (action.op === "done.set") {
              if (!quiet(info)) throw idleOnly();
              if (stay(info) !== action.stay) throw stale();
              const proof = await settlement({ sessionID }, call).catch(() => {
                call.signal.throwIfAborted();
                throw idleOnly();
              });
              if (!proof.settled || proof.running) throw idleOnly();
              const current = await read();
              if (!quiet(current)) throw idleOnly();
              if (stay(current) !== action.stay) throw stale();
            } else if (action.op === "pin.set") {
              if (info.time.archived !== undefined)
                throw new AnnotationError("not_pinnable", "Only an active session can be pinned");
              if (info.parentID)
                throw new AnnotationError("not_pinnable", "Only a top-level chat can be pinned");
            } else if (info.parentID || info.time.archived !== undefined) return;
            call.signal.throwIfAborted();
            const change = store.apply(sessionID, action);
            if (change === null) throw new AnnotationError("pin_limit", "Pin at most 20 chats");
            if (change) await publish(store);
          },
          call.signal,
        );
        return {};
      }),
  };

  return {
    methods,
    handlers,
    events,
    onRegistered(registration: Registration) {
      state.publishers.add(registration);
      publisher = registration;
      void ownService()
        .then(async (client) => watch(client, await openStore(client)))
        .catch((error: unknown) => report("watch_failed", error));
    },
    close() {
      if (publisher) state.publishers.delete(publisher);
    },
  };
}
