// The session screen: its sync toasts and offline behaviour, header, menu, side panel and deletion.
//   nsh test src/features/session/dev/session.screen.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { FOLDERS, fixtureIds } from "../../../core/fixtures";

describe("session.sync.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const SYNC_KEY = "@hoorse:dev/session-sync";
  const MEDIA = "ses_tl_media";
  const LAST = "Write the changelog entry.";

  async function session(pageDelay = 0): Promise<App> {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      clock: {},
      storage: { [ROUTE_KEY]: MEDIA, [SYNC_KEY]: String(pageDelay) },
    });
    await app.waitFor("id:session-screen");
    return app;
  }

  /** A session on `route` with the sync controls in the sidebar. */
  async function onRoute(route: string): Promise<App> {
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: route, [SYNC_KEY]: "0" },
    });
    await app.waitFor("id:session-screen");
    return app;
  }

  /** The sync toasts on screen. */
  const toasts = (app: App) => ["loading", "reconnecting", "updating"].filter((state) => app.count(`id:agent-${state}-toast`) > 0);

  test("a first read shows Loading conversation at once, until the chat shows its history", async () => {
    const app = await session(3000);
    await app.waitFor("id:agent-loading-toast", { timeout: 1000 });
    expect(app.shows("Loading conversation")).toBe(true);
    expect(app.shows(LAST)).toBe(false);
    await app.waitFor(`text:${LAST}`, { timeout: 10_000 });
    await app.waitUntil(() => toasts(app).length === 0);
  });

  test("a lost event stream shows Reconnecting at once, through the catch-up after it", async () => {
    const app = await session();
    await app.waitFor(`text:${LAST}`);
    expect(toasts(app)).toEqual([]);
    await app.press("id:dev-slow-pages");
    await app.press("id:dev-stream-drop");
    await app.waitFor("id:agent-reconnecting-toast", { timeout: 100 });
    expect(app.shows("Reconnecting")).toBe(true);
    // Back: the catch-up read (5 s) keeps the one Reconnecting toast.
    await app.press("id:dev-stream-back");
    await app.clock!.runFor(2_000);
    expect(toasts(app)).toEqual(["reconnecting"]);
    await app.waitUntil(() => toasts(app).length === 0, { timeout: 10_000 });
    expect(app.shows(LAST)).toBe(true);
  });

  test("a repair the host starts is quiet: Updating messages only once it outlasts 3 s", async () => {
    const app = await session();
    await app.waitFor(`text:${LAST}`);
    await app.press("id:dev-slow-pages");
    await app.press("id:dev-stream-overflow");
    await app.clock!.runFor(2_500);
    expect(toasts(app)).toEqual([]);
    await app.clock!.runFor(1_000);
    expect(toasts(app)).toEqual(["updating"]);
    expect(app.shows("Updating messages")).toBe(true);
    await app.waitUntil(() => toasts(app).length === 0, { timeout: 10_000 });
  });

  test("a host that goes offline shows Reconnecting until it is back", async () => {
    const app = await session();
    await app.waitFor(`text:${LAST}`);
    await app.press("id:dev-host-offline");
    await app.waitFor("id:agent-reconnecting-toast", { timeout: 100 });
    await app.press("id:dev-host-online");
    await app.waitUntil(() => toasts(app).length === 0, { timeout: 10_000 });
  });

  test("a read the connection ended is no failure: the chat stays and reads again once the host is back", async () => {
    const app = await session();
    await app.waitFor(`text:${LAST}`);
    await app.press("id:dev-drop-read");
    await app.press("id:dev-stream-overflow");
    await app.waitFor("id:agent-reconnecting-toast", { timeout: 1000 });
    await app.clock!.runFor(1_000);
    expect(app.count("id:agent-load-error")).toBe(0);
    expect(app.shows(LAST)).toBe(true);
    await app.press("id:dev-host-online");
    await app.waitUntil(() => toasts(app).length === 0, { timeout: 10_000 });
    expect(app.count("id:agent-load-error")).toBe(0);
    expect(app.shows(LAST)).toBe(true);
  });

  test("a draft survives the host going offline and sends when it returns", async () => {
    const app = await onRoute(fixtureIds.idle);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Draft across the outage");
    await app.waitFor("id:message-input-send-button");
    await app.press("id:dev-host-offline");
    await app.waitFor("id:agent-reconnecting-toast");
    expect(app.value("id:message-input")).toBe("Draft across the outage");
    // Send is unavailable while offline, so the draft cannot leave without the host.
    expect(app.enabled("id:message-input-send-button")).toBe(false);
    await app.press("id:dev-host-online");
    await app.waitUntil(() => app.enabled("id:message-input-send-button"));
    expect(app.value("id:message-input")).toBe("Draft across the outage");
    await app.press("id:message-input-send-button");
    await app.waitUntil(() => app.value("id:message-input") === "");
    await app.waitFor("text:Draft across the outage");
    app.dispose();
  });

  test("a permission request stays pending while the host is offline and answers after it returns", async () => {
    const app = await onRoute(fixtureIds.needsPermission);
    await app.waitFor("id:permission-request-card");
    await app.press("id:dev-host-offline");
    await app.waitFor("id:agent-reconnecting-toast");
    expect(app.enabled("id:permission-request-accept")).toBe(false);
    expect(app.count("id:permission-request-card")).toBe(1);
    await app.press("id:dev-host-online");
    await app.waitUntil(() => app.enabled("id:permission-request-accept"));
    await app.press("id:permission-request-accept");
    await app.waitFor("id:permission-request-card", { state: "gone" });
    app.dispose();
  });

  test("a question answer survives the host going offline and pages on after it returns", async () => {
    const app = await onRoute(fixtureIds.needsAnswer);
    await app.waitFor("id:question-form-card");
    await app.press("label:Redis");
    await app.type("id:question-form-input", "My own note");
    await app.waitUntil(() => app.enabled("id:question-form-primary-action"));
    await app.press("id:dev-host-offline");
    await app.waitFor("id:agent-reconnecting-toast");
    expect(app.shows("text:Reconnect to the host to answer.")).toBe(true);
    expect(app.enabled("id:question-form-primary-action")).toBe(false);
    expect(app.value("id:question-form-input")).toBe("My own note");
    await app.press("id:dev-host-online");
    await app.waitUntil(() => app.enabled("id:question-form-primary-action"));
    expect(app.value("id:question-form-input")).toBe("My own note");
    await app.press("id:question-form-primary-action");
    await app.waitFor("text:Which invalidation signals apply?");
    app.dispose();
  });
});

describe("session.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";

  function openRoute(route: string) {
    return open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage: { [ROUTE_KEY]: route } });
  }

  async function session(route: string = fixtureIds.longTimeline) {
    const app = await openRoute(route);
    await app.waitFor("id:session-screen");
    return app;
  }

  test("the header names the session and its folder; the stream with the pending permission at its end and the composer show", async () => {
    const app = await session();
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    await app.waitFor("id:workspace-header-title");
    const texts = app.texts();
    expect(texts[0]).toBe("Harden the webhook dispatcher");
    expect(texts[1]).toBe("harbor-api");
    expect(app.count("id:workspace-header-subtitle")).toBe(1);
    expect(app.count("id:session-composer")).toBe(1);
    await app.waitFor("id:permission-request-card");
    expect(app.shows("Edit files")).toBe(true);
    // The card ends the transcript (`renderLiveAuxiliaryNode`), above the composer, not in its column.
    expect(app.count("id:agent-stream-pending-requests >> id:permission-request-card")).toBe(1);
    expect(app.count("id:session-composer >> id:permission-request-card")).toBe(0);
    const card = app.layout("id:permission-request-card")!;
    const composer = app.layout("id:session-composer")!;
    expect(card.y + card.height).toBeLessThanOrEqual(composer.y);
    // Docked as in the mockup (`.dock`): 8 over the pills, or over the composer without them (the pills' clearance).
    const bar = app.count("id:composer-track-bar") > 0 ? app.layout("id:composer-track-bar")! : null;
    expect((bar ? bar.y : composer.y) - (card.y + card.height)).toBe(8);
  });

  test("the header menu copies the session ID, folder path and git branch", async () => {
    const app = await session();
    await app.waitFor("id:workspace-header-title");
    await app.press("id:workspace-header-menu-trigger");
    await app.waitFor("id:workspace-header-menu");
    expect(app.shows("Copy folder path")).toBe(true);
    expect(app.shows("Copy session ID")).toBe(true);
    // Each copy item leads with its own glyph, not the same copy icon three times.
    expect(app.shows("id:workspace-header-copy-path-folder-icon")).toBe(true);
    expect(app.shows("id:workspace-header-copy-branch-name-git-branch-icon")).toBe(true);
    expect(app.shows("id:workspace-header-copy-session-id-hash-icon")).toBe(true);
    await app.press("text:Copy session ID");
    await app.waitUntil(() => app.clipboard() === fixtureIds.longTimeline);
    await app.waitFor("text:Copied session ID");
    await app.press("id:workspace-header-menu-trigger");
    await app.press("text:Copy folder path");
    await app.waitUntil(() => (app.clipboard() ?? "").startsWith("/"));
    await app.waitFor("text:Copied path");
    // useVcsInfo: the folder's current branch (the fixture repository's `main`).
    await app.press("id:workspace-header-menu-trigger");
    await app.waitFor("id:workspace-header-copy-branch-name");
    await app.press("text:Copy branch name");
    await app.waitUntil(() => app.clipboard() === "main");
    await app.waitFor("text:Copied branch name");
  });

  test("the side panel toggle opens the session's side panel", async () => {
    const app = await session();
    await app.waitFor("id:side-panel-toggle");
    const shown = app.count("id:side-panel");
    await app.press("id:side-panel-toggle");
    await app.waitUntil(() => app.count("id:side-panel") !== shown);
  });

  test("a tool call's file opens in the side panel", async () => {
    const app = await session();
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    const last = `id:tool-call-badge-header >> nth=${app.count("id:tool-call-badge-header") - 1}`;
    await app.hover(last);
    await app.press(`id:tool-call-open-file >> nth=${app.count("id:tool-call-open-file") - 1}`);
    await app.waitFor("id:side-panel");
    await app.waitFor("text:backoff.ts");
  });

  test("accepting the pending permission removes it", async () => {
    const app = await session();
    await app.waitFor("id:permission-request-card");
    await app.press("id:permission-request-accept");
    await app.waitFor("id:permission-request-card", { state: "gone" });
  });

  test("a sent prompt shows in the stream", async () => {
    const app = await session(fixtureIds.idle);
    await app.waitFor("id:session-composer");
    await app.waitFor("id:agent-stream-list");
    await app.type("id:message-input", "Check the retry metrics.");
    await app.keyboard.press("enter");
    await app.waitFor("text:Check the retry metrics.", { timeout: 10_000 });
  });

  test("a session the host doesn't have says so", async () => {
    const app = await session("ses_fx_does_not_exist");
    await app.waitFor("id:agent-not-found", { timeout: 10_000 });
    expect(app.shows("Session not found")).toBe(true);
    expect(app.count("id:agent-not-found-new-session")).toBe(1);
  });

  test("a session deleted while open, with its transcript held, says it is not found", async () => {
    const app = await session();
    // The transcript is on screen and kept after the host answers its reads with not found.
    await app.waitFor("text:Finish the loop conversion and run the whole suite.");
    expect(app.shows("Session not found")).toBe(false);
    await app.host.send("dev.session-delete", { sessionID: fixtureIds.longTimeline });
    await app.waitFor("id:agent-not-found", { timeout: 5_000 });
    expect(app.shows("Session not found")).toBe(true);
    expect(app.count("id:agent-not-found-new-session")).toBe(1);
    expect(app.count("id:session-composer")).toBe(0);
  });

  test("a session deleted elsewhere while its permission card is open clears the card and New session opens", async () => {
    const app = await session(fixtureIds.needsPermission);
    await app.waitFor("id:permission-request-card");
    await app.host.send("dev.session-delete", { sessionID: fixtureIds.needsPermission });
    await app.waitFor("id:agent-not-found", { timeout: 5_000 });
    expect(app.count("id:permission-request-card")).toBe(0);
    expect(app.count("id:session-composer")).toBe(0);
    await app.press("id:agent-not-found-new-session");
    await app.waitFor("id:new-workspace-screen", { timeout: 10_000 });
    app.dispose();
  });

  test("a host this device doesn't have says so", async () => {
    const app = await openRoute("nowhere/ses_x");
    await app.waitFor("text:Cannot open this session because nowhere is not configured on this device.");
  });

  test("Move to background settles the running shell row as Backgrounded", async () => {
    const app = await session("ses_tl_live_shell");
    await app.waitFor("text:bun test --watch");
    await app.waitFor("id:move-to-background");
    await app.press("id:move-to-background");
    await app.waitFor("id:move-to-background", { state: "gone" });
    await app.waitFor("text:Shell · Backgrounded", { timeout: 10_000 });
    app.dispose();
  });

  test("the session and folder headers carry the shell's Open in Zed button, which opens the folder (FolderEditorButtons)", async () => {
    const RECORD = "@hoorse:dev/session-editors-record";
    const launches = (app: Awaited<ReturnType<typeof open>>) => JSON.parse(app.storage()[RECORD] ?? "[]") as string[];
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: fixtureIds.longTimeline, "@hoorse:dev/session-editors": "1" },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:folder-open-in-zed");
    // One Open in Zed button at the header's right edge, and no other editor button in its group.
    expect(app.count("id:folder-open-in-zed")).toBe(1);
    expect(app.count("id:folder-editor-buttons >> role:button")).toBe(1);
    await app.press("id:folder-open-in-zed");
    await app.waitUntil(() => launches(app).length > 0);
    app.dispose();

    const folder = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: `folder:${FOLDERS.aurora}`, "@hoorse:dev/session-editors": "1" },
    });
    await folder.waitFor("id:folder-screen");
    await folder.waitFor("id:folder-open-in-zed");
    await folder.press("id:folder-open-in-zed");
    await folder.waitUntil(() => launches(folder).some((entry) => entry.includes(FOLDERS.aurora)));
  });
});
