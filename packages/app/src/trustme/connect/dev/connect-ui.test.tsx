// Trustme's first run, sign-in and Devices page in the app, over a fake daemon and the fixture host (dev/Entry.tsx).
// Frames of the same screens: connect.screens.test.tsx.
//   nsh test -j 1 src/trustme/connect/dev/connect-ui.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { alertShown, confirmAlerts } from "../../../testing/alerts";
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
  JSON.parse(app.storage()[WEBVIEW_KEY] ?? "null") as {
    src: string;
    userAgent?: string;
    allowOrigin: string;
    allowNavigation: string[];
    injectedJavaScript?: string;
  } | null;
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
    expect(props.src).toMatch(new RegExp(`^https://trustme\\.example\\.test/trustme/device/access\\?state=[0-9a-f]{64}&name=${name}&platform=${os}&handoff=app$`));
    expect(props.allowOrigin).toBe("https://trustme.example.test");
    expect(props.allowNavigation).toEqual(["trustme.example.test", "*.cloudflareaccess.com", "accounts.google.com", "*.google.com", "*.gstatic.com", "accounts.youtube.com"]);
    // The platform's own browser, not an embedded web view, as Google sees it.
    expect(props.userAgent).toMatch(os === "android" ? /Chrome\/\d+.* Mobile Safari/ : /Version\/\d+.* Safari/);
    expect(props.userAgent).not.toMatch(/; wv\)/);
    // The app runs the hand-off in the server's page itself (hand-off.ts), so no edge proxy can rewrite it: there, and nowhere else.
    expect(props.injectedJavaScript).toContain('location.origin !== "https://trustme.example.test"');
    expect(props.injectedJavaScript).toContain('location.pathname !== "/trustme/device/access"');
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

test("Google refusing its sign-in in the web view suggests the email code with Try again; leaving Google's refusal takes it away", async () => {
  {
    using app = await open(ENTRY, at("google-refused"));
    await app.waitFor("id:sign-in-error", { timeout: 20_000 });
    expect(app.texts()).toContain("Google won't sign you in here. Try again and get a login code by email instead.");
    const before = stateOf(webView(app)!.src);
    await app.press("id:sign-in-retry");
    await app.waitUntil(() => stateOf(webView(app)?.src ?? "") !== before, { timeout: 10_000 });
    expect(routeNow(app)?.kind).toBe("welcome");
  }
  using back = await open(ENTRY, at("google-back", DESKTOP));
  await back.waitFor("id:sign-in-error", { timeout: 20_000 });
  await back.waitUntil(() => back.count("id:sign-in-error") === 0, { timeout: 10_000 });
  expect(back.texts().join("\n")).not.toContain("Google won't");
  expect(routeNow(back)?.kind).toBe("welcome");
});

test("the server's page handing nothing back ends in an error with Try again after 20 s, not a sign-in that waits for good", async () => {
  // As when Cloudflare's Rocket Loader rewrote the page's script: the page showed "Signing in as …" and never answered.
  for (const window of [DESKTOP, PHONE]) {
    using app = await open(ENTRY, { ...at("stuck", window), clock: {} });
    await app.waitFor("id:sign-in-cloudflare-page", { timeout: 20_000 });
    await app.clock!.runFor(300);
    await app.waitUntil(() => calls(app).some((call) => call.page === "stuck"));
    await app.clock!.runFor(19_000);
    expect(app.count("id:sign-in-error")).toBe(0);
    await app.clock!.runFor(1_500);
    await app.waitFor("id:sign-in-error");
    expect(app.texts()).toContain("Trustme didn't finish signing you in. Try again.");
    const before = stateOf(webView(app)!.src);
    await app.press("id:sign-in-retry");
    await app.waitUntil(() => stateOf(webView(app)?.src ?? "") !== before, { timeout: 10_000 });
    expect(app.count("id:sign-in-error")).toBe(0);
    expect(routeNow(app)?.kind).toBe("welcome");
  }
});

test("the web page never shows a sign-in: Access signed the browser in, so it only says when the server can't be reached", async () => {
  using app = await open(ENTRY, { ...at("first-run", DESKTOP), platform: "web" as const });
  await app.waitFor("id:web-unreachable-title", { timeout: 20_000 });
  expect(app.count("id:sign-in-code")).toBe(0);
  expect(app.count("id:sign-in-cloudflare-page")).toBe(0);
});
test("Settings → Devices lists this person's devices and removes another; no code to add one", async () => {
  using app = await open(ENTRY, at("devices", DESKTOP));
  await app.waitFor("id:devices-page", { timeout: 20_000 });
  await app.waitFor("id:device-row-dev_phone", { timeout: 20_000 });
  for (const id of ["dev_phone", "dev_mac", "dev_tablet"]) expect([id, app.count(`id:device-row-${id}`)]).toEqual([id, 1]);
  expect(app.count("id:device-this")).toBe(1);
  expect(app.texts().some((text) => /^Android · added [23]d ago · last seen (just now|1m ago)$/.test(text))).toBe(true);
  // A new device signs in itself through Cloudflare's page: nothing here makes a code.
  for (const id of ["devices-add", "devices-add-section", "devices-pairing"]) expect([id, app.count(`id:${id}`)]).toEqual([id, 0]);
  // Remove the Mac: asked first, then its row is gone.
  confirmAlerts(app);
  await app.press("id:device-remove-dev_mac");
  await alertShown(app);
  await app.waitUntil(() => app.count("id:device-row-dev_mac") === 0, { timeout: 10_000 });
  expect(calls(app)).toEqual([{ revoke: "dev_mac" }]);
  expect(app.count("id:device-row-dev_phone")).toBe(1);
});

const accessHeaders = (app: App) => Object.values(app.storage()).find((value) => value.includes("cf-access-token")) ?? "";
const signedInWith = (app: App) => String(calls(app).find((call) => "signedInWith" in call)?.signedInWith ?? "none");
const renewal = (app: App) => calls(app).find((call) => call.page === "renewed") as { renew?: string; accessToken?: string } | undefined;

test("an Access sign-in that ends in 2 days shows in Settings → Devices; Sign in again renews it: the same device token, a new Access token on the TLS address only", async () => {
  using app = await open(ENTRY, at("renew-soon", DESKTOP));
  await app.waitFor("id:devices-sign-in", { timeout: 20_000 });
  expect(app.texts()).toContain("Ends in 2 days");
  await app.press("id:devices-sign-in-again");
  await app.waitFor("id:sign-in-renew-hint", { timeout: 10_000 });
  expect(app.texts()).toContain("Sign in again");
  expect(webView(app)!.src).toMatch(/&renew=1$/);
  await app.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  const renewed = renewal(app)!;
  expect(renewed.renew).toBe("1");
  expect(Object.values(app.storage()).join("\n")).toContain("tok_example");
  expect(accessHeaders(app)).toContain(renewed.accessToken!);
  expect(accessHeaders(app)).not.toContain(signedInWith(app));
  expect(accessHeaders(app)).not.toContain("100.64.0.9");
});

test("an ended Access sign-in, once Trustme can't connect, opens Sign in again by itself; the renewal lands on the Dashboard", async () => {
  using app = await open(ENTRY, at("renew-ended"));
  await app.waitFor("id:trustme-dashboard", { timeout: 20_000 });
  await app.waitUntil(() => renewal(app) !== undefined, { timeout: 20_000 });
  await app.waitUntil(() => accessHeaders(app).includes(renewal(app)!.accessToken!), { timeout: 10_000 });
  await app.waitUntil(() => routeNow(app)?.kind === "dashboard", { timeout: 10_000 });
  expect(renewal(app)!.renew).toBe("1");
  expect(Object.values(app.storage()).join("\n")).toContain("tok_example");
  expect(accessHeaders(app)).not.toContain(signedInWith(app));
});

test("signing in again as another account is refused, and the device keeps its sign-in", async () => {
  using app = await open(ENTRY, at("renew-other"));
  await app.waitFor("id:sign-in-error", { timeout: 25_000 });
  expect(app.texts()).toContain("Sign in as alex@example.test, the account this device belongs to.");
  expect(accessHeaders(app)).toContain(signedInWith(app));
  expect(accessHeaders(app)).not.toContain(renewal(app)!.accessToken!);
  expect(routeNow(app)?.kind).toBe("welcome");
});

test("Not now goes back to the Dashboard, and the app doesn't ask again for the same sign-in", async () => {
  using app = await open(ENTRY, at("renew-shown"));
  await app.waitFor("id:sign-in-not-now", { timeout: 25_000 });
  await app.press("id:sign-in-not-now");
  await app.waitUntil(() => routeNow(app)?.kind === "dashboard", { timeout: 10_000 });
  await app.wait(2_000);
  expect(routeNow(app)?.kind).toBe("dashboard");
  expect(app.count("id:sign-in-screen")).toBe(0);
});

test("an ended Access sign-in while Trustme still connects (the tailnet) asks nothing; Settings → Devices says it ended", async () => {
  using app = await open(ENTRY, at("renew-online"));
  await app.waitFor("id:devices-sign-in", { timeout: 20_000 });
  expect(app.texts()).toContain("Ended. Sign in again to connect from anywhere.");
  await app.wait(2_500);
  expect(routeNow(app)?.kind).toBe("settings");
  expect(app.count("id:sign-in-screen")).toBe(0);
});
