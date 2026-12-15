// One push per newly appearing needs_user item: "Needs you" and the session's title only, never
// anything from the item's own text (docs/notifications.md). Needs live in session metadata under
// the work record, so the daemon reads them from native session.metadata.updated events and from
// the catch-up inventory; a session's needs present at first sight never notify.
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { field, isRecord } from "@hoorse/protocol/guards";
import { redactText } from "@hoorse/protocol/problem-log";
import { readWork } from "@hoorse/protocol/work";
import type { PushPayload } from "./push-service.js";

/** What every needs push is titled; the body names only the session. */
export const NEEDS_PUSH_TITLE = "Needs you";
const UNTITLED = "Untitled session";
const MAX_BODY_GRAPHEMES = 160;
const MAX_BODY_BYTES = 768;
const MAX_KNOWN_SESSIONS = 2_048;
const MAX_SEEN_NEEDS = 4_096;

/** The open needs_user ids of a session's own record; a copy naming another owner reads as none. */
export function workNeedIds(session: {
  id: string;
  metadata?: Readonly<Record<string, unknown>> | null;
}): string[] {
  return readWork(session)?.needs.map((need) => need.id) ?? [];
}

function sessionNeeds(sessionID: string, metadata: unknown): { sessionID: string; ids: string[] } {
  return {
    sessionID,
    ids: workNeedIds({ id: sessionID, metadata: isRecord(metadata) ? metadata : null }),
  };
}

/** The session a session.metadata.updated event names and the open needs_user ids its record holds. */
export function workMetadataEvent(
  event: OpenCodeNativeEvent,
): { sessionID: string; ids: string[] } | null {
  if (event.type !== "session.metadata.updated") return null;
  const sessionID = field(event.data, "sessionID");
  if (typeof sessionID !== "string" || sessionID.length === 0) return null;
  return sessionNeeds(sessionID, field(event.data, "metadata"));
}

/** The session a session.created or session.forked event introduces, with its own record's needs. */
export function workSessionEvent(
  event: OpenCodeNativeEvent,
): { sessionID: string; ids: string[] } | null {
  if (event.type !== "session.created" && event.type !== "session.forked") return null;
  const info = field(event.data, "info");
  const named = field(event.data, "sessionID");
  let sessionID = typeof named === "string" && named.length > 0 ? named : undefined;
  if (!sessionID && isRecord(info) && typeof info.id === "string" && info.id.length > 0) {
    sessionID = info.id;
  }
  if (!sessionID) return null;
  return sessionNeeds(sessionID, isRecord(info) ? info.metadata : undefined);
}

/**
 * Which needs are new. A session the daemon has not seen before is taken as it stands: every need
 * already in its record is recorded and none notifies. After that, each id not seen before is
 * returned once and never again (by need id, per session), whether the item later resolves or not.
 */
export class WorkNeeds {
  private readonly known = new Set<string>();
  private readonly seen = new Set<string>();

  private remember(set: Set<string>, value: string, limit: number): void {
    set.add(value);
    if (set.size <= limit) return;
    const oldest = set.values().next();
    if (!oldest.done) set.delete(oldest.value);
  }

  /** A session already observed (catch-up inventory, creation): its open needs are the baseline. */
  noteSession(sessionID: string, ids: readonly string[]): void {
    this.remember(this.known, sessionID, MAX_KNOWN_SESSIONS);
    for (const id of ids) this.remember(this.seen, this.key(sessionID, id), MAX_SEEN_NEEDS);
  }

  /** The ids in a metadata update that newly appeared; all of them are remembered. */
  arrived(sessionID: string, ids: readonly string[]): string[] {
    if (!this.known.has(sessionID)) {
      this.noteSession(sessionID, ids);
      return [];
    }
    const fresh: string[] = [];
    for (const id of ids) {
      const key = this.key(sessionID, id);
      if (this.seen.has(key)) continue;
      this.remember(this.seen, key, MAX_SEEN_NEEDS);
      fresh.push(id);
    }
    return fresh;
  }

  private key(sessionID: string, id: string): string {
    return `${sessionID}\u0000${id}`;
  }
}

function cleanTitle(text: string): string {
  const normalized = text
    .replace(/\p{Cc}/gu, (character) => ("\n\r\t".includes(character) ? character : ""))
    .replace(/\p{Surrogate}/gu, "\uFFFD");
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of redactText(normalized).split(/\r?\n/u)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
    } else if (!fence) lines.push(line);
  }
  return lines.join(" ").replace(/\s+/gu, " ").trim();
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Bounds the session title to the relay's budget, in graphemes and UTF-8 bytes. */
function boundedTitle(text: string): string {
  const parts: string[] = [];
  let bytes = 0;
  for (const { segment } of segmenter.segment(text)) {
    const size = Buffer.byteLength(segment, "utf8");
    if (parts.length >= MAX_BODY_GRAPHEMES || bytes + size > MAX_BODY_BYTES) {
      while (parts.length >= MAX_BODY_GRAPHEMES || bytes + 3 > MAX_BODY_BYTES) {
        bytes -= Buffer.byteLength(parts.pop()!, "utf8");
      }
      return parts.join("").trimEnd() + "…";
    }
    parts.push(segment);
    bytes += size;
  }
  return text;
}

/**
 * The push payload for a needs_user item: "Needs you" and the session's name only. The name is
 * OpenCode's prompt-derived title, else the folder's, cleaned and redacted like every other push.
 */
export function buildNeedsPush(input: {
  serverId: string;
  sessionID: string;
  session: { title?: string; location?: { directory?: string } };
}): PushPayload | null {
  const folder = input.session.location?.directory
    ?.replace(/[\\/]+$/u, "")
    .split(/[\\/]/u)
    .at(-1);
  const name = cleanTitle(input.session.title ?? "") || cleanTitle(folder ?? "") || UNTITLED;
  const body = boundedTitle(name);
  const data = { serverId: input.serverId, sessionID: input.sessionID };
  if (Buffer.byteLength(JSON.stringify(data), "utf8") > 512) return null;
  return { title: NEEDS_PUSH_TITLE, body, data };
}
