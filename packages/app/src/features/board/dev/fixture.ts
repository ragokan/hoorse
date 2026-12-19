// The fake Board source for app tests and dev entries: canned answers for every `board.*` method on a FakeTransport,
// and one session whose Work record links two of the items. Made-up orgs only (northwind/aurora, northwind/harbor-api,
// project northwind/projects/1 "Aurora v2"), shaped like the mockup: `board.mine`'s four groups for the nav count, a
// project of 239 items in five columns (Done shows 5 of 226 cards), issue #691 with its pull request #702 failing one
// check, and pull requests on the project inside the cards of the issues they close, as the plugin answers them.
//   const off = installBoardFixture(fixtureTransport(core));   // before the host syncs, so the session is listed
import type {
  BoardColumn,
  BoardFilter,
  BoardItem,
  BoardItemDetail,
  BoardItemProject,
  BoardMineResponse,
  BoardProjectItem,
  BoardProjectResponse,
  BoardPull,
  BoardSources,
  BoardSourcesResponse,
  GhStatus,
  MineEntry,
} from "@hoorse/protocol/board";
import { boardFacets, boardItemMatches, boardOwnerAllowed, DEFAULT_BOARD_SOURCES } from "@hoorse/protocol/board";
import { WORK_KEY, type WorkRecord } from "@hoorse/protocol/work";
import { FakeCallError, fixtureTokens, FOLDERS, type FakeTransport } from "../../../core/fixtures";
import type { SessionInfo } from "../../../core";
import { avatarsAnswer } from "./fixture-avatars";
import { isMine, isUnassigned } from "../project/model";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const BOARD_LOGIN = "demo-dev";
const AURORA = "northwind/aurora";
const HARBOR = "northwind/harbor-api";

export const BOARD_FIXTURE = {
  login: BOARD_LOGIN,
  aurora: AURORA,
  harbor: HARBOR,
  project: "northwind/projects/1",
  projectTitle: "Aurora v2",
  /** The session whose Work record links #691 and #702, with one open need. */
  sessionId: "ses_fx_board_691",
  /** An issue assigned to you with no pull request: Start session's example. */
  startRef: `${AURORA}#387`,
  /** The folder `board.folders` maps to northwind/aurora. */
  folder: FOLDERS.aurora,
} as const;

export interface BoardFixtureOptions {
  /** gh on the host: reads answer this with no data when it isn't "ok". Default "ok". */
  gh?: GhStatus;
  /** "missing": the token lacks read:project (no project data, the Project view's scope message). Default "ok". */
  scope?: "ok" | "missing";
  /** Status, assign and watch writes refuse `forbidden`. */
  denyWrites?: boolean;
  /** The clock the items' ages are anchored on. Default Date.now(). */
  now?: number;
  /** The stored sources. Default DEFAULT_BOARD_SOURCES (no project: the fixture suggests northwind/projects/1). */
  sources?: Partial<Pick<BoardSources, "project" | "mine">>;
  /** The host keeps the Board fresh in the background: board.sources.get answers `refresh: true`. */
  refresh?: boolean;
  /** What the plugin suggests while no project is saved. Default northwind/projects/1; null: none found. */
  suggested?: string | null;
  /** The owners the host limits the Board to (its settings file): sources.get answers them and board.mine keeps only their items. */
  owners?: string[];
  /**
   * For `forMs` after the fixture starts, board.mine and board.project answer the plugin's last reading while it
   * reads GitHub again (`stale: true`), with `error` when given (a failed refresh).
   */
  stale?: { forMs: number; error?: string };
  /** A second linked session, in the harbor-api folder and linking #640: the Board's sessions span two folders. */
  secondFolder?: boolean;
  /**
   * A project with several not-started Status options, as a team's has: Backlog and Next Sprint Planning join Triage
   * and Todo, and Triage and Backlog each hold more cards than the answer shows.
   */
  longTodo?: boolean;
  /** Issue #584 has six assignees, two of them bots: the Table's people cell shows three and "+3". */
  crowd?: boolean;
}

const STATUS = [
  { id: "opt_triage", name: "Triage", color: "GRAY" },
  { id: "opt_todo", name: "Todo", color: "GRAY" },
  { id: "opt_progress", name: "In Progress", color: "BLUE" },
  { id: "opt_review", name: "Code Review", color: "PURPLE" },
  { id: "opt_done", name: "Done", color: "GREEN" },
] as const;
/** `longTodo`'s Status options: Triage, Backlog, Next Sprint Planning and Todo come before In Progress. */
const LONG_TODO_STATUS = [
  STATUS[0],
  { id: "opt_backlog", name: "Backlog", color: "GRAY" },
  { id: "opt_planning", name: "Next Sprint Planning", color: "YELLOW" },
  ...STATUS.slice(1),
];
/** The plugin's cards: every project item but the pull requests an issue on the project names among its closers. */
function cardsOf(placed: readonly BoardProjectItem[]): BoardProjectItem[] {
  const inside = new Set(placed.flatMap(({ item }) => (item.kind === "issue" ? (item.closedBy ?? []).map((pull) => pull.ref) : [])));
  return placed.filter(({ item }) => item.kind !== "pr" || !inside.has(item.ref));
}

function url(repo: string, kind: BoardItem["kind"], n: number): string {
  return `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${n}`;
}

function boardItems(now: number) {
  const item = (repo: string, number: number, kind: BoardItem["kind"], title: string, extra: Partial<BoardItem> = {}): BoardItem => ({
    ref: `${repo}#${number}`,
    kind,
    number,
    repo,
    title,
    url: url(repo, kind, number),
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: now - HOUR,
    ...extra,
  });
  const me = BOARD_LOGIN;
  const status = (name: string) => ({ status: name, title: "Aurora v2", color: STATUS.find((option) => option.name === name)!.color });
  const failing = { passed: 11, total: 12, state: "fail" as const, failed: ["Deploy – aurora-web"], failing: 1 };
  const passing = { passed: 12, total: 12, state: "pass" as const };
  const list: BoardItem[] = [
    item(AURORA, 691, "issue", "repository: the product moves into apps/web", {
      author: me, assignees: [me], labels: ["chore"], comments: 3, updated: now - 35 * MIN, project: status("Code Review"),
      closedBy: [
        { ref: `${AURORA}#702`, state: "open", checks: failing, review: "required", author: me, title: "Move the product into apps/web (#691)", added: 1840, removed: 1792 },
      ],
    }),
    item(AURORA, 702, "pr", "Move the product into apps/web (#691)", {
      author: me, assignees: [me], updated: now - 40 * MIN, checks: failing, review: "required", merge: "checks",
      added: 1840, removed: 1792, requested: ["mira"], unresolved: 0, closes: [`${AURORA}#691`], project: status("Code Review"),
      reviews: [{ author: "mira", bot: false, state: "commented", submitted: now - 25 * MIN }],
    }),
    item(AURORA, 701, "pr", "Billing webhooks: one handler for every payment event", {
      author: "mira", labels: ["billing"], comments: 4, updated: now - 30 * MIN, checks: passing, review: "approved",
      viewerReview: "approved", merge: "ready", added: 412, removed: 268, project: status("Triage"),
      // You approved it before mira's last update: the rail says so.
      reviews: [{ author: me, bot: false, state: "approved", submitted: now - 90 * MIN }],
    }),
    item(AURORA, 688, "pr", "Image exports keep their real file type", {
      author: me, updated: now - 3 * DAY, checks: passing, review: "required", merge: "review", requested: ["tomas"], added: 96, removed: 31,
    }),
    item(AURORA, 387, "issue", "Sign-in: keep the redirect after a password reset", {
      author: "ines", assignees: [me], labels: ["bug"], comments: 2, updated: now - DAY,
    }),
    item(AURORA, 675, "issue", "Auth reads: one light read library replaces the adapter reads", {
      state: "closed", author: me, assignees: [me], comments: 5, updated: now - HOUR, closed: now - HOUR, project: status("Done"),
      closedBy: [680, 679, 677].map((number, at) => ({
        ref: `${AURORA}#${number}`,
        state: "merged" as const,
        author: me,
        title: `Auth reads, part ${3 - at} of 3 (#675)`,
      })),
    }),
    ...[680, 679, 677].map((number, at) =>
      item(AURORA, number, "pr", `Auth reads, part ${3 - at} of 3 (#675)`, {
        state: "merged", author: me, assignees: [me], updated: now - (3 + at) * HOUR, closed: now - (3 + at) * HOUR, checks: passing,
        review: "approved", closes: [`${AURORA}#675`],
      }),
    ),
    item(HARBOR, 1129, "pr", "Upload resume: keep the offset after a reconnect", {
      author: me, updated: now - 50 * MIN, checks: { passed: 8, total: 8, state: "pass" }, review: "required", merge: "review",
      unresolved: 2, added: 220, removed: 48, comments: 6,
    }),
    item(HARBOR, 1078, "pr", "Search: debounce the index rebuild", {
      author: me, updated: now - HOUR, checks: { passed: 5, total: 8, state: "pending" }, review: "none", merge: "checks", added: 64, removed: 12,
    }),
    item(HARBOR, 1077, "pr", "Settings sync: first pass", {
      state: "draft", author: me, updated: now - 5 * HOUR, checks: { passed: 8, total: 8, state: "pass" }, review: "none", merge: "draft",
    }),
    item(HARBOR, 1075, "pr", "Logs: rotate at 10 MB", {
      state: "merged", author: me, updated: now - 6 * HOUR, closed: now - 6 * HOUR, checks: { passed: 8, total: 8, state: "pass" }, review: "approved",
    }),
  ];
  return new Map(list.map((entry) => [entry.ref, entry]));
}

function mineEntries(items: Map<string, BoardItem>): MineEntry[] {
  const at = (ref: string) => items.get(ref)!;
  const entry = (ref: string, group: MineEntry["group"], reason: MineEntry["reason"], extra: Partial<MineEntry> = {}): MineEntry => ({
    item: at(ref),
    group,
    reason,
    ...extra,
  });
  return [
    entry(`${AURORA}#702`, "needs", "checks-failing"),
    entry(`${HARBOR}#1129`, "needs", "unresolved"),
    entry(`${AURORA}#387`, "needs", "assigned"),
    entry(`${AURORA}#691`, "waiting", "waits-on", { waitsOn: `${AURORA}#702` }),
    entry(`${HARBOR}#1078`, "waiting", "checks-running"),
    entry(`${HARBOR}#1077`, "waiting", "draft"),
    entry(`${AURORA}#688`, "waiting", "in-review"),
    entry(`${AURORA}#701`, "approved", "approved-by-you"),
    entry(`${AURORA}#675`, "shipped", "done"),
    entry(`${AURORA}#680`, "shipped", "merged", { parent: `${AURORA}#675` }),
    entry(`${AURORA}#679`, "shipped", "merged", { parent: `${AURORA}#675` }),
    entry(`${AURORA}#677`, "shipped", "merged", { parent: `${AURORA}#675` }),
    entry(`${HARBOR}#1075`, "shipped", "merged"),
  ];
}

/** The project's items: what each column shows first, and Done's other 222 for `expand`. */
function projectItems(items: Map<string, BoardItem>, now: number, longTodo: boolean, crowd = false): BoardProjectItem[] {
  const other = (number: number, kind: BoardItem["kind"], title: string, who: string, extra: Partial<BoardItem> = {}): BoardItem => ({
    ref: `${AURORA}#${number}`,
    kind,
    number,
    repo: AURORA,
    title,
    url: url(AURORA, kind, number),
    state: "open",
    author: who,
    assignees: kind === "issue" ? [who] : [],
    labels: [],
    comments: 1,
    updated: now - 4 * HOUR,
    ...extra,
  });
  const placed = (option: string, item: BoardItem): BoardProjectItem => ({ id: `PVTI_${item.number}`, option, item });
  const done = (number: number, title: string, who: string, closed: number) =>
    other(number, "issue", title, who, { state: "closed", closed, updated: closed, project: { status: "Done", title: "Aurora v2" } });
  const shown: BoardProjectItem[] = [
    placed("opt_triage", items.get(`${AURORA}#701`)!),
    // #693 closes #639 and #692 closes #642: both sit in those issues' cards, not in Triage.
    placed("opt_triage", other(693, "pr", "Checkout: show the tax line before payment", "tomas", { review: "required", checks: { passed: 12, total: 12, state: "pass" }, added: 96, removed: 31 })),
    placed("opt_triage", other(692, "pr", "Admin: export the user list as CSV", "ines", { review: "none", checks: { passed: 10, total: 12, state: "pending" }, added: 48210, removed: 31975 })),
    placed("opt_triage", other(690, "pr", "Fix the plan badge on narrow screens", "tomas", { review: "required" })),
    // Start session's example: assigned to you, no pull request.
    placed("opt_triage", items.get(`${AURORA}#387`)!),
    placed("opt_progress", {
      ...other(642, "issue", "Plan resume after a pause: restart only once the payment goes through", "mira", { labels: ["billing"] }),
      closedBy: [
        {
          ref: `${AURORA}#692`,
          state: "open",
          checks: { passed: 10, total: 12, state: "pending" },
          review: "none",
          author: "ines",
          title: "Admin: export the user list as CSV",
          added: 48210,
          removed: 31975,
        },
      ],
    }),
    placed("opt_progress", {
      ...other(639, "issue", "Payment analytics: one set of events for every payment", "tomas", { labels: ["billing", "tracking"] }),
      closedBy: [
        {
          ref: `${AURORA}#693`,
          state: "open",
          checks: { passed: 12, total: 12, state: "pass" },
          review: "required",
          author: "tomas",
          title: "Checkout: show the tax line before payment",
          added: 96,
          removed: 31,
        },
      ],
    }),
    placed("opt_progress", other(641, "issue", "Plan upgrades by bank debit: apply once the payment goes through", "tomas", { labels: ["improvement", "billing"] })),
    placed("opt_review", items.get(`${AURORA}#691`)!),
    placed("opt_review", other(640, "issue", "Plan upgrades: apply only once the payment goes through", "ines", { labels: ["billing"] })),
    placed("opt_review", other(584, "issue", "Output files: every image is saved as its real type", "mira", { labels: ["bug", "security"] })),
    placed("opt_review", other(433, "issue", "Analytics: purchase and cancellation sent from the server", "mira", { updated: now - 28 * DAY })),
    placed("opt_done", items.get(`${AURORA}#675`)!),
    placed("opt_done", items.get(`${AURORA}#680`)!),
    // #671 was closed by one merged PR and one closed without merging: its card names only the merged one.
    placed("opt_done", {
      ...done(671, "App frame: 11 live queries on every page become 6 lighter ones", BOARD_LOGIN, now - 11 * HOUR),
      closedBy: [
        { ref: `${AURORA}#686`, state: "merged", author: BOARD_LOGIN, title: "App frame: fewer live queries" },
        { ref: `${AURORA}#685`, state: "closed", author: BOARD_LOGIN, title: "App frame: one query per page" },
      ],
    }),
    placed("opt_done", done(673, "New model: add a video model with Fast and Quality modes", BOARD_LOGIN, now - 2 * DAY)),
    placed("opt_done", done(663, "Files: uploads keep working when a network blocks the CDN", BOARD_LOGIN, now - 2 * DAY - 9 * HOUR)),
  ];
  // Done's rest: 222 older closed issues, three of them yours (Mine shows "Show 3 more").
  const rest = Array.from({ length: 222 }, (_, at) =>
    placed("opt_done", done(400 - at, `Older finished item ${400 - at}`, at < 3 ? BOARD_LOGIN : ["mira", "tomas", "ines"][at % 3]!, now - (3 + at) * DAY)),
  );
  // `longTodo`: Triage's four and Backlog's eight more cards (the answer shows five of each), one in Next Sprint Planning.
  const queued = (option: string, count: number, from: number) =>
    Array.from({ length: count }, (_, at) => placed(option, other(from + at, "issue", `Queued item ${from + at}`, ["mira", "tomas", "ines"][at % 3]!, { updated: now - (5 + at) * HOUR })));
  const long = longTodo ? [...queued("opt_triage", 4, 800), ...queued("opt_backlog", 8, 820), ...queued("opt_planning", 1, 840)] : [];
  const crowded = crowd
    ? shown.map((entry) => (entry.item.kind !== "draft" && entry.item.number === 584 ? { ...entry, item: { ...entry.item, assignees: ["mira", "tomas", "ines", "review-bot", "sam", "dependabot[bot]"] } } : entry))
    : shown;
  return [...crowded, ...long, ...rest];
}

function projectInfo(project: string) {
  return {
    id: "PVT_fx_1",
    owner: "northwind",
    number: 1,
    title: "Aurora v2",
    url: `https://github.com/orgs/northwind/projects/1`,
    statusField: "PVTSSF_fx_status",
    canWrite: true,
    ...(project === BOARD_FIXTURE.project ? {} : { title: project }),
  };
}

function checkRuns(failingRun: boolean) {
  const names = ["build", "lint", "typecheck", "unit", "e2e", "storybook", "bundle size", "license", "codeql", "deps", "preview"];
  return [
    ...(failingRun ? [{ name: "Deploy – aurora-web", state: "fail" as const, seconds: 94, url: "https://example.com/deploys/aurora-web" }] : []),
    ...names.map((name, at) => ({ name, state: "pass" as const, seconds: 30 + at * 7 })),
  ];
}

function refuse(code: string, message: string): never {
  throw new FakeCallError(400, { _tag: "RpcError", type: "board.policy", message, data: { code } }, message);
}

/**
 * Answers every `board.*` method on `transport` from canned data and seeds the linked session. Writes change the
 * fixture's own state (a later read shows them); `board.link` writes the `work.link` into the session's metadata as the
 * plugin does. Returns the removal.
 */
export function installBoardFixture(transport: FakeTransport, opts: BoardFixtureOptions = {}): () => void {
  const now = opts.now ?? Date.now();
  const gh = opts.gh ?? "ok";
  const scopeOk = (opts.scope ?? "ok") === "ok";
  const items = boardItems(now);
  const placed = projectItems(items, now, opts.longTodo === true, opts.crowd === true);
  const statusOptions = opts.longTodo ? LONG_TODO_STATUS : STATUS;
  const subscribed = new Set<string>([`${AURORA}#691`]);
  let sources: BoardSources = { ...DEFAULT_BOARD_SOURCES, ...opts.sources };
  const suggestion = opts.suggested === undefined ? BOARD_FIXTURE.project : opts.suggested;
  const owners = opts.owners?.length ? opts.owners : undefined;
  const sourcesAnswer = (): BoardSourcesResponse => {
    return {
      ...sources,
      suggested: sources.project ? null : suggestion,
      ...(owners ? { owners } : {}),
      ...(opts.refresh ? { refresh: true } : {}),
    };
  };

  seedSession(transport, now);
  if (opts.secondFolder) seedHarborSession(transport, now);

  const detail = (ref: string): BoardItemDetail | null => {
    const item = items.get(ref) ?? placed.find((entry) => entry.item.kind !== "draft" && (entry.item as BoardItem).ref === ref)?.item;
    if (!item || item.kind === "draft") return null;
    const base = item as BoardItem;
    const at = placed.find((entry) => entry.item === base);
    const projects: BoardItemProject[] =
      scopeOk && at
        ? [
            {
              projectId: "PVT_fx_1",
              itemId: at.id,
              title: "Aurora v2",
              url: projectInfo(BOARD_FIXTURE.project).url,
              statusField: "PVTSSF_fx_status",
              option: at.option,
              options: statusOptions.map((option) => ({ ...option })),
              canWrite: !opts.denyWrites,
            },
          ]
        : [];
    const pullOf = (pr: BoardItem, closing = false): BoardPull => ({
      item: pr,
      head: `fx/${pr.number}`,
      base: "main",
      files: 42,
      checkRuns: checkRuns(pr.checks?.state === "fail"),
      reviews: pr.author === "mira" ? [{ author: BOARD_LOGIN, bot: false, state: "approved", submitted: now - 90 * MIN }] : [{ author: "review-bot", bot: true, state: "commented", submitted: now - 30 * MIN }],
      // An issue page's "From the PR" takes the first plain paragraph.
      ...(closing && { body: `## What\n\n![before and after](https://example.com/shot.png)\n\n${pr.title}: the build, the deploy and the preview links move with it.\n\n- one\n- two` }),
    });
    const closing = base.closedBy?.[0] ? items.get(base.closedBy[0].ref) : undefined;
    return {
      ...base,
      id: `I_fx_${base.number}`,
      body: `## What\n\n${base.title}.\n\n## Why\n\nIt keeps the **fixture** honest:\n\n- one\n- two\n\n\`\`\`ts\nconst ready = true;\n\`\`\``,
      bodyClipped: false,
      thread: [
        { author: "mira", bot: false, body: "Looks right to me. Can we land the redirect first?", created: now - 3 * HOUR, url: `${base.url}#issuecomment-1` },
        { author: "deploy-bot", bot: true, body: "Preview ready: https://example.com/preview", created: now - 2 * HOUR, url: `${base.url}#issuecomment-2` },
        { author: BOARD_LOGIN, bot: false, body: "Yes, doing that now.", created: now - 40 * MIN, url: `${base.url}#issuecomment-3` },
      ],
      projects,
      subscription: subscribed.has(base.ref) ? "subscribed" : "unsubscribed",
      canSubscribe: true,
      canUpdate: true,
      ...(base.kind === "pr" ? { pull: pullOf(base) } : closing ? { pull: pullOf(closing, true) } : {}),
    };
  };

  const started = Date.now();
  const answer = (method: string, input: any): unknown => {
    const result = fresh(method, input);
    const stale = opts.stale;
    if (!stale || Date.now() - started >= stale.forMs || (method !== "board.mine" && method !== "board.project")) return result;
    return { ...(result as object), stale: true, ...(stale.error ? { error: stale.error } : {}) };
  };

  const fresh = (method: string, input: any): unknown => {
    switch (method) {
      case "board.mine": {
        if (gh !== "ok") return { gh, login: null, fetched: now, stale: false, entries: [], repos: 0 } satisfies BoardMineResponse;
        const entries = mineEntries(items).filter(
          (entry) =>
            boardOwnerAllowed(owners, entry.item.repo) &&
            (sources.mine.assigned || !["assigned", "waits-on", "done"].includes(entry.reason)) &&
            (sources.mine.reviews || !["review-requested", "approved-by-you"].includes(entry.reason)) &&
            (sources.mine.authored || entry.item.author !== BOARD_LOGIN || entry.item.kind !== "pr"),
        );
        return { gh, login: BOARD_LOGIN, fetched: now, stale: false, entries, repos: new Set(entries.map((entry) => entry.item.repo)).size } satisfies BoardMineResponse;
      }
      case "board.project": {
        const empty = { gh, login: gh === "ok" ? BOARD_LOGIN : null, fetched: now, stale: false, columns: [], items: [], total: 0, truncated: false };
        if (gh !== "ok") return { ...empty, scope: "ok", project: null } satisfies BoardProjectResponse;
        if (!scopeOk) return { ...empty, scope: "missing", project: null } satisfies BoardProjectResponse;
        const project = String(input?.project ?? "");
        if (project !== BOARD_FIXTURE.project) refuse("not_found", "Not found or no access");
        const expand = typeof input?.expand === "string" ? input.expand : undefined;
        // Labels and assignees over the whole reading's cards, as a v2 plugin answers them; a filter slices the cards.
        const cards = cardsOf(placed);
        const facets = boardFacets(cards.map((entry) => entry.item));
        const filter = input?.filter as BoardFilter | undefined;
        const pass = filter ? cards.filter((entry) => boardItemMatches(entry.item, filter)) : cards;
        const columns: BoardColumn[] = statusOptions.map((option) => {
          const here = pass.filter((entry) => entry.option === option.id);
          const mine = here.filter((entry) => isMine(entry, BOARD_LOGIN)).length;
          const unassigned = here.filter(isUnassigned).length;
          return { option: option.id, name: option.name, color: option.color, count: here.length, mine, unassigned };
        });
        // Each column's first five, as the plugin slices its cache (it shows 50); Done holds more than it shows unless expanded.
        const first = new Set(statusOptions.flatMap((option) => pass.filter((entry) => entry.option === option.id).slice(0, 5)));
        const shown = pass.filter((entry) => entry.option === expand || first.has(entry));
        return {
          ...empty,
          scope: "ok",
          project: projectInfo(project),
          columns,
          items: shown,
          total: 239,
          facets,
          ...(filter ? { matched: pass.length } : {}),
        } satisfies BoardProjectResponse;
      }
      case "board.item": {
        if (gh !== "ok") return { gh, login: null, fetched: now, item: null };
        return { gh, login: BOARD_LOGIN, fetched: now, item: detail(String(input?.ref ?? "")) };
      }
      case "board.folders": {
        const repos: Record<string, string[]> = {};
        for (const folder of (input?.folders ?? []) as string[]) repos[folder] = FOLDER_REPOS[folder] ?? [];
        return { gh, repos };
      }
      case "board.sources.get":
        return sourcesAnswer();
      case "board.sources.set": {
        if (input?.rev !== sources.rev) refuse("stale_rev", "The sources changed on another device");
        sources = { v: 1, rev: sources.rev + 1, project: input.sources.project ?? null, mine: { ...input.sources.mine } };
        return sourcesAnswer();
      }
      case "board.status.set": {
        if (opts.denyWrites) refuse("forbidden", "You can't edit Aurora v2");
        const entry = placed.find((candidate) => candidate.id === input?.itemId);
        if (!entry) refuse("not_found", "Item not found");
        entry.option = String(input.optionId);
        return { ok: true };
      }
      case "board.assign": {
        if (opts.denyWrites) refuse("forbidden", `You can't assign in ${AURORA}`);
        const item = items.get(String(input?.ref ?? ""));
        if (!item) refuse("not_found", "Item not found");
        if (!item.assignees.includes(BOARD_LOGIN)) item.assignees = [...item.assignees, BOARD_LOGIN];
        return { ok: true };
      }
      case "board.subscribe": {
        if (opts.denyWrites) refuse("forbidden", "You can't watch this item");
        if (input?.on) subscribed.add(String(input.ref));
        else subscribed.delete(String(input?.ref));
        return { ok: true };
      }
      case "board.link":
        linkSession(transport, input);
        return { ok: true };
      case "board.avatars":
        return avatarsAnswer(input, { gh });
      default:
        return undefined;
    }
  };

  const offBoard = transport.addRpcHandler((method, input) => {
    if (!method.startsWith("board.")) return undefined;
    const output = answer(method, input);
    return output === undefined ? undefined : { output };
  });
  return offBoard;
}

/** The repositories `board.folders` reports per folder: the aurora checkout and its worktree, and harbor-api. */
const FOLDER_REPOS: Record<string, string[]> = {
  [FOLDERS.aurora]: [AURORA],
  [FOLDERS.auroraWorktree]: [AURORA],
  [FOLDERS.harbor]: [HARBOR],
};

function setWork(transport: FakeTransport, session: SessionInfo, work: WorkRecord): SessionInfo {
  const next = { ...session, metadata: { ...session.metadata, [WORK_KEY]: work } };
  transport.sessions.set(session.id, next);
  const timeline = transport.timelines.get(session.id);
  if (timeline) transport.timelines.set(session.id, { ...timeline, info: next });
  return next;
}

function seedSession(transport: FakeTransport, now: number): void {
  const id = BOARD_FIXTURE.sessionId;
  if (transport.sessions.has(id)) return;
  const minute = Math.floor(now / MIN) * MIN;
  const session: SessionInfo = {
    id,
    projectID: "prj_aurora",
    title: "Aurora #691 – Move the product into apps/web",
    agent: "build",
    cost: 0,
    tokens: fixtureTokens(),
    location: { directory: FOLDERS.aurora },
    time: { created: now - 3 * HOUR, updated: now - 35 * MIN, busy: now - 40 * MIN, idle: now - 35 * MIN, viewed: now - 35 * MIN },
  };
  setWork(transport, session, {
    v: 1,
    sessionID: id,
    rev: 2,
    links: [
      { ref: `${AURORA}#691`, kind: "issue", title: "repository: the product moves into apps/web", added: now - 3 * HOUR, agent: "Build" },
      { ref: `${AURORA}#702`, kind: "pr", parent: `${AURORA}#691`, title: "Move the product into apps/web (#691)", added: now - 2 * HOUR, agent: "Build" },
    ],
    needs: [
      {
        id: "need_fx_board_root",
        title: "Set the deploy project's Root Directory to apps/web, then rebuild #702's preview",
        messageID: "msg_fx_board_need",
        callID: "call_fx_board_need",
        created: minute - 35 * MIN,
        agent: "Build",
      },
    ],
  });
}

/** `secondFolder`: a session in the harbor-api folder linking #640, so the Board's sessions span two folders. */
function seedHarborSession(transport: FakeTransport, now: number): void {
  const id = "ses_fx_board_640";
  if (transport.sessions.has(id)) return;
  const session: SessionInfo = {
    id,
    projectID: "prj_harbor",
    title: "Plan upgrades: apply after the payment",
    agent: "build",
    cost: 0,
    tokens: fixtureTokens(),
    location: { directory: FOLDERS.harbor },
    time: { created: now - 5 * HOUR, updated: now - 2 * HOUR, idle: now - 2 * HOUR, viewed: now - 2 * HOUR },
  };
  setWork(transport, session, {
    v: 1,
    sessionID: id,
    rev: 1,
    links: [{ ref: `${AURORA}#640`, kind: "issue", title: "Plan upgrades: apply only once the payment goes through", added: now - 5 * HOUR, agent: "Build" }],
    needs: [],
  });
}

/** `board.link`: the plugin's `work.link` op on the session's Work record, then the metadata event. */
function linkSession(transport: FakeTransport, input: { sessionID?: string; ref?: string; kind?: "issue" | "pr"; title?: string }): void {
  const session = transport.sessions.get(String(input?.sessionID ?? ""));
  if (!session) refuse("session_not_found", "Session not found");
  const existing = session.metadata?.[WORK_KEY] as WorkRecord | undefined;
  const own = existing && existing.v === 1 && existing.sessionID === session.id ? existing : null;
  const ref = String(input.ref);
  const links = own?.links.some((link) => link.ref === ref)
    ? own.links
    : [...(own?.links ?? []), { ref, kind: input.kind ?? "issue", title: String(input.title ?? ref), added: Date.now() }];
  const saved = setWork(transport, session, { v: 1, sessionID: session.id, rev: (own?.rev ?? 0) + 1, links, needs: own?.needs ?? [] });
  transport.emit("session.metadata.updated", { sessionID: session.id, metadata: saved.metadata ?? {} });
}