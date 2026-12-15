// Jump seam for the Work card: scroll the transcript to a message/tool row (H2's jump registry),
// and to the dock's end (the stream controller's scrollToEnd). H2 owns features/timeline/jump.ts;
// until it lands this is a local registry of identical shape, and card.tsx imports only from here
// so the swap is one line. H4 registers the mounted session's stream controller scroll-to-end.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6

export interface JumpTarget {
  hostId: string;
  sessionId: string;
  messageID: string;
  callID?: string;
}

export type StreamJumper = (messageID: string, callID?: string) => Promise<boolean>;

/** How long a jump waits for a stream of its session to register before answering false. */
export const STREAM_JUMP_WAIT_MS = 3000;

type Waiter = {
  resolve: (value: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
  run: (jump: StreamJumper) => Promise<boolean>;
};

const streamJumpers = new Map<string, StreamJumper>();
const waiting = new Map<string, Waiter[]>();
const endScrollers = new Map<string, () => void>();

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
export function registerWorkStreamJumper(key: { hostId: string; sessionId: string }, jump: StreamJumper): () => void {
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

/** Jumps a session's mounted stream to a message or tool row; false when no stream is there within 3 s. */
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

/** Registers the mounted stream controller's scroll-to-end for a session (the dock jump). */
export function registerWorkStreamEnd(key: { hostId: string; sessionId: string }, scrollToEnd: () => void): () => void {
  const id = keyOf(key);
  endScrollers.set(id, scrollToEnd);
  return () => {
    if (endScrollers.get(id) === scrollToEnd) endScrollers.delete(id);
  };
}

/** Scrolls a session's mounted stream to its end; no-op when no controller is registered. */
export function scrollWorkStreamToEnd(hostId: string, sessionId: string): void {
  endScrollers.get(keyOf({ hostId, sessionId }))?.();
}
