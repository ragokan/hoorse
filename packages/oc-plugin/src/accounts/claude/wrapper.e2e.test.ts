import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { startOpenCode } from "../../delegation-catalog/test-server";
import { eventually } from "../../../test-utils/fixtures";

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
