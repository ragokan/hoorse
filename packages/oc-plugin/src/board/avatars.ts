// `board.avatars` (PLAN-v2 §1.9): the avatar images of GitHub logins. The host fetches them and answers bytes, so the
// app never calls GitHub. One aliased GraphQL query gives the URLs of the logins not kept (cost 1); each URL is then
// fetched from GitHub's public CDN with no token. An answer is kept 24 hours per login, up to 500 logins, the one
// used longest ago going first. A login with no image is null; one the read couldn't reach is absent, so the app asks
// again later.
import { mapBounded } from "../shared/bounded";
import type { BoardDeps } from "./deps";
import { BoardPolicyError } from "./errors";
import { ghOf, graphql, hasErrorType } from "./gql";
import {
  BOARD,
  type BoardAvatar,
  type BoardAvatarsRequest,
  type BoardAvatarsResponse,
} from "./shared";

const KEPT_MS = 24 * 3_600_000;
const KEPT_MAX = 500;
const IMAGES_AT_ONCE = 8;
const IMAGE_TIMEOUT_MS = 5_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** What a login can be (Enterprise Managed Users have an underscore): anything else is no user, and is never put in a query. */
const LOGIN = /^[a-z0-9][a-z0-9_-]{0,38}$/;

interface State {
  /** Insertion order is use order: a login used again moves to the end. */
  kept: Map<string, { avatar: BoardAvatar | null; at: number }>;
  /** Logins being read, so two reads at once ask GitHub once. */
  reading: Map<string, Promise<BoardAvatar | null | undefined>>;
}

// One per process, as the Work cache is: `deps.cache` is that cache, and a test's deps have a cache of their own.
const states = new WeakMap<object, State>();

function stateOf(deps: BoardDeps): State {
  let state = states.get(deps.cache);
  if (!state) states.set(deps.cache, (state = { kept: new Map(), reading: new Map() }));
  return state;
}

function keep(state: State, login: string, avatar: BoardAvatar | null, at: number) {
  state.kept.delete(login);
  state.kept.set(login, { avatar, at });
  for (const oldest of state.kept.keys()) {
    if (state.kept.size <= KEPT_MAX) break;
    state.kept.delete(oldest);
  }
}

/** The image bytes, null when the body is empty or past `max`. */
async function readCapped(response: Response, max: number): Promise<Buffer | null> {
  if (Number(response.headers.get("content-length")) > max) {
    void response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      void reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return total === 0 ? null : Buffer.concat(chunks);
}

/** One image: null for none (not found, not an image, too large), undefined for a failure worth asking again. */
async function fetchImage(
  url: string,
  signal?: AbortSignal,
): Promise<BoardAvatar | null | undefined> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return null;
  const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  try {
    // No token: GitHub's avatars are public.
    const response = await fetch(target, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 429 || response.status >= 500) return undefined;
    if (!response.ok) return null;
    const mime = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!IMAGE_TYPES.has(mime)) return null;
    const bytes = await readCapped(response, BOARD.avatarMaxBytes);
    return bytes ? { mime, data: bytes.toString("base64") } : null;
  } catch {
    return undefined;
  }
}

interface Reading {
  gh: BoardAvatarsResponse["gh"];
  avatars: Map<string, BoardAvatar | null | undefined>;
}

/** The URLs of `logins` in one query, then their images. */
async function fetchAvatars(logins: string[], signal?: AbortSignal): Promise<Reading> {
  const aliased = logins.map((login, index) => ({ login, alias: `u${index}` }));
  const query = aliased.map(
    ({ login, alias }) =>
      `${alias}: user(login: ${JSON.stringify(login)}) { avatarUrl(size: ${BOARD.avatarSize}) }`,
  );
  const result = await graphql(`query BoardAvatarUrls { ${query.join(" ")} }`, {}, { signal });
  if (!result.ok) return { gh: ghOf(result), avatars: new Map() };
  const nodes = (result.value.data ?? {}) as Record<
    string,
    { avatarUrl?: unknown } | null | undefined
  >;
  // GitHub answers NOT_FOUND, with null at the alias, for a login that is no user.
  const notFound = hasErrorType(result.value.errors, "NOT_FOUND");
  const images = await mapBounded(
    aliased,
    IMAGES_AT_ONCE,
    async ({ alias }): Promise<BoardAvatar | null | undefined> => {
      const node = nodes[alias];
      if (node === null) return notFound ? null : undefined;
      return typeof node?.avatarUrl === "string" ? fetchImage(node.avatarUrl, signal) : undefined;
    },
  );
  return { gh: "ok", avatars: new Map(aliased.map(({ login }, index) => [login, images[index]])) };
}

export async function readAvatars(
  deps: BoardDeps,
  input: BoardAvatarsRequest,
  signal?: AbortSignal,
): Promise<BoardAvatarsResponse> {
  if (input.logins.length > BOARD.avatarsMax)
    throw new BoardPolicyError("invalid_input", `At most ${BOARD.avatarsMax} logins`);
  let gh = await deps.ghStatus(signal);
  const state = stateOf(deps);
  const now = deps.now();
  const avatars: Record<string, BoardAvatar | null> = {};
  const asked: string[] = [];
  for (const login of new Set(input.logins.map((entry) => entry.toLowerCase()))) {
    if (login.endsWith("[bot]")) continue;
    if (!LOGIN.test(login)) {
      avatars[login] = null;
      continue;
    }
    const kept = state.kept.get(login);
    if (kept && now - kept.at < KEPT_MS) {
      keep(state, login, kept.avatar, kept.at);
      avatars[login] = kept.avatar;
    } else asked.push(login);
  }
  if (gh !== "ok" || asked.length === 0) return { gh, avatars };
  const fresh = asked.filter((login) => !state.reading.has(login));
  const own = fresh.length > 0 ? fetchAvatars(fresh, signal) : undefined;
  for (const login of fresh) {
    // Kept before it stops being read, so a login is always in one of the two.
    const settled = own!
      .then((read) => {
        const avatar = read.avatars.get(login);
        if (avatar !== undefined) keep(state, login, avatar, now);
        return avatar;
      })
      .finally(() => state.reading.delete(login));
    state.reading.set(login, settled);
  }
  const answers = await Promise.all(asked.map((login) => state.reading.get(login)));
  if (own) gh = (await own).gh;
  for (const [index, login] of asked.entries()) {
    const avatar = answers[index];
    if (avatar !== undefined) avatars[login] = avatar;
  }
  return { gh, avatars };
}
