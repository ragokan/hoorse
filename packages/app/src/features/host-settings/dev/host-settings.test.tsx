// Headless tests of the host settings pages over the ext fixtures (no daemon is reached).
//   nsh test src/features/host-settings/dev/host-settings.test.tsx
import { expect, open, test } from "nsh/test";
import { BUTTON_HEIGHT, deriveIdentityColorName, dialogCloseHitSlop, IDENTITY_COLOR_NAMES, IDENTITY_FOREGROUND_DARK, slopAtLeast, verticalHitSlop } from "../../../ui";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const at = (
  page: string,
  options: {
    hostId?: string;
    service?: string;
    clients?: string;
    logs?: string;
    catalog?: string;
    /** "two-hosts": the project-colour fixture (two online hosts, Rendair in two directories). */
    projectColour?: string;
    route?: object;
  } = {},
) => ({
  ...WINDOW,
  storage: {
    "@hoorse:dev/host-settings-route": JSON.stringify(
      options.route ??
        (page === "logs"
          ? { kind: "settings", page }
          : { kind: "settings", page, hostId: options.hostId ?? "local" }),
    ),
    ...(options.service ? { "@hoorse:dev/host-settings-service": options.service } : {}),
    ...(options.clients ? { "@hoorse:dev/host-settings-clients": options.clients } : {}),
    ...(options.logs ? { "@hoorse:dev/host-settings-logs": options.logs } : {}),
    ...(options.catalog ? { "@hoorse:dev/host-settings-catalog": options.catalog } : {}),
    ...(options.projectColour ? { "@hoorse:dev/host-settings-project-colour": options.projectColour } : {}),
  },
});

test("OpenCode status stays visible without service controls", async () => {
  using app = await open(ENTRY, at("hosts"));
  await app.waitFor("id:opencode-service-card");
  expect(app.texts()).toContain("Installed version");
  expect(app.texts()).toContain("Running");
  expect(app.shows("id:opencode-restart-button")).toBe(false);
  expect(app.shows("id:opencode-stop-button")).toBe(false);
  expect(app.shows("id:opencode-start-button")).toBe(false);
});

test("a host's page: status, the OpenCode service, the daemon card and this device's settings in one page", async () => {
  using app = await open(ENTRY, at("hosts"));
  await app.waitFor("id:settings-device-host-page");
  await app.waitFor("id:opencode-service-card");
  const texts = app.texts();
  for (const label of [
    "Online",
    "127.0.0.1:3737",
    "OPENCODE",
    "Service status",
    "Running",
    "External service",
    "Installed version",
    "2.6.3",
    "DAEMON",
    "Restart daemon",
    "Sidebar badge",
    "DANGER ZONE",
  ])
    expect(texts).toContain(label);
  // Each section is on the page once: no link to a second page for the host.
  for (const id of ["host-page-identity", "host-appearance", "opencode-service-card", "host-page-restart-card", "host-page-remove-host-card"]) {
    expect(app.count(`id:${id}`)).toBe(1);
  }
  expect(app.count("id:host-page-open-device-host")).toBe(0);
  expect(app.count("id:settings-device-host-open-host")).toBe(0);
  for (const label of ["On this device", "On the host", "This Mac"]) expect(texts).not.toContain(label);
  // Daemon restart: confirm, then the card waits for the new worker.
  await app.press("id:host-page-restart-button");
  await app.waitFor("id:confirm-dialog");
  expect(app.texts()).toContain("This will restart the daemon. The app reconnects automatically.");
  await app.press("id:confirm-dialog-cancel");
});

test("Escape dismisses a confirmation over Settings before closing Settings", async () => {
  using app = await open(ENTRY, at("hosts"));
  await app.waitFor("id:host-page-restart-button");
  await app.press("id:host-page-restart-button");
  await app.waitFor("id:confirm-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:confirm-dialog"));
  expect(app.shows("id:settings-device-host-page")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-device-host-page"));
});

test("Models: provider groups with ids, variants and limits", async () => {
  using app = await open(ENTRY, at("models"));
  await app.waitFor("id:host-settings-models");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("Variants: ")));
  expect(app.texts()).toContain("Models");
  expect(app.texts().some((t) => t.startsWith("Context: "))).toBe(true);
});

// A 1×1 PNG: the icon the pencil popup picks in the test below.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

test("Projects: the list and Hide; a project's pencil edits it in a popup, with no page of its own", async () => {
  using app = await open(ENTRY, at("projects"));
  await app.waitFor("id:projects-list");
  await app.waitFor("id:project-hide-prj_lab");
  const texts = app.texts();
  for (const label of ["Aurora", "Signal Lab", "harbor-api"]) expect(texts).toContain(label);
  expect(texts.some((t) => t.startsWith("~/") || t.includes("/code/aurora"))).toBe(true);
  // Hide Signal Lab (hidden, not deleted).
  await app.press("id:project-hide-prj_lab");
  await app.waitFor("id:confirm-dialog");
  expect(app.texts()).toContain("Hide Signal Lab?");
  await app.press("id:confirm-dialog-confirm");
  await app.waitUntil(() => !app.shows("id:project-hide-prj_lab"));
  // The way back: it is listed under Hidden projects, and Show restores it.
  await app.waitFor("id:project-show-prj_lab");
  expect(app.shows("id:projects-hidden")).toBe(true);
  expect(app.texts()).toContain("HIDDEN PROJECTS");
  await app.press("id:project-show-prj_lab");
  await app.waitFor("id:project-hide-prj_lab");
  await app.waitUntil(() => !app.shows("id:projects-hidden"));
  // A row opens no page: its pencil edits the name and icon in a popup.
  expect(app.count("id:project-open-prj_harbor")).toBe(0);
  // The pointer pencil keeps its 20 pt frame; its press area grows invisibly.
  const pencil = app.layout("id:project-edit-prj_harbor")!;
  expect([pencil.width, pencil.height]).toEqual([20, 20]);
  await app.press("id:project-edit-prj_harbor");
  await app.waitFor("id:project-edit-sheet");
  expect(app.texts()).toContain("Edit project");
  expect(app.count("id:project-settings")).toBe(0);
  await app.type("id:project-edit-name", "Harbor");
  await app.press("id:project-edit-save");
  await app.waitUntil(() => !app.shows("id:project-edit-sheet"));
  await app.waitUntil(() => app.texts().includes("Harbor"));
});

test("Projects: the generated initial scales from its tile (12 on the 16 pt row, 22.5 on the 40 pt edit preview), semibold", async () => {
  using app = await open(ENTRY, at("projects"));
  await app.waitFor("id:project-edit-prj_harbor");
  const row = "id:project-icon-local:prj_harbor >> id:project-icon-fallback";
  expect(app.layout(row)?.width).toBe(16);
  const rowLetter = app.spanStyle(`${row} >> text:/^[A-Z]$/ >> nth=0`);
  expect(rowLetter.fontSize).toBe(12);
  expect(rowLetter.fontWeight).toBe(500);
  await app.press("id:project-edit-prj_harbor");
  await app.waitFor("id:project-edit-sheet");
  const sheet = "id:project-edit-sheet >> id:project-icon-fallback";
  expect(app.layout(sheet)?.width).toBe(40);
  const sheetLetter = app.spanStyle(`${sheet} >> text:/^[A-Z]$/ >> nth=0`);
  expect(sheetLetter.fontSize).toBe(22.5);
  expect(sheetLetter.fontWeight).toBe(500);
});

test("Projects: the pencil's popup changes a project's icon, and the saved icon is read back from the host", async () => {
  using app = await open(ENTRY, at("projects"));
  await app.waitFor("id:project-edit-prj_harbor");
  // Harbor shows its initial until it has an icon: one fewer initial once the saved icon reads back.
  const initials = app.count("id:project-icon-fallback");
  app.onPick(() => [{ name: "harbor.png", type: "image/png", data: PNG }]);
  await app.press("id:project-edit-prj_harbor");
  await app.waitFor("id:project-edit-sheet");
  await app.press("id:project-edit-choose-image");
  await app.press("id:project-edit-save");
  await app.waitUntil(() => !app.shows("id:project-edit-sheet"));
  await app.waitUntil(() => app.count("id:project-icon-fallback") === initials - 1);
  // Reopening the popup reads the host's project back: it now has a custom icon to reset.
  await app.press("id:project-edit-prj_harbor");
  await app.waitFor("id:project-edit-use-automatic");
});

test("Projects: the edit sheet has a Colour row with the swatch picker; a pick applies at once and Default clears it", async () => {
  using app = await open(ENTRY, at("projects", { projectColour: "two-hosts" }));
  await app.waitFor("id:project-edit-prj_rendair");
  const rowIcon = (id: string) => app.viewStyle(`id:project-icon-local:${id} >> id:project-icon-fallback`)?.backgroundColor;
  const defaultColour = `${IDENTITY_FOREGROUND_DARK[deriveIdentityColorName(JSON.stringify(["project", "rendair"]))]}ff`;
  const violet = `${IDENTITY_FOREGROUND_DARK.violet}ff`;
  expect(rowIcon("prj_rendair")).toBe(defaultColour);
  expect(rowIcon("prj_rendair_other")).toBe(defaultColour);
  await app.press("id:project-edit-prj_rendair");
  await app.waitFor("id:project-edit-sheet");
  expect(app.texts()).toContain("Colour");
  for (const color of IDENTITY_COLOR_NAMES) expect(app.shows(`id:project-edit-colour-${color}`)).toBe(true);
  expect(app.shows("id:project-edit-colour-default")).toBe(true);
  expect(app.shows("id:project-edit-colour-image")).toBe(true);
  expect(app.accessibility("id:project-edit-colour-default")?.selected).toBe(true);

  // Same-named Rendair projects (both directories) follow the pick immediately, the sheet's preview too.
  await app.press("id:project-edit-colour-violet");
  await app.waitUntil(() => rowIcon("prj_rendair") === violet && rowIcon("prj_rendair_other") === violet);
  expect(app.accessibility("id:project-edit-colour-violet")?.selected).toBe(true);
  expect(app.viewStyle("id:project-edit-sheet >> id:project-icon-fallback")?.backgroundColor).toBe(violet);

  // Default clears the stored colour: back to the name-derived colour.
  await app.press("id:project-edit-colour-default");
  await app.waitUntil(() => rowIcon("prj_rendair") === defaultColour && rowIcon("prj_rendair_other") === defaultColour);
  expect(app.accessibility("id:project-edit-colour-default")?.selected).toBe(true);
});

test("Projects: an immediate colour pick clears stale drafts, and a failed pick leaves the preview", async () => {
  using app = await open(ENTRY, at("projects", { projectColour: "two-hosts" }));
  await app.waitFor("id:project-edit-prj_rendair");
  const rowIcon = (id: string) => app.viewStyle(`id:project-icon-local:${id} >> id:project-icon-fallback`)?.backgroundColor;
  const violet = `${IDENTITY_FOREGROUND_DARK.violet}ff`;
  await app.press("id:project-edit-prj_rendair");
  await app.waitFor("id:project-edit-sheet");
  await app.type("id:project-edit-image-url", "https://example.com/icon.png");
  expect(app.value("id:project-edit-image-url")).toBe("https://example.com/icon.png");

  // The immediate colour pick clears the stale URL draft and applies.
  await app.press("id:project-edit-colour-violet");
  await app.waitUntil(() => rowIcon("prj_rendair") === violet && rowIcon("prj_rendair_other") === violet);
  expect(app.value("id:project-edit-image-url") ?? "").toBe("");

  // Pick an image (immediate), then a refused colour pick must leave that preview alone.
  app.onPick(() => [{ name: "icon.png", type: "image/png", data: PNG }]);
  await app.press("id:project-edit-colour-image");
  await app.waitUntil(() => app.shows("id:project-edit-sheet >> id:project-icon-image"));
  expect(app.accessibility("id:project-edit-colour-default")?.selected).toBe(false);
  expect(app.accessibility("id:project-edit-colour-image")?.selected).toBe(true);
  app.host.send("dev.projects-update-refuse", { refuse: true });
  await app.wait(10);
  await app.press("id:project-edit-colour-emerald");
  await app.waitUntil(() => app.texts().some((text) => text.includes("didn't accept")));
  expect(app.shows("id:project-edit-sheet >> id:project-icon-image")).toBe(true);
  expect(app.count("id:project-edit-sheet >> id:project-icon-fallback")).toBe(0);

});

test("Projects: picking a second image updates the edit preview and project list", async () => {
  const prefetched: string[] = [];
  const app = await open(ENTRY, { clock: {},
    ...at("projects", { projectColour: "two-hosts" }),
    modules: { nsh: { "Image.prefetch": (src: string) => { prefetched.push(src); return Promise.resolve(); } } },
  });
  try {
    await app.waitFor("id:project-edit-prj_rendair");
    const base = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
    const pngA = Uint8Array.from([...base, 7]);
    const pngB = Uint8Array.from([...base, 8]);
    const base64A = Buffer.from(pngA).toString("base64");
    const base64B = Buffer.from(pngB).toString("base64");
    const decode = (uri: string) => decodeURIComponent(uri.slice(uri.indexOf(",") + 1));
    let picks = 0;
    app.onPick(() => {
      picks += 1;
      return [{ name: picks === 1 ? "a.png" : "b.png", type: "image/png", data: picks === 1 ? pngA : pngB }];
    });
    await app.press("id:project-edit-prj_rendair");
    await app.waitFor("id:project-edit-sheet");
    await app.press("id:project-edit-colour-image");
    await app.waitUntil(() => prefetched.some((uri) => decode(uri).includes(base64A)));
    await app.waitUntil(() => app.shows("id:project-edit-sheet >> id:project-icon-image"));
    expect(app.accessibility("id:project-edit-colour-image")?.selected).toBe(true);

    await app.press("id:project-edit-colour-image");
    await app.waitUntil(() => prefetched.some((uri) => decode(uri).includes(base64B)));
    expect(app.shows("id:project-edit-sheet >> id:project-icon-image")).toBe(true);
  } finally {
    app.dispose();
  }
});

test("Projects: Save waits for an in-flight colour pick and does not overwrite it", async () => {
  using app = await open(ENTRY, at("projects", { projectColour: "two-hosts" }));
  await app.waitFor("id:project-edit-prj_rendair");
  const rowIcon = (id: string) => app.viewStyle(`id:project-icon-local:${id} >> id:project-icon-fallback`)?.backgroundColor;
  const violet = `${IDENTITY_FOREGROUND_DARK.violet}ff`;
  await app.press("id:project-edit-prj_rendair");
  await app.waitFor("id:project-edit-sheet");
  // A stale upload draft that Save would submit if it ran before the pick finished.
  app.onPick(() => [{ name: "harbor.png", type: "image/png", data: PNG }]);
  await app.press("id:project-edit-choose-image");
  await app.wait(20);
  app.host.send("dev.projects-update-delay", { ms: 200 });
  await app.wait(10);
  await app.press("id:project-edit-colour-violet");
  await app.press("id:project-edit-save");
  await app.waitUntil(() => !app.shows("id:project-edit-sheet"));
  await app.waitUntil(() => rowIcon("prj_rendair") === violet && rowIcon("prj_rendair_other") === violet);
  expect(app.count("id:projects-list >> id:project-icon-image")).toBe(0);
});

test("Projects: a route with projectId opens the project list (the per-project page is gone)", async () => {
  using app = await open(
    ENTRY,
    at("projects", {
      route: { kind: "settings", page: "projects", hostId: "local", projectId: "prj_harbor" },
    }),
  );
  await app.waitFor("id:projects-list");
  await app.waitFor("id:project-edit-prj_harbor");
  expect(app.count("id:project-settings")).toBe(0);
  expect(app.texts()).toContain("~/code/harbor-api");
});

test("MCP servers: a route with a directory opens on that project", async () => {
  using app = await open(
    ENTRY,
    at("mcp", {
      route: {
        kind: "settings",
        page: "mcp",
        hostId: "local",
        directory: "/Users/demo/code/harbor-api",
      },
    }),
  );
  await app.waitFor("id:mcp-project-picker");
  await app.waitUntil(() => app.texts().includes("harbor-api"));
  await app.waitFor("id:mcp-folder");
});

test("MCP servers: a project server's failure, refused reconnects and a server nothing listens for", async () => {
  using app = await open(ENTRY, at("mcp"));
  await app.waitFor("id:mcp-project-row-docs");
  // Docs failed: the error with a Reconnect for the server.
  expect(app.texts()).toContain("MCP error -32000: Connection closed");
  await app.host.send("dev.mcp-reconnect-refuse", "Reconnect refused (fixture)");
  await app.press("role:button[Docs: Reconnect]");
  // A refused reconnect shows under the error, and the button retries.
  await app.waitFor("role:button[Retry reconnect]");
  expect(app.texts()).toContain("Reconnect refused (fixture)");
  expect(app.texts()).toContain("Retry reconnect");
  await app.host.send("dev.mcp-reconnect-refuse", null);
  await app.press("role:button[Retry reconnect]");
  await app.waitUntil(() => !app.texts().includes("MCP error -32000: Connection closed"));
  expect(app.texts()).not.toContain("Reconnect refused (fixture)");
  // Sentry on: nothing listens at its endpoint, and a refused reconnect says so there.
  await app.press("id:mcp-project-sentry");
  await app.waitFor("text:Not running: nothing is listening at 127.0.0.1:8123");
  await app.host.send("dev.mcp-reconnect-refuse", "Still refused (fixture)");
  await app.press("id:mcp-project-row-sentry >> text:Reconnect");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Still refused (fixture)")));
  // GitHub is connected: a refused reconnect from its menu is the alert's text, with a retry.
  await app.host.send("dev.mcp-reconnect-refuse", "GitHub refused (fixture)");
  await app.press("id:mcp-project-actions-github");
  await app.press("id:mcp-project-reconnect-github");
  await app.waitFor("id:mcp-project-row-github >> role:button[Retry reconnect]");
  expect(app.texts()).toContain("GitHub refused (fixture)");
});

test("MCP servers: declarations and a project's servers; no add or edit form", async () => {
  using app = await open(ENTRY, at("mcp"));
  await app.waitFor("id:mcp-catalog");
  const texts = app.texts();
  for (const label of [
    "HOST DECLARATIONS",
    "GitHub",
    "Docs",
    "sentry",
    "HTTP. Default on",
    "Stdio. Default on",
    "Defined outside host settings",
    "PROJECT SETTINGS",
    "Project",
  ])
    expect(texts).toContain(label);
  await app.waitFor("id:mcp-folder");
  await app.waitFor("id:mcp-project-row-github");
  expect(app.texts().some((t) => t.includes("Connected"))).toBe(true);
  // A default toggle writes and says so.
  await app.press("id:mcp-catalog-default-docs");
  await app.waitUntil(
    () => app.texts().includes("Saved") || app.texts().includes("Stdio. Default off"),
  );
  // Servers are declared in OpenCode's config: no add form, and Actions offers Remove only.
  expect(app.count("id:mcp-add-server")).toBe(0);
  await app.press("id:mcp-catalog-actions-docs");
  await app.waitFor("id:mcp-catalog-remove-docs");
  expect(app.count("id:mcp-catalog-edit-docs")).toBe(0);
});

test("Logs: each host's own log, a problem's details and Copy all", async () => {
  using app = await open(ENTRY, at("logs"));
  await app.waitFor("id:logs-section");
  await app.waitUntil(() => app.texts().includes("OpenCode exited with code 1"));
  const texts = app.texts();
  for (const label of [
    "Level",
    "Source",
    "Shown problems",
    "Refresh",
    "Copy all",
    "Clear shown",
    "Relay reconnect took 12 s",
  ])
    expect(texts).toContain(label);
  expect(texts.some((t) => t.endsWith("DAEMON"))).toBe(true);
  await app.press("id:problem-row-prb_daemon_1 >> id:problem-toggle");
  await app.waitFor("id:problem-details");
  expect(app.texts()).toContain("Source: daemon");
  // The details' code follows the code size's line height (15 × 1.6 = 24), not a fixed 18 px.
  const code = app.spanStyle("id:problem-contexts >> text:/component: fixture/");
  expect([code.fontSize, code.lineHeight]).toEqual([15, 24]);
  await app.press("id:logs-copy-all");
  await app.waitUntil(() => app.texts().includes("Copied"));
  expect(app.clipboard() ?? "").toContain("OpenCode exited with code 1");
  // Copied shows for a moment, then the button reads Copy all again.
  await app.waitUntil(() => !app.texts().includes("Copied"));
  // Errors only.
  await app.press("id:logs-level-error");
  await app.waitUntil(() => !app.texts().includes("Relay reconnect took 12 s"));
});

test("Logs: a problem row shows its level, message and occurrences, and opens to its details", async () => {
  using app = await open(ENTRY, at("logs"));
  const ERROR = "id:problem-row-prb_daemon_1";
  const WARNING = "id:problem-row-prb_daemon_2";
  await app.waitFor(WARNING);
  for (const text of ["Error", "OpenCode exited with code 1", "/^2 times, last .+, first .+$/"]) expect(app.shows(`${ERROR} >> text:${text}`)).toBe(true);
  for (const text of ["Warning", "Relay reconnect took 12 s", "/^Once, .+$/"]) expect(app.shows(`${WARNING} >> text:${text}`)).toBe(true);
  // Rows after the first are divided by a top border.
  expect([app.viewStyle(ERROR)?.borderWidths?.[0] ?? 0, app.viewStyle(WARNING)?.borderWidths?.[0]]).toEqual([0, 1]);
  expect(app.accessibility(`${ERROR} >> id:problem-toggle`)).toMatchObject({ label: "OpenCode exited with code 1", expanded: false });
  // A host whose last refresh failed is read-only: its problems open but can't be deleted.
  await app.host.send("dev.logs-hold-refresh", null);
  await app.press("id:logs-refresh");
  await app.waitFor("text:Refreshing...");
  await app.host.send("dev.logs-fail-refresh", null);
  await app.waitFor("text:Unable to refresh. Showing the last loaded logs (read-only).");
  await app.press(`${ERROR} >> id:problem-toggle`);
  await app.waitFor(`${ERROR} >> id:problem-details`);
  expect(app.accessibility(`${ERROR} >> id:problem-toggle`)?.expanded).toBe(true);
  expect(app.enabled(`${ERROR} >> id:problem-delete`)).toBe(false);
});

test("Logs Refresh re-reads an already loaded host and Clear shown preserves unseen problems", async () => {
  using app = await open(ENTRY, at("logs"));
  await app.waitFor("id:problem-row-prb_daemon_1");
  expect(app.enabled("id:logs-clear-all")).toBe(true);
  await app.host.send("dev.logs-hold-refresh", null);
  await app.press("id:logs-refresh");
  await app.waitFor("text:Refreshing...");
  expect(app.enabled("id:logs-clear-all")).toBe(false);
  await app.host.send("dev.logs-fail-refresh", null);
  await app.waitFor("text:Unable to refresh. Showing the last loaded logs (read-only).");
  // The failed read also says why under the actions, until the next attempt clears it.
  await app.waitFor("text:Unable to refresh: logs read failed (fixture)");
  expect(app.shows("id:problem-row-prb_daemon_1")).toBe(true);
  expect(app.enabled("id:logs-clear-all")).toBe(false);
  expect(app.shows("id:problem-row-prb_daemon_unseen")).toBe(false);
  await app.host.send("dev.logs-restore", null);
  await app.press("id:logs-refresh");
  await app.waitFor("id:problem-row-prb_daemon_unseen");
  expect(app.enabled("id:logs-clear-all")).toBe(true);
  expect(app.texts()).not.toContain("Unable to refresh: logs read failed (fixture)");
});

test("Logs: Clear shown asks first and, with Errors shown, deletes only the errors; Delete removes one problem", async () => {
  using app = await open(ENTRY, at("logs"));
  await app.waitFor("id:problem-row-prb_daemon_1");
  await app.press("id:logs-level-error");
  await app.waitUntil(() => !app.shows("id:problem-row-prb_daemon_2"));
  // Cancel deletes nothing.
  await app.press("id:logs-clear-all");
  await app.waitFor("id:confirm-dialog");
  // It names the host it clears and the offline one it skips.
  expect(app.accessibility("id:confirm-dialog-message")?.name).toBe(
    "Every shown problem on studio is deleted. This can't be undone. Skipped: Build box (offline).",
  );
  await app.press("id:confirm-dialog-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
  expect(app.shows("id:problem-row-prb_daemon_1")).toBe(true);
  // Clear deletes the shown error; the warning the filter hid stays on the host.
  await app.press("id:logs-clear-all");
  await app.waitFor("id:confirm-dialog");
  await app.press("id:confirm-dialog-confirm");
  await app.waitFor("id:problem-row-prb_daemon_1", { state: "gone" });
  await app.press("id:logs-level-all");
  await app.waitFor("id:problem-row-prb_daemon_2");
  await app.press("id:logs-refresh");
  await app.waitFor("id:problem-row-prb_daemon_2");
  expect(app.shows("id:problem-row-prb_daemon_1")).toBe(false);
  // A problem's own Delete removes it alone.
  await app.press("id:problem-row-prb_daemon_2 >> id:problem-toggle");
  await app.press("id:problem-row-prb_daemon_2 >> id:problem-delete");
  await app.waitFor("id:problem-row-prb_daemon_2", { state: "gone" });
});

test("Devices: a fixture host whose connection lacks daemon.read can't list clients", async () => {
  using app = await open(ENTRY, at("devices"));
  await app.waitFor("id:devices-page");
  await app.waitUntil(() => app.texts().includes("This connection can't list clients"));
  expect(app.texts()).toContain("It needs the daemon.read permission");
});

test("Devices: this device first, the others, CLI and MCP folded into one row; a row opens to its details", async () => {
  using app = await open(ENTRY, at("devices", { clients: "list" }));
  await app.waitFor("id:devices-this-device");
  const texts = app.texts();
  for (const label of [
    "This device",
    "OTHER CLIENTS",
    "Hoorse",
    "Local · v0.8.17",
    "iPhone",
    "Tailscale, encrypted · v0.8.17",
    "Web",
    "LAN · v0.8.17",
    "CLI and MCP clients",
    "2 connections",
    "Full access",
    "Read only",
  ])
    expect(texts).toContain(label);
  // This device's row is in its own card, above the others.
  expect(app.shows("id:devices-this-device >> id:devices-client-cc_this")).toBe(true);
  expect(app.layout("id:devices-this-device")!.y).toBeLessThan(
    app.layout("id:devices-other-clients")!.y,
  );
  // The phone has dropped: its details say it is waiting.
  await app.press("id:devices-client-toggle-cc_phone");
  await app.waitFor("id:devices-client-details-cc_phone");
  for (const label of ["Permissions", "Device", "iOS 26.1", "Connection", "Disconnected"])
    expect(app.texts()).toContain(label);
  expect(app.texts().some((t) => t.endsWith("; waiting for it to reconnect"))).toBe(true);
  // The tools row opens to each tool.
  expect(app.count("id:devices-client-cc_cli")).toBe(0);
  await app.press("id:devices-tool-clients-toggle");
  await app.waitFor("id:devices-client-cc_cli");
  expect(app.shows("id:devices-client-cc_mcp")).toBe(true);
  expect(app.texts()).toContain("2 permissions");
});

// A List in the page makes only the rows near its viewport, not all 300.
for (const c of [
  { title: "Logs with 300 problems draw only the rows on screen", window: at("logs", { logs: "many" }), ready: "id:logs-section", prefix: "Synthetic problem " },
  { title: "Projects with 300 projects draw only the rows on screen", window: at("projects", { catalog: "many" }), ready: "id:project-hide-prj_lab", prefix: "Synthetic project " },
  { title: "Models with 300 models draw only the rows on screen", window: at("models", { catalog: "many" }), ready: "id:model-anthropic-claude-sonnet-5-5", prefix: "Synthetic model " },
]) {
  test(c.title, async () => {
    using app = await open(ENTRY, c.window);
    await app.waitFor(c.ready);
    await app.waitUntil(() => app.texts().some((t) => t.startsWith(c.prefix)));
    expect(app.texts().filter((t) => t.startsWith(c.prefix)).length).toBeLessThan(40);
  });
}

/** A phone-sized host settings page: the compact layout, with the 24 pt status and gesture insets. */
async function openPhone(width: number, height: number, page: string) {
  const app = await open(ENTRY, { clock: {},
    platform: "android" as const,
    width,
    height,
    safeArea: { top: 24, bottom: 24 },
    storage: { "@hoorse:dev/host-settings-route": JSON.stringify({ kind: "settings", page, hostId: "local" }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  return app;
}

test("a dialog's Close button stays 32 pt and takes 6 pt of slop a side on touch to reach 44", async () => {
  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    using app = await openPhone(width, height, "hosts");
    await app.waitFor("id:host-page-restart-button");
    await app.press("id:host-page-restart-button");
    await app.waitFor("id:confirm-dialog-close");
    const close = app.layout("id:confirm-dialog-close")!;
    expect([close.width, close.height]).toEqual([32, 32]);
    const slop = dialogCloseHitSlop("touch");
    expect(slop).toBe(6);
    expect(close.width + 2 * slop).toBeGreaterThanOrEqual(44);
    expect(close.height + 2 * slop).toBeGreaterThanOrEqual(44);
  }
  using mac = await open(ENTRY, at("hosts"));
  await mac.waitFor("id:host-page-restart-button");
  await mac.press("id:host-page-restart-button");
  await mac.waitFor("id:confirm-dialog-close");
  const close = mac.layout("id:confirm-dialog-close")!;
  expect([close.width, close.height]).toEqual([32, 32]);
  expect(dialogCloseHitSlop("pointer")).toBe(0);
  expect(close.width).toBeGreaterThanOrEqual(28);
});

test("confirm Cancel/Restart keep their 32 pt frame and reach 44 on touch with 6 pt of vertical slop", async () => {
  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    using app = await openPhone(width, height, "hosts");
    await app.waitFor("id:host-page-restart-button");
    await app.press("id:host-page-restart-button");
    await app.waitFor("id:confirm-dialog-cancel");
    for (const id of ["confirm-dialog-cancel", "confirm-dialog-confirm"]) {
      const button = app.layout(`id:${id}`)!;
      expect([button.width, button.height]).toEqual([88, 32]);
      const slop = verticalHitSlop(BUTTON_HEIGHT.sm, "touch");
      expect(slop).toEqual({ top: 6, bottom: 6 });
      expect(button.height + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
    }
  }
  using mac = await open(ENTRY, at("hosts"));
  await mac.waitFor("id:host-page-restart-button");
  await mac.press("id:host-page-restart-button");
  await mac.waitFor("id:confirm-dialog-cancel");
  expect(mac.layout("id:confirm-dialog-cancel")!.height).toBe(32);
  expect(verticalHitSlop(BUTTON_HEIGHT.sm, "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("MCP's Select a project keeps its 32 pt trigger and reaches 44 on touch with 6 pt of vertical slop", async () => {
  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    using app = await openPhone(width, height, "mcp");
    await app.waitFor("id:mcp-project-picker");
    const picker = app.layout("id:mcp-project-picker")!;
    expect(picker.height).toBe(32);
    expect(picker.width).toBeGreaterThanOrEqual(44);
    const slop = verticalHitSlop(BUTTON_HEIGHT.sm, "touch");
    expect(picker.height + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
  }
  using mac = await open(ENTRY, at("mcp"));
  await mac.waitFor("id:mcp-project-picker");
  const picker = mac.layout("id:mcp-project-picker")!;
  expect(picker.height).toBe(32);
  expect(verticalHitSlop(BUTTON_HEIGHT.sm, "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("the host page's Edit label button keeps its 22 pt frame and reaches 44 on touch with 11 pt of slop", async () => {
  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    using app = await openPhone(width, height, "hosts");
    await app.waitFor("id:host-page-label-edit-button");
    const button = app.layout("id:host-page-label-edit-button")!;
    expect([button.width, button.height]).toEqual([22, 22]);
    const slop = slopAtLeast(22, 8, "touch");
    expect(slop).toBe(11);
    expect(button.width + 2 * slop).toBeGreaterThanOrEqual(44);
    expect(button.height + 2 * slop).toBeGreaterThanOrEqual(44);
  }
  using mac = await open(ENTRY, at("hosts"));
  await mac.waitFor("id:host-page-label-edit-button");
  const button = mac.layout("id:host-page-label-edit-button")!;
  expect([button.width, button.height]).toEqual([22, 22]);
  expect(slopAtLeast(22, 8, "pointer")).toBe(8);
  expect(button.width + 2 * 8).toBeGreaterThanOrEqual(28);
});


test("weights: per-host settings regular labels are 400", async () => {
  using app = await open(ENTRY, at("hosts"));
  await app.waitFor("text:Installed version");
  expect(app.spanStyle("text:Installed version").fontWeight).toBe(400);
});
