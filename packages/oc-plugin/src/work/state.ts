// The `work.state` answer: the session's record, live link state through the one gh cache, and the
// folder's repository state. Never throws for gh or git trouble: what could not be read is left out
// or marked stale, and the answer says what gh is doing on this host.
import { isSessionNotFound } from "../delegation/native-errors";
import { workCache } from "./cache";
import {
  branchCacheKey,
  linkCacheKey,
  readLiveState,
  withBases,
  type LinkReading,
} from "./graphql";
import { readRepoGit, type RepoGit } from "./repo-state";
import {
  readWork,
  type BranchPr,
  type GhStatus,
  type LinkState,
  type RepoState,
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

interface BranchLookup {
  repo: string;
  branch: string;
}

interface LivePass {
  readings: LinkReading[];
  branchPr: BranchPr | null | undefined;
}

function linkedReposOf(refs: readonly { ref: string }[]): string[] {
  const repos = new Set<string>();
  for (const { ref } of refs) {
    const at = ref.lastIndexOf("#");
    if (at > 0) repos.add(ref.slice(0, at).toLowerCase());
  }
  return [...repos];
}

/** The response's `repo` from the git read and the branch pull request the same gh pass fetched. */
function repoStateFrom(
  git: RepoGit,
  gh: GhStatus,
  branch: BranchLookup | undefined,
  branchPr: BranchPr | null | undefined,
): RepoState | null {
  if (git.kind === "none") return null;
  if (git.kind === "checkouts")
    return { kind: "checkouts", root: git.root, shown: git.shown, others: git.others };
  const checkout = { ...git.checkout };
  if (gh === "ok") {
    // Absent (unknown) when the folder has no GitHub remote or no branch; null when the lookup
    // succeeded and the branch has no pull request.
    if (branch === undefined) {
      if (git.branch === null) checkout.pr = null;
    } else if (branchPr !== undefined) checkout.pr = branchPr;
  }
  return { kind: "tree", checkout };
}

function branchLookupFor(git: RepoGit, gh: GhStatus): BranchLookup | undefined {
  if (gh !== "ok" || git.kind !== "tree") return undefined;
  if (!git.remote || git.branch === null) return undefined;
  return { repo: git.remote, branch: git.branch };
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

  function stalePeek(refs: readonly { ref: string }[], branch: BranchLookup | undefined): LivePass {
    const cache = workCache();
    const readings: LinkReading[] = [];
    for (const link of refs) {
      const key = linkCacheKey(link.ref);
      const cached = key ? cache.peek<LinkReading>([key]).get(key) : undefined;
      if (cached)
        readings.push({ ...cached.value, state: { ...cached.value.state, stale: cached.stale } });
    }
    if (branch === undefined) return { readings, branchPr: undefined };
    const key = branchCacheKey(branch.repo, branch.branch);
    const cached = cache.peek<BranchPr | null>([key]).get(key);
    return { readings, branchPr: cached?.value };
  }

  async function liveOf(
    refs: readonly { ref: string }[],
    branch: BranchLookup | undefined,
    signal: AbortSignal,
  ): Promise<LivePass> {
    if (refs.length === 0 && branch === undefined) return { readings: [], branchPr: undefined };
    if (signal.aborted) return stalePeek(refs, branch);
    const stopped = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    try {
      // The shared gh read is not cancelled when this caller's call times out: only this wait is,
      // and the answer then holds whatever was cached (marked stale).
      const live = await Promise.race([
        readLiveState(
          { refs: refs.map((link) => link.ref), ...(branch ? { branch } : {}) },
          { now },
        ).catch(() => undefined),
        stopped,
      ]);
      if (live === undefined) return stalePeek(refs, branch);
      const branchPr =
        branch === undefined
          ? undefined
          : live.branches.get(branchCacheKey(branch.repo, branch.branch))?.value;
      return { readings: pickReadings(refs, live), branchPr };
    } catch {
      return { readings: [], branchPr: undefined };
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
    const gh = await ghOf(signal);
    const git = await gitOf(session.location.directory, links, signal);
    const branch = branchLookupFor(git, gh);
    const live =
      gh === "ok" ? await liveOf(links, branch, signal) : { readings: [], branchPr: undefined };
    return {
      links: linkMap(links, live.readings),
      repo: repoStateFrom(git, gh, branch, live.branchPr),
      gh,
    };
  };
}
