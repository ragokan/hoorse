// Where a reader stopped in a chat that is not pinned to the bottom, kept for the next time the chat
// mounts: the row at the viewport's top and how far the viewport's top is past that row's start. A
// position at the newest messages is forgotten, so a chat left at its end opens at its end. Held in
// memory for chat switches and a soft reload (Cmd+R), and in NSH Storage for a relaunch: written
// 500 ms after the last change (a few changes a second while scrolling, none at rest), and read back
// when the module loads, which is before any chat mounts.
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
const SAVE_DELAY_MS = 500;
/** The chats' places, one key: a few hundred bytes a chat, so a limit of 256 chats stays far under NSH Storage's share. */
export const READING_POSITIONS_KEY = "@hoorse:timeline/reading-positions";

// Insertion order is recency: the oldest place is the first to go.
const positions = new Map<string, ReadingPosition>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saved: Promise<void> = Promise.resolve();
// The chats this run left or forgot before the stored list was read: the stored place of one of them is older.
const touched = new Set<string>();

export function readingPositionKey(hostID: string, sessionID: string): string {
  return `${hostID}\n${sessionID}`;
}

function isPosition(value: unknown): value is ReadingPosition {
  const position = value as Partial<ReadingPosition> | null;
  return (
    !!position &&
    typeof position.row === "string" &&
    (position.message === null || typeof position.message === "string") &&
    typeof position.offset === "number" &&
    Number.isFinite(position.offset)
  );
}

async function write(): Promise<void> {
  saveTimer = undefined;
  // Never before the stored list is merged in: it would be written over.
  await loading;
  try {
    await Storage.setItem(READING_POSITIONS_KEY, JSON.stringify([...positions]));
  } catch {
    // Quota or a refused value: the places stay in memory, and the next change writes again.
  }
}

function scheduleSave(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saved = write();
  }, SAVE_DELAY_MS);
}

// What a mounted chat samples its reader's place with: a flush asks it first, so the place written is the one now.
const sources = new Set<() => Promise<void>>();

export function registerReadingSource(capture: () => Promise<void>): () => void {
  sources.add(capture);
  return () => {
    sources.delete(capture);
  };
}

/** Samples the mounted chats' places, then writes a pending change now (a reload, the app leaving the foreground). */
export async function flushReadingPositions(): Promise<void> {
  await Promise.allSettled([...sources].map((capture) => capture()));
  if (saveTimer === undefined) return saved;
  clearTimeout(saveTimer);
  saved = write();
  return saved;
}

let loaded = false;
const loading: Promise<void> = (async () => {
  try {
    const raw = await Storage.getItem(READING_POSITIONS_KEY);
    const stored = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(stored)) return;
    // What the stored list holds is older than what this run already left: it goes first.
    const live = new Map(positions);
    positions.clear();
    for (const entry of stored) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || touched.has(entry[0]) || !isPosition(entry[1])) continue;
      positions.set(entry[0], { row: entry[1].row, message: entry[1].message, offset: entry[1].offset });
    }
    for (const [key, position] of live) {
      positions.delete(key);
      positions.set(key, position);
    }
    while (positions.size > READING_POSITION_LIMIT) positions.delete(positions.keys().next().value!);
  } catch {
    // Unreadable: the chats open at their ends, as they would for a first run.
  } finally {
    loaded = true;
    touched.clear();
  }
})();

/** The stored places are in memory (false only in the first moments of the app, before the first chat opens). */
export const readingPositionsLoaded = (): boolean => loaded;
export const whenReadingPositionsLoaded = (): Promise<void> => loading;

/** Leave `position` as the chat's reading place, or forget it with null (left at the bottom). */
export function rememberReadingPosition(key: string, position: ReadingPosition | null): void {
  if (!loaded) touched.add(key);
  const before = positions.get(key);
  if (!position) {
    if ((before && positions.delete(key)) || !loaded) scheduleSave();
    return;
  }
  positions.delete(key);
  positions.set(key, position);
  if (positions.size > READING_POSITION_LIMIT) positions.delete(positions.keys().next().value!);
  if (!before || before.row !== position.row || before.message !== position.message || before.offset !== position.offset) scheduleSave();
}

/** The chat's last reading place, or null when it was left at its end (or never read here). */
export function recallReadingPosition(key: string): ReadingPosition | null {
  const position = positions.get(key) ?? null;
  if (position) {
    positions.delete(key);
    positions.set(key, position);
  }
  return position;
}
