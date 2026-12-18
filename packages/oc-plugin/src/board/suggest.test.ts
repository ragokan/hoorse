import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import { boardDeps, fakeGhHarness, issueNode, prNode } from "./fixtures";
import { boardSettings, cleanupBoardSettings } from "./settings-fixture";
import { pickProject, suggestProject, SUGGEST_CACHE_MS } from "./suggest";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(async () => {
  await cleanupBoardSettings();
  await harness.cleanup();
});

const use = (projects: string[], updated = 0) => ({ projects, updated });

test("the project most of your items are on wins", () => {
  expect(
    pickProject([use(["acme/projects/1"]), use(["acme/projects/2"]), use(["acme/projects/2"])]),
  ).toBe("acme/projects/2");
});

test("an item on several projects counts for each of them, once", () => {
  expect(
    pickProject([use(["a/projects/1", "a/projects/1", "b/projects/2"]), use(["b/projects/2"])]),
  ).toBe("b/projects/2");
});

test("a tie goes to the project with the newest item, then to the name", () => {
  expect(pickProject([use(["a/projects/1"], 100), use(["b/projects/2"], 200)])).toBe(
    "b/projects/2",
  );
  expect(pickProject([use(["b/projects/2"], 200), use(["a/projects/1"], 100)])).toBe(
    "b/projects/2",
  );
  // Newest of each project's items, not their sum or the first seen.
  expect(
    pickProject([
      use(["a/projects/1"], 300),
      use(["a/projects/1"], 1),
      use(["b/projects/2"], 200),
      use(["b/projects/2"], 250),
    ]),
  ).toBe("a/projects/1");
  expect(pickProject([use(["b/projects/2"], 5), use(["a/projects/1"], 5)])).toBe("a/projects/1");
  expect(pickProject([use(["a/projects/1"], 5), use(["b/projects/2"], 5)])).toBe("a/projects/1");
});

test("a project is one project whatever its case; the first spelling is kept", () => {
  expect(
    pickProject([use(["Acme/projects/1"]), use(["acme/projects/1"]), use(["other/projects/9"])]),
  ).toBe("Acme/projects/1");
});

test("no items, or none on a project, is no suggestion", () => {
  expect(pickProject([])).toBeNull();
  expect(pickProject([use([]), use([])])).toBeNull();
});

const mine = {
  assigned: [
    issueNode({ number: 1, repo: "acme/widget", projects: [{ project: "acme/projects/7" }] }),
    issueNode({
      number: 2,
      repo: "acme/widget",
      projects: [{ project: "acme/projects/7" }, { project: "other/projects/2" }],
    }),
  ],
  authored: [
    prNode({ number: 3, repo: "acme/widget", projects: [{ project: "other/projects/2" }] }),
    // The same item as the first one: it is counted once, not twice.
    issueNode({ number: 1, repo: "acme/widget", projects: [{ project: "acme/projects/7" }] }),
    prNode({ number: 4, repo: "acme/widget", projects: [{ project: "other/projects/2" }] }),
  ],
};

test("the suggestion is read from the viewer's open items, each counted once, whatever the organisation", async () => {
  const gh = await harness.install({ mine });
  expect(await suggestProject(boardDeps())).toBe("other/projects/2");
  expect(gh.ops()).toEqual(["BoardSuggest"]);
  // Only assigned and authored are asked for.
  const query = gh.calls()[0]!.query;
  expect(query).toContain("assigned: search");
  expect(query).toContain("authored: search");
  expect(query).not.toContain("review-requested");
});

test("it is kept five minutes, then read again", async () => {
  const gh = await harness.install({ mine });
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t });
  await suggestProject(deps);
  t += SUGGEST_CACHE_MS - 1_000;
  await suggestProject(deps);
  expect(gh.ops()).toHaveLength(1);
  t += 2_000;
  await suggestProject(deps);
  expect(gh.ops()).toHaveLength(2);
});

test("items on no project, a token that can't read projects, or a failed read, suggest nothing", async () => {
  const gh = await harness.install({ mine: { assigned: [issueNode({ number: 1 })] } });
  expect(await suggestProject(boardDeps())).toBeNull();
  gh.set({ mine, scopeMissing: true });
  expect(await suggestProject(boardDeps())).toBeNull();
  gh.set({ mine, down: true });
  expect(await suggestProject(boardDeps())).toBeNull();
});

test("a project of an owner that isn't listed is never picked", () => {
  const uses = [
    use(["harbor/projects/1"], 5),
    use(["harbor/projects/1"], 5),
    use(["northwind/projects/2"], 1),
  ];
  expect(pickProject(uses)).toBe("harbor/projects/1");
  expect(pickProject(uses, [])).toBe("harbor/projects/1");
  expect(pickProject(uses, ["northwind"])).toBe("northwind/projects/2");
  expect(pickProject(uses, ["Northwind", "aurora"])).toBe("northwind/projects/2");
  expect(pickProject(uses, ["aurora"])).toBeNull();
});

test("with owners set the suggestion is searched under them, and a harbor project isn't suggested", async () => {
  const gh = await harness.install({
    mine: {
      assigned: [
        issueNode({
          number: 1,
          repo: "northwind/web",
          projects: [{ project: "northwind/projects/2" }],
        }),
        issueNode({ number: 2, repo: "harbor/api", projects: [{ project: "harbor/projects/1" }] }),
        // The most items, in a listed owner's repositories, but on another owner's project.
        issueNode({
          number: 3,
          repo: "northwind/web",
          projects: [{ project: "harbor/projects/1" }],
        }),
        issueNode({
          number: 4,
          repo: "northwind/web",
          projects: [{ project: "harbor/projects/1" }],
        }),
      ],
    },
  });
  expect(await suggestProject(boardDeps())).toBe("harbor/projects/1");
  await boardSettings("BOARD_OWNERS=northwind\n");
  expect(await suggestProject(boardDeps())).toBe("northwind/projects/2");
  // The search carries the qualifier; the first read didn't.
  const [before, after] = gh.calls().map((call) => call.query);
  expect(before).not.toContain("user:");
  expect(after!.match(/ user:northwind"/g)).toHaveLength(2);
});

test("the suggestion is kept per owners: a changed list is read again", async () => {
  const gh = await harness.install({
    mine: {
      assigned: [
        issueNode({
          number: 1,
          repo: "northwind/web",
          projects: [{ project: "northwind/projects/2" }],
        }),
        issueNode({ number: 2, repo: "harbor/api", projects: [{ project: "harbor/projects/1" }] }),
        issueNode({ number: 3, repo: "harbor/api", projects: [{ project: "harbor/projects/1" }] }),
      ],
    },
  });
  const settings = await boardSettings("BOARD_OWNERS=northwind\n");
  const deps = boardDeps({ now: () => settings.clock.t });
  expect(await suggestProject(deps)).toBe("northwind/projects/2");
  await suggestProject(deps);
  expect(gh.ops()).toHaveLength(1);
  await settings.change("BOARD_OWNERS=harbor\n");
  expect(await suggestProject(deps)).toBe("harbor/projects/1");
  expect(gh.ops()).toHaveLength(2);
});
