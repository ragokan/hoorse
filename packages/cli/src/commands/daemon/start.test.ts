import { expect, mock, spyOn, test } from "bun:test";

// The foreground launch itself needs a real daemon; only what the command prints is under test.
const local = await import("./local-daemon.js");
await mock.module("./local-daemon.js", () => ({
  ...local,
  launchLocalDaemon: async () => ({
    spawned: true,
    exitCode: 0,
    instance: { pid: 4242, listen: "127.0.0.1:6767" },
  }),
}));
const { createCli } = await import("../../cli.js");

test("hoorse daemon run prints nothing after the foreground daemon exits", async () => {
  const written: string[] = [];
  const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  try {
    await createCli({ identity: { name: "hoorse", channel: "stable" } })
      .exitOverride()
      .parseAsync(["hoorse", "hoorse", "daemon", "run", "--home", "/tmp/hoorse-run-output-test"]);
  } finally {
    write.mockRestore();
    process.exitCode = undefined;
  }
  expect(written).toEqual([]);
});
