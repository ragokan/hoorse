// Merged in a test shrink (app-features-a): each former file keeps its tests under its own describe.
// Run: nsh test src/features/session/dev/session.entry-a.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { FOLDERS, fixtureIds } from "../../../core/fixtures";
import { resolveWorkspaceRouteState } from "../folder-route-state";

describe("folder.test", () => {
  const ROUTE_KEY = "@hoorse:dev/session-route";
  const FIXTURE_KEY = "@hoorse:dev/session-fixture";
  const FOLDER_LOCATION = "GET /api/location";

  function openRoute(route: string, options: Record<string, unknown> = {}): Promise<App> {
    return open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      storage: { [ROUTE_KEY]: route, [FIXTURE_KEY]: JSON.stringify(options) },
    });
  }

  async function folder(path: string, options: Record<string, unknown> = {}): Promise<App> {
    const app = await openRoute(`folder:${path}`, options);
    await app.waitFor("id:folder-screen");
    return app;
  }

  const base = { hostName: "studio", lastError: null, error: null } as const;

  test("the route state: ready, reconnecting with the folder, else the gate's reason", () => {
    const online = { ...base, connectionStatus: "online" as const };
    expect(resolveWorkspaceRouteState({ ...online, dataAvailable: true, loading: false, missing: false }).kind).toBe("ready");
    expect(
      resolveWorkspaceRouteState({ ...base, connectionStatus: "offline", dataAvailable: true, loading: false, missing: false }).kind,
    ).toBe("reconnecting");
    expect(
      resolveWorkspaceRouteState({ ...base, connectionStatus: "connecting", dataAvailable: false, loading: true, missing: false }).kind,
    ).toBe("unreachable");
    expect(resolveWorkspaceRouteState({ ...online, dataAvailable: false, loading: false, missing: true }).kind).toBe("missing");
    expect(resolveWorkspaceRouteState({ ...online, dataAvailable: false, loading: true, missing: false }).kind).toBe("loading");
    expect(resolveWorkspaceRouteState({ ...online, dataAvailable: false, loading: false, missing: false, error: "Nope" })).toEqual({
      kind: "recoveryInspectionFailed",
      hostName: "studio",
      error: "Nope",
    });
    // No folder, no error, not loading: the folder is gone.
    expect(resolveWorkspaceRouteState({ ...online, dataAvailable: false, loading: false, missing: false }).kind).toBe("missing");
  });

  test("a project's folder shows its name, says no session works in it and offers no composer", async () => {
    const app = await folder(FOLDERS.aurora);
    await app.waitFor("id:workspace-chat-agentless");
    expect(app.accessibility("id:workspace-header-title")?.name).toBe("Aurora");
    // "aurora" only repeats the title.
    expect(app.count("id:workspace-header-subtitle")).toBe(0);
    expect(app.shows("text:No session is working in this folder.")).toBe(true);
    expect(app.count("id:session-composer")).toBe(0);
    expect(app.count("id:folder-header")).toBe(1);
    expect(app.count("id:workspace-chat-loading")).toBe(0);
  });

  test("a project named apart from its folder shows the folder's name after it", async () => {
    const app = await folder(FOLDERS.lab);
    await app.waitFor("id:workspace-header-subtitle");
    expect(app.accessibility("id:workspace-header-title")?.name).toBe("Signal Lab");
    expect(app.accessibility("id:workspace-header-subtitle")?.name).toBe("signal-lab");
  });

  test("a folder that is not its project's own is named for itself", async () => {
    const app = await folder(FOLDERS.auroraWorktree);
    await app.waitFor("id:workspace-chat-agentless");
    expect(app.accessibility("id:workspace-header-title")?.name).toBe("feature-retry");
  });

  test("the header menu copies the folder path and its branch, with no session items", async () => {
    const app = await folder(FOLDERS.aurora);
    await app.press("id:workspace-header-menu-trigger");
    await app.waitFor("id:workspace-header-copy-path");
    expect(app.shows("Copy folder path")).toBe(true);
    expect(app.count("text:Copy session ID")).toBe(0);
    await app.press("text:Copy folder path");
    await app.waitUntil(() => app.clipboard() === FOLDERS.aurora);
    await app.waitFor("text:Copied Folder path");
    // useVcsInfo: the folder's current branch (the fixture repository's `main`).
    await app.press("id:workspace-header-menu-trigger");
    await app.waitFor("id:workspace-header-copy-branch-name");
    await app.press("text:Copy branch name");
    await app.waitUntil(() => app.clipboard() === "main");
    await app.waitFor("text:Copied Branch name");
  });

  test("a folder whose branch read fails offers no Copy branch name", async () => {
    const app = await folder(FOLDERS.aurora, { failures: { "GET /api/vcs": "vcs unavailable" } });
    await app.press("id:workspace-header-menu-trigger");
    await app.waitFor("id:workspace-header-copy-path");
    await app.wait(300);
    expect(app.count("id:workspace-header-copy-branch-name")).toBe(0);
  });

  test("the side panel toggle opens the folder's side panel", async () => {
    const app = await folder(FOLDERS.aurora);
    await app.waitFor("id:side-panel-toggle");
    const shown = app.count("id:side-panel");
    await app.press("id:side-panel-toggle");
    await app.waitUntil(() => app.count("id:side-panel") !== shown);
  });

  test("a folder that no longer exists says so; Back leaves it", async () => {
    const app = await openRoute(`folder:${FOLDERS.aurora}`, { missingFolders: [FOLDERS.aurora] });
    await app.waitFor("id:workspace-route-missing");
    expect(app.shows("text:Workspace unavailable")).toBe(true);
    expect(app.shows("text:This folder no longer exists.")).toBe(true);
    expect(app.count("id:folder-screen")).toBe(0);
    expect(app.count("id:workspace-route-gate")).toBe(1);
    // Back leads to the landing route: New session on the host.
    await app.press("id:workspace-route-back");
    await app.waitFor("id:new-workspace-screen");
  });

  test("a folder the host does not know is missing", async () => {
    const app = await openRoute(`folder:${FOLDERS.aurora}/nowhere`);
    await app.waitFor("id:workspace-route-missing");
  });

  test("a failed read says so, with Retry and Back", async () => {
    const app = await openRoute(`folder:${FOLDERS.aurora}`, { failures: { [FOLDER_LOCATION]: "The daemon is busy." } });
    await app.waitFor("id:workspace-route-failed");
    expect(app.shows("text:Couldn't check workspace")).toBe(true);
    expect(app.accessibility("id:workspace-route-error")?.name).toMatch(/The daemon is busy\./);
    await app.press("id:workspace-route-retry");
    await app.waitFor("id:workspace-route-failed");
    expect(app.count("id:workspace-route-back")).toBe(1);
  });

  test("an offline host shows WorkspaceUnreachable; Retry brings the folder", async () => {
    const app = await openRoute(`folder:${FOLDERS.aurora}`, { offline: true });
    await app.waitFor("id:workspace-unreachable");
    expect(app.accessibility("id:workspace-unreachable-title")?.name).toBe("studio is offline");
    expect(app.shows("text:Host status: Offline")).toBe(true);
    expect(app.count("id:workspace-unreachable-manage-host")).toBe(1);
    await app.press("id:workspace-unreachable-retry");
    await app.waitFor("id:folder-screen");
    await app.waitFor("id:workspace-chat-agentless");
  });

  test("the gate renders without the side panel, which shows again with the folder", async () => {
    // The folder's side panel was left open.
    const panels = { [`local\u0000${FOLDERS.aurora}\u0000`]: { tabs: [], activeTabId: "files", previewTabId: null, open: true } };
    const app = await open("./Entry.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      storage: {
        [ROUTE_KEY]: `folder:${FOLDERS.aurora}`,
        [FIXTURE_KEY]: JSON.stringify({ offline: true }),
        "@hoorse:app/side-panel": JSON.stringify({ version: 1, width: 400, panels }),
      },
    });
    await app.waitFor("id:workspace-unreachable");
    await app.wait(200);
    expect(app.count("id:side-panel")).toBe(0);
    await app.press("id:workspace-unreachable-retry");
    await app.waitFor("id:folder-screen");
    await app.waitFor("id:side-panel");
  });

  test("focus mode swaps the folder's header for the exit bar", async () => {
    const app = await folder(FOLDERS.aurora);
    await app.waitFor("id:workspace-header-title");
    await app.keyboard.press("mod+shift+f");
    await app.waitFor("id:workspace-exit-focus-mode");
    expect(app.count("id:workspace-header-title")).toBe(0);
    await app.press("id:workspace-exit-focus-mode");
    await app.waitFor("id:workspace-header-title");
    expect(app.count("id:workspace-focus-mode-bar")).toBe(0);
  });

  test("Manage host opens the host's settings", async () => {
    const app = await openRoute(`folder:${FOLDERS.aurora}`, { offline: true });
    await app.press("id:workspace-unreachable-manage-host");
    // This harness installs no settings screen: the route's placeholder (app/screens/placeholders.tsx) shows.
    await app.waitFor("id:settings-hosts");
  });

  test("a session on an offline host shows WorkspaceUnreachable too", async () => {
    // The fake answers while its link reads offline: the session's first read fails, as it would offline.
    const app = await openRoute("ses_not_listed", {
      offline: true,
      failures: { "GET /api/session/ses_not_listed/message": "The host is not connected." },
    });
    await app.waitFor("id:session-screen");
    await app.waitFor("id:workspace-unreachable");
    expect(app.accessibility("id:workspace-unreachable-title")?.name).toBe("studio is offline");
    expect(app.count("id:workspace-unreachable-retry")).toBe(1);
    // Retry reconnects: the host then says it has no such session.
    await app.press("id:workspace-unreachable-retry");
    await app.waitFor("id:agent-not-found");
  });
});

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
