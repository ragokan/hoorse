// Headless tests of the rebuilt sidebar: groups, row content, states, collapsing, reads and New agent.
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 390, height: 844 };
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-shell-scenario";
const READS_KEY = "@hoorse:dev/trustme-shell-reads";
const COLLAPSED_KEY = "@trustme:sidebar-collapsed";

const at = (scenario: string, storage: Record<string, string> = {}, window: { platform: "macos" | "android"; width: number; height: number } = WINDOW) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), [SCENARIO_KEY]: scenario, ...storage },
});
type App = Awaited<ReturnType<typeof open>>;
const json = (app: App, key: string) => JSON.parse(app.storage()[key] ?? "null");

await warmUp(ENTRY, at("many"));

test("no agents: brand, Dashboard, New agent, an empty note and the person in the footer", async () => {
  const app = await open(ENTRY, at("zero"));
  await app.waitFor("id:trustme-agents-empty");
  for (const label of ["Trustme", "Dashboard", "New agent", "No agents yet.", "Alex"]) expect(app.texts()).toContain(label);
  expect(app.shows("id:trustme-group-needs")).toBe(false);
  app.dispose();
});

test("New agent opens the creation dialog for the sidebar's host", async () => {
  const app = await open(ENTRY, at("zero"));
  await app.waitFor("id:trustme-sidebar-new-agent");
  await app.press("id:trustme-sidebar-new-agent");
  await app.waitFor("id:trustme-new-agent-dialog");
  expect(app.shows("id:trustme-new-agent-stub")).toBe(false);
  app.dispose();
});

test("one agent: a row with its folder-less preview, time and no group but its own", async () => {
  const app = await open(ENTRY, at("one"));
  await app.waitFor("id:trustme-agent-row-agent-1");
  expect(app.shows("id:trustme-group-available")).toBe(true);
  expect(app.shows("id:trustme-group-needs")).toBe(false);
  expect(app.texts()).toContain("Sam: Can you check the order for Friday and tell me when it arrives?");
  expect(app.texts()).toContain("1m");
  app.dispose();
});

test("14 agents: the four groups in order, the pills, counts and the 99+ cap, long Turkish names stay on one line", async () => {
  const app = await open(ENTRY, at("many"));
  await app.waitFor("id:trustme-agent-row-agent-1");
  const y = (id: string) => app.layout("id:" + id)!.y;
  expect(y("trustme-group-needs")).toBeLessThan(y("trustme-group-review"));
  expect(y("trustme-group-review")).toBeLessThan(y("trustme-group-progress"));
  expect(y("trustme-group-progress")).toBeLessThan(y("trustme-group-available"));
  expect(app.texts()).toContain("Needs you · 2");
  expect(app.texts()).toContain("3 new");
  expect(app.texts()).toContain("99+ new");
  expect(app.accessibility("id:trustme-agent-row-agent-2")?.label).toBe("Sağlık - Robin, needs you");
  expect(app.shows("id:trustme-agent-name-agent-5")).toBe(true);
  expect(app.layout("id:trustme-agent-name-agent-5")!.height).toBeLessThan(24);
  expect(app.layout("id:trustme-agent-row-agent-1")!.height).toBeGreaterThanOrEqual(48);
  // Row to row 55 pt: the first design's 52 plus about 5%, rounded (agent-3 and agent-5 are neighbours in Available).
  expect(y("trustme-agent-item-agent-5") - y("trustme-agent-item-agent-3")).toBe(55);
  app.dispose();
});

test("a group collapses, and the choice is remembered on this device", async () => {
  const app = await open(ENTRY, at("many"));
  await app.waitFor("id:trustme-agent-row-agent-4");
  await app.press("id:trustme-group-review");
  await app.waitUntil(() => !app.shows("id:trustme-agent-row-agent-4"));
  await app.waitUntil(() => json(app, COLLAPSED_KEY)?.review === true);
  app.dispose();
  const again = await open(ENTRY, at("many", { [COLLAPSED_KEY]: JSON.stringify({ review: true }) }));
  await again.waitFor("id:trustme-group-review");
  expect(again.shows("id:trustme-agent-row-agent-4")).toBe(false);
  expect(again.shows("id:trustme-agent-row-agent-1")).toBe(true);
  again.dispose();
});

test("opening an agent selects its row and marks the main conversation read", async () => {
  const app = await open(ENTRY, at("many"));
  await app.waitFor("id:trustme-agent-row-agent-1");
  await app.press("id:trustme-agent-row-agent-1");
  await app.waitUntil(() => app.accessibility("id:trustme-agent-row-agent-1")?.selected === true);
  await app.waitFor("id:trustme-agent-selected-agent-1");
  await app.waitUntil(() => json(app, READS_KEY)?.last === "/agents/agent-1");
  app.dispose();
});

test("phone drawer: 40 pt pictures, taller rows and the close button", async () => {
  const app = await open(ENTRY, at("many", {}, PHONE));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:header-menu-button");
  await app.waitFor("id:trustme-agent-row-agent-1");
  expect(app.shows("id:sidebar-close")).toBe(true);
  expect(app.layout("id:trustme-agent-row-agent-1")!.height).toBeGreaterThanOrEqual(60);
  // Phone: 64 pt plus about 5% is 67 pt row to row.
  expect(app.layout("id:trustme-agent-item-agent-5")!.y - app.layout("id:trustme-agent-item-agent-3")!.y).toBe(67);
  app.dispose();
});

// The seven states, on agents with the daemon's drawn tiles: the face's name, and the state in the row's label.
const FACES = [
  ["holiday-plans", "needs", "Holiday Plans, needs you"],
  ["money", "review", "Money, ready to review, 2 unread"],
  ["garden", "failed", "Garden, failed"],
  ["shopping", "working", "Shopping, working"],
  ["homework", "waiting", "Homework, waiting"],
  ["health", "idle", "Health, idle"],
  ["old-letters", "done", "Old Letters, done"],
] as const;

test("each state has its own face in the sidebar and on the Dashboard, and the label names it", async () => {
  const app = await open(ENTRY, at("faces"));
  await app.waitFor("id:trustme-dashboard-agent-money");
  await app.waitFor("id:trustme-agent-row-homework >> id:agent-face-waiting");
  for (const [key, face, label] of FACES) {
    const row = "id:trustme-agent-row-" + key;
    expect([key, app.shows(row + " >> id:agent-face-" + face)]).toEqual([key, true]);
    expect(app.shows(row + " >> id:project-icon-image")).toBe(false);
    expect(app.accessibility(row)?.label).toBe(label);
    const card = "id:trustme-dashboard-agent-" + key;
    expect([key, app.shows(card + " >> id:agent-face-" + face)]).toEqual([key, true]);
    const [name, state] = label.split(", ");
    expect(app.accessibility(card)?.label?.toLowerCase()).toBe((name + ", " + state).toLowerCase());
  }
  // The face shows a running turn, so the row has no spinner; an agent with an uploaded picture keeps both.
  expect(app.count("id:trustme-agent-marks-shopping >> role:progressbar")).toBe(0);
  expect(app.shows("id:trustme-agent-row-family-photos >> id:project-icon-image")).toBe(true);
  expect(app.count("id:trustme-agent-marks-family-photos >> role:progressbar")).toBe(1);
  app.dispose();
});

test("an agent's chats and its Command Center rows show its face", async () => {
  const app = await open(ENTRY, at("faces"));
  await app.waitFor("id:trustme-agent-row-shopping");
  await app.press("id:trustme-agent-row-shopping");
  await app.waitFor("id:workspace-header-agent-icon >> id:agent-face-working");
  expect(app.accessibility("id:workspace-header-agent-icon >> id:agent-face-working")?.label).toBe("Working");
  const tab = "id:trustme-chat-tab-ses_fx_permission";
  await app.waitFor(tab + " >> id:agent-face-needs");
  expect(app.accessibility(tab)?.label).toContain(", Needs you");
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-center-input");
  await app.waitFor("id:command-center-session-local:ses_fx_permission >> id:agent-face-needs");
  app.dispose();
});
