import { expect, test } from "bun:test";
import { displayWidth, workSections } from "./work-rows";
import type { WorkRecord, WorkStateResponse } from "../work/shared";

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const record = (over: Partial<WorkRecord> = {}): WorkRecord => ({
  v: 1,
  sessionID: "ses_1",
  rev: 1,
  links: [],
  needs: [],
  ...over,
});
const lines = (sections: ReturnType<typeof workSections>) =>
  sections.flatMap((s) => [s.title, ...s.rows.map((r) => r.segments.map((x) => x.text).join(""))]);

test("truncation counts wide characters and keeps every row inside 36 columns", () => {
  const rec = record({
    needs: [
      {
        id: "a",
        title: "修复登录页的空白问题和中文标题的宽度测试",
        messageID: "m1",
        callID: "c1",
        created: NOW - 60_000,
      },
      {
        id: "b",
        title: "🚀 Ship the release now please with a much longer title",
        messageID: "m2",
        callID: "c2",
        created: NOW,
      },
    ],
    links: [
      {
        ref: "o/r#1",
        kind: "pr",
        title: "A very long pull request title that will not fit 36 columns",
        added: NOW,
      },
    ],
  });
  const out = lines(workSections({ sessionID: "ses_1", record: rec, state: null, now: NOW }));
  for (const line of out) expect(displayWidth(line)).toBeLessThanOrEqual(36);
  expect(out.find((line) => line.startsWith("● 修复"))).toContain("…");
  expect(out.find((line) => line.startsWith("● 🚀"))).toContain("…");
  expect(out.find((line) => line.startsWith("#1 "))!.endsWith("…")).toBe(true);
});

test("merged children count on the parent issue and status words read as plain muted text", () => {
  const rec = record({
    links: [
      { ref: "o/r#10", kind: "issue", title: "Parent", added: NOW },
      { ref: "o/r#11", kind: "pr", parent: "o/r#10", title: "Parent child one", added: NOW },
      { ref: "o/r#13", kind: "pr", title: "Draft work", added: NOW },
      { ref: "o/r#14", kind: "pr", title: "Old work", added: NOW },
    ],
  });
  const state: WorkStateResponse = {
    gh: "ok",
    repo: null,
    links: {
      "o/r#10": { title: "Parent", state: "open", url: "u10", fetched: NOW, stale: false },
      "o/r#11": {
        title: "Parent child one",
        state: "merged",
        url: "u11",
        fetched: NOW,
        stale: false,
      },
      "o/r#13": { title: "Draft work", state: "draft", url: "u13", fetched: NOW, stale: false },
      "o/r#14": { title: "Old work", state: "closed", url: "u14", fetched: NOW, stale: false },
    },
  };
  const sections = workSections({ sessionID: "ses_1", record: rec, state, now: NOW });
  const links = sections.find((s) => s.id === "links")!;
  const row = (ref: string) => links.rows.find((r) => r.key === "link:" + ref)!;
  const text = (ref: string) =>
    row(ref)
      .segments.map((s) => s.text)
      .join("")
      .trimEnd();
  expect(text("o/r#10").endsWith("1/1")).toBe(true);
  expect(text("o/r#11").endsWith("Merged")).toBe(true);
  expect(text("o/r#13").endsWith("Draft")).toBe(true);
  expect(text("o/r#14").endsWith("Closed")).toBe(true);
  expect(text("o/r#11").startsWith("  #11 Child one")).toBe(true);
  expect(row("o/r#10").action).toEqual({ kind: "url", url: "u10" });
});

test("a work tree draws branch, changes, pull request and last commit", () => {
  const state: WorkStateResponse = {
    gh: "signed-out",
    links: {},
    repo: {
      kind: "tree",
      checkout: {
        path: "/w",
        name: "rendair",
        rel: ".",
        branch: "main",
        upstream: "origin/main",
        ahead: 8,
        behind: 0,
        files: 3,
        added: 46,
        removed: 12,
        last: { sha: "8789c9c", subject: "Tidy the shared checks row", at: NOW },
        pr: {
          ref: "o/r#681",
          number: 681,
          state: "open",
          url: "https://x/681",
          title: "Move the pill to the background",
          checks: { passed: 9, total: 9, state: "pass" },
        },
      },
    },
  };
  const out = lines(workSections({ sessionID: "ses_1", record: null, state, now: NOW }));
  expect(out[0]).toBe("Repository");
  expect(out[1]).toContain("main");
  expect(out[1]).toContain("↑8");
  expect(out[2]).toContain("3 uncommitted files");
  expect(out[2]).toContain("+46 −12");
  expect(out[3]).toContain("#681 Move the pill");
  expect(out[3]).toContain("● 9/9");
  expect(out[4]).toBe("8789c9c Tidy the shared checks row");
  for (const line of out) expect(displayWidth(line)).toBeLessThanOrEqual(36);

  const empty: WorkStateResponse = {
    gh: "missing",
    links: {},
    repo: {
      kind: "tree",
      checkout: {
        path: "/w",
        name: "rendair",
        rel: ".",
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        files: 0,
        added: 0,
        removed: 0,
        pr: null,
      },
    },
  };
  expect(lines(workSections({ sessionID: "ses_1", record: null, state: empty, now: NOW }))).toEqual(
    ["Repository", "main", "No uncommitted changes", "No pull request yet"],
  );
});
