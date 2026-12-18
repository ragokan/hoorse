/// <reference lib="es2024.collection" />

import "@hoorse/protocol/arktype.config";
import { isSessionNotFoundError, type OpenCodeClient, type SessionInfo } from "@opencode/client";
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { type } from "arktype";

// Inventory pages and individual message reads retry from the same start if a read times out.
const READ_TIMEOUT_MS = 10_000;
const PendingInput = type({ "+": "ignore", id: "string > 0", sessionID: "string > 0" });
const PendingInputs = type({ permissions: [PendingInput, "[]"], forms: [PendingInput, "[]"] });

function timeout(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
}

/**
 * Every unarchived session, read page by page with a fresh timeout for each page. A failed,
 * malformed or looping read throws, so nothing is pruned from a partial inventory: unreachable
 * is not deleted.
 */
export async function sessionInventory(opencode: OpenCodeClient, signal: AbortSignal) {
  const sessions: SessionInfo[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await opencode.session.list(
      { archived: false, limit: 200, cursor },
      { signal: timeout(signal) },
    );
    if (!Array.isArray(page.data)) throw new Error("OpenCode returned a malformed session page");
    sessions.push(...page.data);
    cursor = page.cursor.next ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("OpenCode repeated a session page");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return sessions;
}

/**
 * The session's last turn as the live event that ended it, when it succeeded or failed after
 * `since`. The idle marker and that event share their native identity.
 */
export async function endedTurn(
  opencode: OpenCodeClient,
  session: SessionInfo,
  since: number,
  signal: AbortSignal,
): Promise<OpenCodeNativeEvent | undefined> {
  let marker;
  try {
    const page = await opencode.message.list(
      { sessionID: session.id, type: "idle", order: "desc", limit: 1 },
      { signal: timeout(signal) },
    );
    marker = page.data[0];
  } catch (error) {
    signal.throwIfAborted();
    if (isSessionNotFoundError(error)) return undefined;
    throw error;
  }
  if (marker?.type !== "idle" || marker.time.created <= since || !marker.id.startsWith("msg_"))
    return undefined;
  const id = `evt_${marker.id.slice(4)}`;
  if (marker.outcome === "succeeded")
    return { id, type: "session.execution.succeeded", data: { sessionID: session.id } };
  if (marker.outcome === "failed")
    return {
      id,
      type: "session.execution.failed",
      data: { sessionID: session.id, error: marker.error },
    };
  return undefined;
}

// What the plugin reads a session by: its identity and the folder it lists.
const pendingSession = ({ id, location }: SessionInfo) => ({
  id,
  location: { directory: location.directory },
});
/** Pending requests as live events. The plugin reads each running Location once. */
export async function pendingRequests(
  opencode: OpenCodeClient,
  sessions: readonly SessionInfo[],
  signal: AbortSignal,
): Promise<OpenCodeNativeEvent[]> {
  if (!sessions.length) return [];
  const folders = Map.groupBy(sessions, (session) => session.location.directory);
  const ordered = [...folders.values()].flatMap((folder) => folder.map(pendingSession));
  // Allow another read window for each 400 sessions (four of the former 100-session reads).
  // The tunnel's deadline still bounds the call.
  const read = AbortSignal.timeout(READ_TIMEOUT_MS * Math.ceil(sessions.length / 400));
  const result = await opencode.rpc.call(
    { rpcID: "opencode-improved", method: "sessions.pending.list", input: { sessions: ordered } },
    { signal: AbortSignal.any([signal, read]) },
  );
  const { permissions, forms } = PendingInputs.assert(result?.output);
  return [
    ...permissions.map((data): OpenCodeNativeEvent => ({ type: "permission.asked", data })),
    ...forms.map((form): OpenCodeNativeEvent => ({ type: "form.created", data: { form } })),
  ];
}

const Asked = type({ id: "string > 0", sessionID: "string > 0" });
const FormAsked = type({ form: Asked });
const PermissionAnswered = type({ requestID: "string > 0" });
const FormAnswered = type({ id: "string > 0" });

/** The permission or form request an event asks or settles, by its native identity. */
export function requestIdentity(
  event: OpenCodeNativeEvent,
): { id: string; sessionID?: string; settled: boolean } | undefined {
  let parsed;
  switch (event.type) {
    case "permission.asked":
      parsed = Asked(event.data);
      return parsed instanceof type.errors ? undefined : { ...parsed, settled: false };
    case "form.created":
      parsed = FormAsked(event.data);
      return !(parsed instanceof type.errors) && parsed.form.sessionID !== "global"
        ? { ...parsed.form, settled: false }
        : undefined;
    case "permission.replied":
      parsed = PermissionAnswered(event.data);
      return parsed instanceof type.errors ? undefined : { id: parsed.requestID, settled: true };
    case "form.replied":
    case "form.cancelled":
      parsed = FormAnswered(event.data);
      return parsed instanceof type.errors ? undefined : { id: parsed.id, settled: true };
    default:
      return undefined;
  }
}
