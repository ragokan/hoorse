// Where a reader stopped in a chat that is not pinned to the bottom, kept for the next time the chat
// mounts: the row at the viewport's top and how far the viewport's top is past that row's start. A
// position at the newest messages is forgotten, so a chat left at its end opens at its end. Held in
// memory only, for chat switches and a soft reload (Cmd+R): an app started again opens every chat at its end.
import { Storage } from "nsh";

export interface ReadingPosition {
  /** The stream row at the viewport's top (`StreamItem.id`). */
  row: string;
  /** Its message (`StreamItem.messageId`): a row whose id changed (a run that grew) is found again by it, at its start. */
  message: string | null;
  /** How far the viewport's top is past the row's start, in points. */
  offset: number;
}

const READING_POSITION_LIMIT = 256;

// 0.1.0 to 0.1.13 stored the places here.
void Storage.removeItem("@hoorse:timeline/reading-positions").catch(() => {});

// Insertion order is recency: the oldest place is the first to go.
const positions = new Map<string, ReadingPosition>();

export function readingPositionKey(hostID: string, sessionID: string): string {
  return `${hostID}\n${sessionID}`;
}

// What a mounted chat samples its reader's place with.
const sources = new Set<() => Promise<void>>();

export function registerReadingSource(capture: () => Promise<void>): () => void {
  sources.add(capture);
  return () => {
    sources.delete(capture);
  };
}

/** Samples the mounted chats' places now (a reload is about to remount them). */
export async function captureReadingPositions(): Promise<void> {
  await Promise.allSettled([...sources].map((capture) => capture()));
}

/** Leave `position` as the chat's reading place, or forget it with null (left at the bottom). */
export function rememberReadingPosition(key: string, position: ReadingPosition | null): void {
  positions.delete(key);
  if (!position) return;
  positions.set(key, position);
  if (positions.size > READING_POSITION_LIMIT) positions.delete(positions.keys().next().value!);
}

/** The chat's last reading place, or null when it was left at its end (or never read since the app started). */
export function recallReadingPosition(key: string): ReadingPosition | null {
  const position = positions.get(key) ?? null;
  if (position) rememberReadingPosition(key, position);
  return position;
}
