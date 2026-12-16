// Headless tests of the sidebar's nav rows, footer and keyboard shortcuts.
//   nsh test src/features/sidebar/dev/nav.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const shown = (app: App, text: string) => app.texts().includes(text);
const AURORA_FOLDER = "/Users/demo/code/aurora";
const newRoute = (hostId: string, folder?: string) =>
  folder ? `/h/${hostId}/new?folder=${encodeURIComponent(folder)}` : `/h/${hostId}/new`;

test("nav rows navigate and mark the active one", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitUntil(() => app.accessibility("id:sidebar-history")?.selected === true);
  expect(shown(app, "/sessions")).toBe(true);
  await app.press("id:sidebar-automations");
  await app.waitUntil(() => app.accessibility("id:sidebar-automations")?.selected === true);
  expect(app.accessibility("id:sidebar-history")?.selected).toBe(false);
  await app.press("id:sidebar-machine");
  await app.waitUntil(() => app.accessibility("id:sidebar-machine")?.selected === true);
  await app.press("id:sidebar-new-agent");
  await app.waitUntil(() => shown(app, "/h/local/new"));
  app.dispose();
});

test("the nav rows read New session, Search, History, Automations, Machine, top to bottom and in Tab order", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  const ids = ["sidebar-new-agent", "sidebar-search", "sidebar-history", "sidebar-automations", "sidebar-machine"];
  const tops = ids.map((id) => app.layout(`id:${id}`)!.y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(new Set(tops).size).toBe(ids.length);
  // Tab walks the views in tree order, and the rows are the only focus stops here, so the texts read in that order too.
  const labels = ["New session", "Search", "History", "Automations", "Machine"];
  const at = labels.map((label) => app.texts().indexOf(label));
  expect(at.every((index) => index >= 0)).toBe(true);
  expect(at).toEqual([...at].sort((x, y) => x - y));
  app.dispose();
});

test("a phone's drawer shows the same nav order", async () => {
  const app = await open(ENTRY, { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } });
  await app.waitFor("id:launch-cover", { state: "gone" });
  // mobile.test.tsx openDrawer: a cold start may open the drawer already; press the menu button only when it is shut.
  const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  await app.waitUntil(() => drawerOpen() || app.shows("id:header-menu-button"));
  if (!drawerOpen()) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-search");
  const ids = ["sidebar-new-agent", "sidebar-search", "sidebar-history", "sidebar-automations", "sidebar-machine"];
  const tops = ids.map((id) => app.layout(`id:${id}`)!.y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(new Set(tops).size).toBe(ids.length);
  app.dispose();
});

test("the New session row is styled exactly like Search's: same height, inset, glyph gap, type and hover", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-new-agent");
  const fresh = app.layout("id:sidebar-new-agent")!;
  const search = app.layout("id:sidebar-search")!;
  expect(fresh.height).toBe(search.height);
  expect(fresh.x).toBe(search.x);
  // The label's inset from the row's edge carries the row padding, the glyph's box and the gap to the text.
  const inset = (row: string, label: string) => app.layout(`id:${row} >> text:${label}`)!.x - app.layout(`id:${row}`)!.x;
  expect(Math.abs(inset("sidebar-new-agent", "New session") - inset("sidebar-search", "Search"))).toBeLessThan(0.5);
  // The same vertical rhythm: one point (the nav's gap-px) between rows, here and below Search.
  const history = app.layout("id:sidebar-history")!;
  expect(Math.abs(search.y - (fresh.y + fresh.height) - 1)).toBeLessThan(0.5);
  expect(Math.abs(history.y - (search.y + search.height) - 1)).toBeLessThan(0.5);
  const labelStyle = (row: string, label: string) => app.spanStyle(`id:${row} >> text:${label}`);
  const freshLabel = labelStyle("sidebar-new-agent", "New session");
  const searchLabel = labelStyle("sidebar-search", "Search");
  expect(freshLabel.color).toBe(searchLabel.color);
  expect(freshLabel.fontSize).toBe(searchLabel.fontSize);
  expect(freshLabel.fontWeight).toBe(searchLabel.fontWeight);
  expect(freshLabel.fontWeight).toBe(450);
  // Hovered, both brighten the same way.
  await app.hover("id:sidebar-new-agent");
  await app.waitUntil(() => labelStyle("sidebar-new-agent", "New session").color !== freshLabel.color);
  const hoveredFresh = labelStyle("sidebar-new-agent", "New session").color;
  await app.hover("id:sidebar-search");
  await app.waitUntil(() => labelStyle("sidebar-search", "Search").color !== searchLabel.color);
  expect(hoveredFresh).toBe(labelStyle("sidebar-search", "Search").color);
  app.dispose();
});

test("on a phone, New session matches Search inside the shared line, and the close X keeps its 44 pt target", async () => {
  const app = await open(ENTRY, { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } });
  await app.waitFor("id:launch-cover", { state: "gone" });
  const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  await app.waitUntil(() => drawerOpen() || app.shows("id:header-menu-button"));
  if (!drawerOpen()) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-new-agent");
  await app.waitUntil(() => drawerOpen());
  const fresh = app.layout("id:sidebar-new-agent")!;
  const search = app.layout("id:sidebar-search")!;
  expect(fresh.height).toBe(search.height);
  expect(fresh.x).toBe(search.x);
  const inset = (row: string, label: string) => app.layout(`id:${row} >> text:${label}`)!.x - app.layout(`id:${row}`)!.x;
  expect(Math.abs(inset("sidebar-new-agent", "New session") - inset("sidebar-search", "Search"))).toBeLessThan(0.5);
  const freshLabel = app.spanStyle("id:sidebar-new-agent >> text:New session");
  const searchLabel = app.spanStyle("id:sidebar-search >> text:Search");
  expect(freshLabel.color).toBe(searchLabel.color);
  expect(freshLabel.fontSize).toBe(searchLabel.fontSize);
  expect(freshLabel.fontWeight).toBe(searchLabel.fontWeight);
  expect(freshLabel.fontWeight).toBe(450);
  const close = app.layout("id:sidebar-close")!;
  expect(close.width).toBe(44);
  expect(close.x).toBeGreaterThanOrEqual(fresh.x + fresh.width);
  expect(Math.abs(close.y + close.height / 2 - (fresh.y + fresh.height / 2))).toBeLessThan(1);
  app.dispose();
});

test("on a phone the drawer's nav rows are 40 pt on a 40 pt pitch, 24 pt to the divider and 18 pt to SESSIONS", async () => {
  const app = await open(ENTRY, { platform: "android" as const, width: 384, height: 832, safeArea: { top: 24, bottom: 24 } });
  await app.waitFor("id:launch-cover", { state: "gone" });
  const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  await app.waitUntil(() => drawerOpen() || app.shows("id:header-menu-button"));
  if (!drawerOpen()) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-new-agent");
  await app.waitUntil(() => drawerOpen());
  const ids = ["sidebar-new-agent", "sidebar-search", "sidebar-history", "sidebar-automations", "sidebar-machine"];
  const boxes = ids.map((id) => app.layout(`id:${id}`)!);
  for (const box of boxes) expect(box.height).toBe(40);
  for (let n = 1; n < boxes.length; n++) expect(Math.abs(boxes[n]!.y - boxes[n - 1]!.y - 40)).toBeLessThan(0.5);
  // The close X stays a 44 pt target, centred on the 40 pt New session row.
  const fresh = boxes[0]!;
  const close = app.layout("id:sidebar-close")!;
  expect(close.width).toBe(44);
  expect(close.height).toBe(44);
  expect(Math.abs(close.y + close.height / 2 - (fresh.y + fresh.height / 2))).toBeLessThan(0.5);
  // Last row centre to the divider line, and the divider to the SESSIONS label's centre.
  const nav = app.layout("id:sidebar-nav-rows")!;
  const machine = boxes[4]!;
  expect(Math.abs(nav.y + nav.height - 1 - (machine.y + machine.height / 2) - 24)).toBeLessThan(0.5);
  const sessions = app.layout("text:SESSIONS")!;
  expect(Math.abs(sessions.y + sessions.height / 2 - (nav.y + nav.height) - 18)).toBeLessThan(0.5);
  app.dispose();
});

test("the Mac and iPad sidebars keep their nav rows: 30 pt on a 31 pt pitch on the Mac, 44 on 45 on the iPad", async () => {
  const mac = await open(ENTRY, WINDOW);
  await mac.waitFor("id:sidebar-history");
  const macRows = ["sidebar-new-agent", "sidebar-search", "sidebar-history"].map((id) => mac.layout(`id:${id}`)!);
  expect(macRows.map((box) => box.height)).toEqual([30, 30, 30]);
  expect(Math.abs(macRows[1]!.y - macRows[0]!.y - 31)).toBeLessThan(0.5);
  expect(Math.abs(macRows[2]!.y - macRows[1]!.y - 31)).toBeLessThan(0.5);
  mac.dispose();
  const ipad = await open(ENTRY, { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } });
  await ipad.waitFor("id:sidebar-history");
  const ipadRows = ["sidebar-new-agent", "sidebar-search", "sidebar-history"].map((id) => ipad.layout(`id:${id}`)!);
  expect(ipadRows.map((box) => box.height)).toEqual([44, 44, 44]);
  expect(Math.abs(ipadRows[1]!.y - ipadRows[0]!.y - 45)).toBeLessThan(0.5);
  expect(Math.abs(ipadRows[2]!.y - ipadRows[1]!.y - 45)).toBeLessThan(0.5);
  ipad.dispose();
});

test("on a phone the Usage pin is 32 pt tall with a 44 pt press area, 6 pt above the footer icons", async () => {
  const app = await open(ENTRY, {
    platform: "android" as const,
    width: 384,
    height: 832,
    safeArea: { top: 24, bottom: 24 },
    storage: { "@hoorse:dev/sidebar-scenario": "azure-costs", "@hoorse:dev/sidebar-opendesign": "quota" },
  });
  await app.waitFor("id:launch-cover", { state: "gone" });
  const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  await app.waitUntil(() => drawerOpen() || app.shows("id:header-menu-button"));
  if (!drawerOpen()) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => drawerOpen() && app.count("id:sidebar-usage-source") === 3);
  const pin = app.layout("id:sidebar-usage")!;
  const rows = app.layout("id:sidebar-footer-rows")!;
  const icons = app.layout("id:sidebar-footer-bottom-line")!;
  const drawer = app.layout("id:sidebar-drawer-frame")!;
  // The touch card is the Mac's 32 pt line, with 6 pt above (the top of its press area) and 6 pt to the icons.
  expect(pin.height).toBe(32);
  expect(pin.y - rows.y).toBe(6);
  expect(icons.y - (pin.y + pin.height)).toBe(6);
  // The figure takes the xs step on touch: 12 pt at the floor, never below it.
  expect(app.spanStyle("id:sidebar-usage >> text:48%")?.fontSize).toBe(12);
  // Three sources stay inside the one line at 384 pt.
  for (let n = 0; n < 3; n++) {
    const source = app.layout(`id:sidebar-usage-source >> nth=${n}`)!;
    expect(source.x).toBeGreaterThanOrEqual(pin.x);
    expect(source.x + source.width).toBeLessThanOrEqual(pin.x + pin.width);
  }
  // Pin bottom to the drawer's bottom: 6 to the icons + the 56 pt icon row + the 24 pt gesture inset.
  expect(drawer.y + drawer.height - (pin.y + pin.height)).toBe(6 + 56 + 24);
  // The 32 pt card's press area reaches 44: a press 4 pt above or below the card (inside its 6 pt vertical slop, in
  // the footer rows' own margins) opens Usage.
  for (const y of [-4, pin.height + 4]) {
    await app.press("id:sidebar-usage", { position: { x: pin.width / 2, y } });
    await app.waitFor("id:usage-modal-body");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:usage-modal"));
  }
  app.dispose();
});

test("Search opens the Command Center (session shortcuts stand down while it is open)", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.keyboard.press("mod+2");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected === true);
  // No feature fills the Command Center yet; its open state is what turns these shortcuts off.
  await app.press("id:sidebar-search");
  await app.keyboard.press("mod+1");
  await app.wait(100);
  expect(app.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected).toBe(true);
  app.dispose();
});

test("hovering a nav row shows its shortcut", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-new-agent");
  const before = app.texts().length;
  await app.hover("id:sidebar-new-agent");
  await app.waitUntil(() => app.texts().length > before);
  app.dispose();
});

test("a short window shows the nav as a strip of icon buttons", async () => {
  const app = await open(ENTRY, { ...WINDOW, height: 560 });
  await app.waitFor("id:sidebar-nav-strip");
  expect(app.texts()).not.toContain("History");
  expect(app.accessibility("id:sidebar-history")?.label).toBe("History");
  // The strip's 28 pt buttons sit edge to edge (the strip style has no gap).
  const first = app.layout("id:sidebar-new-agent");
  const second = app.layout("id:sidebar-search");
  const third = app.layout("id:sidebar-history");
  expect(first?.width).toBe(28);
  expect((second?.x ?? 0) - (first?.x ?? 0)).toBe(28);
  expect((third?.x ?? 0) - (second?.x ?? 0)).toBe(28);
  await app.press("id:sidebar-history");
  await app.waitUntil(() => app.accessibility("id:sidebar-history")?.selected === true);
  await app.setViewport(1200, 800);
  await app.waitUntil(() => !app.shows("id:sidebar-nav-strip"));
  expect(app.texts()).toContain("History");
  app.dispose();
});

test("the footer's Usage line shows the host's usage and opens the Usage modal, as the Usage icon does", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-footer-rows >> id:sidebar-usage");
  expect(app.layout("id:sidebar-usage")?.height).toBe(32);
  // The meter bar is 3.5 pt tall (from 4) and rests on the bottom of the line (the text baseline block), not
  // vertically centred: its bottom edge shares the window label's and the figure's.
  const bar = app.layout("id:sidebar-usage-bar")!;
  const label = app.layout("id:sidebar-usage >> text:Weekly")!;
  const figure = app.layout("id:sidebar-usage >> text:48%")!;
  expect(Math.abs(bar.height - 3.5)).toBeLessThanOrEqual(0.5);
  expect(bar.height).toBeLessThan(4);
  expect(bar.y + bar.height).toBe(label.y + label.height);
  expect(bar.y + bar.height).toBe(figure.y + figure.height);
  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-modal");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.count("id:usage-modal") === 0);
  await app.press("id:sidebar-usage-icon");
  await app.waitFor("id:usage-modal");
  app.dispose();
});

test("Azure rides in the Usage strip, not as the footer's last item; it hides on a host without a proxy", async () => {
  // The default fixture host has no usage proxy: the strip has no Azure figure.
  const refusing = await open(ENTRY, WINDOW);
  await refusing.waitFor("id:sidebar-footer-bottom-line");
  await refusing.wait(300);
  expect(refusing.shows("id:sidebar-azure-costs")).toBe(false);
  expect(refusing.shows("id:sidebar-usage >> text:$111")).toBe(false);
  refusing.dispose();
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/sidebar-scenario": "azure-costs" } });
  await app.waitFor("id:sidebar-usage");
  // "$111.05" rounds to "$111" (7d, the default window), as the strip's last source.
  await app.waitUntil(() => app.shows("id:sidebar-usage >> text:$111"));
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("Azure: about $111 over 7d");
  expect(app.shows("id:sidebar-azure-costs")).toBe(false);
  // Claude and Azure share the pin's one line: 32 pt for two sources as for one.
  expect(app.layout("id:sidebar-usage")!.height).toBe(32);
  // The strip opens Usage, where the window is chosen.
  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-modal");
  app.dispose();
});

test("footer buttons: Add project, Hosts and Settings", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-footer");
  for (const id of ["sidebar-add-project", "sidebar-usage-icon", "sidebar-hosts-trigger", "sidebar-settings"])
    expect(app.shows(`id:${id}`)).toBe(true);
  // Add project opens the flow; the chosen folder opens its route.
  await app.press("id:sidebar-add-project");
  await app.waitFor("id:add-project-flow");
  await app.waitFor("id:add-project-flow-method-directory-search");
  await app.press("id:add-project-flow-method-directory-search");
  const harbor = `id:add-project-flow-path-${encodeURIComponent("/Users/demo/code/harbor-api")}`;
  await app.waitFor(harbor);
  await app.press(harbor);
  await app.waitUntil(() => app.count("id:add-project-flow-results") === 0);
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("/h/local/folder") && text.includes("harbor-api")));
  // Settings replaces the sidebar; Cmd+, toggles back.
  await app.press("id:sidebar-settings");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("/settings/")));
  await app.keyboard.press("mod+,");
  await app.waitFor("id:sidebar-hosts-trigger");
  await app.press("id:sidebar-hosts-trigger");
  await app.waitUntil(() => shown(app, "/settings/hosts"));
  app.dispose();
});

test("Cmd+1…9 opens the nth row; Cmd+] and Cmd+[ step through rows", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  // The first row is the first Needs input session, the second the permission request.
  await app.keyboard.press("mod+1");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_timeline")?.selected === true);
  await app.keyboard.press("mod+2");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected === true);
  await app.keyboard.press("mod+]");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected === false);
  await app.keyboard.press("mod+[");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected === true);
  app.dispose();
});

test("Cmd+Shift+D marks the selected session done; Cmd+Shift+A archives it", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_idle")?.selected === true);
  // Done starts collapsed: the marked row leaves Idle for the collapsed Done group, whose count grows by one. It is
  // the selected chat, so it stays listed there as the group's one row; the other done chats stay out.
  await app.keyboard.press("mod+shift+d");
  const done = "id:sidebar-status-group-done";
  await app.waitUntil(() => app.accessibility(done)?.label === "Done group, 3 sessions");
  expect(app.shows("id:sidebar-session-row-ses_fx_idle")).toBe(true);
  expect(app.count("id:sidebar-session-row-ses_fx_done")).toBe(0);
  expect(app.count("id:sidebar-session-row-ses_fx_aged")).toBe(0);
  // Opened, the row is listed under Done with its new status; archiving removes it again.
  await app.press(done);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => (app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Done"));
  await app.keyboard.press("mod+shift+a");
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_idle"));
  app.dispose();
});
test("with the sidebar collapsed (Ctrl+B), Cmd+1…9 still opens rows", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.keyboard.press("ctrl+b");
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_idle"));
  await app.keyboard.press("mod+2");
  await app.waitUntil(() => app.texts().includes("/h/local/s/ses_fx_permission"));
  app.dispose();
});

test("Cmd+N on a session route opens New session on its host in its folder; off a host's route it asks which host", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => shown(app, "/h/local/s/ses_fx_idle"));
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => shown(app, newRoute("local", AURORA_FOLDER)));
  expect(app.count("id:host-chooser")).toBe(0);
  // Off a host's route (History), with two saved hosts, Cmd+N asks which host.
  await app.press("id:sidebar-history");
  await app.waitUntil(() => shown(app, "/sessions"));
  await app.keyboard.press("mod+n");
  await app.waitFor("id:host-chooser");
  await app.waitFor("text:New session");
  await app.press("id:host-chooser-row-local");
  await app.waitUntil(() => shown(app, newRoute("local")));
  await app.waitUntil(() => app.count("id:host-chooser") === 0);
  app.dispose();
});

test("Cmd+N off a host's route with one saved host opens New session there at once", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/sidebar-scenario": "empty" } });
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitUntil(() => shown(app, "/sessions"));
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => shown(app, newRoute("local")));
  expect(app.count("id:host-chooser")).toBe(0);
  app.dispose();
});

test("the New session row opens New session in the route's folder", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => shown(app, "/h/local/s/ses_fx_idle"));
  await app.press("id:sidebar-new-agent");
  await app.waitUntil(() => shown(app, newRoute("local", AURORA_FOLDER)));
  app.dispose();
});

/** Device settings with Usage's saved host (`usage.serverId`, the usage preferences). */
const usageHostStorage = (serverId: string) => ({
  "@hoorse:app/device-settings": JSON.stringify({ usage: { displayAs: "used", pins: null, serverId } }),
});

test("off a host's route, the New session row opens on the sidebar's host: the oldest, else Usage's saved one", async () => {
  // useUsageHostSelection: hostsByAge's first (the local host predates every saved one) …
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitUntil(() => shown(app, "/sessions"));
  await app.press("id:sidebar-new-agent");
  await app.waitUntil(() => shown(app, newRoute("local")));
  expect(app.count("id:host-chooser")).toBe(0);
  app.dispose();
  // … unless Usage shows another host.
  const saved = await open(ENTRY, { ...WINDOW, storage: usageHostStorage("buildbox") });
  await saved.waitFor("id:sidebar-history");
  await saved.press("id:sidebar-history");
  await saved.waitUntil(() => shown(saved, "/sessions"));
  await saved.press("id:sidebar-new-agent");
  await saved.waitUntil(() => shown(saved, newRoute("buildbox")));
  saved.dispose();
});

/** A saved `sidebarNavItems` preference (the restored key): the named items hidden. */
const navHiddenStorage = (hidden: readonly string[]) => ({
  "@hoorse:app-settings": JSON.stringify({
    sidebarNavItems: hidden.map((key) => ({ key, visible: false })),
  }),
});

test("hidden nav items are not rendered and leave no gap", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: navHiddenStorage(["search", "history"]) });
  await app.waitFor("id:sidebar-machine");
  expect(app.count("id:sidebar-search")).toBe(0);
  expect(app.count("id:sidebar-history")).toBe(0);
  expect(app.texts()).not.toContain("Search");
  expect(app.texts()).not.toContain("History");
  const fresh = app.layout("id:sidebar-new-agent")!;
  const automations = app.layout("id:sidebar-automations")!;
  expect(Math.abs(automations.y - fresh.y - 31)).toBeLessThan(0.5);
  app.dispose();
});

test("hiding every nav item collapses the section", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: navHiddenStorage(["new-workspace", "search", "history", "automations", "machine-snapshot"]),
  });
  await app.waitFor("id:sidebar-footer");
  expect(app.count("id:sidebar-nav-rows")).toBe(0);
  expect(app.count("id:sidebar-new-agent")).toBe(0);
  app.dispose();
});

test("a phone drawer with every nav item hidden keeps its close button", async () => {
  const app = await open(ENTRY, {
    platform: "android" as const,
    width: 384,
    height: 832,
    safeArea: { top: 24, bottom: 24 },
    storage: navHiddenStorage(["new-workspace", "search", "history", "automations", "machine-snapshot"]),
  });
  await app.waitFor("id:launch-cover", { state: "gone" });
  const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  await app.waitUntil(() => drawerOpen() || app.shows("id:header-menu-button"));
  if (!drawerOpen()) await app.press("id:header-menu-button");
  await app.waitUntil(() => drawerOpen());
  await app.waitFor("id:sidebar-close");
  expect(app.count("id:sidebar-new-agent")).toBe(0);
  expect(app.count("id:sidebar-search")).toBe(0);
  app.dispose();
});

test("hiding New session and Search does not take their shortcuts away", async () => {
  const hidden = navHiddenStorage(["new-workspace", "search"]);
  const fresh = await open(ENTRY, { ...WINDOW, storage: hidden });
  await fresh.waitFor("id:sidebar-history");
  expect(fresh.count("id:sidebar-new-agent")).toBe(0);
  await fresh.keyboard.press("mod+n");
  await fresh.waitUntil(() => shown(fresh, newRoute("local")));
  fresh.dispose();

  const search = await open(ENTRY, { ...WINDOW, storage: hidden });
  await search.waitFor("id:sidebar-session-row-ses_fx_idle");
  await search.keyboard.press("mod+2");
  await search.waitUntil(() => search.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected === true);
  // Cmd+P opens the Command Center with Search hidden; session shortcuts stand down while it is open.
  await search.keyboard.press("mod+p");
  await search.keyboard.press("mod+1");
  await search.wait(150);
  expect(search.accessibility("id:sidebar-session-row-ses_fx_permission")?.selected).toBe(true);
  search.dispose();
});

test("the nav strip hides items too", async () => {
  const app = await open(ENTRY, { ...WINDOW, height: 560, storage: navHiddenStorage(["history"]) });
  await app.waitFor("id:sidebar-nav-strip");
  expect(app.count("id:sidebar-history")).toBe(0);
  const fresh = app.layout("id:sidebar-new-agent");
  const search = app.layout("id:sidebar-search");
  expect(Math.abs((search?.x ?? 0) - (fresh?.x ?? 0) - 28)).toBeLessThan(0.5);
  app.dispose();
});

test("a nav row's context menu hides it and saves the preference", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.rightClick("id:sidebar-history");
  await app.waitFor("id:sidebar-nav-hide-history");
  await app.press("id:sidebar-nav-hide-history");
  await app.waitUntil(() => app.count("id:sidebar-history") === 0);
  const stored = JSON.parse(app.storage()["@hoorse:app-settings"] ?? "{}") as {
    sidebarNavItems?: { key: string; visible: boolean }[];
  };
  expect(stored.sidebarNavItems?.find((item) => item.key === "history")?.visible).toBe(false);
  app.dispose();
});


test("the Settings footer tooltip ends at the button, inside the sidebar", async () => {
  const app = await open(ENTRY, { platform: "web" as const, width: 1200, height: 800 });
  await app.waitFor("id:sidebar-settings");
  await app.hover("id:sidebar-settings");
  await app.waitFor("text:Settings");
  await app.wait(400);
  const btn = app.layout("id:sidebar-settings")!;
  const kbd = app.layout("text:Ctrl+,")!;
  expect(kbd.x + kbd.width).toBeLessThanOrEqual(btn.x + btn.width + 1);
  // The footer's middle is the spacer between Hosts and Settings: hovering it moves off the gear.
  await app.hover("id:sidebar-footer-bottom-line");
  await app.wait(400);
  await app.hover("id:sidebar-add-project");
  await app.waitFor("text:Add project");
  app.dispose();
});
