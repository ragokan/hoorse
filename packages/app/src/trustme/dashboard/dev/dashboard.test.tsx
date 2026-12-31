// Headless tests of the Trustme Dashboard: the date, what waits, what is coming up and what ran, the agents' cards, the
// Schedules view, and the empty states. The scenarios are in ./Entry.tsx; the requests' own tests in ../../requests/dev.
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
/** Too narrow for two columns: the cards have the whole width. */
const ONE_COLUMN = { ...WINDOW, width: 1100 };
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

test("the home page: who needs what, the requests, what is coming up and what ran today", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-waiting-harbor-api");
  expect(app.texts("id:trustme-dashboard-summary")).toEqual(["Harbor Assistant and Notes Keeper need an answer from you. Aurora Helper, Signal Lab and Notes Keeper have something to read."]);
  // One approval, one question, and a card for each finished turn nobody has read; an edit in a folder no agent owns stays out.
  await app.waitFor("id:trustme-request-per_fx_migration");
  await app.waitFor("id:question-form-card");
  expect(app.shows("id:trustme-request-per_fx_edit")).toBe(false);
  for (const agent of ["aurora", "signal-lab", "notes"]) expect(app.count("id:trustme-inbox-read-" + agent)).toBe(1);
  expect(app.count("id:trustme-waiting-aurora >> id:agent-face-review")).toBe(1);
  expect(app.texts("id:trustme-sidebar-dashboard-badge")).toEqual(["5"]);
  // Coming up: the active schedule; a paused and an ended one are not.
  expect(app.count("id:trustme-schedule-row-aut_fx_standup")).toBe(1);
  expect(app.count("id:trustme-schedule-row-aut_fx_deps")).toBe(0);
  expect(app.count("id:trustme-schedule-row-aut_fx_release")).toBe(0);
  // Ran today: the row opens the conversation it wrote to.
  await app.press("id:trustme-run-aut_fx_standup");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_working");
});

test("Mark read clears a finished reply on the daemon and in the badge", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-inbox-read-aurora");
  await app.press("id:trustme-inbox-read-aurora");
  await app.waitUntil(() => app.texts("id:trustme-sidebar-dashboard-badge")[0] === "4");
  const reads = JSON.parse(app.storage()[READS_KEY] ?? "[]") as string[];
  expect(reads.some((directory) => directory.endsWith("/aurora"))).toBe(true);
  expect(app.count("id:trustme-waiting-aurora")).toBe(0);
});

test("Schedules in the sidebar opens the Schedules view; Dashboard returns; New schedule validates before it saves", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-sidebar-schedules");
  await app.press("id:trustme-sidebar-schedules");
  await app.waitFor("id:trustme-schedules-list");
  await app.press("id:trustme-sidebar-dashboard");
  await app.waitFor("id:trustme-dashboard-home");
  await app.press("id:trustme-sidebar-schedules");
  await app.waitFor("id:trustme-schedules-list");
  await app.press("id:trustme-schedules-new");
  await app.waitFor("id:trustme-schedule-editor");
  await app.press("id:trustme-schedule-save");
  await app.waitFor("id:trustme-schedule-error");
  expect(app.texts()).toContain("Give the schedule a name.");
  await app.press("id:trustme-schedule-cancel");
  await app.waitFor("id:trustme-schedules-list");
});

test("editing a schedule's name leaves its times as they were, and lists it once", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-sidebar-schedules");
  await app.press("id:trustme-sidebar-schedules");
  const row = "id:trustme-schedule-aut_fx_standup";
  await app.waitFor(row);
  const before = app.texts(row);
  await app.press("id:trustme-schedule-edit-aut_fx_standup");
  await app.waitFor("id:trustme-schedule-editor");
  await app.type("id:trustme-schedule-name", ", short");
  await app.press("id:trustme-schedule-save");
  await app.waitUntil(() => app.texts("id:trustme-schedule-name-aut_fx_standup")[0] === "Morning standup notes, short");
  expect(app.texts(row)).toEqual(before.map((text) => text.replace("Morning standup notes", "Morning standup notes, short")));
  // The other schedule runs code, which this editor can't show and the daemon wouldn't take.
  expect(app.count("id:trustme-schedule-aut_fx_deps")).toBe(1);
  expect(app.count("id:trustme-schedules-list >> text:Edit")).toBe(1);
  app.dispose();
});

test("empty states: no helpers yet, nothing planned and nothing run", async () => {
  const app = await open(ENTRY, at("empty"));
  await app.waitFor("text:No helpers yet. Make one with New helper in the sidebar.");
  await app.waitFor("id:trustme-coming-up-empty");
  await app.waitFor("id:trustme-ran-today-empty");
  expect(app.shows("id:trustme-dashboard-waiting")).toBe(false);
});

test("a phone shows the same page in one column, and an agent opens full-screen with its chats and files", async () => {
  const app = await open(ENTRY, at("default", PHONE));
  await app.waitFor("id:trustme-waiting-open-harbor-api");
  expect(app.layout("id:trustme-coming-up")!.y).toBeGreaterThan(app.layout("id:trustme-dashboard-waiting")!.y + app.layout("id:trustme-dashboard-waiting")!.height);
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:trustme-waiting-open-harbor-api");
  await app.waitUntil(() => routeNow(app)?.kind === "session" && routeNow(app)?.sessionId === "ses_fx_permission");
  await app.waitFor("id:workspace-header-agent-icon");
  expect(app.shows("id:side-panel-toggle")).toBe(false);
  await app.press("id:trustme-chat-more");
  await app.waitFor("id:trustme-more-dialog");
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
  expect(app.accessibility("id:trustme-card-agent-aurora-mail")?.label).toBe("Open Aurora Helper, 20 min ago");
  // Cards stand beside what waits, over what is coming up.
  expect(app.layout("id:trustme-card-aurora-mail")!.x).toBeGreaterThan(app.layout("id:trustme-dashboard-waiting")!.x);
  expect(app.layout("id:trustme-card-aurora-mail")!.y).toBeLessThan(app.layout("id:trustme-coming-up")!.y);
  app.dispose();
  // With the whole width, a small card is narrower than a wide one.
  const narrow = await open(ENTRY, at("cards", ONE_COLUMN));
  await narrow.waitFor("id:trustme-card-aurora-mail");
  expect(narrow.layout("id:trustme-card-aurora-mail")!.width).toBeLessThan(narrow.layout("id:trustme-card-aurora-spend")!.width);
  narrow.dispose();
});

test("no cards, no Cards section", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:trustme-waiting-aurora");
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
  const app = await open(ENTRY, at("cards", ONE_COLUMN));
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
