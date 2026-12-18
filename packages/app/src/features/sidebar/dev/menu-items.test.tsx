// Headless tests of the session row menu's items: their test ids, the selected row's shortcuts, and
// Archive on a host that is offline.
//   nsh test src/features/sidebar/dev/menu-items.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const IDLE = "ses_fx_idle";
/** A session on the fixture's Build box, which is offline. */
const OFFLINE = "ses_fx_remote_a";
const row = (id: string) => `id:sidebar-session-row-${id}`;
const item = (name: string, id: string) => `id:sidebar-workspace-menu-${name}-${id}`;

async function menu(app: App, id: string): Promise<string[]> {
  await app.rightClick(row(id));
  await app.waitFor("role:menuitem[Copy session ID]");
  const texts = app.texts();
  return texts.slice(texts.indexOf("Copy session ID"));
}

async function close(app: App) {
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("Copy session ID"));
}

test("only the selected row's menu shows its shortcuts, and Pin and Unpin each have their own id", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor(row(IDLE));
  expect(await menu(app, IDLE)).toEqual(["Copy session ID", "Mark as unread", "Mark as done", "Rename", "Project colour…", "Open in file manager", "Pin", "Archive"]);
  expect([app.shows(item("pin", IDLE)), app.shows(item("unpin", IDLE))]).toEqual([true, false]);
  await app.press("role:menuitem[Pin]");
  await app.waitFor("id:sidebar-status-group-pinned");
  await app.press(row(IDLE));
  await app.waitUntil(() => app.texts().includes("/h/local/s/" + IDLE));
  expect(await menu(app, IDLE)).toEqual(["Copy session ID", "Mark as unread", "Mark as done", "⇧⌘D", "Rename", "Project colour…", "Open in file manager", "Unpin", "⌃⇧⌘P", "Archive", "⇧⌘A"]);
  expect([app.shows(item("pin", IDLE)), app.shows(item("unpin", IDLE))]).toEqual([false, true]);
  expect(app.accessibility(item("archive", IDLE))?.disabled).toBeFalsy();
  await close(app);
});

test("a session on an offline host offers Archive disabled", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor(row(OFFLINE));
  expect(await menu(app, OFFLINE)).toContain("Archive");
  expect(app.accessibility(item("archive", OFFLINE))?.disabled).toBe(true);
});
