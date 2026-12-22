// The folder picker over a stubbed `FileDialog` (no panel opens).
import { expect, test } from "nsh/test";
import type { OpenFolderOptions } from "nsh/desktop";
import { configureFolderPicker, folderPickerAvailable, pickFolder } from "./folder-picker";

function stub(answer: () => Promise<string | null> | string | null, { platform = "macos", missing = [] as string[], denied = [] as string[] } = {}) {
  const calls: OpenFolderOptions[] = [];
  const restore = configureFolderPicker({
    platform: () => platform,
    openFolder: async (options) => {
      calls.push(options);
      return answer();
    },
    stat: async (path) => {
      if (missing.includes(path)) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      if (denied.includes(path)) throw Object.assign(new Error("not granted"), { code: "ERR_ACCESS_DENIED" });
    },
  });
  return { calls, restore };
}

test("opens the folder dialog with the prompt, Choose and the start folder, and drops a trailing slash", async () => {
  const { calls, restore } = stub(() => "/Users/me/code/new project/");
  const prompt = `Pick "a" \\ folder`;
  expect(await pickFolder({ prompt, defaultPath: "/Users/me/code" })).toBe("/Users/me/code/new project");
  expect(calls).toEqual([{ title: prompt, buttonLabel: "Choose", directory: "/Users/me/code" }]);
  restore();
});

test("no options ask for no message and no folder; the root stays /", async () => {
  const { calls, restore } = stub(() => "/");
  expect(await pickFolder()).toBe("/");
  expect(calls).toEqual([{ buttonLabel: "Choose" }]);
  restore();
});

test("a start folder that is gone, or relative, is left out; one the app may not read is passed on", async () => {
  const { calls, restore } = stub(() => "/x", { missing: ["/Users/me/gone"], denied: ["/Volumes/disk"] });
  await pickFolder({ defaultPath: "/Users/me/gone" });
  await pickFolder({ defaultPath: "code/here" });
  await pickFolder({ defaultPath: "/Volumes/disk" });
  expect(calls.map((options) => options.directory)).toEqual([undefined, undefined, "/Volumes/disk"]);
  restore();
});

test("cancelling resolves null; a failed dialog rejects with its error", async () => {
  const cancel = stub(() => null);
  expect(await pickFolder({ prompt: "Choose" })).toBe(null);
  cancel.restore();

  const error = stub(() => {
    throw Object.assign(new Error("not granted"), { code: "ERR_ACCESS_DENIED" });
  });
  let code = "";
  await pickFolder().catch((e: { code: string }) => (code = e.code));
  expect(code).toBe("ERR_ACCESS_DENIED");
  error.restore();
});

test("only on macOS", async () => {
  const { calls, restore } = stub(() => "/x", { platform: "linux" });
  expect(folderPickerAvailable()).toBe(false);
  let code = "";
  await pickFolder().catch((e: { code: string }) => (code = e.code));
  expect(code).toBe("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM");
  expect(calls.length).toBe(0);
  restore();
});

test("a second call while the dialog is open gets the same answer, and the next call opens a new one", async () => {
  let answer: (path: string) => void = () => {};
  const { calls, restore } = stub(() => new Promise<string>((resolve) => (answer = resolve)));
  const first = pickFolder({ prompt: "one" });
  const second = pickFolder({ prompt: "two" });
  await Promise.resolve();
  await Promise.resolve();
  answer("/Users/me/a");
  expect(await first).toBe("/Users/me/a");
  expect(await second).toBe("/Users/me/a");
  expect(calls.length).toBe(1);
  const third = pickFolder();
  await Promise.resolve();
  await Promise.resolve();
  answer("/Users/me/b");
  expect(await third).toBe("/Users/me/b");
  expect(calls.length).toBe(2);
  restore();
});
