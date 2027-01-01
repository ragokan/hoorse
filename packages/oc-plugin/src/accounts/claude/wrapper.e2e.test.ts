import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startOpenCode } from "../../delegation-catalog/test-server";
import { eventually, improvedPlugin, requests } from "../../../test-utils/fixtures";
import { startOpenCode as startIsolatedOpenCode } from "../../../test-utils/opencode";
import { launcherStamp, STAMP_ARGUMENT } from "./launcher-binary";

const folders = (root: string) =>
  readdirSync(path.join(root, "tmp")).filter((name) => name.startsWith("oc-cc-proxy-"));
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("an OpenCode that is stopped takes its Claude wrapper folder with it", async () => {
  // Each start made one folder in TMPDIR and nothing removed it.
  const server = await startOpenCode();
  try {
    // The plugin loads, and makes the folder, with the first request for the folder's Location.
    await server.client.mcp.list();
    await eventually(async () => {
      expect(folders(server.root)).toHaveLength(1);
    }, 20_000);
    // SIGTERM, the signal the harness stops OpenCode with: it exits through its exit event.
    process.kill(server.pid, "SIGTERM");
    await eventually(async () => {
      expect(running(server.pid)).toBe(false);
    }, 20_000);
    expect(folders(server.root)).toEqual([]);
  } finally {
    await server.stop();
  }
}, 60_000);

test("folders opened later follow a compiled launcher that an app update removes and replaces", async () => {
  const app = await mkdtemp(path.join(tmpdir(), "launcher-app-"));
  const binary = path.join(app, "claude-launcher");
  const server = await startIsolatedOpenCode({
    plugins: [improvedPlugin],
    plain: { env: { HOORSE_CLAUDE_LAUNCHER_BINARY: binary } },
  });
  try {
    const { rpc } = requests(server);
    // Each question for the stamp leaves a line. OpenCode's model probe launches the file too, and leaves none.
    const place = async (stamp: string) => {
      await Bun.write(
        `${binary}.new`,
        `#!/bin/sh\n[ "$1" = ${STAMP_ARGUMENT} ] && echo asked >> '${binary}.asked'\necho ${stamp}\n`,
      );
      chmodSync(`${binary}.new`, 0o755);
      renameSync(`${binary}.new`, binary);
    };
    const asked = () =>
      existsSync(`${binary}.asked`)
        ? readFileSync(`${binary}.asked`, "utf8").split("\n").length - 1
        : 0;
    const published = () => {
      const [wrapper] = folders(server.root);
      const file = wrapper && path.join(server.root, "tmp", wrapper, "cc-proxy-path");
      return file ? statSync(file, { throwIfNoEntry: false })?.ino : undefined;
    };
    const open = async (name: string) => {
      const folder = path.join(server.root, name);
      mkdirSync(folder);
      const before = published();
      await rpc(folder, "mcp.folder.get", null);
      // The folder answers RPCs before its Claude setup ends: that writes the cc-proxy path anew, after the script.
      await eventually(async () => expect(published()).not.toBe(before));
      const script = path.join(server.root, "tmp", folders(server.root)[0], "claude");
      return /^# launcher: (\w+)/m.exec(readFileSync(script, "utf8"))?.[1];
    };
    await place(launcherStamp());
    expect(await open("a")).toBe("binary");
    expect(await open("b")).toBe("binary");
    expect(asked()).toBe(1);
    rmSync(binary);
    expect(await open("c")).toBe("source");
    await place("another-stamp");
    expect(await open("d")).toBe("source");
    await place(launcherStamp());
    expect(await open("e")).toBe("binary");
    expect(asked()).toBe(3);
  } finally {
    await server.stop();
    rmSync(app, { recursive: true, force: true });
  }
}, 60_000);
