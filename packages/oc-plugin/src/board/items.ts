// `board.items` (PLAN-v2 §1.4): the summaries of up to `refsMax` refs, the link states of the Sessions board.
// Each ref is cached on its own for a minute, so a new session costs only its own refs; misses are read
// `refsPerCall` to a call (a call of 50 took 5 s, of 25 under 3 s), the calls side by side. The whole answer is
// read through the reader with `reuse` and kept in slot `board:items:` by its sorted refs, so the view opens
// from it after a restart and the background refresh can read it again from its key.
import { isRecord } from "../shared/record";
import type { GhFailure, GhOk } from "../work/gh";
import { quote } from "../work/graphql";
import { formatRef, parseRef, type ParsedRef } from "../work/refs";
import type { BoardDeps } from "./deps";
import { BoardPolicyError } from "./errors";
import { errorText, ghOf, graphql, type GraphAnswer } from "./gql";
import { parseItem, text } from "./parse";
import { cardFields } from "./query";
import {
  BOARD,
  boardOwnerAllowed,
  type BoardItem,
  type BoardItemsRequest,
  type BoardItemsResponse,
} from "./shared";

/** "Review required · requested from mira": the card's review requests, which `cardFields` leaves out. */
const REQUESTED =
  "reviewRequests(first: 5) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } ... on Bot { login } } } }";

interface ItemsReading {
  login: string | null;
  fetched: number;
  items: Record<string, BoardItem | null>;
  /** Some refs were served from before a failed read, or couldn't be read. */
  stale?: boolean;
  error?: string;
}

/** One ref's cache entry, or the viewer's. */
type Cell = { item: BoardItem | null } | { login: string | null };

const VIEWER_KEY = "board:ref:@viewer";

/** A ref's own cache entry. */
export function refKey(ref: string): string {
  return `board:ref:${ref.toLowerCase()}`;
}

/** The whole answer's key: the lower-cased refs, sorted, so the background refresh can read them back. */
export function itemsKey(refs: readonly string[]): string {
  return `board:items:${refs.join(",")}`;
}

/** The refs of an `itemsKey`. */
export function refsOfItemsKey(key: string): string[] {
  const list = key.slice("board:items:".length);
  return list ? list.split(",") : [];
}

/** The lower-cased, sorted, distinct refs of a request; refused `invalid_input` past refsMax or for a ref that isn't canonical. */
export function requestRefs(refs: readonly string[]): string[] {
  if (refs.length > BOARD.refsMax)
    throw new BoardPolicyError("invalid_input", `At most ${BOARD.refsMax} refs`);
  const out = new Set<string>();
  for (const ref of refs) {
    const parsed = typeof ref === "string" ? parseRef(ref) : null;
    if (!parsed || formatRef(parsed.repo, parsed.number) !== ref)
      throw new BoardPolicyError("invalid_input", "Refs must be canonical owner/repo#123");
    out.add(ref.toLowerCase());
  }
  return [...out].sort();
}

/** One call: the viewer and an alias `r<i>` per ref. */
export function itemsQuery(refs: readonly ParsedRef[]): string {
  const fields = `${cardFields()} ... on PullRequest { ${REQUESTED} }`;
  const aliases = refs.map((ref, index) => {
    const slash = ref.repo.indexOf("/");
    const owner = quote(ref.repo.slice(0, slash));
    const name = quote(ref.repo.slice(slash + 1));
    return `r${index}: repository(owner: ${owner}, name: ${name}) { issueOrPullRequest(number: ${ref.number}) { ${fields} } }`;
  });
  return `query BoardItems { ${["viewer { login }", ...aliases].join(" ")} }`;
}

/** The error types that mean GitHub has no such item for the viewer: an answer (null), not a failed read. */
const NO_ITEM = new Set(["NOT_FOUND", "FORBIDDEN"]);

function cellsOf(
  answer: GraphAnswer,
  refs: readonly { key: string; parsed: ParsedRef }[],
): Map<string, Cell> {
  const { data, errors } = answer;
  const cells = new Map<string, Cell>();
  const viewer = data && isRecord(data.viewer) ? text(data.viewer.login) : null;
  if (viewer) cells.set(VIEWER_KEY, { login: viewer });
  if (!data) return cells;
  // An item that isn't there is an answer; with any other error, an item missing from the answer stays unread.
  const answered = errors.every((error) => error.type !== undefined && NO_ITEM.has(error.type));
  refs.forEach(({ key }, index) => {
    const repository = data[`r${index}`];
    const node = isRecord(repository) ? repository.issueOrPullRequest : null;
    if (isRecord(node)) cells.set(key, { item: parseItem(node, viewer ?? "") });
    else if (answered) cells.set(key, { item: null });
  });
  return cells;
}

async function loadItems(
  deps: BoardDeps,
  refs: readonly string[],
): Promise<GhOk<ItemsReading> | GhFailure> {
  if (refs.length === 0)
    return { ok: true, value: { login: null, fetched: deps.now(), items: {} } };
  const byKey = new Map(refs.map((ref) => [refKey(ref), parseRef(ref)!]));
  let failure: GhFailure | undefined;
  const got = await deps.cache.read<Cell>(
    [VIEWER_KEY, ...byKey.keys()],
    async (missing) => {
      const wanted = missing.flatMap((key) => {
        const parsed = byKey.get(key);
        return parsed ? [{ key, parsed }] : [];
      });
      const chunks: (typeof wanted)[] = [];
      for (let at = 0; at < wanted.length; at += BOARD.refsPerCall)
        chunks.push(wanted.slice(at, at + BOARD.refsPerCall));
      // Only the viewer is due: one small call for it.
      if (chunks.length === 0) chunks.push([]);
      const answers = await Promise.all(
        chunks.map(async (chunk) => ({
          chunk,
          result: await graphql(itemsQuery(chunk.map(({ parsed }) => parsed))),
        })),
      );
      const cells = new Map<string, Cell>();
      for (const { chunk, result } of answers) {
        if (!result.ok) {
          failure ??= result;
          continue;
        }
        if (!result.value.data) {
          failure ??= {
            ok: false,
            reason: "failed",
            message: errorText(result.value.errors) || "GitHub returned no items",
          };
          continue;
        }
        for (const [key, cell] of cellsOf(result.value, chunk)) cells.set(key, cell);
      }
      return cells;
    },
    BOARD.cacheMs,
  );
  const items: Record<string, BoardItem | null> = {};
  let stale = false;
  for (const [key, parsed] of byKey) {
    const hit = got.get(key);
    if (!hit || !("item" in hit.value)) continue;
    items[formatRef(parsed.repo, parsed.number).toLowerCase()] = hit.value.item;
    if (hit.stale) stale = true;
  }
  const viewer = got.get(VIEWER_KEY)?.value;
  const login = viewer && "login" in viewer ? viewer.login : null;
  const read = Object.keys(items).length;
  if (failure && read === 0) return failure;
  const reading: ItemsReading = { login, fetched: deps.now(), items };
  if (stale || read < byKey.size) {
    reading.stale = true;
    if (failure) reading.error = failure.message;
  }
  return { ok: true, value: reading };
}

/** A reading kept in plugin storage that still has the shape this plugin reads. */
function isItemsReading(value: unknown): value is ItemsReading {
  return isRecord(value) && typeof value.fetched === "number" && isRecord(value.items);
}

/** `board.items`: link states for the Sessions board, each ref from the cache for a minute. */
export async function readItems(
  deps: BoardDeps,
  input: BoardItemsRequest,
  /** `owners`: the settings file's (§1.19); a ref of another owner is neither read nor answered. */
  opts: { owners?: readonly string[]; signal?: AbortSignal } = {},
): Promise<BoardItemsResponse> {
  const { owners, signal } = opts;
  const refs = requestRefs(input.refs).filter((ref) =>
    boardOwnerAllowed(owners, ref.slice(0, ref.indexOf("#"))),
  );
  const gh = await deps.ghStatus(signal);
  const nothing = { gh, login: null, fetched: deps.now(), stale: false, items: {} };
  if (gh !== "ok") return nothing;
  const read = await deps.reader.read(itemsKey(refs), BOARD.cacheMs, () => loadItems(deps, refs), {
    reuse: true,
    keep: isItemsReading,
  });
  if (!read.ok) return { ...nothing, gh: ghOf(read.failure), error: read.failure.message };
  const { login, fetched, items } = read.value;
  const error = read.failure?.message ?? read.value.error;
  return {
    gh,
    login,
    fetched,
    stale: read.stale || read.value.stale === true,
    items,
    ...(error ? { error } : {}),
  };
}
