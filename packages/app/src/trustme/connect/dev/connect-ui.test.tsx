// Trustme's first run, sign-in and Devices page in the app, over a fake daemon and the fixture host (dev/Entry.tsx).
// Frames of the same screens: connect.screens.test.tsx.
//   nsh test -j 1 src/trustme/connect/dev/connect-ui.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const SCENARIO_KEY = "@hoorse:dev/trustme-connect-scenario";
const CALLS_KEY = "@hoorse:dev/trustme-connect-calls";
const ROUTE_NOW_KEY = "@hoorse:dev/trustme-connect-route";
const WEBVIEW_KEY = "@hoorse:dev/trustme-connect-webview";
interface Window {
  platform: "android" | "macos" | "web";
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

const webView = (app: App) =>
  JSON.parse(app.storage()[WEBVIEW_KEY] ?? "null") as { src: string; userAgent?: string; allowOrigin: string; allowNavigation: string[] } | null;
const stateOf = (src: string) => /[?&]state=([^&]+)/.exec(src)?.[1] ?? "";

test("a signed-out Trustme app shows Cloudflare's sign-in page, not a code field: no Hoorse, no server, no password", async () => {
  for (const window of [PHONE, DESKTOP]) {
    using app = await open(ENTRY, at("sign-in", window));
    await app.waitFor("id:sign-in-screen", { timeout: 20_000 });
    await app.waitFor("id:sign-in-cloudflare-page");
    expect(app.count("id:sign-in-code")).toBe(0);
    expect(app.count("id:sign-in-submit")).toBe(0);
    const text = app.texts().join("\n");
    expect(text).toContain("Sign in to Trustme");
    expect(text).not.toMatch(/hoorse|github|direct connection|welcome|connect your computer|server|password|address|host|code/i);
    for (const id of ["welcome-screen", "welcome-direct-connection", "welcome-open-settings", "welcome-version"]) expect([id, app.count(`id:${id}`)]).toEqual([id, 0]);
    // The page is the server's sign-in path behind Access, with a fresh state, as this device; Access's and Google's pages may show.
    await app.waitUntil(() => webView(app) !== null);
    const props = webView(app)!;
    const os = window.platform;
    const name = os === "android" ? "Android" : "Mac";
    expect(props.src).toMatch(new RegExp(`^https://trustme\\.example\\.test/trustme/device/access\\?state=[0-9a-f]{64}&name=${name}&platform=${os}$`));
    expect(props.allowOrigin).toBe("https://trustme.example.test");
    expect(props.allowNavigation).toEqual(["trustme.example.test", "*.cloudflareaccess.com", "accounts.google.com", "*.google.com", "*.gstatic.com", "accounts.youtube.com"]);
    // The platform's own browser, not an embedded web view, as Google sees it.
    expect(props.userAgent).toMatch(os === "android" ? /Chrome\/\d+.* Mobile Safari/ : /Version\/\d+.* Safari/);
    expect(props.userAgent).not.toMatch(/; wv\)/);
    expect(calls(app)).toEqual([]);
    expect(routeNow(app)?.kind).toBe("welcome");
  }
});

test("the identity Cloudflare's page hands back signs in: the Dashboard, the device token, the Access token on the TLS address only; a relaunch stays in", async () => {
  const first = await open(ENTRY, at("returns"));
  await first.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  expect(calls(first)).toEqual([{ page: "answered" }]);
  expect(routeNow(first)?.kind).toBe("dashboard");
  expect(first.count("id:sign-in-screen")).toBe(0);
  const kept = first.storage();
  const saved = Object.values(kept).join("\n");
  expect(saved).toContain("tok_example");
  // The Access token goes on the tunnel's address, never the tailnet's plain one.
  const headers = Object.values(kept).find((value) => value.includes("cf-access-token")) ?? "";
  expect(headers).toContain("jwt_example");
  expect(headers).toContain("e2ee:trustme.example.test:443");
  expect(headers).not.toContain("100.64.0.9");
  first.dispose();
  using second = await open(ENTRY, at("sign-in", PHONE, kept));
  await second.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  expect(second.count("id:sign-in-screen")).toBe(0);
  expect(second.count("id:sign-in-cloudflare-page")).toBe(0);
});

test("a reply for another sign-in, or from a page that isn't the server's, signs nothing in", async () => {
  using app = await open(ENTRY, at("stale"));
  await app.waitFor("id:sign-in-cloudflare-page", { timeout: 20_000 });
  await app.waitUntil(() => calls(app).length > 0, { timeout: 10_000 });
  await app.wait(500);
  expect(calls(app)).toEqual([{ page: "posted twice" }]);
  expect(app.count("id:sign-in-cloudflare-page")).toBe(1);
  expect(app.count("id:trustme-dashboard")).toBe(0);
  expect(routeNow(app)?.kind).toBe("welcome");
  expect(Object.values(app.storage()).join("\n")).not.toContain("tok_example");
});

test("the page's refusal shows with Try again, which opens a new sign-in", async () => {
  using app = await open(ENTRY, at("refused"));
  await app.waitFor("id:sign-in-error", { timeout: 20_000 });
  expect(app.texts()).toContain("This account is not part of this Trustme");
  const before = stateOf(webView(app)!.src);
  await app.press("id:sign-in-retry");
  await app.waitUntil(() => stateOf(webView(app)?.src ?? "") !== before, { timeout: 10_000 });
  expect(stateOf(webView(app)!.src)).toMatch(/^[0-9a-f]{64}$/);
  expect(routeNow(app)?.kind).toBe("welcome");
});

test("the web page never shows a sign-in: Access signed the browser in, so it only says when the server can't be reached", async () => {
  using app = await open(ENTRY, { ...at("first-run", DESKTOP), platform: "web" as const });
  await app.waitFor("id:web-unreachable-title", { timeout: 20_000 });
  expect(app.count("id:sign-in-code")).toBe(0);
  expect(app.count("id:sign-in-cloudflare-page")).toBe(0);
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
