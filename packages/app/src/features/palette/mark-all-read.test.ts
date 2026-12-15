// Mark All's discovery paging (mark-all-read.ts): follow cursor.next even after a short page,
// but stop on an empty page or a repeated cursor, deduped by id.
//   nsh test src/features/palette/mark-all-read.test.ts
import { expect, test } from "nsh/test";
import type { HostStore, SessionInfo } from "../../core";
import { discoverSessionsForMarkRead } from "./sources";

function session(id: string): SessionInfo {
  return {
    id,
    projectID: "prj_test",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
    location: { directory: "/work/app" },
  } as SessionInfo;
}

type Page = { data: SessionInfo[]; cursor: { next: string | null } };

function hostWith(pages: Page[]) {
  let calls = 0;
  // Only the paging read matters here: the rest of the Api is not built.
  const host = {
    api: {
      listSessions: async () => {
        const page = pages[Math.min(calls, pages.length - 1)]!;
        calls += 1;
        return page;
      },
    },
  } as unknown as Pick<HostStore, "api">;
  return { host, calls: () => calls };
}

test("follows a cursor after a short page until the pages run out", async () => {
  const { host, calls } = hostWith([
    { data: [session("a"), session("b")], cursor: { next: "c2" } },
    { data: [session("c")], cursor: { next: "c3" } },
    { data: [session("d")], cursor: { next: null } },
  ]);
  const found = await discoverSessionsForMarkRead(host);
  expect(found.map((entry) => entry.id)).toEqual(["a", "b", "c", "d"]);
  expect(calls()).toBe(3);
});

test("stops on a repeated cursor and on an empty page", async () => {
  const repeated = hostWith([
    { data: [session("a")], cursor: { next: "x" } },
    { data: [session("a"), session("b")], cursor: { next: "x" } },
  ]);
  expect((await discoverSessionsForMarkRead(repeated.host)).map((entry) => entry.id)).toEqual(["a", "b"]);
  expect(repeated.calls()).toBe(2);
  const empty = hostWith([
    { data: [session("a")], cursor: { next: "x" } },
    { data: [], cursor: { next: "y" } },
  ]);
  expect((await discoverSessionsForMarkRead(empty.host)).map((entry) => entry.id)).toEqual(["a"]);
  expect(empty.calls()).toBe(2);
});
