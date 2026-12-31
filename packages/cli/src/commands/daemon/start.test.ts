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

test.each([
  ["start", "--port", "6767", "hoorse daemon config set daemon.listen <value>"],
  ["start", "--listen", "auto:6767", "hoorse daemon config set daemon.listen <value>"],
  ["start", "--hostnames", "a.test", "hoorse daemon config set daemon.hostnames <value>"],
  ["start", "--allowed-hosts", "a.test", "hoorse daemon config set daemon.hostnames <value>"],
  ["start", "--foreground", undefined, "hoorse daemon run --home <path>"],
  ["run", "--port", "6767", "hoorse daemon config set daemon.listen <value>"],
  ["restart", "--port", "6767", "hoorse daemon config set daemon.listen <value>"],
])("hoorse daemon %s %s names what replaced the flag", async (command, flag, value, instead) => {
  await expect(
    createCli({ identity: { name: "hoorse", channel: "stable" } })
      .exitOverride()
      .configureOutput({ writeErr: () => {} })
      .parseAsync(["hoorse", "hoorse", "daemon", command, flag, ...(value ? [value] : [])]),
  ).rejects.toMatchObject({
    code: "REMOVED_LAUNCH_OPTION",
    message: expect.stringContaining(`${flag} was removed. Use ${instead}`),
  });
});
