import { measureMainThreadWork } from "../test-utils/main-thread-work.js";

import { mkdtemp, rm, writeFile } from "node:fs/promises";

import os from "node:os";

import path from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { loadConfig, resolveConfigFromPersisted, resolveReloadableConfig } from "./config.js";

import { loadPersistedConfig } from "./persisted-config.js";

const roots: string[] = [];
describe("server config", () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("resolves reloadable settings without resolving the startup password", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-auth-reload-"));
    roots.push(hoorseHome);
    const env = { HOORSE_PASSWORD: "synthetic-audit-password" };
    const persisted = loadPersistedConfig(hoorseHome);
    const startup = resolveConfigFromPersisted(hoorseHome, persisted, { env });
    const { result: reloaded, blockingMs } = await measureMainThreadWork(
      "config resolve main-thread work",
      () =>
        resolveReloadableConfig(
          { ...persisted, daemon: { ...persisted.daemon, hostnames: ["local-test"] } },
          { env },
        ),
    );
    expect(reloaded).not.toHaveProperty("auth");
    expect(reloaded.hostnames).toEqual(["local-test"]);
    expect(startup.auth?.password).toBeTypeOf("string");
    expect(blockingMs).toBeLessThan(50);
  });

  test("a fresh install listens on 127.0.0.1:3737 and admits no browser origin", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-fresh-"));
    roots.push(hoorseHome);

    const config = loadConfig(hoorseHome, { env: {} });

    expect({ listen: config.listen, corsAllowedOrigins: config.corsAllowedOrigins }).toEqual({
      listen: "127.0.0.1:3737",
      corsAllowedOrigins: [],
    });
  });

  test("a config.json without daemon.listen listens on PORT, else on 3737", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-no-listen-"));
    roots.push(hoorseHome);
    await writeFile(
      path.join(hoorseHome, "config.json"),
      JSON.stringify({ version: 1, daemon: {} }),
    );

    expect(loadConfig(hoorseHome, { env: {} }).listen).toBe("127.0.0.1:3737");
    expect(loadConfig(hoorseHome, { env: { PORT: "7001" } }).listen).toBe("127.0.0.1:7001");
  });

  // A network listener needs a password (daemonStartProblem), so the default reaches the LAN and
  // Tailscale only once one is set: a fresh home's config.json leaves daemon.listen to this default.
  test("with a password and no daemon.listen, a fresh home listens on auto:3737", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-password-"));
    roots.push(hoorseHome);

    expect(loadConfig(hoorseHome, { env: { HOORSE_PASSWORD: "secret" } }).listen).toBe("auto:3737");
    expect(
      loadConfig(hoorseHome, { env: { HOORSE_PASSWORD: "secret", PORT: "7001" } }).listen,
    ).toBe("auto:7001");
    expect(loadConfig(hoorseHome, { env: {} }).listen).toBe("127.0.0.1:3737");
    expect(loadPersistedConfig(hoorseHome).daemon?.listen).toBeUndefined();
  });

  // The daemon e2e moves the period through a live config patch; this is the startup read.

  test("resolves reload state from the supplied validated snapshot", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-snapshot-"));
    roots.push(hoorseHome);
    const snapshot = loadPersistedConfig(hoorseHome);
    await writeFile(
      path.join(hoorseHome, "config.json"),
      JSON.stringify({
        ...snapshot,
        daemon: { ...snapshot.daemon, hostnames: ["local-test"] },
      }),
    );

    expect(resolveConfigFromPersisted(hoorseHome, snapshot, { env: {} }).hostnames).toEqual([]);
    expect(loadConfig(hoorseHome, { env: {} }).hostnames).toEqual(["local-test"]);
  });

  test("encrypted hostnames come from config.json and HOORSE_ENCRYPTED_HOSTNAMES and need a restart", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-encrypted-"));
    roots.push(hoorseHome);
    const persisted = { daemon: { encryptedHostnames: ["backup.example.com"] } };
    expect(resolveConfigFromPersisted(hoorseHome, {}, { env: {} }).encryptedHostnames).toEqual([]);
    expect(
      resolveConfigFromPersisted(hoorseHome, persisted, {
        env: { HOORSE_ENCRYPTED_HOSTNAMES: "other.example.com, backup.example.com" },
      }).encryptedHostnames,
    ).toEqual(["backup.example.com", "other.example.com"]);
    expect(resolveReloadableConfig(persisted, { env: {} }).reloadablePaths).not.toContain(
      "daemon.encryptedHostnames",
    );
  });

  test("sends no Expo push access token unless one is configured, and the environment wins", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-expo-push-"));
    roots.push(hoorseHome);
    const persisted = { daemon: { push: { expoAccessToken: "from-config" } } };

    expect(resolveConfigFromPersisted(hoorseHome, {}, { env: {} }).expoPushAccessToken).toBe(
      undefined,
    );
    expect(resolveConfigFromPersisted(hoorseHome, persisted, { env: {} }).expoPushAccessToken).toBe(
      "from-config",
    );
    const overridden = resolveConfigFromPersisted(hoorseHome, persisted, {
      env: { HOORSE_EXPO_ACCESS_TOKEN: " from-env " },
    });
    expect(overridden.expoPushAccessToken).toBe("from-env");
    expect(overridden.configReload?.overrideControlledPaths).toEqual([
      "daemon.push.expoAccessToken",
    ]);
    expect(resolveReloadableConfig(persisted, { env: {} })).not.toHaveProperty(
      "expoPushAccessToken",
    );

    await writeFile(path.join(hoorseHome, "config.json"), JSON.stringify(persisted));
    expect(loadConfig(hoorseHome, { env: {} }).expoPushAccessToken).toBe("from-config");
  });

  test("records mutable and startup launch overrides by persisted leaf", async () => {
    const hoorseHome = await mkdtemp(path.join(os.tmpdir(), "hoorse-config-overrides-"));
    roots.push(hoorseHome);
    const config = loadConfig(hoorseHome, {
      env: {
        HOORSE_LISTEN: "127.0.0.1:7000",
        HOORSE_PASSWORD: "secret",
        HOORSE_LOG_CONSOLE_LEVEL: "debug",
        HOORSE_LOG_FILE_PATH: "custom.log",
        HOORSE_LOG_FILE_LEVEL: "trace",
        HOORSE_LOG_FILE_ROTATE_SIZE: "1k",
        HOORSE_LOG_FILE_ROTATE_COUNT: "9",
      },
    });

    expect(config.configReload?.overrideControlledPaths).toEqual([
      "daemon.auth.password",
      "daemon.listen",
      "log.console.level",
    ]);
    expect(config.listen).toBe("127.0.0.1:7000");
    expect(config.log).toEqual({ console: { level: "debug" } });
  });
});
