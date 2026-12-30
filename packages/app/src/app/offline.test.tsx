// Headless tests of the offline launch: the app over a fixture host whose cache lives in NSH Storage
// (testing/offline-app.tsx). A first run online writes the cache; a second run on the saved Storage is a cold
// launch, with the host unreachable (START_KEY) or reachable. A daemon restart drops the link and the event stream and
// brings them back with a restart reset.
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../testing/warm-up";
import { HOST_ID, PERSON_KEY, START_KEY, TRUSTME_KEY } from "./testing/offline-app";

const ENTRY = "./testing/offline-app.tsx";
const DESKTOP = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "android" as const, width: 390, height: 844 };
const ROUTE_KEY = "@hoorse:app/last-route";
const CHAT = JSON.stringify({ kind: "session", hostId: HOST_ID, sessionId: "ses_fx_idle" });

await warmUp(ENTRY, { ...DESKTOP, storage: { [ROUTE_KEY]: CHAT } });

const cacheKeys = (app: App) => Object.keys(app.storage()).filter((key) => key.startsWith("opencode-"));

/** An online run that opens the chat and lets the cache settle; returns the Storage it left. */
async function warm(window: typeof DESKTOP | typeof PHONE, storage: Record<string, string> = {}) {
  const app = await open(ENTRY, { ...window, storage: { [ROUTE_KEY]: CHAT, ...storage } });
  await app.waitFor("id:user-message", { timeout: 20_000 });
  await app.waitUntil(() => cacheKeys(app).some((key) => key.includes(":tail:")) && cacheKeys(app).some((key) => key.includes("replica")));
  await app.wait(1200);
  const saved = app.storage();
  app.dispose();
  return saved;
}

/** The session list: docked on the desktop, a drawer a person opens on the phone (`inside` names a view in it). */
async function openList(app: App, window: typeof DESKTOP | typeof PHONE, inside = "id:sidebar-history") {
  if (window !== PHONE) return;
  await app.waitFor("id:launch-cover", { state: "gone" });
  // A swipe: the fixture's hidden network buttons lie over the menu button.
  await app.drag("id:mobile-panel-agent", { x: 260, y: 0 });
  await app.waitFor(inside);
  // The drawer's slide: rows still left of the window are not on screen yet.
  await app.wait(300);
}

for (const [name, window] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a cold launch with the host unreachable shows the cached session list and the cached chat`, async () => {
    const saved = await warm(window);
    using app = await open(ENTRY, { ...window, storage: { ...saved, [START_KEY]: "offline" } });
    await app.waitFor("id:user-message", { timeout: 20_000 });
    // The cached chat, read-only: its rows are there while the host is away.
    expect(app.texts()).toContain("How do events flow from the API to the workers?");
    expect(app.texts().some((text) => text.startsWith("Done. The short answer"))).toBe(true);
    // The cached list, with every status Unknown (a status the host can't confirm is not shown).
    await openList(app, window);
    expect(app.texts()).toContain("Explain the event bus");
    expect(app.texts()).toContain("Add jittered retries to the webhook dispatcher");
    expect(app.texts()).toContain("Unknown");
    for (const label of ["Working", "Needs You", "Ready to review", "Failed"]) expect(app.texts()).not.toContain(label);
  }, 120_000);

  test(`${name}: a host lost in the middle of use keeps the list and the chat on screen`, async () => {
    const saved = await warm(window);
    using app = await open(ENTRY, { ...window, storage: saved });
    await app.waitFor("id:user-message", { timeout: 20_000 });
    await app.wait(1000);
    await app.press("id:offline-go-offline");
    await openList(app, window);
    await app.waitUntil(() => app.texts().includes("Unknown"));
    expect(app.texts().some((text) => text.startsWith("Done. The short answer"))).toBe(true);
    expect(app.texts()).toContain("Explain the event bus");
    expect(app.texts()).toContain("Add jittered retries to the webhook dispatcher");
  }, 120_000);
}

const NOTE = /^Offline · last updated /;

for (const [name, window] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a cold launch offline says how old the data is, and keeps Send off with the reason`, async () => {
    const saved = await warm(window);
    using app = await open(ENTRY, { ...window, storage: { ...saved, [START_KEY]: "offline" } });
    await app.waitFor("id:user-message", { timeout: 20_000 });
    await app.waitFor("id:session-service-disconnected");
    const note = app.texts().find((text) => text.includes("· Send is off"));
    expect(note).toMatch(NOTE);
    // The stamp is the replica's save time, not "now" (a launch with no network has nothing newer).
    expect(note).toMatch(/last updated \d{1,2}:\d{2}/);
    await app.type("id:message-input", "A draft the network can wait for");
    expect(app.enabled("id:message-input-send-button")).toBe(false);
    expect(app.value("id:message-input")).toBe("A draft the network can wait for");
  }, 120_000);
}

test("desktop: offline, the sidebar adds no note and its rows cannot write", async () => {
  const saved = await warm(DESKTOP);
  using app = await open(ENTRY, { ...DESKTOP, storage: { ...saved, [START_KEY]: "offline" } });
  await app.waitFor("id:session-service-disconnected");
  // The chat's note says the host is offline; the sidebar shows no note of its own.
  expect(app.count("id:sidebar-offline-note")).toBe(0);
  // The row's menu keeps Copy session ID and drops what writes to the host.
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-copy-id-ses_fx_idle");
  expect(app.enabled("id:sidebar-workspace-menu-archive-ses_fx_idle")).toBe(false);
  expect(app.count("id:sidebar-workspace-menu-rename-ses_fx_idle")).toBe(0);
  expect(app.count("id:sidebar-workspace-menu-pin-ses_fx_idle")).toBe(0);
});

test("desktop: the note goes when the host is back", async () => {
  const saved = await warm(DESKTOP);
  using app = await open(ENTRY, { ...DESKTOP, storage: { ...saved, [START_KEY]: "offline" } });
  await app.waitFor("id:session-service-disconnected");
  await app.press("id:offline-go-online");
  await app.waitFor("id:session-service-disconnected", { state: "gone", timeout: 20_000 });
});

const TIMELINE = JSON.stringify({ kind: "session", hostId: HOST_ID, sessionId: "ses_fx_timeline" });
const LIST = "id:agent-stream-list";

/** The chat rows in the list's viewport, top first: each row's text and its top against the list's. */
function rowsOnScreen(app: App) {
  const list = app.layout(LIST)!;
  const rows: { name: string; y: number }[] = [];
  for (let n = 0; n < app.count("id:stream-row"); n++) {
    const box = app.layout(`id:stream-row >> nth=${n}`);
    if (!box || box.hidden || box.y + box.height <= list.y || box.y >= list.y + list.height) continue;
    rows.push({ name: app.accessibility(`id:stream-row >> nth=${n}`)?.name ?? "", y: Math.round(box.y - list.y) });
  }
  return rows.sort((a, b) => a.y - b.y);
}

for (const [name, window] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: after the daemon restarts, the app is back on the same chat at the same place`, async () => {
    using app = await open(ENTRY, { ...window, storage: { [ROUTE_KEY]: TIMELINE } });
    await app.waitFor(LIST, { timeout: 20_000 });
    await app.waitUntil(() => app.count("id:stream-row") > 0);
    await app.wait(1000);
    for (let notch = 0; notch < 4; notch++) await app.wheel(LIST, { y: -120 });
    await app.wait(1000);
    const before = rowsOnScreen(app);
    expect(before.length).toBeGreaterThan(1);
    await app.press("id:offline-daemon-stop");
    await openList(app, window);
    await app.waitUntil(() => app.texts().includes("Unknown"));
    await app.press("id:offline-daemon-start");
    await app.waitUntil(() => !app.texts().includes("Unknown"), { timeout: 20_000 });
    // Android Back closes the drawer again.
    if (window === PHONE) await app.back();
    await app.wait(1500);
    expect(app.storage()[ROUTE_KEY]).toContain("ses_fx_timeline");
    expect(rowsOnScreen(app)).toEqual(before);
  }, 120_000);
}

// ---- Trustme: the Dashboard, and whose data a device shows ----

const DASHBOARD = JSON.stringify({ kind: "dashboard" });
const HOUSEHOLD = { [TRUSTME_KEY]: "1", [ROUTE_KEY]: DASHBOARD };
const KEPT = ["trustme-agents", "trustme-people", "automations"].map((name) => `opencode-kept:${HOST_ID}:${name}`);

/** An online Trustme run as `person` on `storage`: the Dashboard read, so its values are kept. Returns the Storage it left. */
async function warmDashboard(person: string, storage: Record<string, string> = {}) {
  const app = await open(ENTRY, { ...PHONE, storage: { ...storage, ...HOUSEHOLD, [PERSON_KEY]: person } });
  await app.waitFor("id:trustme-dashboard-agent-grid", { timeout: 20_000 });
  await app.waitUntil(() => KEPT.every((key) => key in app.storage()));
  await app.waitUntil(() => cacheKeys(app).some((key) => key.includes("replica")));
  await app.wait(1200);
  const saved = app.storage();
  app.dispose();
  return saved;
}

test("trustme: a cold launch offline shows the Dashboard from the last data, and its agent opens the cached chat", async () => {
  const chat = await warm(PHONE);
  const saved = await warmDashboard("alex", chat);
  using app = await open(ENTRY, { ...PHONE, storage: { ...saved, ...HOUSEHOLD, [START_KEY]: "offline" } });
  await app.waitFor("id:trustme-dashboard-agent-grid", { timeout: 20_000 });
  expect(app.texts()).toContain("Hello, Alex");
  expect(app.texts()).toContain("Aurora Helper");
  expect(app.texts()).toContain("Harbor Assistant");
  expect(app.texts()).toContain("Morning standup notes");
  expect(app.texts().some((text) => NOTE.test(text))).toBe(true);
  // Nothing is claimed that the host would have to confirm.
  expect(app.count("id:trustme-dashboard-offline")).toBe(0);
  // The Inbox keeps the last requests it had (answering waits for the host) and never says nothing is waiting.
  expect(app.texts()).toContain("Run shell command");
  expect(app.texts()).not.toContain("Nothing is waiting for you.");
  // The launch cover fades out after the Dashboard is up (on a loaded host it is still there): a press beneath it is refused.
  await app.waitFor("id:launch-cover", { state: "gone" });
  // An agent whose conversation the device knows opens it, read-only.
  await app.press("id:trustme-dashboard-agent-aurora");
  await app.waitFor("id:user-message", { timeout: 20_000 });
  expect(app.texts().some((text) => text.startsWith("Done. The short answer"))).toBe(true);
});

test("trustme: a host lost in the middle of use keeps the Dashboard on screen", async () => {
  const saved = await warmDashboard("alex");
  using app = await open(ENTRY, { ...PHONE, storage: { ...saved, ...HOUSEHOLD } });
  await app.waitFor("id:trustme-dashboard-agent-grid", { timeout: 20_000 });
  // The launch cover fades out after the Dashboard is up (on a loaded host it is still there): a press beneath it is refused.
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.press("id:offline-go-offline");
  await app.waitUntil(() => app.texts().some((text) => NOTE.test(text)));
  expect(app.texts()).toContain("Hello, Alex");
  expect(app.texts()).toContain("Aurora Helper");
  expect(app.texts()).toContain("Morning standup notes");
});

test("trustme: another person on the same device never sees the last person's agents, and the cache becomes theirs", async () => {
  const alex = await warmDashboard("alex");
  expect(alex[KEPT[0]!]).toContain("Harbor Assistant");
  const app = await open(ENTRY, { ...PHONE, storage: { ...alex, ...HOUSEHOLD, [PERSON_KEY]: "robin" } });
  await app.waitFor("id:trustme-dashboard-agent-grid", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("Hello, Robin"));
  await openList(app, PHONE, "id:trustme-agent-list");
  expect(app.texts()).not.toContain("Harbor Assistant");
  await app.waitUntil(() => (app.storage()[KEPT[1]!] ?? "").includes("robin") && !(app.storage()[KEPT[0]!] ?? "").includes("Harbor Assistant"));
  expect(JSON.stringify(app.storage())).not.toContain("Harbor Assistant");
  await app.wait(1200);
  const robin = app.storage();
  app.dispose();
  // Robin's cold launch offline: their own last data.
  using cold = await open(ENTRY, { ...PHONE, storage: { ...robin, ...HOUSEHOLD, [PERSON_KEY]: "robin", [START_KEY]: "offline" } });
  await cold.waitFor("id:trustme-dashboard-agent-grid", { timeout: 20_000 });
  expect(cold.texts()).toContain("Hello, Robin");
  expect(cold.texts()).toContain("Aurora Helper");
  await openList(cold, PHONE, "id:trustme-agent-list");
  expect(cold.texts()).not.toContain("Harbor Assistant");
  // Robin's agents have no request the device knows of; offline that is not "nothing is waiting".
  expect(cold.texts()).toContain("Unknown while the host is offline.");
  expect(cold.texts()).not.toContain("Nothing is waiting for you.");
});
