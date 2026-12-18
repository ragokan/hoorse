// The fake `board.avatars` (PLAN-v2 §1.9), as a plugin answers it: a 64 px PNG for each login, except the ones with no image,
// which answer null, and the ones that are never answered (a read GitHub couldn't make). Bots are never answered. The
// image is a small identicon (palette PNG, 1 bit) drawn from the login, so each person is told apart in a frame.
import { encode } from "fast-png";
import type { BoardAvatar, BoardAvatarsRequest, BoardAvatarsResponse, GhStatus } from "@hoorse/protocol/board";

/** Logins GitHub has no image for: null, so they keep their initial. */
const NO_IMAGE = new Set(["ines"]);
/** Logins whose read fails: absent from the answer, so the app asks again later. */
export const ABSENT_PREFIX = "gone-";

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
  const data = Uint8Array.from(rows.flat());
  const bytes = encode({ width: 64, height: 64, data, depth: 1, channels: 1, palette: [[240, 240, 240], colour(hash % 360)] });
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
