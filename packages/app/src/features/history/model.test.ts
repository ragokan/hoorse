// History's model over the fixture Core (model.ts). It lists the archived sessions of the hosts in scope, and only
// once each host has read its catalog and its archive: nothing shows while they load, a session archived elsewhere
// appears once the host's archive has it, and a session restored leaves the list at once.
//   nsh test src/features/history/model.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../core/fixtures";
import { testNode } from "../../core/fixtures/test-helpers";
import { ALL_HOSTS } from "../../ui";
import { historyFilters, historyFiltersReady } from "./logic/filters";
import { createHistoryModel } from "./model";
import { historyListItems } from "./ui/rows";

const ARCHIVED = [fixtureIds.archived, fixtureIds.archivedDone, fixtureIds.archivedFailed].sort();

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function openHistory() {
  const core = createFixtureCore({ streamDelayMs: 1, offlineHost: false });
  const host = core.host("local")!;
  const model = createHistoryModel({ core, hostId: () => ALL_HOSTS, search: () => "", filters: historyFilters });
  const listed = () => model.nodes().map((node) => node.session.id).sort();
  return { core, host, listed };
}

test("historyListItems buckets by section in order and reuses the items for the same agents array", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const assertOrder = (agents: ReturnType<typeof testNode>[], sections: string[], ids: string[]) => {
    const items = historyListItems(agents);
    expect(items.filter((item) => item.type === "header").map((item) => (item as { section: string }).section)).toEqual(sections);
    expect(items.filter((item) => item.type === "agent").map((item) => ((item as { agent: ReturnType<typeof testNode> }).agent).session.id)).toEqual(ids);
  };
  const today = testNode("today", [], { time: { created: now, updated: now } });
  const today2 = testNode("today-2", [], { time: { created: now, updated: now - 1000 } });
  const yesterday = testNode("yesterday", [], { time: { created: now, updated: now - day } });
  const week = testNode("week", [], { time: { created: now, updated: now - 3 * day } });
  const older = testNode("older", [], { time: { created: now, updated: now - 40 * day } });
  const agents = [today, yesterday, today2, older, week];
  assertOrder(agents, ["today", "yesterday", "thisWeek", "older"], ["today", "today-2", "yesterday", "week", "older"]);

  let updatedReads = 0;
  const counted = testNode("counted", [], { time: { created: now, updated: now } });
  Object.defineProperty(counted.session.time, "updated", {
    get() {
      updatedReads += 1;
      return now;
    },
  });
  const list = [counted];
  const first = historyListItems(list);
  expect(updatedReads).toBe(1);
  const second = historyListItems(list);
  expect(second).toBe(first);
  expect(updatedReads).toBe(1);
});

test("History lists only archived sessions: nothing while loading, then the archive; one archived elsewhere appears once the host has it", async () => {
  const { core, host, listed } = openHistory();
  // Before the saved filters and the host's catalog and archive are read, nothing shows.
  expect(listed()).toEqual([]);
  await until(() => historyFiltersReady() && host.phase() === "ready" && host.archivedSessions() !== undefined, "the fixture host's archive");
  // The archived subagent of the still-active parent waits for the Subagents filter; no active session shows.
  expect(listed()).toEqual(ARCHIVED);
  expect(listed()).not.toContain(fixtureIds.working);
  // Another client archives an active session; the host's next sync reads its archive, and the session appears.
  const check = await host.api.inspectArchive(fixtureIds.done);
  await host.api.archive(fixtureIds.done, check.expectedTreeRevision);
  await host.sync();
  expect(listed()).toEqual([...ARCHIVED, fixtureIds.done].sort());
  core.dispose();
});

test("a session restored from History leaves the list at once, before the next catalog read", async () => {
  const { core, host, listed } = openHistory();
  await until(() => historyFiltersReady() && host.phase() === "ready" && host.archivedSessions() !== undefined, "the fixture host's archive");
  // Archived from this host, the session is flagged in the catalog until the next read.
  await host.archive(fixtureIds.idle, await host.inspectArchive(fixtureIds.idle));
  expect(listed()).toContain(fixtureIds.idle);
  await host.unarchive(fixtureIds.idle);
  expect(listed()).not.toContain(fixtureIds.idle);
  await host.unarchive(fixtureIds.archivedDone);
  expect(listed()).toEqual([fixtureIds.archived, fixtureIds.archivedFailed].sort());
  core.dispose();
});

test("History still lists the archived sessions of a hidden project and of a throwaway one", async () => {
  const { core, host, listed } = openHistory();
  await until(() => historyFiltersReady() && host.phase() === "ready" && host.archivedSessions() !== undefined, "the fixture host's archive");
  expect(listed()).toEqual(ARCHIVED);
  // The user hides Harbor; the host marks Aurora temporary: both leave the project lists only.
  await host.hideProject("prj_harbor");
  Object.assign(fixtureTransport(core).data.projects.find((project) => project.id === "prj_aurora")!, { temporary: true });
  await host.retryProjects();
  expect(host.hiddenProjectIDs()).toEqual(["prj_harbor"]);
  expect(listed()).toEqual(ARCHIVED);
  // Restoring one from History still works.
  await host.unarchive(fixtureIds.archivedDone);
  expect(listed()).toEqual([fixtureIds.archived, fixtureIds.archivedFailed].sort());
  core.dispose();
});
