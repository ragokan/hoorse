import { expect, test } from "bun:test";
import { runGit } from "./git.js";
import { spawnCapture } from "./spawn.js";

const base = { env: {}, stdin: "ignore", timeoutMs: 5_000 } as const;

test("spawnCapture returns stdout, stderr and the exit code", async () => {
  expect(await spawnCapture(["sh", "-c", "echo out; echo err >&2; exit 3"], base)).toEqual({
    kind: "exited",
    stdout: "out\n",
    stderr: "err\n",
    code: 3,
  });
});

test("spawnCapture passes the extra env and stdin through", async () => {
  const result = await spawnCapture(["sh", "-c", 'cat; printf %s "$PROBE"'], {
    ...base,
    env: { PROBE: "kept" },
    stdin: new TextEncoder().encode("piped "),
  });
  expect(result).toMatchObject({ kind: "exited", stdout: "piped kept", code: 0 });
});

test("spawnCapture reports a missing binary, a timeout and a caller abort apart", async () => {
  expect(await spawnCapture(["definitely-not-a-binary-hoorse"], base)).toEqual({ kind: "missing" });
  expect(await spawnCapture(["sleep", "5"], { ...base, timeoutMs: 50 })).toEqual({
    kind: "timeout",
  });
  const controller = new AbortController();
  const pending = spawnCapture(["sleep", "5"], { ...base, signal: controller.signal });
  controller.abort();
  expect(await pending).toEqual({ kind: "cancelled" });
  expect(await spawnCapture(["sleep", "5"], { ...base, signal: AbortSignal.abort() })).toEqual({
    kind: "cancelled",
  });
});

test("runGit words a cancel for the caller", async () => {
  expect(await runGit(["--version"], { cwd: process.cwd(), signal: AbortSignal.abort() })).toEqual({
    ok: false,
    message: "git was cancelled",
  });
});
