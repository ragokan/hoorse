// The `work.state` answer: the session's record, live link state through the one gh cache, and the
// folder's repository state. Never throws for gh or git trouble: what could not be read is left out
// or marked stale, and the answer says what gh is doing on this host.
import { isSessionNotFound } from "../delegation/native-errors";
import { workCache } from "./cache";
import { clipTitle, linkCacheKey, readLiveState, withBases, type LinkReading } from "./graphql";
import { readRepoGit, type RepoGit } from "./repo-state";
import {
  readWork,
  type BranchPr,
  type CheckoutState,
  type GhStatus,
  type LinkState,
  type RepoState,
  type WorkLink,
  type WorkStateResponse,
} from "./shared";

/** The whole `work.state` call is bounded; the RPC tunnel allows 30 s. */
export const WORK_STATE_BUDGET_MS = 25_000;

/** A policy refusal `work.state` answers with instead of throwing an internal error. */
export class WorkStateError extends Error {
  constructor(
    readonly code: "session_not_found" | "service_unavailable" | "service_owner_mismatch",
    message: string = code,
  ) {
    super(message);
  }
}

export interface WorkStateSession {
  id: string;
  metadata?: Readonly<Record<string, unknown>> | null;
  location: { directory: string };
}

export interface WorkStateDeps {
  ownService: () => Promise<{
    session: {
      get(
        input: { sessionID: string },
        options?: { signal?: AbortSignal },
      ): Promise<WorkStateSession>;
    };
  }>;
  ghStatus: (signal?: AbortSignal) => Promise<GhStatus>;
  now?: () => number;
  /** Test hook: shorten the whole-call budget (the RPC allows 30 s; the default is 25 s). */
  budgetMs?: number;
}

export interface WorkStateRequestInput {
  sessionID: string;
}

function linkedReposOf(refs: readonly { ref: string }[]): string[] {
  const repos = new Set<string>();
  for (const { ref } of refs) {
    const at = ref.lastIndexOf("#");
    if (at > 0) repos.add(ref.slice(0, at).toLowerCase());
  }
  return [...repos];
}

/**
 * The pull request the session linked for a checkout, the Repository section's PR row: a linked
 * pull request of the checkout's GitHub repository whose head branch is the checkout's branch or
 * unknown (GitHub not read yet). A named head branch wins over an unknown one, then the latest
 * link. No link, no row: nothing looks a branch's pull request up.
 */
export function linkedPrFor(
  checkout: Pick<CheckoutState, "branch" | "remote">,
  links: readonly WorkLink[],
  readings: readonly LinkReading[],
): BranchPr | undefined {
  if (!checkout.remote) return undefined;
  const repo = `link:${checkout.remote.toLowerCase()}#`;
  const byKey = new Map(readings.map((reading) => [linkCacheKey(reading.ref), reading]));
  let best: { link: WorkLink; reading: LinkReading; named: boolean } | undefined;
  for (const link of links) {
    const key = link.kind === "pr" ? linkCacheKey(link.ref) : null;
    const reading = key?.startsWith(repo) ? byKey.get(key) : undefined;
    if (!reading) continue;
    if (reading.headBranch !== null && reading.headBranch !== checkout.branch) continue;
    const named = reading.headBranch !== null;
    if (!best || named > best.named || (named === best.named && link.added >= best.link.added))
      best = { link, reading, named };
  }
  if (!best) return undefined;
  const { link, reading } = best;
  const { state } = reading;
  const pr: BranchPr = {
    ref: link.ref,
    number: Number(link.ref.slice(link.ref.lastIndexOf("#") + 1)),
    state: state.state,
    url: state.url,
  };
  const title = clipTitle(state.title);
  if (title) pr.title = title;
  if (state.checks) pr.checks = state.checks;
  return pr;
}

/**
 * A checkout of a folder of them (or nested in a work tree) with the pull request the session linked
 * for its branch, and its worktrees with a full row with theirs, matched through the checkout's
 * remote. A detached HEAD has no branch to match.
 */
function withLinkedPr(
  checkout: CheckoutState,
  links: readonly WorkLink[],
  readings: readonly LinkReading[],
): CheckoutState {
  const next = { ...checkout };
  const pr = checkout.branch === null ? undefined : linkedPrFor(checkout, links, readings);
  if (pr) next.pr = pr;
  if (checkout.worktreeList?.some((worktree) => worktree.added !== undefined))
    next.worktreeList = checkout.worktreeList.map((worktree) => {
      if (worktree.added === undefined || worktree.branch === null) return worktree;
      const worktreePr = linkedPrFor(
        { branch: worktree.branch, remote: checkout.remote },
        links,
        readings,
      );
      return worktreePr ? { ...worktree, pr: worktreePr } : worktree;
    });
  return next;
}

/** The response's `repo`: the git read, with the PR rows from what the session linked. */
function repoStateFrom(
  git: RepoGit,
  links: readonly WorkLink[],
  readings: readonly LinkReading[],
): RepoState | null {
  if (git.kind === "none") return null;
  if (git.kind === "checkouts")
    return {
      kind: "checkouts",
      root: git.root,
      shown: git.shown.map((checkout) => withLinkedPr(checkout, links, readings)),
      others: git.others,
    };
  const checkout = { ...git.checkout };
  const pr = linkedPrFor(checkout, links, readings);
  if (pr) checkout.pr = pr;
  return { kind: "tree", checkout };
}

function pickReadings(
  links: readonly { ref: string }[],
  live: Awaited<ReturnType<typeof readLiveState>>,
): LinkReading[] {
  const readings: LinkReading[] = [];
  for (const link of links) {
    const key = linkCacheKey(link.ref);
    const cached = key ? live.links.get(key) : undefined;
    if (!cached) continue;
    readings.push({ ...cached.value, state: { ...cached.value.state, stale: cached.stale } });
  }
  return readings;
}

function linkMap(
  links: readonly { ref: string }[],
  readings: readonly LinkReading[],
): Record<string, LinkState> {
  const byRef = new Map<string, LinkState>();
  const byKey = new Map<string, LinkState>();
  for (const [ref, state] of withBases(readings)) {
    byRef.set(ref, state);
    const key = linkCacheKey(ref);
    if (key) byKey.set(key, state);
  }
  const out: Record<string, LinkState> = {};
  for (const link of links) {
    const key = linkCacheKey(link.ref);
    const state = byKey.get(key ?? "") ?? byRef.get(link.ref);
    if (state) out[link.ref] = state;
  }
  return out;
}

/** Build the `work.state` handler over injected own-service and gh-status readers. */
export function createWorkState(deps: WorkStateDeps) {
  const now = deps.now ?? Date.now;

  async function readSession(sessionID: string, signal: AbortSignal): Promise<WorkStateSession> {
    const client = await deps.ownService();
    try {
      return await client.session.get({ sessionID }, { signal });
    } catch (error) {
      if (isSessionNotFound(error))
        throw new WorkStateError("session_not_found", "Session not found");
      if (signal.aborted)
        throw new WorkStateError("service_unavailable", "The session could not be read");
      throw error;
    }
  }

  /** Wait for one stage, or give up with `fallback` when the whole call's signal aborts. */
  async function within<T>(signal: AbortSignal, work: Promise<T>, fallback: T): Promise<T> {
    if (signal.aborted) return fallback;
    let onAbort!: () => void;
    const aborted = new Promise<T>((resolve) => {
      onAbort = () => resolve(fallback);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      // A losing promise that fails after the race must not surface as an unhandled rejection.
      return await Promise.race([work.catch(() => fallback), aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function ghOf(signal: AbortSignal): Promise<GhStatus> {
    try {
      return await within(signal, deps.ghStatus(signal), "ok");
    } catch {
      return "ok";
    }
  }

  async function gitOf(
    folder: string,
    refs: readonly { ref: string }[],
    signal: AbortSignal,
  ): Promise<RepoGit> {
    try {
      return await within(
        signal,
        readRepoGit({ folder, linkedRepos: linkedReposOf(refs), signal }),
        { kind: "none" },
      );
    } catch {
      return { kind: "none" };
    }
  }

  function stalePeek(refs: readonly { ref: string }[]): LinkReading[] {
    const cache = workCache();
    const readings: LinkReading[] = [];
    for (const link of refs) {
      const key = linkCacheKey(link.ref);
      const cached = key ? cache.peek<LinkReading>([key]).get(key) : undefined;
      if (cached)
        readings.push({ ...cached.value, state: { ...cached.value.state, stale: cached.stale } });
    }
    return readings;
  }

  async function liveOf(
    refs: readonly { ref: string }[],
    signal: AbortSignal,
  ): Promise<LinkReading[]> {
    if (refs.length === 0) return [];
    if (signal.aborted) return stalePeek(refs);
    const stopped = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    try {
      // The shared gh read is not cancelled when this caller's call times out: only this wait is,
      // and the answer then holds whatever was cached (marked stale).
      const live = await Promise.race([
        readLiveState({ refs: refs.map((link) => link.ref) }, { now }).catch(() => undefined),
        stopped,
      ]);
      if (live === undefined) return stalePeek(refs);
      return pickReadings(refs, live);
    } catch {
      return [];
    }
  }

  return async function workState(
    input: WorkStateRequestInput,
    callerSignal?: AbortSignal,
  ): Promise<WorkStateResponse> {
    callerSignal?.throwIfAborted();
    const deadline = AbortSignal.timeout(deps.budgetMs ?? WORK_STATE_BUDGET_MS);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    const session = await readSession(input.sessionID, signal);
    const record = readWork({ id: session.id, metadata: session.metadata });
    const links = record?.links ?? [];
    // The git read does not depend on gh, so it runs beside gh's status and the link reads. They
    // added up before: a gh status that stalled left git no time at all. gitOf never rejects.
    const gitRead = gitOf(session.location.directory, links, signal);
    const gh = await ghOf(signal);
    const readings = gh === "ok" ? await liveOf(links, signal) : [];
    const git = await gitRead;
    return {
      links: linkMap(links, readings),
      repo: repoStateFrom(git, links, readings),
      gh,
    };
  };
}
