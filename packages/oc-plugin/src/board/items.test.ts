import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { BoardPolicyError } from "./errors";
import { boardDeps, fakeGhHarness, issueNode, memoryStorage, prNode } from "./fixtures";
import { readItems } from "./items";

const harness = fakeGhHarness();
beforeEach(() => clearWorkCache());
afterEach(() => harness.cleanup());

const REPO = "northwind/web";
const ref = (number: number, repo = REPO) => `${repo}#${number}`;
const key = (number: number, repo = REPO) => ref(number, repo).toLowerCase();
const issues = (numbers: number[], repo = REPO) =>
  Object.fromEntries(
    numbers.map((number) => [
      key(number, repo),
      issueNode({ number, repo, title: `Issue ${number}` }),
    ]),
  );
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
/** The refs each BoardItems call asked for, by its aliases. */
const asked = (calls: { op: string; query: string }[]) =>
  calls
    .filter((call) => call.op === "BoardItems")
    .map((call) => [...call.query.matchAll(/issueOrPullRequest\(number: (\d+)\)/g)].length);

function clock(start = Date.UTC(2026, 11, 18, 9)) {
  let at = start;
  return { now: () => at, advance: (ms: number) => void (at += ms) };
}

test("60 refs are read 25 to a call, in three calls, and every one answers", async () => {
  const numbers = range(1, 60);
  const gh = await harness.install({ login: "octo", items: issues(numbers) });
  const answer = await readItems(boardDeps(), { refs: numbers.map((n) => ref(n)) });
  expect(asked(gh.calls()).toSorted((a, b) => a - b)).toEqual([10, 25, 25]);
  expect(answer).toMatchObject({ gh: "ok", login: "octo", stale: false });
  expect(Object.keys(answer.items)).toHaveLength(60);
  expect(answer.items[key(42)]).toMatchObject({ ref: ref(42), kind: "issue", title: "Issue 42" });
});

test("an item GitHub doesn't have is null; a ref the read couldn't reach is absent", async () => {
  const time = clock();
  const deps = boardDeps({ now: time.now });
  const gh = await harness.install({ items: issues([1]) });
  const first = await readItems(deps, { refs: [ref(1), ref(2)] });
  expect(first.items).toEqual({ [key(1)]: expect.objectContaining({ number: 1 }), [key(2)]: null });
  expect(first.stale).toBe(false);

  gh.set({ items: issues([1, 3]), down: true });
  time.advance(1_000);
  const second = await readItems(deps, { refs: [ref(1), ref(2), ref(3)] });
  // #1 and #2 come from their own cache entries; #3's read failed, so it isn't in the answer.
  expect(Object.keys(second.items).toSorted()).toEqual([key(1), key(2)]);
  expect(second.stale).toBe(true);
  expect(second.error).toContain("502");
});

test("each ref is cached on its own: a second call reads only the refs the first didn't", async () => {
  const gh = await harness.install({ items: issues([1, 2, 3]) });
  const deps = boardDeps();
  await readItems(deps, { refs: [ref(1), ref(2)] });
  const answer = await readItems(deps, { refs: [ref(2), ref(3)] });
  expect(asked(gh.calls())).toEqual([2, 1]);
  expect(gh.calls()[1]!.query).toContain("issueOrPullRequest(number: 3)");
  expect(Object.keys(answer.items).toSorted()).toEqual([key(2), key(3)]);
});

test("a 502 after a good read answers the last reading, marked stale", async () => {
  const time = clock();
  const deps = boardDeps({ now: time.now });
  const gh = await harness.install({ items: issues([1, 2]) });
  await readItems(deps, { refs: [ref(1), ref(2)] });
  gh.set({ items: issues([1, 2]), down: true });
  time.advance(60_000);
  const answer = await readItems(deps, { refs: [ref(1), ref(2)] });
  expect(answer.stale).toBe(true);
  expect(answer.error).toContain("502");
  expect(Object.keys(answer.items).toSorted()).toEqual([key(1), key(2)]);
});

test("a failed first read answers no items and the error", async () => {
  await harness.install({ items: issues([1]), down: true });
  const answer = await readItems(boardDeps(), { refs: [ref(1)] });
  expect(answer).toMatchObject({ gh: "ok", items: {}, stale: false });
  expect(answer.error).toContain("502");
});

test("refs are lower-cased, deduped and sorted, so one set has one reading", async () => {
  const gh = await harness.install({ items: issues([5, 7]) });
  const deps = boardDeps();
  await readItems(deps, { refs: [ref(7), "Northwind/Web#5", ref(5)] });
  await readItems(deps, { refs: [ref(5), ref(7)] });
  expect(asked(gh.calls())).toEqual([2]);
});

test("a pull request carries its checks, review and review requests", async () => {
  await harness.install({
    login: "octo",
    items: {
      [key(9)]: prNode({
        number: 9,
        repo: REPO,
        reviewDecision: "REVIEW_REQUIRED",
        requested: [{ login: "mira" }, { slug: "web-team", combinedSlug: "northwind/web-team" }],
        extra: {
          statusCheckRollup: {
            contexts: {
              checkRunCountsByState: [
                { state: "SUCCESS", count: 3 },
                { state: "FAILURE", count: 1 },
              ],
              statusContextCountsByState: [],
            },
          },
        },
      }),
    },
  });
  const answer = await readItems(boardDeps(), { refs: [ref(9)] });
  expect(answer.items[key(9)]).toMatchObject({
    kind: "pr",
    state: "open",
    review: "required",
    requested: ["mira", "northwind/web-team"],
    checks: { passed: 3, total: 4, failing: 1, state: "fail" },
  });
});

test("more than refsMax refs, or a ref that isn't canonical, is refused invalid_input", async () => {
  const gh = await harness.install({ items: {} });
  const refuse = (refs: string[]) =>
    readItems(boardDeps(), { refs }).then(
      () => null,
      (error: unknown) => (error instanceof BoardPolicyError ? error.code : String(error)),
    );
  expect(await refuse(range(1, 101).map((n) => ref(n)))).toBe("invalid_input");
  expect(await refuse(["#12"])).toBe("invalid_input");
  expect(await refuse(["https://github.com/northwind/web/issues/12"])).toBe("invalid_input");
  expect(await refuse([" northwind/web#12"])).toBe("invalid_input");
  expect(gh.calls()).toEqual([]);
});

test("gh not ready, or no refs: an empty answer and no GitHub call", async () => {
  const gh = await harness.install({ items: issues([1]) });
  expect(
    await readItems(boardDeps({ ghStatus: async () => "signed-out" }), { refs: [ref(1)] }),
  ).toMatchObject({ gh: "signed-out", items: {}, login: null });
  expect(await readItems(boardDeps(), { refs: [] })).toMatchObject({ gh: "ok", items: {} });
  expect(gh.calls()).toEqual([]);
});

test("the last answer is kept in plugin storage: after a restart it answers at once, stale, while GitHub is read", async () => {
  const storage = memoryStorage();
  const gh = await harness.install({ items: issues([1, 2]) });
  await readItems(boardDeps({ keep: storage }), { refs: [ref(2), ref(1)] });
  // The reading is kept; the reader also notes that a device asked for the slot (the background refresh's list).
  expect(storage.writes.filter((write) => write.startsWith("board/kept/"))).toEqual([
    "board/kept/v1/board:items:",
  ]);

  // A restart: a new process-wide cache and reader over the same storage, and GitHub down.
  clearWorkCache();
  gh.set({ items: issues([1, 2]), down: true });
  const answer = await readItems(boardDeps({ keep: storage }), { refs: [ref(1), ref(2)] });
  expect(answer.stale).toBe(true);
  expect(Object.keys(answer.items).toSorted()).toEqual([key(1), key(2)]);
});

test("with owners set, refs of other owners aren't read or answered", async () => {
  const gh = await harness.install({ items: { ...issues([1]), ...issues([2], "aurora/app") } });
  const answer = await readItems(
    boardDeps(),
    { refs: [ref(1), ref(2, "aurora/app")] },
    { owners: ["Northwind"] },
  );
  expect(Object.keys(answer.items)).toEqual([key(1)]);
  expect(asked(gh.calls())).toEqual([1]);
  // Unset owners read every ref.
  const all = await readItems(boardDeps(), { refs: [ref(1), ref(2, "aurora/app")] });
  expect(Object.keys(all.items).toSorted()).toEqual([key(2, "aurora/app"), key(1)].toSorted());
});
