import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { improvedPlugin, requests } from "../../test-utils/fixtures";
import { startOpenCode, type OpenCodeService } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { createFixtureRepo, fixtureRoot } from "../work/repo-fixtures";
import { readWork } from "../work/shared";
import {
  closingRef,
  detail,
  draftNode,
  installBoardGh,
  issueNode,
  prNode,
  projectEntry,
  syntheticProject,
  type BoardGh,
  type BoardGhData,
} from "./fixtures";
import type {
  BoardAvatarsResponse,
  BoardFoldersResponse,
  BoardItemResponse,
  BoardItemsResponse,
  BoardMineResponse,
  BoardProjectResponse,
  BoardPullsResponse,
  BoardSourcesResponse,
} from "./shared";

const roots: string[] = [];
const services: OpenCodeService[] = [];
const models: ReturnType<typeof startFakeModel>[] = [];
const ghs: BoardGh[] = [];

afterEach(async () => {
  for (const gh of ghs.splice(0)) gh.stop();
  for (const service of services.splice(0)) await service.stop();
  for (const model of models.splice(0)) await model.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function scratch(prefix: string) {
  const root = await fixtureRoot(prefix);
  roots.push(root);
  return root;
}

async function serviceWith(
  env: Record<string, string>,
  options?: Record<string, string>,
): Promise<OpenCodeService> {
  const model = startFakeModel({ turns: [{ text: "ok" }] });
  models.push(model);
  const service = await startOpenCode({
    config: model.config,
    plugins: [options ? { package: improvedPlugin, options } : improvedPlugin],
    plain: { env },
  });
  services.push(service);
  return service;
}

/** What a refused `board.*` call rejects with. */
async function refused(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { type?: string; data?: { code?: string } };
  }
  throw new Error("expected the call to be refused");
}

const REPO = "acme-co/acme-web";
const MIDNIGHT = Date.UTC(2026, 11, 16, 21, 0, 0);
const onProject = [
  { project: "acme-co/projects/1", status: "Code Review", optionId: "opt_review" },
];

/** My work with every field a row can carry, so the schema is exercised whole. */
const mine = {
  assigned: [
    issueNode({
      number: 691,
      repo: REPO,
      assignees: ["octo"],
      labels: ["ui"],
      comments: 3,
      projects: onProject,
      closedBy: [
        closingRef({
          number: 702,
          repo: REPO,
          review: "REVIEW_REQUIRED",
          counts: {
            checkRuns: [
              { state: "SUCCESS", count: 14 },
              { state: "FAILURE", count: 1 },
            ],
          },
        }),
      ],
    }),
    issueNode({ number: 387, repo: REPO, assignees: ["octo"] }),
  ],
  authored: [
    prNode({
      number: 702,
      repo: REPO,
      author: "octo",
      checks: [{ name: "lint" }, { name: "Vercel – acme-web", conclusion: "FAILURE" }],
      reviewDecision: "REVIEW_REQUIRED",
      mergeState: "BLOCKED",
      requested: [{ login: "sam" }, { slug: "core", combinedSlug: "mailco/core" }],
      threads: [false, true],
      closes: [`${REPO}#691`],
      projects: onProject,
    }),
  ],
  requested: [
    prNode({
      number: 730,
      repo: "mailco/relay",
      author: "sam",
      latestReviews: [{ login: "octo", state: "COMMENTED" }],
    }),
  ],
  reviewed: [
    prNode({
      number: 701,
      repo: REPO,
      author: "sam",
      reviewDecision: "APPROVED",
      latestReviews: [{ login: "octo", state: "APPROVED" }],
    }),
  ],
  merged: [
    prNode({ number: 680, repo: REPO, author: "octo", state: "MERGED", closes: [`${REPO}#675`] }),
  ],
  done: [
    issueNode({
      number: 675,
      repo: REPO,
      state: "CLOSED",
      closedAt: "2026-12-17T08:00:00Z",
      assignees: ["octo"],
      projects: [{ project: "acme-co/projects/1", status: "Done" }],
    }),
  ],
};

const issueDetail = detail(
  issueNode({
    number: 691,
    repo: REPO,
    assignees: ["octo"],
    closedBy: [closingRef({ number: 702, repo: REPO, review: "REVIEW_REQUIRED" })],
    projects: onProject,
  }),
  {
    id: "ISSUE_691",
    body: "Body of the issue",
    comments: [
      { login: "octo", body: "first", at: "2026-12-02T00:00:00Z" },
      { login: "vercel", body: "preview ready", at: "2026-12-02T01:00:00Z", bot: true },
    ],
    subscription: "SUBSCRIBED",
    project: {
      id: "PVT_1",
      itemId: "PVTI_691",
      title: "Acme v2",
      url: "https://github.com/orgs/acme-co/projects/1",
      option: "opt_review",
    },
  },
);
const pullDetail = detail(
  prNode({
    number: 702,
    repo: REPO,
    author: "octo",
    checks: [
      { name: "lint" },
      { name: "Vercel", conclusion: "FAILURE" },
      { name: "e2e", conclusion: null, status: "IN_PROGRESS" },
    ],
    latestReviews: [
      { login: "sam", state: "APPROVED" },
      { login: "copilot", state: "COMMENTED", bot: true },
    ],
    closes: [`${REPO}#691`],
    head: "feat/board",
    changedFiles: 14,
  }),
  { id: "PR_702", body: "Closes #691" },
);

function data(over: Partial<BoardGhData> = {}): BoardGhData {
  const project = syntheticProject(238, 12, [
    projectEntry({
      id: "PVTI_draft",
      option: "opt_triage",
      content: draftNode({ assignees: ["octo"] }),
    }),
    projectEntry({
      id: "PVTI_pr",
      option: "opt_review",
      content: prNode({
        number: 702,
        repo: REPO,
        author: "octo",
        checks: [{ name: "ci" }],
        reviewDecision: "APPROVED",
      }),
    }),
    projectEntry({
      id: "PVTI_none",
      option: null,
      content: issueNode({ number: 900, repo: REPO }),
    }),
  ]);
  return {
    login: "octo",
    mine,
    projects: { "acme-co/projects/1": project },
    items: {
      [`${REPO}#691`.toLowerCase()]: issueDetail,
      [`${REPO}#702`.toLowerCase()]: pullDetail,
    },
    ...over,
  };
}

async function rig(
  prefix: string,
  board: BoardGhData = data(),
  auth: "ok" | "signed-out" = "ok",
  options?: Record<string, string>,
) {
  const root = await scratch(prefix);
  const gh = installBoardGh(join(root, "bin"), board, { auth });
  ghs.push(gh);
  const service = await serviceWith(gh.env, options);
  const folder = join(service.root, "acme");
  await createFixtureRepo(folder, "next", { origin: `https://github.com/${REPO}.git` });
  await createFixtureRepo(folder, "api", { origin: "git@github.com:acme-co/acme-api.git" });
  const session = await service.client.session.create({ location: { directory: folder } });
  const api = requests(service);
  const call = <T>(method: string, input: unknown) => api.rpc(folder, method, input) as Promise<T>;
  const rejects = (method: string, input: Record<string, unknown>) =>
    refused(
      service.client.rpc.call({
        rpcID: "opencode-improved",
        method,
        input: input as never,
        location: { directory: folder },
      }),
    );
  return { gh, service, folder, session, call, rejects };
}

const calls = (gh: BoardGh, op: string) => gh.ops().filter((name) => name === op).length;

test("board.mine groups the viewer's work over the real RPC path, and two calls cost one gh read", async () => {
  const { gh, call } = await rig("board-mine-");
  const first = await call<BoardMineResponse>("board.mine", { since: MIDNIGHT });
  expect(first).toMatchObject({ gh: "ok", login: "octo", stale: false, repos: 2 });
  expect(first.entries.map((entry) => [entry.item.number, entry.group, entry.reason])).toEqual([
    [730, "needs", "review-requested"],
    [702, "needs", "checks-failing"],
    [387, "needs", "assigned"],
    [691, "waiting", "waits-on"],
    [701, "approved", "approved-by-you"],
    [675, "shipped", "done"],
    [680, "shipped", "merged"],
  ]);
  expect(first.entries.find((entry) => entry.item.number === 691)!.waitsOn).toBe(`${REPO}#702`);
  expect(first.entries.find((entry) => entry.item.number === 680)!.parent).toBe(`${REPO}#675`);
  const second = await call<BoardMineResponse>("board.mine", { since: MIDNIGHT });
  expect(second.entries).toEqual(first.entries);
  expect(calls(gh, "BoardMine")).toBe(1);
}, 90_000);

test("board.project reads 241 items as three pages of ids and ten of cards, cuts columns to 50 and expands one from the cache", async () => {
  const { gh, call } = await rig("board-project-");
  const answer = await call<BoardProjectResponse>("board.project", {
    project: "acme-co/projects/1",
  });
  expect(calls(gh, "BoardProject")).toBe(3);
  expect(calls(gh, "BoardCards")).toBe(10);
  expect(answer).toMatchObject({ gh: "ok", scope: "ok", total: 241, truncated: false });
  expect(answer.project).toMatchObject({
    title: "Acme v2",
    owner: "acme-co",
    number: 1,
    statusField: "F_status",
    canWrite: true,
  });
  expect(answer.columns.map((column) => [column.name, column.count])).toEqual([
    ["Triage", 5],
    ["In Progress", 4],
    ["Code Review", 5],
    ["Done", 226],
    ["No Status", 1],
  ]);
  expect(answer.columns.find((column) => column.name === "Triage")!.mine).toBe(1);
  expect(answer.items.some((entry) => entry.item.kind === "draft")).toBe(true);
  const expanded = await call<BoardProjectResponse>("board.project", {
    project: "acme-co/projects/1",
    expand: "opt_done",
  });
  expect(expanded.items.filter((entry) => entry.option === "opt_done")).toHaveLength(226);
  expect(calls(gh, "BoardProject")).toBe(3);
  expect(calls(gh, "BoardCards")).toBe(10);
}, 90_000);

test("board.item reads an issue with the pull request that closes it, and the second call is cached", async () => {
  const { gh, call } = await rig("board-item-");
  const issue = await call<BoardItemResponse>("board.item", { ref: `${REPO}#691` });
  expect(issue.item).toMatchObject({
    id: "ISSUE_691",
    kind: "issue",
    body: "Body of the issue",
    subscription: "subscribed",
  });
  expect(issue.item!.thread.map((comment) => [comment.author, comment.bot])).toEqual([
    ["octo", false],
    ["vercel", true],
  ]);
  expect(issue.item!.projects[0]).toMatchObject({
    title: "Acme v2",
    option: "opt_review",
    canWrite: true,
  });
  expect(issue.item!.pull).toMatchObject({ head: "feat/board", files: 14 });
  expect(issue.item!.pull!.checkRuns.map((run) => run.state)).toEqual(["pass", "fail", "pending"]);
  expect(calls(gh, "BoardItem")).toBe(2);
  await call("board.item", { ref: `${REPO}#691` });
  const pull = await call<BoardItemResponse>("board.item", { ref: `${REPO}#702` });
  expect(pull.item!.kind).toBe("pr");
  expect(calls(gh, "BoardItem")).toBe(2);
  const missing = await call<BoardItemResponse>("board.item", { ref: `${REPO}#9` });
  expect(missing).toMatchObject({ gh: "ok", item: null, error: "Not found or no access" });
}, 90_000);

test("board.folders answers the repositories each folder holds, work tree first", async () => {
  const { call, folder } = await rig("board-folders-");
  const answer = await call<BoardFoldersResponse>("board.folders", {
    folders: [folder, join(folder, "next"), "/nowhere/at/all"],
  });
  expect(answer.gh).toBe("ok");
  expect(answer.repos[folder]).toEqual(["acme-co/acme-api", "acme-co/acme-web"]);
  expect(answer.repos[join(folder, "next")]).toEqual(["acme-co/acme-web"]);
  expect(answer.repos["/nowhere/at/all"]).toEqual([]);
}, 90_000);

test("board.sources: the suggestion until a project is saved, then the saved one; an old revision is stale_rev", async () => {
  const { call, rejects } = await rig("board-sources-");
  const first = await call<BoardSourcesResponse>("board.sources.get", {});
  expect(first).toEqual({
    v: 1,
    rev: 0,
    project: null,
    suggested: "acme-co/projects/1",
    mine: { assigned: true, authored: true, reviews: true },
    repos: null,
  });
  const saved = await call<BoardSourcesResponse>("board.sources.set", {
    sources: {
      project: "acme/projects/4",
      mine: { assigned: true, authored: false, reviews: true },
    },
    rev: 0,
  });
  expect(saved).toEqual({
    v: 1,
    rev: 1,
    project: "acme/projects/4",
    suggested: null,
    mine: { assigned: true, authored: false, reviews: true },
    repos: null,
  });
  expect(await call("board.sources.get", {})).toEqual(saved);
  expect(
    await rejects("board.sources.set", { sources: { project: null, mine: saved.mine }, rev: 0 }),
  ).toMatchObject({
    type: "board.policy",
    data: { code: "stale_rev" },
  });
  // The saved sources are what My work reads: authored is off, so no pull request of yours is searched.
  const answer = await call<BoardMineResponse>("board.mine", { since: MIDNIGHT });
  expect(answer.entries.map((entry) => entry.item.number)).not.toContain(702);
}, 90_000);

test("v2's methods and inputs pass the schemas: items, pulls and avatars answer their shells, and refuse oversized input", async () => {
  const { gh, call, rejects } = await rig("board-v2-");
  expect(await call<BoardItemsResponse>("board.items", { refs: [`${REPO}#691`] })).toMatchObject({
    gh: "ok",
    stale: false,
    items: {},
  });
  const refs = Array.from({ length: 101 }, (_, index) => `${REPO}#${index + 1}`);
  expect(await rejects("board.items", { refs })).toMatchObject({
    type: "board.policy",
    data: { code: "invalid_input" },
  });
  expect(await rejects("board.items", { refs: ["acme-co/acme-web/pull/691"] })).toMatchObject({
    type: "board.policy",
    data: { code: "invalid_input" },
  });
  expect(await call<BoardPullsResponse>("board.pulls", {})).toMatchObject({
    gh: "ok",
    derived: true,
    repos: [],
  });
  // An image over the RPC: the answer passes its output schema, and a bot is neither asked nor answered.
  gh.set(data({ avatars: { mira: gh.avatarUrl("mira") } }));
  const avatars = await call<BoardAvatarsResponse>("board.avatars", {
    logins: ["Mira", "nobody", "dependabot[bot]"],
  });
  expect(avatars).toMatchObject({
    gh: "ok",
    avatars: { mira: { mime: "image/png" }, nobody: null },
  });
  expect(Object.keys(avatars.avatars)).toEqual(["mira", "nobody"]);
  const logins = Array.from({ length: 51 }, (_, index) => `user${index}`);
  expect(await rejects("board.avatars", { logins })).toMatchObject({
    type: "board.policy",
    data: { code: "invalid_input" },
  });
  // A filter is a valid input (slice F answers it); an older app's input still reads.
  const filtered = await call<BoardProjectResponse>("board.project", {
    project: "acme-co/projects/1",
    filter: { text: "checkout", labels: ["bug"], assignees: ["@none"] },
  });
  expect(filtered.gh).toBe("ok");
  // The answer's `facets` and `matched` pass the output schema, and the filter was applied.
  expect(filtered.facets).toEqual({ labels: expect.any(Array), assignees: expect.any(Array) });
  expect(filtered.matched).toBe(filtered.items.length);
  expect(filtered.matched).toBeLessThan(filtered.total);
  // `repos` is a valid sources input, kept and answered.
  const saved = await call<BoardSourcesResponse>("board.sources.set", {
    sources: {
      project: null,
      mine: { assigned: true, authored: true, reviews: true },
      repos: [{ repo: REPO, prs: "all" }],
    },
    rev: 0,
  });
  expect(saved.rev).toBe(1);
  expect(saved.repos).toEqual([{ repo: REPO, prs: "all" }]);
}, 90_000);

test("the writes answer ok, or refuse with GitHub's reason as a code", async () => {
  const { gh, call, rejects } = await rig("board-writes-");
  const status = {
    projectId: "PVT_1",
    itemId: "PVTI_691",
    fieldId: "F_status",
    optionId: "opt_done",
  };
  expect(await call("board.status.set", status)).toEqual({ ok: true });
  expect(await call("board.assign", { ref: `${REPO}#691` })).toEqual({ ok: true });
  expect(await call("board.subscribe", { ref: `${REPO}#691`, on: false })).toEqual({ ok: true });
  expect(gh.ops()).toEqual([
    "BoardStatus",
    "BoardNode",
    "BoardAssign",
    "BoardNode",
    "BoardSubscribe",
  ]);
  gh.set({
    ...data(),
    writeError: { type: "INSUFFICIENT_SCOPES", message: "needs the project scope" },
  });
  expect(await rejects("board.status.set", status)).toMatchObject({
    type: "board.policy",
    data: { code: "scope" },
  });
  gh.set({ ...data(), writeError: { type: "FORBIDDEN", message: "no access" } });
  expect(await rejects("board.assign", { ref: `${REPO}#691` })).toMatchObject({
    data: { code: "forbidden" },
  });
}, 90_000);

test("board.link puts the item in the session's Work record; an unknown session is refused", async () => {
  const { call, rejects, service, session } = await rig("board-link-");
  const link = {
    sessionID: session.id,
    ref: `${REPO}#387`,
    kind: "issue",
    title: "#387 Fix the login",
  };
  expect(await call("board.link", link)).toEqual({ ok: true });
  const record = readWork(await service.client.session.get({ sessionID: session.id }));
  expect(record!.links).toMatchObject([
    { ref: `${REPO}#387`, kind: "issue", title: "#387 Fix the login" },
  ]);
  expect(record!.links[0]).not.toHaveProperty("agent");
  expect(record!.links[0]).not.toHaveProperty("messageID");
  expect(await rejects("board.link", { ...link, sessionID: "ses_missing" })).toMatchObject({
    type: "board.policy",
    data: { code: "session_not_found" },
  });
  expect(await rejects("board.link", { ...link, ref: "not a ref" })).toMatchObject({
    data: { code: "work_invalid" },
  });
}, 90_000);

test("a token without read:project: My work still reads, the Project view says the scope is missing", async () => {
  const { call } = await rig("board-scope-", data({ scopeMissing: true }));
  const answer = await call<BoardMineResponse>("board.mine", { since: MIDNIGHT });
  expect(answer.entries.length).toBeGreaterThan(0);
  expect(answer.error).toBeUndefined();
  expect(
    await call<BoardProjectResponse>("board.project", { project: "acme-co/projects/1" }),
  ).toMatchObject({
    gh: "ok",
    scope: "missing",
    project: null,
    columns: [],
    items: [],
  });
}, 90_000);

test("the settings file's token reads the Board with gh signed out: no gh auth token, no gh auth status, and the token stays out of the answers", async () => {
  const token = "ghp_fake_board_token";
  const root = await scratch("board-env-");
  const file = join(root, ".env");
  await Bun.write(file, `# the Board's settings\nexport BOARD_TOKEN="${token}"\n`);
  const { gh, call } = await rig(
    "board-token-",
    data({ token, printedToken: "gho_not_this" }),
    "signed-out",
    { boardEnvFile: file, boardTokenKey: "BOARD_TOKEN", boardOwnersKey: "BOARD_OWNERS" },
  );
  const read = await call<BoardMineResponse>("board.mine", { since: MIDNIGHT });
  expect(read).toMatchObject({ gh: "ok", login: "octo" });
  expect(read.entries.length).toBeGreaterThan(0);
  const project = await call<BoardProjectResponse>("board.project", {
    project: "acme-co/projects/1",
  });
  expect(project).toMatchObject({ gh: "ok", scope: "ok" });
  const item = await call<BoardItemResponse>("board.item", { ref: `${REPO}#691` });
  expect(item.item).not.toBeNull();
  expect(gh.ops()).not.toContain("auth");
  expect(gh.tokenReads()).toBe(0);
  expect(gh.refusals()).toBe(0);
  expect(JSON.stringify([read, project, item])).not.toContain(token);
}, 90_000);

test("the settings file's owners limit board.mine to their items, and board.sources.get answers them", async () => {
  const root = await scratch("board-owners-");
  const file = join(root, ".env");
  await Bun.write(file, "BOARD_OWNERS=Acme-Co, bad name\n");
  const { call } = await rig("board-owners-rig-", data(), "ok", {
    boardEnvFile: file,
    boardOwnersKey: "BOARD_OWNERS",
  });
  const sources = await call<BoardSourcesResponse>("board.sources.get", {});
  expect(sources).toMatchObject({ owners: ["acme-co"], suggested: "acme-co/projects/1" });
  const read = await call<BoardMineResponse>("board.mine", { since: MIDNIGHT });
  // The fixture's one other owner (a review request in mailco/relay) is gone, and the count with it.
  expect(read.entries.map((entry) => entry.item.number)).not.toContain(730);
  expect(new Set(read.entries.map((entry) => entry.item.repo.split("/")[0]))).toEqual(
    new Set(["acme-co"]),
  );
  expect(read).toMatchObject({ gh: "ok", repos: 1 });
  expect(read.entries.length).toBeGreaterThan(0);
}, 90_000);

test("gh signed out or missing answers its status on every read", async () => {
  const out = await rig("board-out-", data(), "signed-out");
  expect(await out.call<BoardMineResponse>("board.mine", { since: MIDNIGHT })).toMatchObject({
    gh: "signed-out",
    entries: [],
  });
  expect(
    await out.call<BoardProjectResponse>("board.project", { project: "acme-co/projects/1" }),
  ).toMatchObject({ gh: "signed-out", project: null });
  expect(await out.call<BoardItemResponse>("board.item", { ref: `${REPO}#691` })).toMatchObject({
    gh: "signed-out",
    item: null,
  });
  expect(await out.call<BoardFoldersResponse>("board.folders", { folders: [out.folder] })).toEqual({
    gh: "signed-out",
    repos: {},
  });
  expect(out.gh.ops().filter((op) => op !== "auth")).toEqual([]);

  // A PATH with git and bun but no gh.
  const root = await scratch("board-nogh-");
  const bin = join(root, "nogh");
  await mkdir(bin, { recursive: true });
  const git = Bun.which("git");
  if (git) await symlink(git, join(bin, "git"));
  await symlink(process.execPath, join(bin, "bun"));
  const service = await serviceWith({ PATH: bin });
  const folder = join(service.root, "plain");
  await mkdir(folder, { recursive: true });
  const api = requests(service);
  expect(await api.rpc(folder, "board.mine", { since: MIDNIGHT })).toMatchObject({
    gh: "missing",
    entries: [],
  });
}, 90_000);
