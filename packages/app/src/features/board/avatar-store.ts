// The avatar images on this device (PLAN-v2 §1.9). The host fetches them (`board.avatars`) and answers their bytes, which
// are drawn as data URIs: the app never calls GitHub. The logins asked in one tick are one call to the reader host. An
// answer stays in memory for AVATARS_KEPT logins, the one used longest ago going first; a login the host couldn't answer
// is asked again after AVATAR_RETRY_MS. A host that doesn't know the method is remembered until it reconnects, and its
// people keep their initials.
import { signal, type Signal } from "nsh";
import { BOARD, type BoardAvatar } from "@hoorse/protocol/board";
import type { Core, HostStore } from "../../core";
import { boardApi, boardFailure } from "./api";
import { isTeam } from "./item/format";
import { boardReaderHost } from "./store";

/** Logins kept in memory (an image is 2 KB at the median, 22 KB at most as measured at 64 px, 64 KB by the contract). */
export const AVATARS_KEPT = 300;
/** A login with no answer is asked again after this. */
export const AVATAR_RETRY_MS = 10 * 60_000;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_BASE64 = Math.ceil(BOARD.avatarMaxBytes / 3) * 4;

/**
 * idle: not asked (or asked of no host); queued, reading: on its way; have: an image; none: GitHub has no image for it;
 * absent: asked, no answer.
 */
type Kind = "idle" | "queued" | "reading" | "have" | "none" | "absent";
interface Entry {
  /** The data URI, null until there is an image. */
  src: Signal<string | null>;
  kind: Kind;
  /** When it was last answered with nothing, for the retry. */
  at: number;
}

export interface AvatarStoreOptions {
  now?: () => number;
  limit?: number;
  retryMs?: number;
  /** The host to ask; default the Board's reader. */
  host?: (core: Core) => HostStore | null;
}

/** A host's answer as a data URI, null for one that is not an image the plugin could have sent. */
function dataUri(avatar: BoardAvatar): string | null {
  const { mime, data } = avatar;
  if (!IMAGE_TYPES.has(mime) || data.length > MAX_BASE64 || !BASE64.test(data)) return null;
  return `data:${mime};base64,${data}`;
}

export function createAvatarStore(options: AvatarStoreOptions = {}) {
  const now = options.now ?? Date.now;
  const limit = options.limit ?? AVATARS_KEPT;
  const retryMs = options.retryMs ?? AVATAR_RETRY_MS;
  const hostOf = options.host ?? boardReaderHost;
  /** By lower-case login; the order is the order of use, oldest first. */
  const entries = new Map<string, Entry>();
  /** The connection each host refused the method on: it counts until the host comes online again. */
  const outdated = new Map<string, number>();
  let queue = new Set<string>();
  let scheduled: Core | null = null;

  /** The login's entry, made when it has none, and now the newest. */
  function entryOf(key: string): Entry {
    const entry = entries.get(key) ?? { src: signal<string | null>(null), kind: "idle" as Kind, at: 0 };
    entries.delete(key);
    entries.set(key, entry);
    for (const [name, old] of entries) {
      if (entries.size <= limit) break;
      if (old.kind !== "queued" && old.kind !== "reading") entries.delete(name);
    }
    return entry;
  }

  function settle(key: string, kind: Kind) {
    const entry = entries.get(key);
    if (!entry) return;
    entry.kind = kind;
    entry.at = now();
  }

  function apply(key: string, avatar: BoardAvatar | null | undefined) {
    const entry = entries.get(key);
    if (!entry) return;
    if (avatar === undefined) return settle(key, "absent");
    const uri = avatar ? dataUri(avatar) : null;
    entry.src.set(uri);
    settle(key, uri ? "have" : "none");
  }

  async function read(host: HostStore, logins: string[]) {
    for (const login of logins) settle(login, "reading");
    try {
      const answer = await boardApi(host).avatars({ logins });
      for (const login of logins) apply(login, answer.avatars[login]);
    } catch (error) {
      const refused = boardFailure(error).kind === "outdated";
      if (refused) outdated.set(host.id, host.connectionEpoch());
      for (const login of logins) settle(login, refused ? "idle" : "absent");
    }
  }

  function flush() {
    const core = scheduled;
    const logins = [...queue];
    scheduled = null;
    queue = new Set();
    const host = core ? hostOf(core) : null;
    if (!host || outdated.get(host.id) === host.connectionEpoch()) {
      for (const login of logins) settle(login, "idle");
      return;
    }
    for (let at = 0; at < logins.length; at += BOARD.avatarsMax) void read(host, logins.slice(at, at + BOARD.avatarsMax));
  }

  return {
    /** The login's image as a data URI, null while there is none (tracked). */
    image(login: string): string | null {
      return entryOf(login.toLowerCase()).src();
    },
    /** Asks for the login's image unless it is known, on its way, or was answered with nothing a short while ago. */
    ask(core: Core, login: string): void {
      // A team review request ("org/team") is no user: it keeps its initial and never reaches board.avatars.
      if (isTeam(login)) return;
      const key = login.toLowerCase();
      const entry = entryOf(key);
      if (entry.kind === "have" || entry.kind === "none" || entry.kind === "queued" || entry.kind === "reading") return;
      if (entry.kind === "absent" && now() - entry.at < retryMs) return;
      entry.kind = "queued";
      queue.add(key);
      if (!scheduled) {
        scheduled = core;
        void Promise.resolve().then(flush);
      }
    },
    /** The image didn't draw: the login keeps its initial and isn't asked again. */
    broken(login: string): void {
      const key = login.toLowerCase();
      entries.get(key)?.src.set(null);
      settle(key, "none");
    },
  };
}

export const boardAvatars = createAvatarStore();
