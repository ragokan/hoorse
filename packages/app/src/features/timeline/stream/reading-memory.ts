// Where a reader stopped in a chat that is not pinned to the bottom, kept for the next time the
// chat mounts (reading-position.ts): the message at the viewport's top. A position at the newest
// messages is forgotten, so a chat left at its end opens at its end. In memory only, for the app
// session: switching chats and back is what it serves.
const READING_POSITION_LIMIT = 256;
const positions = new Map<string, string>();

export function readingPositionKey(hostID: string, sessionID: string): string {
  return `${hostID}\n${sessionID}`;
}

/** Leave `messageID` as the chat's reading place, or forget it with null (left at the bottom). */
export function rememberReadingPosition(key: string, messageID: string | null): void {
  positions.delete(key);
  if (!messageID) return;
  positions.set(key, messageID);
  if (positions.size > READING_POSITION_LIMIT) positions.delete(positions.keys().next().value!);
}

/** The chat's last reading place, or null when it was left at its end (or never read here). */
export function recallReadingPosition(key: string): string | null {
  const position = positions.get(key) ?? null;
  if (position) rememberReadingPosition(key, position);
  return position;
}