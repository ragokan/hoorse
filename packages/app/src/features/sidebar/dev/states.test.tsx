// Headless tests of what the list shows instead of rows: skeleton, empty state, host callout.
//   nsh test src/features/sidebar/dev/states.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const scenario = (name: string) => ({ ...WINDOW, storage: { "@hoorse:dev/sidebar-scenario": name } });

/**
 * Scrolls a list line (a row, or Show less) wholly into the sidebar's viewport, as a reader would before pressing
 * it. The list is virtualized: a line Show more just revealed below the fold exists only once the list has built its
 * cell, which may come a few frames later.
 */
async function reveal(app: App, selector: string) {
  const list = app.layout("id:sidebar-scroll")!;
  for (let step = 0; step < 8; step++) {
    const row = app.layout(selector);
    if (row && row.y >= list.y && row.y + row.height <= list.y + list.height) return;
    const by = !row
      ? list.height / 2
      : row.y < list.y
        ? row.y - list.y - 8
        : row.y + row.height - (list.y + list.height) + 8;
    await app.scroll("id:sidebar-scroll", by);
  }
  throw new Error(`${selector} never came into the sidebar's viewport`);
}

test("while every host is still loading, the list shows the skeleton", async () => {
  const app = await open(ENTRY, scenario("loading"));
  await app.waitFor("id:sidebar-agent-list-skeleton");
  expect(app.shows("id:sidebar-sessions-header")).toBe(false);
  expect(app.shows("id:sidebar-footer")).toBe(true);
  app.dispose();
});

test("a host without projects shows No projects yet; Add project opens the Add project flow", async () => {
  const app = await open(ENTRY, scenario("empty"));
  await app.waitFor("id:sidebar-project-empty-state");
  expect(app.texts()).toContain("No projects yet");
  expect(app.texts()).toContain("Add a project to get started");
  expect(app.shows("id:sidebar-sessions-header")).toBe(false);
  await app.press("id:sidebar-project-empty-state-action");
  await app.waitFor("id:add-project-flow");
  await app.waitFor("id:add-project-flow-method-directory-search");
  app.dispose();
});

test("the shell's callouts: the desktop one shows wide and stays dismissed; compact shows only native ones", async () => {
  const app = await open(ENTRY, scenario("callouts"));
  await app.waitFor("id:dev-desktop-callout");
  expect(app.texts()).toContain("Desktop update ready");
  expect(app.texts()).toContain("Restart to finish updating.");
  expect(app.shows("role:button[Restart]")).toBe(true);
  expect(app.shows("id:dev-native-callout")).toBe(false);
  await app.press("id:dev-desktop-callout-dismiss");
  await app.waitFor("id:dev-native-callout");
  // Not dismissible: no X.
  expect(app.shows("id:dev-native-callout-dismiss")).toBe(false);
  await app.waitUntil(() => app.storage()["@hoorse:sidebar-callout-dismissals"] === JSON.stringify(["dev-desktop"]));
  app.dispose();

  const phone = await open(ENTRY, { platform: "ios", width: 390, height: 844, storage: { "@hoorse:dev/sidebar-scenario": "callouts" } });
  await phone.waitFor("id:launch-cover", { state: "gone" });
  await phone.waitFor("id:dev-native-callout");
  expect(phone.shows("id:dev-desktop-callout")).toBe(false);
  phone.dispose();
});

test("a host whose sessions fail to load gets a callout with Retry and Host settings", async () => {
  const app = await open(ENTRY, scenario("sync-error"));
  await app.waitFor("id:sidebar-host-callout");
  expect(app.texts()).toContain("studio");
  expect(app.spanStyle("id:sidebar-host-callout >> text:studio").fontWeight).toBe(500);
  expect(app.texts()).toContain("Could not load sessions");
  expect(app.shows("role:button[Retry]")).toBe(true);
  await app.press("role:button[Retry]");
  await app.waitFor("id:sidebar-host-callout");
  await app.press("role:button[Host settings]");
  await app.waitUntil(() => app.texts().includes("/settings/hosts/local?section=hosts"));
  app.dispose();
});

test("an outdated daemon shows the callout; dismissing hides it, and a later version shows it again", async () => {
  const app = await open(ENTRY, scenario("outdated"));
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("Daemon out of date");
  expect(app.texts()).toContain("studio runs daemon v0.0.18. This app is v0.1.0.");
  expect(app.texts()).toContain("Update the Hoorse binary on that computer, then restart the daemon.");
  expect(app.shows("role:button[Dismiss]")).toBe(true);
  await app.press("id:daemon-outdated-callout-dismiss");
  await app.waitFor("id:daemon-outdated-callout", { state: "gone" });
  await app.waitUntil(
    () => app.storage()["@hoorse:sidebar-callout-dismissals"] === JSON.stringify(["daemon-outdated:srv_fixture:0.0.18"]),
  );
  // The dismissal key names the daemon version: at 0.0.18-beta the callout shows again.
  await app.host.send("dev.sidebar.daemon-version", { version: "0.0.18-beta" });
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("studio runs daemon v0.0.18-beta. This app is v0.1.0.");
  app.dispose();
});

test("a current daemon (0.1.0) shows no outdated callout", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:dev/sidebar-scenario": "outdated", "@hoorse:dev/sidebar-daemon-version": "0.1.0" },
  });
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.shows("id:daemon-outdated-callout")).toBe(false);
  app.dispose();
});

test("a 0.1.0-beta.1 daemon is out of date for this 0.1.0 app: the callout names both versions", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:dev/sidebar-scenario": "outdated", "@hoorse:dev/sidebar-daemon-version": "0.1.0-beta.1" },
  });
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("studio runs daemon v0.1.0-beta.1. This app is v0.1.0.");
  app.dispose();
});

test("an outdated daemon's callout shows in the phone drawer (the callout is native)", async () => {
  const app = await open(ENTRY, { platform: "ios", width: 390, height: 844, storage: { "@hoorse:dev/sidebar-scenario": "outdated" } });
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("Daemon out of date");
  expect(app.texts()).toContain("studio runs daemon v0.0.18. This app is v0.1.0.");
  app.dispose();
});

test("the offline fixture host gets no callout (a disconnected host is expected)", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_remote_a");
  expect(app.shows("id:sidebar-host-callout")).toBe(false);
  app.dispose();
});
test("a group past seven rows ends in Show more; done rows wait behind it, Show less folds them again", async () => {
  const app = await open(ENTRY, scenario("many"));
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  // Done starts collapsed: open it to reach its twelve-row preview (the fixture's two plus ten added).
  await app.waitFor("id:sidebar-status-group-done");
  expect(app.accessibility("id:sidebar-status-group-done")?.label).toBe("Done group, 12 sessions");
  await app.press("id:sidebar-status-group-done");
  const more = "label:Show more";
  await app.waitFor(more);
  const hidden = "id:sidebar-session-row-ses_fx_more_9";
  expect(app.shows(hidden)).toBe(false);
  await app.press(more);
  await reveal(app, hidden);
  await reveal(app, "label:Show less");
  await app.press("label:Show less");
  await app.waitUntil(() => !app.shows(hidden));
  app.dispose();
});

test("a selected row past the preview stays shown, hoisted to the top of its group", async () => {
  const app = await open(ENTRY, scenario("many"));
  await app.waitFor("id:sidebar-status-group-done");
  await app.press("id:sidebar-status-group-done");
  await app.waitFor("label:Show more");
  await app.press("label:Show more");
  await reveal(app, "id:sidebar-session-row-ses_fx_more_9");
  await app.press("id:sidebar-session-row-ses_fx_more_9");
  await app.press("label:Show less");
  await app.waitFor("id:sidebar-session-row-ses_fx_more_9");
  expect(app.shows("id:sidebar-session-row-ses_fx_more_8")).toBe(false);
  app.dispose();
});

test("the sidebar has no display preferences menu: Sessions is its label alone", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-sessions-header");
  expect(app.texts()).toContain("SESSIONS");
  expect(app.shows("id:sidebar-display-preferences-menu")).toBe(false);
  app.dispose();
});

test("saved grouping, sort, filter and display settings are ignored: Status grouping with the fixed row items", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      "core.sidebar.v1": JSON.stringify({ groupMode: "project", sort: "manual", hostFilters: [], projectFilters: [], projectOrder: [], sessionOrder: {} }),
      "@hoorse:app/device-settings": JSON.stringify({
        workspaceTitleSource: "branch",
        sidebarWorkspaceTrailing: "diff",
        sidebarRowItems: { branch: false, project: false, host: false },
      }),
    },
  });
  await app.waitFor("id:sidebar-status-list");
  expect(app.shows("id:sidebar-project-list")).toBe(false);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.count("id:sidebar-workspace-branch")).toBeGreaterThan(0);
  expect(app.count("id:sidebar-workspace-project")).toBeGreaterThan(0);
  expect(app.count("id:sidebar-workspace-timestamp")).toBeGreaterThan(0);
  expect(app.count("id:sidebar-workspace-diff")).toBe(0);
  expect(app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label).toContain("Explain the event bus");
  app.dispose();
});
