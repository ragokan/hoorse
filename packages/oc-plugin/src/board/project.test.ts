import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Schema } from "effect";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import {
  boardDeps,
  closingRef,
  memoryStorage,
  draftNode,
  fakeGhHarness,
  issueNode,
  prNode,
  projectEntry,
  syntheticProject,
  type BoardGhData,
} from "./fixtures";
import { knownGhStatus } from "./gql";
import { parseProject, projectKey, readProject } from "./project";
import { boardSettings, cleanupBoardSettings } from "./settings-fixture";
import { BOARD } from "./shared";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(async () => {
  await cleanupBoardSettings();
  await harness.cleanup();
});

const PROJECT = "acme-co/projects/1";

/** What plugin storage holds as kept readings (it also holds when each slot was last asked for). */
const keptValues = (storage: ReturnType<typeof memoryStorage>) =>
  [...storage.values.keys()].filter((key) => key.startsWith("board/kept/"));
const keptWrites = (storage: ReturnType<typeof memoryStorage>) =>
  storage.writes.filter((key) => key.startsWith("board/kept/"));

const projectOf = syntheticProject;

const data = (
  project: ReturnType<typeof projectOf>,
  rest: Partial<BoardGhData> = {},
): BoardGhData => ({
  login: "octo",
  projects: { [PROJECT]: project },
  ...rest,
});

/** The item ids each BoardCards call asked for. */
const cardIds = (gh: { calls(): { op: string; query: string }[] }) =>
  gh
    .calls()
    .filter((call) => call.op === "BoardCards")
    .map((call): string[] => JSON.parse(/nodes\(ids: (\[[^\]]*\])\)/.exec(call.query)![1]));

test("a project is ids by cursor, and its cards by id: 238 items are three pages and ten card calls", async () => {
  const gh = await harness.install(data(projectOf(238)));
  const answer = await readProject(boardDeps(), { project: PROJECT });
  expect(
    gh
      .calls()
      .filter((call) => call.op === "BoardProject")
      .map((call) => [call.vars.cursor ?? "", call.vars.owner, call.vars.number]),
  ).toEqual([
    ["", "acme-co", "1"],
    ["100", "acme-co", "1"],
    ["200", "acme-co", "1"],
  ]);
  // The cards are all of the ids once, twenty-five to a call.
  expect(gh.ops().filter((op) => op === "BoardCards")).toHaveLength(10);
  const asked = cardIds(gh);
  expect(asked.map((ids) => ids.length).toSorted((a, b) => b - a)).toEqual([
    ...Array(9).fill(25),
    13,
  ]);
  expect(asked.flat().toSorted()).toEqual(
    Array.from({ length: 238 }, (_, index) => `PVTI_${index}`).toSorted(),
  );
  expect(answer).toMatchObject({
    gh: "ok",
    login: "octo",
    scope: "ok",
    total: 238,
    truncated: false,
    stale: false,
  });
  expect(answer.project).toEqual({
    id: "PVT_1",
    owner: "acme-co",
    number: 1,
    title: "Acme v2",
    url: "https://github.com/orgs/acme-co/projects/1",
    statusField: "F_status",
    canWrite: true,
  });
});

test("columns follow the Status options in order with their counts; each shows its newest 50", async () => {
  await harness.install(data(projectOf(238)));
  const answer = await readProject(boardDeps(), { project: PROJECT });
  expect(answer.columns.map((column) => [column.name, column.color, column.count])).toEqual([
    ["Triage", "PINK", 4],
    ["In Progress", "ORANGE", 4],
    ["Code Review", "PURPLE", 4],
    ["Done", "GREEN", 226],
  ]);
  expect(answer.columns.map((column) => column.option)).toEqual([
    "opt_triage",
    "opt_progress",
    "opt_review",
    "opt_done",
  ]);
  expect(answer.items).toHaveLength(4 + 4 + 4 + BOARD.columnFirst);
  const done = answer.items.filter((entry) => entry.option === "opt_done");
  const numbers = done.map(({ item }) => {
    if (item.kind === "draft") throw new Error("Expected a numbered card");
    return item.number;
  });
  // The newest are the highest numbers (item n was updated n seconds in), newest first.
  expect(numbers[0]).toBe(238);
  expect(numbers).toEqual([...numbers].sort((a, b) => b - a));
  expect(numbers).toHaveLength(50);
});

test("expand returns one column whole from the cache, without another gh call", async () => {
  const gh = await harness.install(data(projectOf(238)));
  const deps = boardDeps();
  await readProject(deps, { project: PROJECT });
  const expanded = await readProject(deps, { project: PROJECT, expand: "opt_done" });
  expect(gh.ops()).toHaveLength(13);
  expect(expanded.items.filter((entry) => entry.option === "opt_done")).toHaveLength(226);
  expect(expanded.items).toHaveLength(12 + 226);
  // The other columns are still cut.
  const again = await readProject(deps, { project: PROJECT, expand: "opt_triage" });
  expect(again.items.filter((entry) => entry.option === "opt_done")).toHaveLength(50);
  expect(gh.ops()).toHaveLength(13);
});

test("a project reads up to 1000 items and says it was cut", async () => {
  const gh = await harness.install(data(projectOf(1050)));
  const answer = await readProject(boardDeps(), { project: PROJECT });
  // Ten pages of ids, then the cards of those thousand and no more.
  expect(gh.ops().filter((op) => op === "BoardProject")).toHaveLength(10);
  expect(cardIds(gh).flat()).toHaveLength(BOARD.projectMaxItems);
  expect(answer.truncated).toBe(true);
  expect(answer.total).toBe(1050);
  expect(answer.columns.reduce((sum, column) => sum + column.count, 0)).toBe(BOARD.projectMaxItems);
});

test("exactly 1000 items is not truncated", async () => {
  await harness.install(data(projectOf(1000)));
  const answer = await readProject(boardDeps(), { project: PROJECT });
  expect(answer.truncated).toBe(false);
  expect(answer.columns.reduce((sum, column) => sum + column.count, 0)).toBe(1000);
});

test("items with no Status, or an option the field no longer has, are one No Status column, last", async () => {
  await harness.install(
    data(
      projectOf(3, 0, [
        projectEntry({ id: "PVTI_a", option: null, content: issueNode({ number: 50 }) }),
        projectEntry({ id: "PVTI_b", option: "opt_deleted", content: issueNode({ number: 51 }) }),
      ]),
    ),
  );
  const deps = boardDeps();
  const answer = await readProject(deps, { project: PROJECT });
  expect(answer.columns.map((column) => [column.name, column.option, column.count])).toEqual([
    ["Triage", "opt_triage", 0],
    ["In Progress", "opt_progress", 0],
    ["Code Review", "opt_review", 0],
    ["Done", "opt_done", 3],
    ["No Status", null, 2],
  ]);
  // "" names the No Status column for expand.
  const none = await readProject(deps, { project: PROJECT, expand: "" });
  expect(
    none.items.filter((entry) => entry.option === null || entry.option === "opt_deleted"),
  ).toHaveLength(2);
});

test("a project with no Status field is one No Status column", async () => {
  const project = { ...projectOf(3), noStatus: true };
  await harness.install(data(project));
  const answer = await readProject(boardDeps(), { project: PROJECT });
  expect(answer.project!.statusField).toBeNull();
  expect(answer.columns).toEqual([
    { option: null, name: "No Status", count: 3, mine: 0, unassigned: 3 },
  ]);
});

test("mine counts: assigned to you, or your pull request when it has no assignee; drafts by assignee", async () => {
  const entries = [
    projectEntry({
      id: "1",
      option: "opt_review",
      content: issueNode({ number: 1, assignees: ["octo"] }),
    }),
    projectEntry({
      id: "2",
      option: "opt_review",
      content: issueNode({ number: 2, assignees: ["sam"] }),
    }),
    projectEntry({ id: "3", option: "opt_review", content: prNode({ number: 3, author: "octo" }) }),
    projectEntry({
      id: "4",
      option: "opt_review",
      content: prNode({ number: 4, author: "octo", assignees: ["sam"] }),
    }),
    projectEntry({ id: "5", option: "opt_review", content: prNode({ number: 5, author: "sam" }) }),
    projectEntry({ id: "6", option: "opt_review", content: draftNode({ assignees: ["Octo"] }) }),
    projectEntry({ id: "7", option: "opt_review", content: draftNode() }),
    projectEntry({
      id: "8",
      option: "opt_review",
      content: issueNode({ number: 8, author: "octo" }),
    }),
  ];
  await harness.install(data({ ...projectOf(0), items: entries }));
  const answer = await readProject(boardDeps(), { project: PROJECT });
  const review = answer.columns.find((column) => column.option === "opt_review")!;
  expect(review).toMatchObject({ count: 8, mine: 3, unassigned: 4 });
  expect(answer.items.filter((entry) => entry.item.kind === "draft")).toHaveLength(2);
});

test("a token without read:project says so and keeps the rest working; it isn't read again within the minute", async () => {
  const gh = await harness.install(data(projectOf(5), { scopeMissing: true }));
  const deps = boardDeps();
  const answer = await readProject(deps, { project: PROJECT });
  expect(answer).toMatchObject({
    gh: "ok",
    scope: "missing",
    project: null,
    columns: [],
    items: [],
    total: 0,
    truncated: false,
  });
  expect(answer.error).toBeUndefined();
  await readProject(deps, { project: PROJECT });
  expect(gh.ops()).toEqual(["BoardProject"]);
});

test("a project that isn't there, or isn't visible, is not found", async () => {
  await harness.install({ login: "octo", projects: {} });
  const answer = await readProject(boardDeps(), { project: "nobody/projects/9" });
  expect(answer).toMatchObject({
    gh: "ok",
    scope: "ok",
    project: null,
    columns: [],
    items: [],
    error: "Not found or no access",
  });
});

test("anything that isn't owner/projects/N is refused without a gh call", async () => {
  const gh = await harness.install(data(projectOf(1)));
  for (const bad of [
    "",
    "acme-co/1",
    "acme-co/projects/0",
    "acme-co/projects/x",
    "https://github.com/orgs/a/projects/1",
  ]) {
    const answer = await readProject(boardDeps(), { project: bad });
    expect(answer.project).toBeNull();
    expect(answer.error).toContain("not a GitHub project");
  }
  expect(gh.ops()).toEqual([]);
  expect(parseProject(" Acme-Co/projects/12 ")).toEqual({ owner: "Acme-Co", number: 12 });
});

test("project reads are cached under the project's name in any case; a failed refresh serves the last read, stale", async () => {
  const gh = await harness.install(data(projectOf(5)));
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t });
  const first = await readProject(deps, { project: PROJECT });
  await readProject(deps, { project: PROJECT.toUpperCase() });
  expect(gh.ops()).toEqual(["BoardProject", "BoardCards"]);
  gh.set({ ...data(projectOf(5)), down: true });
  t += 56_000;
  const stale = await readProject(deps, { project: PROJECT });
  expect(stale).toMatchObject({ stale: true, total: 5, fetched: first.fetched });
  expect(stale.error).toContain("502");
  expect(stale.columns).toEqual(first.columns);
});

test("a card whose counts hold a cancelled run reads the names, so a replaced run doesn't count as failing", async () => {
  const run = (conclusion: string, startedAt: string) => ({
    __typename: "CheckRun",
    name: "test",
    status: "COMPLETED",
    conclusion,
    startedAt,
    checkSuite: { workflowRun: { event: "pull_request", workflow: { name: "CI" } } },
  });
  const card = (number: number, id: string, state: string) =>
    projectEntry({
      id: `PVTI_${number}`,
      content: prNode({
        number,
        extra: {
          id,
          statusCheckRollup: {
            contexts: {
              checkRunCountsByState: [
                { state: "SUCCESS", count: 1 },
                { state, count: 1 },
              ],
              statusContextCountsByState: [],
            },
          },
        },
      }),
    });
  const gh = await harness.install(
    data(
      { ...projectOf(0), items: [card(1, "PR_1", "CANCELLED"), card(2, "PR_2", "FAILURE")] },
      {
        checks: {
          PR_1: [run("CANCELLED", "2026-12-20T10:00:00Z"), run("SUCCESS", "2026-12-20T10:05:00Z")],
        },
      },
    ),
  );
  const answer = await readProject(boardDeps(), { project: PROJECT });
  expect(
    answer.items
      .map((entry) => entry.item)
      .flatMap((item) => (item.kind === "pr" ? [[item.number, item.checks]] : []))
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  ).toEqual([
    [1, { passed: 1, total: 1, state: "pass" }],
    // A genuinely failed run stays as counted, and costs no second read.
    [2, { passed: 1, total: 2, state: "fail", failing: 1 }],
  ]);
  expect(gh.ops()).toEqual(["BoardProject", "BoardCards", "MoreChecks"]);
});

test("gh missing or signed out answers its status without a call", async () => {
  const gh = await harness.install(data(projectOf(1)));
  const answer = await readProject(boardDeps({ ghStatus: async () => "signed-out" }), {
    project: PROJECT,
  });
  expect(answer).toMatchObject({ gh: "signed-out", project: null, columns: [] });
  expect(gh.ops()).toEqual([]);
});

test("a card read that fails fails the read: nothing before a first read, the last reading, stale, after", async () => {
  const gh = await harness.install(data(projectOf(5), { cardsDown: true }));
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t });
  const failed = await readProject(deps, { project: PROJECT });
  expect(failed).toMatchObject({ gh: "ok", project: null, columns: [], items: [], total: 0 });
  expect(failed.error).toContain("502");
  gh.set(data(projectOf(5)));
  t += 16_000;
  const read = await readProject(deps, { project: PROJECT });
  expect(read).toMatchObject({ stale: false, total: 5 });
  gh.set(data(projectOf(5), { cardsDown: true }));
  t += 56_000;
  const stale = await readProject(deps, { project: PROJECT });
  expect(stale).toMatchObject({ stale: true, total: 5 });
  expect(stale.error).toContain("502");
});

test("an item with no content to show is counted in the total and left off the board", async () => {
  await harness.install(
    data(projectOf(2, 0, [projectEntry({ id: "PVTI_gone", option: "opt_done", content: null })])),
  );
  const answer = await readProject(boardDeps(), { project: PROJECT });
  expect(answer.total).toBe(3);
  expect(answer.columns.find((column) => column.option === "opt_done")!.count).toBe(2);
});

test("a page's cards are asked for as soon as its ids arrive, before the next pages", async () => {
  const gh = await harness.install(data(projectOf(238)));
  await readProject(boardDeps(), { project: PROJECT });
  const ops = gh.ops();
  // The first page's cards start beside the second page, so they are asked for before the third.
  const third = ops
    .map((op, index) => [op, index] as const)
    .filter(([op]) => op === "BoardProject")[2][1];
  expect(ops.indexOf("BoardCards")).toBeLessThan(third);
  expect(cardIds(gh).flat().toSorted()).toEqual(
    Array.from({ length: 238 }, (_, index) => `PVTI_${index}`).toSorted(),
  );
});

const REUSE = { reuseMs: BOARD.pollMs };

/** Read until `done` holds: a refresh behind an answer lands on its own. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let tries = 0; ; tries++) {
    const value = await read();
    if (done(value) || tries > 200) return value;
    await Bun.sleep(10);
  }
}

test("past its minute, a reading is answered at once while a new read runs behind it; the next read gets the new one", async () => {
  const gh = await harness.install(data(projectOf(5)));
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: REUSE });
  const first = await readProject(deps, { project: PROJECT });
  expect(gh.ops()).toEqual(["BoardProject", "BoardCards"]);
  gh.set(data(projectOf(6)));
  t += BOARD.pollMs;
  const second = await readProject(deps, { project: PROJECT });
  // The last reading as it was: five items, read when it was read, not stale.
  expect(second).toMatchObject({ stale: false, total: 5, fetched: first.fetched });
  const third = await until(
    () => readProject(deps, { project: PROJECT }),
    (answer) => answer.total === 6,
  );
  expect(third).toMatchObject({ stale: false, total: 6, fetched: t });
  expect(gh.ops()).toEqual(["BoardProject", "BoardCards", "BoardProject", "BoardCards"]);
});

test("a reading more than a poll past its minute is read again before the answer", async () => {
  const gh = await harness.install(data(projectOf(5)));
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: REUSE });
  await readProject(deps, { project: PROJECT });
  gh.set(data(projectOf(6)));
  t += BOARD.cacheMs + BOARD.pollMs;
  expect(await readProject(deps, { project: PROJECT })).toMatchObject({ total: 6, fetched: t });
});

test("a failed refresh behind an answer shows on the next read, stale with the error", async () => {
  const gh = await harness.install(data(projectOf(5)));
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: REUSE });
  const first = await readProject(deps, { project: PROJECT });
  gh.set({ ...data(projectOf(5)), down: true });
  t += BOARD.pollMs;
  expect(await readProject(deps, { project: PROJECT })).toMatchObject({ stale: false });
  const stale = await until(
    () => readProject(deps, { project: PROJECT }),
    (answer) => answer.stale,
  );
  expect(stale).toMatchObject({ stale: true, total: 5, fetched: first.fetched });
  expect(stale.error).toContain("502");
});

test("gh's status, once known, answers at once while it is checked again behind it", async () => {
  let calls = 0;
  let release: (status: "ok" | "signed-out") => void = () => {};
  const check = () => {
    calls++;
    return new Promise<"ok" | "signed-out">((resolve) => (release = resolve));
  };
  const status = knownGhStatus(check);
  const first = status();
  release("ok");
  expect(await first).toBe("ok");
  // Known: the next call answers without waiting on the check it starts.
  expect(await status()).toBe("ok");
  expect(calls).toBe(2);
  release("signed-out");
  await Bun.sleep(0);
  expect(await status()).toBe("signed-out");
});

// ---- readings kept across a restart ----

test("after a restart the kept reading answers at once, stale, while GitHub is read behind it", async () => {
  const gh = await harness.install(data(projectOf(5)));
  const storage = memoryStorage();
  let t = 1_000_000;
  const first = await readProject(boardDeps({ now: () => t, reuse: REUSE, keep: storage }), {
    project: PROJECT,
  });
  await Bun.sleep(0);
  gh.set(data(projectOf(6)));
  t += 3_600_000;
  // A new process: an empty cache over the same plugin storage.
  const restarted = boardDeps({ now: () => t, reuse: REUSE, keep: storage });
  const kept = await readProject(restarted, { project: PROJECT });
  expect(kept).toMatchObject({ stale: true, total: 5, fetched: first.fetched });
  expect(kept.columns).toEqual(first.columns);
  const fresh = await until(
    () => readProject(restarted, { project: PROJECT }),
    (answer) => !answer.stale,
  );
  expect(fresh).toMatchObject({ stale: false, total: 6, fetched: t });
  expect(gh.ops().filter((op) => op === "BoardProject")).toHaveLength(2);
});

test("a kept reading of another project, or a day old, is not shown: the read waits for GitHub", async () => {
  await harness.install(
    data(projectOf(5), {
      projects: { [PROJECT]: projectOf(5), "acme-co/projects/2": projectOf(2) },
    }),
  );
  const storage = memoryStorage();
  let t = 1_000_000;
  await readProject(boardDeps({ now: () => t, keep: storage }), { project: PROJECT });
  await Bun.sleep(0);
  const other = await readProject(boardDeps({ now: () => t, keep: storage }), {
    project: "acme-co/projects/2",
  });
  expect(other).toMatchObject({ stale: false, total: 2 });
  await readProject(boardDeps({ now: () => t, keep: storage }), { project: PROJECT });
  await Bun.sleep(0);
  t += 86_400_000;
  const late = await readProject(boardDeps({ now: () => t, keep: storage }), { project: PROJECT });
  expect(late).toMatchObject({ stale: false, fetched: t });
});

test("a write forgets the kept reading with the cached one, so the read after it waits for GitHub", async () => {
  const gh = await harness.install(data(projectOf(5)));
  const storage = memoryStorage();
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: REUSE, keep: storage });
  await readProject(deps, { project: PROJECT });
  await Bun.sleep(0);
  expect(keptValues(storage)).toHaveLength(1);
  gh.set(data(projectOf(6)));
  deps.reader.forget(projectKey(PROJECT));
  await Bun.sleep(0);
  expect(keptValues(storage)).toHaveLength(0);
  t += 1_000;
  expect(await readProject(deps, { project: PROJECT })).toMatchObject({ stale: false, total: 6 });
  // After a restart the kept reading is the one read after the write, not the one before it.
  await Bun.sleep(0);
  const restarted = boardDeps({ now: () => t, keep: storage });
  expect(await readProject(restarted, { project: PROJECT })).toMatchObject({
    stale: true,
    total: 6,
  });
});

test("a damaged kept reading is read past", async () => {
  await harness.install(data(projectOf(5)));
  const damaged: Schema.Json[] = [
    { v: 1, key: projectKey(PROJECT), at: 1_000_000, value: { kind: "ok" } },
    { v: 1, key: projectKey(PROJECT), at: 1_000_000 },
    "junk",
  ];
  for (const value of damaged) {
    const storage = memoryStorage();
    await storage.set("board/kept/v1/board:project:", value);
    const answer = await readProject(boardDeps({ now: () => 1_000_000, keep: storage }), {
      project: PROJECT,
    });
    expect(answer).toMatchObject({ stale: false, total: 5 });
  }
});

test("a gh status known before a restart answers at once after it, and is checked again behind the answer", async () => {
  const storage = memoryStorage();
  await knownGhStatus(async () => "ok", storage)();
  await Bun.sleep(0);
  let release: (status: "ok" | "signed-out") => void = () => {};
  const restarted = knownGhStatus(
    () => new Promise<"ok" | "signed-out">((resolve) => (release = resolve)),
    storage,
  );
  const first = await Promise.race([restarted(), Bun.sleep(200).then(() => "waited")]);
  expect(first).toBe("ok");
  release("signed-out");
  await Bun.sleep(0);
  expect(await restarted()).toBe("signed-out");
  // Nothing kept, or a status that isn't "ok": the first call waits for the check.
  const fresh = knownGhStatus(async () => "missing", memoryStorage());
  expect(await fresh()).toBe("missing");
  await Bun.sleep(0);
  expect(await knownGhStatus(async () => "ok", storage)()).toBe("ok");
});

// 71 reads, each starting the fake gh: 3.5 s alone, 8 s at load 70, past Bun's 5 s. A test that times out leaves its
// loop running, and its reads reach the fake gh of the next test, whose count of reads they spoil.
test("a kept reading is written again only when it changed, or an hour after it was last written", async () => {
  const gh = await harness.install(data(projectOf(5)));
  const storage = memoryStorage();
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: REUSE, keep: storage });
  const poll = async () => {
    t += BOARD.pollMs;
    const before = await readProject(deps, { project: PROJECT });
    // The refresh behind the answer lands: a read that isn't the one before it.
    await until(
      () => readProject(deps, { project: PROJECT }),
      (answer) => answer.fetched !== before.fetched,
    );
    await Bun.sleep(0);
  };
  await readProject(deps, { project: PROJECT });
  await Bun.sleep(0);
  expect(keptWrites(storage)).toHaveLength(1);
  // Ten polls of the same project: read ten times, written none.
  for (let minute = 0; minute < 10; minute++) await poll();
  expect(gh.ops().filter((op) => op === "BoardProject")).toHaveLength(11);
  expect(keptWrites(storage)).toHaveLength(1);
  // A change is written at once.
  gh.set(data(projectOf(6)));
  await poll();
  expect(keptWrites(storage)).toHaveLength(2);
  // Unchanged for an hour: written again, so its age stays within the day it may be shown.
  for (let minute = 0; minute < 60; minute++) await poll();
  expect(keptWrites(storage)).toHaveLength(3);
}, 60_000);

// ---- only the listed owners' items ----

const OWNED = "northwind/projects/1";
const mixed = () => ({
  login: "octo",
  projects: {
    [OWNED]: projectOf(0, 0, [
      projectEntry({
        id: "PVTI_n1",
        option: "opt_progress",
        content: issueNode({ number: 1, repo: "northwind/web" }),
      }),
      projectEntry({
        id: "PVTI_h1",
        option: "opt_progress",
        content: issueNode({ number: 2, repo: "harbor/api" }),
      }),
      projectEntry({
        id: "PVTI_h2",
        option: "opt_review",
        content: prNode({ number: 3, repo: "harbor/api", author: "octo" }),
      }),
      projectEntry({
        id: "PVTI_d1",
        option: "opt_progress",
        content: draftNode({ assignees: ["octo"] }),
      }),
    ]),
  },
});
const refs = (answer: Awaited<ReturnType<typeof readProject>>) =>
  answer.items.map((entry) => ("ref" in entry.item ? entry.item.ref : "draft"));
const counts = (answer: Awaited<ReturnType<typeof readProject>>) =>
  answer.columns.map((column) => [column.option, column.count]);

test("with owners set a project drops the cards of other owners and keeps its drafts; the counts follow what is kept", async () => {
  await harness.install(mixed());
  const all = await readProject(boardDeps(), { project: OWNED });
  expect(refs(all).toSorted()).toEqual([
    "draft",
    "harbor/api#2",
    "harbor/api#3",
    "northwind/web#1",
  ]);
  expect(all.total).toBe(4);
  await boardSettings("BOARD_OWNERS=northwind\n");
  const limited = await readProject(boardDeps(), { project: OWNED });
  expect(refs(limited).toSorted()).toEqual(["draft", "northwind/web#1"]);
  expect(counts(limited)).toEqual([
    ["opt_triage", 0],
    ["opt_progress", 2],
    ["opt_review", 0],
    ["opt_done", 0],
  ]);
  expect(limited.columns.map((column) => column.mine)).toEqual([0, 1, 0, 0]);
  // The project's own total is GitHub's less what was dropped.
  expect(limited.total).toBe(2);
});

test("a project of an owner that isn't listed reads as unset: no call, and a reason", async () => {
  const gh = await harness.install({
    ...mixed(),
    projects: { "harbor/projects/2": projectOf(3) },
  });
  await boardSettings("BOARD_OWNERS=northwind\n");
  const answer = await readProject(boardDeps(), { project: "harbor/projects/2" });
  expect(answer).toMatchObject({
    gh: "ok",
    project: null,
    columns: [],
    items: [],
    error: "Not in the Board's owners",
  });
  expect(gh.ops()).toEqual([]);
});

test("the owners are part of the project's key: a file change reads it again under the new list", async () => {
  const gh = await harness.install(mixed());
  const settings = await boardSettings("BOARD_OWNERS=northwind\n");
  const deps = boardDeps({ now: () => settings.clock.t });
  expect(refs(await readProject(deps, { project: OWNED })).toSorted()).toEqual([
    "draft",
    "northwind/web#1",
  ]);
  await readProject(deps, { project: OWNED });
  expect(gh.ops().filter((op) => op === "BoardProject")).toHaveLength(1);
  await settings.change("");
  expect(refs(await readProject(deps, { project: OWNED }))).toHaveLength(4);
  expect(gh.ops().filter((op) => op === "BoardProject")).toHaveLength(2);
  // Unset is v1's key exactly.
  expect(projectKey(OWNED)).toBe("board:project:northwind/projects/1");
  expect(projectKey(OWNED, [])).toBe(projectKey(OWNED));
  expect(projectKey(OWNED, ["northwind"])).not.toBe(projectKey(OWNED, ["harbor"]));
});

// ---- pull requests inside their issues' cards ----

const NESTED = "northwind/projects/2";

/** Issue #10 in progress, closed by #11 (a card in Code Review) and #16 (on no board); #12 and #13 stand alone; #14 is done by #15. */
function nestedProject() {
  const web = "northwind/web";
  const entries = [
    projectEntry({
      id: "i10",
      option: "opt_progress",
      content: issueNode({
        number: 10,
        repo: web,
        title: "Totals round twice",
        assignees: ["sam"],
        labels: ["bug"],
        closedBy: [
          closingRef({ number: 11, repo: web, title: "Round once", additions: 40, deletions: 7 }),
          closingRef({ number: 16, repo: web, title: "Round in the API", author: "sam" }),
        ],
      }),
    }),
    projectEntry({
      id: "p11",
      option: "opt_review",
      content: prNode({
        number: 11,
        repo: web,
        title: "Round once",
        labels: ["frontend"],
        closes: [`${web}#10`],
      }),
    }),
    projectEntry({
      id: "p12",
      option: "opt_review",
      content: prNode({ number: 12, repo: web, title: "Refund flow" }),
    }),
    projectEntry({
      id: "p13",
      option: "opt_progress",
      content: prNode({ number: 13, repo: web, title: "Fix a page", closes: [`${web}#99`] }),
    }),
    projectEntry({
      id: "i14",
      option: "opt_done",
      content: issueNode({
        number: 14,
        repo: web,
        state: "CLOSED",
        assignees: ["octo"],
        closedBy: [closingRef({ number: 15, repo: web, state: "MERGED" })],
      }),
    }),
    projectEntry({
      id: "p15",
      option: "opt_done",
      content: prNode({ number: 15, repo: web, state: "MERGED", closes: [`${web}#14`] }),
    }),
  ];
  return { login: "octo", projects: { [NESTED]: { ...projectOf(0), items: entries } } };
}

test("a pull request that closes an issue on the board is in that issue's card, not its own; counts, mine and facets count cards", async () => {
  await harness.install(nestedProject());
  const answer = await readProject(boardDeps(), { project: NESTED });
  // #11 and #15 close issues on the board; #13 closes one that isn't, so it stays a card.
  expect(answer.items.map((entry) => entry.id).toSorted()).toEqual(["i10", "i14", "p12", "p13"]);
  expect(answer.columns.map((column) => [column.name, column.count, column.mine])).toEqual([
    ["Triage", 0, 0],
    ["In Progress", 2, 1],
    ["Code Review", 1, 1],
    ["Done", 1, 1],
  ]);
  expect(answer.facets!.labels.map((label) => label.value)).toEqual(["bug"]);
  // The issue carries its pull requests, each with what its row shows.
  const issue = answer.items.find((entry) => entry.id === "i10")!.item;
  if (issue.kind === "draft") throw new Error("Expected an issue");
  expect(issue.closedBy).toEqual([
    {
      ref: "northwind/web#11",
      state: "open",
      author: "octo",
      title: "Round once",
      added: 40,
      removed: 7,
    },
    {
      ref: "northwind/web#16",
      state: "open",
      author: "sam",
      title: "Round in the API",
      added: 10,
      removed: 2,
    },
  ]);
  // A filter works on the issue: its pull request's words and labels don't bring it back, the issue's do.
  const byPull = await readProject(boardDeps(), {
    project: NESTED,
    filter: { text: "round once" },
  });
  expect(byPull.items.map((entry) => entry.id)).toEqual([]);
  const byIssue = await readProject(boardDeps(), { project: NESTED, filter: { labels: ["bug"] } });
  expect(byIssue.items.map((entry) => entry.id)).toEqual(["i10"]);
  expect(byIssue.matched).toBe(1);
});
// ---- search and the Label/Assignee filters (PLAN-v2 §1.5) ----

const FILTERED = "northwind/projects/1";

/** A small project: three open columns' items, a draft, and sixty Done issues carrying "perf". */
function filterable() {
  const entries = [
    projectEntry({
      id: "a",
      option: "opt_review",
      content: issueNode({
        number: 1,
        repo: "northwind/web",
        title: "Checkout totals round twice",
        author: "mira",
        assignees: ["octo"],
        labels: ["bug", "checkout"],
      }),
    }),
    projectEntry({
      id: "b",
      option: "opt_progress",
      content: prNode({
        number: 2,
        repo: "northwind/web",
        title: "Refund flow",
        author: "octo",
        labels: ["feature"],
      }),
    }),
    projectEntry({
      id: "c",
      option: "opt_triage",
      content: issueNode({
        number: 3,
        repo: "northwind/api",
        title: "Checkout redesign",
        author: "lena",
        assignees: ["sam"],
        labels: ["Bug"],
      }),
    }),
    projectEntry({
      id: "d",
      option: "opt_done",
      content: draftNode({ title: "Plan the checkout launch", assignees: [] }),
    }),
    projectEntry({
      id: "e",
      option: "opt_done",
      content: issueNode({ number: 5, repo: "northwind/web", title: "Docs", assignees: ["octo"] }),
    }),
    ...Array.from({ length: 60 }, (_, index) =>
      projectEntry({
        id: `perf-${index}`,
        option: "opt_done",
        content: issueNode({
          number: 100 + index,
          repo: "northwind/web",
          title: `Speed up page ${index}`,
          author: "lena",
          assignees: ["sam"],
          labels: ["perf"],
        }),
      }),
    ),
  ];
  return { ...projectOf(0), items: entries };
}

const filterData = () => ({
  login: "octo",
  projects: { [FILTERED]: filterable() },
});

const filteredCounts = (answer: Awaited<ReturnType<typeof readProject>>) =>
  answer.columns.map((column) => [column.name, column.count, column.mine]);

test("without a filter the answer carries the facets over the whole reading and no matched", async () => {
  await harness.install(filterData());
  const answer = await readProject(boardDeps(), { project: FILTERED });
  expect(answer.matched).toBeUndefined();
  expect(answer.facets!.labels).toEqual([
    { value: "perf", count: 60 },
    { value: "bug", count: 2 },
    { value: "checkout", count: 1 },
    { value: "feature", count: 1 },
  ]);
  // "bug" and "Bug" are one label, spelled as first seen. @none: the PR, the draft and nothing else.
  expect(answer.facets!.assignees).toEqual([
    { value: "sam", count: 61 },
    { value: "octo", count: 2 },
    { value: "@none", count: 2 },
  ]);
  // An empty filter is no filter.
  const empty = await readProject(boardDeps(), {
    project: FILTERED,
    filter: { text: " ", labels: [] },
  });
  expect(empty.matched).toBeUndefined();
  expect(filteredCounts(empty)).toEqual(filteredCounts(answer));
});

test("a text filter keeps the items that match every word; counts, mine and matched follow it, total doesn't", async () => {
  const gh = await harness.install(filterData());
  const deps = boardDeps();
  const all = await readProject(deps, { project: FILTERED });
  const ops = gh.ops().length;
  const answer = await readProject(deps, { project: FILTERED, filter: { text: "CHECKOUT" } });
  // Items 1 and 3 and the draft; #1 is octo's (assigned), #3 isn't.
  expect(filteredCounts(answer)).toEqual([
    ["Triage", 1, 0],
    ["In Progress", 0, 0],
    ["Code Review", 1, 1],
    ["Done", 1, 0],
  ]);
  expect(answer.items.map((entry) => entry.id).toSorted()).toEqual(["a", "c", "d"]);
  expect(answer.matched).toBe(3);
  // Not assigned follows the filter as Mine does: the matches with no assignee.
  const unassigned = answer.items.filter((entry) => entry.item.assignees.length === 0).length;
  expect(answer.columns.reduce((sum, column) => sum + (column.unassigned ?? 0), 0)).toBe(
    unassigned,
  );
  expect(answer.total).toBe(all.total);
  expect(answer.truncated).toBe(all.truncated);
  // The facets are the whole reading's, whatever the filter.
  expect(answer.facets).toEqual(all.facets);
  // Every word must match; "#1" matches the number only.
  expect(
    (await readProject(deps, { project: FILTERED, filter: { text: "checkout mira" } })).matched,
  ).toBe(1);
  expect((await readProject(deps, { project: FILTERED, filter: { text: "#1" } })).matched).toBe(1);
  expect(
    (await readProject(deps, { project: FILTERED, filter: { text: "northwind/api" } })).matched,
  ).toBe(1);
  // No GitHub call for any of it.
  expect(gh.ops()).toHaveLength(ops);
});

test("labels and assignees match any of the values given, @none the unassigned, and the parts combine", async () => {
  await harness.install(filterData());
  const deps = boardDeps();
  const read = (filter: { text?: string; labels?: string[]; assignees?: string[] }) =>
    readProject(deps, { project: FILTERED, filter });
  expect((await read({ labels: ["BUG"] })).items.map((entry) => entry.id).toSorted()).toEqual([
    "a",
    "c",
  ]);
  expect(
    (await read({ labels: ["feature", "checkout"] })).items.map((entry) => entry.id).toSorted(),
  ).toEqual(["a", "b"]);
  expect((await read({ assignees: ["Octo"] })).items.map((entry) => entry.id).toSorted()).toEqual([
    "a",
    "e",
  ]);
  expect((await read({ assignees: ["@none"] })).items.map((entry) => entry.id).toSorted()).toEqual([
    "b",
    "d",
  ]);
  expect((await read({ assignees: ["@none", "octo"] })).matched).toBe(4);
  const both = await read({ text: "checkout", labels: ["bug"], assignees: ["sam"] });
  expect(both.items.map((entry) => entry.id)).toEqual(["c"]);
  expect(both.matched).toBe(1);
  // A filter nothing passes still lists every column, at zero.
  const none = await read({ text: "nothing like this" });
  expect(none.matched).toBe(0);
  expect(none.items).toEqual([]);
  expect(filteredCounts(none)).toEqual([
    ["Triage", 0, 0],
    ["In Progress", 0, 0],
    ["Code Review", 0, 0],
    ["Done", 0, 0],
  ]);
});

test("each column still shows its newest 50 of the matches, and expand shows all of them", async () => {
  const gh = await harness.install(filterData());
  const deps = boardDeps();
  await readProject(deps, { project: FILTERED });
  const ops = gh.ops().length;
  const filter = { labels: ["perf"] };
  const cut = await readProject(deps, { project: FILTERED, filter });
  expect(cut.columns.find((column) => column.option === "opt_done")!.count).toBe(60);
  expect(cut.items).toHaveLength(50);
  expect(cut.matched).toBe(60);
  const whole = await readProject(deps, { project: FILTERED, filter, expand: "opt_done" });
  expect(whole.items).toHaveLength(60);
  expect(whole.matched).toBe(60);
  // Expanding another column leaves Done cut, and the filter stays on.
  const other = await readProject(deps, { project: FILTERED, filter, expand: "opt_triage" });
  expect(other.items).toHaveLength(50);
  expect(gh.ops()).toHaveLength(ops);
});

test("No Status stays listed under a filter that leaves it empty", async () => {
  await harness.install({
    login: "octo",
    projects: {
      [FILTERED]: {
        ...filterable(),
        items: [
          ...filterable().items,
          projectEntry({
            id: "n",
            option: null,
            content: issueNode({ number: 9, labels: ["docs"] }),
          }),
        ],
      },
    },
  });
  const answer = await readProject(boardDeps(), { project: FILTERED, filter: { labels: ["bug"] } });
  expect(answer.columns.at(-1)).toMatchObject({
    name: "No Status",
    option: null,
    count: 0,
    mine: 0,
  });
});

test("no facets and no matched when the project can't be read", async () => {
  await harness.install({ login: "octo", projects: {} });
  const answer = await readProject(boardDeps(), {
    project: "nobody/projects/9",
    filter: { text: "a" },
  });
  expect(answer.facets).toBeUndefined();
  expect(answer.matched).toBeUndefined();
});
