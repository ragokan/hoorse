// The fake `board.avatars` (PLAN-v2 §1.9), as a plugin answers it: a 64 px PNG for each login, except the ones with no image,
// which answer null, and the ones that are never answered (a read GitHub couldn't make). Bots are never answered. The
// image is a small identicon (palette PNG, 1 bit) drawn from the login, so each person is told apart in a frame.
import type { BoardAvatar, BoardAvatarsRequest, BoardAvatarsResponse, GhStatus } from "@hoorse/protocol/board";

/** Logins GitHub has no image for: null, so they keep their initial. */
const NO_IMAGE = new Set(["ines"]);
/** Logins whose read fails: absent from the answer, so the app asks again later. */
export const ABSENT_PREFIX = "gone-";

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: number[]): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, data: number[]): number[] {
  const body = [...type].map((ch) => ch.charCodeAt(0)).concat(data);
  return [...be32(data.length), ...body, ...be32(crc32(body))];
}

function adler32(bytes: number[]): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A 1-bit palette PNG of `rows` (each row's bytes, 8 pixels to a byte), as one stored deflate block. */
function png(size: number, rows: number[][], palette: number[]): number[] {
  const raw = rows.flatMap((row) => [0, ...row]);
  const len = raw.length;
  const zlib = [0x78, 0x01, 1, len & 255, len >> 8, ~len & 255, (~len >> 8) & 255, ...raw, ...be32(adler32(raw))];
  return [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk("IHDR", [...be32(size), ...be32(size), 1, 3, 0, 0, 0]),
    ...chunk("PLTE", palette),
    ...chunk("IDAT", zlib),
    ...chunk("IEND", []),
  ];
}

/** An hsl colour with a fixed saturation and lightness, as rgb bytes. */
function colour(hue: number): number[] {
  const s = 0.5;
  const l = 0.45;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

const made = new Map<string, BoardAvatar>();

/** The login's identicon: a 5 × 5 pattern mirrored left to right, in a colour from the login, on light grey. */
function identicon(login: string): BoardAvatar {
  const kept = made.get(login);
  if (kept) return kept;
  let hash = 2166136261;
  for (const ch of login) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 15), 2246822519) >>> 0;
  const on = (column: number, row: number) => {
    const mirrored = column < 3 ? column : 4 - column;
    return ((hash >>> (row * 3 + mirrored)) & 1) === 1;
  };
  const rows = Array.from({ length: 64 }, (_, y) => {
    const bits = Array.from({ length: 64 }, (_, x) => {
      const cx = Math.floor((x - 7) / 10);
      const cy = Math.floor((y - 7) / 10);
      return cx >= 0 && cx < 5 && cy >= 0 && cy < 5 && on(cx, cy) ? 1 : 0;
    });
    return Array.from({ length: 8 }, (_, byte) => bits.slice(byte * 8, byte * 8 + 8).reduce<number>((n, bit) => (n << 1) | bit, 0));
  });
  const bytes = png(64, rows, [240, 240, 240, ...colour(hash % 360)]);
  const avatar = { mime: "image/png", data: btoa(String.fromCharCode(...bytes)) };
  made.set(login, avatar);
  return avatar;
}

export function avatarsAnswer(input: BoardAvatarsRequest, fx: { gh: GhStatus }): BoardAvatarsResponse {
  const avatars: Record<string, BoardAvatar | null> = {};
  if (fx.gh !== "ok") return { gh: fx.gh, avatars };
  for (const login of input.logins) {
    const key = login.toLowerCase();
    if (key.endsWith("[bot]") || key.startsWith(ABSENT_PREFIX)) continue;
    avatars[key] = NO_IMAGE.has(key) ? null : identicon(key);
  }
  return { gh: fx.gh, avatars };
}
