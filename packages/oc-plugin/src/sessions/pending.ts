import type {
  DebugLocationListOutput,
  FormInfo,
  PermissionRequest,
  SessionInfo,
} from "@opencode/client";
import { NativeTransportError, ownService } from "../runtime/own-service";
import { locked } from "../runtime/locks";

const LANES = 8;

async function availableInputs<Value>(
  read: () => Promise<Value[]>,
  absent: readonly string[],
  signal: AbortSignal,
  retry = true,
): Promise<Value[]> {
  signal.throwIfAborted();
  try {
    return await read();
  } catch (error) {
    signal.throwIfAborted();
    if (
      error &&
      typeof error === "object" &&
      "_tag" in error &&
      absent.includes(String(error._tag))
    )
      return [];
    if (
      retry &&
      error instanceof NativeTransportError &&
      error.cause instanceof Error &&
      "code" in error.cause &&
      error.cause.code === "ECONNRESET"
    )
      return availableInputs(read, absent, signal, false);
    throw error;
  }
}

// Native has no host-wide pending read, only one per Location (and one per session), so the work
// is two reads for each live Location the sessions asked for, not two for each session.
export function createPendingInputsRpc() {
  return {
    methods: {
      "sessions.pending.list": {
        input: {
          type: "object",
          additionalProperties: false,
          required: ["sessions"],
          properties: {
            sessions: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["id", "location"],
                properties: {
                  id: { type: "string", minLength: 1, maxLength: 256 },
                  location: {
                    type: "object",
                    required: ["directory"],
                    properties: { directory: { type: "string" } },
                  },
                },
              },
            },
          },
        },
        output: {
          type: "object",
          additionalProperties: false,
          required: ["permissions", "forms"],
          properties: {
            permissions: { type: "array", items: { type: "object", additionalProperties: true } },
            forms: { type: "array", items: { type: "object", additionalProperties: true } },
          },
        },
      },
    },
    handlers: {
      async "sessions.pending.list"(input: unknown, context: { signal: AbortSignal }) {
        const { sessions } = input as { sessions: Pick<SessionInfo, "id" | "location">[] };
        if (sessions.some((session) => session.id === "global"))
          throw new Error("Global forms require a selected folder");
        const service = await ownService();
        const live = new Set(
          (
            await service.request<DebugLocationListOutput>("GET", "/api/debug/location", {
              signal: context.signal,
            })
          ).map((location) => location.directory),
        );
        // Pending stores are location-local and ephemeral. Do not boot cold locations merely to
        // discover that their pending stores are empty: a Location-wide read boots one.
        // The client location is only a liveness hint and the rows are filtered to the sessions
        // asked for, so a session that moved away from it is left to its own events.
        const order = new Map<string, number>();
        const wanted = new Map<string, Set<string>>();
        for (const { id, location } of sessions) {
          if (!live.has(location.directory)) continue;
          if (!order.has(id)) order.set(id, order.size);
          const ids = wanted.get(location.directory) ?? new Set<string>();
          wanted.set(location.directory, ids.add(id));
        }
        // One read of each kind answers for every session of a Location. Process-wide lanes bound
        // all clients and Locations, including hot reloads.
        const reads = [...wanted].map(async ([directory, ids], index) => {
          const options = { signal: context.signal, query: { location: { directory } } };
          const read = <Row extends { sessionID: string }>(path: string, lane: number) =>
            // A caller that gave up leaves the lane's queue instead of reading for nobody later.
            locked(
              `sessions/pending/${lane % LANES}`,
              () =>
                availableInputs(
                  async () => (await service.request<{ data: Row[] }>("GET", path, options)).data,
                  ["LocationNotFoundError"],
                  context.signal,
                ),
              context.signal,
            ).then((rows) => rows.filter((row) => ids.has(row.sessionID)));
          const [permissions, forms] = await Promise.all([
            read<PermissionRequest>("/api/permission/request", index * 2),
            read<FormInfo>("/api/form", index * 2 + 1),
          ]);
          return { permissions, forms };
        });
        const rows = await Promise.all(reads);
        // Answer in the order the sessions were asked for.
        const byRequest = <Row extends { sessionID: string }>(found: Row[]) =>
          found.sort((a, b) => order.get(a.sessionID)! - order.get(b.sessionID)!);
        return {
          permissions: byRequest(rows.flatMap((row) => row.permissions)),
          forms: byRequest(rows.flatMap((row) => row.forms)),
        };
      },
    },
  } as const;
}
