// Headless tests of Trustme's agents UI: sidebar, opening main conversations, the side panel, sharing and visibility.
import { expect, open, test } from "nsh/test";
import { FOLDERS, fixtureIds } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 412, height: 915 };
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-scenario";
const ROUTE_NOW_KEY = "@hoorse:dev/trustme-route-now";
const SHARES_KEY = "@hoorse:dev/trustme-shares";
const MAINS_KEY = "@hoorse:dev/trustme-mains";
const SHARE_PROBE_KEY = "@hoorse:dev/trustme-share-probe";

const BROWSER_PHONE = { platform: "web" as const, width: 390, height: 844 };
const at = (storage: Record<string, string> = {}, window: { platform: "macos" | "android" | "web"; width: number; height: number } = WINDOW) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), ...storage },
});
const routeNow = (app: Awaited<ReturnType<typeof open>>) => JSON.parse(app.storage()[ROUTE_NOW_KEY] ?? "null") as Record<string, unknown> | null;
const json = (app: Awaited<ReturnType<typeof open>>, key: string) => JSON.parse(app.storage()[key] ?? "null");

await warmUp(ENTRY, at());

test("the sidebar lists Dashboard first, then agents with icons and status, and Settings in the footer", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-aurora");
  for (const label of ["Trustme", "Dashboard", "New agent", "Needs you", "Aurora Helper", "Harbor Assistant", "Signal Lab", "Notes Keeper", "Alex"]) {
    expect(app.texts()).toContain(label);
  }
  const dashboard = app.layout("id:trustme-sidebar-dashboard")!;
  const aurora = app.layout("id:trustme-agent-row-aurora")!;
  const harbor = app.layout("id:trustme-agent-row-harbor-api")!;
  const signal = app.layout("id:trustme-agent-row-signal-lab")!;
  const notes = app.layout("id:trustme-agent-row-notes")!;
  const footer = app.layout("id:trustme-sidebar-footer")!;
  // Groups: Needs you (Harbor), In progress (Signal Lab), Ready to review (Notes, 2 unread), Available (Aurora).
  const order = [harbor, notes, signal, aurora];
  expect(dashboard.y).toBeLessThan(harbor.y);
  for (let i = 1; i < order.length; i++) expect(order[i - 1]!.y).toBeLessThan(order[i]!.y);
  expect(aurora.y).toBeLessThan(footer.y);
  expect(app.accessibility("id:trustme-sidebar-dashboard")?.selected).toBe(true);
  // The Dashboard badge counts what the cards count as needing you (inbox/source.ts needsYouCount): Harbor's request.
  expect(app.shows("id:trustme-sidebar-dashboard-badge")).toBe(true);
  expect(app.texts()).toContain("1");
  expect(app.accessibility("id:trustme-agent-row-aurora")?.label).toBe("Aurora Helper");
  expect(app.accessibility("id:trustme-agent-row-harbor-api")?.label).toBe("Harbor Assistant, needs you");
  expect(app.accessibility("id:trustme-agent-row-signal-lab")?.label).toBe("Signal Lab, working");
  expect(app.accessibility("id:trustme-agent-row-notes")?.label).toBe("Notes Keeper, 2 unread");
  expect(app.shows("id:trustme-agent-row-aurora >> id:project-icon-fallback")).toBe(true);
  expect(app.shows("id:trustme-agent-row-signal-lab >> id:project-icon-image")).toBe(true);
  expect(app.shows("id:trustme-agent-marks-harbor-api")).toBe(true);
  expect(app.shows("id:trustme-agent-marks-signal-lab")).toBe(true);
  expect(app.shows("id:sidebar-close")).toBe(false);
  // The desktop row is taller than the 28 pt press area; the second line is Sam's message or the assistant's text.
  expect(app.layout("id:trustme-agent-row-aurora")!.height).toBeGreaterThanOrEqual(48);
  expect(app.texts()).toContain("Sam: Book the table for Friday?");
  app.dispose();
});

test("opening an agent shows its main conversation with the chat tabs, and no side panel", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-agent-row-signal-lab");
  await app.press("id:trustme-agent-row-signal-lab");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_working");
  await app.waitUntil(() => json(app, MAINS_KEY)?.length === 1);
  expect(json(app, MAINS_KEY)).toEqual([FOLDERS.lab]);
  await app.waitFor("id:workspace-header-agent-icon");
  await app.waitFor("id:trustme-chat-tabs");
  await app.waitUntil(() => app.accessibility("id:trustme-agent-row-signal-lab")?.selected === true);
  // A Trustme chat has no side panel or side chat: its header holds Files and Settings.
  expect(app.shows("id:side-panel-toggle")).toBe(false);
  expect(app.shows("id:side-chat-availability")).toBe(false);
  await app.waitFor("id:trustme-chat-files");
  await app.waitFor("id:trustme-chat-settings");
  // Settings opens the agent's settings (agents/settings/sheet.tsx); Cancel closes them.
  await app.press("id:trustme-chat-settings");
  await app.waitFor("id:trustme-settings-tabs");
  await app.press("id:trustme-settings-cancel");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  // Notes Keeper has no main session yet: opening it asks the daemon to create (here: return) one.
  await app.press("id:trustme-agent-row-notes");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_notes");
  await app.waitUntil(() => json(app, MAINS_KEY)?.length === 2);
  expect(json(app, MAINS_KEY)).toEqual([FOLDERS.lab, FOLDERS.notes]);
  await app.waitFor("id:workspace-header-agent-icon");
  await app.waitUntil(() => app.accessibility("id:trustme-agent-row-notes")?.selected === true);
  app.dispose();
});

test("on a phone the sidebar is a drawer with a close button, and a chat's header opens the chats sheet", async () => {
  const app = await open(ENTRY, at({}, PHONE));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:header-menu-button");
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-harbor-api");
  expect(app.shows("id:sidebar-close")).toBe(true);
  // The drawer row draws 40 pt with 2 pt of touch-floor slop above and below: a 44 pt press area.
  expect(app.layout("id:trustme-agent-row-harbor-api")!.height).toBeGreaterThanOrEqual(40);
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  await app.waitFor("id:workspace-header-agent-icon");
  expect(app.shows("id:side-panel-toggle")).toBe(false);
  await app.press("id:trustme-chat-switch");
  await app.waitFor("id:trustme-chats-dialog");
  await app.press("id:trustme-chats-dialog-close");
  await app.waitUntil(() => !app.shows("id:trustme-chats-dialog"));
  app.dispose();
});

// Harbor's past chats are the core fixture's two archived Harbor sessions; Aurora's archived session is another agent's.
const PAST_NEWER = fixtureIds.archivedFailed;
const PAST_OLDER = fixtureIds.archivedDone;

test("the tab row's clock lists the agent's past chats, the latest first, and one opens read only", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitUntil(() => routeNow(app)?.sessionId === fixtureIds.needsPermission);
  await app.waitFor("id:trustme-chat-past");
  expect(app.accessibility("id:trustme-chat-past")?.label).toBe("Past chats");
  await app.press("id:trustme-chat-past");
  await app.waitFor("id:trustme-past-chats-dialog");
  await app.waitFor("id:trustme-past-chat-" + PAST_OLDER);
  expect(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.y).toBeLessThan(app.layout("id:trustme-past-chat-" + PAST_OLDER)!.y);
  expect(app.count("id:trustme-past-chat-" + fixtureIds.archived)).toBe(0);
  expect(app.count("id:trustme-past-chat-" + fixtureIds.archivedChild)).toBe(0);
  expect(app.layout("id:trustme-past-chat-" + PAST_OLDER)!.height).toBeGreaterThanOrEqual(44);
  expect(app.accessibility("id:trustme-past-chat-" + PAST_NEWER)?.label).toMatch(/^Webhook signing spike, [A-Z][a-z]{2} \d{1,2}/);
  await app.press("id:trustme-past-chat-" + PAST_NEWER);
  await app.waitUntil(() => routeNow(app)?.sessionId === PAST_NEWER && routeNow(app)?.archived === true);
  await app.waitFor("id:trustme-past-chats-dialog", { state: "gone" });
  // History's read-only open: the archived callout stands where the composer was, and a past chat is not a tab.
  await app.waitFor("id:agent-archived-callout");
  expect(app.count("id:message-input-surface")).toBe(0);
  expect(app.count("id:trustme-chat-tab-" + PAST_NEWER)).toBe(0);
  await app.waitUntil(() => app.texts().includes("Webhook signing spike"));
  app.dispose();
});

test("on a phone the chats sheet lists the past chats under the chats, and one opens read only", async () => {
  const app = await open(ENTRY, at({}, PHONE));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:header-menu-button");
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitUntil(() => routeNow(app)?.sessionId === fixtureIds.needsPermission);
  await app.press("id:trustme-chat-switch");
  await app.waitFor("id:trustme-chats-dialog");
  await app.waitFor("id:trustme-chats-past");
  expect(app.texts()).toContain("Past chats");
  expect(app.layout("id:trustme-chats-main")!.y).toBeLessThan(app.layout("id:trustme-chats-past")!.y);
  expect(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.y).toBeLessThan(app.layout("id:trustme-past-chat-" + PAST_OLDER)!.y);
  expect(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.height).toBeGreaterThanOrEqual(44);
  await app.press("id:trustme-past-chat-" + PAST_OLDER);
  await app.waitUntil(() => routeNow(app)?.sessionId === PAST_OLDER && routeNow(app)?.archived === true);
  await app.waitUntil(() => !app.shows("id:trustme-chats-dialog"));
  await app.waitFor("id:agent-archived-callout");
  expect(app.count("id:message-input-surface")).toBe(0);
  app.dispose();
});

test("sharing sheet: the owner switches people on and off, each saved through trustme.agent.share at once", async () => {
  const app = await open(ENTRY, at({ [SHARE_PROBE_KEY]: "1" }));
  await app.waitFor("id:trustme-agent-share-harbor-api");
  await app.press("id:trustme-agent-share-harbor-api");
  await app.waitFor("id:trustme-share-dialog");
  await app.waitFor("id:trustme-share-person-robin");
  const texts = app.texts();
  for (const label of ["Sharing · Harbor Assistant", "Alex (you)", "Owner", "Sam", "Robin"]) {
    expect(texts).toContain(label);
  }
  expect(String(app.accessibility("id:trustme-share-switch-sam")?.checked)).toBe("true");
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("false");
  await app.press("id:trustme-share-switch-robin");
  await app.waitUntil(() => json(app, SHARES_KEY)?.length === 1);
  expect(json(app, SHARES_KEY)).toEqual([{ directory: FOLDERS.harbor, sharedWith: ["sam", "robin"] }]);
  await app.press("id:trustme-share-done");
  await app.waitFor("id:trustme-share-dialog", { state: "gone" });
  // Reopening reads the agent back from the daemon.
  await app.press("id:trustme-agent-share-harbor-api");
  await app.waitFor("id:trustme-share-dialog");
  await app.waitFor("id:trustme-share-person-robin");
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("true");
  await app.press("id:trustme-share-done");
  await app.waitFor("id:trustme-share-dialog", { state: "gone" });
  app.dispose();
});

test("a refused share shows the error inline, puts the switch back and stays open; trying again succeeds", async () => {
  const app = await open(ENTRY, at({ [SCENARIO_KEY]: "share-error", [SHARE_PROBE_KEY]: "1" }));
  await app.waitFor("id:trustme-agent-share-harbor-api");
  await app.press("id:trustme-agent-share-harbor-api");
  await app.waitFor("id:trustme-share-dialog");
  await app.waitFor("id:trustme-share-person-robin");
  await app.press("id:trustme-share-switch-robin");
  await app.waitFor("id:trustme-share-error");
  expect(app.texts()).toContain("Could not save sharing.");
  expect(app.shows("id:trustme-share-dialog")).toBe(true);
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("false");
  await app.press("id:trustme-share-switch-robin");
  await app.waitUntil(() => json(app, SHARES_KEY)?.length === 1);
  app.dispose();
});

test("the UI reflects the daemon's list: Robin sees only the agents shared with Robin", async () => {
  const app = await open(ENTRY, at({ [SCENARIO_KEY]: "robin" }));
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-aurora");
  await app.waitUntil(() => app.texts().includes("Hello, Robin"));
  expect(app.shows("id:trustme-agent-row-aurora")).toBe(true);
  expect(app.shows("id:trustme-agent-row-signal-lab")).toBe(true);
  expect(app.shows("id:trustme-agent-row-harbor-api")).toBe(false);
  expect(app.shows("id:trustme-agent-row-notes")).toBe(false);
  expect(app.shows("id:trustme-dashboard-agent-aurora")).toBe(true);
  expect(app.shows("id:trustme-dashboard-agent-signal-lab")).toBe(true);
  expect(app.shows("id:trustme-dashboard-agent-harbor-api")).toBe(false);
  expect(app.shows("id:trustme-dashboard-agent-notes")).toBe(false);
  await app.waitFor("id:trustme-inbox-empty");
  app.dispose();
});

test("a chat in a phone's browser shows no Ctrl E hint: Trustme's composer has no keyboard hints", async () => {
  const app = await open(ENTRY, at({ [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_working" }) }, BROWSER_PHONE));
  await app.waitFor("id:message-input");
  await app.waitFor("id:trustme-chat-switch");
  await app.wait(300);
  expect(app.texts()).not.toContain("to focus");
  expect(app.shows("id:message-input-focus-hint")).toBe(false);
});

test("an agent's chat names its next schedule above the composer, and pressing it opens the Schedules", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-agent-row-aurora");
  await app.press("id:trustme-agent-row-aurora");
  await app.waitFor("id:trustme-schedule-chip");
  expect(app.accessibility("id:trustme-schedule-chip")?.label).toContain("Morning standup notes");
  await app.press("id:trustme-schedule-chip");
  await app.waitFor("id:trustme-schedules");
  expect(routeNow(app)?.kind).toBe("dashboard");
  app.dispose();
});

test("no schedule chip for an agent whose schedules are all paused, or on a phone", async () => {
  const paused = await open(ENTRY, at());
  await paused.waitFor("id:trustme-agent-row-harbor-api");
  await paused.press("id:trustme-agent-row-harbor-api");
  await paused.waitFor("id:message-input");
  await paused.wait(300);
  expect(paused.shows("id:trustme-schedule-chip")).toBe(false);
  paused.dispose();
  const phone = await open(ENTRY, at({ [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" }) }, PHONE));
  await phone.waitFor("id:message-input");
  await phone.wait(300);
  expect(phone.shows("id:trustme-schedule-chip")).toBe(false);
  phone.dispose();
});
