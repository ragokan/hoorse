// Work → Board on the device: which sessions link each GitHub item, read from the Work records already in every
// session's metadata (no RPC). The item page lists them, the nav count promotes a linked item with open needs, and a
// Project card shows its session chip.
import type { WorkNeed, WorkRecord } from "@hoorse/protocol/work";
import { readWork } from "@hoorse/protocol/work";
import { sessionIsRunning, sessionTitle, type Core, type SessionInfo } from "../../core";

export interface BoardSession {
  hostId: string;
  sessionId: string;
  title: string;
  folder: string;
  running: boolean;
  /** Epoch ms of the session's last update. */
  updated: number;
  /** The session's open Work needs, oldest first. */
  needs: WorkNeed[];
}

interface Linked {
  session: SessionInfo;
  record: WorkRecord;
}

/** Per host, the root sessions with links, by the identity of the host's sorted session list (it changes on every catalog change). */
const linkedByList = new WeakMap<readonly SessionInfo[], Linked[]>();

function linkedSessions(sessions: readonly SessionInfo[]): Linked[] {
  let linked = linkedByList.get(sessions);
  if (!linked) {
    linked = [];
    for (const session of sessions) {
      // A subagent has no Work card, and an archived session is off the Board.
      if (session.parentID || session.time.archived) continue;
      const record = readWork(session);
      if (record?.links.length) linked.push({ session, record });
    }
    linkedByList.set(sessions, linked);
  }
  return linked;
}

/**
 * Lower-cased ref → the sessions linking it, newest update first, over every connected host's non-archived root
 * sessions. A plain tracked read: memo it where it's used (`computed(() => sessionsByRef(core))`). Each host's
 * scan is kept until its session list changes, so a status change costs only the linked sessions.
 */
export function sessionsByRef(core: Core): Map<string, BoardSession[]> {
  const index = new Map<string, BoardSession[]>();
  for (const host of core.hosts()) {
    if (!host.connected()) continue;
    for (const { session, record } of linkedSessions(host.sessions())) {
      const entry: BoardSession = {
        hostId: host.id,
        sessionId: session.id,
        title: sessionTitle(session),
        folder: session.location.directory,
        running: sessionIsRunning(host.sessionStatus(session.id)),
        updated: session.time.updated,
        needs: record.needs,
      };
      for (const link of record.links) {
        const key = link.ref.toLowerCase();
        const list = index.get(key);
        if (!list) index.set(key, [entry]);
        else if (!list.some((other) => other.hostId === entry.hostId && other.sessionId === entry.sessionId)) list.push(entry);
      }
    }
  }
  for (const list of index.values()) if (list.length > 1) list.sort((a, b) => b.updated - a.updated);
  return index;
}
const spanByIndex = new WeakMap<ReadonlyMap<string, BoardSession[]>, boolean>();

/**
 * Whether the Board's linked sessions sit in two or more folders. Session rows draw their folder's tile only then: with
 * one folder it tells nothing apart.
 */
export function spansFolders(index: ReadonlyMap<string, BoardSession[]>): boolean {
  let spans = spanByIndex.get(index);
  if (spans === undefined) {
    const folders = new Set<string>();
    for (const list of index.values()) for (const session of list) folders.add(session.folder);
    spans = folders.size > 1;
    spanByIndex.set(index, spans);
  }
  return spans;
}
