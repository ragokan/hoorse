// The build's own host (Trustme's one server): saved when the person signs in, restored by a fresh registry offline, never beside
// the local host, with the password in core's secure store, dialled at its own socket path; and Hoorse's routes, which have no path,
// unchanged. A host-less registry (Hoorse) has no built-in host at all.
//   nsh test -j 1 src/core/hosts/built-in-host.test.ts
import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { createCore } from "../core";
import { until } from "../fixtures/test-helpers";
import type { E2eePrimitives } from "../client/e2ee";
import { HostRegistry, hostRoutes, LOCAL_HOST_ID, type BuiltInHost } from "./registry";
import {
  createEncryptedRoute,
  E2EE_WS_PATH,
  entryRoutes,
  normalizeStoredRoute,
  planHostRoutes,
  routeOfUrl,
  type HostRoutePlatform,
  type HostRoutes,
} from "./routes";

const KEY = "A".repeat(43);
const PATH = "/device/socket";

function builtIn(routes?: HostRoutes): BuiltInHost {
  return {
    id: "builtin",
    label: "Household",
    serverId: "srv_example",
    routes: routes ?? [
      createEncryptedRoute({ endpoint: "trustme.example.test:443", useTls: true, e2eePublicKey: KEY, path: PATH }),
      createEncryptedRoute({ endpoint: "100.64.0.9:3739", useTls: false, e2eePublicKey: KEY, path: PATH }),
    ],
  };
}

const plan: HostRoutePlatform = { e2eePrimitives: {} as E2eePrimitives, encrypt: ((socket: unknown) => socket) as never };

async function forget(): Promise<void> {
  const registry = new HostRegistry({ includeLocal: false, persist: true });
  await registry.ready;
  for (const entry of registry.entries()) await registry.removeHost(entry.id);
}

test("nothing is saved until the person signs in: no host, no local host", async () => {
  await forget();
  const registry = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await registry.ready;
  expect(registry.entries()).toEqual([]);
  expect(registry.entry(LOCAL_HOST_ID)).toBeUndefined();
  expect(registry.builtInId).toBe("builtin");
});

test("signing in saves the host with its password and routes, and a restart offline restores it, never the local host", async () => {
  await forget();
  const first = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  const saved = await first.signInBuiltIn("token-one");
  expect(saved).toMatchObject({ id: "builtin", kind: "remote", label: "Household", serverId: "srv_example", password: "token-one" });
  // The restart: a new registry over the same storage, no network involved.
  const second = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await second.ready;
  expect(second.entries().map((entry) => entry.id)).toEqual(["builtin"]);
  expect(second.entry("builtin")?.password).toBe("token-one");
  expect(second.entry(LOCAL_HOST_ID)).toBeUndefined();
  // The password is not on the saved row: core's secure store keeps it (here Storage's own key for it).
  const rows = JSON.parse((await Storage.getItem("core.hosts.v1")) ?? "{}") as { remotes: Record<string, unknown>[] };
  expect(rows.remotes.map((row) => row.password)).toEqual([undefined]);
  await second.signOutBuiltIn();
  expect(second.entries()).toEqual([]);
  const third = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await third.ready;
  expect(third.entries()).toEqual([]);
});

test("a host saved by hand for the build's server leaves with its password; the built-in row is the one that loads", async () => {
  await forget();
  const byHand = { id: "host_byhand", kind: "remote", label: "By hand", url: "ws://100.64.0.9:3739/ws", serverId: "srv_example", password: "daemon-password" };
  const other = { id: "host_other", kind: "remote", label: "Other", url: "ws://198.51.100.7:3737/ws", serverId: "srv_other" };
  await Storage.setItem("core.hosts.v1", JSON.stringify({ remotes: [byHand, other] }));
  const before = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await before.ready;
  // Not signed in yet: the hand-made row is gone (the first run asks for a code), another server's row stays.
  expect(before.entries().map((entry) => entry.id)).toEqual(["host_other"]);
  const saved = JSON.stringify(await Promise.all([Storage.getItem("core.hosts.v1"), Storage.getItem("core.hostPasswords.v1")]));
  expect(saved).not.toContain("host_byhand");
  expect(saved).not.toContain("daemon-password");
  // Rows a build saved with the hand-made one first: the built-in row still loads, and the other goes.
  await Storage.setItem(
    "core.hosts.v1",
    JSON.stringify({ remotes: [byHand, { id: "builtin", kind: "remote", label: "Household", url: "wss://trustme.example.test/device/socket", serverId: "srv_example" }] }),
  );
  const after = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await after.ready;
  expect(after.entries().map((entry) => entry.id)).toEqual(["builtin"]);
  // Hoorse (no built-in host) keeps both rows' place as saved, the second hidden under the first's serverId.
  await Storage.setItem("core.hosts.v1", JSON.stringify({ remotes: [byHand, other] }));
  const hoorse = new HostRegistry({ includeLocal: false, persist: true });
  await hoorse.ready;
  expect(hoorse.entries().map((entry) => entry.id)).toEqual(["host_byhand", "host_other"]);
  await forget();
});

test("the built-in host dials its own socket path on every address, encrypted to the pinned key", async () => {
  await forget();
  const registry = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  const entry = await registry.signInBuiltIn("token");
  const routes = hostRoutes(entry)!;
  expect(routes.routes.map((route) => route.path)).toEqual([PATH, PATH]);
  const planned = planHostRoutes(routes, plan);
  expect(planned.routes.map((route) => route.url)).toEqual([`wss://trustme.example.test/device/socket`, `ws://100.64.0.9:3739/device/socket`]);
  // Saved and read back, the primary and the backup keep the path.
  const again = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await again.ready;
  expect(planHostRoutes(hostRoutes(again.entry("builtin")!)!, plan).routes.map((route) => route.url)).toEqual(
    planned.routes.map((route) => route.url),
  );
  await forget();
});

test("a build that moves its server reaches a saved host: the saved row follows the build, keeping the password", async () => {
  await forget();
  const old = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await old.signInBuiltIn("token");
  const moved = builtIn([createEncryptedRoute({ endpoint: "elsewhere.example.test:443", useTls: true, e2eePublicKey: KEY, path: PATH })]);
  const next = new HostRegistry({ includeLocal: false, persist: true, builtIn: moved });
  await next.ready;
  const entry = next.entry("builtin")!;
  expect(entry.password).toBe("token");
  expect(planHostRoutes(hostRoutes(entry)!, plan).routes.map((route) => route.url)).toEqual(["wss://elsewhere.example.test/device/socket"]);
  await forget();
});

test("signing in again replaces the credential and keeps the host", async () => {
  await forget();
  const registry = new HostRegistry({ includeLocal: false, persist: true, builtIn: builtIn() });
  await registry.signInBuiltIn("first");
  let changed = 0;
  registry.onConnectionChange(() => changed++);
  await registry.signInBuiltIn("second");
  expect(registry.entries().map((entry) => [entry.id, entry.password])).toEqual([["builtin", "second"]]);
  expect(changed).toBe(1);
  await forget();
});

test("a registry without a built-in host cannot sign in to one", async () => {
  const registry = new HostRegistry({ includeLocal: false, persist: false });
  await expect(registry.signInBuiltIn("token")).rejects.toThrow("This build has no server.");
  expect(registry.builtInId).toBeNull();
});

test("the core registers the built-in host's store once signed in, and never lists the local host", async () => {
  await forget();
  const core = createCore({ persist: true, autoConnect: false, includeLocal: false, builtInHost: builtIn() });
  await core.registry.ready;
  expect(core.hosts()).toEqual([]);
  await core.registry.signInBuiltIn("token");
  await until(() => core.hosts().length === 1, "the built-in host's store");
  expect(core.hosts().map((host) => host.id)).toEqual(["builtin"]);
  expect(core.hosts().some((host) => host.id === LOCAL_HOST_ID)).toBe(false);
  core.dispose();
  await forget();
});

test("Hoorse's routes have no path: an encrypted route still dials /ws/e2ee and saves as before", () => {
  const route = createEncryptedRoute({ endpoint: "hoorse.example.test:443", useTls: true, e2eePublicKey: KEY });
  expect("path" in route).toBe(false);
  expect(Object.keys(route).sort()).toEqual(["e2eePublicKey", "endpoint", "id", "type", "useTls"]);
  // The default path is no path, written or asked for.
  expect(createEncryptedRoute({ endpoint: "hoorse.example.test:443", useTls: true, e2eePublicKey: KEY, path: E2EE_WS_PATH })).toEqual(route);
  expect(routeOfUrl("wss://hoorse.example.test/ws", KEY)).toEqual(route);
  expect(normalizeStoredRoute(route)).toEqual(route);
  expect(normalizeStoredRoute({ ...route, path: "/../x" })).toEqual(route);
  const entry = entryRoutes({ url: "wss://hoorse.example.test/ws", e2eePublicKey: KEY });
  expect(planHostRoutes(entry, plan).routes[0]!.url).toBe("wss://hoorse.example.test/ws/e2ee");
  // A plain route never takes a path.
  expect("path" in routeOfUrl("ws://100.64.0.1:3737/ws", undefined, PATH)).toBe(false);
});
