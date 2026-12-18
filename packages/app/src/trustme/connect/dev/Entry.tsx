// Dev entry for Trustme's connection: the first run's sign-in, the Devices page and the landing after a sign-in, over a fake
// daemon and the fixture host. Test runs resolve #trustme to off.ts, so this entry registers Trustme's screens itself (as index.ts does in
// a build): the sign-in on the welcome route, Settings → Devices, and the Dashboard. The Core shows no host until the person
// has signed in (a registry with the built-in host, as in a build), then the fixture host stands for the Trustme server.
// Cloudflare's sign-in page is a stand-in web view (no network): it records what the screen gave it and, by scenario, answers as
// the server's page does once the person has signed in.
// Storage "@hoorse:dev/trustme-connect-scenario":
//   "sign-in"     signed out: the first run opens on "Sign in to Trustme" with Cloudflare's page, and the person does nothing yet
//   "returns"     signed out, then Cloudflare's page signs Alex in: the page hands over a device token and an Access token
//   "stale"       signed out; the page posts a reply for another sign-in, then the right one from a page that isn't the server's
//   "refused"     signed out; the server's page says the account isn't part of this Trustme
//   "google-refused" signed out; Google refuses its sign-in in the web view ("this browser or app may not be secure")
//   "google-back" as google-refused, then the person goes back to Access's page (to get a login code by email)
//   "first-run"   the welcome route as a build shows it (TrustmeFirstRun), for the web page
//   "signed-in"   signed in: the app opens, and lands on the Dashboard
//   "devices"     signed in, on Settings → Devices
//   "renew-soon"  signed in, the Access sign-in ends in 2 days: Settings → Devices; Sign in again renews it as Alex
//   "renew-ended" signed in, the Access sign-in ended and Trustme can't connect: the app opens Sign in again, which renews it
//   "renew-other" as renew-ended, but the person signs in to Cloudflare as Sam: refused
//   "renew-shown" as renew-ended, and the person hasn't signed in yet: Sign in again stays on screen (frames)
//   "renew-online" signed in, the Access sign-in ended but Trustme connects (the tailnet): Settings → Devices, no sign-in
// Storage "@hoorse:dev/trustme-connect-calls": what the fake daemon was asked, as JSON. "@hoorse:dev/trustme-connect-route": the
// route showing now. "@hoorse:dev/trustme-connect-webview": the props the sign-in gave the web view. The registry keeps its host
// in Storage, so a run opened with a previous run's storage is a relaunch.
import { effect, mount, platform, Storage, untracked, View } from "nsh";
import { HoorseApp, navigate, registerScreen, route, type Route } from "../../../app";
import type { Core } from "../../../core";
import { createFixtureCore, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { FOLDERS } from "../../../core/fixtures";
import { HostRegistry } from "../../../core/hosts/registry";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import { accessRouteHeaders } from "../access";
import { builtInHostOf } from "../host";
import { registerTrustmeConnect } from "../register";
import { SignInScreen, TrustmeFirstRun, type AccessWebViewProps } from "../sign-in";
import type { TrustmeServer } from "../types";
import { UiText } from "../../../ui";

export const SCENARIO_KEY = "@hoorse:dev/trustme-connect-scenario";
export const CALLS_KEY = "@hoorse:dev/trustme-connect-calls";
export const ROUTE_NOW_KEY = "@hoorse:dev/trustme-connect-route";
export const WEBVIEW_KEY = "@hoorse:dev/trustme-connect-webview";

const SERVER: TrustmeServer = {
  serverId: "srv_example",
  e2eePublicKey: "A".repeat(43),
  routes: [
    { endpoint: "trustme.example.test:443", useTls: true },
    { endpoint: "100.64.0.9:3739", useTls: false },
  ],
};
const SIGN_IN_PAGE = "https://household.cloudflareaccess.com/cdn-cgi/access/login/trustme.example.test";
const GOOGLE_REFUSED_PAGE = "https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fhousehold.cloudflareaccess.com";

const DAY_MS = 24 * 3_600_000;
const base64url = (text: string) => btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** An Access token as Access issues one: a JWT whose claims say whom it is for and when it ends. */
export function accessJwt(email: string, endsAt: number): string {
  return `${base64url('{"alg":"RS256","kid":"example"}')}.${base64url(JSON.stringify({ email, exp: Math.floor(endsAt / 1000) }))}.signature`;
}
const RENEW_SCENARIOS = new Set(["renew-soon", "renew-ended", "renew-other", "renew-shown", "renew-online"]);
const AWAY_SCENARIOS = new Set(["renew-ended", "renew-other", "renew-shown"]);

const calls: unknown[] = [];
function record(call: unknown): void {
  calls.push(call);
  void Storage.setItem(CALLS_KEY, JSON.stringify(calls));
}

/**
 * Cloudflare's sign-in page in a stand-in web view: it records the props it was given and, by scenario, plays what the real
 * page does: Access's login first, then the server's page posting its answer.
 */
function standInWebView(scenario: string) {
  return (props: AccessWebViewProps) => {
    effect(() => {
      const src = props.src;
      void Storage.setItem(
        WEBVIEW_KEY,
        JSON.stringify({
          src,
          userAgent: props.userAgent,
          allowOrigin: props.allowOrigin,
          allowNavigation: props.allowNavigation,
          injectedJavaScript: props.injectedJavaScript,
        }),
      );
      untracked(() => {
        props.onNavigationStateChange({ url: SIGN_IN_PAGE, loading: false });
        setTimeout(() => answer(scenario, src, props), 300);
      });
    });
    return (
      <View class="flex-1 items-center justify-center p-6" testID="sign-in-cloudflare-page">
        <UiText color="foreground-muted" class="text-center">
          Cloudflare Access sign-in (a stand-in page in this test)
        </UiText>
      </View>
    );
  };
}

function answer(scenario: string, src: string, props: AccessWebViewProps) {
  const state = new URL(src).searchParams.get("state") ?? "";
  const post = (message: Record<string, unknown>) => props.onMessage({ data: JSON.stringify({ type: "trustme.access", ...message }) });
  if (scenario === "renew-shown") return;
  if (RENEW_SCENARIOS.has(scenario)) {
    // Renewing, the server's page hands over a new Access token only: the device keeps its token.
    const accessToken = accessJwt(scenario === "renew-other" ? "sam@example.test" : "alex@example.test", Date.now() + 30 * DAY_MS);
    props.onNavigationStateChange({ url: src, loading: false });
    record({ page: "renewed", renew: new URL(src).searchParams.get("renew"), accessToken });
    post({ state, accessToken, person: scenario === "renew-other" ? "sam" : "alex" });
    return;
  }
  const signedIn = { token: "tok_example", accessToken: "jwt_example", person: "alex" };
  switch (scenario) {
    case "returns":
      props.onNavigationStateChange({ url: src, loading: false });
      record({ page: "answered" });
      post({ state, ...signedIn });
      return;
    case "stale":
      props.onNavigationStateChange({ url: src, loading: false });
      post({ state: "another-sign-in", ...signedIn });
      props.onNavigationStateChange({ url: "https://accounts.google.com/signin", loading: false });
      post({ state, ...signedIn });
      record({ page: "posted twice" });
      return;
    case "stuck":
      // The server's page loads and never hands anything back (its script didn't run): the screen must not wait for good.
      props.onNavigationStateChange({ url: src, loading: false });
      record({ page: "stuck" });
      return;
    case "refused":
      props.onNavigationStateChange({ url: src, loading: false });
      post({ state, error: "This account is not part of this Trustme" });
      return;
    case "google-refused":
      props.onNavigationStateChange({ url: GOOGLE_REFUSED_PAGE, loading: false });
      return;
    case "google-back":
      props.onNavigationStateChange({ url: GOOGLE_REFUSED_PAGE, loading: false });
      setTimeout(() => props.onNavigationStateChange({ url: SIGN_IN_PAGE, loading: false }), 1_500);
      return;
    default:
  }
}

function devicesDaemon(now: number) {
  let devices = [
    { id: "dev_phone", name: "Android", platform: "android", createdAt: now - 3 * 24 * 3_600_000 - 3_600_000, lastSeenAt: now - 60_000, current: true },
    { id: "dev_mac", name: "Mac", platform: "macos", createdAt: now - 9 * 24 * 3_600_000, lastSeenAt: now - 2 * 3_600_000, current: false },
    { id: "dev_tablet", name: "iPhone or iPad", platform: "ios", createdAt: now - 20 * 24 * 3_600_000, current: false },
  ];
  return (method: string, input: Record<string, unknown> | undefined) => {
    switch (method) {
      case "trustme.devices.list":
        return { devices };
      case "trustme.devices.revoke":
        record({ revoke: input?.id });
        devices = devices.filter((device) => device.id !== input?.id);
        return { ok: true };
      default:
        return undefined;
    }
  };
}

function targetOf(scenario: string): Route | null {
  if (scenario === "signed-in" || AWAY_SCENARIOS.has(scenario)) return { kind: "dashboard" };
  if (scenario === "devices" || scenario === "renew-soon" || scenario === "renew-online") return { kind: "settings", page: "devices" };
  return null;
}

/** Opens the target route once the app has started (as the other dev entries do). */
function DevRouter(props: { target: Route | null }) {
  let done = false;
  effect(() => {
    void Storage.setItem(ROUTE_NOW_KEY, JSON.stringify(route()));
  });
  effect(() => {
    if (done || !props.target || route().kind === "startup") return;
    done = true;
    untracked(() => navigate(props.target!, { replace: true }));
  });
  return null;
}

async function start(scenario: string): Promise<void> {
  void Storage.setItem("harness.platform", platform.os);
  const registry = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtInHostOf(SERVER)! });
  const base = createFixtureCore({ offlineHost: false });
  const signedIn = (): boolean => registry.entries().length > 0;
  const core: Core = { ...base, registry, hosts: () => (signedIn() ? base.hosts() : []), host: (id) => (signedIn() ? base.host(id) : undefined) };
  const daemon = devicesDaemon(Date.now());
  fixtureTransport(base).addRpcHandler(async (method, input) => {
    switch (method) {
      case "trustme.people.list":
        return { output: { payload: { me: "alex", people: [{ id: "alex", name: "Alex", seesAll: false }, { id: "sam", name: "Sam", seesAll: false }] } } };
      case "trustme.agents.list":
        return {
          output: {
            payload: {
              agents: [
                { directory: FOLDERS.aurora, name: "Aurora Helper", private: false, sharedWith: [] },
                { directory: FOLDERS.notes, name: "Household notes", private: false, sharedWith: ["sam"] },
                { directory: FOLDERS.lab, name: "Signal Lab", private: true, sharedWith: [] },
              ],
            },
          },
        };
      default: {
        const payload = daemon(method, input);
        return payload === undefined ? undefined : { output: { payload } };
      }
    }
  });
  await registry.ready;
  if (scenario === "signed-in" || scenario === "devices") await registry.signInBuiltIn("tok_example");
  if (RENEW_SCENARIOS.has(scenario)) {
    const endsAt = scenario === "renew-soon" ? Date.now() + 2 * DAY_MS - 60_000 : Date.now() - 3_600_000;
    const accessToken = accessJwt("alex@example.test", endsAt);
    await registry.signInBuiltIn("tok_example", accessRouteHeaders(builtInHostOf(SERVER)!, accessToken));
    record({ signedInWith: accessToken });
  }
  if (AWAY_SCENARIOS.has(scenario)) {
    // Away from home: the tunnel wants an Access sign-in, so Trustme can't connect. As in the app, the host reads "offline" only
    // once the connecting window after the app opens has passed, here after the landing.
    const link = fixtureLink(base);
    link.connect = async () => {};
    link.retry = () => {};
    setTimeout(() => link.setStatus("offline"), 1_500);
  }
  registerFeatures(core);
  registerTrustme(core);
  registerTrustmeSidebar();
  registerTrustmeConnect(core);
  registerScreen("welcome", () => (scenario === "first-run" ? <TrustmeFirstRun /> : <SignInScreen server={SERVER} webView={standInWebView(scenario)} />));
  const target = targetOf(scenario);
  mount(() => (
    <HoorseApp core={core}>
      <DevRouter target={target} />
    </HoorseApp>
  ));
}

void Storage.getItem(SCENARIO_KEY)
  .catch(() => null)
  .then((scenario) => start(scenario ?? "sign-in"));
