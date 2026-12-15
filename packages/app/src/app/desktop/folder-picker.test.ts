// The folder picker over a stubbed `osascript` (no panel opens).
import { expect, test } from "nsh/test";
import type { CommandOutput, RunOptions } from "process";
import { configureFolderPicker, FOLDER_PICKER_SCRIPT, folderPickerAvailable, pickFolder } from "./folder-picker";

interface Call {
  command: string;
  args: string[];
  options: RunOptions;
}

function stub(answer: (call: Call) => Promise<CommandOutput> | CommandOutput, platform = "macos") {
  const calls: Call[] = [];
  const restore = configureFolderPicker({
    platform: () => platform,
    run: async (command, args, options) => {
      const call = { command, args, options };
      calls.push(call);
      return answer(call);
    },
  });
  return { calls, restore };
}

const ok = (stdout: string): CommandOutput => ({ code: 0, signal: null, stdout, stderr: "" });
const failed = (stderr: string): CommandOutput => ({ code: 1, signal: null, stdout: "", stderr });

test("runs choose folder with the prompt and folder as arguments, and drops the trailing slash", async () => {
  const { calls, restore } = stub(() => ok("/Users/me/code/new project/\n"));
  const prompt = `Pick "a" \\ folder' -e 'do shell script "rm"`;
  expect(await pickFolder({ prompt, defaultPath: "/Users/me/code" })).toBe("/Users/me/code/new project");
  expect(calls.length).toBe(1);
  expect(calls[0]!.command).toBe("osascript");
  // Every script line is its own -e; the user's text only follows `--`, verbatim.
  expect(calls[0]!.args).toEqual([...FOLDER_PICKER_SCRIPT.flatMap((line) => ["-e", line]), "--", prompt, "/Users/me/code"]);
  // No 30-second deadline while the panel waits for the user.
  expect((calls[0]!.options.timeoutMs ?? 0) > 3_600_000).toBe(true);
  restore();
});

test("no options pass empty arguments; the root stays /", async () => {
  const { calls, restore } = stub(() => ok("/\n"));
  expect(await pickFolder()).toBe("/");
  expect(calls[0]!.args.slice(-3)).toEqual(["--", "", ""]);
  restore();
});

test("cancelling resolves null; other AppleScript errors reject", async () => {
  const cancel = stub(() => failed("0:17: execution error: User canceled. (-128)\n"));
  expect(await pickFolder({ prompt: "Choose" })).toBe(null);
  cancel.restore();

  const error = stub(() => failed("12:40: execution error: Can’t make file into type alias. (-1700)\n"));
  let message = "";
  await pickFolder().catch((e: Error) => (message = e.message));
  expect(message).toBe("The folder picker failed: Can’t make file into type alias. (-1700)");
  error.restore();

  const killed = stub(() => ({ code: null, signal: "SIGTERM", stdout: "", stderr: "" }));
  await pickFolder().catch((e: Error) => (message = e.message));
  expect(message).toBe("The folder picker failed: osascript ended by SIGTERM");
  killed.restore();
});

test("a refused or failed launch rejects with its error", async () => {
  const { restore } = stub(() => {
    throw Object.assign(new Error("not granted"), { code: "ERR_ACCESS_DENIED" });
  });
  let code = "";
  await pickFolder().catch((e: { code: string }) => (code = e.code));
  expect(code).toBe("ERR_ACCESS_DENIED");
  restore();
});

test("only on macOS", async () => {
  const { calls, restore } = stub(() => ok("/x/\n"), "linux");
  expect(folderPickerAvailable()).toBe(false);
  let code = "";
  await pickFolder().catch((e: { code: string }) => (code = e.code));
  expect(code).toBe("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM");
  expect(calls.length).toBe(0);
  restore();
});

test("a second call while the panel is open gets the same answer, and the next call opens a new panel", async () => {
  let answer: (out: CommandOutput) => void = () => {};
  const { calls, restore } = stub(() => new Promise<CommandOutput>((resolve) => (answer = resolve)));
  const first = pickFolder({ prompt: "one" });
  const second = pickFolder({ prompt: "two" });
  await Promise.resolve();
  answer(ok("/Users/me/a/\n"));
  expect(await first).toBe("/Users/me/a");
  expect(await second).toBe("/Users/me/a");
  expect(calls.length).toBe(1);
  const third = pickFolder();
  await Promise.resolve();
  answer(ok("/Users/me/b/\n"));
  expect(await third).toBe("/Users/me/b");
  expect(calls.length).toBe(2);
  restore();
});