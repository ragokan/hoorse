// Dev entry for Trustme's connection: the first run's sign-in, the Devices page and the landing after a sign-in, over a fake
// daemon and the fixture host. Test runs resolve #trustme to off.ts, so this entry registers Trustme's screens itself (as index.ts does in
// a build): the sign-in on the welcome route, Settings → Devices, and the Dashboard. The Core shows no host until the person
// has signed in (a registry with the built-in host, as in a build), then the fixture host stands for the Trustme server.
// Storage "@hoorse:dev/trustme-connect-scenario":
//   "sign-in"     signed out: the first run opens on "Sign in to Trustme"
//   "linked"      signed out, and a sign-in link already brought the code ABCDEFGHJK
//   "signed-in"   signed in: the app opens, and lands on the Dashboard
//   "devices"     signed in, on Settings → Devices
// Storage "@hoorse:dev/trustme-connect-calls": what the fake daemon was asked, as JSON. "@hoorse:dev/trustme-connect-route": the
// route showing now. The registry keeps its host in Storage, so a run opened with a previous run's storage is a relaunch.
// The fake daemon takes the code ABCDE-FGHJK; any other code is wrong or expired.
import { effect, mount, platform, Storage, untracked } from "nsh";
import { HoorseApp, navigate, registerScreen, route, type Route } from "../../../app";
import type { Core } from "../../../core";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { FOLDERS } from "../../../core/fixtures";
import { HostRegistry } from "../../../core/hosts/registry";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import { builtInHostOf } from "../host";
import { offerSignInCode } from "../link";
import { registerTrustmeConnect } from "../register";
import { SignInScreen } from "../sign-in";
import type { TrustmeServer } from "../types";

export const SCENARIO_KEY = "@hoorse:dev/trustme-connect-scenario";
export const CALLS_KEY = "@hoorse:dev/trustme-connect-calls";
export const ROUTE_NOW_KEY = "@hoorse:dev/trustme-connect-route";

const SERVER: TrustmeServer = {
  serverId: "srv_example",
  e2eePublicKey: "A".repeat(43),
  routes: [{ endpoint: "trustme.example.test:443", useTls: true }],
};
const GOOD_CODE = "ABCDEFGHJK";
const PAIR_CODE = "7K3QMX9P2V";

const calls: unknown[] = [];
function record(call: unknown): void {
  calls.push(call);
  void Storage.setItem(CALLS_KEY, JSON.stringify(calls));
}

/** The daemon's redeem endpoint: the one good code answers a token, anything else is "wrong or expired". */
const fakeRedeem = (async (_url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as { code: string; name: string; platform: string };
  record({ redeem: { code: body.code, name: body.name, platform: body.platform } });
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (body.code !== GOOD_CODE) {
    return new Response(JSON.stringify({ error: "That code is wrong or has expired" }), { status: 400, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({ token: "tok_example" }), { status: 200, headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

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
      case "trustme.devices.pair":
        record({ pair: true });
        return { code: PAIR_CODE, expiresAt: Date.now() + 9 * 60_000 + 41_000 };
      case "trustme.devices.revoke":
        record({ revoke: input?.id });
        devices = devices.filter((device) => device.id !== input?.id);
        return { ok: true };
      default:
        return undefined;
    }
  };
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
  if (scenario === "linked") offerSignInCode(GOOD_CODE);
  registerFeatures(core);
  registerTrustme(core);
  registerTrustmeSidebar();
  registerTrustmeConnect(core, "trustme");
  registerScreen("welcome", () => <SignInScreen server={SERVER} fetch={fakeRedeem} />);
  const target: Route | null = scenario === "signed-in" ? { kind: "dashboard" } : scenario === "devices" ? { kind: "settings", page: "devices" } : null;
  mount(() => (
    <HoorseApp core={core}>
      <DevRouter target={target} />
    </HoorseApp>
  ));
}

void Storage.getItem(SCENARIO_KEY)
  .catch(() => null)
  .then((scenario) => start(scenario ?? "sign-in"));
