// The fake `board.pulls` (PLAN-v2 §1.6): the pipeline of mockup screen 06 with made-up repositories. Derived
// (nothing saved): northwind/aurora's every open pull request (13), your 4 in northwind/harbor-api, and northwind/docs
// with none. Saved: each repository the fixture knows answers in the saved scope; any other is not found.
import type {
  BoardItem,
  BoardPipelinePull,
  BoardPullRepo,
  BoardPullsResponse,
  BoardRepoSource,
  BoardReview,
  BoardSources,
  GhStatus,
  PullStage,
} from "@hoorse/protocol/board";

export interface PullsFixture {
  now: number;
  gh: GhStatus;
  login: string;
  items: ReadonlyMap<string, BoardItem>;
  sources: BoardSources;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const PULLS_FIXTURE = {
  aurora: "northwind/aurora",
  harbor: "northwind/harbor-api",
  docs: "northwind/docs",
} as const;

interface PullSpec {
  number: number;
  stage: PullStage;
  title: string;
  author: string;
  over?: Partial<BoardItem>;
  requested?: boolean;
  reviews?: BoardReview[];
}

function pipeline(fx: PullsFixture): Record<string, PullSpec[]> {
  const { now, login: me } = fx;
  const review = (author: string, state: BoardReview["state"], ago: number): BoardReview => ({ author, bot: false, state, submitted: now - ago });
  const pass = (total: number) => ({ passed: total, total, state: "pass" as const });
  return {
    [PULLS_FIXTURE.aurora]: [
      { number: 700, stage: "draft", title: "Studio: a first pass at shared presets", author: "ines", over: { state: "draft" } },
      { number: 281, stage: "draft", title: "Docs site: move the guides under one sidebar", author: "tomas", over: { state: "draft", updated: now - 9 * DAY - HOUR } },
      { number: 702, stage: "failing", title: "Move the product into apps/web (#691)", author: me },
      { number: 687, stage: "review", title: "Exports: name files after the scene, not the id", author: "mira", requested: true, over: { checks: pass(15), unresolved: 2 } },
      { number: 698, stage: "review", title: "Onboarding: skip the team step for a single seat", author: "ines", over: { checks: pass(15), updated: now - 2 * DAY - HOUR } },
      {
        number: 693,
        stage: "review",
        title: "Billing: show the next invoice date in Settings",
        author: "tomas",
        over: { checks: pass(15) },
        reviews: [review("mira", "commented", 5 * HOUR)],
      },
      { number: 658, stage: "review", title: "Search: rank exact title matches first", author: "mira", over: { checks: pass(15) } },
      { number: 694, stage: "review", title: "Uploads: retry a dropped part once", author: "ines", over: { checks: pass(15) } },
      { number: 557, stage: "review", title: "Sharing: links that expire after a week", author: "tomas", over: { checks: pass(15), updated: now - 12 * DAY - HOUR } },
      {
        number: 683,
        stage: "changes",
        title: "Renders: keep the camera when a scene is duplicated",
        author: "ines",
        over: { checks: { passed: 10, total: 15, state: "fail", failing: 1 }, review: "changes" },
        reviews: [review("tomas", "changes", 3 * HOUR)],
      },
      { number: 701, stage: "approved", title: "Billing webhooks: one handler for every payment event", author: "mira", reviews: [review(me, "approved", 90 * MIN)] },
      {
        number: 692,
        stage: "approved",
        title: "Team invites: say when an invitation expired",
        author: "ines",
        over: { checks: pass(15), review: "approved" },
        reviews: [review("mira", "approved", 4 * HOUR)],
      },
      {
        number: 689,
        stage: "approved",
        title: "Image exports keep their real file type",
        author: me,
        over: { checks: pass(15), review: "approved" },
        reviews: [review("tomas", "approved", DAY)],
      },
    ],
    [PULLS_FIXTURE.harbor]: [
      { number: 1129, stage: "review", title: "Upload resume: keep the offset after a reconnect", author: me },
      { number: 1078, stage: "review", title: "Search: debounce the index rebuild", author: me, over: { checks: pass(8), updated: now - 3 * DAY - HOUR } },
      { number: 1083, stage: "review", title: "Webhooks: sign every delivery", author: me, over: { checks: pass(8), updated: now - 3 * DAY - HOUR } },
      { number: 1080, stage: "review", title: "Rate limits: one bucket per token", author: me, over: { checks: pass(8), updated: now - 4 * DAY - HOUR } },
    ],
    [PULLS_FIXTURE.docs]: [],
  };
}

function itemOf(fx: PullsFixture, repo: string, spec: PullSpec): BoardItem {
  const ref = `${repo}#${spec.number}`;
  return {
    ref,
    kind: "pr",
    number: spec.number,
    repo,
    title: spec.title,
    url: `https://github.com/${repo}/pull/${spec.number}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: fx.now - 6 * HOUR,
    review: "required",
    // The Board fixture's own item where it has one (#702, #701, #1129), so its page opens with the same data.
    ...fx.items.get(ref),
    author: spec.author,
    ...spec.over,
  };
}

const isMine = (author: string | undefined, login: string) => author !== undefined && author.toLowerCase() === login.toLowerCase();

/** A repository the fixture knows, read in the source's scope; any other is not found. */
function repoAnswer(fx: PullsFixture, source: BoardRepoSource): BoardPullRepo {
  const specs = Object.entries(pipeline(fx)).find(([name]) => name.toLowerCase() === source.repo.toLowerCase())?.[1];
  if (!specs) return { ...source, open: 0, mine: 0, truncated: false, pulls: [], error: "Not found or no access" };
  const pulls: BoardPipelinePull[] = specs
    .filter((spec) => source.prs === "all" || isMine(spec.author, fx.login))
    .map((spec) => ({ item: itemOf(fx, source.repo, spec), stage: spec.stage, requestedFromYou: spec.requested ?? false, reviews: spec.reviews ?? [] }));
  return { ...source, open: pulls.length, mine: pulls.filter((pull) => isMine(pull.item.author, fx.login)).length, truncated: false, pulls };
}

/** The repositories a host with nothing saved derives: the project's busiest, then your pull requests'. */
export const DERIVED_REPOS: readonly BoardRepoSource[] = [
  { repo: PULLS_FIXTURE.aurora, prs: "all" },
  { repo: PULLS_FIXTURE.harbor, prs: "mine" },
  { repo: PULLS_FIXTURE.docs, prs: "all" },
];

export function pullsAnswer(fx: PullsFixture): BoardPullsResponse {
  const saved = fx.sources.repos ?? null;
  const derived = saved === null;
  if (fx.gh !== "ok") return { gh: fx.gh, login: null, fetched: fx.now, stale: false, derived, repos: [] };
  return {
    gh: fx.gh,
    login: fx.login,
    fetched: fx.now,
    stale: false,
    derived,
    repos: (saved ?? DERIVED_REPOS).map((source) => repoAnswer(fx, source)),
  };
}