import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import { boardDeps, closingRef, detail, fakeGhHarness, issueNode, prNode } from "./fixtures";
import { BOARD } from "./shared";
import { readItem } from "./item";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(() => harness.cleanup());

const REPO = "acme-co/acme-web";
const key = (number: number) => `${REPO}#${number}`.toLowerCase();

const pull = (number = 702) =>
  detail(
    prNode({
      number,
      repo: REPO,
      title: "Add the board",
      reviewDecision: "REVIEW_REQUIRED",
      checks: [
        { name: "lint" },
        { name: "Vercel – acme-web", conclusion: "FAILURE" },
        { name: "e2e", conclusion: null, status: "IN_PROGRESS" },
      ],
      latestReviews: [
        { login: "sam", state: "APPROVED" },
        { login: "copilot", state: "COMMENTED", bot: true },
      ],
      head: "feat/board",
      base: "main",
      changedFiles: 14,
    }),
    {
      id: `PR_${number}`,
      body: "Closes #691",
      comments: [
        { login: "vercel", body: "Deployment failed", at: "2026-12-02T00:00:00Z", bot: true },
      ],
      subscription: "SUBSCRIBED",
    },
  );

test("a pull request: its detail and its own checks, reviews and branches, in one gh call", async () => {
  const gh = await harness.install({ login: "octo", items: { [key(702)]: pull() } });
  const answer = await readItem(boardDeps(), { ref: `${REPO}#702` });
  expect(gh.calls().map((call) => [call.op, call.vars])).toEqual([
    ["BoardItem", { owner: "acme-co", name: "acme-web", number: "702" }],
  ]);
  expect(answer).toMatchObject({ gh: "ok", login: "octo" });
  const item = answer.item!;
  expect(item).toMatchObject({
    id: "PR_702",
    ref: `${REPO}#702`,
    kind: "pr",
    body: "Closes #691",
    bodyClipped: false,
    subscription: "subscribed",
    canSubscribe: true,
    canUpdate: true,
  });
  expect(item.thread).toMatchObject([{ author: "vercel", bot: true, body: "Deployment failed" }]);
  expect(item.pull).toMatchObject({ head: "feat/board", base: "main", files: 14 });
  expect(item.pull!.checkRuns.map((run) => [run.name, run.state])).toEqual([
    ["lint", "pass"],
    ["Vercel – acme-web", "fail"],
    ["e2e", "pending"],
  ]);
  expect(item.pull!.reviews.map((review) => [review.author, review.state, review.bot])).toEqual([
    ["sam", "approved", false],
    ["copilot", "commented", true],
  ]);
  // The pull request's own summary repeats the item, without the page's detail.
  expect(item.pull!.item).toMatchObject({ ref: `${REPO}#702`, kind: "pr", review: "required" });
  expect(item.pull!.item).not.toHaveProperty("body");
  expect(item.pull!.item).not.toHaveProperty("thread");
});

test("an issue also reads the pull request that closes it, in a second call: the first open one", async () => {
  const issue = detail(
    issueNode({
      number: 691,
      repo: REPO,
      closedBy: [
        closingRef({ number: 650, repo: REPO, state: "CLOSED" }),
        closingRef({ number: 702, repo: REPO }),
      ],
    }),
  );
  const gh = await harness.install({
    items: { [key(691)]: issue, [key(702)]: pull(), [key(650)]: pull(650) },
  });
  const answer = await readItem(boardDeps(), { ref: `${REPO}#691` });
  expect(gh.calls().map((call) => call.vars.number)).toEqual(["691", "702"]);
  expect(answer.item!.kind).toBe("issue");
  expect(answer.item!.closedBy!.map((entry) => entry.ref)).toEqual([`${REPO}#650`, `${REPO}#702`]);
  expect(answer.item!.pull).toMatchObject({ head: "feat/board", files: 14 });
  expect(answer.item!.pull!.item.ref).toBe(`${REPO}#702`);
});

test("with no open closing pull request, the newest is shown; none means no pull request part", async () => {
  const closed = (numbers: number[]) =>
    detail(
      issueNode({
        number: 691,
        repo: REPO,
        closedBy: numbers.map((number) => closingRef({ number, repo: REPO, state: "MERGED" })),
      }),
    );
  const gh = await harness.install({
    items: { [key(691)]: closed([650, 655, 640]), [key(655)]: pull(655) },
  });
  const answer = await readItem(boardDeps(), { ref: `${REPO}#691` });
  expect(gh.calls().map((call) => call.vars.number)).toEqual(["691", "655"]);
  expect(answer.item!.pull!.item.number).toBe(655);
  gh.set({ items: { [key(691)]: closed([]) } });
  const alone = await readItem(boardDeps(), { ref: `${REPO}#691` });
  expect(alone.item!.pull).toBeUndefined();
});

test("the closing pull request's read is the pull request's own cached read", async () => {
  const issue = detail(
    issueNode({ number: 691, repo: REPO, closedBy: [closingRef({ number: 702, repo: REPO })] }),
  );
  const gh = await harness.install({ items: { [key(691)]: issue, [key(702)]: pull() } });
  const deps = boardDeps();
  await readItem(deps, { ref: `${REPO}#691` });
  await readItem(deps, { ref: `${REPO}#702` });
  await readItem(deps, { ref: `https://github.com/${REPO}/pull/702` });
  expect(gh.ops()).toEqual(["BoardItem", "BoardItem"]);
});

test("a body over 64 KB is clipped on a character boundary and says so; a comment is clipped far shorter", async () => {
  const body = "é".repeat(40_000);
  const node = detail(prNode({ number: 5, repo: REPO }), {
    body,
    comments: [{ login: "octo", body: "x".repeat(40_000), at: "2026-12-02T00:00:00Z" }],
  });
  await harness.install({ items: { [key(5)]: node } });
  const { item } = await readItem(boardDeps(), { ref: `${REPO}#5` });
  expect(item!.bodyClipped).toBe(true);
  const bytes = new TextEncoder().encode(item!.body).length;
  expect(bytes).toBeLessThanOrEqual(64 * 1024);
  expect(bytes).toBeGreaterThan(64 * 1024 - 2);
  expect(item!.body).not.toContain("\uFFFD");
  expect(item!.thread[0]!.body).toHaveLength(16 * 1024);
});

test("project places come with the Status options and whether you can write", async () => {
  const node = detail(issueNode({ number: 387, repo: REPO }), {
    project: {
      id: "PVT_1",
      itemId: "PVTI_387",
      title: "Acme v2",
      url: "https://github.com/orgs/acme-co/projects/1",
      option: "opt_todo",
    },
  });
  await harness.install({ items: { [key(387)]: node } });
  const { item } = await readItem(boardDeps(), { ref: `${REPO}#387` });
  expect(item!.projects).toMatchObject([
    {
      projectId: "PVT_1",
      itemId: "PVTI_387",
      statusField: "F_status",
      option: "opt_todo",
      canWrite: true,
    },
  ]);
  expect(item!.projects[0]!.options.map((option) => option.name)).toEqual(["Todo", "Done"]);
});

test("an item that isn't there is an answer with no item; a bad ref costs no call", async () => {
  const gh = await harness.install({ items: {} });
  const missing = await readItem(boardDeps(), { ref: `${REPO}#9` });
  expect(missing).toMatchObject({ gh: "ok", item: null, error: "Not found or no access" });
  expect(gh.ops()).toEqual(["BoardItem"]);
  const bad = await readItem(boardDeps(), { ref: "not a ref" });
  expect(bad).toMatchObject({ item: null });
  expect(bad.error).toContain("not a GitHub issue or pull request");
  expect(gh.ops()).toEqual(["BoardItem"]);
});

test("an item reads from the cache for a minute; a failed refresh keeps showing it with the error", async () => {
  const gh = await harness.install({ items: { [key(702)]: pull() } });
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t });
  await readItem(deps, { ref: `${REPO}#702` });
  t += 54_000;
  await readItem(deps, { ref: `${REPO}#702` });
  expect(gh.ops()).toHaveLength(1);
  gh.set({ items: { [key(702)]: pull() }, down: true });
  t += 2_000;
  const stale = await readItem(deps, { ref: `${REPO}#702` });
  expect(gh.ops()).toHaveLength(2);
  expect(stale.item).not.toBeNull();
  expect(stale.error).toContain("502");
});

test("without the project scope the item reads again without the project fields", async () => {
  const gh = await harness.install({ scopeMissing: true, items: { [key(702)]: pull() } });
  const { item, error } = await readItem(boardDeps(), { ref: `${REPO}#702` });
  expect(gh.ops()).toEqual(["BoardItem", "BoardItem"]);
  expect(gh.calls()[1]!.query).not.toContain("projectItems");
  expect(item).not.toBeNull();
  expect(error).toBeUndefined();
});

test("gh not ready answers its status without a call", async () => {
  const gh = await harness.install({ items: { [key(702)]: pull() } });
  expect(
    await readItem(boardDeps({ ghStatus: async () => "missing" }), { ref: `${REPO}#702` }),
  ).toMatchObject({ gh: "missing", item: null });
  expect(gh.ops()).toEqual([]);
});

test("an issue's closing pull request carries its description, clipped on a character boundary; a pull request's own page doesn't", async () => {
  const long = "é".repeat(BOARD.pullBodyMaxBytes);
  const closing = (body: string) =>
    detail(prNode({ number: 702, repo: REPO, title: "Add the board" }), { id: "PR_702", body });
  const issue = detail(
    issueNode({ number: 691, repo: REPO, closedBy: [closingRef({ number: 702, repo: REPO })] }),
  );
  const gh = await harness.install({
    items: { [key(691)]: issue, [key(702)]: closing("Moves the product.\n\nCloses #691") },
  });
  const answer = await readItem(boardDeps(), { ref: `${REPO}#691` });
  expect(answer.item!.pull!.body).toBe("Moves the product.\n\nCloses #691");
  // The pull request's own page has the description as its body, not again on its pull part.
  const own = await readItem(boardDeps(), { ref: `${REPO}#702` });
  expect(own.item!.pull!.body).toBeUndefined();
  clearWorkCache();
  gh.set({ items: { [key(691)]: issue, [key(702)]: closing(long) } });
  const clipped = (await readItem(boardDeps(), { ref: `${REPO}#691` })).item!.pull!.body!;
  expect(new TextEncoder().encode(clipped).length <= BOARD.pullBodyMaxBytes).toBe(true);
  expect(clipped.length).toBe(BOARD.pullBodyMaxBytes / 2);
  expect(clipped.endsWith("é")).toBe(true);
});
