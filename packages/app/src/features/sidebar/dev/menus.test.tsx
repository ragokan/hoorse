// Headless tests of the sidebar's menus: the session kebab and context menu.
//   nsh test src/features/sidebar/dev/menus.test.tsx
import { expect, open, test } from "nsh/test";
import { alertMessage, alertShown, alertTexts, cancelAlerts, confirmAlerts } from "../../../testing/alerts";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const SCENARIO_KEY = "@hoorse:dev/sidebar-scenario";

test("the kebab opens the session menu; Copy session ID copies it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("text:Copy session ID");
  const texts = app.texts();
  expect(texts).toContain("Rename");
  expect(texts).toContain("Archive");
  expect(texts).not.toContain("Mark as read");
  await app.press("role:menuitem[Copy session ID]");
  await app.waitUntil(() => app.clipboard() === "ses_fx_idle");
});

test("the context menu offers Open in file manager; the kebab does not", async () => {
  // The ContextMenuContent passes openInFileManagerPath always, the kebab
  // (SessionRowRightGroup) only when the rows are grouped by project, which the sidebar no longer offers.
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("text:Copy session ID");
  expect(app.texts()).toContain("Open in file manager");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("Copy session ID"));
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("text:Copy session ID");
  expect(app.texts()).not.toContain("Open in file manager");
});

test("right click opens the same menu; Mark as read clears Ready to review", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_review");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_review")?.label).toContain("Ready to review");
  await app.rightClick("id:sidebar-session-row-ses_fx_review");
  await app.waitFor("text:Mark as read");
  await app.press("role:menuitem[Mark as read]");
  await app.waitUntil(() => !(app.accessibility("id:sidebar-session-row-ses_fx_review")?.label ?? "").includes("Ready to review"));
});

test("Mark as done moves an idle session into the collapsed Done group, which counts it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const done = "id:sidebar-status-group-done";
  expect(app.accessibility(done)).toMatchObject({ label: "Done group, 2 sessions", expanded: false });
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("text:Copy session ID");
  await app.press("role:menuitem[Mark as done]");
  // Done starts collapsed: the row leaves Idle for the Done group's header, whose count and label grow by one.
  await app.waitUntil(() => app.accessibility(done)?.label === "Done group, 3 sessions");
  expect(app.shows("id:sidebar-session-row-ses_fx_idle")).toBe(false);
  expect(app.accessibility("id:sidebar-status-group-count-done")?.name).toBe("3");
  // Opened, the moved row is listed under Done with its Done label.
  await app.press(done);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => (app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Done"));
  expect(app.accessibility(done)).toMatchObject({ label: "Done group", expanded: true });
});

test("a session that never ran is not offered Mark as done: its row says Idle but it has no boundary", async () => {
  // The session was created and never ran: OpenCode has no idle record to mark, so the host would
  // refuse the action. The row still reads Idle, as it always did.
  using app = await open(ENTRY, { ...WINDOW, storage: { [SCENARIO_KEY]: "never-run" } });
  await app.waitFor("id:sidebar-session-row-ses_fx_never_run");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_never_run")?.label ?? "").toContain("Idle");
  await app.rightClick("id:sidebar-session-row-ses_fx_never_run");
  await app.waitFor("text:Copy session ID");
  expect(app.texts()).not.toContain("Mark as done");
  expect(app.shows("id:sidebar-workspace-menu-mark-as-done-ses_fx_never_run")).toBe(false);
  // Its other actions stay.
  expect(app.texts()).toContain("Rename");
});

test("Rename edits the title in place; Enter saves it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.press("role:menuitem[Rename]");
  await app.waitFor("id:sidebar-session-rename-ses_fx_idle");
  expect(app.value("id:sidebar-session-rename-ses_fx_idle")).toBe("Explain the event bus");
  await app.clear("id:sidebar-session-rename-ses_fx_idle");
  await app.type("id:sidebar-session-rename-ses_fx_idle", "Event bus tour");
  await app.submit("id:sidebar-session-rename-ses_fx_idle");
  await app.waitUntil(() => app.texts().includes("Event bus tour"));
  expect(app.shows("id:sidebar-session-rename-ses_fx_idle")).toBe(false);
});

test("a rename the host refuses keeps the old title and says why; the next one goes through", async () => {
  using app = await open(ENTRY, WINDOW);
  const FIELD = "id:sidebar-session-rename-ses_fx_idle";
  const rename = async (title: string) => {
    await app.rightClick("id:sidebar-session-row-ses_fx_idle");
    await app.press("role:menuitem[Rename]");
    await app.waitFor(FIELD);
    await app.clear(FIELD);
    await app.type(FIELD, title);
    await app.submit(FIELD);
  };
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.host.send("dev.sidebar.fail-call", { call: "PATCH /api/session/ses_fx_idle", message: "The title was refused (fixture)" });
  await rename("Event bus tour");
  await app.waitUntil(() => app.texts().includes("The title was refused (fixture)"));
  expect(app.shows(FIELD)).toBe(false);
  expect(app.texts()).toContain("Explain the event bus");
  expect(app.texts()).not.toContain("Event bus tour");
  await app.host.send("dev.sidebar.fail-call", { call: "PATCH /api/session/ses_fx_idle" });
  await rename("Event bus tour");
  await app.waitUntil(() => app.texts().includes("Event bus tour"));
  expect(app.texts()).not.toContain("Explain the event bus");
});

test("Rename takes the focus with the title selected: a key replaces it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.press("role:menuitem[Rename]");
  await app.waitFor("id:sidebar-session-rename-ses_fx_idle");
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:sidebar-session-rename-ses_fx_idle") === "x");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:sidebar-session-rename-ses_fx_idle"));
  expect(app.texts()).toContain("Explain the event bus");
  // The context menu hands the focus back as it closes; the field still ends up with it.
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.press("role:menuitem[Rename]");
  await app.waitFor("id:sidebar-session-rename-ses_fx_idle");
  await app.keyboard.press("y");
  await app.waitUntil(() => app.value("id:sidebar-session-rename-ses_fx_idle") === "y");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:sidebar-session-rename-ses_fx_idle"));
});

test("archiving a session with subagents and nothing running asks nothing and archives its descendants", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_parent");
  // The fixture's running child is what the question is for; with it finished, the tree archives quietly.
  await app.host.send("dev.sidebar.finish-running", null);
  await app.waitUntil(() => app.shows("id:sidebar-session-row-ses_fx_parent"));
  await app.rightClick("id:sidebar-session-row-ses_fx_parent");
  await app.press("role:menuitem[Archive]");
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_parent"));
  expect(app.dialogs()).toHaveLength(0);
});

test("archiving a session whose descendant is running asks about the running work; Cancel keeps it, Archive removes the tree", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_parent");
  await app.rightClick("id:sidebar-session-row-ses_fx_parent");
  cancelAlerts(app);
  await app.press("role:menuitem[Archive]");
  await alertShown(app);
  expect(alertTexts(app)).toContain("This stops the running work. Archive anyway?");
  expect(alertTexts(app).some((text) => text.includes("subagent"))).toBe(false);
  // The optimistic archive hid the row at once; a declined confirmation restores it on the next render.
  await app.waitUntil(() => app.shows("id:sidebar-session-row-ses_fx_parent"));
  await app.rightClick("id:sidebar-session-row-ses_fx_parent");
  confirmAlerts(app);
  await app.press("role:menuitem[Archive]");
  await alertShown(app);
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_parent"));
});

test("Mark as unread puts a read idle session back in Ready to review", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").not.toContain("Ready to review");
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-mark-as-unread-ses_fx_idle");
  // The session menu order: Mark as unread, then Mark as done.
  const texts = app.texts();
  expect(texts.indexOf("Mark as unread")).toBeLessThan(texts.indexOf("Mark as done"));
  await app.press("id:sidebar-workspace-menu-mark-as-unread-ses_fx_idle");
  await app.waitUntil(() => (app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").includes("Ready to review"));
  // Now unread: the menu offers Mark as read instead.
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("text:Mark as read");
  expect(app.shows("id:sidebar-workspace-menu-mark-as-unread-ses_fx_idle")).toBe(false);
});
test("a right click on another session opens its menu in one click while a row's menu is open", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle");
  await app.rightClick("id:sidebar-session-row-ses_fx_review");
  await app.waitFor("id:sidebar-workspace-menu-mark-as-read-ses_fx_review");
  expect(app.shows("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle")).toBe(false);
});

test("a right click on a session opens its menu over an open kebab menu in one click", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle");
  await app.rightClick("id:sidebar-session-row-ses_fx_review");
  await app.waitFor("id:sidebar-workspace-menu-mark-as-read-ses_fx_review");
});

test("a left click on another row, History or Machine closes an open session menu; Escape after it stays closed", async () => {
  for (const target of ["id:sidebar-session-row-ses_fx_review", "id:sidebar-history", "id:sidebar-machine"]) {
    using app = await open(ENTRY, WINDOW);
    await app.waitFor("id:sidebar-session-row-ses_fx_idle");
    await app.rightClick("id:sidebar-session-row-ses_fx_idle");
    await app.waitFor("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle");
    await app.press(target);
    await app.waitUntil(() => !app.shows("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle"));
    await app.keyboard.press("escape");
    await app.wait(200);
    expect(app.shows("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle")).toBe(false);
  }
});

test("a left click elsewhere closes an open kebab menu", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.press("id:sidebar-session-kebab-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle");
  await app.press("id:sidebar-history");
  await app.waitUntil(() => !app.shows("id:sidebar-workspace-menu-mark-as-done-ses_fx_idle"));
});

test("Mark as done shows Done before the host answers, and a refusal restores Idle", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const DONE = "id:sidebar-status-group-done";
  await app.host.send("dev.sidebar.hold-rpc", { method: "marks.apply" });
  // Open Done first so the row can be seen moving into it.
  await app.press(DONE);
  await app.waitFor("id:sidebar-session-row-ses_fx_done");
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("role:menuitem[Mark as done]");
  await app.press("role:menuitem[Mark as done]");
  // The host has not answered yet: the row already says Done (at the top of Done) and no slow pending label shows.
  await app.waitUntil(() => app.shows("id:sidebar-session-row-ses_fx_idle"));
  await app.waitUntil(() => (app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Done"));
  expect(app.texts()).not.toContain("Marking as done...");
  await app.host.send("dev.sidebar.release-rpc", { method: "marks.apply" });
  await app.wait(100);
  expect(app.shows("id:sidebar-session-row-ses_fx_idle")).toBe(true);
  expect((app.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Done")).toBe(true);
  app.dispose();

  using failing = await open(ENTRY, WINDOW);
  await failing.waitFor("id:sidebar-session-row-ses_fx_idle");
  await failing.host.send("dev.sidebar.hold-rpc", { method: "marks.apply", fail: "The session changed; try again when it is Idle" });
  await failing.press(DONE);
  await failing.waitFor("id:sidebar-session-row-ses_fx_done");
  await failing.rightClick("id:sidebar-session-row-ses_fx_idle");
  await failing.waitFor("role:menuitem[Mark as done]");
  await failing.press("role:menuitem[Mark as done]");
  // Done is open: the optimistic row reports Done before the host answers.
  await failing.waitUntil(() => failing.shows("id:sidebar-session-row-ses_fx_idle"));
  await failing.waitUntil(() => (failing.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Done"));
  await failing.host.send("dev.sidebar.release-rpc", { method: "marks.apply" });
  // Refused: the row goes back to Idle, in the Idle group.
  await failing.waitUntil(() => (failing.accessibility("id:sidebar-session-row-ses_fx_idle")?.label ?? "").endsWith("Idle"));
});

test("Archive drops the row before the inspection answers, and a refusal brings it back", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.host.send("dev.sidebar.hold-rpc", { method: "sessions.inspect_archive" });
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("role:menuitem[Archive]");
  await app.press("role:menuitem[Archive]");
  await app.waitUntil(() => !app.shows("id:sidebar-session-row-ses_fx_idle"));
  await app.host.send("dev.sidebar.release-rpc", { method: "sessions.inspect_archive" });
  await app.wait(100);
  expect(app.shows("id:sidebar-session-row-ses_fx_idle")).toBe(false);
  app.dispose();

  using failing = await open(ENTRY, WINDOW);
  await failing.waitFor("id:sidebar-session-row-ses_fx_idle");
  await failing.host.send("dev.sidebar.hold-rpc", { method: "sessions.archive", fail: "The sessions changed. Inspect them again before archiving." });
  await failing.rightClick("id:sidebar-session-row-ses_fx_idle");
  await failing.waitFor("role:menuitem[Archive]");
  await failing.press("role:menuitem[Archive]");
  await failing.waitUntil(() => !failing.shows("id:sidebar-session-row-ses_fx_idle"));
  await failing.host.send("dev.sidebar.release-rpc", { method: "sessions.archive" });
  await failing.waitUntil(() => failing.shows("id:sidebar-session-row-ses_fx_idle"));
});

// Remove worktree: OpenCode's worktree.remove for a session whose folder is one of a project's worktrees.
test("Remove worktree asks first, says what happens to the folder and its sessions, then removes it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  // A session in the project's own folder has no worktree to remove.
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("text:Copy session ID");
  expect(app.texts()).not.toContain("Remove worktree…");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("Copy session ID"));
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  await app.waitFor("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  const texts = app.texts();
  expect(texts.indexOf("Remove worktree…")).toBeLessThan(texts.indexOf("Archive"));
  cancelAlerts(app);
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await alertShown(app);
  expect(alertTexts(app)).toContain("Remove worktree?");
  const message = alertTexts(app).find((text) => text.includes("/Users/demo/code/aurora-worktrees/feature-retry"));
  expect(message).toContain("deletes the folder");
  expect(message).toContain("Its sessions stay");
  // The fixture's running subagent works in that folder.
  expect(message).toContain("Still running there: Subagent: scan npm licenses (subagent).");
  expect(calls(app).some((call) => call.method === "DELETE" && call.path === "/api/worktree")).toBe(false);
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  confirmAlerts(app);
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await alertShown(app);
  await app.waitUntil(() => calls(app).some((call) => call.method === "DELETE" && call.path === "/api/worktree"));
  expect(calls(app).find((call) => call.method === "DELETE" && call.path === "/api/worktree")?.body).toEqual({
    projectID: "prj_aurora",
    directory: "/Users/demo/code/aurora-worktrees/feature-retry",
    force: false,
  });
  await app.waitFor("text:Worktree removed");
});

test("a worktree with changes asks again before removing it with force", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [WORKTREE_DIRTY_KEY]: "true" } });
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  confirmAlerts(app);
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await alertShown(app);
  // The second ask is its own alert, answered the same way.
  await alertShown(app);
  expect(alertTexts(app)).toContain("Remove anyway?");
  expect(alertTexts(app).some((text) => text.includes("modified or untracked files"))).toBe(true);
  await app.waitUntil(() => removals(app).some((body) => body.force === true));
  expect(removals(app).map((body) => body.force)).toEqual([false, true]);
  await app.waitFor("text:Worktree removed");
});

// The device bug: a session in a worktree OpenCode's worktree.create made was never offered Remove worktree, since
// OpenCode records the worktree in worktree.list only and the project's sandboxes stay empty.
test("a session in an agent's new worktree offers Remove worktree, and removing it asks first", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.host.send("dev.sidebar.agent-worktree-session", { title: "Worktree row check" });
  await app.waitFor("text:Worktree row check");
  await app.rightClick("text:Worktree row check");
  await app.waitFor("text:Copy session ID");
  await app.waitUntil(() => app.texts().includes("Remove worktree…"));
  confirmAlerts(app);
  await app.press("role:menuitem[Remove worktree…]");
  await alertShown(app);
  expect(alertTexts(app).some((text) => text.includes("/Users/demo/code/aurora-worktrees/row-check"))).toBe(true);
  await app.waitUntil(() => removals(app).length === 1);
  expect(removals(app)[0]).toEqual({ projectID: "prj_aurora", directory: "/Users/demo/code/aurora-worktrees/row-check", force: false });
});

// OpenCode removes a worktree with commits on no branch without refusing.
test("Remove worktree keeps commits on no branch under one first", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [WORKTREE_RISK_KEY]: JSON.stringify({ commits: 2 }) } });
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  app.onDialog((dialog) => dialog.buttons.find((button) => button === "Keep as a branch") ?? null);
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await alertShown(app);
  expect(alertMessage(app)).toContain("2 commits there are on no branch, tag or remote and would be lost.");
  expect(alertMessage(app)).toContain("Keep as a branch saves them as kept-3f2a9c1.");
  await app.waitUntil(() => removals(app).length === 1);
  expect(calls(app).map((call) => call.method)).toEqual(["BRANCH", "DELETE"]);
  expect(calls(app)[0]!.body).toEqual({ branch: "kept-3f2a9c1", create: true });
  await app.waitFor("text:Worktree removed. Its commits are on kept-3f2a9c1.");
});

// Nor does it refuse, or stop, one with a session running in it.
test("Remove worktree names the running subagents of its sessions, whatever their folder", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [WORKTREE_RISK_KEY]: JSON.stringify({ elsewhere: true }) } });
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  cancelAlerts(app);
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await alertShown(app);
  // Only that one: the other running sessions are neither in the folder nor under a session in it.
  expect(alertMessage(app)).toContain("Still running there: Subagent: scan npm licenses (subagent). Removing the folder does not stop it.");
});

test("a worktree whose branch cannot be made stays", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [WORKTREE_RISK_KEY]: JSON.stringify({ commits: 1, branchError: "cannot lock ref" }) } });
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  app.onDialog((dialog) => dialog.buttons.find((button) => button === "Keep as a branch") ?? null);
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  await alertShown(app);
  expect(alertMessage(app)).toContain("1 commit there is on no branch, tag or remote and would be lost.");
  await app.waitFor("text:cannot lock ref");
  expect(removals(app)).toEqual([]);
});

test("Remove worktree says when the commits there could not be checked", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [WORKTREE_RISK_KEY]: JSON.stringify({ commits: null }) } });
  await app.waitFor("id:sidebar-session-row-ses_fx_worktree");
  cancelAlerts(app);
  await app.rightClick("id:sidebar-session-row-ses_fx_worktree");
  await app.press("id:sidebar-workspace-menu-remove-worktree-ses_fx_worktree");
  const asked = await alertShown(app);
  expect(alertMessage(app)).toContain("Its commits could not be checked: any on no branch, tag or remote would be lost.");
  expect(asked.buttons).toEqual(["Cancel", "Remove"]);
  expect(removals(app)).toEqual([]);
});

const WORKTREE_DIRTY_KEY = "@hoorse:dev/sidebar-worktree-dirty";
const WORKTREE_RISK_KEY = "@hoorse:dev/sidebar-worktree-risk";
const CALLS_KEY = "@hoorse:dev/sidebar-calls";
type Call = { method: string; path: string; body?: Record<string, unknown> };
function calls(app: { storage(): Record<string, string> }): Call[] {
  return JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as Call[];
}
function removals(app: { storage(): Record<string, string> }) {
  return calls(app).filter((call) => call.method === "DELETE" && call.path === "/api/worktree").map((call) => call.body ?? {});
}
