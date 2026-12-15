// Headless tests of the Trustme Dashboard: Needs you, Coming up, Today's runs, the agents grid, and the phone layout.
import { expect, open, test } from "nsh/test";
import { FOLDERS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "../../agents/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 412, height: 915 };
const ROUTE_KEY = "@hoorse:app/last-route";
const ROUTE_NOW_KEY = "@hoorse:dev/trustme-route-now";
const MAINS_KEY = "@hoorse:dev/trustme-mains";

const at = (window: { platform: "macos" | "android"; width: number; height: number } = WINDOW) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }) },
});
const routeNow = (app: Awaited<ReturnType<typeof open>>) => JSON.parse(app.storage()[ROUTE_NOW_KEY] ?? "null") as Record<string, unknown> | null;

await warmUp(ENTRY, at());

test("the Dashboard shows the greeting, Needs you, Coming up, Today's runs and the agents grid", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:trustme-dashboard-agent-aurora");
  await app.waitFor("id:trustme-dashboard-hello");
  expect(app.texts()).toContain("Hello, Alex");
  expect(app.texts()).toContain("Dashboard");
  for (const heading of ["Needs you", "Coming up", "Today", "Agents"]) expect(app.texts()).toContain(heading);
  // Needs you: Harbor Assistant's main conversation is waiting for permission.
  await app.waitFor("id:trustme-dashboard-needs-harbor-api");
  expect(app.accessibility("id:trustme-dashboard-needs-harbor-api")?.label).toBe("Harbor Assistant, Needs input");
  expect(app.shows("id:trustme-dashboard-needs-aurora")).toBe(false);
  expect(app.texts()).toContain("Needs input");
  // Coming up: the active standup automation, soonest first; paused and done ones are not listed.
  await app.waitFor("id:trustme-dashboard-coming-aut_fx_standup");
  expect(app.texts()).toContain("Morning standup notes");
  expect(app.texts()).toContain("Weekdays at 09:00 UTC");
  await app.waitFor("id:trustme-dashboard-due-aut_fx_standup");
  expect(app.texts()).toContain("in 5h");
  expect(app.shows("id:trustme-dashboard-coming-aut_fx_deps")).toBe(false);
  expect(app.shows("id:trustme-dashboard-coming-aut_fx_release")).toBe(false);
  // Today: the standup ran today (the dev entry sets its last run to now).
  await app.waitFor("id:trustme-dashboard-run-aut_fx_standup");
  expect(app.texts().some((text) => text.includes("· Fired"))).toBe(true);
  expect(app.shows("id:trustme-dashboard-run-aut_fx_deps")).toBe(false);
  expect(app.shows("id:trustme-dashboard-run-aut_fx_release")).toBe(false);
  // Agents grid: icons, names and status.
  expect(app.accessibility("id:trustme-dashboard-agent-harbor-api")?.label).toBe("Harbor Assistant, Needs input");
  expect(app.accessibility("id:trustme-dashboard-agent-signal-lab")?.label).toBe("Signal Lab, Working");
  expect(app.shows("id:trustme-dashboard-agent-signal-lab >> id:project-icon-image")).toBe(true);
  expect(app.shows("id:trustme-dashboard-agent-aurora >> id:project-icon-fallback")).toBe(true);
  expect(app.shows("id:trustme-dashboard-agent-notes")).toBe(true);
  // Tapping a Needs you card opens that agent's main conversation, then Dashboard returns through the sidebar.
  await app.press("id:trustme-dashboard-needs-harbor-api");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  await app.waitFor("id:workspace-header-agent-icon");
  await app.press("id:trustme-sidebar-dashboard");
  await app.waitUntil(() => routeNow(app)?.kind === "dashboard");
  await app.waitFor("id:trustme-dashboard");
  // Notes Keeper has no main conversation yet: opening it creates (returns) one through trustme.agent.main.
  await app.waitFor("id:trustme-dashboard-agent-notes");
  await app.press("id:trustme-dashboard-agent-notes");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_notes");
  await app.waitUntil(() => JSON.parse(app.storage()[MAINS_KEY] ?? "[]").length === 2);
  expect(JSON.parse(app.storage()[MAINS_KEY])).toEqual([FOLDERS.harbor, FOLDERS.notes]);
  app.dispose();
});

test("on a phone the Dashboard stacks its sections and opens an agent full-screen with its chats sheet", async () => {
  const app = await open(ENTRY, at(PHONE));
  await app.waitFor("id:trustme-dashboard");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:trustme-dashboard-agent-harbor-api");
  for (const heading of ["Needs you", "Coming up", "Today", "Agents"]) expect(app.texts()).toContain(heading);
  const card = app.layout("id:trustme-dashboard-agent-harbor-api")!;
  expect(card.width).toBeLessThanOrEqual(412);
  expect(card.height).toBeGreaterThanOrEqual(44);
  await app.press("id:trustme-dashboard-agent-harbor-api");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  await app.waitFor("id:workspace-header-agent-icon");
  // A Trustme chat has no side panel: the header's chat icon opens the agent's chats sheet.
  expect(app.shows("id:side-panel-toggle")).toBe(false);
  await app.press("id:trustme-chat-switch");
  await app.waitFor("id:trustme-chats-dialog");
  app.dispose();
});
