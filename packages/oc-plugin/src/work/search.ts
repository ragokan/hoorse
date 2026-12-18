// The composer's `#` shortcut, plugin side: the GitHub repositories the session's folder holds, their
// open issues and pull requests, and a number read on its own. Reads go through `gh` and the one
// process-wide work cache; nothing runs until a call asks (the app calls only once a `#` is typed).
// Never throws for gh or git trouble: what could not be read is counted in `failed` or left out.
import { isAbsolute, resolve as resolvePath } from "node:path";
import { isSessionNotFound } from "../delegation/native-errors";
import { mapBounded } from "../shared/bounded";
import { workCache, type Cached } from "./cache";
import { resolveRef, runGh, type ResolvedRef } from "./gh";
import { githubRemote } from "./git";
import { isGuardedFolder, scanCheckouts } from "./repo-scan";
import { workTreeRoot } from "./repo-state";
import {
  HASH_SEARCH,
  type HashItem,
  type WorkResolveResponse,
  type WorkSearchRequest,
  type WorkSearchResponse,
} from "./search-shared";
import { REPO_SCAN, type GhStatus, type LinkKind, type LinkStateName } from "./shared";
import { WorkStateError, type WorkStateDeps } from "./state";

/** How long one folder's discovery may take before the call gives up on it (the next `#` tries again). */
const DISCOVERY_BUDGET_MS = 8_000;
const TITLE_MAX = 200;

// ---- discovery ----

/**
 * The GitHub repositories (`owner/repo`, lowercase-insensitive duplicates removed, in path order) a
 * folder holds: its own work tree when it is inside one, then the checkouts `repo-scan` finds below the
 * folder, as the Work card's Repository section lists them.
 */
export async function readFolderRepos(folder: string, signal?: AbortSignal): Promise<string[]> {
  if (!folder || (await isGuardedFolder(folder))) return [];
  const tree = await workTreeRoot(folder, signal);
  if (tree.gitMissing) return [];
  const nested = (await scanCheckouts(folder, { signal })).map((checkout) => checkout.path);
  const roots = tree.root ? [tree.root, ...nested] : nested;
  const remotes = await mapBounded(roots, 8, (root) =>
    githubRemote(root, signal).catch(() => null),
  );
  const seen = new Set<string>();
  const repos: string[] = [];
  for (const remote of remotes) {
    if (!remote || seen.has(remote.toLowerCase())) continue;
    seen.add(remote.toLowerCase());
    repos.push(remote);
  }
  return repos;
}

interface Discovered {
  at: number;
  repos: string[];
  refreshing?: Promise<void>;
}

export interface FolderRepos {
  (folder: string): Promise<string[]>;
}

/**
 * A folder's repositories, remembered for `ttlMs` per folder. The first read waits; a read after the
 * lifetime answers with what it had and refreshes in the background, so a new `#` never waits on a
 * rescan of a folder it already knows. A failed first read is not remembered.
 */
export function createFolderRepos(
  options: {
    now?: () => number;
    ttlMs?: number;
    read?: (folder: string, signal: AbortSignal) => Promise<string[]>;
  } = {},
): FolderRepos {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? REPO_SCAN.discoveryCacheMs;
  const read = options.read ?? readFolderRepos;
  const known = new Map<string, Discovered>();
  const first = new Map<string, Promise<string[]>>();
  // The scan belongs to no caller: a caller that stops waiting must not cancel it for the next one.
  const load = (folder: string) => read(folder, AbortSignal.timeout(DISCOVERY_BUDGET_MS));

  return async (folder) => {
    const key = resolvePath(folder);
    const entry = known.get(key);
    if (entry) {
      if (now() - entry.at >= ttlMs && !entry.refreshing) {
        const refresh = async () => {
          try {
            entry.repos = await load(key);
            entry.at = now();
          } catch {
            // A failed refresh keeps the repositories it already had; the next call retries.
          } finally {
            entry.refreshing = undefined;
          }
        };
        entry.refreshing = refresh();
      }
      return entry.repos;
    }
    let pending = first.get(key);
    if (!pending) {
      pending = load(key)
        .then((repos) => {
          known.set(key, { at: now(), repos });
          // The oldest folders go first: a long-lived host sees many.
          while (known.size > 64) known.delete(known.keys().next().value as string);
          return repos;
        })
        .finally(() => first.delete(key));
      first.set(key, pending);
    }
    return pending;
  };
}

const foldersKey = Symbol.for("opencode-improved.work.hash-repos.v1");
const globals = globalThis as typeof globalThis & { [foldersKey]?: FolderRepos };

/** The one discovery every Location and hot reload shares. */
export function folderRepos(): FolderRepos {
  return (globals[foldersKey] ??= createFolderRepos());
}

// ---- reads ----

/** An open item and when it was created, which orders items across repositories. */
interface Row extends HashItem {
  createdAt: string;
}

/** A repository's newest open items, newest first, and its highest issue or pull request number (open or not). */
interface RepoOpen {
  items: Row[];
  newest: number;
}

const LIST_QUERY = [
  "query HashList($owner: String!, $name: String!, $n: Int!) {",
  "  repository(owner: $owner, name: $name) {",
  "    nameWithOwner",
  "    issues(first: $n, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number title url createdAt } }",
  "    pullRequests(first: $n, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number title url isDraft createdAt } }",
  "    newestIssue: issues(first: 1, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number } }",
  "    newestPull: pullRequests(first: 1, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number } }",
  "  }",
  "}",
].join(" ");

interface ListNode {
  number?: unknown;
  title?: unknown;
  url?: unknown;
  isDraft?: unknown;
  createdAt?: unknown;
}
interface Connection {
  nodes?: (ListNode | null)[] | null;
}
interface ListReply {
  data?: {
    repository?: {
      nameWithOwner?: unknown;
      issues?: Connection | null;
      pullRequests?: Connection | null;
      newestIssue?: Connection | null;
      newestPull?: Connection | null;
    } | null;
  };
}

function rowsOf(connection: Connection | null | undefined, kind: LinkKind, repo: string): Row[] {
  return (connection?.nodes ?? []).flatMap((node): Row[] => {
    if (
      !node ||
      typeof node.number !== "number" ||
      typeof node.title !== "string" ||
      typeof node.url !== "string"
    )
      return [];
    const state: LinkStateName = kind === "pr" && node.isDraft === true ? "draft" : "open";
    return [
      {
        repo,
        number: node.number,
        kind,
        state,
        title: node.title.slice(0, TITLE_MAX),
        url: node.url,
        createdAt: typeof node.createdAt === "string" ? node.createdAt : "",
      },
    ];
  });
}

function highest(connection: Connection | null | undefined): number {
  const [node] = connection?.nodes ?? [];
  return typeof node?.number === "number" ? node.number : 0;
}

function newestFirst(a: Row, b: Row): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return b.number - a.number;
}

async function readOpen(repo: string): Promise<RepoOpen | undefined> {
  const slash = repo.indexOf("/");
  if (slash <= 0) return undefined;
  const result = await runGh([
    "api",
    "graphql",
    "-f",
    `query=${LIST_QUERY}`,
    "-f",
    `owner=${repo.slice(0, slash)}`,
    "-f",
    `name=${repo.slice(slash + 1)}`,
    "-F",
    `n=${HASH_SEARCH.listPerKind}`,
  ]);
  if (!result.ok) return undefined;
  let parsed: ListReply;
  try {
    parsed = JSON.parse(result.value) as ListReply;
  } catch {
    return undefined;
  }
  const found = parsed.data?.repository;
  if (!found) return undefined;
  const name = typeof found.nameWithOwner === "string" ? found.nameWithOwner : repo;
  const items = [...rowsOf(found.issues, "issue", name), ...rowsOf(found.pullRequests, "pr", name)];
  items.sort(newestFirst);
  return { items, newest: Math.max(highest(found.newestIssue), highest(found.newestPull)) };
}

const listKey = (repo: string) => `hash:list:${repo.toLowerCase()}`;
const refKey = (repo: string, number: number) => `hash:ref:${repo.toLowerCase()}#${number}`;

/** A repository's open list: from the cache for 30 s, else one gh read; undefined when it could not be read. */
async function openList(repo: string): Promise<Cached<RepoOpen> | undefined> {
  const key = listKey(repo);
  const read = await workCache().read<RepoOpen>(
    [key],
    async () => {
      const open = await readOpen(repo);
      return open ? new Map([[key, open]]) : new Map();
    },
    HASH_SEARCH.listCacheMs,
  );
  return read.get(key);
}

function peekList(repo: string): RepoOpen | undefined {
  return workCache()
    .peek<RepoOpen>([listKey(repo)])
    .get(listKey(repo))?.value;
}

function itemFrom(ref: ResolvedRef): HashItem {
  const at = ref.ref.lastIndexOf("#");
  return {
    repo: at > 0 ? ref.ref.slice(0, at) : ref.ref,
    number: Number(ref.ref.slice(at + 1)),
    kind: ref.kind,
    state: ref.state,
    title: ref.title.slice(0, TITLE_MAX),
    url: ref.url,
  };
}

function strip({ createdAt: _createdAt, ...item }: Row): HashItem {
  return item;
}

/**
 * What `number` is in `repo`: its item, null when the repository has none, undefined when that could
 * not be read. The repository's open list, when it is at hand, answers without a read: an open item
 * is in it, and a number above the repository's highest cannot exist.
 */
async function lookupNumber(
  repo: string,
  number: number,
  list: RepoOpen | undefined,
): Promise<HashItem | null | undefined> {
  const listed = list?.items.find((row) => row.number === number);
  if (listed) return strip(listed);
  if (list && number > list.newest) return null;
  const key = refKey(repo, number);
  const read = await workCache().read<HashItem | null>(
    [key],
    async () => {
      const result = await resolveRef({ repo, number });
      if (result.ok) return new Map([[key, itemFrom(result.value)]]);
      // A number the repository does not have is an answer; any other failure is not.
      return result.reason === "not-found" ? new Map([[key, null]]) : new Map();
    },
    HASH_SEARCH.refCacheMs,
  );
  const cached = read.get(key);
  return cached ? cached.value : undefined;
}

// ---- the calls ----

/** Wait for `work`, or give up with `fallback` when `signal` aborts or `work` fails. */
export function until<T>(signal: AbortSignal, work: Promise<T>, fallback: T): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback);
  return new Promise<T>((settle) => {
    const stop = () => settle(fallback);
    signal.addEventListener("abort", stop, { once: true });
    work
      .then(settle, () => settle(fallback))
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Order hits by repository name, in code-unit order so the answer is the same on every host. */
function byRepo(a: { repo: string }, b: { repo: string }): number {
  if (a.repo < b.repo) return -1;
  return a.repo > b.repo ? 1 : 0;
}

/** The number a query names whole: digits only, no leading zero, within `maxDigits`. */
export function queryNumber(query: string): number | undefined {
  if (!/^[1-9]\d*$/.test(query) || query.length > HASH_SEARCH.maxDigits) return undefined;
  return Number(query);
}

function matches(row: Row, query: string): boolean {
  if (query === "") return true;
  if (/^\d+$/.test(query)) return String(row.number).startsWith(query);
  return row.title.toLowerCase().includes(query);
}

export interface WorkSearchDeps {
  ownService: WorkStateDeps["ownService"];
  ghStatus: WorkStateDeps["ghStatus"];
  /** The folder's GitHub repositories; the process-wide discovery by default. */
  repos?: FolderRepos;
  /** Test hooks: shorten a call's whole budget. */
  searchBudgetMs?: number;
  resolveBudgetMs?: number;
}

/** Build the `work.search` and `work.resolve` handlers over injected own-service, gh status and discovery. */
export function createWorkSearch(deps: WorkSearchDeps) {
  const repos = deps.repos ?? folderRepos();

  async function folderOf(sessionID: string | undefined, signal: AbortSignal): Promise<string> {
    if (!sessionID) throw new WorkStateError("session_not_found", "Session not found");
    const client = await deps.ownService();
    try {
      return (await client.session.get({ sessionID }, { signal })).location.directory;
    } catch (error) {
      if (isSessionNotFound(error))
        throw new WorkStateError("session_not_found", "Session not found");
      if (signal.aborted)
        throw new WorkStateError("service_unavailable", "The session could not be read");
      throw error;
    }
  }

  /** The call's signal: the caller's, and the budget. */
  function bounded(caller: AbortSignal | undefined, ms: number): AbortSignal {
    const budget = AbortSignal.timeout(ms);
    return caller ? AbortSignal.any([caller, budget]) : budget;
  }

  async function ghOf(signal: AbortSignal): Promise<GhStatus> {
    return until(signal, deps.ghStatus(signal), "ok" as GhStatus);
  }

  async function search(
    input: WorkSearchRequest,
    caller?: AbortSignal,
  ): Promise<WorkSearchResponse> {
    caller?.throwIfAborted();
    const signal = bounded(caller, deps.searchBudgetMs ?? HASH_SEARCH.searchBudgetMs);
    const folder = "folder" in input ? input.folder : await folderOf(input.sessionID, signal);
    const gh = await ghOf(signal);
    if (gh !== "ok") return { gh, repos: 0, searched: 0, failed: 0, items: [] };
    // A relative folder names no repository: the discovery would resolve it against this process.
    const found = isAbsolute(folder) ? await until(signal, repos(folder), [] as string[]) : [];
    const read = found.slice(0, HASH_SEARCH.maxRepos);
    const query = input.query.trim().toLowerCase();

    // `undefined` while a repository's read is not back; the answer is built from what is.
    const lists = new Map<string, Cached<RepoOpen> | undefined>();
    await until(
      signal,
      mapBounded(read, HASH_SEARCH.pool, async (repo) => {
        if (!signal.aborted) lists.set(repo, await openList(repo));
      }),
      undefined,
    );
    const rows: Row[] = [];
    let failed = 0;
    for (const repo of read) {
      const cached = lists.get(repo);
      if (!cached) failed++;
      else for (const row of cached.value.items) if (matches(row, query)) rows.push(row);
    }

    // A number typed whole that the open lists do not hold is read on its own: it may be closed, or older
    // than the 50 newest.
    const number = queryNumber(query);
    if (number !== undefined) {
      await until(
        signal,
        mapBounded(read, HASH_SEARCH.pool, async (repo) => {
          if (signal.aborted) return;
          const hit = await lookupNumber(repo, number, lists.get(repo)?.value);
          if (hit && !rows.some((row) => row.repo === hit.repo && row.number === number))
            rows.push({ ...hit, createdAt: "" });
        }),
        undefined,
      );
    }
    rows.sort(
      (a, b) => Number(b.number === number) - Number(a.number === number) || newestFirst(a, b),
    );
    return {
      gh,
      repos: found.length,
      searched: read.length,
      failed,
      items: rows.slice(0, HASH_SEARCH.maxItems).map(strip),
    };
  }

  async function resolve(
    input: { sessionID: string; numbers: readonly number[] },
    caller?: AbortSignal,
  ): Promise<WorkResolveResponse> {
    caller?.throwIfAborted();
    const signal = bounded(caller, deps.resolveBudgetMs ?? HASH_SEARCH.resolveBudgetMs);
    const folder = await folderOf(input.sessionID, signal);
    const gh = await ghOf(signal);
    if (gh !== "ok") return { gh, repos: 0, complete: false, refs: {} };
    const found = await until(signal, repos(folder), [] as string[]);
    const read = found.slice(0, HASH_SEARCH.maxRepos);
    const numbers = [...new Set(input.numbers)]
      .filter((number) => Number.isInteger(number) && queryNumber(String(number)) === number)
      .slice(0, HASH_SEARCH.maxNumbers);
    const hits = new Map<number, HashItem[]>();
    let unread = found.length - read.length;
    const jobs = numbers.flatMap((number) => read.map((repo) => ({ repo, number })));
    await until(
      signal,
      mapBounded(jobs, HASH_SEARCH.pool, async ({ repo, number }) => {
        if (signal.aborted) return;
        const hit = await lookupNumber(repo, number, peekList(repo));
        if (hit) hits.set(number, [...(hits.get(number) ?? []), hit]);
        else if (hit === undefined) unread++;
      }),
      undefined,
    );
    // A job the budget cut short never ran: the answer is complete only when every job did.
    const complete = !signal.aborted && unread === 0;
    const refs: WorkResolveResponse["refs"] = {};
    for (const [number, items] of hits) refs[String(number)] = items.toSorted(byRepo);
    return { gh, repos: found.length, complete, refs };
  }

  return { search, resolve };
}
