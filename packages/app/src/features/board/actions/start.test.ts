// Start session from a Board item: which folder holds the repository (the pick order, a nested checkout, no worktree folders), and
// the session it creates: up front, linked in its Work card before it opens, its composer filled and not sent.
//   nsh test src/features/board/actions/start.test.ts
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { readWork } from "@hoorse/protocol/work";
import { route } from "../../../app";
import { createFixtureCore, FakeCallError, FOLDERS, fixtureTransport } from "../../../core/fixtures";
import { until } from "../../../core/ext/test-support";
import type { HostStore } from "../../../core";
import { toast } from "../../../ui";
import { DRAFT_STORAGE_PREFIX, draftKey, resetComposerDrafts, sessionDraft } from "../../composer/draft";
import { ISSUE, installActionsFixture, PULL, type ActionsFixtureOptions } from "../dev/actions-fixture";
import { boardPrefs, updateBoardPrefs } from "../prefs";
import { askedFolders, ensureFolders, foldersLoading, repoOfRef } from "../folders";
import {
  bindStartCore,
  parentLabel,
  rankStartFolders,
  sessionTitle,
  startPrompt,
  startSession,
  startTarget,
} from "./start";

const REPO = "northwind/aurora";
const NESTED = `${FOLDERS.aurora}/web`;

async function ready(options?: ActionsFixtureOptions) {
  const core = createFixtureCore({ offlineHost: false });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  // Ahead of the fixture's handler: what the app showed, and how many sessions existed, when the link request arrived.
  const atLink: { route?: unknown; sessions?: number } = {};
  fake.addRpcHandler((method) => {
    if (method === "board.link") {
      atLink.route = route();
      atLink.sessions = fake.calls.filter((call) => call.method === "POST" && call.path === "/api/session").length;
    }
    return undefined;
  });
  const board = installActionsFixture(fake, options);
  bindStartCore(core);
  updateBoardPrefs({ startFolders: {} });
  return { core, host, fake, board, atLink };
}

async function mapped(host: HostStore) {
  ensureFolders(host);
  await until(() => !foldersLoading(host), "the folder map");
}

// ---- the pick ----

const MAP = { "/h/aurora": [REPO, "northwind/other"], "/h/aurora/web": [REPO], "/h/harbor": ["northwind/harbor-api"] };

test("the wrapper beats the nested checkout when nothing else decides, and a repository nobody holds has no candidate", () => {
  expect(rankStartFolders({ repos: MAP, repo: REPO })).toEqual(["/h/aurora", "/h/aurora/web"]);
  expect(rankStartFolders({ repos: MAP, repo: "northwind/harbor-api" })).toEqual(["/h/harbor"]);
  expect(rankStartFolders({ repos: MAP, repo: "nobody/holds-it" })).toEqual([]);
  // The map lists lower-cased names; the item's repository keeps its case.
  expect(rankStartFolders({ repos: MAP, repo: "Northwind/Aurora" })).toEqual(["/h/aurora", "/h/aurora/web"]);
});

test("the folder with the newest session beats the shorter path, and the remembered folder beats both", () => {
  const newest = new Map([
    ["/h/aurora", 1_000],
    ["/h/aurora/web", 2_000],
  ]);
  expect(rankStartFolders({ repos: MAP, repo: REPO, newest })).toEqual(["/h/aurora/web", "/h/aurora"]);
  expect(rankStartFolders({ repos: MAP, repo: REPO, newest, remembered: "/h/aurora" })).toEqual(["/h/aurora", "/h/aurora/web"]);
  // A remembered folder that no longer holds the repository is no candidate.
  expect(rankStartFolders({ repos: MAP, repo: REPO, newest, remembered: "/h/harbor" })).toEqual(["/h/aurora/web", "/h/aurora"]);
});

test("the folders asked are the visible projects and the newest sessions' folders, never a worktree, the root, or more than 64", () => {
  const projects = [
    { id: "a", canonical: "/h/a", sandboxes: ["/h/a-worktrees/x"] },
    { id: "b", canonical: "/h/b", sandboxes: [] },
  ];
  expect(
    askedFolders({ projects, visible: ["/h/a", "/h/b", "/"], sessionFolders: ["/h/a-worktrees/x", "/h/a-worktrees/x/src", "/h/scratch", "/h/b"] }),
  ).toEqual(["/h/a", "/h/b", "/h/scratch"]);
  const many = Array.from({ length: 70 }, (_, index) => `/h/p${index}`);
  expect(askedFolders({ projects: [], visible: many, sessionFolders: ["/h/late"] })).toHaveLength(64);
});

test("the pieces of a start: repository of a ref, a clipped title, the prompt for an issue and a pull request, a parent label", () => {
  expect(repoOfRef("Northwind/Aurora#387")).toBe(REPO);
  expect(sessionTitle(ISSUE).startsWith("#387 Set the Vercel project's Root Directory")).toBe(true);
  const long = sessionTitle({ number: 12, title: "x".repeat(200) });
  expect(long).toHaveLength(80);
  expect(long.endsWith("…")).toBe(true);
  expect(startPrompt(ISSUE)).toBe(
    "Pick up #387 (https://github.com/northwind/aurora/issues/387). Read it and its comments with gh, then work on it.",
  );
  expect(startPrompt(PULL)).toBe(
    "Pick up #702 (https://github.com/northwind/aurora/pull/702). Read it, its review comments and its checks with gh, then work on it.",
  );
  expect(parentLabel("/Users/demo/code/aurora")).toBe("~/code");
  expect(parentLabel("/srv/builds/ingest")).toBe("/srv/builds");
});

test("the host's folder map comes from board.folders once, covers the nested checkout of a new session, and leaves worktrees out", async () => {
  const { core, host, board } = await ready();
  await mapped(host);
  expect(board.calls.map((call) => call.method)).toEqual(["board.folders"]);
  const asked: string[] = board.calls[0]!.input.folders;
  expect(asked).toContain(FOLDERS.aurora);
  expect(asked).toContain(FOLDERS.harbor);
  expect(asked).not.toContain(FOLDERS.auroraWorktree);
  expect(asked).not.toContain("/");
  // The wrapper is the only candidate while no session lives in the nested checkout; it holds the repository through it.
  expect(startTarget(host, REPO)).toEqual({ folder: FOLDERS.aurora, candidates: [FOLDERS.aurora], loading: false });
  // Asking again within 5 minutes costs nothing.
  ensureFolders(host);
  expect(board.calls).toHaveLength(1);
  // A session in the nested checkout puts its folder in the next ask, and it is the newest session's folder.
  await host.createSession({ directory: NESTED });
  ensureFolders(host);
  await until(() => board.calls.length === 2, "the second ask");
  await until(() => startTarget(host, REPO).candidates.length === 2, "the nested candidate");
  expect(startTarget(host, REPO).candidates).toEqual([NESTED, FOLDERS.aurora]);
  // The folder the user picked last for this repository on this host comes first again.
  updateBoardPrefs({ startFolders: { [`local ${REPO}`]: FOLDERS.aurora } });
  expect(startTarget(host, REPO).folder).toBe(FOLDERS.aurora);
  core.dispose();
});

test("a host that predates the Board has no folders and says so once; a failed ask is read again later", async () => {
  const { core, host, board } = await ready({ outdated: true });
  ensureFolders(host);
  await until(() => !foldersLoading(host), "the answer");
  expect(startTarget(host, REPO)).toEqual({ folder: null, candidates: [], loading: false });
  ensureFolders(host);
  expect(board.calls).toHaveLength(1);
  core.dispose();
});

// ---- the session ----

test("Start session creates the session, links the item in its Work card, fills the composer without sending, then opens it", async () => {
  const { core, host, fake, board, atLink } = await ready();
  // The order the writes reach storage in.
  const written: string[] = [];
  const setItem = Storage.setItem.bind(Storage);
  Storage.setItem = async (key: string, value: string) => {
    written.push(key);
    return setItem(key, value);
  };
  const before = route();
  const result = await startSession({ hostId: "local", folder: FOLDERS.aurora, item: ISSUE, host });
  Storage.setItem = setItem;

  expect(result.linked).toBe(true);
  expect(atLink.route).toEqual(before);
  expect(atLink.sessions).toBe(1);
  expect(route()).toEqual({ kind: "session", hostId: "local", sessionId: result.sessionId });

  // Created in the folder, titled, at Full access, with no prompt: nothing was sent.
  const created = fake.calls.find((call) => call.method === "POST" && call.path === "/api/session")!.body as any;
  expect(created.location.directory).toBe(FOLDERS.aurora);
  expect(created.title).toBe(sessionTitle(ISSUE));
  expect(created.permissions).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
  expect(fake.calls.filter((call) => /prompt|message/.test(call.path) && call.method === "POST")).toEqual([]);

  // Linked before the session opened, in its Work card.
  expect(board.calls.map((call) => call.method)).toContain("board.link");
  expect(board.calls.find((call) => call.method === "board.link")!.input).toEqual({
    sessionID: result.sessionId,
    ref: ISSUE.ref,
    kind: "issue",
    title: ISSUE.title,
  });
  expect(readWork(host.session(result.sessionId)!)?.links.map((link) => link.ref)).toEqual([ISSUE.ref]);

  // The draft reached storage before the route moved to the session; a composer opening it finds the text, unsent.
  expect(written).toContain(DRAFT_STORAGE_PREFIX + draftKey("local", result.sessionId));
  const sent: string[] = [];
  const draft = sessionDraft("local", result.sessionId, async (input) => void sent.push(input.text));
  await draft.ready;
  expect(draft.text()).toBe(startPrompt(ISSUE));
  expect(draft.getSnapshot().submission.kind).toBe("idle");
  expect(sent).toEqual([]);
  resetComposerDrafts();
  await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", result.sessionId));
  core.dispose();
});

test("a link the plugin refuses leaves the session, the prompt and the route, and says so in a toast", async () => {
  const { core, host, board } = await ready({ linkRefused: "GitHub is unreachable" });
  const result = await startSession({ hostId: "local", folder: FOLDERS.harbor, item: ISSUE, host });
  expect(result.linked).toBe(false);
  expect(host.session(result.sessionId)).toBeDefined();
  expect(readWork(host.session(result.sessionId)!)).toBeNull();
  expect(board.calls.map((call) => call.method)).toEqual(["board.link"]);
  expect(String(toast.current()?.message)).toBe("Couldn't link #387 in the Work card: GitHub is unreachable");
  expect(route()).toEqual({ kind: "session", hostId: "local", sessionId: result.sessionId });
  const draft = sessionDraft("local", result.sessionId, async () => undefined);
  await draft.ready;
  expect(draft.text()).toBe(startPrompt(ISSUE));
  resetComposerDrafts();
  await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", result.sessionId));
  toast.dismiss();
  core.dispose();
});

test("an older plugin still gets its session, with a toast that the Board needs an update", async () => {
  const { core, host } = await ready({ outdated: true });
  const result = await startSession({ hostId: "local", folder: FOLDERS.lab, item: PULL, host });
  expect(result.linked).toBe(false);
  expect(host.session(result.sessionId)).toBeDefined();
  expect(String(toast.current()?.message)).toBe("Couldn't link #702 in the Work card: Update Hoorse on this host to use the Board");
  const draft = sessionDraft("local", result.sessionId, async () => undefined);
  await draft.ready;
  expect(draft.text()).toBe(startPrompt(PULL));
  resetComposerDrafts();
  await Storage.removeItem(DRAFT_STORAGE_PREFIX + draftKey("local", result.sessionId));
  toast.dismiss();
  core.dispose();
});

test("a session that can't be created changes nothing: no link, no draft, the route stays", async () => {
  const { core, host, fake, board } = await ready();
  fake.failures.set("POST /api/session", new FakeCallError(500, { message: "Folder is read-only" }));
  const before = route();
  let failure: unknown;
  await startSession({ hostId: "local", folder: FOLDERS.aurora, item: ISSUE, host }).catch((error: unknown) => (failure = error));
  expect(failure instanceof Error).toBe(true);
  expect(board.calls).toEqual([]);
  expect(route()).toEqual(before);
  expect(boardPrefs().startFolders).toEqual({});
  core.dispose();
});

