// Trustme's first run, sign-in and Devices page in the app, over a fake daemon and the fixture host (dev/Entry.tsx).
// Frames of the same screens: connect.screens.test.tsx.
//   nsh test -j 1 src/trustme/connect/dev/connect-ui.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const SCENARIO_KEY = "@hoorse:dev/trustme-connect-scenario";
const CALLS_KEY = "@hoorse:dev/trustme-connect-calls";
const ROUTE_NOW_KEY = "@hoorse:dev/trustme-connect-route";
interface Window {
  platform: "android" | "macos";
  width: number;
  height: number;
}
const PHONE: Window = { platform: "android", width: 390, height: 844 };
const DESKTOP: Window = { platform: "macos", width: 1200, height: 800 };
const at = (scenario: string, window: Window = PHONE, storage: Record<string, string> = {}) => ({
  ...window,
  colorScheme: "dark" as const,
  storage: { ...storage, [SCENARIO_KEY]: scenario },
});
const calls = (app: App): Record<string, unknown>[] => JSON.parse(app.storage()[CALLS_KEY] ?? "[]");
const routeNow = (app: App) => JSON.parse(app.storage()[ROUTE_NOW_KEY] ?? "null") as { kind?: string } | null;

await warmUp(ENTRY, at("sign-in"));

test("a Trustme first run is the sign-in and nothing else: no Hoorse, no server, no password, no Direct connection", async () => {
  for (const window of [PHONE, DESKTOP]) {
    using app = await open(ENTRY, at("sign-in", window));
    await app.waitFor("id:sign-in-screen", { timeout: 20_000 });
    await app.waitFor("id:sign-in-code");
    const text = app.texts().join("\n");
    expect(text).toContain("Sign in to Trustme");
    expect(text).not.toMatch(/hoorse|github|direct connection|welcome|connect your computer|server|password|address|host/i);
    for (const id of ["welcome-screen", "welcome-direct-connection", "welcome-open-settings", "welcome-version"]) expect([id, app.count(`id:${id}`)]).toEqual([id, 0]);
    // Nothing to press but the code field and Sign in, which waits for ten characters.
    expect(app.accessibility("id:sign-in-submit")?.disabled).toBe(true);
    expect(calls(app)).toEqual([]);
  }
});

test("a wrong or expired code says so and nothing else; the screen stays", async () => {
  using app = await open(ENTRY, at("sign-in"));
  await app.waitFor("id:sign-in-code", { timeout: 20_000 });
  await app.type("id:sign-in-code", "zzzzz-zzzzz");
  await app.waitUntil(() => app.accessibility("id:sign-in-submit")?.disabled !== true);
  await app.press("id:sign-in-submit");
  await app.waitFor("id:sign-in-error", { timeout: 10_000 });
  expect(app.texts()).toContain("That code is wrong or has expired");
  expect(calls(app)).toEqual([{ redeem: { code: "ZZZZZZZZZZ", name: "Android", platform: "android" } }]);
  expect(app.count("id:sign-in-screen")).toBe(1);
  expect(routeNow(app)?.kind).toBe("welcome");
});

test("a code from a sign-in link fills the field", async () => {
  using app = await open(ENTRY, at("linked"));
  await app.waitFor("id:sign-in-code", { timeout: 20_000 });
  await app.waitUntil(() => app.accessibility("id:sign-in-submit")?.disabled !== true);
  expect(app.value("id:sign-in-code")).toBe("ABCDE-FGHJK");
});

test("the right code signs in and lands on the Dashboard; a relaunch lands there with no sign-in", async () => {
  const first = await open(ENTRY, at("sign-in"));
  await first.waitFor("id:sign-in-code", { timeout: 20_000 });
  // Any case, dash or none, as the person reads it.
  await first.type("id:sign-in-code", "abcdefghjk");
  await first.waitUntil(() => first.accessibility("id:sign-in-submit")?.disabled !== true);
  await first.press("id:sign-in-submit");
  await first.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  expect(calls(first)).toEqual([{ redeem: { code: "ABCDEFGHJK", name: "Android", platform: "android" } }]);
  expect(routeNow(first)?.kind).toBe("dashboard");
  expect(first.count("id:sign-in-screen")).toBe(0);
  const kept = first.storage();
  const redeemed = calls(first);
  first.dispose();
  // The relaunch: the same storage, the app opens in Trustme without asking for anything.
  using second = await open(ENTRY, at("sign-in", PHONE, kept));
  await second.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  expect(second.count("id:sign-in-screen")).toBe(0);
  expect(calls(second)).toEqual(redeemed);
});

test("Settings → Devices lists this person's devices, adds a device with a code and a QR, and removes another", async () => {
  using app = await open(ENTRY, at("devices", DESKTOP));
  await app.waitFor("id:devices-page", { timeout: 20_000 });
  await app.waitFor("id:device-row-dev_phone", { timeout: 20_000 });
  for (const id of ["dev_phone", "dev_mac", "dev_tablet"]) expect([id, app.count(`id:device-row-${id}`)]).toEqual([id, 1]);
  expect(app.count("id:device-this")).toBe(1);
  expect(app.texts().some((text) => /^Android · added [23]d ago · last seen (just now|1m ago)$/.test(text))).toBe(true);
  // Add a device: a code, its QR and the time left.
  expect(app.count("id:devices-pairing")).toBe(0);
  await app.press("id:devices-add");
  await app.waitFor("id:devices-pairing-code", { timeout: 10_000 });
  expect(app.texts()).toContain("7K3QM-X9P2V");
  expect(app.count("id:devices-pairing-qr")).toBe(1);
  expect(app.texts().some((text) => /^Valid for \d+:\d\d$/.test(text))).toBe(true);
  // Remove the Mac: asked first, then its row is gone.
  await app.press("id:device-remove-dev_mac");
  await app.waitFor("id:confirm-dialog");
  await app.press("id:confirm-dialog-confirm");
  await app.waitUntil(() => app.count("id:device-row-dev_mac") === 0, { timeout: 10_000 });
  expect(calls(app)).toEqual([{ pair: true }, { revoke: "dev_mac" }]);
  expect(app.count("id:device-row-dev_phone")).toBe(1);
});
