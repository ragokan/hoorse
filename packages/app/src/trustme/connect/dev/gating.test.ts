// What a Trustme build does not have: no local host or local daemon, no Saved hosts page or Direct connection, and the one host it
// does have (the built-in server) as the host Trustme reads; Hoorse's own Core and features unchanged. Test runs resolve #trustme to
// off.ts (null), so these tests pass Trustme's build (imported by its path here) to the functions that take it, as App.tsx and
// features/index.ts do from #trustme.
//   nsh test -j 1 src/trustme/connect/dev/gating.test.ts
import { describe, expect, test } from "nsh/test";
import { settingsPage } from "../../../app";
import { createCore, type Core } from "../../../core";
import { until } from "../../../core/fixtures/test-helpers";
import { includeLocalHost, localDaemonFor } from "../../../core/hosts/local-policy";
import { LOCAL_HOST_ID } from "../../../core/hosts/registry";
import { registerHostsFeature } from "../../../features/hosts";
import { trustme } from "../../index";
import { trustmeHost } from "../../people/host";
import { builtInHostOf, TRUSTME_HOST_ID } from "../host";
import type { TrustmeServer } from "../types";

const SERVER: TrustmeServer = {
  serverId: "srv_example",
  e2eePublicKey: "A".repeat(43),
  routes: [{ endpoint: "trustme.example.test:443", useTls: true }],
};
const DAEMON = { name: "local daemon module" };

describe("the local host and daemon", () => {
  test("only the Mac app of a build without a Trustme server has them", () => {
    expect(includeLocalHost("macos", null)).toBe(true);
    expect(includeLocalHost("macos", trustme)).toBe(false);
    expect(includeLocalHost("web", null)).toBe(false);
    expect(includeLocalHost("android", trustme)).toBe(false);
    expect(localDaemonFor("macos", null, DAEMON)).toBe(DAEMON);
    expect(localDaemonFor("macos", trustme, DAEMON)).toBeNull();
    expect(localDaemonFor("ios", null, DAEMON)).toBeNull();
    expect(localDaemonFor("macos", null, undefined)).toBeNull();
  });

  test("a Hoorse Core keeps its local host first", async () => {
    const hoorse = createCore({ persist: false, autoConnect: false, includeLocal: includeLocalHost("macos", null) });
    await hoorse.registry.addRemote({ label: "Other", url: "other.example.test:3737" });
    await until(() => hoorse.hosts().length === 2, "both host stores");
    expect(hoorse.hosts()[0]?.id).toBe(LOCAL_HOST_ID);
    hoorse.dispose();
  });
});

describe("the hosts feature", () => {
  test("a Trustme build registers no Saved hosts page and no Direct connection; Hoorse registers them", () => {
    const before = settingsPage("hosts")?.render;
    const none = registerHostsFeature({});
    expect(settingsPage("hosts")?.render).toBe(before);
    none();
    const dispose = registerHostsFeature(null);
    expect(settingsPage("hosts")?.render).toBeDefined();
    dispose();
    expect(settingsPage("hosts")?.render).toBe(before);
  });
});

describe("the host Trustme reads", () => {
  async function trustmeCore(persist: boolean): Promise<Core> {
    const core = createCore({ persist, autoConnect: false, includeLocal: false, builtInHost: builtInHostOf(SERVER)! });
    await core.registry.ready;
    return core;
  }

  test("is the built-in host once signed in, connected or not, and never a local host", async () => {
    const core = await trustmeCore(false);
    expect(trustmeHost(core)).toBeUndefined();
    await core.registry.signInBuiltIn("token");
    await until(() => core.hosts().length === 1, "the built-in host's store");
    const host = trustmeHost(core);
    expect(host?.id).toBe(TRUSTME_HOST_ID);
    expect(host?.connected()).toBe(false);
    expect(core.hosts().some((item) => item.id === LOCAL_HOST_ID)).toBe(false);
    core.dispose();
  });

  test("a restart with no network selects it again: it is saved with the credential, not found by looking", async () => {
    const first = await trustmeCore(true);
    await first.registry.signInBuiltIn("token");
    await until(() => first.hosts().length === 1, "the built-in host's store");
    first.dispose();
    const second = await trustmeCore(true);
    await until(() => second.hosts().length === 1, "the restored host's store");
    expect(trustmeHost(second)?.id).toBe(TRUSTME_HOST_ID);
    expect(second.registry.entry(TRUSTME_HOST_ID)?.password).toBe("token");
    await second.registry.signOutBuiltIn();
    second.dispose();
  });
});
