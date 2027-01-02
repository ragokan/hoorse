// The user data folder is memory-files.ts' (the nshm's file calls in the app).
//   nsh test -j 1 src/features/system/local-daemon/desktop-settings.test.ts
import { describe, expect, test } from "nsh/test";
import { createRunWhileOpenSetting } from "./desktop-settings";
import { memoryFiles, type MemoryFiles } from "./memory-files";

const userDataPath = "/data";
const settingsFilePath = "/data/desktop-settings.json";

const setting = (files: MemoryFiles, fallback = false) => createRunWhileOpenSetting({ userDataPath, files, fallback });
const read = (files: MemoryFiles) => JSON.parse(files.files.get(settingsFilePath) ?? "null");
const write = (files: MemoryFiles, document: unknown) => files.files.set(settingsFilePath, JSON.stringify(document));

describe("desktop-settings", () => {
  test("the first launch writes the default file, and a switch made meanwhile wins", async () => {
    const files = memoryFiles();
    const store = setting(files);

    const reads = Array.from({ length: 20 }, () => store.get());
    const changed = store.set(true);

    expect(await Promise.all(reads)).toEqual(Array.from({ length: 20 }, () => false));
    expect(await changed).toBe(true);
    expect(await store.set(true)).toBe(false);
    expect(read(files)).toEqual({ version: 1, settings: { daemon: { runWhileOpen: true } } });
    expect(files.list(userDataPath)).toEqual(["desktop-settings.json"]);
  });

  test("runs the beta's daemon by default and keeps a saved choice", async () => {
    const files = memoryFiles();
    const beta = setting(files, true);
    expect(await beta.get()).toBe(true);
    await beta.set(false);
    expect(await setting(files, true).get()).toBe(false);
  });

  test("a switch keeps every other key, at every level, in its place", async () => {
    const files = memoryFiles();
    const document = (version: number, runWhileOpen: boolean) => ({
      top: { a: [1, null] },
      version,
      settings: { notifications: { playSound: false }, daemon: { runWhileOpen, manageBuiltInDaemon: true }, other: "kept" },
    });
    write(files, document(7, true));

    await setting(files).set(false);

    // Stringified, so the key order counts.
    expect(JSON.stringify(read(files))).toBe(JSON.stringify(document(1, false)));
  });

  test("does not rewrite existing settings while reading them", async () => {
    const files = memoryFiles();
    write(files, { version: 1, settings: { daemon: { keepRunningAfterQuit: true } } });
    const raw = files.files.get(settingsFilePath);

    expect(await setting(files).get()).toBe(false);
    expect(files.files.get(settingsFilePath)).toBe(raw);
  });

  for (const document of [
    null,
    [],
    "x",
    4,
    {},
    { settings: [] },
    { settings: "x" },
    { settings: { daemon: null } },
    { settings: { daemon: ["x"] } },
    { settings: { daemon: { runWhileOpen: 1 } } },
  ]) {
    test(`reads ${JSON.stringify(document)} as the build's default, and saves over it`, async () => {
      const files = memoryFiles();
      write(files, document);
      expect(await setting(files).get()).toBe(false);
      expect(await setting(files, true).get()).toBe(true);
      await setting(files).set(true);
      expect(await setting(files).get()).toBe(true);
    });
  }

  test("keeps the saved value after a failed write and accepts a later one", async () => {
    const files = memoryFiles();
    const store = setting(files);
    await store.get();
    const rename = files.rename;
    files.rename = async () => {
      throw new Error("ENOSPC");
    };
    await expect(store.set(true)).rejects.toThrow("ENOSPC");
    files.rename = rename;
    expect(await store.get()).toBe(false);
    expect(await store.set(true)).toBe(true);
    expect(await setting(files).get()).toBe(true);
  });

  test("rejects a file that is not JSON and leaves it alone", async () => {
    const files = memoryFiles();
    files.files.set(settingsFilePath, "{");
    await expect(setting(files).get()).rejects.toThrow();
    await expect(setting(files).set(true)).rejects.toThrow();
    expect(files.files.get(settingsFilePath)).toBe("{");
  });
});
