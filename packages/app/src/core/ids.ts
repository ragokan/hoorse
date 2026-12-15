const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
let lastTimestamp = 0;
let counter = 0;

/**
 * A client message ID in OpenCode 2.2.5 `Identifier.ascending` form ("msg_" + 12 hex digits of
 * time*4096+counter + 14 base62 chars). The daemon requires one on every prompt; a retry with the
 * same ID reconciles instead of duplicating. OpenCode's client compares message IDs during revert,
 * so IDs made later must sort after earlier ones.
 */
export function createMessageID(now: number = Date.now()): string {
  const timestamp = now;
  if (timestamp !== lastTimestamp) {
    lastTimestamp = timestamp;
    counter = 0;
  }
  const value = BigInt(timestamp) * 0x1000n + BigInt(++counter);
  const time = Array.from({ length: 6 }, (_, index) =>
    Number((value >> BigInt(40 - 8 * index)) & 0xffn)
      .toString(16)
      .padStart(2, "0"),
  ).join("");
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  return `msg_${time}${Array.from(bytes, (byte) => chars[byte % 62]).join("")}`;
}

/** A client id as the app makes them: `cid_<uuid without dashes>`. */
export function createClientId(): string {
  return `cid_${crypto.randomUUID().replace(/-/g, "")}`;
}
