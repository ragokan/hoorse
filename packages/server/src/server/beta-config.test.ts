import { type } from "arktype";
import { expect, test } from "bun:test";
import { betaInitialConfig } from "./beta-config.js";
import { PersistedConfigSchema } from "./persisted-config.js";

test("copies production's config for the beta without its secrets or its network", () => {
  const production = {
    version: 1,
    daemon: {
      listen: "0.0.0.0:3737",
      hostnames: ["mac.example.test"],
      encryptedHostnames: ["tunnel.example.test"],
      cors: { allowedOrigins: ["https://example.test"] },
      auth: { password: "$2b$10$" + "a".repeat(53) },
      allowNetworkWithoutPassword: true,
      push: { expoAccessToken: "expo-secret" },
    },
    opencode: {
      service: { mode: "external", url: "http://user:secret@127.0.0.1:4096", password: "pw" },
    },
    log: {
      level: "debug",
      file: { path: "/Users/owner/.hoorse/daemon.log", rotate: { maxFiles: 3 } },
    },
  };
  const beta = betaInitialConfig(production);
  expect(beta).toEqual({
    version: 1,
    daemon: { listen: "127.0.0.1:3738" },
    opencode: {
      service: { mode: "external", url: "http://127.0.0.1:4096/", passwordSource: "native" },
    },
    log: { level: "debug", file: { rotate: { maxFiles: 3 } } },
  });
  expect(JSON.stringify(beta)).not.toMatch(/secret|pw|expo|tunnel|example/);
  expect(PersistedConfigSchema(beta)).not.toBeInstanceOf(type.errors);
});

test("starts the beta on its own port and production's OpenCode when production has no config", () => {
  for (const production of [null, { opencode: { service: {} } }])
    expect(betaInitialConfig(production)).toEqual({
      version: 1,
      daemon: { listen: "127.0.0.1:3738" },
      opencode: { service: { mode: "external", passwordSource: "native" } },
    });
});
