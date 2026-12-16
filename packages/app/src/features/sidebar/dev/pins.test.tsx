// Headless tests of session pins: the row menu's Pin and
// Unpin, the pinned group above the status groups, the Pin shortcut on the selected chat, and a daemon
// whose pins subscribe errors, which offers no Pin and looks exactly like a sidebar without pins.
//   nsh test src/features/sidebar/dev/pins.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const IDLE = "ses_fx_idle";
const WORKING = "ses_fx_working";
const DONE = "ses_fx_done";
const row = (id: string) => `id:sidebar-session-row-${id}`;
/** The rows' ids by their place in the list (top first); a row the list does not lay out is absent. */
function rowOrder(app: App): string[] {
  return [IDLE, WORKING, DONE]
    .map((id) => ({ id, y: app.layout(row(id))?.y }))
    .filter((entry): entry is { id: string; y: number } => entry.y !== undefined)
    .sort((a, b) => a.y - b.y)
    .map((entry) => entry.id);
}
const PINS = "id:sidebar-workspace-pinned-indicator";
const GROUP = "id:sidebar-status-group-pinned";

async function pinFromMenu(app: App, id: string) {
  await app.rightClick(row(id));
  await app.waitFor("role:menuitem[Copy session ID]");
  await app.press("role:menuitem[Pin]");
}

/** Done starts collapsed: open it so its rows (ses_fx_done, ses_fx_aged) are listed. */
async function openDone(app: App) {
  await app.waitFor("id:sidebar-status-group-done");
  await app.press("id:sidebar-status-group-done");
  await app.waitFor(row(DONE));
}

test("Pin in the row menu pins the chat: it leads the list under a Pinned group, with the pin on its row", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  await openDone(app);
  // Before any pin, status grouping orders by status: Working above Idle above Done, and no Pinned group.
  expect(rowOrder(app)).toEqual([WORKING, IDLE, DONE]);
  expect(app.shows(GROUP)).toBe(false);
  expect(app.count(PINS)).toBe(0);
  // The row's menu offers Pin (the catalog's menu title) after Rename and before Archive.
  await app.rightClick(row(IDLE));
  await app.waitFor("role:menuitem[Copy session ID]");
  const menu = app.texts();
  expect(menu).toContain("Pin");
  expect(menu.indexOf("Rename")).toBeLessThan(menu.indexOf("Pin"));
  expect(menu.indexOf("Pin")).toBeLessThan(menu.indexOf("Archive"));
  await app.press("role:menuitem[Pin]");
  await app.waitFor(GROUP);
  await app.waitUntil(() => app.count(PINS) === 1);
  // The pinned chat leads whatever its status; the rows below keep their order.
  await app.waitUntil(() => rowOrder(app).join() === [IDLE, WORKING, DONE].join());
  // Pin a second chat of another status: the newest pin leads, whatever its status.
  await pinFromMenu(app, WORKING);
  await app.waitUntil(() => rowOrder(app).join() === [WORKING, IDLE, DONE].join());
  await app.waitUntil(() => app.count(PINS) === 2);
  // A pinned row's hover control is its Unpin, and its menu offers Unpin.
  await app.hover(row(IDLE));
  await app.waitFor(`id:sidebar-session-kebab-${IDLE}`);
  await app.waitFor("label:Unpin chat");
  await app.press(`id:sidebar-session-kebab-${IDLE}`);
  await app.waitFor("role:menuitem[Copy session ID]");
  await app.press("role:menuitem[Unpin]");
  // Idle is back below Working with no pin on its row; Working keeps its pin.
  await app.waitUntil(() => app.count(PINS) === 1);
  await app.waitUntil(() => rowOrder(app).join() === [WORKING, IDLE, DONE].join());
  app.dispose();
});

test("the Pinned group collapses like any other group", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  await pinFromMenu(app, IDLE);
  await app.waitFor(GROUP);
  await app.press(GROUP);
  await app.waitUntil(() => !app.shows(row(IDLE)));
  expect(app.shows(row(WORKING))).toBe(true);
  // Collapsed, any group shows its row count at the right; opening it brings the rows back without the count.
  expect(app.accessibility(GROUP)).toMatchObject({ label: "Pinned group, 1 session", expanded: false });
  expect(app.accessibility("id:sidebar-status-group-count-pinned")?.name).toBe("1");
  await app.press(GROUP);
  await app.waitFor(row(IDLE));
  expect(app.accessibility(GROUP)).toMatchObject({ label: "Pinned group", expanded: true });
  expect(app.count("id:sidebar-status-group-count-pinned")).toBe(0);
  app.dispose();
});

test("the pinned row leads the Cmd+1 numbering and is listed once (cb7863397c)", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  expect(app.shows(GROUP)).toBe(false);
  await pinFromMenu(app, IDLE);
  await app.waitFor(GROUP);
  await app.waitUntil(() => app.count(PINS) === 1);
  // The header sits above the pinned row, which is listed once.
  expect(app.layout(GROUP)!.y).toBeLessThan(app.layout(row(IDLE))!.y);
  expect(app.count(row(IDLE))).toBe(1);
  // The pinned row leads the numbering: Cmd+1 opens it, whatever group it would be in.
  await app.keyboard.press("mod+1");
  await app.waitUntil(() => app.accessibility(row(IDLE))?.selected === true);
  app.dispose();
});

test("the Pin shortcut (Cmd+Ctrl+Shift+P) toggles the selected chat", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  await app.press(row(IDLE));
  // Nothing is pinned before the shortcut.
  expect(app.count(PINS)).toBe(0);
  await app.keyboard.press("mod+ctrl+shift+p");
  await app.waitFor(GROUP);
  await app.waitUntil(() => app.count(PINS) === 1);
  await app.keyboard.press("mod+ctrl+shift+p");
  await app.waitUntil(() => !app.shows(GROUP));
  await app.waitUntil(() => app.count(PINS) === 0);
  app.dispose();
});

test("a daemon whose pins subscribe errors offers no Pin, and the list is as without pins", async () => {
  // Scenario "no-pins": the local host's daemon has no pins service, so the subscribe errors and
  // no snapshot arrives.
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/sidebar-scenario": "no-pins" } });
  await app.waitFor(row(DONE));
  expect(rowOrder(app)).toEqual([WORKING, IDLE, DONE]);
  await app.rightClick(row(IDLE));
  await app.waitFor("role:menuitem[Copy session ID]");
  const menu = app.texts();
  expect(menu).toContain("Archive");
  expect(menu).toContain("Rename");
  expect(menu.some((text) => /^(Pin|Unpin)/.test(text))).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menuitem[Copy session ID]"));
  await app.hover(row(IDLE));
  await app.waitFor(`id:sidebar-session-kebab-${IDLE}`);
  expect(app.shows("label:Pin chat")).toBe(false);
  expect(app.count("label:Pin chat")).toBe(0);
  // The shortcut does nothing either.
  await app.press(row(IDLE));
  await app.keyboard.press("mod+ctrl+shift+p");
  await app.waitUntil(() => !app.shows(GROUP) && app.count(PINS) === 0);
  expect(app.shows(GROUP)).toBe(false);
  expect(app.count(PINS)).toBe(0);
  app.dispose();
});

test("a 0.1.0-beta.1 daemon with no marks service hides Pin and Done, keeps the catalog, and shows the outdated callout", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:dev/sidebar-scenario": "no-pins", "@hoorse:dev/sidebar-daemon-version": "0.1.0-beta.1" },
  });
  await app.waitFor(row(DONE));
  // The native catalog still loads, in the same order as without a marks service.
  expect(rowOrder(app)).toEqual([WORKING, IDLE, DONE]);
  await app.waitFor("id:daemon-outdated-callout");
  expect(app.texts()).toContain("Daemon out of date");
  expect(app.texts()).toContain("studio runs daemon v0.1.0-beta.1. This app is v0.1.0.");
  // No Pins group, no Pin action, no Mark as done; the rest of the row menu works.
  expect(app.shows(GROUP)).toBe(false);
  expect(app.count(PINS)).toBe(0);
  await app.rightClick(row(IDLE));
  await app.waitFor("role:menuitem[Copy session ID]");
  const menu = app.texts();
  expect(menu).toContain("Archive");
  expect(menu.some((text) => /^(Pin|Unpin|Mark as done)$/.test(text))).toBe(false);
  expect(app.shows(`id:sidebar-workspace-menu-mark-as-done-${IDLE}`)).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menuitem[Copy session ID]"));
  app.dispose();
});

test("a Pinned group past the preview folds no row into Show more, and the list still opens", async () => {
  // Scenario "many-pinned": eleven pinned chats, four more than a status group shows before "Show more"
  // (a pin is the user's own choice to keep the chat on top, so the group folds none).
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/sidebar-scenario": "many-pinned" } });
  await app.waitFor(GROUP);
  const pinned = ["ses_fx_done", ...Array.from({ length: 10 }, (_, i) => `ses_fx_more_${i}`)];
  for (const id of pinned) await app.waitFor(row(id));
  expect(app.count(PINS)).toBe(pinned.length);
  // Nothing is folded behind a toggle: the only chats past a preview would be in another group.
  expect(app.shows("label:Show more")).toBe(false);
  app.dispose();
});

// Move above and Move below need a daemon that keeps the order (0.1.0); the dev entry's daemon says its version here.
const DAEMON = (version: string) => ({ ...WINDOW, storage: { "@hoorse:dev/sidebar-daemon-version": version } });
const menuItem = (label: string) => `role:menuitem[${label}]`;

test("Move above and Move below in a pinned row's menu reorder the pinned group, omitting directions past the ends", async () => {
  const app = await open(ENTRY, DAEMON("0.1.0"));
  await app.waitFor(row(IDLE));
  await openDone(app);
  // Pins, oldest first: the newest leads.
  await pinFromMenu(app, IDLE);
  await pinFromMenu(app, WORKING);
  await pinFromMenu(app, DONE);
  await app.waitUntil(() => app.count(PINS) === 3);
  await app.waitUntil(() => rowOrder(app).join() === [DONE, WORKING, IDLE].join());
  // Only the middle row has both directions.
  for (const id of [DONE, WORKING, IDLE]) {
    await app.rightClick(row(id));
    await app.waitFor(menuItem("Copy session ID"));
    const menu = app.texts();
    expect(menu.includes("Move above")).toBe(id !== DONE);
    expect(menu.includes("Move below")).toBe(id !== IDLE);
    if (id === WORKING) {
      expect(menu.indexOf("Unpin")).toBeLessThan(menu.indexOf("Move above"));
      expect(menu.indexOf("Move above")).toBeLessThan(menu.indexOf("Move below"));
      expect(menu.indexOf("Move below")).toBeLessThan(menu.indexOf("Archive"));
    }
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows(menuItem("Copy session ID")));
  }
  await app.rightClick(row(WORKING));
  await app.waitFor(menuItem("Copy session ID"));
  await app.press(menuItem("Move below"));
  await app.waitUntil(() => rowOrder(app).join() === [DONE, IDLE, WORKING].join());
  await app.rightClick(row(WORKING));
  await app.waitFor(menuItem("Copy session ID"));
  await app.press(menuItem("Move above"));
  await app.waitUntil(() => rowOrder(app).join() === [DONE, WORKING, IDLE].join());
  // The first row's Move below does move it.
  await app.rightClick(row(DONE));
  await app.waitFor(menuItem("Move below"));
  await app.press(menuItem("Move below"));
  await app.waitUntil(() => rowOrder(app).join() === [WORKING, DONE, IDLE].join());
  app.dispose();
});

test("a lone pinned chat has nothing to move past, and a daemon older than 0.1.0 offers no Move at all", async () => {
  const lone = await open(ENTRY, DAEMON("0.1.0"));
  await lone.waitFor(row(IDLE));
  await pinFromMenu(lone, IDLE);
  await lone.waitUntil(() => lone.count(PINS) === 1);
  await lone.rightClick(row(IDLE));
  await lone.waitFor(menuItem("Unpin"));
  expect(lone.texts().some((text) => text.startsWith("Move"))).toBe(false);
  lone.dispose();
  const older = await open(ENTRY, DAEMON("0.1.0-beta.1"));
  await older.waitFor(row(IDLE));
  await pinFromMenu(older, IDLE);
  await pinFromMenu(older, WORKING);
  await older.waitUntil(() => older.count(PINS) === 2);
  await older.rightClick(row(IDLE));
  await older.waitFor(menuItem("Unpin"));
  expect(older.texts().some((text) => text.startsWith("Move"))).toBe(false);
  older.dispose();
});

test("Mark as done in a pinned row's menu unpins the chat: it leaves the Pinned group for Done", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  await pinFromMenu(app, IDLE);
  await app.waitFor(GROUP);
  await app.rightClick(row(IDLE));
  await app.waitFor(`id:sidebar-workspace-menu-mark-as-done-${IDLE}`);
  await app.press(`id:sidebar-workspace-menu-mark-as-done-${IDLE}`);
  await app.waitUntil(() => app.count(PINS) === 0 && !app.shows(GROUP));
  // Done starts collapsed and this chat is not the selected one, so its row shows once Done is opened.
  await openDone(app);
  await app.waitUntil(() => (app.accessibility(row(IDLE))?.label ?? "").endsWith("Done"));
  app.dispose();
});

test("Cmd+Shift+D on a pinned chat marks it done and unpins it", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  await pinFromMenu(app, IDLE);
  await app.waitUntil(() => app.count(PINS) === 1);
  await app.press(row(IDLE));
  await app.waitUntil(() => app.accessibility(row(IDLE))?.selected === true);
  await app.keyboard.press("mod+shift+d");
  await app.waitUntil(() => app.count(PINS) === 0 && !app.shows(GROUP));
  await app.waitUntil(() => (app.accessibility(row(IDLE))?.label ?? "").endsWith("Done"));
  app.dispose();
});
