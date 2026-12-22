// One issue or pull request for the item page (§1.6): its body, thread, project places and, for a pull
// request, its checks and reviews. An issue shows the pull request that closes it.
import { isRecord } from "../shared/record";
import type { GhFailure, GhOk } from "../work/gh";
import { parseRef, type ParsedRef } from "../work/refs";
import type { BoardDeps } from "./deps";
import { completeBoardChecks, errorText, ghOf, graphqlWithProjects } from "./gql";
import {
  clipUtf8,
  parseCheckRuns,
  parseDetail,
  parsePullExtras,
  parseReviews,
  text,
} from "./parse";
import { itemQuery } from "./query";
import type { Read } from "./reader";
import {
  BOARD,
  type BoardItem,
  type BoardItemDetail,
  type BoardItemRequest,
  type BoardItemResponse,
} from "./shared";

interface ItemReading {
  login: string | null;
  fetched: number;
  item: BoardItemDetail | null;
  /** The item couldn't be read: why (absent when it was). */
  error?: string;
}

export function itemKey(ref: ParsedRef): string {
  return `board:item:${ref.repo.toLowerCase()}#${ref.number}`;
}

/** The item part of a detail: what a pull request's own summary repeats. */
function plain(detail: BoardItemDetail): BoardItem {
  const {
    id: _id,
    body: _body,
    bodyClipped: _clipped,
    thread: _thread,
    projects: _projects,
    subscription: _subscription,
    canSubscribe: _canSubscribe,
    canUpdate: _canUpdate,
    pull: _pull,
    ...item
  } = detail;
  return item;
}

/** The pull request to show for an issue: the first that is open, else the newest. */
function closingPull(detail: BoardItemDetail): ParsedRef | null {
  const pulls = (detail.closedBy ?? []).flatMap((pull) => {
    const parsed = parseRef(pull.ref);
    return parsed ? [{ pull, parsed }] : [];
  });
  const open = pulls.find(({ pull }) => pull.state === "open" || pull.state === "draft");
  if (open) return open.parsed;
  return pulls.toSorted((a, b) => b.parsed.number - a.parsed.number)[0]?.parsed ?? null;
}

async function loadItem(deps: BoardDeps, ref: ParsedRef): Promise<GhOk<ItemReading> | GhFailure> {
  const slash = ref.repo.indexOf("/");
  const result = await graphqlWithProjects(
    (projects) => ({
      query: itemQuery(projects),
      vars: {
        owner: ref.repo.slice(0, slash),
        name: ref.repo.slice(slash + 1),
        number: ref.number,
      },
    }),
    { now: deps.now },
  );
  if (!result.ok) return result;
  const { data, errors } = result.value;
  const viewer = data && isRecord(data.viewer) ? data.viewer : null;
  const login = viewer ? text(viewer.login) : null;
  const repository = data && isRecord(data.repository) ? data.repository : null;
  const node =
    repository && isRecord(repository.issueOrPullRequest) ? repository.issueOrPullRequest : null;
  if (!node) {
    // An item or repository that isn't there is an answer; any other error is a failed read.
    if (errors.some((error) => error.type !== "NOT_FOUND"))
      return { ok: false, reason: "failed", message: errorText(errors) };
    return {
      ok: true,
      value: { login, fetched: deps.now(), item: null, error: "Not found or no access" },
    };
  }
  await completeBoardChecks(node);
  const detail = parseDetail(node, login ?? "");
  if (!detail)
    return { ok: false, reason: "failed", message: "GitHub returned an item this can't read" };
  if (node.__typename === "PullRequest") {
    detail.pull = {
      item: plain(detail),
      ...parsePullExtras(node),
      checkRuns: parseCheckRuns(node),
      reviews: parseReviews(node),
    };
  } else {
    const closing = closingPull(detail);
    if (closing) {
      const second = await read(deps, closing);
      const closer = second.ok ? second.value.item : null;
      if (closer?.pull) {
        // The issue page's "From the PR": the closing PR's description, clipped short.
        const body = clipUtf8(closer.body, BOARD.pullBodyMaxBytes).text;
        detail.pull = { ...closer.pull, ...(body ? { body } : {}) };
      }
    }
  }
  return { ok: true, value: { login, fetched: deps.now(), item: detail } };
}

function read(deps: BoardDeps, ref: ParsedRef): Promise<Read<ItemReading>> {
  return deps.reader.read(itemKey(ref), BOARD.cacheMs, () => loadItem(deps, ref));
}

/** `board.item`: from the cache for a minute. */
export async function readItem(
  deps: BoardDeps,
  request: BoardItemRequest,
  signal?: AbortSignal,
): Promise<BoardItemResponse> {
  const gh = await deps.ghStatus(signal);
  const nothing = { gh, login: null, fetched: deps.now(), item: null } as const;
  if (gh !== "ok") return nothing;
  const ref = parseRef(request.ref);
  if (!ref) return { ...nothing, error: "That is not a GitHub issue or pull request" };
  const reading = await read(deps, ref);
  if (!reading.ok) return { ...nothing, gh: ghOf(reading.failure), error: reading.failure.message };
  const { login, fetched, item, error } = reading.value;
  const stale = reading.failure?.message ?? error;
  return { gh, login, fetched, item, ...(stale ? { error: stale } : {}) };
}
