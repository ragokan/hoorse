import { type } from "arktype";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";

import { tmpdir } from "node:os";

import path from "node:path";

import { describe, expect, test } from "bun:test";

import {
  editPersistedConfig,
  loadPersistedConfig,
  loadPersistedConfigAsync,
  PersistedConfigSchema,
  readPersistedConfig,
  savePersistedConfig,
  type PersistedConfig,
} from "./persisted-config.js";

import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "./private-files.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

const MODE_MASK = 0o777;

const PERMISSIVE_FILE_MODE = 0o644;

function createTempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "hoorse-config-"));
}

function modeOf(filePath: string): number {
  return statSync(filePath).mode & MODE_MASK;
}
describe("PersistedConfigSchema OpenCode service", () => {
  test("native credentials are referenced only by external mode and never mixed with inline passwords", () => {
    const service = {
      mode: "external",
      url: "http://127.0.0.1:49374/",
      passwordSource: "native",
    } as const;
    const read: PersistedConfig = PersistedConfigSchema.assert({ opencode: { service } });
    expect(read.opencode?.service).toEqual(service);
    expect(
      PersistedConfigSchema({ opencode: { service: { ...service, mode: undefined } } }),
    ).toBeInstanceOf(type.errors);
    expect(
      PersistedConfigSchema({
        opencode: { service: { ...service, password: "fixture" } },
      }),
    ).toBeInstanceOf(type.errors);
  });
  test("accepts external service ownership", () => {
    expect(
      PersistedConfigSchema.assert({ opencode: { service: { mode: "external" } } }).opencode,
    ).toEqual({ service: { mode: "external" } });
  });

  test("normalizes the endpoint URL on read", () => {
    const service = { mode: "external", url: " http://local\thost:49374/ " } as const;
    const read: PersistedConfig = PersistedConfigSchema.assert({ opencode: { service } });
    expect(read.opencode?.service?.url).toBe("http://localhost:49374/");
  });

  test("service settings are optional and reject unknown modes or keys", () => {
    expect(PersistedConfigSchema.assert({}).opencode).toBeUndefined();
    for (const opencode of [
      { service: { mode: "automatic" } },
      { service: { mode: "managed" } },
      { service: { mode: true } },
      { service: { mode: null } },
      { service: { mode: "external", command: "opencode" } },
      { service: { mode: "external" }, unknown: true },
    ]) {
      expect(PersistedConfigSchema({ opencode })).toBeInstanceOf(type.errors);
    }
  });

  test("rejects arrays in place of optional-only config objects", () => {
    for (const input of [
      [],
      { daemon: [] },
      { opencode: { service: [] } },
      { log: { file: [] } },
    ]) {
      expect(PersistedConfigSchema(input)).toBeInstanceOf(type.errors);
    }
  });
});

describe("PersistedConfigSchema machines", () => {
  test("accepts SSH aliases and user@host, and nothing ssh could read as an option or a shell could split", () => {
    const machines = ["buildbox", "dev@box.local", "_build-01", "10.0.0.7"];
    expect(PersistedConfigSchema.assert({ machines }).machines).toEqual(machines);
    expect(PersistedConfigSchema.assert({ machines: [] }).machines).toEqual([]);
    for (const machine of [
      "",
      "-oProxyCommand=touch x",
      "box;id",
      "box name",
      "$(id)",
      "box\n",
      ".hidden",
      "x".repeat(256),
    ])
      expect(PersistedConfigSchema({ machines: [machine] })).toBeInstanceOf(type.errors);
    expect(PersistedConfigSchema({ machines: "buildbox" })).toBeInstanceOf(type.errors);
    const many = Array.from({ length: 17 }, (_, index) => "box" + index);
    expect(PersistedConfigSchema({ machines: many })).toBeInstanceOf(type.errors);
    expect(PersistedConfigSchema.assert({ machines: many.slice(1) }).machines).toHaveLength(16);
  });
});

describe("loadPersistedConfig unknown keys", () => {
  test("a config that names a log format is rejected, and the format cannot be set", () => {
    const hoorseHome = createTempHome();
    using _removal = removeAfter(hoorseHome);
    writeFileSync(
      path.join(hoorseHome, "config.json"),
      JSON.stringify({ version: 1, log: { format: "pretty" } }),
    );

    expect(() => loadPersistedConfig(hoorseHome)).toThrow("Invalid config");
    expect(() => editPersistedConfig(hoorseHome, "log.format", { value: "pretty" })).toThrow(
      /Unknown configuration path: log\.format/,
    );
  });

  test("rejects unknown daemon keys", () => {
    const hoorseHome = mkdtempSync(path.join(tmpdir(), "hoorse-unknown-keys-"));
    using _removal = removeAfter(hoorseHome);
    writeFileSync(
      path.join(hoorseHome, "config.json"),
      JSON.stringify({ version: 1, daemon: { notASetting: true } }),
    );

    expect(() => loadPersistedConfig(hoorseHome)).toThrow("Invalid config");
  });
});

describe("PersistedConfigSchema logging config", () => {
  test("accepts destination-specific logging config", () => {
    const parsed = PersistedConfigSchema.assert({
      log: {
        console: {
          level: "info",
        },
        file: {
          path: "daemon.log",
          rotate: {
            maxSize: "10m",
            maxFiles: 2,
          },
        },
      },
    });

    expect(parsed.log?.console?.level).toBe("info");
    expect(parsed.log?.file?.path).toBe("daemon.log");
    expect(parsed.log?.file?.rotate?.maxFiles).toBe(2);
  });

  test("rejects unknown logging config fields", () => {
    const result = PersistedConfigSchema({
      log: {
        console: {
          level: "info",
          color: "red",
        },
      },
    });

    expect(result).toBeInstanceOf(type.errors);
  });
});

describe("loadPersistedConfig", () => {
  test("accepts the documented config schema marker", () => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    const configPath = path.join(home, "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          $schema: "https://example.com/schemas/hoorse.config.v1.json",
          version: 1,
          daemon: {
            listen: "127.0.0.1:3737",
            hostnames: ["localhost", ".localhost"],
            allowNetworkWithoutPassword: true,
          },
        },
        null,
        2,
      )}\n`,
    );

    const config = loadPersistedConfig(home);

    expect(config.daemon?.listen).toBe("127.0.0.1:3737");
    expect(config.daemon?.hostnames).toEqual(["localhost", ".localhost"]);
    expect(config.daemon?.allowNetworkWithoutPassword).toBe(true);
  });
});

describe("config.json saved with a UTF-8 byte order mark", () => {
  // Windows Notepad writes this shape: a BOM, then CRLF line endings.
  const notepadConfig =
    '﻿{\r\n  "version": 1,\r\n  "daemon": { "listen": "127.0.0.1:3737" }\r\n}\r\n';

  test.each([
    ["loadPersistedConfig", loadPersistedConfig],
    ["readPersistedConfig", readPersistedConfig],
  ])("%s reads it", (_name, read) => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    writeFileSync(path.join(home, "config.json"), notepadConfig);

    expect(read(home).daemon?.listen).toBe("127.0.0.1:3737");
  });
});

describe("readPersistedConfig with an unreadable config.json", () => {
  test("names the file when it is not valid JSON", () => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    const configPath = path.join(home, "config.json");
    writeFileSync(configPath, '{"version":1,');

    expect(() => readPersistedConfig(home)).toThrow(`[Config] Invalid JSON in ${configPath}: `);
  });

  test("names the file and the field when it does not match the schema", () => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    const configPath = path.join(home, "config.json");
    writeFileSync(configPath, '{"daemon":{"listen":5}}');

    expect(() => readPersistedConfig(home)).toThrow(
      `[Config] Invalid config in ${configPath}:\n  - daemon.listen: `,
    );
  });
});

describe.each([
  { name: "startup", load: loadPersistedConfig },
  { name: "runtime", load: loadPersistedConfigAsync },
])("persisted config file permissions ($name)", ({ load }) => {
  test("initializes config.json with private permissions", async () => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    await load(home);

    expect(modeOf(path.join(home, "config.json"))).toBe(PRIVATE_FILE_MODE);
  });

  test("repairs permissive config.json permissions when loading", async () => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    const configPath = path.join(home, "config.json");
    writeFileSync(configPath, "{}\n", { mode: PERMISSIVE_FILE_MODE });
    chmodSync(configPath, PERMISSIVE_FILE_MODE);

    await load(home);

    expect(modeOf(configPath)).toBe(PRIVATE_FILE_MODE);
  });

  test("repairs unreadable owner permissions before reading config.json", async () => {
    const home = createTempHome();
    using _removal = removeAfter(home);
    const configPath = path.join(home, "config.json");
    writeFileSync(configPath, "{}\n");
    chmodSync(configPath, 0);
    expect(await load(home)).toEqual({});
    expect(modeOf(configPath)).toBe(PRIVATE_FILE_MODE);
  });
});

describe("persisted config writes", () => {
  test("saves config.json with private permissions", async () => {
    const parent = createTempHome();
    using _removal = removeAfter(parent);
    const home = path.join(parent, "home");
    await savePersistedConfig(home, {
      version: 1,
      daemon: { allowNetworkWithoutPassword: false },
    });

    expect(modeOf(home)).toBe(PRIVATE_DIRECTORY_MODE);
    expect(modeOf(path.join(home, "config.json"))).toBe(PRIVATE_FILE_MODE);
  });
});

describe("config.json symlinked from another directory", () => {
  test("saving writes through the symlink and leaves it in place", async () => {
    const parent = createTempHome();
    using _removal = removeAfter(parent);
    const home = path.join(parent, "home");
    const dotfiles = path.join(parent, "dotfiles");
    const linkedConfigPath = path.join(dotfiles, "config.json");
    const configPath = path.join(home, "config.json");
    mkdirSync(home);
    mkdirSync(dotfiles, { mode: 0o755 });
    chmodSync(dotfiles, 0o755);
    writeFileSync(linkedConfigPath, '{ "version": 1 }\n');
    symlinkSync(linkedConfigPath, configPath);

    await savePersistedConfig(home, { version: 1, daemon: { listen: "127.0.0.1:3737" } });

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(linkedConfigPath, "utf8"))).toEqual({
      version: 1,
      daemon: { listen: "127.0.0.1:3737" },
    });
    expect(modeOf(dotfiles)).toBe(0o755);
    expect(modeOf(linkedConfigPath)).toBe(PRIVATE_FILE_MODE);
  });
});

describe("editing the config", () => {
  const hash = (letter: string) => "$2b$10$" + letter.repeat(53);
  const refusal = "Use daemon set-password to change the daemon password.";

  test("never changes or drops the daemon password; only set-password does", () => {
    const hoorseHome = createTempHome();
    using _removal = removeAfter(hoorseHome);
    const configPath = path.join(hoorseHome, "config.json");
    const auth = { password: hash("a") };
    writeFileSync(
      configPath,
      JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:3737", auth } }),
    );
    const saved = readFileSync(configPath, "utf8");

    // Naming the password, replacing it, or rewriting the daemon section without it.
    for (const [field, edit] of [
      ["daemon.auth", { value: { password: hash("b") } }],
      ["daemon.auth", { unset: true }],
      ["daemon.auth.password", { value: hash("b") }],
      ["daemon", { value: { listen: "127.0.0.1:4000" } }],
      ["daemon", { value: { listen: "127.0.0.1:4000", auth: { password: hash("b") } } }],
      ["daemon", { unset: true }],
    ] as const) {
      expect(() => editPersistedConfig(hoorseHome, field, edit)).toThrow(refusal);
    }
    expect(readFileSync(configPath, "utf8")).toBe(saved);

    // The same password carried along, or another field, is an ordinary edit.
    editPersistedConfig(hoorseHome, "daemon", {
      value: { listen: "127.0.0.1:4000", auth },
    });
    editPersistedConfig(hoorseHome, "log.level", { value: "debug" });
    expect(readPersistedConfig(hoorseHome)).toMatchObject({
      daemon: { listen: "127.0.0.1:4000", auth },
      log: { level: "debug" },
    });
  });
});
