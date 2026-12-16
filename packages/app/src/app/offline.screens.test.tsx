// Frames of the offline launch (docs/connected-hosts.md "Offline: the last data"): a cold launch with the host
// unreachable, and a host lost in the middle of use, for Hoorse (desktop and phone width) and the Trustme build (phone
// width). Nothing here runs in headless tests: the frames need a real target.
//   mkdir -p artifacts/offline && nsh test --target web --browser <chrome-headless-shell> src/app/offline.screens.test.tsx
//   → artifacts/offline/*.png
import { type App, expect, open, test } from "nsh/test";
import { createShot } from "../testing/screenshot";
import { HOST_ID, PERSON_KEY, START_KEY, TRUSTME_KEY } from "./testing/offline-app";

const ENTRY = "./testing/offline-app.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const DESKTOP = { platform: "macos" as const, width: 1200, height: 800, colorScheme: "dark" as const };
const PHONE = { platform: "macos" as const, width: 390, height: 844, colorScheme: "dark" as const };
const chat = JSON.stringify({ kind: "session", hostId: HOST_ID, sessionId: "ses_fx_idle" });
const dashboard = JSON.stringify({ kind: "dashboard" });

const shot = createShot(500, (name: string) => `artifacts/offline/${name}.png`);
const cached = (app: App) => Object.keys(app.storage()).filter((key) => key.startsWith("opencode-"));

/** A first, online run: the chat opened and the list read, so a cache is written. Returns the saved Storage. */
async function warm(window: typeof DESKTOP, storage: Record<string, string>, trustme: boolean) {
  const app = await open(ENTRY, { ...window, storage: { ...storage, ...(trustme ? { [TRUSTME_KEY]: "1" } : {}) } });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  await app.waitFor("id:user-message", { timeout: 20_000 });
  if (trustme) {
    await app.press(window.width < 600 ? "id:header-menu-button" : "id:trustme-sidebar-dashboard");
    if (window.width < 600) await app.press("id:trustme-sidebar-dashboard");
    await app.waitFor("id:trustme-dashboard-agent-aurora", { timeout: 20_000 });
  }
  await app.waitUntil(() => cached(app).some((key) => key.includes(":tail:")) && cached(app).some((key) => key.includes("replica")), { timeout: 20_000 });
  await app.wait(1500);
  const saved = app.storage();
  app.dispose();
  return saved;
}

const flows = [
  { name: "hoorse-desktop", window: DESKTOP, trustme: false },
  { name: "hoorse-phone", window: PHONE, trustme: false },
  { name: "trustme-phone", window: PHONE, trustme: true },
];

for (const flow of flows) {
  test(`${flow.name}: a cold launch with the host unreachable, and a host lost in the middle of use`, async () => {
    const start = flow.trustme ? dashboard : chat;
    const saved = await warm(flow.window, { [ROUTE_KEY]: flow.trustme ? chat : chat }, flow.trustme);
    const storage = { ...saved, [ROUTE_KEY]: start, ...(flow.trustme ? { [TRUSTME_KEY]: "1", [PERSON_KEY]: "alex" } : {}) };

    // Cold launch, host unreachable from the first frame.
    const cold = await open(ENTRY, { ...flow.window, storage: { ...storage, [START_KEY]: "offline" } });
    await cold.wait(3500);
    await shot(cold, `${flow.name}-1-cold-offline`);
    if (flow.window.width < 600 && !flow.trustme) {
      await cold.press("id:header-menu-button");
      await cold.wait(600);
      await shot(cold, `${flow.name}-2-cold-offline-list`);
    }
    if (flow.trustme) {
      await cold.press("id:trustme-dashboard-agent-aurora").catch(() => {});
      await cold.wait(2500);
      await shot(cold, `${flow.name}-2-cold-offline-chat`);
    }
    cold.dispose();

    // Online, then the network goes.
    const live = await open(ENTRY, { ...flow.window, storage });
    await live.wait(3500);
    await live.press("id:offline-go-offline");
    await live.wait(2500);
    await shot(live, `${flow.name}-3-mid-use-offline`);
    if (flow.window.width < 600 && !flow.trustme) {
      await live.press("id:header-menu-button");
      await live.wait(600);
      await shot(live, `${flow.name}-4-mid-use-offline-list`);
    }
    live.dispose();
    expect(true).toBe(true);
  }, 240_000);
}
