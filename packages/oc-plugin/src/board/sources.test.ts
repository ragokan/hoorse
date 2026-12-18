import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import { BoardPolicyError } from "./errors";
import { boardDeps, fakeGhHarness, issueNode } from "./fixtures";
import { boardSettings, cleanupBoardSettings } from "./settings-fixture";
import { DEFAULT_BOARD_SOURCES } from "./shared";
import { getSources, readSources, setSources, SOURCES_KEY, storedSources } from "./sources";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(async () => {
  await cleanupBoardSettings();
  await harness.cleanup();
});

function storage() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => void values.set(key, value),
  } as never as Parameters<typeof storedSources>[0] & { values: Map<string, unknown> };
}

const ALL = { assigned: true, authored: true, reviews: true };
const mine = {
  assigned: [issueNode({ number: 1, projects: [{ project: "acme-co/projects/1" }] })],
};

test("nothing stored is the default: no project, all three of your items on", () => {
  expect(readSources(undefined)).toEqual(DEFAULT_BOARD_SOURCES);
  expect(DEFAULT_BOARD_SOURCES).toEqual({ v: 1, rev: 0, project: null, mine: ALL });
});

test("a damaged or foreign stored value reads as the default; a partial one keeps what it has", () => {
  for (const bad of [
    null,
    3,
    "x",
    [],
    { v: 2, rev: 1 },
    { v: 1, rev: -1 },
    { v: 1, rev: 1.5 },
    { v: 1 },
  ])
    expect(readSources(bad)).toEqual(DEFAULT_BOARD_SOURCES);
  expect(
    readSources({ v: 1, rev: 4, project: "Acme/projects/3", mine: { authored: false } }),
  ).toEqual({
    v: 1,
    rev: 4,
    project: "Acme/projects/3",
    mine: { assigned: true, authored: false, reviews: true },
  });
  expect(readSources({ v: 1, rev: 1, project: "not a project", mine: ALL }).project).toBeNull();
});

test("with no saved project the read carries the suggested one, from your own items", async () => {
  const gh = await harness.install({ mine });
  const answer = await getSources(boardDeps(), storage());
  expect(answer).toEqual({ ...DEFAULT_BOARD_SOURCES, suggested: "acme-co/projects/1" });
  expect(gh.ops()).toEqual(["BoardSuggest"]);
});

test("a saved project wins over the suggestion, and nothing is read for it", async () => {
  const gh = await harness.install({ mine });
  const store = storage();
  store.values.set(SOURCES_KEY, { v: 1, rev: 3, project: "acme/projects/9", mine: ALL });
  const answer = await getSources(boardDeps(), store);
  expect(answer).toEqual({
    v: 1,
    rev: 3,
    project: "acme/projects/9",
    mine: ALL,
    suggested: null,
  });
  expect(gh.ops()).toEqual([]);
});

test("no project to suggest is a null suggestion, not a missing one", async () => {
  await harness.install({ mine: { assigned: [issueNode({ number: 1 })] } });
  expect((await getSources(boardDeps(), storage())).suggested).toBeNull();
});

test("saving takes the revision you read: it moves on by one, and an older one is stale_rev", async () => {
  await harness.install({ mine });
  const store = storage();
  const deps = boardDeps();
  const saved = await setSources(deps, store, {
    sources: { project: "Acme/projects/9", mine: { ...ALL, reviews: false } },
    rev: 0,
  });
  expect(saved).toEqual({
    v: 1,
    rev: 1,
    project: "Acme/projects/9",
    suggested: null,
    mine: { assigned: true, authored: true, reviews: false },
  });
  // What is stored has no suggestion: that is read, never saved.
  expect(store.values.get(SOURCES_KEY)).toEqual({
    v: 1,
    rev: 1,
    project: "Acme/projects/9",
    mine: { assigned: true, authored: true, reviews: false },
  });
  await expect(
    setSources(deps, store, { sources: { project: null, mine: ALL }, rev: 0 }),
  ).rejects.toMatchObject({ code: "stale_rev" });
  expect((await storedSources(store)).rev).toBe(1);
  const again = await setSources(deps, store, { sources: { project: null, mine: ALL }, rev: 1 });
  expect(again).toMatchObject({ rev: 2, project: null, suggested: "acme-co/projects/1" });
});

test("two saves with the same revision: one wins, the other is stale_rev", async () => {
  await harness.install({ mine });
  const store = storage();
  const deps = boardDeps();
  const results = await Promise.allSettled([
    setSources(deps, store, { sources: { project: "a/projects/1", mine: ALL }, rev: 0 }),
    setSources(deps, store, { sources: { project: "b/projects/2", mine: ALL }, rev: 0 }),
  ]);
  expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
  const lost = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  expect(lost.reason).toBeInstanceOf(BoardPolicyError);
  expect(lost.reason.code).toBe("stale_rev");
  expect((await storedSources(store)).rev).toBe(1);
});

test("a project that isn't owner/projects/N is refused and nothing is stored", async () => {
  const store = storage();
  for (const project of [
    "",
    "https://github.com/orgs/a/projects/1",
    "a/b",
    "a/projects/0",
    "a/projects/-1",
  ])
    await expect(
      setSources(boardDeps(), store, { sources: { project, mine: ALL }, rev: 0 }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  expect(store.values.size).toBe(0);
});

// ---- only the listed owners' items ----

const owned = {
  assigned: [
    issueNode({
      number: 1,
      repo: "northwind/web",
      projects: [{ project: "northwind/projects/1" }],
    }),
    issueNode({ number: 2, repo: "harbor/api", projects: [{ project: "harbor/projects/9" }] }),
    issueNode({ number: 3, repo: "harbor/api", projects: [{ project: "harbor/projects/9" }] }),
  ],
};

test("the owners are answered when set, and left out when not", async () => {
  await harness.install({ mine: owned });
  const none = await getSources(boardDeps(), storage());
  expect(none).not.toHaveProperty("owners");
  await boardSettings("BOARD_OWNERS=northwind, Harbor\n");
  const answer = await getSources(boardDeps(), storage());
  expect(answer.owners).toEqual(["northwind", "harbor"]);
});

test("a saved project of an owner that isn't listed reads as unset and is kept; the suggestion comes from the listed owners", async () => {
  const gh = await harness.install({ mine: owned });
  const store = storage();
  store.values.set(SOURCES_KEY, { v: 1, rev: 3, project: "harbor/projects/9", mine: ALL });
  const settings = await boardSettings("BOARD_OWNERS=northwind\n");
  const deps = boardDeps({ now: () => settings.clock.t });
  expect(await getSources(deps, store)).toMatchObject({
    v: 1,
    rev: 3,
    project: null,
    mine: ALL,
    suggested: "northwind/projects/1",
    owners: ["northwind"],
  });
  // The saved value stays, so taking the owners away brings it back.
  expect(store.values.get(SOURCES_KEY)).toMatchObject({ rev: 3, project: "harbor/projects/9" });
  expect(gh.ops()).toEqual(["BoardSuggest"]);
  await settings.change("");
  const back = await getSources(deps, store);
  expect(back).toMatchObject({
    v: 1,
    rev: 3,
    project: "harbor/projects/9",
    mine: ALL,
    suggested: null,
  });
  expect(back).not.toHaveProperty("owners");
});

test("saving a project of an unlisted owner is stored, and the answer still reads it as unset", async () => {
  await harness.install({ mine: owned });
  const store = storage();
  await boardSettings("BOARD_OWNERS=northwind\n");
  const answer = await setSources(boardDeps(), store, {
    sources: { project: "harbor/projects/4", mine: ALL },
    rev: 0,
  });
  expect(answer).toMatchObject({ rev: 1, project: null, owners: ["northwind"] });
  expect(store.values.get(SOURCES_KEY)).toMatchObject({ rev: 1, project: "harbor/projects/4" });
});
