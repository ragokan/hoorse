// The user data folder is memory-files.ts' (the nshm's file calls in the app); "a folder where the
// file is" is used to simulate a failing file write.
//   nsh test -j 1 src/features/system/local-daemon/desktop-settings.test.ts
import { describe, expect, test } from "nsh/test";
import type { DesktopSettings } from "@hoorse/protocol/desktop-bridge";
import { DEFAULT_DESKTOP_SETTINGS, createDesktopSettingsStore } from "./desktop-settings";
import { memoryFiles, type MemoryFiles } from "./memory-files";

const userDataPath = "/data";
const settingsFilePath = "/data/desktop-settings.json";

function createTempUserDataDir(): MemoryFiles {
  return memoryFiles();
}
const read = (files: MemoryFiles) => JSON.parse(files.files.get(settingsFilePath) ?? "null");
const write = (files: MemoryFiles, text: string) => files.files.set(settingsFilePath, text);

describe("desktop-settings", () => {
  test("handles concurrent first-launch reads without racing the settings write", async () => {
    const files = createTempUserDataDir();
    const store = createDesktopSettingsStore({ userDataPath, files });

    const settings = await Promise.all(Array.from({ length: 20 }, () => store.get()));
    const persisted = read(files) as { settings: DesktopSettings };

    expect(settings).toEqual(Array.from({ length: 20 }, () => DEFAULT_DESKTOP_SETTINGS));
    expect(persisted.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(files.list(userDataPath)).toEqual(["desktop-settings.json"]);
  });

  test("runs the beta's daemon by default and keeps a saved choice", async () => {
    const files = createTempUserDataDir();
    const beta = createDesktopSettingsStore({ userDataPath, files, runWhileOpenDefault: true });
    expect((await beta.get()).daemon.runWhileOpen).toBe(true);
    await beta.patch({ daemon: { runWhileOpen: false } });
    const reopened = createDesktopSettingsStore({ userDataPath, files, runWhileOpenDefault: true });
    expect((await reopened.get()).daemon.runWhileOpen).toBe(false);

    const damaged = createTempUserDataDir();
    write(damaged, JSON.stringify({ version: 1, settings: { daemon: { runWhileOpen: "yes" } } }));
    const store = createDesktopSettingsStore({ userDataPath, files: damaged, runWhileOpenDefault: true });
    expect((await store.get()).daemon.runWhileOpen).toBe(true);
  });

  test("patches notification settings and leaves no temp files behind", async () => {
    const files = createTempUserDataDir();
    const store = createDesktopSettingsStore({ userDataPath, files });
    const next = await store.patch({ notifications: { playSound: false } });
    expect(next).toEqual({ notifications: { playSound: false }, daemon: { runWhileOpen: false } });
    expect(files.list(userDataPath)).toEqual(["desktop-settings.json"]);
  });

  test("retains both distinct settings when patches arrive together", async () => {
    const files = createTempUserDataDir();
    write(
      files,
      JSON.stringify({
        version: 1,
        futureDocumentKey: "kept",
        settings: { notifications: { playSound: true }, daemon: { futureFlag: 7 } },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath, files });
    await store.get();

    const results = await Promise.all([
      store.patch({ notifications: { playSound: false } }),
      store.patch({ daemon: { runWhileOpen: true } }),
    ]);
    const expected = { notifications: { playSound: false }, daemon: { runWhileOpen: true } };
    expect(results).toEqual([
      { notifications: { playSound: false }, daemon: { runWhileOpen: false } },
      expected,
    ]);
    expect(await store.get()).toEqual(expected);
    expect(await createDesktopSettingsStore({ userDataPath, files }).get()).toEqual(expected);
    expect(read(files)).toEqual({
      version: 1,
      futureDocumentKey: "kept",
      settings: {
        notifications: { playSound: false },
        daemon: { runWhileOpen: true, futureFlag: 7 },
      },
    });
  });

  test("does not rewrite existing settings while reading them", async () => {
    const files = createTempUserDataDir();
    const raw = JSON.stringify({
      version: 1,
      settings: {
        releaseChannel: "stable",
        daemon: {
          manageBuiltInDaemon: false,
          keepRunningAfterQuit: true,
        },
      },
      migrations: {
        legacyRendererSettingsImported: false,
      },
    });
    write(files, raw);
    const store = createDesktopSettingsStore({ userDataPath, files });

    const settings = await store.get();
    const persisted = files.files.get(settingsFilePath);

    expect(settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(persisted).toBe(raw);
  });

  test("replaces an unusable modelled value on the write path", async () => {
    const files = createTempUserDataDir();
    write(
      files,
      JSON.stringify({
        version: 1,
        settings: { notifications: { playSound: "invalid" }, tray: { enabled: true } },
        migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: true },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath, files });

    await store.patch({ notifications: { playSound: false } });
    const persisted = read(files) as {
      settings: { notifications: { playSound: boolean }; tray: unknown };
    };

    expect(persisted.settings.notifications.playSound).toBe(false);
    expect(persisted.settings.tray).toEqual({ enabled: true });
  });

  test("keeps the previous cache after a failed write and accepts a later mutation", async () => {
    const files = createTempUserDataDir();
    const store = createDesktopSettingsStore({ userDataPath, files });
    const before = await store.get();
    files.blockWithFolder(settingsFilePath);
    await expect(store.patch({ notifications: { playSound: false } })).rejects.toThrow();
    expect(await store.get()).toEqual(before);
    files.unblock(settingsFilePath);
    // The failed write's temporary file isn't cleaned up; drop it here.
    for (const name of files.list(userDataPath)) files.files.delete(`${userDataPath}/${name}`);
    const expected = { notifications: { playSound: true }, daemon: { runWhileOpen: true } };
    expect(await store.patch({ daemon: { runWhileOpen: true } })).toEqual(expected);
    expect(await store.get()).toEqual(expected);
    expect(await createDesktopSettingsStore({ userDataPath, files }).get()).toEqual(expected);
  });

  const BROKEN_DOCUMENTS: [string, unknown, { playSound: boolean; runWhileOpen: boolean }][] = [
    ["a document that is null", null, { playSound: true, runWhileOpen: false }],
    ["a document that is an array", [], { playSound: true, runWhileOpen: false }],
    ["a document that is text", "x", { playSound: true, runWhileOpen: false }],
    ["a document that is a number", 4, { playSound: true, runWhileOpen: false }],
    ["an empty document", {}, { playSound: true, runWhileOpen: false }],
    ["settings that are an array", { version: 1, settings: [] }, { playSound: true, runWhileOpen: false }],
    ["settings that are text", { version: 1, settings: "x" }, { playSound: true, runWhileOpen: false }],
    [
      "a version that is not 1",
      { version: 7, settings: { notifications: { playSound: false } } },
      { playSound: false, runWhileOpen: false },
    ],
    ["notifications that are null", { version: 1, settings: { notifications: null } }, { playSound: true, runWhileOpen: false }],
    ["notifications that are an array", { version: 1, settings: { notifications: [] } }, { playSound: true, runWhileOpen: false }],
    ["a sound flag that is text", { version: 1, settings: { notifications: { playSound: "no" } } }, { playSound: true, runWhileOpen: false }],
    ["a sound flag that is false", { version: 1, settings: { notifications: { playSound: false } } }, { playSound: false, runWhileOpen: false }],
    ["a daemon that is null", { version: 1, settings: { daemon: null } }, { playSound: true, runWhileOpen: false }],
    ["a daemon flag that is a number", { version: 1, settings: { daemon: { runWhileOpen: 1 } } }, { playSound: true, runWhileOpen: false }],
    ["a daemon flag that is true", { version: 1, settings: { daemon: { runWhileOpen: true } } }, { playSound: true, runWhileOpen: true }],
    [
      "both flags set",
      { version: 1, settings: { notifications: { playSound: false }, daemon: { runWhileOpen: true } } },
      { playSound: false, runWhileOpen: true },
    ],
  ];

  for (const [name, document, expected] of BROKEN_DOCUMENTS) {
    test(`reads ${name} with a default for each value it cannot use`, async () => {
      const files = createTempUserDataDir();
      write(files, JSON.stringify(document));
      const store = createDesktopSettingsStore({ userDataPath, files });
      expect(await store.get()).toEqual({
        notifications: { playSound: expected.playSound },
        daemon: { runWhileOpen: expected.runWhileOpen },
      });
    });
  }

  test("uses the beta's default for each daemon value it cannot use", async () => {
    for (const document of [
      null,
      { version: 1, settings: { daemon: { runWhileOpen: "x" } } },
      { version: 1, settings: { daemon: [] } },
    ]) {
      const files = createTempUserDataDir();
      write(files, JSON.stringify(document));
      const store = createDesktopSettingsStore({ userDataPath, files, runWhileOpenDefault: true });
      expect((await store.get()).daemon).toEqual({ runWhileOpen: true });
    }
  });

  test("keeps every key beside the modelled ones, at every level, across a patch", async () => {
    const files = createTempUserDataDir();
    write(
      files,
      JSON.stringify({
        version: 1,
        top: { a: [1, null] },
        settings: {
          notifications: { playSound: true, volume: 0.5 },
          daemon: { runWhileOpen: true, manageBuiltInDaemon: true },
          other: "kept",
        },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath, files });
    await store.patch({ notifications: { playSound: false } });
    expect(read(files)).toEqual({
      version: 1,
      top: { a: [1, null] },
      settings: {
        notifications: { playSound: false, volume: 0.5 },
        daemon: { runWhileOpen: true, manageBuiltInDaemon: true },
        other: "kept",
      },
    });
  });

  test("a patch writes each key back in its place, the version as 1 and an array level as an object", async () => {
    const files = createTempUserDataDir();
    write(files, JSON.stringify({ top: 1, version: 7, settings: { daemon: ["x"], other: "kept", notifications: { volume: 0.5, playSound: "no" } } }));
    const store = createDesktopSettingsStore({ userDataPath, files });
    await store.patch({ notifications: { playSound: false } });
    // Stringified, so the key order counts.
    expect(JSON.stringify(read(files))).toBe(
      JSON.stringify({ top: 1, version: 1, settings: { daemon: { runWhileOpen: false }, other: "kept", notifications: { volume: 0.5, playSound: false } } }),
    );
  });

  test("rejects a file that is not JSON", async () => {
    const files = createTempUserDataDir();
    write(files, "{");
    const store = createDesktopSettingsStore({ userDataPath, files });
    await expect(store.get()).rejects.toThrow();
  });
});
