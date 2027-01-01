// The folder screen: its header, side panel and gates.
//   nsh test src/features/session/dev/session.folder.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";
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
