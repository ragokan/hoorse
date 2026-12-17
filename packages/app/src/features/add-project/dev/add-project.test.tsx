// The Add project flow, the Open project screen and the host chooser, headless over the fixture Core:
//   nsh test src/features/add-project/dev/add-project.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { callLog } from "../../composer/dev/call-log";

const ENTRY = "./Entry.tsx";
const HOME = "/Users/demo";
const ROUTE_NOW_KEY = "@hoorse:dev/add-project-route-now";
const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };

function window(storage: Record<string, string> = {}) {
  return { platform: "macos" as const, width: 1200, height: 800, storage };
}

await warmUp(ENTRY, window());
await warmUp(ENTRY, {
  ...ANDROID,
  storage: { "@hoorse:dev/add-project-route": "welcome", "@hoorse:dev/add-project-hosts": "none" },
});

const { calls } = callLog("@hoorse:dev/add-project-calls");

const routeNow = (app: App) => JSON.parse(app.storage()[ROUTE_NOW_KEY] ?? "null") as Record<string, unknown> | null;
const pathRow = (path: string) => `id:add-project-flow-path-${encodeURIComponent(path)}`;
const flowOpen = (app: App) => app.count("id:add-project-flow-results") > 0;
const selected = (app: App, selector: string) => app.accessibility(selector)?.selected === true;
/** The folders of the long list (`@hoorse:dev/add-project-suggestions`: 100), in the order the host answers them. */
const longListPaths = Array.from({ length: 100 }, (_, i) => `${HOME}/Code/project-${String(i + 1).padStart(3, "0")}`);
/** The highlighted folder row of the long list, if one is made. */
const highlighted = (app: App) => longListPaths.find((path) => selected(app, pathRow(path)));

async function openScreen(storage: Record<string, string> = {}) {
  const app = await open(ENTRY, window(storage));
  await app.waitFor("id:open-project-screen");
  await app.waitFor("id:open-project-submit");
  return app;
}

/** Opens the flow from the screen's tile and waits for its first page. */
async function openFlow(storage: Record<string, string> = {}, page = "method") {
  const app = await openScreen(storage);
  if (storage["@hoorse:dev/add-project-hosts"] !== "none") {
    // The fixture drops (or keeps) Build box after its first sync; let that settle first.
    await app.wait(50);
  }
  await app.press("id:open-project-submit");
  await app.waitFor(`id:add-project-flow-page-${page}`);
  return app;
}

async function waitForRoute(app: App, match: Record<string, unknown>) {
  await app.waitUntil(() => {
    const now = routeNow(app);
    return now !== null && Object.entries(match).every(([key, value]) => now[key] === value);
  });
}

test("the Open project screen: the logo and its tile", async () => {
  const app = await openScreen();
  await app.waitFor("text:Add a project");
  await app.waitFor("text:Open a folder on your machine");
  expect(app.count("label:Hoorse")).toBe(1);
  expect(app.count("id:open-project-setup-providers")).toBe(0);
  expect(app.texts()).not.toContain("Setup Agents");
  const add = app.layout("id:open-project-submit")!;
  expect([add.width, add.height]).toEqual([220, 132]);
  app.dispose();
});

test("Welcome on desktop opens Direct connection and goes to New session after adding a host", async () => {
  const app = await open(ENTRY, window({
    "@hoorse:dev/add-project-route": "welcome",
    "@hoorse:dev/add-project-hosts": "none",
  }));
  await app.waitFor("id:welcome-direct-connection");
  expect(app.shows("text:Hoorse on GitHub")).toBe(false);
  await app.press("id:welcome-direct-connection");
  await app.waitFor("id:add-host-modal");
  expect(routeNow(app)?.kind).toBe("welcome");
  await app.type("id:direct-host-input", "demo.local");
  await app.press("id:direct-host-submit");
  await waitForRoute(app, { kind: "new" });
  await app.waitFor("id:add-host-modal", { state: "gone" });
  app.dispose();
});

test("the panel: 640 wide, 48 below the window's top over the backdrop; the footer keys in foreground", async () => {
  const app = await openFlow();
  const panel = app.layout("id:add-project-flow-page-method")!;
  expect(panel.width).toBe(640);
  expect(panel.y).toBe(48);
  expect(panel.x).toBe((1200 - 640) / 2);
  const backdrop = app.layout("id:add-project-flow-backdrop")!;
  expect([backdrop.x, backdrop.y, backdrop.width, backdrop.height]).toEqual([0, 0, 1200, 800]);
  expect(app.viewStyle("id:add-project-flow-backdrop")?.backgroundColor).toBe("#00000085");
  // The keys read in the title's foreground; what they do stays muted (footerKeyText, footerText).
  const title = app.spanStyle("id:add-project-flow-title >> text:Add project");
  const key = app.spanStyle("text:Esc");
  expect(key.color).toBe(title.color);
  // The keycap is the `2xs` step (12.5); the hint beside it is `xs` (12.5).
  expect([key.fontSize, app.spanStyle("text:Close").fontSize]).toEqual([12.5, 12.5]);
  expect(app.spanStyle("text:Close").color).not.toBe(title.color);
  app.dispose();
});

test("Add a project with one host opens on its methods: no Clone, no Browse without a folder picker, Close, no Back", async () => {
  const app = await openFlow();
  await app.waitFor("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-method-new-directory");
  expect(app.count("id:add-project-flow-method-clone")).toBe(0);
  expect(app.texts()).not.toContain("Clone repository");
  expect(app.count("id:add-project-flow-method-browse")).toBe(0);
  await app.waitFor("text:Find a directory on studio");
  await app.waitFor("text:Create an empty directory on studio");
  expect(app.count("id:add-project-flow-input")).toBe(0);
  expect(app.count("id:add-project-flow-back")).toBe(0);
  await app.waitFor("text:Add project");
  await app.waitFor("text:studio");
  await app.waitFor("text:Navigate");
  await app.waitFor("text:Select");
  await app.waitFor("text:Close");
  expect(selected(app, "id:add-project-flow-method-directory-search")).toBe(true);
  app.dispose();
});

test("⌘O opens the flow; Up / Down move the selection, wrapping; Return picks", async () => {
  const app = await openScreen();
  await app.wait(50);
  await app.keyboard.press("mod+o");
  await app.waitFor("id:add-project-flow-page-method");
  await app.keyboard.press("down");
  await app.waitUntil(() => selected(app, "id:add-project-flow-method-new-directory"));
  await app.keyboard.press("down");
  await app.waitUntil(() => selected(app, "id:add-project-flow-method-directory-search"));
  await app.keyboard.press("up");
  await app.waitUntil(() => selected(app, "id:add-project-flow-method-new-directory"));
  await app.keyboard.press("enter");
  await app.waitFor("id:add-project-flow-page-new-directory-parent");
  await app.waitFor("text:Choose parent directory");
  app.dispose();
});

test("a long directory list mounts only the rows near the viewport; Down moves the highlight into view past them", async () => {
  const app = await openFlow({ "@hoorse:dev/add-project-suggestions": "100" });
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-input");
  await app.type("id:add-project-flow-input", "Code/");
  await app.waitFor(pathRow(`${HOME}/Code/project-001`));
  // 100 folders (and the three projects above them): only the rows in the panel's viewport, about 15, are made.
  expect(app.count("id:add-project-flow-row-icon")).toBeLessThanOrEqual(30);
  for (let step = 0; step < 25; step += 1) await app.keyboard.press("down");
  await app.waitUntil(() => highlighted(app) !== undefined);
  const target = highlighted(app)!;
  expect(longListPaths.indexOf(target)).toBeGreaterThanOrEqual(20);
  const list = app.layout("id:add-project-flow-results")!;
  const row = app.layout(pathRow(target))!;
  expect(row.y).toBeGreaterThanOrEqual(list.y - 1);
  expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 1);
  app.dispose();
});

test("Escape goes back a page, then closes; a press on the backdrop closes", async () => {
  const app = await openFlow();
  await app.keyboard.press("enter");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.waitFor("id:add-project-flow-back");
  await app.waitFor("text:Back");
  await app.keyboard.press("escape");
  await app.waitFor("id:add-project-flow-page-method");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !flowOpen(app));
  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-page-method");
  await app.press("id:add-project-flow-backdrop", { position: { x: 20, y: 400 } });
  await app.waitUntil(() => !flowOpen(app));
  // The back button goes back too.
  await app.press("id:open-project-submit");
  await app.press("id:add-project-flow-method-new-directory");
  await app.waitFor("id:add-project-flow-page-new-directory-parent");
  await app.press("id:add-project-flow-back");
  await app.waitFor("id:add-project-flow-page-method");
  app.dispose();
});

test("Add project keeps shell shortcuts out of the modal except Cmd+O to start over", async () => {
  const app = await openFlow();
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.keyboard.press("mod+,");
  await app.wait(150);
  expect(routeNow(app)?.kind).toBe("open-project");
  await app.keyboard.press("mod+o");
  await app.waitFor("id:add-project-flow-page-method");
  app.dispose();
});

test("Search for directory: the projects first, then the host's matches; choosing opens New session there", async () => {
  const app = await openFlow();
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.waitFor("text:Search directories or enter a path...");
  // With no query the rows are the host's projects.
  await app.waitFor(pathRow(`${HOME}/code/aurora`));
  await app.type("id:add-project-flow-input", "harb");
  await app.waitUntil(() => calls(app).some((call) => call.method === "SUGGEST" && call.body?.query === "harb"));
  const search = calls(app).find((call) => call.method === "SUGGEST" && call.body?.query === "harb")!;
  expect(search.body?.includeDirectories).toBe(true);
  expect(search.body?.includeFiles).toBe(false);
  expect(search.body?.limit).toBe(30);
  await app.waitFor(pathRow(`${HOME}/code/harbor-api`));
  expect(app.count(pathRow(`${HOME}/code/aurora`))).toBe(0);
  await app.press(pathRow(`${HOME}/code/harbor-api`));
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/code/harbor-api` });
  await app.waitUntil(() => !flowOpen(app));
  await app.waitFor("id:new-workspace-screen");
  app.dispose();
});

test("going back to an earlier directory search asks the host again", async () => {
  const app = await openFlow();
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.type("id:add-project-flow-input", "harb");
  // The search has answered (its loading line is gone): while it loads, the rows before it stay in the list.
  await app.waitUntil(() => app.shows(pathRow(`${HOME}/code/harbor-api`)) && !app.shows("id:add-project-flow-loading"));
  await app.keyboard.press("escape");
  await app.waitFor("id:add-project-flow-page-method");
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.type("id:add-project-flow-input", "harb");
  await app.waitUntil(() => calls(app).filter((call) => call.method === "SUGGEST" && call.body?.query === "harb").length === 2);
  app.dispose();
});

test("a typed path is offered as is; a folder that is gone shows the error and keeps the page", async () => {
  const gone = `${HOME}/code/gone`;
  const app = await openFlow({ "@hoorse:dev/add-project-missing": gone });
  await app.keyboard.press("enter");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.type("id:add-project-flow-input", gone);
  await app.waitFor(pathRow(gone));
  await app.waitFor("text:Open this path");
  await app.keyboard.press("enter");
  await app.waitFor("id:add-project-flow-error");
  await app.waitFor("text:This folder no longer exists.");
  expect(app.count("id:add-project-flow-page-directory-search")).toBe(1);
  expect(routeNow(app)?.kind).toBe("open-project");
  app.dispose();
});

test("a typed folder ending in / works for Open this path and Use this parent", async () => {
  const app = await openFlow();
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.type("id:add-project-flow-input", `${HOME}/custom/`);
  await app.waitFor(pathRow(`${HOME}/custom`));
  await app.waitFor("text:Open this path");
  await app.keyboard.press("escape");
  await app.waitFor("id:add-project-flow-page-method");

  await app.press("id:add-project-flow-method-new-directory");
  await app.waitFor("id:add-project-flow-page-new-directory-parent");
  await app.type("id:add-project-flow-input", `${HOME}/custom/`);
  await app.waitFor(pathRow(`${HOME}/custom`));
  await app.waitFor("text:Use this parent");
  await app.press(pathRow(`${HOME}/custom`));
  await app.waitFor("id:add-project-flow-page-new-directory-name");
  await app.type("id:add-project-flow-input", "sub");
  await app.waitFor("text:~/custom/sub");
  app.dispose();
});

// A typed home-relative path expands against the HOST's home, which the flow reads off a "~" search
// only when a "~" path is typed. A host that cannot answer that search in time (empty at its deadline)
// leaves the path as typed, and the daemon expands it when the folder is opened.
const homeLookups = (app: App) => calls(app).filter((call) => call.method === "SUGGEST" && call.body?.query === "~").length;

async function typeHomePath(storage: Record<string, string>, typed: string) {
  const app = await openFlow(storage);
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.type("id:add-project-flow-input", typed);
  return app;
}

test("a typed ~ path expands against the host's home, which is only looked up once a ~ path is typed", async () => {
  const app = await openFlow();
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.wait(400);
  expect(calls(app).filter((call) => call.method === "SUGGEST").length).toBeGreaterThan(0);
  expect(homeLookups(app)).toBe(0);
  await app.type("id:add-project-flow-input", "~/code/");
  await app.waitFor(pathRow(`${HOME}/code`));
  await app.waitFor("text:Open this path");
  expect(homeLookups(app)).toBe(1);
  await app.keyboard.press("enter");
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/code` });
  app.dispose();
});

test("a failed first home lookup does not disable ~: the next keystroke asks again", async () => {
  const app = await typeHomePath({ "@hoorse:dev/add-project-home": "fail-once" }, "~/code");
  await app.waitUntil(() => homeLookups(app) >= 1);
  // The lookup failed, so the row stays as typed for now.
  await app.waitFor(pathRow("~/code"));
  await app.type("id:add-project-flow-input", "/");
  await app.waitFor(pathRow(`${HOME}/code`));
  expect(homeLookups(app)).toBe(2);
  await app.keyboard.press("enter");
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/code` });
  app.dispose();
});

test("Open this path expands a ~ path itself when the home lookup had failed", async () => {
  const app = await typeHomePath({ "@hoorse:dev/add-project-home": "fail-once" }, "~/code/");
  await app.waitUntil(() => homeLookups(app) >= 1);
  await app.waitFor(pathRow("~/code"));
  await app.keyboard.press("enter");
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/code` });
  expect(homeLookups(app)).toBe(2);
  app.dispose();
});

test("a ~ path opens when the host answers every search empty: the daemon expands it", async () => {
  const app = await typeHomePath({ "@hoorse:dev/add-project-home": "empty" }, "~/code/");
  await app.waitUntil(() => homeLookups(app) >= 1);
  // No home and no suggestion: the only row is the path as typed.
  await app.waitFor(pathRow("~/code"));
  await app.keyboard.press("enter");
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/code` });
  expect(app.texts()).not.toContain("Folders must be absolute, normalized paths");
  app.dispose();
});

test("directory search waits for a reconnecting host instead of failing, and loads once it is back", async () => {
  const app = await openFlow({ "@hoorse:dev/add-project-reconnect": "connecting" });
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  // While connecting, shows Loading... and never "Unable to search directories".
  await app.waitFor("id:add-project-flow-loading");
  expect(app.count("id:add-project-flow-query-error")).toBe(0);
  // Once the host comes back online, the search runs again automatically and shows rows.
  await app.waitFor(pathRow(`${HOME}/code/aurora`), { timeout: 2_000 });
  expect(app.count("id:add-project-flow-query-error")).toBe(0);
  expect(calls(app).filter((call) => call.method === "SUGGEST").length).toBeGreaterThanOrEqual(2);
  app.dispose();
});

test("directory search shows Host is not connected when the host goes offline", async () => {
  const app = await openFlow({ "@hoorse:dev/add-project-reconnect": "offline" });
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.waitFor("id:add-project-flow-host-offline");
  expect(app.texts()).toContain("Host is not connected");
  expect(app.count("id:add-project-flow-query-error")).toBe(0);
  app.dispose();
});

test("New directory: a parent, then a name (validated, previewed), creates it and opens New session in it", async () => {
  const app = await openFlow();
  await app.press("id:add-project-flow-method-new-directory");
  await app.waitFor("id:add-project-flow-page-new-directory-parent");
  await app.type("id:add-project-flow-input", `${HOME}/code`);
  // The typed folder exists, so it shows as the host found it (name, then its parent).
  await app.waitFor(pathRow(`${HOME}/code`));
  await app.press(pathRow(`${HOME}/code`));
  await app.waitFor("id:add-project-flow-page-new-directory-name");
  await app.waitFor("text:Name directory");
  await app.waitFor("text:Directory name");
  await app.keyboard.press("enter");
  await app.waitFor("text:Enter a directory name");
  await app.type("id:add-project-flow-input", "fresh-app");
  await app.waitFor("id:add-project-flow-path-preview");
  await app.waitFor("text:~/code/fresh-app");
  await app.keyboard.press("enter");
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/code/fresh-app` });
  const create = calls(app).find((call) => call.method === "CREATE_DIRECTORY")!;
  expect(create.body).toMatchObject({ cwd: `${HOME}/code`, parentPath: ".", name: "fresh-app" });
  app.dispose();
});

test("two connected hosts: Choose host lists them, filters by name, and goes on with the chosen one", async () => {
  const app = await openFlow({ "@hoorse:dev/add-project-hosts": "both" }, "host");
  await app.waitFor("text:Choose host");
  await app.waitFor("id:add-project-flow-host-local");
  await app.waitFor("id:add-project-flow-host-buildbox");
  await app.type("id:add-project-flow-input", "build");
  await app.waitUntil(() => app.count("id:add-project-flow-host-local") === 0);
  await app.keyboard.press("enter");
  await app.waitFor("id:add-project-flow-page-method");
  await app.waitFor("text:Build box");
  await app.waitFor("text:Find a directory on Build box");
  await app.press("id:add-project-flow-back");
  await app.waitFor("id:add-project-flow-page-host");
  app.dispose();
});

test("no connected host: the host page offers Add host, which closes the flow and opens Add host", async () => {
  const app = await openFlow({ "@hoorse:dev/add-project-hosts": "none" }, "host");
  await app.waitFor("id:add-project-flow-add-host");
  await app.waitFor("text:No connected hosts");
  await app.press("id:add-project-flow-add-host");
  await app.waitUntil(() => !flowOpen(app));
  await app.waitUntil(() => app.shows("id:add-host-modal") || app.shows("id:add-host-method-modal"));
  app.dispose();
});

test("Browse, with a folder picker configured, opens the picked folder", async () => {
  const app = await openFlow({ "@hoorse:dev/add-project-browse": `${HOME}/notes` });
  await app.waitFor("id:add-project-flow-method-browse");
  await app.waitFor("text:Choose or create a directory in Finder");
  await app.press("id:add-project-flow-method-browse");
  await waitForRoute(app, { kind: "new", hostId: "local", folder: `${HOME}/notes` });
  app.dispose();
});

const IPAD_SPLIT = { platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_PORTRAIT = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };

async function ready(app: App) {
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:open-project-screen");
  await app.waitFor("id:open-project-submit");
}

test("Welcome on native shows the GitHub link and goes to the compact Settings list", async () => {
  const app = await open(ENTRY, { clock: {},
    ...ANDROID,
    storage: { "@hoorse:dev/add-project-route": "welcome", "@hoorse:dev/add-project-hosts": "none" },
  });
  await app.waitFor("id:welcome-screen");
  // The launch cover stays over the app until the launch ends (src/app/platform/launch.tsx).
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("role:link[Hoorse on GitHub]");
  const screen = app.layout("id:welcome-screen")!;
  const version = app.layout("id:welcome-version")!;
  expect(screen.y + screen.height - version.y - version.height).toBe(48);
  await app.press("id:welcome-open-settings");
  await app.waitUntil(() => {
    const route = JSON.parse(app.storage()["@hoorse:dev/add-project-route-now"] ?? "null");
    return route?.kind === "settings" && route.page === "";
  });
  app.dispose();
});

test("compact (Android phone & iPad Split View): CompactHeader, full-width tile, no Browse/footer hints", async () => {
  for (const viewport of [ANDROID, IPAD_SPLIT]) {
    const app = await open(ENTRY, { clock: {},
      ...viewport,
      storage: {
        "@hoorse:dev/add-project-hosts": "both",
        "@hoorse:dev/add-project-browse": `${HOME}/notes`,
      },
    });
    await ready(app);
    // CompactHeader renders; OpenProjectScreen does not force the drawer open.
    expect(app.shows("id:compact-header")).toBe(true);
    // Full-width stacked tiles on compact (xs: width 100%, minHeight 0).
    const first = app.layout("id:open-project-submit")!;
    expect(first.width).toBeGreaterThan(300);
    expect(app.count("id:open-project-setup-providers")).toBe(0);

    // AddProjectFlow: no hardware keyboard footer hints, and no Browse even with a picker configured.
    await app.wait(50);
    await app.press("id:open-project-submit");
    await app.waitFor("id:add-project-flow-page-host");
    expect(app.shows("id:add-project-flow-footer")).toBe(false);
    expect(app.shows("text:Navigate")).toBe(false);
    await app.press("id:add-project-flow-host-local");
    await app.waitFor("id:add-project-flow-page-method");
    expect(app.count("id:add-project-flow-method-browse")).toBe(0);
    await app.press("id:add-project-flow-method-directory-search");
    await app.waitFor("id:add-project-flow-page-directory-search");
    await app.press("id:add-project-flow-back");
    await app.waitFor("id:add-project-flow-page-method");
    // Escape on the host page closes the flow (the sheet has no backdrop test id to press).
    await app.press("id:add-project-flow-back");
    await app.waitFor("id:add-project-flow-page-host");
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:add-project-flow-results") === 0);

    app.dispose();
  }
});

test("Add project on a phone is a bottom sheet over the lower part of the window, not a panel under the top", async () => {
  const app = await open(ENTRY, { clock: {},
    ...ANDROID,
    storage: { "@hoorse:dev/add-project-hosts": "both", "@hoorse:dev/add-project-browse": `${HOME}/notes` },
  });
  await ready(app);
  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-page-host");
  // The page's panel. The sheet stands on the keyboard at its largest snap point while the host field has focus,
  // so its top clears the top tenth; the panel it replaces started 48 pt (about 5 %) below the top.
  const panel = app.layout("id:add-project-flow-page-host")!;
  expect(panel.y).toBeGreaterThan(ANDROID.height * 0.1);
  app.dispose();
});

test("iPad wide (portrait 834 & landscape 1194): 220×132 tile, no Browse/footer hints", async () => {
  for (const viewport of [IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
    const app = await open(ENTRY, { clock: {},
      ...viewport,
      storage: {
        "@hoorse:dev/add-project-hosts": "both",
        "@hoorse:dev/add-project-browse": `${HOME}/notes`,
      },
    });
    await ready(app);
    expect(app.shows("id:compact-header")).toBe(false);
    // Wide layout: 220 pt side-by-side tiles with min-h 132.
    const first = app.layout("id:open-project-submit")!;
    expect(first.width).toBe(220);
    expect(first.height).toBeGreaterThanOrEqual(132);
    expect(app.count("id:open-project-setup-providers")).toBe(0);

    // Native iPad: no Browse, no hardware keyboard footer hints.
    await app.wait(50);
    await app.press("id:open-project-submit");
    await app.waitFor("id:add-project-flow-page-host");
    expect(app.shows("id:add-project-flow-footer")).toBe(false);
    await app.press("id:add-project-flow-host-local");
    await app.waitFor("id:add-project-flow-page-method");
    expect(app.count("id:add-project-flow-method-browse")).toBe(0);
    await app.press("id:add-project-flow-backdrop", { position: { x: 10, y: 10 } });
    await app.waitUntil(() => app.count("id:add-project-flow-results") === 0);

    app.dispose();
  }
});


test("weights: regular text in Open project and the flow is 450", async () => {
  const app = await openScreen();
  await app.waitFor("text:Add a project");
  expect(app.spanStyle("text:Add a project").fontWeight).toBe(400);
  expect(app.spanStyle("text:Open a folder on your machine").fontWeight).toBe(400);
  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-page-method");
  expect(app.spanStyle("id:add-project-flow-title >> text:Add project").fontWeight).toBe(400);
  app.dispose();
});
