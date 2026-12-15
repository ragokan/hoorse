import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DaemonConfigStore } from "./daemon-config-store.js";
import { allowedOrigins } from "./test-utils/allowed-origins.js";
import { loadConfig, resolveReloadableConfig } from "./config.js";
import type { PersistedConfig } from "./persisted-config.js";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function fixture(persisted: PersistedConfig = {}, env: NodeJS.ProcessEnv = {}) {
  const home = await mkdtemp(path.join(tmpdir(), "hoorse-config-reload-"));
  homes.push(home);
  const file = path.join(home, "config.json");
  await writeFile(file, JSON.stringify(persisted));
  const config = loadConfig(home, { env });
  const store = new DaemonConfigStore(
    home,
    { hostnames: config.hostnames, cors: { allowedOrigins: config.corsAllowedOrigins } },
    undefined,
    {
      startupPersisted: config.configReload!.startupPersisted,
      reloadSource: {
        resolve(next) {
          const settings = resolveReloadableConfig(next, { env });
          return {
            mutable: {
              hostnames: settings.hostnames,
              cors: { allowedOrigins: settings.corsAllowedOrigins },
            },
            overrideControlledPaths: settings.overrideControlledPaths,
            reloadablePaths: settings.reloadablePaths,
          };
        },
      },
    },
  );
  return { home, file, store, write: (value: unknown) => writeFile(file, JSON.stringify(value)) };
}

test("a no-op reload returns empty path lists and snapshots cannot mutate live settings", async () => {
  const { store } = await fixture();
  const snapshot = store.get();
  allowedOrigins(snapshot).push("https://changed.invalid");
  expect(allowedOrigins(store.get())).toEqual([]);
  expect(await store.reload()).toEqual({
    appliedPaths: [],
    restartRequiredPaths: [],
    overrideControlledPaths: [],
  });
});

test("reload applies Host and CORS leaves, reports startup changes and leaves the file unchanged", async () => {
  const { file, store, write } = await fixture({}, { HOORSE_HOSTNAMES: "env-host" });
  const startup = store.get();
  await write({
    daemon: {
      hostnames: ["file-host"],
      cors: { allowedOrigins: ["https://app.invalid"] },
      listen: "127.0.0.1:7777",
    },
  });
  const saved = await readFile(file, "utf8");
  expect(await store.reload()).toEqual({
    appliedPaths: ["daemon.hostnames", "daemon.cors.allowedOrigins"],
    restartRequiredPaths: ["daemon.listen"],
    overrideControlledPaths: [],
  });
  expect(store.get()).toEqual({
    hostnames: ["file-host", "env-host"],
    cors: { allowedOrigins: ["https://app.invalid"] },
  });
  expect(await readFile(file, "utf8")).toBe(saved);
  expect(await store.reload()).toEqual({
    appliedPaths: [],
    restartRequiredPaths: ["daemon.listen"],
    overrideControlledPaths: [],
  });
  await write({});
  expect(await store.reload()).toEqual({
    appliedPaths: ["daemon.hostnames", "daemon.cors.allowedOrigins"],
    restartRequiredPaths: [],
    overrideControlledPaths: [],
  });
  expect(store.get()).toEqual(startup);
});

test("Machine's SSH destinations change without a restart", async () => {
  const { store, write } = await fixture();
  for (const machines of [["buildbox"], ["buildbox", "dev@box.local"], []]) {
    await write({ machines });
    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
  }
});

test("partially reverting startup edits leaves only the unapplied setting pending", async () => {
  const startup = {
    daemon: { listen: "127.0.0.1:0", push: { expoAccessToken: "synthetic-startup" } },
  };
  const { store, write } = await fixture(startup);
  await write({
    daemon: { listen: "127.0.0.1:7777", push: { expoAccessToken: "synthetic-edited" } },
  });
  expect((await store.reload()).restartRequiredPaths).toEqual([
    "daemon.listen",
    "daemon.push.expoAccessToken",
  ]);
  await write({
    daemon: { listen: startup.daemon.listen, push: { expoAccessToken: "synthetic-edited" } },
  });
  expect((await store.reload()).restartRequiredPaths).toEqual(["daemon.push.expoAccessToken"]);
  await write(startup);
  expect((await store.reload()).restartRequiredPaths).toEqual([]);
});

test("a new store starts with no restart warning for its persisted launch settings", async () => {
  const { store } = await fixture({
    daemon: { listen: "127.0.0.1:7777", push: { expoAccessToken: "synthetic-startup" } },
  });
  expect(await store.reload()).toEqual({
    appliedPaths: [],
    restartRequiredPaths: [],
    overrideControlledPaths: [],
  });
});

test("removing a daemon subtree classifies reloadable leaves and startup leaves separately", async () => {
  const { store, write } = await fixture({
    daemon: {
      hostnames: ["old-host"],
      cors: { allowedOrigins: ["https://old.invalid"] },
      listen: "127.0.0.1:7777",
    },
  });
  await write({});
  expect(await store.reload()).toEqual({
    appliedPaths: ["daemon.hostnames", "daemon.cors.allowedOrigins"],
    restartRequiredPaths: ["daemon.listen"],
    overrideControlledPaths: [],
  });
  expect(store.get()).toEqual({ hostnames: [], cors: { allowedOrigins: [] } });
});

test("reload classifies an Expo access token and separates a launch-controlled listen edit", async () => {
  const { store, write } = await fixture({}, { HOORSE_LISTEN: "127.0.0.1:0" });
  await write({
    daemon: { listen: "127.0.0.1:7777", push: { expoAccessToken: "synthetic-test-token" } },
  });
  expect(await store.reload()).toEqual({
    appliedPaths: [],
    restartRequiredPaths: ["daemon.push.expoAccessToken"],
    overrideControlledPaths: ["daemon.listen"],
  });
  expect(await store.reload()).toEqual({
    appliedPaths: [],
    restartRequiredPaths: ["daemon.push.expoAccessToken"],
    overrideControlledPaths: ["daemon.listen"],
  });
  await write({ daemon: { listen: "127.0.0.1:8888" } });
  expect(await store.reload()).toEqual({
    appliedPaths: [],
    restartRequiredPaths: [],
    overrideControlledPaths: ["daemon.listen"],
  });
});

test("invalid JSON and invalid schemas apply nothing and a later valid reload still succeeds", async () => {
  const { file, store, write } = await fixture();
  await writeFile(file, "{ invalid");
  await expect(store.reload()).rejects.toThrow("Invalid JSON");
  await write({ daemon: { hostnames: 42 } });
  await expect(store.reload()).rejects.toThrow("Invalid config");
  expect(store.get()).toEqual({ hostnames: [], cors: { allowedOrigins: [] } });
  await write({ daemon: { hostnames: ["recovered-host"] } });
  await store.reload();
  expect(store.get().hostnames).toEqual(["recovered-host"]);
});

test("reload notifies retained owners and unsubscribing releases their listeners", async () => {
  const { store, write } = await fixture();
  const hostnames: unknown[] = [];
  const releaseField = store.onFieldChange("hostnames", (value) => hostnames.push(value));
  await write({ daemon: { hostnames: ["new-host"] } });
  await store.reload();
  expect(hostnames).toEqual([["new-host"]]);
  releaseField();
  await write({});
  await store.reload();
  expect(hostnames).toHaveLength(1);
});
