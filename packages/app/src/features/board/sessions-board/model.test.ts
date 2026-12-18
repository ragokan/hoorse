// The 03 Sessions board's model: which sessions show, their links (Work links and title refs), the board.items refs
// and the column each session places in.
//   nsh test src/features/board/sessions-board/model.test.ts
import { expect, test } from "nsh/test";
import type { BoardItem } from "@hoorse/protocol/board";
import type { WorkNeed } from "@hoorse/protocol/work";
import {
  boardItemRefs,
  canMarkDone,
  placeSession,
  placeSessions,
  sessionLinks,
  titleRefs,
  UNLINKED_MAX,
  waitsOnText,
  type SessionInput,
} from "./model";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const REPO = "northwind/web";

function session(id: string, over: Partial<SessionInput> = {}): SessionInput {
  return {
    hostId: "h1",
    sessionId: id,
    title: `Session ${id}`,
    folder: "/work/web",
    updated: NOW - 60_000,
    running: false,
    asking: false,
    needs: [],
    links: [],
    ...over,
  };
}

function item(number: number, over: Partial<BoardItem> = {}): BoardItem {
  return {
    ref: `${REPO}#${number}`,
    kind: "pr",
    number,
    repo: REPO,
    title: `Item ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: NOW,
    ...over,
  };
}

const link = (number: number, kind: "issue" | "pr" = "pr", repo = REPO) => ({ ref: `${repo}#${number}`, kind, title: `Linked ${number}` });
const key = (number: number, repo = REPO) => `${repo}#${number}`.toLowerCase();
const need: WorkNeed = { id: "need_1", title: "Pick a name", messageID: "m1", callID: "c1", created: NOW - 1000 };
const columnOf = (input: SessionInput, items: Record<string, BoardItem | null> | null = null) =>
  placeSession(input, sessionLinks(input, items));

// ---- title refs ----

test("a qualified ref in a title is a ref as written", () => {
  expect(titleRefs("Fix northwind/Web#702 crash", undefined, new Set())).toEqual(["northwind/Web#702"]);
});

test("a bare #123 resolves through the folder's one repository", () => {
  expect(titleRefs("Review #702 and #680.", [REPO], new Set())).toEqual([`${REPO}#702`, `${REPO}#680`]);
});

test("a bare #123 resolves to nothing when the folder holds two repositories, or isn't read yet", () => {
  expect(titleRefs("Review #702", [REPO, "northwind/api"], new Set())).toEqual([]);
  expect(titleRefs("Review #702", undefined, new Set())).toEqual([]);
  expect(titleRefs("Review #702", [], new Set())).toEqual([]);
});

test("a title ref the record already links is dropped, and each ref appears once", () => {
  expect(titleRefs(`#702 then ${REPO}#702 and #680 #680`, [REPO], new Set([key(702)]))).toEqual([`${REPO}#680`]);
});

test("words that only look like refs are not refs", () => {
  expect(titleRefs("issue#12, &#39;, a/b#c, #0, color #fff, x#5", [REPO], new Set())).toEqual([]);
});

test("a title ref carries From the title; the record's links come first", () => {
  const links = sessionLinks(session("s", { title: "Ship #680", links: [link(702)], repos: [REPO] }));
  expect(links.map((entry) => [entry.ref, entry.fromTitle, entry.kind])).toEqual([
    [`${REPO}#702`, false, "pr"],
    [`${REPO}#680`, true, undefined],
  ]);
});

test("a read item gives the link its kind and title; null when GitHub has none", () => {
  const input = session("s", { title: "Ship #680", links: [link(702)], repos: [REPO] });
  const links = sessionLinks(input, { [key(702)]: item(702, { title: "Board" }), [key(680)]: null });
  expect(links.map((entry) => [entry.title, entry.kind, entry.item?.number ?? entry.item])).toEqual([
    ["Board", "pr", 702],
    ["", undefined, null],
  ]);
});

test("links outside the Board's owners are hidden, and the session places as unlinked", () => {
  const allowed = (repo: string) => repo.toLowerCase().startsWith("northwind/");
  const input = session("s", { title: "harbor/app#4", links: [link(9, "issue", "harbor/app")] });
  expect(sessionLinks(input, null, allowed)).toEqual([]);
  expect(placeSessions([input], null, { showUnlinked: true, now: NOW, allowed }).unlinked.map((card) => card.session.sessionId)).toEqual(["s"]);
});

// ---- placement ----

test("Needs you: open Work needs, or a pending permission or form, before anything else", () => {
  expect(columnOf(session("a", { needs: [need], running: true, links: [link(1)] }))).toBe("needs");
  expect(columnOf(session("b", { asking: true, running: true }))).toBe("needs");
});

test("Working: running, linked or not", () => {
  expect(columnOf(session("a", { running: true }))).toBe("working");
  expect(columnOf(session("b", { running: true, links: [link(1)] }), { [key(1)]: item(1, { state: "merged" }) })).toBe("working");
});

test("Merged: every linked item merged or closed", () => {
  const items = { [key(1)]: item(1, { state: "merged" }), [key(2)]: item(2, { kind: "issue", state: "closed" }) };
  expect(columnOf(session("a", { links: [link(1), link(2, "issue")] }), items)).toBe("merged");
});

test("a link whose state is unknown blocks Merged: not read yet, or GitHub has none", () => {
  const input = session("a", { links: [link(1), link(2)] });
  expect(columnOf(input, { [key(1)]: item(1, { state: "merged" }) })).toBe("waiting");
  expect(columnOf(input, { [key(1)]: item(1, { state: "merged" }), [key(2)]: null })).toBe("waiting");
  expect(columnOf(input, null)).toBe("waiting");
});

test("Waiting: a linked item still open", () => {
  const items = { [key(1)]: item(1, { state: "merged" }), [key(2)]: item(2, { kind: "issue" }) };
  expect(columnOf(session("a", { links: [link(1), link(2, "issue")] }), items)).toBe("waiting");
});

test("Not linked: everything else", () => {
  expect(columnOf(session("a"))).toBe("unlinked");
});

test("an idle session with no link shows only with Show unlinked; a running one always", () => {
  const sessions = [session("idle"), session("run", { running: true }), session("linked", { links: [link(1)] })];
  const off = placeSessions(sessions, null, { showUnlinked: false, now: NOW });
  expect(Object.values(off).flat().map((card) => card.session.sessionId).toSorted()).toEqual(["linked", "run"]);
  const on = placeSessions(sessions, null, { showUnlinked: true, now: NOW });
  expect(on.unlinked.map((card) => card.session.sessionId)).toEqual(["idle"]);
});

test("an idle session with open needs but no link shows in Needs you whatever Show unlinked says", () => {
  const sessions = [session("asks", { needs: [need] }), session("idle")];
  expect(placeSessions(sessions, null, { showUnlinked: false, now: NOW }).needs.map((card) => card.session.sessionId)).toEqual(["asks"]);
  expect(placeSessions(sessions, null, { showUnlinked: true, now: NOW }).needs.map((card) => card.session.sessionId)).toEqual(["asks"]);
});

test("Show unlinked lists the newest 30 idle unlinked sessions of the last 7 days", () => {
  const sessions = [
    ...Array.from({ length: 40 }, (_, i) => session(`s${i}`, { updated: NOW - i * 60_000 })),
    session("old", { updated: NOW - 8 * 86_400_000 }),
  ];
  const { unlinked } = placeSessions(sessions, null, { showUnlinked: true, now: NOW });
  expect(unlinked).toHaveLength(UNLINKED_MAX);
  expect(unlinked[0]!.session.sessionId).toBe("s0");
  expect(unlinked.some((card) => card.session.sessionId === "old")).toBe(false);
});

test("each column lists the newest update first", () => {
  const sessions = [session("a", { running: true, updated: NOW - 5000 }), session("b", { running: true, updated: NOW - 1000 })];
  expect(placeSessions(sessions, null, { showUnlinked: false, now: NOW }).working.map((card) => card.session.sessionId)).toEqual(["b", "a"]);
});

// ---- what a Waiting session waits on ----

test("the Waiting line says what the session waits on", () => {
  const line = (value: BoardItem) => waitsOnText(sessionLinks(session("a", { links: [link(value.number, value.kind)] }), { [key(value.number)]: value }));
  expect(line(item(1))).toBe("No review yet");
  expect(line(item(1, { review: "required", requested: ["mira"] }))).toBe("Review required · requested from mira");
  expect(line(item(1, { review: "required", requested: ["mira", "sam", "lee"] }))).toBe("Review required · requested from mira and 2 more");
  expect(line(item(1, { review: "approved" }))).toBe("Approved · waiting to merge");
  expect(line(item(1, { review: "changes" }))).toBe("Changes requested");
  expect(line(item(1, { kind: "issue" }))).toBe("Issue open, no pull request");
  expect(line(item(1, { kind: "issue", closedBy: [{ ref: `${REPO}#2`, state: "open", review: "approved" }] }))).toBe("Approved · waiting to merge");
});

test("a placed Waiting card carries its line; an open pull request wins over an open issue", () => {
  const input = session("a", { links: [link(1, "issue"), link(2)] });
  const items = { [key(1)]: item(1, { kind: "issue" }), [key(2)]: item(2, { review: "changes" }) };
  expect(placeSessions([input], items, { showUnlinked: false, now: NOW }).waiting[0]!.waitsOn).toBe("Changes requested");
});

// ---- board.items refs ----

test("the board.items refs: linked and title refs, deduped and sorted, from shown sessions only", () => {
  const sessions = [
    session("a", { title: "Ship #9", repos: [REPO], links: [link(3)], updated: NOW - 1000 }),
    session("b", { links: [link(3), link(1, "issue")], updated: NOW - 2000 }),
    session("idle-unlinked", { title: "Notes" }),
  ];
  expect(boardItemRefs(sessions, undefined, NOW)).toEqual([`${REPO}#1`, `${REPO}#3`, `${REPO}#9`]);
});

test("the board.items refs are capped at refsMax, newest sessions first", () => {
  const sessions = Array.from({ length: 120 }, (_, i) => session(`s${i}`, { links: [link(i + 1)], updated: NOW - i * 1000 }));
  const refs = boardItemRefs(sessions, undefined, NOW);
  expect(refs).toHaveLength(100);
  expect(refs).toContain(`${REPO}#1`);
  expect(refs).not.toContain(`${REPO}#101`);
});

test("Mark done needs open needs and no pending permission or form", () => {
  expect(canMarkDone(session("a", { needs: [need] }))).toBe(true);
  expect(canMarkDone(session("b", { needs: [need], asking: true }))).toBe(false);
  expect(canMarkDone(session("c", { asking: true }))).toBe(false);
});