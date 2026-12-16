// Headless tests of the Trustme Dashboard: the Inbox card (approvals, questions, notices), Schedules, Today, the agents
// grid, the Inbox and Schedules views, and the empty states. The scenarios are in ./Entry.tsx.
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 390, height: 844 };
const ROUTE_KEY = "@hoorse:app/last-route";
const ROUTE_NOW_KEY = "@hoorse:dev/trustme-route-now";
const SCENARIO_KEY = "@hoorse:dev/trustme-dashboard-scenario";
const READS_KEY = "@hoorse:dev/trustme-dashboard-reads";

const at = (
  scenario = "default",
  window: { platform: "macos" | "android"; width: number; height: number } = WINDOW,
) => ({
  ...window,
  storage: { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), [SCENARIO_KEY]: scenario },
});
const routeNow = (app: Awaited<ReturnType<typeof open>>) =>
  JSON.parse(app.storage()[ROUTE_NOW_KEY] ?? "null") as Record<string, unknown> | null;

await warmUp(ENTRY, at());

test("the home page: the Inbox card, Schedules, Today and the agents grid", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-dashboard-agent-aurora");
  expect(app.texts()).toContain("Hello, Alex");
  // Inbox: one approval, one question, and a notice for each finished turn nobody has read.
  expect(app.texts()).toContain("Inbox (5)");
  for (const id of [
    "approval-per_fx_migration",
    "question-frm_fx_cache",
    "notice-aurora",
    "notice-signal-lab",
    "notice-notes",
  ]) {
    await app.waitFor("id:trustme-inbox-" + id);
  }
  // Harbor's approval is its own; the fixture's edit in a folder no agent owns stays out.
  expect(app.shows("id:trustme-inbox-approval-per_fx_edit")).toBe(false);
  // Schedules: two visible schedules, one paused; the ended one is not listed.
  await app.waitFor("id:trustme-schedule-row-aut_fx_standup");
  await app.waitFor("id:trustme-schedule-state-aut_fx_deps");
  expect(app.shows("id:trustme-schedule-row-aut_fx_release")).toBe(false);
  expect(app.texts()).toContain("Morning standup notes");
  // Today: the standup ran today; its row opens the conversation it wrote to.
  await app.waitFor("id:trustme-run-aut_fx_standup");
  await app.press("id:trustme-run-open-aut_fx_standup");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_working");
});

test("agents show their state and last message in the grid", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-dashboard-agent-harbor-api");
  expect(app.accessibility("id:trustme-dashboard-agent-harbor-api")?.label).toBe("Harbor Assistant, Needs input");
  expect(app.accessibility("id:trustme-dashboard-agent-notes")?.label).toBe("Notes Keeper, Needs input");
  expect(app.accessibility("id:trustme-dashboard-agent-signal-lab")?.label).toBe("Signal Lab, Ready to review");
  expect(app.accessibility("id:trustme-dashboard-agent-aurora")?.label).toBe("Aurora Helper, Ready to review");
  expect(app.texts()).toContain("Cleared the noisy alerts; two left to tune.");
});

test("Mark read clears a notice on the daemon and the Inbox count", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-inbox-read-aurora");
  await app.press("id:trustme-inbox-read-aurora");
  await app.waitUntil(() => app.texts().includes("Inbox (4)"));
  const reads = JSON.parse(app.storage()[READS_KEY] ?? "[]") as string[];
  expect(reads.some((directory) => directory.endsWith("/aurora"))).toBe(true);
  expect(app.shows("id:trustme-inbox-notice-aurora")).toBe(false);
});

test("Open inbox shows every item; Dashboard returns to the home page", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-inbox-open");
  await app.press("id:trustme-inbox-open");
  await app.waitFor("id:trustme-inbox");
  await app.waitFor("id:trustme-inbox-approval-per_fx_migration");
  expect(app.shows("id:trustme-schedules-card")).toBe(false);
  await app.press("id:trustme-dashboard-back");
  await app.waitFor("id:trustme-dashboard-agent-grid");
});

test("All schedules opens the Schedules view; New schedule validates before it saves", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-schedules-open");
  await app.press("id:trustme-schedules-open");
  await app.waitFor("id:trustme-schedules-list");
  await app.press("id:trustme-schedules-new");
  await app.waitFor("id:trustme-schedule-editor");
  await app.press("id:trustme-schedule-save");
  await app.waitFor("id:trustme-schedule-error");
  expect(app.texts()).toContain("Give the schedule a name.");
  await app.press("id:trustme-schedule-cancel");
  await app.waitFor("id:trustme-schedules-list");
});

test("empty states: no visible agents means no inbox, schedules or runs", async () => {
  const app = await open(ENTRY, at("empty"));
  await app.waitFor("id:trustme-dashboard-agents-empty");
  await app.waitFor("id:trustme-inbox-empty");
  await app.waitFor("id:trustme-schedules-none");
  await app.waitFor("id:trustme-today-empty");
  expect(app.texts()).toContain("Nothing is waiting for you.");
});

test("a phone width shows the same home page, and an agent opens full-screen with its chats sheet", async () => {
  const app = await open(ENTRY, at("default", PHONE));
  await app.waitFor("id:trustme-inbox-card");
  await app.waitFor("id:trustme-dashboard-agent-aurora");
  expect(app.shows("id:trustme-schedules-card")).toBe(true);
  // An agent opens full-screen; a Trustme chat has no side panel: the header's chat icon opens the agent's chats sheet.
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:trustme-dashboard-agent-harbor-api");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  await app.waitFor("id:workspace-header-agent-icon");
  expect(app.shows("id:side-panel-toggle")).toBe(false);
  await app.press("id:trustme-chat-switch");
  await app.waitFor("id:trustme-chats-dialog");
  app.dispose();
});
