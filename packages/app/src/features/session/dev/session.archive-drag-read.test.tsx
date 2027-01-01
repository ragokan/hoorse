// The session screen: archive and back to parent, older history on an underfilled chat, tree drag, and what is marked viewed.
//   nsh test src/features/session/dev/session.archive-drag-read.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../../testing/alerts";
import { rowOf } from "../../files/dev/rows";
import { FOLDERS, fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { TIMELINE_FIXTURE_IDS } from "../../timeline/dev/fixture";

await warmUp("./Entry.tsx", { platform: "macos", width: 1280, height: 900 });
await warmUp("./OpenReadEntry.tsx", { platform: "macos", width: 1100, height: 760 });

describe("session.archive.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const LAST_ROUTE_KEY = "@hoorse:app/last-route";

  function openRoute(route: string): Promise<App> {
    return open("./Entry.tsx", { clock: {}, platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: route } });
  }

  const lastRoute = (app: App): Record<string, unknown> | null => {
    const raw = app.storage()[LAST_ROUTE_KEY];
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  };

  /** /exit from the slash list: archives the session at once (no work stops, no subagents). */
  async function exitFromComposer(app: App) {
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/ex");
    await app.waitFor("id:composer-autocomplete-option-exit");
    await app.press("id:composer-autocomplete-option-exit");
  }

  test("a session archived on screen is replaced by a new session in its project, which is remembered", async () => {
    const app = await openRoute(fixtureIds.idle);
    await app.waitFor("id:session-composer");
    await exitFromComposer(app);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    const last = lastRoute(app);
    expect(last?.kind).toBe("new");
    expect(last?.hostId).toBe("local");
    expect(last?.folder).toBe(FOLDERS.aurora);
    expect(String(last?.draftId)).toMatch(/^archive-/);
  });

  test("Cmd+Shift+A from the composer asks only when running work stops; cancel keeps the session, confirm archives it with its subagents", async () => {
    // The sidebar feature carries the archive action's registration; the session frame leaves it
    // off unless this storage key asks for it (see Entry.tsx).
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.parent, "@hoorse:dev/session-sidebar": "1" },
    });
    await app.waitFor("id:session-composer");
    await app.waitFor("id:message-input");
    // The fixture's running child is what the question is for: the message asks about running work only.
    await app.type("id:message-input", "draft");
    cancelAlerts(app);
    await app.keyboard.press("mod+shift+a");
    await alertShown(app);
    const text = alertTexts(app).join(" ");
    expect(text).toContain("This stops the running work. Archive anyway?");
    expect(text).not.toContain("subagent");
    expect(app.shows("id:session-composer")).toBe(true);
    confirmAlerts(app);
    await app.keyboard.press("mod+shift+a");
    await alertShown(app);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
  });

  test("archiving a session whose subagents all finished asks nothing and archives the whole tree", async () => {
    // The fixture's running child is active; finish it first by emitting its execution end as the host does.
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.parent, "@hoorse:dev/session-sidebar": "1" },
    });
    await app.waitFor("id:session-composer");
    await app.host.send("dev.session-emit", {
      type: "session.execution.succeeded",
      data: { sessionID: fixtureIds.childRunning, reason: "user" },
    });
    await app.keyboard.press("mod+shift+a");
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    expect(app.dialogs()).toHaveLength(0);
  });

  test("History's read-only open keeps the archived session and isn't remembered", async () => {
    const app = await openRoute(`archived:${fixtureIds.archived}`);
    await app.waitFor("id:agent-archived-callout", { timeout: 10_000 });
    expect(app.shows("This session is archived")).toBe(true);
    expect(app.count("id:session-composer")).toBe(0);
    expect(app.count("id:new-workspace-screen")).toBe(0);
    expect(lastRoute(app)?.sessionId).not.toBe(fixtureIds.archived);
  });

  test("Unarchive in a read-only open makes it the last session; a later archive leaves", async () => {
    const app = await openRoute(`archived:${fixtureIds.archived}`);
    await app.waitFor("id:agent-unarchive", { timeout: 10_000 });
    await app.press("id:agent-unarchive");
    await app.waitFor("id:session-composer", { timeout: 10_000 });
    expect(app.count("id:agent-archived-callout")).toBe(0);
    await app.waitUntil(() => lastRoute(app)?.sessionId === fixtureIds.archived);
    // Saved as the live session: a launch reopens it without `archived`.
    expect(lastRoute(app)).toEqual({ kind: "session", hostId: "local", sessionId: fixtureIds.archived });
    await exitFromComposer(app);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    expect(lastRoute(app)?.kind).toBe("new");
    expect(lastRoute(app)?.folder).toBe(FOLDERS.aurora);
  });

  test("a plain route to an already archived session leaves it for a new session in its project", async () => {
    // History, the sidebar and the Command Center open it read-only (`archived: true`); a plain route (a deep
    // link, a notification) is a live open, so the archive exit replaces it at once.
    const app = await openRoute(fixtureIds.archived);
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    expect(app.count("id:agent-archived-callout")).toBe(0);
    expect(lastRoute(app)?.kind).toBe("new");
    expect(lastRoute(app)?.folder).toBe(FOLDERS.aurora);
  });

  test("an archived session whose project read fails waits with Retry instead of leaving folderless", async () => {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: {
        [ROUTE_KEY]: fixtureIds.archived,
        "@hoorse:dev/session-projects-fail": "1",
      },
    });
    await app.waitFor("id:archive-exit-pending", { timeout: 10_000 });
    await app.waitFor("id:agent-load-error-retry", { timeout: 10_000 });
    expect(app.texts().some((t) => t.includes("Failed to load session"))).toBe(true);
    expect(app.count("id:new-workspace-screen")).toBe(0);
    const reads = (value: string | undefined): number => {
      try {
        return (JSON.parse(value ?? "{}") as { reads?: number }).reads ?? 0;
      } catch {
        return 0;
      }
    };
    const before = reads(app.storage()["@hoorse:dev/session-projects-fail-record"]);
    await app.press("id:agent-load-error-retry");
    await app.waitUntil(() => reads(app.storage()["@hoorse:dev/session-projects-fail-record"]) > before, { timeout: 10_000 });
    // The read still fails (the probe's point): the pending screen stays, and does not navigate.
    expect(app.shows("id:archive-exit-pending")).toBe(true);
    expect(app.count("id:new-workspace-screen")).toBe(0);
    app.dispose();
  });

  test("a just-created empty chat stays on screen while its message reads temporarily return 404", async () => {
    const app = await openRoute("new");
    try {
      await app.waitFor("id:workspace-create-submit");
      await app.press("id:workspace-create-submit");
      await app.waitUntil(() => Number(app.storage()["@hoorse:dev/session-created-reads"]) >= 2);
      expect(app.shows("id:agent-not-found")).toBe(false);
      expect(app.shows("id:session-composer")).toBe(true);
      await app.host.send("dev.session-created-catch-up", null);
      await app.type("id:message-input", "The new chat is usable");
      await app.keyboard.press("enter");
      await app.waitUntil(() => app.texts().some((text) => text.includes("The new chat is usable")));
      expect(app.shows("id:agent-not-found")).toBe(false);
    } finally {
      app.dispose();
    }
  });
});

describe("session.back-to-parent.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const ARCHIVE_PARENT_KEY = "@hoorse:dev/session-archive-parent";
  const ARCHIVE_READS_KEY = "@hoorse:dev/session-archive-reads";
  const WINDOW = { platform: "macos" as const, width: 1440, height: 900 };

  /** The child opened full-screen (History's read-only open), so its pill navigates. */
  const CHILD = "archived:" + fixtureIds.childDone;

  const archiveReads = (app: App) => Number(app.storage()[ARCHIVE_READS_KEY] ?? "0");

  test("Back to parent opens an archived parent read-only and stays there", async () => {
    using app = await open("./Entry.tsx", { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: CHILD, [ARCHIVE_PARENT_KEY]: "1" } });
    // Only the archive list holds the parent: the pill appears once it is read.
    await app.waitFor("id:composer-parent-agent-pill");
    await app.press("id:composer-parent-agent-pill");
    await app.waitUntil(() => app.count("id:composer-parent-agent-pill") === 0);
    await app.waitFor("id:agent-archived-callout");
    // Long enough for the archive exit (a session archived under the user leaves the screen) to have run.
    await app.wait(400);
    expect(app.shows("id:session-screen")).toBe(true);
    expect(app.shows("id:agent-archived-callout")).toBe(true);
    expect(app.shows("id:agent-unarchive")).toBe(true);
  });

  test("the archive list is read once for a child whose parent the catalog lacks, and not for one it lists", async () => {
    {
      using app = await open("./Entry.tsx", { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: CHILD } });
      await app.waitFor("id:composer-parent-agent-pill");
      await app.wait(400);
      expect(archiveReads(app)).toBe(0);
    }
    using app = await open("./Entry.tsx", { clock: {}, ...WINDOW, storage: { [ROUTE_KEY]: CHILD, [ARCHIVE_PARENT_KEY]: "1" } });
    await app.waitFor("id:composer-parent-agent-pill");
    await app.wait(400);
    expect(archiveReads(app)).toBe(1);
  });
});

describe("session.underfilled.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";

  test("an underfilled chat loads older history until the prompt shows", async () => {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1280,
      height: 900,
      storage: {
        [ROUTE_KEY]: TIMELINE_FIXTURE_IDS.underfilledTurn,
        [FIXTURE_KEY]: JSON.stringify({ underfilledTurn: true }),
      },
    });
    await app.waitFor("id:session-composer");
    // The tail is 20 tool steps of one still-running turn: folded, they are a row or two, far
    // short of the viewport, and the prompt sits on the next older page.
    await app.waitUntil(() => app.texts().includes("Underfilled fixture prompt: load my older history."));
    app.dispose();
  });
});

describe("session.tree-drag.test", () => {
  async function sessionWithFiles(): Promise<App> {
    const app = await open("./Entry.tsx", {
      clock: {},
      platform: "macos",
      width: 1200,
      height: 900,
      storage: {
        "@hoorse:dev/session-route": "ses_tl_media",
        "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width: 1200, height: 900 } } }),
      },
    });
    await app.waitFor("id:session-screen");
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    await app.waitFor("id:file-explorer-row-0");
    return app;
  }

  /** The drag delta from the README.md row into the upper half of the chat, above the composer. */
  function deltaToTranscript(app: App) {
    const row = app.layout("label:README.md")!;
    const chat = app.layout("id:session-screen")!;
    return {
      x: chat.x + chat.width / 2 - (row.x + row.width / 2),
      y: chat.y + chat.height / 3 - (row.y + row.height / 2),
    };
  }

  test("dragging a tree file row over the transcript previews, highlights, and attaches on release", async () => {
    const app = await sessionWithFiles();
    await app.waitFor("label:README.md");
    await app.dragAndHold(rowOf(app, "README.md"), deltaToTranscript(app));
    await app.waitFor("id:tree-drag-preview");
    expect(app.shows("id:file-drop-backdrop")).toBe(true);
    await app.drop();
    await app.waitFor("id:composer-file-attachment-pill");
    expect(app.texts()).toContain("README.md");
    app.dispose();
  });

  test("releasing a tree drag elsewhere, or pressing Escape mid-drag, attaches nothing", async () => {
    const app = await sessionWithFiles();
    await app.waitFor("label:README.md");
    await app.dragAndHold(rowOf(app, "README.md"), { x: 30, y: 40 });
    await app.waitFor("id:tree-drag-preview");
    await app.drop();
    await app.waitUntil(() => !app.shows("id:tree-drag-preview"));
    expect(app.shows("id:composer-file-attachment-pill")).toBe(false);

    await app.dragAndHold(rowOf(app, "README.md"), deltaToTranscript(app));
    await app.waitFor("id:tree-drag-preview");
    await app.keyboard.press("escape");
    await app.drop();
    await app.waitUntil(() => !app.shows("id:tree-drag-preview"));
    expect(app.shows("id:composer-file-attachment-pill")).toBe(false);
    app.dispose();
  });

  test("closing Files during a tree drag ends it: nothing stays on screen after the release and nothing attaches", async () => {
    const app = await sessionWithFiles();
    await app.waitFor("label:README.md");
    await app.dragAndHold(rowOf(app, "README.md"), deltaToTranscript(app));
    await app.waitFor("id:tree-drag-preview");
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane", { state: "gone" });
    await app.waitFor("id:tree-drag-preview", { state: "gone" });
    await app.drop();
    await app.waitFor("id:file-drop-backdrop", { state: "gone" });
    expect(app.shows("id:composer-file-attachment-pill")).toBe(false);
    // Opened again, Files does not bring a stale drag back.
    await app.keyboard.press("mod+l");
    await app.waitFor("id:file-explorer-pane");
    expect(app.shows("id:tree-drag-preview")).toBe(false);
    expect(app.shows("id:file-drop-backdrop")).toBe(false);
    app.dispose();
  });
});

describe("open-read.test", () => {
  const ENTRY = "./OpenReadEntry.tsx";

  // The real clock: on a manual clock the first view is never sent (its waitUntil ran out), so these two keep real waits.
  const WINDOW = { platform: "macos" as const, width: 1100, height: 760 };

  const REVIEW = "ses_fx_review";
  const FAILED = "ses_fx_failed";
  const route = (sessionId: string) => JSON.stringify({ kind: "session", hostId: "local", sessionId });

  const views = (app: { texts(): string[] }) =>
    (app.texts().find((t) => t.startsWith("views:")) ?? "views:").slice("views:".length).split(",").filter(Boolean);

  const viewed = (app: { texts(): string[] }, id: string) => views(app).filter((v) => v.startsWith(`${id}@`));

  test("the open chat is viewed up to its completion, again after a return to the app, not while hidden", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": route(REVIEW) } });
    await app.waitFor("id:views");
    await app.waitUntil(() => viewed(app, REVIEW).length === 1);

    // Hidden, a later completion waits; it is viewed once the app is back.
    await app.setLifecycle("background");
    await app.press("id:finish-review");
    await app.wait(300);
    expect(viewed(app, REVIEW).length).toBe(1);
    await app.setLifecycle("active");
    await app.waitUntil(() => viewed(app, REVIEW).length === 2);

    // While it shows, the next one is viewed at once.
    await app.press("id:finish-review");
    await app.waitUntil(() => viewed(app, REVIEW).length === 3);
    app.dispose();
  });

  test("only the routed session is viewed, and not while its host is offline", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app/last-route": route(REVIEW) } });
    await app.waitFor("id:views");
    await app.waitUntil(() => viewed(app, REVIEW).length === 1);
    await app.press("id:go-history");
    await app.press("id:finish-review");
    await app.wait(300);
    expect(viewed(app, REVIEW).length).toBe(1);
    expect(viewed(app, FAILED)).toEqual([]);

    await app.press("id:go-failed");
    await app.waitUntil(() => viewed(app, FAILED).length === 1);
    await app.press("id:offline");
    await app.press("id:finish-failed");
    await app.wait(300);
    expect(viewed(app, FAILED).length).toBe(1);
    await app.press("id:online");
    await app.waitUntil(() => viewed(app, FAILED).length === 2);
    expect(viewed(app, REVIEW).length).toBe(1);
    app.dispose();
  });
});
