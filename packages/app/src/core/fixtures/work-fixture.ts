// Work fixtures for tests and the dev entry: seed work records and `work.state` answers on a
// FakeTransport without touching the shared default fixture snapshot (existing tests count its
// sessions and edges). Called explicitly by the Work card tests and dev entry.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import type { CheckoutState, RepoState, WorkRecord, WorkStateResponse } from "@hoorse/protocol/work";
import type { FakeTransport } from "./fake-transport";
import type { SessionInfo } from "../types";

/** The Work fixture sessions (ids are stable so tests can address them). */
export const WORK_IDS = {
  /** A session with needs (own and a descendant's), links (issue parent + nested PRs) and a folder of checkouts. */
  card: "ses_fx_work_card",
  /** A native descendant of `card` carrying a needs_user item of its own. */
  child: "ses_fx_work_child",
  /** A work-tree session: branch, changes, no PR, last commit. */
  tree: "ses_fx_work_tree",
  /** A session whose work links exist but gh is missing. */
  noGh: "ses_fx_work_nogh",
  /** A session whose links carry watches (an issue with comment and close, a pull request with checks, review and merge, an unwatched pull request). Seeded only with `watched`. */
  watched: "ses_fx_work_watch",
  /** A session whose card is taller than any window: many needs, links and checkouts (a folder like ~/coding). Seeded only with `many`. */
  many: "ses_fx_work_many",
} as const;

const MIN = 60_000;

export const WORK_FIXTURE = {
  card: {
    sessionID: WORK_IDS.card,
    title: "Better Auth reads (#675)",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: undefined as string | undefined,
  },
  child: {
    sessionID: WORK_IDS.child,
    title: "Review PR 2 of 3",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: WORK_IDS.card as string | undefined,
  },
  tree: {
    sessionID: WORK_IDS.tree,
    title: "Background pill",
    directory: "/Users/demo/code/hoorse",
    projectID: "prj_hoorse",
    parentID: undefined as string | undefined,
  },
  noGh: {
    sessionID: WORK_IDS.noGh,
    title: "Licenses audit",
    directory: "/Users/demo/code/aurora",
    projectID: "prj_aurora",
    parentID: undefined as string | undefined,
  },
  many: {
    sessionID: WORK_IDS.many,
    title: "Many checkouts",
    directory: "/Users/demo/code",
    projectID: "prj_code",
    parentID: undefined as string | undefined,
  },
  watched: {
    sessionID: WORK_IDS.watched,
    title: "Sign-in watch (#677)",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: undefined as string | undefined,
  },
};

/** The links fixture: #675 issue, three nested PRs; all in one repository. */
export function workFixtureLinks(now: number) {
  return [
    { ref: "rendair/rendair#675", kind: "issue" as const, title: "Better Auth reads", added: now - 14 * MIN, messageID: "msg_fx_work_675", callID: "call_fx_work_675", agent: "Build" },
    { ref: "rendair/rendair#677", kind: "pr" as const, parent: "rendair/rendair#675", title: "Better Auth reads - shared checks", added: now - 13 * MIN, agent: "Build" },
    { ref: "rendair/rendair#679", kind: "pr" as const, parent: "rendair/rendair#675", title: "Better Auth reads - common kinds", added: now - 12 * MIN, agent: "Build" },
    { ref: "rendair/rendair#680", kind: "pr" as const, parent: "rendair/rendair#675", title: "Better Auth reads - sign-in and admin search", added: now - 11 * MIN, messageID: "msg_fx_work_680", callID: "call_fx_work_680", agent: "Build" },
  ];
}

/** The watched session's links: the issue (comment and close watched), its pull request #677 (checks, review and merge, or all five with `longWatch`), #679 unwatched. */
export function workWatchLinks(now: number, longWatch = false): WorkRecord["links"] {
  return [
    { ref: "rendair/rendair#675", kind: "issue", title: "Better Auth reads", added: now - 14 * MIN, messageID: "msg_fx_watch_675", callID: "call_fx_watch_675", agent: "Build", watch: ["comment", "close"] },
    { ref: "rendair/rendair#677", kind: "pr", parent: "rendair/rendair#675", title: "Better Auth reads - shared checks", added: now - 13 * MIN, messageID: "msg_fx_watch_677", callID: "call_fx_watch_677", agent: "Build", watch: longWatch ? ["checks", "review", "comment", "merge", "close"] : ["checks", "review", "merge"] },
    { ref: "rendair/rendair#679", kind: "pr", parent: "rendair/rendair#675", title: "Better Auth reads - common kinds", added: now - 12 * MIN, agent: "Build" },
  ];
}

/** The watched session's work.state: gh ok and no repository, so the card shows its links only. */
export function workWatchState(now: number): WorkStateResponse {
  return {
    links: {
      "rendair/rendair#675": { title: "Better Auth reads", state: "open", url: "https://github.com/rendair/rendair/issues/675", fetched: now - 30_000, stale: false },
      "rendair/rendair#677": {
        title: "The shared checks",
        state: "open",
        url: "https://github.com/rendair/rendair/pull/677",
        checks: { passed: 9, total: 9, state: "pass" },
        review: "approved",
        merge: "ready",
        base: "rendair/rendair#675",
        fetched: now - 30_000,
        stale: false,
      },
      "rendair/rendair#679": {
        title: "The common kinds",
        state: "open",
        url: "https://github.com/rendair/rendair/pull/679",
        checks: { passed: 6, total: 9, state: "pending" },
        review: "required",
        merge: "review",
        base: "rendair/rendair#677",
        fetched: now - 30_000,
        stale: false,
      },
    },
    repo: null,
    gh: "ok",
  };
}

/** The many session: 6 needs, 8 links and a folder of 3 shown checkouts and 47 more, so the card outgrows a 720 pt window in every placement. */
export function workManyRecord(now: number): WorkRecord {
  const minute = Math.floor(now / MIN) * MIN;
  const needs = Array.from({ length: 6 }, (_, index) => ({
    id: `need_fx_many_${index}`,
    title: `Decide the question ${index + 1}`,
    messageID: `msg_fx_many_need_${index}`,
    callID: `call_fx_many_need_${index}`,
    created: minute - (index + 1) * MIN,
    agent: "Build",
  }));
  const links: WorkRecord["links"] = Array.from({ length: 8 }, (_, index) => ({
    ref: `rendair/rendair#${700 + index}`,
    kind: "pr" as const,
    title: `Many links - part ${index + 1}`,
    added: now - (20 - index) * MIN,
    agent: "Build",
  }));
  return { v: 1, sessionID: WORK_IDS.many, rev: 1, links, needs };
}

/** The many session's work.state: gh ok, three shown checkouts and 47 others (the card ends with "47 more checkouts"). */
export function workManyState(now: number): WorkStateResponse {
  const base = workFixtureStates(now, "ok")[WORK_IDS.card]!;
  const repo = base.repo?.kind === "checkouts" ? base.repo : null;
  const shown = repo ? repo.shown : [];
  const checkout = (name: string): CheckoutState => ({
    path: `/Users/demo/code/${name}`,
    name,
    rel: name,
    branch: `feature/${name}`,
    upstream: `origin/feature/${name}`,
    ahead: 1,
    behind: 0,
    files: 2,
    added: 10,
    removed: 3,
  });
  return {
    links: {},
    repo: {
      kind: "checkouts",
      root: "code",
      shown: [...shown, checkout("hoorse-a"), checkout("hoorse-b")],
      others: Array.from({ length: 47 }, (_, index) => ({ path: `/Users/demo/code/repo-${index}`, name: `repo-${index}`, rel: `repo-${index}`, branch: "main" })),
    },
    gh: "ok",
  };
}

function baseSession(id: string, title: string, directory: string, projectID: string, now: number, extra: Partial<SessionInfo>): SessionInfo {
  return {
    id,
    projectID,
    title,
    agent: "build",
    cost: 0,
    tokens: {},
    location: { directory },
    time: { created: now - 60 * MIN, updated: now - 2 * MIN, busy: now - 14 * MIN, idle: now - 2 * MIN, viewed: now - 2 * MIN },
    ...extra,
  };
}

function record(sessionID: string, rev: number, links: WorkRecord["links"], needs: WorkRecord["needs"]): WorkRecord {
  return { v: 1, sessionID, rev, links, needs };
}

/** The work.state answers by session id. */
export function workFixtureStates(now: number, gh: WorkStateResponse["gh"] = "signed-out"): Record<string, WorkStateResponse> {
  const links: WorkStateResponse["links"] = {
    "rendair/rendair#675": {
      title: "Better Auth reads",
      state: "open",
      url: "https://github.com/rendair/rendair/issues/675",
      fetched: now - 30_000,
      stale: false,
    },
    "rendair/rendair#677": {
      title: "The shared checks",
      state: "open",
      url: "https://github.com/rendair/rendair/pull/677",
      checks: { passed: 9, total: 9, state: "pass" },
      review: "approved",
      merge: "ready",
      base: "rendair/rendair#675",
      fetched: now - 30_000,
      stale: false,
    },
    "rendair/rendair#679": {
      title: "The common kinds",
      state: "open",
      url: "https://github.com/rendair/rendair/pull/679",
      checks: { passed: 6, total: 9, state: "pending" },
      review: "required",
      merge: "review",
      base: "rendair/rendair#677",
      fetched: now - 30_000,
      stale: false,
    },
    "rendair/rendair#680": {
      title: "Sign-in and admin search",
      state: "open",
      url: "https://github.com/rendair/rendair/pull/680",
      checks: { passed: 8, total: 9, state: "fail", failed: ["e2e (chromium)"] },
      review: "none",
      merge: "checks",
      base: "rendair/rendair#679",
      fetched: now - 30_000,
      stale: false,
    },
  };
  const checkout = (name: string, branch: string, ahead: number, behind: number, files: number, added: number, removed: number, pr?: CheckoutState["pr"], last?: CheckoutState["last"]): CheckoutState => ({
    path: `/Users/demo/code/rendair/${name}`,
    name,
    rel: name,
    branch,
    upstream: `origin/${branch}`,
    ahead,
    behind,
    files,
    added,
    removed,
    ...(pr !== undefined ? { pr } : {}),
    ...(last ? { last } : {}),
  });
  const checkouts: RepoState = {
    kind: "checkouts",
    root: "rendair",
    shown: [
      checkout("rendair-next-v1", "perf/auth-refresh-token-rotation-675-rare", 2, 0, 24, 18, 6, null, {
        sha: "8789c9c",
        subject: "Pin Move to background to the right of the pill row",
        at: now - 3 * 60 * MIN,
      }),
    ],
    others: [
      { path: "/Users/demo/code/rendair/docker", name: "docker", rel: "docker", branch: "main" },
      { path: "/Users/demo/code/rendair/reports", name: "reports", rel: "reports", branch: null },
      { path: "/Users/demo/code/rendair/reviews", name: "reviews", rel: "reviews", branch: "review/675" },
      { path: "/Users/demo/code/rendair/tasks", name: "tasks", rel: "tasks", branch: "main" },
      { path: "/Users/demo/code/rendair/website", name: "website", rel: "website", branch: "main" },
      { path: "/Users/demo/code/rendair/docs-site", name: "docs-site", rel: "docs-site", branch: "main" },
    ],
  };
  const tree: RepoState = {
    kind: "tree",
    checkout: checkout("hoorse", "background-pill", 8, 0, 3, 46, 12, null, {
      sha: "8789c9c",
      subject: "Pin Move to background to the right of the pill row",
      at: now - 3 * 60 * MIN,
    }),
  };
  return {
    [WORK_IDS.card]: { links, repo: checkouts, gh },
    [WORK_IDS.child]: { links: {}, repo: checkouts, gh },
    [WORK_IDS.tree]: { links: {}, repo: tree, gh: "ok" },
    [WORK_IDS.noGh]: { links: {}, repo: null, gh: "missing" },
  };
}

/** The work-tree fixture with a branch pull request (a test swaps it into `transport.workStates`). */
export function workTreeWithPr(now = Date.now()): WorkStateResponse {
  const states = workFixtureStates(now);
  const prRef = "hoorse/hoorse#681";
  const tree = states[WORK_IDS.tree]!;
  const checkout = tree.repo?.kind === "tree" ? tree.repo.checkout : null;
  if (!checkout) return tree;
  return {
    links: {
      [prRef]: {
        title: "Move to background",
        state: "open",
        url: "https://github.com/hoorse/hoorse/pull/681",
        checks: { passed: 9, total: 9, state: "pass" },
        fetched: now,
        stale: false,
      },
    },
    repo: {
      kind: "tree",
      checkout: { ...checkout, pr: { ref: prRef, number: 681, state: "open", url: "https://github.com/hoorse/hoorse/pull/681", title: "Move the pill to the background", checks: { passed: 9, total: 9, state: "pass" } } },
    },
    gh: "ok",
  };
}

/** Seeds the Work fixtures on `transport` (sessions, records, permissions, a question, a collector for work.state). */
export interface WorkFixtureOptions {
  /** A pending shell permission on the card session (a third need). Default true. */
  permission?: boolean;
  /** What `work.state` says about gh (a non-ok value draws the footer). Default "signed-out". */
  gh?: WorkStateResponse["gh"];
  /** Seeds the watched session (its links carry watches: the Watching row). Default false: the other sessions stay as they are. */
  watched?: boolean;
  /** With `watched`: the pull request watches all five events, the longest Watching value. */
  longWatch?: boolean;
  /** Seeds the many session (WORK_IDS.many): a card taller than any window. Default false. */
  many?: boolean;
}

export function seedWorkFixture(transport: FakeTransport, now = Date.now(), options: WorkFixtureOptions = {}): void {
  // Ages read whole minutes ("12m", "2m"): anchor the needs on the minute the app's clock shows.
  const minute = Math.floor(now / MIN) * MIN;
  const sessions = [WORK_FIXTURE.card, WORK_FIXTURE.child, WORK_FIXTURE.tree, WORK_FIXTURE.noGh, ...(options.watched ? [WORK_FIXTURE.watched] : []), ...(options.many ? [WORK_FIXTURE.many] : [])];
  for (const spec of sessions) {
    const existing = transport.sessions.get(spec.sessionID);
    if (existing) continue;
    const extra: Partial<SessionInfo> = spec.parentID ? { parentID: spec.parentID, agent: "build" } : {};
    transport.sessions.set(
      spec.sessionID,
      baseSession(spec.sessionID, spec.title, spec.directory, spec.projectID, now, extra),
    );
  }
  const card = transport.sessions.get(WORK_IDS.card)!;
  const child = transport.sessions.get(WORK_IDS.child)!;
  const tree = transport.sessions.get(WORK_IDS.tree)!;
  const noGh = transport.sessions.get(WORK_IDS.noGh)!;
  const links = workFixtureLinks(now);
  const needOwn = { id: "need_fx_slug", title: "Pick the admin route slug", detail: "/admin/search or /admin/find?", messageID: "msg_fx_work_need_1", callID: "call_fx_work_need_1", created: minute - 12 * MIN, agent: "Build" };
  const needChild = { id: "need_fx_review", title: "Run gh pr review 679", messageID: "msg_fx_work_need_2", callID: "call_fx_work_need_2", created: minute - 2 * MIN, agent: "Build" };
  const setMetadata = (session: SessionInfo, work: WorkRecord) => {
    const next = { ...session, metadata: { ...session.metadata, "opencode-improved.work": work } };
    transport.sessions.set(session.id, next);
    const timeline = transport.timelines.get(session.id);
    if (timeline) transport.timelines.set(session.id, { ...timeline, info: next });
  };
  setMetadata(card, record(card.id, 3, links, [needOwn]));
  setMetadata(child, record(child.id, 1, [], [needChild]));
  setMetadata(noGh, record(noGh.id, 1, links.slice(0, 1), []));
  if (options.watched) {
    const watched = transport.sessions.get(WORK_IDS.watched)!;
    setMetadata(watched, record(watched.id, 1, workWatchLinks(now, options.longWatch), []));
    transport.workStates.set(WORK_IDS.watched, workWatchState(now));
  }
  if (options.many) {
    const many = transport.sessions.get(WORK_IDS.many)!;
    setMetadata(many, workManyRecord(now));
    transport.workStates.set(WORK_IDS.many, workManyState(now));
  }
  // A pending permission of this session and a question of the child (routed to its parent agent, so not human).
  if (options.permission !== false && !transport.permissions.some((entry) => entry.id === "per_fx_work_edit")) {
    transport.permissions = [
      ...transport.permissions,
      { id: "per_fx_work_edit", sessionID: WORK_IDS.card, action: "shell", resources: ["bun run test:e2e"], metadata: { command: "bun run test:e2e" } },
    ];
  }
  // `work.state` answers live in `transport.workStates` (a test swaps an entry to change state, stale or failure).
  for (const [id, value] of Object.entries(workFixtureStates(now, options.gh))) transport.workStates.set(id, value);
}
