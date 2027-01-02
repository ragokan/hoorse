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

const BROWSER_PHONE = { platform: "web" as const, width: 390, height: 844 };
const at = (storage: Record<string, string> = {}, window: { platform: "macos" | "android" | "web"; width: number; height: number } = WINDOW) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), ...storage },
});
const routeNow = (app: Awaited<ReturnType<typeof open>>) => JSON.parse(app.storage()[ROUTE_NOW_KEY] ?? "null") as Record<string, unknown> | null;
const json = (app: Awaited<ReturnType<typeof open>>, key: string) => JSON.parse(app.storage()[key] ?? "null");

await warmUp(ENTRY, at());

test("the sidebar lists Dashboard first, then agents with faces and their line, and the person in the footer", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-aurora");
  for (const label of ["Trustme", "Dashboard", "Schedules", "New helper", "Needs you", "Aurora Helper", "Harbor Assistant", "Signal Lab", "Notes Keeper", "Alex"]) {
    expect(app.texts()).toContain(label);
  }
  const dashboard = app.layout("id:trustme-sidebar-dashboard")!;
  const aurora = app.layout("id:trustme-agent-row-aurora")!;
  const harbor = app.layout("id:trustme-agent-row-harbor-api")!;
  const signal = app.layout("id:trustme-agent-row-signal-lab")!;
  const notes = app.layout("id:trustme-agent-row-notes")!;
  const footer = app.layout("id:trustme-sidebar-footer")!;
  // Groups: Needs you (Harbor), Ready (Notes, 2 unread), Working (Signal Lab), Resting (Aurora).
  const order = [harbor, notes, signal, aurora];
  expect(dashboard.y).toBeLessThan(harbor.y);
  for (let i = 1; i < order.length; i++) expect(order[i - 1]!.y).toBeLessThan(order[i]!.y);
  expect(aurora.y).toBeLessThan(footer.y);
  expect(app.accessibility("id:trustme-sidebar-dashboard")?.selected).toBe(true);
  // The badge counts what the Dashboard lists: Harbor's two requests and Notes Keeper's finished reply.
  expect(app.texts("id:trustme-sidebar-dashboard-badge")).toEqual(["3"]);
  const label = (agent: string) => app.accessibility("id:trustme-agent-row-" + agent)?.label;
  expect(label("aurora")).toMatch(/^Aurora Helper, Resting\. /);
  expect(label("harbor-api")).toMatch(/^Harbor Assistant, Needs you\. /);
  expect(label("signal-lab")).toMatch(/^Signal Lab, Working\. /);
  expect(label("notes")).toMatch(/^Notes Keeper, Ready\. /);
  // A face for the agent without a picture; the picture someone uploaded for Signal Lab stays.
  expect(app.shows("id:trustme-agent-row-aurora >> id:agent-face-idle")).toBe(true);
  expect(app.shows("id:trustme-agent-row-signal-lab >> id:project-icon-image")).toBe(true);
  expect(app.shows("id:sidebar-close")).toBe(false);
  // The desktop row is taller than the 28 pt press area.
  expect(app.layout("id:trustme-agent-row-aurora")!.height).toBeGreaterThanOrEqual(48);
  app.dispose();
});

test("opening an agent shows its main conversation with no tabs and no side panel; the header has Chats and files, and Settings", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-agent-row-signal-lab");
  await app.press("id:trustme-agent-row-signal-lab");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_working");
  await app.waitUntil(() => json(app, MAINS_KEY)?.length === 1);
  expect(json(app, MAINS_KEY)).toEqual([FOLDERS.lab]);
  await app.waitFor("id:workspace-header-agent-icon");
  await app.waitUntil(() => app.accessibility("id:trustme-agent-row-signal-lab")?.selected === true);
  // A Trustme chat has no side panel or side chat.
  expect(app.shows("id:side-panel-toggle")).toBe(false);
  expect(app.shows("id:side-chat-availability")).toBe(false);
  await app.waitFor("id:trustme-chat-more");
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

test("on a phone the Chats and files sheet closes from its close button and with Back", async () => {
  const app = await open(ENTRY, at({}, PHONE));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:header-menu-button");
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-more-dialog");
  await app.press("id:trustme-more-dialog-close");
  await app.waitUntil(() => !app.shows("id:trustme-more-dialog"));
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-more-dialog");
  // Back leaves the files for the chats first, then closes.
  await app.press("id:trustme-chat-files");
  await app.waitFor("id:trustme-files");
  await app.back();
  await app.waitFor("id:trustme-chats-main");
  expect(app.shows("id:trustme-more-dialog")).toBe(true);
  await app.back();
  await app.waitUntil(() => !app.shows("id:trustme-more-dialog"));
  expect(routeNow(app)?.sessionId).toBe("ses_fx_permission");
  app.dispose();
});

test("in a wide Android window Back leaves the files for the chats, then closes the card", async () => {
  using app = await open(ENTRY, at({}, { ...PHONE, width: 1000 }));
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitFor("id:trustme-chat-more");
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-chat-files");
  await app.press("id:trustme-chat-files");
  await app.waitFor("id:trustme-files");
  await app.back();
  await app.waitFor("id:trustme-chats-main");
  await app.wait(300);
  expect(app.shows("id:trustme-more-dialog")).toBe(true);
  await app.back();
  await app.waitUntil(() => !app.shows("id:trustme-more-dialog"));
});

// Harbor's past chats are the core fixture's two archived Harbor sessions; Aurora's archived session is another agent's.
const PAST_NEWER = fixtureIds.archivedFailed;
const PAST_OLDER = fixtureIds.archivedDone;

test("Chats and files lists the agent's past chats, the latest first, and one opens read only", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitUntil(() => routeNow(app)?.sessionId === fixtureIds.needsPermission);
  await app.waitFor("id:trustme-chat-more");
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-more-dialog");
  await app.waitFor("id:trustme-past-chat-" + PAST_OLDER);
  expect(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.y).toBeLessThan(app.layout("id:trustme-past-chat-" + PAST_OLDER)!.y);
  expect(app.count("id:trustme-past-chat-" + fixtureIds.archived)).toBe(0);
  expect(app.count("id:trustme-past-chat-" + fixtureIds.archivedChild)).toBe(0);
  expect(app.layout("id:trustme-past-chat-" + PAST_OLDER)!.height).toBeGreaterThanOrEqual(44);
  expect(app.accessibility("id:trustme-past-chat-" + PAST_NEWER)?.label).toMatch(/^Webhook signing spike, [A-Z][a-z]{2} \d{1,2}/);
  await app.press("id:trustme-past-chat-" + PAST_NEWER);
  await app.waitUntil(() => routeNow(app)?.sessionId === PAST_NEWER && routeNow(app)?.archived === true);
  await app.waitFor("id:trustme-more-dialog", { state: "gone" });
  // History's read-only open: the archived callout stands where the composer was.
  await app.waitFor("id:agent-archived-callout");
  expect(app.texts()).toContain("This chat is archived");
  expect(app.count("id:message-input-surface")).toBe(0);
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Webhook signing spike.")));
  // Restored, it takes the helper's model: nothing in the chat can change the one it had.
  await app.press("id:agent-unarchive");
  await app.waitFor("id:agent-archived-callout", { state: "gone" });
  await app.waitUntil(() => json(app, "@hoorse:dev/trustme-models") !== null);
  expect(json(app, "@hoorse:dev/trustme-models")).toEqual({ [PAST_NEWER]: { providerID: "claude-agent", id: "claude-sonnet-5-6", variant: "high" } });
  app.dispose();
});

test("on a phone the Chats and files sheet lists the past chats under the chats, and one opens read only", async () => {
  const app = await open(ENTRY, at({}, PHONE));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:header-menu-button");
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitUntil(() => routeNow(app)?.sessionId === fixtureIds.needsPermission);
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-more-dialog");
  await app.waitFor("id:trustme-past-chat-" + PAST_OLDER);
  expect(app.texts()).toContain("Past chats");
  expect(app.layout("id:trustme-chats-main")!.y).toBeLessThan(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.y);
  expect(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.y).toBeLessThan(app.layout("id:trustme-past-chat-" + PAST_OLDER)!.y);
  expect(app.layout("id:trustme-past-chat-" + PAST_NEWER)!.height).toBeGreaterThanOrEqual(44);
  await app.press("id:trustme-past-chat-" + PAST_OLDER);
  await app.waitUntil(() => routeNow(app)?.sessionId === PAST_OLDER && routeNow(app)?.archived === true);
  await app.waitUntil(() => !app.shows("id:trustme-more-dialog"));
  await app.waitFor("id:agent-archived-callout");
  expect(app.count("id:message-input-surface")).toBe(0);
  app.dispose();
});

// Harbor Assistant's sharing, the way the app reaches it: its chat, the header's Settings, the Sharing tab.
async function openSharing(app: Awaited<ReturnType<typeof open>>): Promise<void> {
  await app.waitFor("id:trustme-agent-row-harbor-api");
  await app.press("id:trustme-agent-row-harbor-api");
  await app.waitFor("id:trustme-chat-settings");
  await openSharingTab(app);
}
async function openSharingTab(app: Awaited<ReturnType<typeof open>>): Promise<void> {
  await app.press("id:trustme-chat-settings");
  await app.waitFor("id:trustme-settings-tab-sharing");
  await app.press("id:trustme-settings-tab-sharing");
  await app.waitFor("id:trustme-share-person-robin");
}

test("sharing: the owner switches people on and off, each saved through trustme.agent.share at once", async () => {
  const app = await open(ENTRY, at());
  await openSharing(app);
  const texts = app.texts();
  for (const label of ["Harbor Assistant · Settings", "Alex (you)", "Owner", "Sam", "Robin"]) {
    expect(texts).toContain(label);
  }
  expect(String(app.accessibility("id:trustme-share-switch-sam")?.checked)).toBe("true");
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("false");
  await app.press("id:trustme-share-switch-robin");
  await app.waitUntil(() => json(app, SHARES_KEY)?.length === 1);
  expect(json(app, SHARES_KEY)).toEqual([{ directory: FOLDERS.harbor, sharedWith: ["sam", "robin"] }]);
  await app.press("id:trustme-settings-cancel");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  // Reopening reads the agent back from the daemon.
  await openSharingTab(app);
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("true");
  await app.press("id:trustme-settings-cancel");
  await app.waitFor("id:trustme-settings-dialog", { state: "gone" });
  app.dispose();
});

test("a refused share shows the error inline, puts the switch back and stays open; trying again succeeds", async () => {
  const app = await open(ENTRY, at({ [SCENARIO_KEY]: "share-error" }));
  await openSharing(app);
  await app.press("id:trustme-share-switch-robin");
  await app.waitFor("id:trustme-share-error");
  expect(app.texts()).toContain("Could not save sharing.");
  expect(app.shows("id:trustme-settings-dialog")).toBe(true);
  expect(String(app.accessibility("id:trustme-share-switch-robin")?.checked)).toBe("false");
  await app.press("id:trustme-share-switch-robin");
  await app.waitUntil(() => json(app, SHARES_KEY)?.length === 1);
  app.dispose();
});

test("the UI reflects the daemon's list: Robin sees only the agents shared with Robin", async () => {
  const app = await open(ENTRY, at({ [SCENARIO_KEY]: "robin" }));
  await app.waitFor("id:trustme-sidebar");
  await app.waitFor("id:trustme-agent-row-aurora");
  expect(app.shows("id:trustme-agent-row-aurora")).toBe(true);
  expect(app.shows("id:trustme-agent-row-signal-lab")).toBe(true);
  expect(app.shows("id:trustme-agent-row-harbor-api")).toBe(false);
  expect(app.shows("id:trustme-agent-row-notes")).toBe(false);
  // Harbor's requests are not Robin's to see, on the Dashboard either.
  await app.waitFor("text:Nobody is waiting for you.");
  expect(app.count("id:trustme-dashboard-waiting")).toBe(0);
  app.dispose();
});

test("a chat in a phone's browser shows no Ctrl E hint: Trustme's composer has no keyboard hints", async () => {
  const app = await open(ENTRY, at({ [ROUTE_KEY]: JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_working" }) }, BROWSER_PHONE));
  await app.waitFor("id:message-input");
  await app.waitFor("id:trustme-chat-more");
  await app.wait(300);
  expect(app.texts()).not.toContain("to focus");
  expect(app.shows("id:message-input-focus-hint")).toBe(false);
});
