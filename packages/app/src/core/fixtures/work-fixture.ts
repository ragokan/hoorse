// Work fixtures for tests and the dev entry: seed work records and `work.state` answers on a
// FakeTransport without touching the shared default fixture snapshot (existing tests count its
// sessions and edges). Called explicitly by the Work card tests and dev entry.
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §6
import type { AutomationInfo } from "@opencode/client";
import type { CheckoutState, LinkedWorktree, RepoState, WorkRecord, WorkStateResponse } from "@hoorse/protocol/work";
import type { FakeTransport } from "./fake-transport";
import type { FormInfo, SessionInfo } from "../types";
import { fixtureTokens } from "./builders";
import { fixtureTodoTurn } from "./data";

/** The Work fixture sessions (ids are stable so tests can address them). */
export const WORK_IDS = {
  /** A session with two needs, links (issue parent + nested PRs) and a folder of checkouts. */
  card: "ses_fx_work_card",
  /** A native descendant (a subagent) of `card` with a needs_user item filed before subagents lost the tool: no Work card lists it. */
  child: "ses_fx_work_child",
  /** A work-tree session: branch and changes; no PR row, as the session linked none. */
  tree: "ses_fx_work_tree",
  /** A session whose work links exist but gh is missing. */
  noGh: "ses_fx_work_nogh",
  /** A session whose links carry watches (an issue with comment and close, a pull request with checks, review and merge, an unwatched pull request). Seeded only with `watched`. */
  watched: "ses_fx_work_watch",
  /** A session in a folder like ~/coding: a few repositories and one with dozens of linked worktrees. Seeded only with `farm`. */
  farm: "ses_fx_work_farm",
  /** A session in a work tree that holds a detached clone, a linked worktree of it and another clone with a pull request. Seeded only with `nested`. */
  nested: "ses_fx_work_nested",
  /** A session whose card is taller than any window: many needs, links and checkouts (a folder like ~/coding). Seeded only with `many`. */
  many: "ses_fx_work_many",
  /** A session with a task list and nothing else for the card (no needs, links or repository). Seeded only with 'tasks'. */
  tasks: "ses_fx_work_tasks",
  /** A session with long one-line text that truncates in the card: a need with a detail, a link title, a branch and a PR title. Seeded only with `clip`. */
  clip: "ses_fx_work_clip",
  /** A work-tree session whose need title and linked PR title are far wider than a phone, with a long multi-line message, a one-line need, a permission with a message and a subagent's pending permission with one. Seeded only with `long`. */
  long: "ses_fx_work_long",
  /** The long session's subagent, with a pending permission of its own. Seeded with `long`. */
  longChild: "ses_fx_work_long_child",
  /** A session whose links carry what the card reads from GitHub now: a project Status, a pull request's review and failing checks. Seeded only with `status`. */
  status: "ses_fx_work_status",
  /** A session with nothing for the card but a scheduled wake-up (an automation that prompts it). Seeded only with `timer`. */
  timer: "ses_fx_work_timer",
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
  long: {
    sessionID: WORK_IDS.long,
    title: "Long rows",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: undefined as string | undefined,
  },
  status: {
    sessionID: WORK_IDS.status,
    title: "Invoice export",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: undefined as string | undefined,
  },
  longChild: {
    sessionID: WORK_IDS.longChild,
    title: "Check the sign-in redirect",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: WORK_IDS.long as string | undefined,
  },
  watched: {
    sessionID: WORK_IDS.watched,
    title: "Sign-in watch (#677)",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: undefined as string | undefined,
  },
  farm: {
    sessionID: WORK_IDS.farm,
    title: "Tidy the font weights",
    directory: "/Users/demo/coding",
    projectID: "prj_coding",
    parentID: undefined as string | undefined,
  },
  nested: {
    sessionID: WORK_IDS.nested,
    title: "Review #701",
    directory: "/Users/demo/code/studio",
    projectID: "prj_studio",
    parentID: undefined as string | undefined,
  },
  tasks: {
    sessionID: WORK_IDS.tasks,
    title: "Port the admin routes",
    directory: "/Users/demo/code/aurora",
    projectID: "prj_aurora",
    parentID: undefined as string | undefined,
  },
  clip: {
    sessionID: WORK_IDS.clip,
    title: "Long text",
    directory: "/Users/demo/code/rendair",
    projectID: "prj_rendair",
    parentID: undefined as string | undefined,
  },
  timer: {
    sessionID: WORK_IDS.timer,
    title: "Release watch",
    directory: "/Users/demo/code/aurora",
    projectID: "prj_aurora",
    parentID: undefined as string | undefined,
  },
};

/** The task list 'tasks' seeds: "open" is 3 of 7 done with one running, "done" has every task completed. */
function workTasks(shape: "open" | "done"): { content: string; status: "pending" | "in_progress" | "completed" }[] {
  const open = shape === "open";
  return [
    { content: "Read the auth session helpers", status: "completed" },
    { content: "Move the session cookie reads behind one helper", status: "completed" },
    { content: "Add the Better Auth adapter", status: "completed" },
    { content: "Port the admin routes to the adapter", status: open ? "in_progress" : "completed" },
    { content: "Write tests for the adapter", status: open ? "pending" : "completed" },
    { content: "Run the end-to-end suite", status: open ? "pending" : "completed" },
    { content: "Update the migration notes", status: open ? "pending" : "completed" },
  ];
}

/** The linked worktrees of `hoorse` in the farm fixture: [name, branch, ahead, files]. The first four have uncommitted files. */
const FARM_WORKTREES: ReadonlyArray<readonly [string, string | null, number, number]> = [
  ["font-weight", "font-weight", 0, 39],
  ["bundled-fonts", "fonts/bundled", 1, 31],
  ["gpui-compare", null, 0, 14],
  ["bun-15", "bun/1.5", 4, 2],
  ...["background-pill", "beta17-fixes", "chat-width-900", "ci-fix-android", "composer-radius-8", "composer-smaller", "composer-weight", "flicker-expand", "font-smoothing-auto", "image-controls", "messages-rail", "no-permanent", "design-tokens", "gate-split", "instant-native", "mem-stable"].map((name, index): readonly [string, string | null, number, number] => [name, name, 1 + (index % 2), 0]),
  ...Array.from({ length: 26 }, (_, index): readonly [string, string | null, number, number] => [`wt-${String(index + 1).padStart(2, "0")}`, `wt-${String(index + 1).padStart(2, "0")}`, 0, 0]),
];

/**
 * The farm session's repository state: a folder with a few repositories and one main repository
 * ("hoorse") with 46 linked worktrees. "after" is what the plugin answers now (each main once, its
 * worktrees counted, the busiest three named); "before" is what an older plugin answers (every
 * worktree a checkout of its own), which the app still draws.
 */
export function workFarmRepo(shape: "before" | "after", now = Date.now()): RepoState {
  const repo = (name: string, branch: string | null, ahead: number, files: number, extra: Partial<CheckoutState> = {}, rel = name): CheckoutState => ({
    path: `/Users/demo/coding/${rel}`,
    name,
    rel,
    branch,
    upstream: branch ? `origin/${branch}` : null,
    ahead,
    behind: 0,
    files,
    added: files * 3,
    removed: files,
    ...extra,
  });
  const other = (name: string, branch: string | null, rel = name) => ({ path: `/Users/demo/coding/${rel}`, name, rel, branch });
  if (shape === "after") {
    // Listed under the repository: the ones with work first (the plugin lists at most 16 of the 46).
    const list: LinkedWorktree[] = FARM_WORKTREES.map(([name, branch, ahead, files]) => ({ path: `/Users/demo/coding/hoorse-wt/${name}`, name, branch, ahead, files }))
      .toSorted((a, b) => b.files - a.files || b.ahead - a.ahead)
      .slice(0, 16);
    return {
      kind: "checkouts",
      root: "coding",
      shown: [
        repo("warper", "main", 0, 9),
        repo("orber", "main", 0, 2),
        repo("hoorse", "beta/0.1.1", 0, 0, { worktrees: FARM_WORKTREES.length, worktreeList: list }),
      ],
      others: [other("awake", "main"), other("godwito", "main"), other("golearn", "main"), other("gopad", "main")],
    };
  }
  const worktreeCheckouts = FARM_WORKTREES.map(([name, branch, ahead, files]) => repo(name, branch, ahead, files, {}, `hoorse-wt/${name}`));
  const busy = worktreeCheckouts.filter((checkout) => checkout.files > 0 || checkout.ahead > 0);
  const quiet = worktreeCheckouts.filter((checkout) => checkout.files === 0 && checkout.ahead === 0);
  return {
    kind: "checkouts",
    root: "coding",
    shown: [repo("warper", "main", 0, 9), repo("orber", "main", 0, 2), ...busy].toSorted((a, b) => b.files - a.files),
    others: [other("awake", "main"), other("godwito", "main"), other("golearn", "main"), other("gopad", "main"), other("hoorse", "beta/0.1.1"), ...quiet.map((checkout) => other(checkout.name, checkout.branch, checkout.rel))],
  };
}

/**
 * The nested session's repository state: a work tree ("studio") holding a clone on a detached HEAD with a
 * linked worktree of it, and another clone with a pull request. "before" is what the plugin answered when it
 * stopped at the work tree (its own four rows); "after" lists the nested checkouts under it.
 */
export function workNestedRepo(shape: "before" | "after"): RepoState {
  const repo = (name: string, rel: string, branch: string | null, files: number, extra: Partial<CheckoutState> = {}): CheckoutState => ({
    path: `/Users/demo/code/studio${rel === "." ? "" : `/${rel}`}`,
    name,
    rel,
    branch,
    upstream: branch ? `origin/${branch}` : null,
    ahead: 0,
    behind: 0,
    files,
    added: files * 3,
    removed: files,
    ...extra,
  });
  const own = repo("studio", ".", "main", 0, { pr: null });
  if (shape === "before") return { kind: "tree", checkout: own };
  const worktree: LinkedWorktree = {
    path: "/Users/demo/code/studio/studio_worktrees/feature-691",
    name: "feature-691",
    branch: "chore/feature-691",
    ahead: 2,
    files: 214,
    behind: 0,
    added: 798,
    removed: 839,
    total: { added: 5213, removed: 816 },
    pr: { ref: "demo/studio-web#691", number: 691, state: "open", url: "https://github.com/demo/studio-web/pull/691", title: "Move the product into apps", checks: { passed: 11, total: 12, state: "fail", failed: ["unit (web)"] } },
  };
  return {
    kind: "checkouts",
    root: "studio",
    // The nested repositories first and the tree's own last, as the plugin answers (whether or not the tree has a GitHub remote).
    shown: [
      repo("studio-web", "studio-web", null, 0, { pr: null, worktrees: 1, worktreeList: [worktree] }),
      repo("studio-api", "studio-api", "fix/session-cache", 2, {
        ahead: 1,
        total: { added: 134, removed: 21 },
        pr: { ref: "demo/studio-api#412", number: 412, state: "open", url: "https://github.com/demo/studio-api/pull/412", title: "Keep the session cache across reloads", checks: { passed: 7, total: 9, state: "fail", failed: ["e2e (chromium)"] } },
      }),
      own,
    ],
    others: [],
  };
}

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

/**
 * The long session's needs: one whose title runs past any phone, with a message of several lines; one that is only a title; and a
 * permission (see seedWorkFixture). It sits over a work tree whose linked PR title is as long.
 */
export function workLongRecord(now: number): WorkRecord {
  const minute = Math.floor(now / MIN) * MIN;
  const needs = [
    {
      id: "need_fx_long",
      title: "preview-2 and the preview backend are temporarily switched to a test setup for the hand test of #679, so nobody else should use them",
      detail:
        "preview-2 now points at #679's always-pass-Turnstile build (rendair-next-v1-icdav2s7v), and the Convex preview backend resilient-spoonbill-645 runs #679's functions with Turnstile's test secret.\nThe real secret is saved locally, and before the test preview-2 pointed at wdo53kd6l (#685). I'll restore both when the test is done.\nNothing for you to do unless someone else is using preview-2 right now.",
      messageID: "msg_fx_long_need",
      callID: "call_fx_long_need",
      created: minute - 5 * MIN,
      agent: "Build",
    },
    {
      id: "need_fx_long_short",
      title: "Approve the Turnstile test secret",
      messageID: "msg_fx_long_need_2",
      callID: "call_fx_long_need_2",
      created: minute - 3 * MIN,
      agent: "Build",
    },
  ];
  return { v: 1, sessionID: WORK_IDS.long, rev: 1, links: [], needs };
}

/** The long session's work.state: a work tree on main whose linked PR title is a whole sentence. */
export function workLongState(now: number): WorkStateResponse {
  return {
    links: {},
    repo: {
      kind: "tree",
      checkout: {
        path: "/Users/demo/code/rendair",
        name: "rendair",
        rel: "rendair",
        branch: "main",
        upstream: "origin/main",
        ahead: 0,
        behind: 0,
        files: 5,
        added: 12,
        removed: 3,
        pr: { ref: "rendair/rendair#677", number: 677, state: "merged", url: "https://github.com/rendair/rendair/pull/677", title: "Task 5: #677 hand-tested on a preview, merged with the sign-in redirect and the Turnstile test secret restored" },
      },
    },
    gh: "ok",
  };
}

/** The status session's links: an issue on a board with its pull request, an issue on no board, an approved pull request and a draft. */
export function workStatusRecord(now: number): WorkRecord {
  const link = (number: number, kind: "issue" | "pr", title: string, ago: number, parent?: string) => ({
    ref: `rendair/rendair#${number}`,
    kind,
    title,
    added: now - ago * MIN,
    agent: "Build",
    ...(parent ? { parent } : {}),
  });
  return {
    v: 1,
    sessionID: WORK_IDS.status,
    rev: 1,
    links: [
      link(691, "issue", "Billing: the invoice export moves into the reports app", 40),
      link(702, "pr", "Billing: the invoice export moves into the reports app (#691)", 32, "rendair/rendair#691"),
      link(688, "issue", "Invoices: retry the failed email sends", 30),
      link(699, "pr", "Reports: keep the CSV header order stable", 20),
      link(704, "pr", "Reports: lay out the PDF with the new tax lines", 10),
    ],
    needs: [],
  };
}

/** The status session's work.state: what GitHub says about those links, and a clean checkout on main. */
export function workStatusState(now: number): WorkStateResponse {
  const url = (kind: "issues" | "pull", number: number) => `https://github.com/rendair/rendair/${kind}/${number}`;
  const nodes = (passed: number, failing: number, pending = 0) => ({ passed, total: passed + failing + pending });
  return {
    links: {
      "rendair/rendair#691": {
        title: "Billing: the invoice export moves into the reports app",
        state: "open",
        url: url("issues", 691),
        project: { status: "Ready for review", title: "Rendair v2", color: "GREEN" },
        fetched: now,
        stale: false,
      },
      "rendair/rendair#702": {
        title: "Billing: the invoice export moves into the reports app (#691)",
        state: "open",
        url: url("pull", 702),
        review: "changes",
        merge: "review",
        head: "billing/reports-app",
        base: "main",
        checks: { ...nodes(14, 1), state: "fail", failed: ["Preview deploy – web"], failing: 1 },
        fetched: now,
        stale: false,
      },
      "rendair/rendair#688": {
        title: "Invoices: retry the failed email sends",
        state: "open",
        url: url("issues", 688),
        fetched: now,
        stale: false,
      },
      "rendair/rendair#699": {
        title: "Reports: keep the CSV header order stable",
        state: "open",
        url: url("pull", 699),
        review: "approved",
        merge: "ready",
        head: "reports/csv-order",
        base: "main",
        checks: { ...nodes(9, 0), state: "pass" },
        fetched: now,
        stale: false,
      },
      "rendair/rendair#704": {
        title: "Reports: lay out the PDF with the new tax lines",
        state: "draft",
        url: url("pull", 704),
        review: "none",
        merge: "draft",
        head: "reports/pdf-tax",
        base: "main",
        checks: { ...nodes(3, 0, 6), state: "pending" },
        fetched: now,
        stale: false,
      },
    },
    repo: {
      kind: "tree",
      checkout: {
        path: "/Users/demo/code/rendair",
        name: "rendair",
        rel: ".",
        branch: "main",
        upstream: "origin/main",
        ahead: 0,
        behind: 0,
        files: 0,
        added: 0,
        removed: 0,
      },
    },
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
    tokens: fixtureTokens(),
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
  const checkout = (name: string, branch: string, ahead: number, behind: number, files: number, added: number, removed: number, pr?: CheckoutState["pr"]): CheckoutState => ({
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
  });
  const checkouts: RepoState = {
    kind: "checkouts",
    root: "rendair",
    shown: [
      checkout("rendair-next-v1", "perf/auth-refresh-token-rotation-675-rare", 2, 0, 24, 18, 6),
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
    checkout: { ...checkout("hoorse", "background-pill", 8, 0, 3, 46, 12), total: { added: 5213, removed: 816 } },
  };
  return {
    [WORK_IDS.card]: { links, repo: checkouts, gh },
    [WORK_IDS.child]: { links: {}, repo: checkouts, gh },
    [WORK_IDS.tree]: { links: {}, repo: tree, gh: "ok" },
    [WORK_IDS.noGh]: { links: {}, repo: null, gh: "missing" },
  };
}

/** The work-tree fixture for a session in a linked worktree: its main working tree and two siblings listed under it. */
export function workTreeWithWorktrees(now = Date.now()): WorkStateResponse {
  const tree = workFixtureStates(now)[WORK_IDS.tree]!;
  const checkout = tree.repo?.kind === "tree" ? tree.repo.checkout : null;
  if (!checkout) return tree;
  const wt = (name: string, branch: string | null, ahead: number, files: number): LinkedWorktree => ({ path: `/Users/demo/code/${name}`, name, branch, ahead, files });
  const list = [wt("hoorse-fonts", "fonts/bundled", 1, 31), wt("hoorse", "beta/0.1.1", 0, 0), wt("hoorse-chat-width", "chat-width", 0, 0), wt("hoorse-scroll", null, 0, 0), wt("hoorse-bun", "bun-15", 2, 0)];
  return { ...tree, repo: { kind: "tree", checkout: { ...checkout, worktrees: list.length, worktreeList: list } } };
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

/** The clip session's record: a long need with a detail and a long link title, both cut in the card's rows. */
export function workClipRecord(now: number): WorkRecord {
  const minute = Math.floor(now / MIN) * MIN;
  return record(
    WORK_IDS.clip,
    1,
    [
      {
        ref: "rendair/rendair#690",
        kind: "issue",
        title: "A long linked issue title that needs its own line in the Work card",
        added: now - 5 * MIN,
        messageID: "msg_fx_work_clip_link",
        callID: "call_fx_work_clip_link",
        agent: "Build",
      },
    ],
    [
      {
        id: "need_fx_clip",
        title: "Preview-2 and the preview generation retry pipeline need a decision",
        detail: "Pick /admin/search or /admin/find for the admin route.",
        messageID: "msg_fx_work_clip_need",
        callID: "call_fx_work_clip_need",
        created: minute - 6 * MIN,
        agent: "Build",
      },
    ],
  );
}

/** The clip session's work.state: a work tree with a long branch and linked PR title, and the long link's state. */
export function workClipState(now: number): WorkStateResponse {
  const states = workFixtureStates(now, "ok");
  const tree = states[WORK_IDS.tree]!;
  const checkout = tree.repo?.kind === "tree" ? tree.repo.checkout : null;
  if (!checkout) return tree;
  return {
    links: {
      "rendair/rendair#690": {
        title: "A long linked issue title that needs its own line in the Work card",
        state: "open",
        url: "https://github.com/rendair/rendair/issues/690",
        fetched: now,
        stale: false,
      },
    },
    repo: {
      kind: "tree",
      checkout: {
        ...checkout,
        name: "rendair",
        path: "/Users/demo/code/rendair",
        branch: "feature/preview-2-and-the-preview-generation-retry-pipeline",
        upstream: "origin/feature/preview-2-and-the-preview-generation-retry-pipeline",
        ahead: 2,
        behind: 0,
        files: 3,
        added: 18,
        removed: 6,
        pr: { ref: "rendair/rendair#677", number: 677, state: "open", url: "https://github.com/rendair/rendair/pull/677", title: "Task 4: merge the Work card hover tooltip change and verify the long subject" },
      },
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
  /** Seeds the farm session (a folder with one repository of 46 linked worktrees) as the plugin answers now ("after") or as an older plugin did ("before"). Default: not seeded. */
  farm?: "before" | "after";
  /** Seeds the nested session (a work tree holding other checkouts) as the plugin answers now ("after") or as it did before it listed them ("before"). Default: not seeded. */
  nested?: "before" | "after";
  /** Seeds the many session (WORK_IDS.many): a card taller than any window. Default false. */
  many?: boolean;
  /** The card session's own needs, and none on its child (a badge frame wants 1, 8 or 12). Default: the sample's two. */
  needs?: number;
  /**
   * Gives the card session a task list and seeds the tasks session (WORK_IDS.tasks: a task list and nothing else). "open" is 3 of 7 done,
   * "done" has them all done. Default: neither, so the other Work sessions keep their empty timelines.
   */
  tasks?: "open" | "done";
  /**
   * The subagent (WORK_IDS.child) has a pending permission, a human-only question and a question routed to its parent
   * agent: the card lists the first two under the subagent's title. Default false.
   */
  subagent?: boolean;
  /** Seeds the long session (WORK_IDS.long): a need title and a PR title wider than a phone. Default false. */
  long?: boolean;
  /** Seeds the clip session (WORK_IDS.clip): long one-line text that truncates in the card. Default false. */
  clip?: boolean;
  /** Seeds the status session (WORK_IDS.status): a project Status, a pull request's review and failing checks. Default false. */
  status?: boolean;
  /** Seeds the timer session (WORK_IDS.timer): nothing for the card but a scheduled wake-up (`workAutomations`). Default false. */
  timer?: boolean;
}

const WORK_AUTOMATION = { projectID: "prj_rendair", directory: "/Users/demo/code/rendair", tz: "UTC", runCount: 0 } as const;

/**
 * The scheduled things the Work card lists, for the ext fixture's `automations` (`extFixture(core).automations = …`). "pair" is the
 * card session's own two (an active "every 5 minutes" that prompts it, a paused cron); "all" adds a one-off wake-up, its subagent's watcher,
 * another session's timer aimed at it, a finished one-off, an expired recurring one and two that concern no one here; "timer" is the
 * timer session's wake-up alone.
 */
export function workAutomations(now: number, set: "pair" | "all" | "timer"): AutomationInfo[] {
  const minute = Math.floor(now / MIN) * MIN;
  const time = (created: number) => ({ created, updated: created });
  const ci: AutomationInfo = {
    ...WORK_AUTOMATION,
    id: "aut_fx_work_ci",
    name: "Check the CI run",
    sessionID: WORK_IDS.card,
    trigger: { type: "every", every: "5 minutes" },
    action: { type: "prompt", prompt: "Look at the CI run for #679 and report", to: { session: WORK_IDS.card } },
    status: "active",
    nextDueAt: minute + 3 * MIN,
    runCount: 4,
    time: time(minute - 30 * MIN),
  };
  const deps: AutomationInfo = {
    ...WORK_AUTOMATION,
    id: "aut_fx_work_deps",
    name: "Nightly dependency sweep",
    sessionID: WORK_IDS.card,
    trigger: { type: "cron", cron: "0 3 * * *", tz: "UTC" },
    action: { type: "code", code: "await tools.shell({ command: 'bun outdated' })" },
    status: "paused",
    runCount: 2,
    time: time(minute - 3 * 60 * MIN),
  };
  if (set === "pair") return [ci, deps];
  if (set === "timer")
    return [
      {
        ...WORK_AUTOMATION,
        id: "aut_fx_work_timer",
        name: "Wake in 5 minutes",
        projectID: "prj_aurora",
        directory: "/Users/demo/code/aurora",
        sessionID: WORK_IDS.timer,
        trigger: { type: "at", at: new Date(minute + 5 * MIN).toISOString() },
        action: { type: "prompt", prompt: "Check the release", to: { session: WORK_IDS.timer } },
        status: "active",
        nextDueAt: minute + 5 * MIN,
        time: time(minute),
      },
    ];
  return [
    ci,
    deps,
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_deploy",
      name: "Wake me for the deploy",
      sessionID: WORK_IDS.card,
      trigger: { type: "at", at: new Date(minute + 25 * MIN).toISOString() },
      action: { type: "prompt", prompt: "The deploy window opened", to: { session: WORK_IDS.card } },
      status: "active",
      nextDueAt: minute + 25 * MIN,
      time: time(minute - 5 * MIN),
    },
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_child",
      name: "Watch the staging build",
      sessionID: WORK_IDS.child,
      trigger: { type: "every", every: "10 minutes" },
      action: { type: "prompt", prompt: "Is the staging build green?", to: { session: WORK_IDS.child } },
      status: "active",
      nextDueAt: minute + 7 * MIN,
      time: time(minute - 20 * MIN),
    },
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_other",
      name: "Standup nudge",
      projectID: "prj_hoorse",
      directory: "/Users/demo/code/hoorse",
      sessionID: WORK_IDS.tree,
      trigger: { type: "at", at: new Date(minute + 120 * MIN).toISOString() },
      action: { type: "prompt", prompt: "Standup in five", to: { session: WORK_IDS.card } },
      status: "active",
      nextDueAt: minute + 120 * MIN,
      time: time(minute - 60 * MIN),
    },
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_fired",
      name: "Cut the release branch",
      sessionID: WORK_IDS.card,
      trigger: { type: "at", at: new Date(minute - 60 * MIN).toISOString() },
      action: { type: "prompt", prompt: "Create release/1.4", to: { session: WORK_IDS.card } },
      status: "done",
      runCount: 1,
      lastRunAt: minute - 60 * MIN,
      lastOutcome: "fired",
      time: time(minute - 3 * 60 * MIN),
    },
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_expired",
      name: "Poll the migration",
      sessionID: WORK_IDS.card,
      trigger: { type: "every", every: "15 minutes" },
      action: { type: "prompt", prompt: "Is the migration done?", to: { session: WORK_IDS.card } },
      expires: minute - 10 * MIN,
      status: "done",
      runCount: 9,
      lastRunAt: minute - 10 * MIN,
      lastOutcome: "expired",
      time: time(minute - 4 * 60 * MIN),
    },
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_licenses",
      name: "Licenses audit reminder",
      projectID: "prj_aurora",
      directory: "/Users/demo/code/aurora",
      sessionID: WORK_IDS.noGh,
      trigger: { type: "every", every: "1 hour" },
      action: { type: "prompt", prompt: "Audit the licenses", to: { session: WORK_IDS.noGh } },
      status: "active",
      nextDueAt: minute + 40 * MIN,
      time: time(minute - 2 * 60 * MIN),
    },
    {
      ...WORK_AUTOMATION,
      id: "aut_fx_work_unowned",
      name: "Sweep the logs",
      trigger: { type: "cron", cron: "*/30 * * * *", tz: "UTC" },
      action: { type: "shell", command: "bun run clean:logs" },
      status: "active",
      nextDueAt: minute + 12 * MIN,
      time: time(minute - 6 * 60 * MIN),
    },
  ];
}

export function seedWorkFixture(transport: FakeTransport, now = Date.now(), options: WorkFixtureOptions = {}): void {
  // Ages read whole minutes ("12m", "2m"): anchor the needs on the minute the app's clock shows.
  const minute = Math.floor(now / MIN) * MIN;
  const sessions = [WORK_FIXTURE.card, WORK_FIXTURE.child, WORK_FIXTURE.tree, WORK_FIXTURE.noGh, ...(options.watched ? [WORK_FIXTURE.watched] : []), ...(options.farm ? [WORK_FIXTURE.farm] : []), ...(options.nested ? [WORK_FIXTURE.nested] : []), ...(options.many ? [WORK_FIXTURE.many] : []), ...(options.tasks ? [WORK_FIXTURE.tasks] : []), ...(options.long ? [WORK_FIXTURE.long, WORK_FIXTURE.longChild] : []), ...(options.clip ? [WORK_FIXTURE.clip] : []), ...(options.status ? [WORK_FIXTURE.status] : []), ...(options.timer ? [WORK_FIXTURE.timer] : [])];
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
  const needReview = { id: "need_fx_review", title: "Run gh pr review 679", messageID: "msg_fx_work_need_2", callID: "call_fx_work_need_2", created: minute - 2 * MIN, agent: "Build" };
  // What a subagent filed before subagents lost the tool: stays in its record, listed nowhere.
  const needChild = { id: "need_fx_child", title: "Approve the staging deploy", messageID: "msg_fx_work_need_3", callID: "call_fx_work_need_3", created: minute - 5 * MIN, agent: "Build" };
  const setMetadata = (session: SessionInfo, work: WorkRecord) => {
    const next = { ...session, metadata: { ...session.metadata, "opencode-improved.work": work } };
    transport.sessions.set(session.id, next);
    const timeline = transport.timelines.get(session.id);
    if (timeline) transport.timelines.set(session.id, { ...timeline, info: next });
  };
  const own =
    options.needs === undefined
      ? [needOwn, needReview]
      : Array.from({ length: options.needs }, (_, index) => ({
          ...needOwn,
          id: `need_fx_n${index}`,
          title: `Decide the question ${index + 1}`,
          messageID: `msg_fx_work_n${index}`,
          callID: `call_fx_work_n${index}`,
          created: minute - (index + 1) * MIN,
        }));
  setMetadata(card, record(card.id, 3, links, own));
  setMetadata(child, record(child.id, 1, [], options.needs === undefined ? [needChild] : []));
  setMetadata(noGh, record(noGh.id, 1, links.slice(0, 1), []));
  if (options.watched) {
    const watched = transport.sessions.get(WORK_IDS.watched)!;
    setMetadata(watched, record(watched.id, 1, workWatchLinks(now, options.longWatch), []));
    transport.workStates.set(WORK_IDS.watched, workWatchState(now));
  }
  if (options.farm) transport.workStates.set(WORK_IDS.farm, { links: {}, repo: workFarmRepo(options.farm, now), gh: "ok" });
  if (options.nested) transport.workStates.set(WORK_IDS.nested, { links: {}, repo: workNestedRepo(options.nested), gh: "ok" });
  if (options.many) {
    const many = transport.sessions.get(WORK_IDS.many)!;
    setMetadata(many, workManyRecord(now));
    transport.workStates.set(WORK_IDS.many, workManyState(now));
  }
  if (options.tasks) {
    for (const id of [WORK_IDS.card, WORK_IDS.tasks]) {
      const session = transport.sessions.get(id)!;
      transport.timelines.set(id, { messages: fixtureTodoTurn(minute - 2 * MIN, workTasks(options.tasks)), pending: [], info: session });
    }
  }
  if (options.status) {
    const status = transport.sessions.get(WORK_IDS.status)!;
    setMetadata(status, workStatusRecord(now));
    transport.workStates.set(WORK_IDS.status, workStatusState(now));
  }
  if (options.clip) {
    const clip = transport.sessions.get(WORK_IDS.clip)!;
    setMetadata(clip, workClipRecord(now));
    transport.workStates.set(WORK_IDS.clip, workClipState(now));
  }
  if (options.long) {
    const long = transport.sessions.get(WORK_IDS.long)!;
    setMetadata(long, workLongRecord(now));
    transport.workStates.set(WORK_IDS.long, workLongState(now));
    if (!transport.permissions.some((entry) => entry.id === "per_fx_work_long")) {
      transport.permissions = [
        ...transport.permissions,
        // The subagent's pending permission: the card lists it under the subagent's title, as the last line under its message.
        {
          id: "per_fx_work_long_child",
          sessionID: WORK_IDS.longChild,
          action: "edit",
          resources: ["src/auth/redirect.ts"],
          metadata: {},
          message: "Dashboard or back?",
        },
        {
          id: "per_fx_work_long",
          sessionID: WORK_IDS.long,
          action: "shell",
          resources: ["bun run test:e2e"],
          metadata: { command: "bun run test:e2e" },
          message: "Runs the whole end-to-end suite against the preview, which takes about ten minutes and signs in as the test account.",
        },
      ];
    }
  }
  // A pending permission of this session and a question of the child (routed to its parent agent, so not human).
  if (options.permission !== false && !transport.permissions.some((entry) => entry.id === "per_fx_work_edit")) {
    transport.permissions = [
      ...transport.permissions,
      { id: "per_fx_work_edit", sessionID: WORK_IDS.card, action: "shell", resources: ["bun run test:e2e"], metadata: { command: "bun run test:e2e" } },
    ];
  }
  if (options.subagent) {
    transport.permissions = [
      ...transport.permissions,
      { id: "per_fx_work_child", sessionID: WORK_IDS.child, action: "edit", resources: ["src/auth/session.ts"], metadata: {} },
    ];
    const question = (id: string, title: string, humanOnly: boolean): FormInfo =>
      ({ id, sessionID: WORK_IDS.child, title, metadata: { kind: "question", ...(humanOnly ? { humanOnly: true } : {}) }, fields: [{ key: "q0", type: "string", title }] }) as FormInfo;
    transport.forms = [
      ...transport.forms,
      question("frm_fx_work_child_human", "Deploy to staging or production?", true),
      question("frm_fx_work_child_parent", "Which cache should the child use?", false),
    ];
  }
  // `work.state` answers live in `transport.workStates` (a test swaps an entry to change state, stale or failure).
  for (const [id, value] of Object.entries(workFixtureStates(now, options.gh))) transport.workStates.set(id, value);
}
