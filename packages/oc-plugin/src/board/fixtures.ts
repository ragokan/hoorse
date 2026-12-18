// Test fixtures for the Board: GraphQL nodes as GitHub answers them, `BoardItem`s, test dependencies and a
// data-driven fake `gh` that answers every Board query and mutation from a table and records each call.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkCache } from "../work/cache";
import type { BoardDeps } from "./deps";
import { GRAPHQL_URL_ENV, resetGhToken } from "./gql";
import { createReader, KEPT_SLOTS, type KeptStorage } from "./reader";
import type { BoardItem } from "./shared";

// ---- BoardItem ----

/** A `BoardItem` with every required field; override what the case is about. */
export function boardItem(over: Partial<BoardItem> = {}): BoardItem {
  const number = over.number ?? 1;
  const repo = over.repo ?? "acme/widget";
  return {
    ref: `${repo}#${number}`,
    kind: "issue",
    number,
    repo,
    title: `Item ${number}`,
    url: `https://github.com/${repo}/issues/${number}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: 1_000 * number,
    ...over,
  };
}

// ---- GraphQL nodes ----

type Raw = Record<string, unknown>;

export interface NodeOptions {
  number?: number;
  repo?: string;
  title?: string;
  author?: string;
  assignees?: string[];
  labels?: string[];
  comments?: number;
  updatedAt?: string;
  closedAt?: string | null;
  /** `owner/projects/N` and the Status name the item has on it. */
  projects?: { project: string; status?: string; optionId?: string }[];
  /** Fields merged over the node last. */
  extra?: Raw;
}

const updatedFor = (number: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, number)).toISOString();

function common(o: NodeOptions) {
  const number = o.number ?? 1;
  const repo = o.repo ?? "acme/widget";
  return {
    number,
    repository: { nameWithOwner: repo },
    author:
      o.author === undefined
        ? { login: "octo", __typename: "User" }
        : { login: o.author, __typename: "User" },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    comments: { totalCount: o.comments ?? 0 },
    updatedAt: o.updatedAt ?? updatedFor(number),
    closedAt: o.closedAt ?? null,
    projectItems: {
      nodes: (o.projects ?? []).map((entry) => {
        const [owner, , n] = entry.project.split("/");
        return {
          id: `PVTI_${entry.project}_${number}`,
          project: { title: `Project ${n}`, url: `https://github.com/orgs/${owner}/projects/${n}` },
          fieldValueByName: entry.status
            ? { name: entry.status, optionId: entry.optionId ?? `opt_${entry.status}` }
            : null,
        };
      }),
    },
  };
}

export interface PrNodeOptions extends NodeOptions {
  state?: "OPEN" | "CLOSED" | "MERGED";
  draft?: boolean;
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  mergeState?: string;
  /** Every check, by name and conclusion (or a running status). */
  checks?: { name: string; conclusion?: string | null; status?: string }[];
  /** Whether each review thread is resolved. */
  threads?: boolean[];
  /** A user by login, or a team as GitHub answers it: its slug and its organization's (`combinedSlug`). */
  requested?: ({ login: string } | { slug: string; combinedSlug: string })[];
  latestReviews?: { login: string; state: string; at?: string; bot?: boolean }[];
  closes?: string[];
  additions?: number;
  deletions?: number;
  mergedAt?: string;
  head?: string;
  base?: string;
  changedFiles?: number;
}

function checkNodes(checks: NonNullable<PrNodeOptions["checks"]>) {
  return checks.map((check) => ({
    __typename: "CheckRun",
    name: check.name,
    status: check.status ?? "COMPLETED",
    conclusion: check.conclusion === undefined ? "SUCCESS" : check.conclusion,
    startedAt: "2026-12-01T00:00:00Z",
    completedAt: "2026-12-01T00:01:30Z",
    detailsUrl: `https://ci.example/${check.name}`,
  }));
}

function reviewNodes(reviews: NonNullable<PrNodeOptions["latestReviews"]>) {
  return reviews.map((review) => ({
    author: { login: review.login, __typename: review.bot ? "Bot" : "User" },
    state: review.state,
    submittedAt: review.at ?? "2026-12-02T00:00:00Z",
  }));
}

function closingNodes(refs: readonly string[]) {
  return refs.map((ref) => ({
    number: Number(ref.slice(ref.lastIndexOf("#") + 1)),
    repository: { nameWithOwner: ref.slice(0, ref.lastIndexOf("#")) },
  }));
}

function prFields(o: PrNodeOptions) {
  const number = o.number ?? 1;
  const state = o.state ?? "OPEN";
  return {
    title: o.title ?? `Pull ${number}`,
    url: `https://github.com/${o.repo ?? "acme/widget"}/pull/${number}`,
    state,
    isDraft: o.draft ?? false,
    merged: state === "MERGED",
    reviewDecision: o.reviewDecision ?? null,
    mergeStateStatus: o.mergeState ?? "CLEAN",
    mergeable: "MERGEABLE",
    baseRefName: o.base ?? "main",
    headRefName: o.head ?? `feat/${number}`,
    changedFiles: o.changedFiles ?? 3,
    additions: o.additions ?? 10,
    deletions: o.deletions ?? 2,
    mergedAt: o.mergedAt ?? (state === "MERGED" ? updatedFor(number) : null),
  };
}

export function prNode(o: PrNodeOptions = {}): Raw {
  return {
    __typename: "PullRequest",
    ...common(o),
    ...prFields(o),
    statusCheckRollup: { contexts: { nodes: checkNodes(o.checks ?? []) } },
    reviewRequests: {
      nodes: (o.requested ?? []).map((requestedReviewer) => ({ requestedReviewer })),
    },
    latestReviews: { nodes: reviewNodes(o.latestReviews ?? []) },
    reviewThreads: { nodes: (o.threads ?? []).map((isResolved) => ({ isResolved })) },
    closingIssuesReferences: { nodes: closingNodes(o.closes ?? []) },
    ...o.extra,
  };
}

export interface IssueNodeOptions extends NodeOptions {
  state?: "OPEN" | "CLOSED";
  /** The pull requests that close it, as a closing reference answers them. */
  closedBy?: Raw[];
}

export function issueNode(o: IssueNodeOptions = {}): Raw {
  const number = o.number ?? 1;
  const repo = o.repo ?? "acme/widget";
  return {
    __typename: "Issue",
    ...common(o),
    title: o.title ?? `Issue ${number}`,
    url: `https://github.com/${repo}/issues/${number}`,
    state: o.state ?? "OPEN",
    closedByPullRequestsReferences: { nodes: o.closedBy ?? [] },
    ...o.extra,
  };
}

/** A closing pull request as `closedByPullRequestsReferences` answers it (check counts, not contexts). */
export function closingRef(o: {
  number: number;
  repo?: string;
  state?: "OPEN" | "CLOSED" | "MERGED";
  draft?: boolean;
  review?: string | null;
  author?: string;
  counts?: {
    checkRuns?: { state: string; count: number }[];
    statuses?: { state: string; count: number }[];
  };
}): Raw {
  const { number } = o;
  return {
    number,
    state: o.state ?? "OPEN",
    isDraft: o.draft ?? false,
    merged: o.state === "MERGED",
    reviewDecision: o.review ?? null,
    repository: { nameWithOwner: o.repo ?? "acme/widget" },
    author: { login: o.author ?? "octo", __typename: "User" },
    statusCheckRollup: o.counts
      ? {
          contexts: {
            checkRunCountsByState: o.counts.checkRuns ?? [],
            statusContextCountsByState: o.counts.statuses ?? [],
          },
        }
      : null,
  };
}

/** The item page's extra fields on a node (`prNode` or `issueNode`). */
export function detail(
  node: Raw,
  o: {
    id?: string;
    body?: string;
    comments?: { login: string; body: string; at: string; bot?: boolean }[];
    subscription?: string | null;
    canUpdate?: boolean;
    canSubscribe?: boolean;
    project?: {
      id: string;
      itemId: string;
      title: string;
      url: string;
      canWrite?: boolean;
      option?: string | null;
    };
  } = {},
): Raw {
  return {
    ...node,
    id: o.id ?? `NODE_${node.number}`,
    body: o.body ?? "body",
    viewerCanUpdate: o.canUpdate ?? true,
    viewerCanSubscribe: o.canSubscribe ?? true,
    viewerSubscription: o.subscription === undefined ? "UNSUBSCRIBED" : o.subscription,
    thread: {
      nodes: (o.comments ?? []).map((comment, index) => ({
        author: { login: comment.login, __typename: comment.bot ? "Bot" : "User" },
        body: comment.body,
        createdAt: comment.at,
        url: `https://github.com/acme/widget/issues/${node.number}#issuecomment-${index}`,
      })),
    },
    ...(o.project
      ? {
          projectItems: {
            nodes: [
              {
                id: o.project.itemId,
                project: {
                  id: o.project.id,
                  title: o.project.title,
                  url: o.project.url,
                  viewerCanUpdate: o.project.canWrite ?? true,
                  field: {
                    id: "F_status",
                    options: [
                      { id: "opt_todo", name: "Todo", color: "YELLOW" },
                      { id: "opt_done", name: "Done", color: "GREEN" },
                    ],
                  },
                },
                fieldValueByName: o.project.option
                  ? { optionId: o.project.option, name: "Todo" }
                  : null,
              },
            ],
          },
        }
      : {}),
  };
}

/** A project item as `items.nodes` answers it. */
export function projectEntry(o: { id: string; option?: string | null; content: Raw | null }): Raw {
  return {
    id: o.id,
    updatedAt: "2026-12-01T00:00:00Z",
    fieldValueByName: o.option ? { optionId: o.option } : null,
    content: o.content,
  };
}

export function draftNode(
  o: { title?: string; assignees?: string[]; updatedAt?: string } = {},
): Raw {
  return {
    __typename: "DraftIssue",
    title: o.title ?? "A draft",
    updatedAt: o.updatedAt ?? "2026-12-01T00:00:00Z",
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
  };
}

/** The Status options of a test project, in board order. */
export const STATUS_OPTIONS = [
  { id: "opt_triage", name: "Triage", color: "PINK" },
  { id: "opt_progress", name: "In Progress", color: "ORANGE" },
  { id: "opt_review", name: "Code Review", color: "PURPLE" },
  { id: "opt_done", name: "Done", color: "GREEN" },
];

/** A project of `count` issues in one repository: the first `spread` over the first three columns, the rest Done; item n was updated n seconds in. */
export function syntheticProject(count: number, spread = 12, extra: Raw[] = []) {
  const options = ["opt_triage", "opt_progress", "opt_review"];
  const items = Array.from({ length: count }, (_, index) =>
    projectEntry({
      id: `PVTI_${index}`,
      option: index < spread ? options[index % 3]! : "opt_done",
      content: issueNode({ number: index + 1, repo: "acme-co/acme-web" }),
    }),
  );
  return { id: "PVT_1", title: "Acme v2", options: STATUS_OPTIONS, items: [...items, ...extra] };
}

// ---- dependencies ----

/** Dependencies over a private cache that keeps time with `over.now`; gh counts as signed in. */
/** Plugin storage in memory, for readings kept across a restart: a new `boardDeps` on the same one is a restart. */
export function memoryStorage(): KeptStorage & { values: Map<string, unknown>; writes: string[] } {
  const values = new Map<string, unknown>();
  const writes: string[] = [];
  return {
    values,
    /** The key of every `set`, in order. */
    writes,
    get: async (key) => structuredClone(values.get(key)) as never,
    set: async (key, value) => {
      writes.push(key);
      values.set(key, structuredClone(value));
    },
    remove: async (key) => void values.delete(key),
  };
}

/**
 * `reuse` turns on the reader's answer-then-refresh and `keep` its readings kept in plugin storage, as the
 * plugin runs them (`createBoardRpc`).
 */
export function boardDeps({
  reuse,
  keep,
  ...over
}: Partial<BoardDeps> & { reuse?: { reuseMs: number }; keep?: KeptStorage } = {}): BoardDeps {
  const now = over.now ?? Date.now;
  const cache = createWorkCache({ now, ttlMs: () => 55_000 });
  return {
    ghStatus: async () => "ok",
    now,
    reader: createReader(cache, new Map(), {
      now,
      ...reuse,
      ...(keep ? { keep: { storage: keep, slots: KEPT_SLOTS } } : {}),
    }),
    cache,
    folderRepos: async () => [],
    ...over,
  };
}

// ---- the fake gh ----

export interface BoardGhData {
  login?: string;
  /** Raw search nodes by alias (`assigned`, `authored`, `requested`, `reviewed`, `merged`, `done`). */
  mine?: Record<string, Raw[]>;
  /** By `owner/projects/N` (any case): the project and its raw item nodes in order. */
  projects?: Record<
    string,
    {
      id: string;
      title: string;
      canWrite?: boolean;
      /** No Status field. */
      noStatus?: boolean;
      options?: { id: string; name: string; color?: string }[];
      items: Raw[];
    }
  >;
  /** Raw nodes by lower-case `owner/repo#N`, as `issueOrPullRequest` answers them. */
  items?: Record<string, Raw>;
  /** The token can't read projects: a query asking for them gets INSUFFICIENT_SCOPES. */
  scopeMissing?: boolean;
  /** Every mutation answers with this error type (`INSUFFICIENT_SCOPES`, `FORBIDDEN`, `NOT_FOUND`) or fails with it as text. */
  writeError?: { type?: string; message: string };
  /** Every read fails (HTTP 502). */
  down?: boolean;
  /** Pages of a project take this long (ms). */
  delayMs?: number;
  /** Every page of project ids reads, but the cards by id fail (HTTP 502). */
  cardsDown?: boolean;
  /** What `gh auth token` prints, and the one token the fake GitHub accepts (default `gho_fake`). */
  token?: string;
  /** What `gh auth token` prints instead, when it isn't `token`: a token GitHub refuses. */
  printedToken?: string;
  /** Open and closed pull request nodes by `owner/name` (any case), newest first: the pipeline's repositories. A repository not here is NOT_FOUND. */
  pulls?: Record<string, Raw[]>;
  /** A pipeline call that names any of these repositories fails (HTTP 502). */
  pullsDownFor?: string[];
  /** Avatar URLs by login (any case): `BoardAvatarUrls`. A login not here is NOT_FOUND. Use `BoardGh.avatarUrl`. */
  avatars?: Record<string, string>;
}

export interface BoardGh {
  /** The folder holding the fake `gh`. */
  path: string;
  /** PATH with the fake `gh` first, and the Board's GraphQL pointed at the fake GitHub. */
  env: { PATH: string; [GRAPHQL_URL_ENV]: string };
  set(data: BoardGhData): void;
  /**
   * Every call: its operation name (`BoardMine`, `BoardProject`, `BoardCards`, …, `auth`), its variables, and
   * whether it came over HTTP to the fake GitHub or as a `gh` run.
   */
  calls(): {
    op: string;
    vars: Record<string, string>;
    query: string;
    via: "http" | "gh";
    /** SHA-256 of the `GH_TOKEN` the call ran with (a `gh` run only), never the token. */
    tokenHash?: string;
  }[];
  /** The operations only, in order. */
  ops(): string[];
  /** How many times `gh auth token` ran. */
  tokenReads(): number;
  /**
   * A URL on the fake GitHub answering a tiny PNG (no token needed, as GitHub's avatar CDN). `bytes` pads it to that
   * size; `status` answers that HTTP status with no image instead.
   */
  avatarUrl(login: string, options?: { bytes?: number; status?: number }): string;
  /** How many requests the fake GitHub refused (401): a token it doesn't accept. */
  refusals(): number;
  /** Stop the fake GitHub. */
  stop(): void;
}

const SCRIPT = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
const [dataFile, callsFile, auth] = process.argv.slice(2, 5);
const args = process.argv.slice(5);
const data = JSON.parse(readFileSync(dataFile, "utf8"));
let query = "";
const vars = {};
for (let i = 0; i < args.length; i++) {
  if ((args[i] === "-f" || args[i] === "-F") && args[i + 1]) {
    const eq = args[i + 1].indexOf("=");
    const key = args[i + 1].slice(0, eq), value = args[i + 1].slice(eq + 1);
    if (key === "query") query = value; else vars[key] = value;
    i++;
  }
}
if (args[0] === "auth" && args[1] === "token") {
  appendFileSync(callsFile + ".tokens", "token\n");
  if (auth === "signed-out") { process.stderr.write("no oauth token found for github.com\n"); process.exit(1); }
  process.stdout.write((data.printedToken ?? data.token ?? "gho_fake") + "\n");
  process.exit(0);
}
const op = args[0] === "auth" ? "auth" : (/^(?:query|mutation)\s+(\w+)/.exec(query) ?? [])[1] ?? "other";
const tokenHash = process.env.GH_TOKEN ? new Bun.CryptoHasher("sha256").update(process.env.GH_TOKEN).digest("hex") : undefined;
appendFileSync(callsFile, JSON.stringify({ op, vars, query, via: process.env.BOARD_GH_VIA ?? "gh", tokenHash }) + "\n");
const out = async (body, code = 0) => { await new Promise((done) => process.stdout.write(JSON.stringify(body), done)); process.exit(code); };
const fail = (stderr) => { process.stderr.write(stderr + "\n"); process.exit(1); };
if (op === "auth") { if (auth === "signed-out") fail("You are not logged in to github.com. Run gh auth login"); process.stdout.write("ok\n"); process.exit(0); }
if (data.down) fail("HTTP 502: Bad Gateway");
if (data.scopeMissing && query.includes("projectItems(") ) {
  process.stderr.write("gh: Your token has not been granted the required scopes to execute this query.\n");
  await out({ data: null, errors: [{ type: "INSUFFICIENT_SCOPES", path: ["viewer"], message: "Your token has not been granted the required scopes to execute this query. The 'projectItems' field requires one of the following scopes: ['read:project']." }] }, 1);
}
const login = data.login ?? "octo";
const viewer = { login, id: "U_viewer" };
if (op === "BoardMine" || op === "BoardSuggest") {
  const result = { viewer };
  // The fake search honours user: qualifiers: an item passes when its repository's owner is any of them.
  for (const m of query.matchAll(/(\w+): search\(type: ISSUE, first: \d+, query: ("(?:[^"\\]|\\.)*")/g)) {
    const owners = [...JSON.parse(m[2]).matchAll(/(?:^|\s)user:(\S+)/g)].map((entry) => entry[1].toLowerCase());
    const nodes = data.mine?.[m[1]] ?? [];
    result[m[1]] = { nodes: owners.length === 0 ? nodes : nodes.filter((node) => owners.includes(String(node.repository?.nameWithOwner ?? "").split("/")[0].toLowerCase())) };
  }
  await out({ data: result });
}
if (op === "BoardProject") {
  if (data.delayMs) await new Promise((done) => setTimeout(done, data.delayMs));
  const key = (vars.owner + "/projects/" + vars.number).toLowerCase();
  const found = Object.entries(data.projects ?? {}).find(([name]) => name.toLowerCase() === key)?.[1];
  if (data.scopeMissing || !found) {
    const error = data.scopeMissing
      ? { type: "INSUFFICIENT_SCOPES", path: ["repositoryOwner", "projectV2"], message: "Your token has not been granted the required scopes to execute this query. The 'projectV2' field requires one of the following scopes: ['read:project']." }
      : { type: "NOT_FOUND", path: ["repositoryOwner"], message: "Could not resolve to an Organization with the login of '" + vars.owner + "'." };
    process.stderr.write("gh: " + error.message + "\n");
    await out({ data: { viewer, repositoryOwner: null }, errors: [error] }, 1);
  }
  const offset = Number(vars.cursor ?? 0);
  // A page is ids and Status only; the cards are read by id.
  const nodes = found.items.slice(offset, offset + 100).map((entry) => ({ id: entry.id, fieldValueByName: entry.fieldValueByName }));
  const next = offset + nodes.length;
  await out({ data: { viewer, repositoryOwner: { projectV2: {
    id: found.id, title: found.title, url: "https://github.com/orgs/" + vars.owner + "/projects/" + vars.number,
    viewerCanUpdate: found.canWrite ?? true,
    field: found.noStatus ? null : { id: "F_status", options: found.options ?? [] },
    items: { totalCount: found.items.length, pageInfo: { hasNextPage: next < found.items.length, endCursor: String(next) }, nodes },
  } } } });
}
if (op === "BoardCards") {
  if (data.cardsDown) fail("HTTP 502: Bad Gateway");
  const ids = JSON.parse(/nodes\(ids: (\[[^\]]*\])\)/.exec(query)[1]);
  const entries = Object.values(data.projects ?? {}).flatMap((project) => project.items);
  await out({ data: { nodes: ids.map((id) => { const entry = entries.find((candidate) => candidate.id === id); return entry ? { id, content: entry.content } : null; }) } });
}
// The Sessions board's summaries: aliases 'r0: repository(owner: "o", name: "n") { issueOrPullRequest(number: N) {…} }'.
// A ref not in 'items' is null at its alias with a NOT_FOUND error, as GitHub answers a missing one; the others answer.
if (op === "BoardItems") {
  const result = { viewer };
  const errors = [];
  const re = /(\w+):\s*repository\(\s*owner:\s*("(?:[^"\\]|\\.)*"),\s*name:\s*("(?:[^"\\]|\\.)*")\s*\)\s*\{\s*issueOrPullRequest\(\s*number:\s*(\d+)\s*\)/g;
  for (const m of query.matchAll(re)) {
    const name = JSON.parse(m[3]);
    const node = data.items?.[(JSON.parse(m[2]) + "/" + name + "#" + m[4]).toLowerCase()];
    result[m[1]] = node ? { issueOrPullRequest: node } : null;
    if (!node) errors.push({ type: "NOT_FOUND", path: [m[1]], message: "Could not resolve to a Repository with the name '" + name + "'." });
  }
  await out(errors.length ? { data: result, errors } : { data: result }, errors.length ? 1 : 0);
}
// The pull request pipeline (slice R's fake): 'p0: repository(owner: "o", name: "n") { pullRequests(states: OPEN, first: N) {…} }'
// reads a repository's open PRs, 'p1: search(type: ISSUE, first: N, query: "repo:o/n is:pr is:open author:@me")' the viewer's,
// and a search with no repo: but user: qualifiers (BoardPullRepos) the owners' open PRs. Each alias answers on its own; a
// repository not in 'pulls' is null with NOT_FOUND at its alias, and one in 'pullsDownFor' fails the whole call.
if (op === "BoardPulls" || op === "BoardPullRepos") {
  const pulls = data.pulls ?? {};
  const lower = (value) => String(value ?? "").toLowerCase();
  const named = [...query.matchAll(/repository\(owner: "([^"]*)", name: "([^"]*)"\)|repo:([^ "\\]+)/g)].map((m) => lower(m[3] ?? m[1] + "/" + m[2]));
  if ((data.pullsDownFor ?? []).some((repo) => named.includes(lower(repo)))) fail("HTTP 502: Bad Gateway");
  const open = (node) => (node.state ?? "OPEN") === "OPEN";
  const result = { viewer };
  const errors = [];
  for (const m of query.matchAll(/(\w+): repository\(owner: "([^"]*)", name: "([^"]*)"\) \{ pullRequests\(states: OPEN, first: (\d+)/g)) {
    const found = Object.entries(pulls).find(([name]) => lower(name) === lower(m[2] + "/" + m[3]));
    if (!found) {
      result[m[1]] = null;
      errors.push({ type: "NOT_FOUND", path: [m[1]], message: "Could not resolve to a Repository with the name '" + m[2] + "/" + m[3] + "'." });
      continue;
    }
    const nodes = found[1].filter(open);
    result[m[1]] = { pullRequests: { totalCount: nodes.length, nodes: nodes.slice(0, Number(m[4])) } };
  }
  for (const m of query.matchAll(/(\w+): search\(type: ISSUE, first: (\d+), query: "((?:[^"\\]|\\.)*)"\)/g)) {
    const q = m[3];
    const repo = /repo:([^ ]+)/.exec(q)?.[1];
    const owners = [...q.matchAll(/user:([\w-]+)/g)].map((u) => lower(u[1]));
    const nodes = Object.entries(pulls)
      .filter(([name]) => (!repo || lower(name) === lower(repo)) && (owners.length === 0 || owners.includes(lower(name).split("/")[0])))
      .flatMap(([, list]) => list)
      .filter((node) => open(node) && (!q.includes("author:@me") || lower(node.author?.login) === lower(login)));
    result[m[1]] = { issueCount: nodes.length, nodes: nodes.slice(0, Number(m[2])) };
  }
  if (errors.length) await out({ data: result, errors }, 1);
  await out({ data: result });
}
// Avatar URLs: 'u0: user(login: "x") { avatarUrl(size: 64) }'; a login not in 'avatars' is NOT_FOUND at its alias.
if (op === "BoardAvatarUrls") {
  const result = {};
  const errors = [];
  for (const m of query.matchAll(/(\w+):\s*user\(\s*login:\s*"([^"]+)"\s*\)/g)) {
    const url = Object.entries(data.avatars ?? {}).find(([name]) => name.toLowerCase() === m[2].toLowerCase())?.[1];
    if (url) result[m[1]] = { avatarUrl: url };
    else {
      result[m[1]] = null;
      errors.push({ type: "NOT_FOUND", path: [m[1]], message: "Could not resolve to a User with the login of '" + m[2] + "'." });
    }
  }
  if (errors.length) process.stderr.write("gh: " + errors[0].message + "\n");
  await out(errors.length ? { data: result, errors } : { data: result }, errors.length ? 1 : 0);
}
const refOf = () => (vars.owner + "/" + vars.name + "#" + vars.number).toLowerCase();
if (op === "BoardItem" || op === "BoardNode") {
  const node = data.items?.[refOf()];
  if (!node) {
    const error = { type: "NOT_FOUND", path: ["repository", "issueOrPullRequest"], message: "Could not resolve to an issue or pull request with the number of " + vars.number + "." };
    process.stderr.write("gh: " + error.message + "\n");
    await out({ data: { viewer, repository: { nameWithOwner: vars.owner + "/" + vars.name, issueOrPullRequest: null } }, errors: [error] }, 1);
  }
  await out({ data: { viewer, repository: { nameWithOwner: node.repository?.nameWithOwner ?? vars.owner + "/" + vars.name, issueOrPullRequest: node } } });
}
if (op.startsWith("Board")) {
  if (data.writeError) {
    process.stderr.write("gh: " + data.writeError.message + "\n");
    await out({ data: null, errors: [data.writeError.type ? { type: data.writeError.type, message: data.writeError.message } : { message: data.writeError.message }] }, 1);
  }
  if (op === "BoardStatus") await out({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: vars.itemId } } } });
  if (op === "BoardAssign") await out({ data: { addAssigneesToAssignable: { clientMutationId: null } } });
  if (op === "BoardSubscribe") await out({ data: { updateSubscription: { subscribable: { viewerSubscription: vars.state } } } });
}
fail("fake gh: no answer for " + op);
`;

/** A 1×1 PNG. */
const TINY_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** The fake avatar CDN: a tiny PNG, padded to `?bytes=`, or `?status=` with no image. */
function avatarResponse(url: URL): Response {
  const status = Number(url.searchParams.get("status") ?? 200);
  if (status !== 200) return new Response("", { status });
  const bytes = Number(url.searchParams.get("bytes") ?? 0);
  const body = new Uint8Array(Math.max(TINY_PNG.length, bytes));
  body.set(TINY_PNG);
  return new Response(body, { headers: { "content-type": "image/png" } });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Write an executable `gh` into `dir` that answers the Board's operations from `data`. */
export function installBoardGh(
  dir: string,
  data: BoardGhData,
  options: { auth?: "ok" | "signed-out" } = {},
): BoardGh {
  mkdirSync(dir, { recursive: true });
  const dataFile = join(dir, ".board-gh-data.json");
  const callsFile = join(dir, ".board-gh-calls.jsonl");
  const scriptFile = join(dir, ".board-gh.mjs");
  rmSync(callsFile, { force: true });
  writeFileSync(dataFile, JSON.stringify(data));
  writeFileSync(scriptFile, SCRIPT);
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptFile)} ${shellQuote(dataFile)} ${shellQuote(callsFile)} ${options.auth ?? "ok"} "$@"\n`,
  );
  chmodSync(gh, 0o755);
  const auth = options.auth ?? "ok";
  let refused = 0;
  // The fake GitHub: GraphQL over HTTP, answered by the same script as a `gh api graphql` run would be.
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/avatars/")) return avatarResponse(url);
      const token = (JSON.parse(readFileSync(dataFile, "utf8")) as BoardGhData).token ?? "gho_fake";
      if (request.headers.get("authorization") !== `bearer ${token}`) {
        refused++;
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      const body = (await request.json()) as { query: string; variables?: Record<string, unknown> };
      const args = ["api", "graphql", "-f", `query=${body.query}`];
      for (const [name, value] of Object.entries(body.variables ?? {}))
        args.push(typeof value === "number" ? "-F" : "-f", `${name}=${String(value)}`);
      const run = Bun.spawn([process.execPath, scriptFile, dataFile, callsFile, auth, ...args], {
        env: { ...process.env, BOARD_GH_VIA: "http" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err] = await Promise.all([
        new Response(run.stdout).text(),
        new Response(run.stderr).text(),
        run.exited,
      ]);
      // GitHub answers GraphQL errors as 200 with `errors`; gh printed them and exited 1.
      if (out.trim()) return new Response(out, { headers: { "content-type": "application/json" } });
      const status = /HTTP (\d{3})/.exec(err);
      return new Response(err, { status: status ? Number(status[1]) : 500 });
    },
  });
  const calls = () => {
    try {
      return readFileSync(callsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as ReturnType<BoardGh["calls"]>[number]);
    } catch {
      return [];
    }
  };
  return {
    path: dir,
    env: {
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      [GRAPHQL_URL_ENV]: new URL("/graphql", server.url).href,
    },
    set: (next) => writeFileSync(dataFile, JSON.stringify(next)),
    calls,
    ops: () => calls().map((call) => call.op),
    tokenReads: () => {
      try {
        return readFileSync(callsFile + ".tokens", "utf8")
          .split("\n")
          .filter(Boolean).length;
      } catch {
        return 0;
      }
    },
    avatarUrl: (login, shape = {}) => {
      const url = new URL(`/avatars/${encodeURIComponent(login)}`, server.url);
      if (shape.bytes) url.searchParams.set("bytes", String(shape.bytes));
      if (shape.status) url.searchParams.set("status", String(shape.status));
      return url.href;
    },
    refusals: () => refused,
    stop: () => void server.stop(true),
  };
}
/** A fake gh on PATH and a fake GitHub for one test, and the environment back afterwards. */
export function fakeGhHarness() {
  let dir: string | undefined;
  const saved = { PATH: process.env.PATH, [GRAPHQL_URL_ENV]: process.env[GRAPHQL_URL_ENV] };
  const installed: BoardGh[] = [];
  return {
    async install(
      data: BoardGhData,
      options: { auth?: "ok" | "signed-out" } = {},
    ): Promise<BoardGh> {
      dir ??= await mkdtemp(join(tmpdir(), "board-gh-"));
      const gh = installBoardGh(join(dir, "bin"), data, options);
      installed.push(gh);
      Object.assign(process.env, gh.env);
      // A token read in an earlier test belongs to another fake GitHub.
      resetGhToken();
      return gh;
    },
    async cleanup() {
      for (const [name, value] of Object.entries(saved))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      for (const gh of installed.splice(0)) gh.stop();
      resetGhToken();
      if (dir) await rm(dir, { recursive: true, force: true });
      dir = undefined;
    },
  };
}
