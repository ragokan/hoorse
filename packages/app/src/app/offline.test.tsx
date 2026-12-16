// Headless tests of the offline launch: the app over a fixture host whose cache lives in NSH Storage
// (testing/offline-app.tsx). A first run online writes the cache; a second run on the saved Storage is a cold
// launch, with the host unreachable (START_KEY) or reachable.
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../testing/warm-up";
import { HOST_ID, START_KEY } from "./testing/offline-app";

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

for (const [name, window] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a cold launch with the host unreachable shows the cached session list and the cached chat`, async () => {
    const saved = await warm(window);
    const app = await open(ENTRY, { ...window, storage: { ...saved, [START_KEY]: "offline" } });
    await app.waitFor("id:user-message", { timeout: 20_000 });
    // The cached chat, read-only: its rows are there while the host is away.
    expect(app.texts()).toContain("How do events flow from the API to the workers?");
    expect(app.texts().some((text) => text.startsWith("Done. The short answer"))).toBe(true);
    // The cached list, with every status Unknown (a status the host can't confirm is not shown).
    expect(app.texts()).toContain("Explain the event bus");
    expect(app.texts()).toContain("Add jittered retries to the webhook dispatcher");
    expect(app.texts()).toContain("Unknown");
    for (const label of ["Working", "Needs input", "Ready to review", "Failed"]) expect(app.texts()).not.toContain(label);
    app.dispose();
  }, 120_000);

  test(`${name}: a host lost in the middle of use keeps the list and the chat on screen`, async () => {
    const saved = await warm(window);
    const app = await open(ENTRY, { ...window, storage: saved });
    await app.waitFor("id:user-message", { timeout: 20_000 });
    await app.wait(1000);
    await app.press("id:offline-go-offline");
    await app.waitUntil(() => app.texts().includes("Unknown"));
    expect(app.texts().some((text) => text.startsWith("Done. The short answer"))).toBe(true);
    expect(app.texts()).toContain("Explain the event bus");
    expect(app.texts()).toContain("Add jittered retries to the webhook dispatcher");
    app.dispose();
  }, 120_000);
}

const NOTE = /^Offline · last updated /;

for (const [name, window] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a cold launch offline says how old the data is, and keeps Send off with the reason`, async () => {
    const saved = await warm(window);
    const app = await open(ENTRY, { ...window, storage: { ...saved, [START_KEY]: "offline" } });
    await app.waitFor("id:user-message", { timeout: 20_000 });
    await app.waitFor("id:session-service-disconnected");
    const note = app.texts().find((text) => text.includes("Send is off until the host is back."));
    expect(note).toMatch(NOTE);
    // The stamp is the replica's save time, not "now" (a launch with no network has nothing newer).
    expect(note).toMatch(/last updated \d{1,2}:\d{2}/);
    await app.type("id:message-input", "A draft the network can wait for");
    expect(app.enabled("id:message-input-send-button")).toBe(false);
    expect(app.value("id:message-input")).toBe("A draft the network can wait for");
    app.dispose();
  }, 120_000);
}

test("desktop: the sidebar says the host is offline and its rows cannot write", async () => {
  const saved = await warm(DESKTOP);
  const app = await open(ENTRY, { ...DESKTOP, storage: { ...saved, [START_KEY]: "offline" } });
  await app.waitFor("id:sidebar-offline-note");
  expect(app.texts().some((text) => NOTE.test(text))).toBe(true);
  // The row's menu keeps Copy session ID and drops what writes to the host.
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("id:sidebar-workspace-menu-copy-id-ses_fx_idle");
  expect(app.enabled("id:sidebar-workspace-menu-archive-ses_fx_idle")).toBe(false);
  expect(app.count("id:sidebar-workspace-menu-rename-ses_fx_idle")).toBe(0);
  expect(app.count("id:sidebar-workspace-menu-pin-ses_fx_idle")).toBe(0);
  app.dispose();
});

test("desktop: the note goes when the host is back", async () => {
  const saved = await warm(DESKTOP);
  const app = await open(ENTRY, { ...DESKTOP, storage: { ...saved, [START_KEY]: "offline" } });
  await app.waitFor("id:sidebar-offline-note");
  await app.press("id:offline-go-online");
  await app.waitFor("id:sidebar-offline-note", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:session-service-disconnected", { state: "gone" });
  app.dispose();
});
