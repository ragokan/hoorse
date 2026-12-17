// Where a Work card need or link sends the transcript: a message's row, or its tool call's row when
// the need or link names one. The stream registers itself while mounted, so a jump to a session whose
// stream mounts later (a subagent opened in the side panel) waits up to STREAM_JUMP_WAIT_MS.
// Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6 (H2).

import type { StreamItem, ToolCallItem } from "./logic/stream-types";

export interface JumpTarget {
  hostId: string;
  sessionId: string;
  messageID: string;
  callID?: string;
}

export type StreamJumper = (messageID: string, callID?: string) => Promise<boolean>;

/**
 * Whether a tool call's id names `callID`. A `needs_user` or `edit_work_items` record stores the tool
 * part's own id (`context.id`, e.g. `call_abc`); the stream's `AgentToolCallData.callId` is the
 * row id `<messageID>:tool:<part id>` (core/model/rows.ts), so both spellings match.
 */
export function toolCallIdMatches(callId: string, messageID: string, callID: string): boolean {
  return callId === callID || callId === `${messageID}:tool:${callID}` || callId.endsWith(`:tool:${callID}`);
}

/** Whether a stream item is the tool call `callID` of `messageID` (agent- or orchestrator-source). */
export function isJumpToolCall(item: StreamItem, messageID: string, callID: string): item is ToolCallItem {
  if (item.kind !== "tool_call") return false;
  if (item.messageId !== undefined && item.messageId !== messageID) return false;
  const callId = item.payload.source === "agent" ? item.payload.data.callId : item.payload.data.toolCallId;
  return toolCallIdMatches(callId, messageID, callID);
}

/** Whether a stream item is the first row of `messageID` (its prompt, reply, notice or tool call). */
export function isJumpMessage(item: StreamItem, messageID: string): boolean {
  return item.messageId === messageID || item.id === messageID;
}

/** How long a jump waits for a stream of its session to register before answering false. */
export const STREAM_JUMP_WAIT_MS = 3000;

type Waiter = {
  resolve: (value: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
  run: (jump: StreamJumper) => Promise<boolean>;
};

const streamJumpers = new Map<string, StreamJumper>();
const waiting = new Map<string, Waiter[]>();

function keyOf(key: { hostId: string; sessionId: string }): string {
  return `${key.hostId}\0${key.sessionId}`;
}

async function jumpRegistered(jumper: StreamJumper, messageID: string, callID?: string): Promise<boolean> {
  try {
    return await jumper(messageID, callID);
  } catch {
    return false;
  }
}

/** Registers a mounted stream as the jump target of its session; the cleanup unregisters it. */
export function registerStreamJumper(key: { hostId: string; sessionId: string }, jump: StreamJumper): () => void {
  const id = keyOf(key);
  streamJumpers.set(id, jump);
  const pending = waiting.get(id);
  if (pending) {
    waiting.delete(id);
    for (const entry of pending) {
      clearTimeout(entry.timer);
      void entry.run(jump).then(entry.resolve);
    }
  }
  return () => {
    if (streamJumpers.get(id) === jump) streamJumpers.delete(id);
  };
}

/**
 * The end-of-stream scroll of each mounted stream, for the work dock's jump to a session's end. Synchronous: it
 * answers false when no stream of the session is mounted, and does not wait as a jump does.
 */
const streamEnds = new Map<string, () => void>();

/** Registers a mounted stream's scroll to its end; the cleanup unregisters it, and only its own entry. */
export function registerStreamEnd(key: { hostId: string; sessionId: string }, scrollToEnd: () => void): () => void {
  const id = keyOf(key);
  streamEnds.set(id, scrollToEnd);
  return () => {
    if (streamEnds.get(id) === scrollToEnd) streamEnds.delete(id);
  };
}

/** Scrolls a session's mounted stream to its end; false when no stream of the session is mounted. */
export function scrollStreamToEnd(hostId: string, sessionId: string): boolean {
  const scroll = streamEnds.get(keyOf({ hostId, sessionId }));
  if (!scroll) return false;
  scroll();
  return true;
}

/** Jumps a session's mounted stream to a message or tool row; false when no stream is there after 3 s or the row is not there. */
export async function jumpToMessage(target: JumpTarget): Promise<boolean> {
  const id = keyOf(target);
  const jumper = streamJumpers.get(id);
  if (jumper) return jumpRegistered(jumper, target.messageID, target.callID);
  return new Promise<boolean>((resolve) => {
    const entries = waiting.get(id) ?? [];
    const entry: Waiter = {
      resolve,
      run: (jump) => jumpRegistered(jump, target.messageID, target.callID),
      timer: setTimeout(() => {
        const list = waiting.get(id);
        if (list) {
          const index = list.indexOf(entry);
          if (index >= 0) list.splice(index, 1);
          if (list.length === 0) waiting.delete(id);
        }
        resolve(false);
      }, STREAM_JUMP_WAIT_MS),
    };
    entries.push(entry);
    waiting.set(id, entries);
  });
}
