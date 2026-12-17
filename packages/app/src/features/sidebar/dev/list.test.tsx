// Headless tests of the sidebar's list: rows, selection, top-level only, hover.
//   nsh test src/features/sidebar/dev/list.test.tsx
import { expect, open, test } from "nsh/test";
import { IDENTITY_COLOR_NAMES, IDENTITY_FOREGROUND_DARK } from "../../../ui/tokens";
import { TRAILING_SCRIM_MASK } from "../components/marks";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const lastRoute = (app: { storage(): Record<string, string> }) => app.storage()["@hoorse:app/last-route"] ?? "";

test("the sidebar lists the fixture's sessions under the nav rows and Sessions header", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.shows("id:sidebar-nav-rows")).toBe(true);
  expect(app.shows("id:sidebar-sessions-header")).toBe(true);
  expect(app.shows("id:sidebar-footer")).toBe(true);
  // The remote host's row sits well below the fold (65 pt rows); the list mounts it after the first frame.
  await app.waitUntil(() => app.texts().includes("Build box"), { timeout: 5_000 });
  const texts = app.texts();
  for (const text of ["New session", "History", "Automations", "Machine", "SESSIONS", "Aurora", "harbor-api"])
    expect(texts).toContain(text);
  // Rows: title, compact time and the status pill; the remote host's rows carry its badge.
  expect(texts).toContain("Explain the event bus");
  expect(texts).toContain("Needs You");
  expect(texts).toContain("Build box");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label).toBe("Aurora, Explain the event bus, Idle");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_idle")?.role).toBe("link");
  app.dispose();
});

test("a generated project icon takes the colour its project name alone derives", async () => {
  // core/model/projects.ts projectIdentityKey(name) = JSON.stringify(["project", name.trim().toLowerCase()]): the
  // same colour on every host, folder, pin and grouping. harbor-api hashes over the original ten colours
  // (emerald); the 14 added palette colours are picked only. Ink & Signal fills the icon with the light tone.
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_permission");
  expect(
    app.viewStyle("id:sidebar-row-project-icon-ses_fx_permission >> id:project-icon-fallback")?.backgroundColor,
  ).toBe("#6cae96ff");
  app.dispose();
});

test("a generated initial scales from its badge: 13.5 pt on the 22 pt pointer badge, 15.5 on the 26 pt touch one, semibold (500, 550 on phones)", async () => {
  for (const [platform, width, tile, font, weight] of [["macos", 1200, 22, 13.5, 500], ["android", 384, 26, 15.5, 550]] as const) {
    const app = await open(ENTRY, { platform, width, height: 850 });
    await app.waitFor("id:sidebar-session-row-ses_fx_idle");
    const selector = "id:sidebar-row-project-icon-ses_fx_idle >> id:project-icon-fallback";
    expect(app.layout(selector)?.width).toBe(tile);
    const letter = app.spanStyle(`${selector} >> text:/^A$/ >> nth=0`);
    expect(letter.fontSize).toBe(font);
    expect(letter.fontWeight).toBe(weight);
    app.dispose();
  }
});

test("a row is 11.5 + two lines of the base step's line height + 11.5: 65 at the 15 default, 63 at 14.5, 73 at 18", async () => {
  // The mockup's `.srow` padded 7 (54 at 14.5); the user asked for more room between sessions, so 11.5: the lines follow
  // the Interface size, and rows sit edge to edge.
  for (const [size, line, height] of [[15, 21, 65], [14.5, 20, 63], [18, 25, 73]] as const) {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app-settings": JSON.stringify({ uiBaseFontSize: size }), "@hoorse:type-scale": "4" } });
    await app.waitFor("id:sidebar-session-row-ses_fx_idle");
    const row = app.layout("id:sidebar-session-row-ses_fx_idle");
    const meta = app.layout("id:sidebar-session-row-ses_fx_idle >> id:sidebar-workspace-meta-line");
    expect([size, Math.round(meta?.height ?? 0), Math.round(row?.height ?? 0)]).toEqual([size, line, height]);
    app.dispose();
  }
});

test("rows in a group follow each other at their own height (the 65 pitch), the lines centred in the row", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_permission");
  const ids = ["ses_fx_timeline", "ses_fx_permission", "ses_fx_question"];
  const rows = ids.map((id) => app.layout(`id:sidebar-session-row-${id}`)!).sort((a, b) => a.y - b.y);
  for (const row of rows) expect(row.height).toBe(65);
  for (let i = 1; i < rows.length; i++) expect(rows[i]!.y - rows[i - 1]!.y).toBe(65);
  // The title line 11.5 below the row's top, the meta line 11.5 above its bottom: the hover and selected fill is even.
  const row = app.layout("id:sidebar-session-row-ses_fx_permission")!;
  const title = app.layout("id:sidebar-session-row-ses_fx_permission >> id:sidebar-session-title-ses_fx_permission")!;
  const meta = app.layout("id:sidebar-session-row-ses_fx_permission >> id:sidebar-workspace-meta-line")!;
  expect(Math.round(title.y - row.y)).toBe(12);
  expect(Math.abs(title.y - row.y - 11.5)).toBeLessThan(1);
  expect(Math.abs(row.y + row.height - (meta.y + meta.height) - 11.5)).toBeLessThan(1);
  app.dispose();
});

test("pressing a row opens its session and marks it selected", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_idle")?.selected).toBe(false);
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => lastRoute(app).includes("ses_fx_idle"));
  expect(app.accessibility("id:sidebar-session-row-ses_fx_idle")?.selected).toBe(true);
  const selected = app.viewStyle("id:sidebar-session-row-ses_fx_idle")?.backgroundColor;
  const other = app.viewStyle("id:sidebar-session-row-ses_fx_working")?.backgroundColor;
  expect(selected).toBeDefined();
  expect(selected === other).toBe(false);
  app.dispose();
});

test("only top-level sessions are rows: a parent has no disclosure chip, and its running subagent shows on its row", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_parent");
  expect(app.count("id:sidebar-workspace-expand-ses_fx_parent")).toBe(0);
  expect(app.count("id:sidebar-session-row-ses_fx_child_running")).toBe(0);
  expect(app.count("id:sidebar-session-row-ses_fx_child_done")).toBe(0);
  // The parent itself is idle while ses_fx_child_running works: it waits on it (rollupSessionStatus).
  expect(app.accessibility("id:session-row-status-ses_fx_parent")?.label).toBe("Session status: Waiting");
  app.dispose();
});

// The host badge draws the host's colour from the identity table's foreground tone (identity-fg-<name>,
// identityForeground) for both the name and the server glyph, in every theme. Settings' preview and the compact
// header use the same component, and the picker swatch is that same tone, so the colour tapped in the picker is
// the colour drawn at the sidebar badge, the host page and the header.
test("every host colour draws one hex: picker swatch, sidebar badge and host page match", async () => {
  for (const theme of ["monokaiDarker", "dark"]) {
    const app = await open("./host-badge-entry.tsx", {
      platform: "macos",
      width: 1000,
      height: 1000,
      storage: { "@hoorse:app-settings": JSON.stringify({ theme }) },
    });
    await app.waitFor("id:swatch-sky");
    for (const color of IDENTITY_COLOR_NAMES) {
      const expected = `${theme} ${color}: sidebar ${IDENTITY_FOREGROUND_DARK[color]}ff, host page ${IDENTITY_FOREGROUND_DARK[color]}ff`;
      expect(
        `${theme} ${color}: sidebar ${app.spanStyle(`text:side-${color}`)?.color}, host page ${app.spanStyle(`text:page-${color}`)?.color}`,
      ).toBe(expected);
      expect(`${theme} ${color}: swatch ${app.viewStyle(`id:swatch-${color}`)?.backgroundColor}`).toBe(
        `${theme} ${color}: swatch ${IDENTITY_FOREGROUND_DARK[color]}ff`,
      );
    }
    app.dispose();
  }
});

test("the selected row's edge takes the session's status colour, and changes with it", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_working");
  const edge = (id: string) => app.viewStyle(`id:sidebar-session-selected-edge-${id}`)?.backgroundColor;
  // Working: the running dot's cyan (Monokai Pro Darker: ink.cyan #5ad4e6), not the accent yellow.
  await app.press("id:sidebar-session-row-ses_fx_working");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_working")?.selected === true);
  expect(edge("ses_fx_working")).toBe("#5ad4e6ff");
  expect(app.count("id:sidebar-session-selected-edge-ses_fx_idle")).toBe(0);
  // Waiting: the waiting dot's cyan too.
  await app.press("id:sidebar-session-row-ses_fx_parent");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_parent")?.selected === true);
  expect(edge("ses_fx_parent")).toBe("#5ad4e6ff");
  // Idle: the soft-yellow idle dot (Monokai Pro Darker: #ead97a), not the accent's full yellow and not Done's grey.
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_idle")?.selected === true);
  expect(edge("ses_fx_idle")).toBe("#ead97aff");
  // Done starts collapsed: open it so the row marked done stays listed.
  await app.press("id:sidebar-status-group-done");
  await app.waitFor("id:sidebar-session-row-ses_fx_done");
  // The status changes to done (Mark as done): the edge becomes the dim dot colour (foreground-muted).
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("text:Mark as done");
  await app.press("role:menuitem[Mark as done]");
  await app.waitUntil(() => app.shows("id:sidebar-session-row-ses_fx_idle"));
  await app.waitUntil(() => (app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Done"));
  await app.waitUntil(() => edge("ses_fx_idle") === "#8e8e8eff");
  app.dispose();
});

test("in the Dark theme the selected Idle edge is its yellow, not the theme's green accent", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:app-settings": JSON.stringify({ theme: "dark" }) },
  });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => app.accessibility("id:sidebar-session-row-ses_fx_idle")?.selected === true);
  // Dark: accent is #20744a, idle's dot is yellow #fbbf24.
  expect(app.viewStyle("id:sidebar-session-selected-edge-ses_fx_idle")?.backgroundColor).toBe("#fbbf24ff");
  app.dispose();
});

test("selecting a row does not shorten its title: the resting kebab overlays the timestamp, it is not reserved in flow", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const row = "id:sidebar-session-row-ses_fx_idle";
  const title = `${row} >> id:sidebar-session-title-ses_fx_idle`;
  const widthBefore = app.layout(title)!.width;
  expect(app.count("id:sidebar-session-resting-kebab-ses_fx_idle")).toBe(0);
  await app.press(row);
  await app.waitUntil(() => app.accessibility(row)?.selected === true);
  // The title box keeps its full width once selected; the painted dots overlay at the row's right instead.
  expect(Math.abs(app.layout(title)!.width - widthBefore)).toBeLessThan(0.5);
  const resting = app.layout("id:sidebar-session-resting-kebab-ses_fx_idle")!;
  const titleBox = app.layout(title)!;
  const stamp = app.layout(`${row} >> id:sidebar-workspace-timestamp`)!;
  const rowBox = app.layout(row)!;
  expect(resting.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width - 0.5);
  expect(resting.x + resting.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
  expect(Math.abs(resting.x + resting.width - (stamp.x + stamp.width))).toBeLessThan(24);
  expect(app.count("id:sidebar-session-resting-kebab-ses_fx_working")).toBe(0);
  app.dispose();
});

test("hovering a row shows its kebab; leaving hides it", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.shows("id:sidebar-session-kebab-ses_fx_idle")).toBe(false);
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:sidebar-session-kebab-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_working");
  await app.waitUntil(() => !app.shows("id:sidebar-session-kebab-ses_fx_idle"));
  expect(app.shows("id:sidebar-session-kebab-ses_fx_working")).toBe(true);
  app.dispose();
});

test("meta line: beside a status pill the branch stays whole and only the folder shrinks", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_permission");
  await app.waitFor("id:sidebar-session-row-ses_fx_review");
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  // The idle row's short pill leaves the branch its natural width: the reference for "whole".
  const naturalBranch = app.layout("id:sidebar-session-row-ses_fx_idle >> id:sidebar-workspace-branch >> text:main")!.width;
  for (const [rowId, pillMax] of [
    ["ses_fx_permission", 86],
    ["ses_fx_review", 114],
  ] as const) {
    const row = `id:sidebar-session-row-${rowId}`;
    const branch = `${row} >> id:sidebar-workspace-branch`;
    const branchText = app.layout(`${branch} >> text:main`)!;
    const pill = app.layout(`${row} >> id:sidebar-workspace-status-chip`)!;
    // The branch is not cut beside the pill: it measures what it measures with room to spare.
    expect(Math.abs(branchText.width - naturalBranch)).toBeLessThan(0.5);
    // The pill (11 pt label, 7 pt padding) was 80 wide for Needs You, 101 for Ready to review. At the 12.5 pt
    // label (an earlier build used 13) with the padding taken back, the pill is no wider than that plus the label's
    // own growth.
    expect(pill.width).toBeLessThanOrEqual(pillMax);
  }
  app.dispose();
});

test("the resting kebab's scrim is opaque over the whole age slot: no digit ghosts through it", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const row = "id:sidebar-session-row-ses_fx_idle";
  await app.press(row);
  await app.waitUntil(() => app.accessibility(row)?.selected === true);
  const scrim = `${row} >> id:sidebar-workspace-trailing-scrim`;
  await app.waitFor(scrim);
  const stamp = app.layout(`${row} >> id:sidebar-workspace-timestamp`)!;
  const scrimBox = app.layout(scrim)!;
  // The age sits wholly inside the scrim's 48 pt, right-aligned with it.
  expect(scrimBox.x).toBeLessThanOrEqual(stamp.x + 0.5);
  expect(Math.abs(scrimBox.x + scrimBox.width - (stamp.x + stamp.width))).toBeLessThan(0.5);
  // The mask is fully opaque well before the age's first glyph: the ramp is only the scrim's left edge.
  const stop = /black (\d+(?:\.\d+)?)%/.exec(TRAILING_SCRIM_MASK);
  expect(stop).not.toBeNull();
  expect(Number(stop![1])).toBeLessThanOrEqual(25);
  app.dispose();
});

test("Done starts collapsed with its row count; one tap opens it, a second closes it, and only a collapsed group counts", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const done = "id:sidebar-status-group-done";
  const count = "id:sidebar-status-group-count-done";
  // The fixture has two done chats (ses_fx_done, ses_fx_aged); the header says so and its rows stay out of the list.
  await app.waitFor(done);
  expect(app.accessibility(done)).toMatchObject({ role: "button", label: "Done group, 2 sessions", expanded: false });
  expect(app.accessibility(count)?.name).toBe("2");
  expect(app.count("id:sidebar-session-row-ses_fx_done")).toBe(0);
  expect(app.count("id:sidebar-session-row-ses_fx_aged")).toBe(0);
  // Every other group starts open: a status group and the offline host's Unknown group both show their rows.
  expect(app.accessibility("id:sidebar-status-group-idle")).toMatchObject({ label: "Idle group", expanded: true });
  expect(app.accessibility("id:sidebar-status-group-unknown")).toMatchObject({ label: "Unknown group", expanded: true });
  expect(app.count("id:sidebar-status-group-count-idle")).toBe(0);
  expect(app.count("id:sidebar-status-group-count-unknown")).toBe(0);
  // A tap opens Done: its rows appear, its count goes away and the spoken label drops the number.
  await app.press(done);
  await app.waitFor("id:sidebar-session-row-ses_fx_done");
  expect(app.accessibility(done)).toMatchObject({ label: "Done group", expanded: true });
  expect(app.count(count)).toBe(0);
  // A second tap closes it again: rows out, count and spoken label back.
  await app.press(done);
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_done"));
  expect(app.accessibility(done)).toMatchObject({ label: "Done group, 2 sessions", expanded: false });
  expect(app.accessibility(count)?.name).toBe("2");
  expect(app.count(count)).toBe(1);
  app.dispose();
});

test("a collapsed Done group keeps the selected chat's row in view: selecting another chat drops it, and a tap lists every row", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const done = "id:sidebar-status-group-done";
  const count = "id:sidebar-status-group-count-done";
  const doneRow = "id:sidebar-session-row-ses_fx_done";
  const agedRow = "id:sidebar-session-row-ses_fx_aged";
  // Open Done, select one of its chats, then collapse the group again.
  await app.press(done);
  await app.waitFor(doneRow);
  await app.press(doneRow);
  await app.waitUntil(() => app.accessibility(doneRow)?.selected === true);
  await app.press(done);
  await app.waitUntil(() => app.count(agedRow) === 0);
  // Collapsed: the selected chat is the group's one row, the other done chat is not, and the count still counts both.
  expect(app.shows(doneRow)).toBe(true);
  expect(app.accessibility(done)).toMatchObject({ label: "Done group, 2 sessions", expanded: false });
  expect(app.accessibility(count)?.name).toBe("2");
  // Selecting another chat drops the Done row; the group stays collapsed.
  await app.press("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => app.count(doneRow) === 0);
  expect(app.accessibility(done)).toMatchObject({ label: "Done group, 2 sessions", expanded: false });
  // A tap opens the group: both chats are listed and the count goes away.
  await app.press(done);
  await app.waitFor(agedRow);
  expect(app.shows(doneRow)).toBe(true);
  expect(app.count(count)).toBe(0);
  app.dispose();
});

test("History with a Done chat remembered: the collapsed Done group keeps that chat's row", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      "@hoorse:app/last-route": JSON.stringify({ kind: "history" }),
      "hoorse:last-session-selection": JSON.stringify({ serverId: "local", sessionID: "ses_fx_done" }),
    },
  });
  await app.waitFor("id:sidebar-status-group-done");
  await app.waitFor("id:sidebar-session-row-ses_fx_done");
  expect(app.count("id:sidebar-session-row-ses_fx_aged")).toBe(0);
  expect(app.accessibility("id:sidebar-status-group-done")).toMatchObject({ label: "Done group, 2 sessions", expanded: false });
  app.dispose();
});

test("a collapsed status group shows its row count at the right end of the header, muted, tabular, same size as the label and never under 12 pt", async () => {
  // At the default UI size the label is sm (13 on both inputs); the count's meta step is 13 on a pointer and 12.5 on touch.
  for (const [platform, width, height, countSize, countWeight] of [["macos", 1200, 800, 13, 300], ["android", 412, 915, 12.5, 350]] as const) {
    const app = await open(ENTRY, { platform, width, height, storage: { "@hoorse:dev/sidebar-scenario": "many" } });
    await app.waitFor("id:sidebar-session-row-ses_fx_idle");
    const done = "id:sidebar-status-group-done";
    const count = "id:sidebar-status-group-count-done";
    // Wait for the label, not just the header: the group nodes (and their count) land after the header mounts, and
    // under gate load an assertion right on waitFor(done) read the label before the count was in it.
    await app.waitUntil(() => app.accessibility(done)?.label === "Done group, 12 sessions");
    // "many": the fixture's two done chats plus ten added ones; all twelve are counted, not just the seven-row preview.
    expect(app.accessibility(count)?.name).toBe("12");
    const header = app.layout(done)!;
    const label = app.layout(`${done} >> text:Done`)!;
    const box = app.layout(count)!;
    // The count sits at the header's right padding: the header's right edge less its px (10 pointer, 12 touch).
    expect(Math.abs(box.x + box.width - (header.x + header.width - (platform === "android" ? 12 : 10)))).toBeLessThan(0.5);
    expect(box.x).toBeGreaterThan(label.x + label.width);
    // Muted, tabular body text, the same size as the label or one step smaller, and never under 12 pt.
    const style = app.spanStyle(`${count} >> text:12`);
    expect(style.color).toBe("#8e8e8eff");
    expect(style.fontSize).toBe(countSize);
    expect(style.fontWeight).toBe(countWeight);
    const labelStyle = app.spanStyle(`${done} >> text:Done`);
    expect(style.fontSize).toBeLessThanOrEqual(labelStyle.fontSize);
    expect(style.fontSize).toBeGreaterThanOrEqual(12);
    app.dispose();
  }
  // At a small Interface size the meta step shrinks below 12; the count stays at the 12 pt floor.
  const small = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app-settings": JSON.stringify({ uiBaseFontSize: 10 }), "@hoorse:type-scale": "4" } });
  await small.waitFor("id:sidebar-status-group-count-done");
  expect(small.spanStyle("id:sidebar-status-group-count-done >> text:2").fontSize).toBe(12);
  small.dispose();
});
