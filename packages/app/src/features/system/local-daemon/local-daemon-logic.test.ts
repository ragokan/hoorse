// Merged in the 0.9.1 test shrink (app-features-a): each former file keeps its tests under its own describe.
// Run: nsh test src/features/system/local-daemon/local-daemon-logic.test.ts
import { describe, expect, test } from "nsh/test";
import { BETA_PROFILE, DESKTOP_PROFILE, STABLE_PROFILE } from "./desktop-profile";
import { localDaemonCliEnv, resolveLocalDaemonIdentity } from "./daemon-identity";
import { readDaemonLock, readLiveDaemonLock, type LockReader } from "./daemon-lock";
import { DEFAULT_DESKTOP_SETTINGS, type DesktopSettingsStore } from "./desktop-settings";
import { createDesktopSettingsCommandHandlers } from "./desktop-settings-commands";
import type { ExecOptions, ExecResult, HoorseLocalDaemonModule } from "hoorse-local-daemon";
import { configureDesktopEditors, openDesktopTarget } from "../../../app/desktop/editors";
import { configureLocalDaemonSystem } from "./local-daemon-native";
import { daemonStartRefusal } from "./listen-guard";
import { memoryFiles } from "./memory-files";
import { createOwnerStore, type OwnerRecord } from "./owner-store";
import { readServiceMainPid } from "./service-owner";
import { resolveUserBinary } from "./user-binary";
import type { Core } from "../../../core";
import { retryLocalDaemonHost } from "./local-daemon-listener";
import { describeReachability } from "./local-daemon-reachability";
import { isStrayDaemon, parseLocalDaemonStatus } from "./local-daemon-status";

describe("daemon-identity.test", () => {
  const homedir = "/Users/owner";
  const productionEnv = {
    PATH: "/usr/bin",
    HOORSE_HOME: "/Users/owner/.hoorse",
    HOORSE_SERVER_ID: "srv_production",
  };

  describe("the daemon this app manages", () => {
    test("production follows HOORSE_HOME, else ~/.hoorse, and its launchd agent", () => {
      expect(resolveLocalDaemonIdentity({ profile: STABLE_PROFILE, env: {}, homedir })).toEqual({
        home: "/Users/owner/.hoorse",
        binaryName: "hoorse",
        launchdLabel: "com.ragokan.hoorse.daemon",
      });
      expect(
        resolveLocalDaemonIdentity({
          profile: STABLE_PROFILE,
          env: { HOORSE_HOME: "~/elsewhere" },
          homedir,
        }).home,
      ).toBe("/Users/owner/elsewhere");
      expect(localDaemonCliEnv(STABLE_PROFILE, productionEnv)).toBe(productionEnv);
    });

    test("the beta never resolves production's home, CLI or launchd agent", () => {
      expect(BETA_PROFILE.daemon.runWhileOpen).toBe(true);
      for (const env of [{}, productionEnv, { HOORSE_HOME: "~/.hoorse" }]) {
        const identity = resolveLocalDaemonIdentity({ profile: BETA_PROFILE, env, homedir });
        expect(identity).toEqual({
          home: "/Users/owner/.hoorse-beta",
          binaryName: "hoorse-beta",
          launchdLabel: "com.ragokan.hoorse.daemon.beta",
        });
        expect(identity.home).not.toBe("/Users/owner/.hoorse");
      }
    });

    test("the beta's CLI gets no home or identity a shell carries for production", () => {
      expect(localDaemonCliEnv(BETA_PROFILE, productionEnv)).toEqual({ PATH: "/usr/bin" });
    });

    test("Hoorse is production's: Run while open is off until the user turns it on", () => {
      expect(DESKTOP_PROFILE).toBe(STABLE_PROFILE);
      expect(DESKTOP_PROFILE.daemon.runWhileOpen).toBe(false);
    });
  });
});

describe("daemon-lock.test", () => {
  const HOME = "/home/test/.hoorse";
  const LOCK = "/home/test/.hoorse/hoorse.pid";
  const RUNNING = 4100;
  const EXITED = 4101;

  function system(contents: unknown): LockReader & { reads: number } {
    const reader = {
      reads: 0,
      async readTextFile(path: string) {
        reader.reads++;
        if (path !== LOCK || contents === undefined) return null;
        return typeof contents === "string" ? contents : JSON.stringify(contents);
      },
      pidRunning: (pid: number) => pid === RUNNING,
      // Up for a day.
      uptime: () => 86_400,
    };
    return reader;
  }

  function lock(overrides: Record<string, unknown> = {}) {
    return {
      pid: RUNNING,
      startedAt: new Date().toISOString(),
      hostname: "test",
      uid: 1000,
      listen: "127.0.0.1:7000",
      serverId: "srv_test",
      ...overrides,
    };
  }

  describe("readLiveDaemonLock", () => {
    test("returns the lock of a running daemon", async () => {
      const written = lock();

      expect(await readLiveDaemonLock(HOME, system(written))).toEqual({
        pid: RUNNING,
        startedAt: written.startedAt,
        listen: "127.0.0.1:7000",
        serverId: "srv_test",
      });
    });

    test("returns null without a lock, for an exited PID, or for a lock from another boot", async () => {
      expect(await readLiveDaemonLock(HOME, system(undefined))).toBeNull();
      expect(await readLiveDaemonLock(HOME, system(lock({ pid: EXITED })))).toBeNull();
      const otherBoot = lock({ startedAt: "2000-01-01T00:00:00.000Z" });
      expect(await readLiveDaemonLock(HOME, system(otherBoot))).toBeNull();
    });

    test("treats a lock that stays empty as no daemon", async () => {
      const reader = system("");
      expect(await readLiveDaemonLock(HOME, reader)).toBeNull();
      // The daemon creates the file, then writes it: five reads, 50 ms apart.
      expect(reader.reads).toBe(5);
    });

    test("a lock with no listen address yet is a daemon not listening yet", async () => {
      expect(await readLiveDaemonLock(HOME, system(lock({ listen: null, serverId: undefined })))).toMatchObject({
        listen: null,
        serverId: null,
      });
    });
  });

  // The desktop app's crash watcher (LocalDaemon.checkOwned) reads the lock a dead daemon left.
  describe("readDaemonLock", () => {
    test("returns the lock an exited daemon left behind, and whether its daemon runs", async () => {
      const left = lock({ pid: EXITED, listen: null });
      expect(await readDaemonLock(HOME, system(left))).toEqual({
        pid: EXITED,
        startedAt: left.startedAt,
        listen: null,
        serverId: "srv_test",
        alive: false,
      });
      expect(await readDaemonLock(HOME, system(lock()))).toMatchObject({ pid: RUNNING, alive: true });
    });
  });
});

describe("desktop-settings-commands.test", () => {
  function createStoreMock(): DesktopSettingsStore & { patchCalls: unknown[] } {
    const patchCalls: unknown[] = [];
    return {
      patchCalls,
      get: async () => DEFAULT_DESKTOP_SETTINGS,
      patch: async (patch: unknown) => {
        patchCalls.push(patch);
        return { ...DEFAULT_DESKTOP_SETTINGS, notifications: { playSound: false } };
      },
    };
  }

  describe("desktop-settings-commands", () => {
    test("exposes get and patch handlers through the desktop command bus shape", async () => {
      const store = createStoreMock();
      const handlers = createDesktopSettingsCommandHandlers({ settingsStore: store });

      await expect(Promise.resolve(handlers.get_desktop_settings!())).resolves.toEqual(DEFAULT_DESKTOP_SETTINGS);
      await expect(
        Promise.resolve(
          handlers.patch_desktop_settings!({
            notifications: { playSound: false },
          }),
        ),
      ).resolves.toEqual({
        ...DEFAULT_DESKTOP_SETTINGS,
        notifications: { playSound: false },
      });

      expect(store.patchCalls).toEqual([{ notifications: { playSound: false } }]);
    });

    test("applies the local daemon setting only after saving a change to it", async () => {
      const applied: Array<{ enabled: boolean; saved: boolean }> = [];
      let saved = DEFAULT_DESKTOP_SETTINGS;
      const store: DesktopSettingsStore = {
        get: async () => saved,
        patch: async () => {
          saved = { ...saved, daemon: { runWhileOpen: true } };
          return saved;
        },
      };
      const handlers = createDesktopSettingsCommandHandlers({
        settingsStore: store,
        onRunWhileOpenChange: (enabled) => applied.push({ enabled, saved: saved.daemon.runWhileOpen === enabled }),
      });

      await handlers.patch_desktop_settings!({ daemon: { runWhileOpen: true } });
      await handlers.patch_desktop_settings!({ daemon: { runWhileOpen: true } });

      expect(applied).toEqual([{ enabled: true, saved: true }]);
    });
  });
});

describe("editor-launcher.test", () => {
  interface Call {
    file: string;
    args: string[];
    options: ExecOptions | null | undefined;
  }

  type Answer = Partial<ExecResult> | Promise<never> | null;

  const LOGIN_SHELL = "/bin/zsh";
  /** The PATH the login shell reports: apps launched from Finder have launchd's short one (hostEnv). */
  const LOGIN_PATH = "/login/bin:/usr/bin:/bin";

  /** The login shell's answer to the app's `env -0` between two markers (login-shell-env.ts). */
  function loginShellReply(args: readonly string[]): Partial<ExecResult> {
    const mark = /printf '%s' '([^']+)'/.exec(args[args.length - 1] ?? "")?.[1] ?? "";
    return { stdout: `${mark}PATH=${LOGIN_PATH}\0HOME=/Users/me\0${mark}` };
  }

  /** A fake Mac that records `execFile` and answers by command (`null`: it ran and exited 0). */
  function fakeMac(answer: (file: string) => Answer): { system: HoorseLocalDaemonModule; calls: Call[] } {
    const calls: Call[] = [];
    const system: HoorseLocalDaemonModule = {
      async execFile(file, args, options) {
        calls.push({ file, args: [...args], options });
        const reply = file === LOGIN_SHELL ? loginShellReply(args) : answer(file);
        const result = await reply;
        return { stdout: "", stderr: "", exitCode: 0, signal: null, timedOut: false, maxBufferExceeded: false, spawnError: null, ...result };
      },
      hostEnv: () => ({ PATH: "/usr/bin:/bin", HOME: "/Users/me", SHELL: LOGIN_SHELL }),
      userShell: () => LOGIN_SHELL,
      uptime: () => 1000,
      systemIdleMs: () => null,
      pidRunning: () => false,
      bundledBetaCli: () => null,
      isExecutable: async () => false,
      readTextFile: async () => null,
      writeTextFile: async () => {},
      rename: async () => {},
      removeFile: async () => {},
      makeDir: async () => {},
      real: () => false,
      builtFor: () => "macos",
    };
    return { system, calls };
  }

  /** Runs `body` with the fake Mac as the app's local-daemon system and LaunchServices refusing everything. */
  async function withMac(answer: (file: string) => Answer, body: (calls: Call[]) => Promise<void>): Promise<void> {
    const { system, calls } = fakeMac(answer);
    configureLocalDaemonSystem(system);
    // The launcher's own spawnDetached, ensureEnv and loginPath stay: only what must not run for real is replaced.
    const restore = configureDesktopEditors({
      available: true,
      home: () => "/Users/me",
      pathExists: async () => true,
      runToExit: async () => Promise.reject(Object.assign(new Error("spawn open ENOENT"), { code: "ENOENT" })),
    });
    try {
      await body(calls);
    } finally {
      restore();
      configureLocalDaemonSystem(null);
    }
  }

  const launches = (calls: Call[], dirs: readonly string[] = ["zed"]) => calls.filter((call) => dirs.includes(call.file));

  test("a click launches the CLI by execFile with the login-shell environment and no deadline", async () => {
    await withMac(
      () => null,
      async (calls) => {
        await openDesktopTarget({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/a.ts", line: 3 });
        const [launch, ...rest] = launches(calls);
        expect(rest).toEqual([]);
        expect(launch!.args).toEqual(["/repo", "/repo/a.ts:3"]);
        // The environment the login shell reported, not launchd's.
        expect(launch!.options?.env?.PATH).toBe(LOGIN_PATH);
        expect(launch!.options?.env?.HOME).toBe("/Users/me");
        // Never killed: a CLI still running after the grace has handed off, as the source's detached spawn.
        expect(launch!.options?.timeoutMs ?? null).toBeNull();
        expect(launch!.options?.killSignal ?? null).toBeNull();
      },
    );
  });

  test("a command that never started falls through: the bare name, then the login PATH, with the spawn error's code", async () => {
    const code: Record<string, string> = { zed: "ENOENT", "/login/bin/zed": "EACCES" };
    await withMac(
      (file) => (code[file] ? { spawnError: code[file] } : null),
      async (calls) => {
        await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
        expect(launches(calls, ["zed", "/login/bin/zed", "/usr/bin/zed"]).map((call) => call.file)).toEqual(["zed", "/login/bin/zed", "/usr/bin/zed"]);
      },
    );
  });

  test("a spawn error that is not a missing or non-runnable command ends the launch with its code", async () => {
    await withMac(
      (file) => (file === "zed" ? { spawnError: "EIO" } : null),
      async (calls) => {
        await expect(openDesktopTarget({ editorId: "zed", workspacePath: "/repo" })).rejects.toMatchObject({ message: "spawn zed EIO", code: "EIO" });
        expect(launches(calls, ["zed", "/login/bin/zed"]).map((call) => call.file)).toEqual(["zed"]);
      },
    );
  });

  test("a CLI still running after the grace counts as started: no fall-through, nothing killed", async () => {
    // The CLI never exits (Zed's cli waits for the editor): the launch resolves once the grace is over.
    await withMac(
      (file) => (file === "zed" ? new Promise<never>(() => {}) : null),
      async (calls) => {
        await openDesktopTarget({ editorId: "zed", workspacePath: "/repo" });
        expect(launches(calls, ["zed", "/login/bin/zed"]).map((call) => call.file)).toEqual(["zed"]);
        expect(calls.filter((call) => call.file !== LOGIN_SHELL).every((call) => !call.options?.timeoutMs)).toBe(true);
      },
    );
  });
});

describe("listen-guard.test", () => {
  const HASH = "$2b$hash";
  const configs = new Map<string, string>();
  let nextHome = 1;
  const readTextFile = async (path: string) => configs.get(path) ?? null;

  function homeWithConfig(config: unknown): string {
    const home = `/tmp/hoorse-desktop-guard-${nextHome++}`;
    if (config !== undefined) configs.set(`${home}/config.json`, JSON.stringify(config));
    return home;
  }

  async function refusals(daemons: unknown[]): Promise<Array<string | null>> {
    const configHomes = daemons.map((daemon) => homeWithConfig({ daemon }));
    return Promise.all(configHomes.map((home) => daemonStartRefusal(home, "hoorse", readTextFile)));
  }

  /** Each refusal contains its expected text (`expect.stringContaining`). */
  function expectContaining(actual: Array<string | null>, expected: string[]): void {
    expect(actual).toHaveLength(expected.length);
    expected.forEach((text, index) => expect(actual[index]).toContain(text));
  }

  // The desktop runs the daemon's own start check (daemon-start-check.ts) on config.json, so
  // Settings shows the daemon's reason before it starts one.
  describe("daemonStartRefusal", () => {
    test("refuses a network listen with no password or opt-in, naming the CLI and home", async () => {
      const home = homeWithConfig({ daemon: { listen: "0.0.0.0:3737" } });
      expect(await daemonStartRefusal(home, "hoorse-beta", readTextFile)).toBe(
        `Refusing to listen on 0.0.0.0:3737 with no daemon password: anyone who can reach it would control the daemon. Set one with \`hoorse-beta daemon set-password --home ${home}\`, or set daemon.allowNetworkWithoutPassword to true in ${home}/config.json.`,
      );
      expectContaining(await refusals([{ listen: "auto:3737" }, { listen: "[fe80::1%en0]:3737" }]), [
        "Refusing to listen on auto:3737",
        "Refusing to listen on [fe80::1%en0]:3737",
      ]);
    });

    // The opt-in is for a trusted network; a tunnel reaches the internet.
    test("refuses encrypted hostnames with no password, opted in or not", async () => {
      const encryptedHostnames = ["hoorse.example.test"];
      for (const refusal of await refusals([
        { encryptedHostnames },
        { encryptedHostnames, allowNetworkWithoutPassword: true },
        { encryptedHostnames, listen: "auto:3737" },
      ]))
        expect(refusal).toMatch(/^Refusing daemon\.encryptedHostnames with no daemon password/);
    });

    test("refuses hostnames a proxy could serve with no password or opt-in", async () => {
      expectContaining(
        await refusals([
          { hostnames: ["localhost", "hoorse.example.test", ".example.test"] },
          { hostnames: true },
          { hostnames: [".127.0.0.1"] },
        ]),
        [
          "Refusing daemon.hostnames hoorse.example.test, .example.test with",
          "Refusing daemon.hostnames true, which accepts any Host, with",
          "Refusing daemon.hostnames .127.0.0.1 with",
        ],
      );
    });

    test("refuses an entry or listen address the daemon can't load, whatever protects it", async () => {
      expectContaining(
        await refusals([
          { encryptedHostnames: ["hoorse.example.test:443"], auth: { password: HASH } },
          { hostnames: ["https://hoorse.example.test"], allowNetworkWithoutPassword: true },
          { listen: "bücher.local:3737" },
        ]),
        [
          "Refusing daemon.encryptedHostnames entries hoorse.example.test:443.",
          "Refusing daemon.hostnames entries https://hoorse.example.test.",
          "Refusing daemon.listen bücher.local:3737",
        ],
      );
    });

    test("allows what the daemon starts with", async () => {
      const allowed = [
        { listen: "3737" },
        { listen: "LOCALHOST:3737" },
        { listen: "127.0.0.2:3737" },
        { listen: "[::1]:3737" },
        { listen: "/tmp/hoorse.sock", hostnames: ["localhost", "app.localhost", "::1"] },
        { listen: "0.0.0.0:3737", auth: { password: HASH } },
        { listen: "0.0.0.0:3737", allowNetworkWithoutPassword: true },
        { hostnames: true, allowNetworkWithoutPassword: true },
        { encryptedHostnames: ["hoorse.example.test"], auth: { password: HASH } },
        { encryptedHostnames: [] },
        {},
        // The wrong shape fails to load, and the daemon reports its own error.
        { listen: 3737 },
        { hostnames: "hoorse.example.test" },
      ];
      expect(await refusals(allowed)).toEqual(allowed.map(() => null));
      expect(await daemonStartRefusal(homeWithConfig(undefined), "hoorse", readTextFile)).toBeNull();
    });

    test("an unreadable config.json is left to the CLI to report", async () => {
      const failing = async () => {
        throw new Error("EACCES: permission denied");
      };
      expect(await daemonStartRefusal("/tmp/x", "hoorse", failing)).toBeNull();
    });
  });
});

describe("owner-store.test", () => {
  const DIR = "/data";
  const FILE = "/data/local-daemon-owner.json";
  const HOME = "/home/test/.hoorse";
  const NOW = Date.parse("2026-10-30T12:00:00.000Z");

  function userData() {
    return memoryFiles();
  }

  describe("the daemon owner record", () => {
    const INVALID: [string, unknown][] = [
      ["a missing daemon key", { home: "/h", spawnedAt: "t" }],
      ["a missing home", { spawnedAt: "t", daemon: null }],
      ["a pid of zero", { home: "/h", spawnedAt: "t", daemon: { pid: 0, startedAt: "s" } }],
      ["a fractional pid", { home: "/h", spawnedAt: "t", daemon: { pid: 1.5, startedAt: "s" } }],
      ["a negative pid", { home: "/h", spawnedAt: "t", daemon: { pid: -3, startedAt: "s" } }],
      ["a string pid", { home: "/h", spawnedAt: "t", daemon: { pid: "7", startedAt: "s" } }],
      ["a daemon without a start time", { home: "/h", spawnedAt: "t", daemon: { pid: 7 } }],
      [
        "a pid beyond the safe integers",
        { home: "/h", spawnedAt: "t", daemon: { pid: 2 ** 60, startedAt: "s" } },
      ],
      ["an array", []],
      ["null", null],
    ];
    for (const [name, record] of INVALID) {
      test(`reads ${name} as no owner`, async () => {
        const files = userData();
        files.files.set(FILE, JSON.stringify(record));
        expect(await createOwnerStore(DIR, files).read()).toBeNull();
      });
    }
  });

  test("persists private daemon ownership, strips unknown fields and treats unreadable records as absent", async () => {
    const files = userData();
    const store = createOwnerStore(DIR, files);
    const record: OwnerRecord = {
      home: HOME,
      spawnedAt: new Date(NOW).toISOString(),
      daemon: { pid: 123, startedAt: new Date(NOW).toISOString() },
    };
    expect(await store.read()).toBeNull();
    await store.write(record);
    expect(JSON.parse(files.files.get(FILE) ?? "null")).toEqual(record);
    expect(await store.read()).toEqual(record);
    expect(files.modes.get(FILE)).toBe(0o600);
    expect(files.list(DIR)).toEqual(["local-daemon-owner.json"]);
    files.files.set(FILE, JSON.stringify({ ...record, future: true, daemon: { ...record.daemon, future: true } }));
    expect(await store.read()).toEqual(record);
    await store.write({ ...record, daemon: null });
    expect(await store.read()).toEqual({ ...record, daemon: null });
    for (const invalid of [
      "{",
      "null",
      JSON.stringify({ ...record, daemon: { pid: "123", startedAt: "today" } }),
    ]) {
      files.files.set(FILE, invalid);
      expect(await store.read()).toBeNull();
    }
    files.blockWithFolder(FILE);
    expect(await store.read()).toBeNull();
    files.unblock(FILE);
    await store.write(record);
    await store.write(null);
    await store.write(null);
    expect(await store.read()).toBeNull();
    expect(files.list(DIR)).toEqual([]);
  });
});

describe("service-owner.test", () => {
  const LABEL = STABLE_PROFILE.daemon.launchdLabel;

  function fakeSupervisor(output: string | Error) {
    const calls: Array<{ file: string; args: string[] }> = [];
    return {
      calls,
      run: async (file: string, args: string[]) => {
        calls.push({ file, args });
        if (output instanceof Error) throw output;
        return output;
      },
    };
  }

  const LAUNCHD_RUNNING = `{
  \t"LimitLoadToSessionType" = "Aqua";
  \t"Label" = "com.ragokan.hoorse.daemon";
  \t"OnDemand" = false;
  \t"LastExitStatus" = 0;
  \t"PID" = 42398;
  \t"Program" = "/bin/bash";
  };
  `;

  const LAUNCHD_LOADED_NOT_RUNNING = `{
  \t"Label" = "com.ragokan.hoorse.daemon";
  \t"OnDemand" = false;
  \t"LastExitStatus" = 256;
  \t"Program" = "/bin/bash";
  };
  `;

  describe("readServiceMainPid", () => {
    test("asks launchd for the installed agent", async () => {
      const supervisor = fakeSupervisor(LAUNCHD_RUNNING);

      expect(await readServiceMainPid(supervisor.run, LABEL)).toBe(42398);
      expect(supervisor.calls).toEqual([
        { file: "launchctl", args: ["list", "com.ragokan.hoorse.daemon"] },
      ]);
    });

    test("has no PID for a loaded agent that isn't running", async () => {
      const supervisor = fakeSupervisor(LAUNCHD_LOADED_NOT_RUNNING);

      expect(await readServiceMainPid(supervisor.run, LABEL)).toBeNull();
    });

    test("has no PID when launchd doesn't know the agent", async () => {
      const supervisor = fakeSupervisor(new Error("Could not find service (exit 113)"));

      expect(await readServiceMainPid(supervisor.run, LABEL)).toBeNull();
    });

    test("asks only for the beta label and has no PID when it is unregistered", async () => {
      const supervisor = fakeSupervisor(new Error("Could not find service (exit 113)"));

      expect(await readServiceMainPid(supervisor.run, BETA_PROFILE.daemon.launchdLabel)).toBeNull();
      expect(supervisor.calls).toEqual([
        { file: "launchctl", args: ["list", "com.ragokan.hoorse.daemon.beta"] },
      ]);
    });
  });
});

describe("user-binary.test", () => {
  const root = "/tmp/hoorse-user-binary";
  const home = `${root}/home`;

  describe("resolveUserBinary", () => {
    test("prefers ~/.local/bin, then PATH, skipping files that are not executable", async () => {
      const pathDir = `${root}/path`;
      const skippedDir = `${root}/skipped`;
      const executables = new Set<string>();
      const checked: string[] = [];
      const system = {
        path: [skippedDir, pathDir].join(":"),
        isExecutable: async (file: string) => {
          checked.push(file);
          return executables.has(file);
        },
      };

      // skipped/tool exists but isn't executable (0644): not in the set.
      const onPath = `${pathDir}/tool`;
      executables.add(onPath);
      expect(await resolveUserBinary("tool", home, system)).toBe(onPath);
      expect(checked).toEqual([`${home}/.local/bin/tool`, `${skippedDir}/tool`, onPath]);

      const local = `${home}/.local/bin/tool`;
      executables.add(local);
      expect(await resolveUserBinary("tool", home, system)).toBe(local);

      expect(await resolveUserBinary("other-tool", home, system)).toBeNull();
    });

    test("a minimal PATH (Finder's) still finds ~/.local/bin", async () => {
      const local = `${home}/.local/bin/hoorse`;
      expect(await resolveUserBinary("hoorse", home, { path: undefined, isExecutable: async (file) => file === local })).toBe(local);
    });
  });
});

describe("local-daemon-status.test", () => {
  describe("local daemon status from the desktop main process", () => {
    test("keeps who started a running daemon and drops malformed payloads", () => {
      expect(
        parseLocalDaemonStatus({
          state: "running",
          startedBy: "app",
          pid: 12,
          listen: "0.0.0.0:3737",
          serverId: "srv_1",
        }),
      ).toEqual({
        state: "running",
        startedBy: "app",
        pid: 12,
        listen: "0.0.0.0:3737",
        serverId: "srv_1",
      });
      expect(parseLocalDaemonStatus({ state: "starting", startedBy: "launchd" })).toEqual({
        state: "starting",
        startedBy: "other",
      });
      expect(parseLocalDaemonStatus({ state: "running", startedBy: "app" })).toBeNull();
      expect(parseLocalDaemonStatus(null)).toBeNull();
    });

    test("keeps the installed OS service apart from a stray daemon", () => {
      const running = (startedBy: string) =>
        parseLocalDaemonStatus({
          state: "running",
          startedBy,
          pid: 12,
          listen: "0.0.0.0:3737",
          serverId: null,
        });

      expect(running("service")).toMatchObject({ startedBy: "service" });
      expect(parseLocalDaemonStatus({ state: "starting", startedBy: "service" })).toEqual({
        state: "starting",
        startedBy: "service",
      });
      // Only a stray daemon earns the "A daemon is already running" notice.
      expect(isStrayDaemon(running("other"))).toBe(true);
      expect(isStrayDaemon(parseLocalDaemonStatus({ state: "starting", startedBy: "other" }))).toBe(true);
      expect(isStrayDaemon(running("service"))).toBe(false);
      expect(isStrayDaemon(running("app"))).toBe(false);
      expect(isStrayDaemon({ state: "stopped" })).toBe(false);
      expect(isStrayDaemon(null)).toBe(false);
    });

    test("keeps the beta's own stop command for a stray daemon in its home", () => {
      const command = 'hoorse-beta daemon stop --home "/Users/owner/.hoorse-beta"';
      expect(
        parseLocalDaemonStatus({
          state: "running",
          startedBy: "other",
          pid: 12,
          listen: "127.0.0.1:3738",
          serverId: null,
          stopCommands: [command],
        }),
      ).toMatchObject({ startedBy: "other", stopCommands: [command] });
      expect(parseLocalDaemonStatus({ state: "starting", startedBy: "other", stopCommands: [command, 7] })).toEqual({
        state: "starting",
        startedBy: "other",
      });
    });
  });

  describe("where the local daemon is reachable", () => {
    test("groups an auto daemon's addresses", () => {
      expect(
        describeReachability({
          addresses: [
            { address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo0" },
            { address: "::1", port: 3737, kind: "loopback", interface: "lo0" },
            { address: "192.168.0.20", port: 3737, kind: "lan", interface: "en0" },
            { address: "100.64.0.5", port: 3737, kind: "tailscale", interface: "utun4" },
            {
              address: "fd7a:115c:a1e0::ab12:101",
              port: 3737,
              kind: "tailscale",
              interface: "utun4",
            },
          ],
        }),
      ).toEqual([
        { id: "localhost", label: "Localhost", value: "127.0.0.1:3737, [::1]:3737" },
        { id: "lan", label: "LAN", value: "192.168.0.20:3737 (en0)" },
        {
          id: "tailscale",
          label: "Tailscale",
          value: "100.64.0.5:3737, [fd7a:115c:a1e0::ab12:101]:3737",
        },
      ]);
    });

    test("says what isn't listening and lists VM bridges behind 0.0.0.0", () => {
      expect(
        describeReachability({
          addresses: [
            { address: "127.0.0.1", port: 3737, kind: "loopback", interface: "lo" },
            { address: "192.168.64.1", port: 3737, kind: "other", interface: "bridge100" },
          ],
        }),
      ).toEqual([
        { id: "localhost", label: "Localhost", value: "127.0.0.1:3737" },
        { id: "lan", label: "LAN", value: "Not listening" },
        { id: "tailscale", label: "Tailscale", value: "Not listening" },
        { id: "other", label: "Other", value: "192.168.64.1:3737 (bridge100)" },
      ]);
    });
  });

  describe("the host of a daemon that came up (the listener)", () => {
    function coreWith(hosts: { name: string; kind: "local" | "direct"; serverId: string | null }[]) {
      const retried: string[] = [];
      const core = {
        hosts: () =>
          hosts.map((host) => ({
            entry: () => ({ kind: host.kind }),
            serverId: () => host.serverId,
            link: { retry: () => retried.push(host.name) },
          })),
      } as unknown as Pick<Core, "hosts">;
      return { core, retried };
    }

    test("checks the local host now, though it has not learned its server ID yet", () => {
      const { core, retried } = coreWith([
        { name: "studio", kind: "local", serverId: null },
        { name: "Build box", kind: "direct", serverId: "srv_build" },
      ]);
      retryLocalDaemonHost(core, "srv_local");
      expect(retried).toEqual(["studio"]);
    });

    test("checks a saved host with the daemon's server ID, as the source does", () => {
      const { core, retried } = coreWith([
        { name: "studio", kind: "local", serverId: "srv_local" },
        { name: "Same daemon over its address", kind: "direct", serverId: "srv_local" },
        { name: "Build box", kind: "direct", serverId: "srv_build" },
      ]);
      retryLocalDaemonHost(core, "srv_local");
      expect(retried).toEqual(["studio", "Same daemon over its address"]);
    });

    test("does nothing without a Core", () => {
      expect(() => retryLocalDaemonHost(null, "srv_local")).not.toThrow();
    });
  });
});
