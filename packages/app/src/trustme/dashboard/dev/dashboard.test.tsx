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
const CARD_EDITS_KEY = "@hoorse:dev/trustme-dashboard-card-edits";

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
  expect(app.accessibility("id:trustme-dashboard-agent-harbor-api")?.label).toBe("Harbor Assistant, Needs you");
  expect(app.accessibility("id:trustme-dashboard-agent-notes")?.label).toBe("Notes Keeper, Needs you");
  expect(app.accessibility("id:trustme-dashboard-agent-signal-lab")?.label).toBe("Signal Lab, Working");
  expect(app.accessibility("id:trustme-dashboard-agent-aurora")?.label).toBe("Aurora Helper, Ready to review");
  expect(app.shows("id:trustme-dashboard-agent-harbor-api >> id:agent-face-needs")).toBe(true);
  expect(app.shows("id:trustme-dashboard-agent-aurora >> id:agent-face-review")).toBe(true);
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

const cardEdits = (app: Awaited<ReturnType<typeof open>>) => JSON.parse(app.storage()[CARD_EDITS_KEY] ?? "[]") as Record<string, unknown>[];
/** Whether the daemon was asked for an edit with all of these fields. */
const editedWith = (app: Awaited<ReturnType<typeof open>>, want: Record<string, unknown>) =>
  cardEdits(app).some((edit) => Object.entries(want).every(([key, value]) => edit[key] === value));
const CARDS = ["aurora-mail", "aurora-spend", "harbor-api-tonight", "harbor-api-tasks", "signal-lab-alerts"];

test("the agents' cards show on the home page, agent by agent: a number, a chart and a note", async () => {
  const app = await open(ENTRY, at("cards"));
  for (const id of CARDS) await app.waitFor("id:trustme-card-" + id);
  expect(app.shows("id:trustme-card-number-mail")).toBe(true);
  expect(app.shows("id:trustme-card-chart-spend")).toBe(true);
  expect(app.shows("id:trustme-card-note-tonight")).toBe(true);
  expect(app.texts()).toContain("Unread mail");
  expect(app.texts()).toContain("Tonight");
  // The chart draws, and the card says whose it is and when it was set.
  expect(app.shows("id:trustme-card-chart-spend >> id:genui-chart-plot")).toBe(true);
  expect(app.accessibility("id:trustme-card-agent-aurora-mail")?.label).toBe("Aurora Helper · 20m ago");
  // Cards come after the Inbox and before the schedules.
  expect(app.layout("id:trustme-card-aurora-mail")!.y).toBeGreaterThan(app.layout("id:trustme-inbox-card")!.y);
  expect(app.layout("id:trustme-card-aurora-mail")!.y).toBeLessThan(app.layout("id:trustme-schedules-card")!.y);
  // A small card is narrower than a wide one.
  expect(app.layout("id:trustme-card-aurora-mail")!.width).toBeLessThan(app.layout("id:trustme-card-aurora-spend")!.width);
  app.dispose();
});

test("no cards, no Cards section", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-dashboard-agent-aurora");
  await app.wait(300);
  expect(app.shows("id:trustme-cards")).toBe(false);
  app.dispose();
});

test("a card's agent button opens the agent's conversation", async () => {
  const app = await open(ENTRY, at("cards"));
  await app.waitFor("id:trustme-card-agent-harbor-api-tonight");
  await app.press("id:trustme-card-agent-harbor-api-tonight");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  app.dispose();
});

test("Edit turns on a card's controls; it resizes, moves within its agent's cards and is removed, each asked of the daemon", async () => {
  const app = await open(ENTRY, at("cards"));
  await app.waitFor("id:trustme-cards-edit");
  expect(app.shows("id:trustme-card-controls-aurora-mail")).toBe(false);
  await app.press("id:trustme-cards-edit");
  await app.waitFor("id:trustme-card-controls-aurora-mail");
  expect(app.texts()).toContain("Done");
  // The first of an agent's cards can't go earlier, the last can't go later.
  expect(app.accessibility("id:trustme-card-earlier-aurora-mail")?.disabled).toBe(true);
  expect(app.accessibility("id:trustme-card-later-aurora-spend")?.disabled).toBe(true);
  // Size: small → wide.
  const before = app.layout("id:trustme-card-aurora-mail")!.width;
  await app.press("id:trustme-card-size-aurora-mail");
  await app.waitUntil(() => app.layout("id:trustme-card-aurora-mail")!.width > before);
  expect(editedWith(app, { op: "size", id: "mail", size: "wide" })).toBe(true);
  // Move later: Aurora's spending card now comes before its mail card.
  await app.press("id:trustme-card-later-aurora-mail");
  await app.waitUntil(() => app.layout("id:trustme-card-aurora-spend")!.y <= app.layout("id:trustme-card-aurora-mail")!.y && app.layout("id:trustme-card-aurora-spend")!.x < app.layout("id:trustme-card-aurora-mail")!.x + 1);
  expect(editedWith(app, { op: "move", id: "mail", direction: "later" })).toBe(true);
  // Remove.
  await app.press("id:trustme-card-remove-signal-lab-alerts");
  await app.waitUntil(() => !app.shows("id:trustme-card-signal-lab-alerts"));
  expect(editedWith(app, { op: "remove", id: "alerts" })).toBe(true);
  await app.press("id:trustme-cards-edit");
  await app.waitUntil(() => !app.shows("id:trustme-card-controls-aurora-mail"));
  app.dispose();
});

test("on a phone the cards stack one to a row inside the screen, with buttons of the size PRESS_SLOP grows to 44 pt", async () => {
  const app = await open(ENTRY, at("cards", PHONE));
  for (const id of CARDS) await app.waitFor("id:trustme-card-" + id);
  for (const id of CARDS) {
    const box = app.layout("id:trustme-card-" + id)!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  expect(app.layout("id:trustme-card-aurora-mail")!.width).toBeGreaterThan(300);
  await app.press("id:trustme-cards-edit");
  await app.waitFor("id:trustme-card-remove-aurora-mail");
  const button = app.layout("id:trustme-card-remove-aurora-mail")!;
  expect(button.height).toBeGreaterThanOrEqual(30);
  app.dispose();
});
