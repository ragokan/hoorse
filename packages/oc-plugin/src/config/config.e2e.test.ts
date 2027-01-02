import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { inheritServers, sharedSettings, startSettings } from "./fixtures/service";
import { events } from "./fixtures/events";
import { waitFor } from "../../test-utils/bun";

const settings = sharedSettings();

const source = `{
  // This comment and untouched spacing are user-owned.
  "mcp": { "servers": {
    "local": { "type": "local", "command": ["never-start-this-fixture"], "environment": { "TOKEN": "CONFIG_SECRET_env" }, "disabled": true },
    "remote": { "type": "remote", "url": "https://user:CONFIG_SECRET_url@example.invalid/mcp?token=CONFIG_SECRET_query", "headers": { "authorization": "CONFIG_SECRET_header" }, "oauth": false, "disabled": true } // Keep this trailing comment.
  } },
  "compaction"    : { "background": true },
}
`;
const enabled = source.replace('"disabled": true } // Keep', '"disabled": false } // Keep');
const enable = { op: "mcp.set", name: "remote", disabled: false };
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface View {
  revision: string;
  mcp: Record<string, { editable: boolean; value: Record<string, unknown> }>;
}

test("config.read shows each server without its secrets, editable only from the global file", async () => {
  await using service = await startSettings(source);
  const inherited = { type: "remote", url: "https://inherited.invalid/mcp", disabled: true };
  await inheritServers(service.file, { inherited });
  await service.client.location.reload();
  const result = await service.call<View>("config.read");
  expect(JSON.stringify(result)).not.toContain("CONFIG_SECRET_");
  expect(result).toEqual({
    revision: sha256(source),
    mcp: {
      inherited: { editable: false, value: inherited },
      local: {
        editable: true,
        value: { type: "local", command: ["never-start-this-fixture"], disabled: true },
      },
      remote: {
        editable: true,
        value: { type: "remote", url: "https://example.invalid/mcp", disabled: true },
      },
    },
  });
}, 30_000);

test("config.write checks the revision and changes only the server's default", async () => {
  const service = await settings(source);
  const subscription = await events(service);
  try {
    const initial = await service.call<View>("config.read");
    await expect(
      service.call("config.write", { expectedRevision: "stale", edit: enable }),
    ).rejects.toMatchObject({ type: "config.policy", data: { code: "stale_revision" } });
    expect(await readFile(service.file, "utf8")).toBe(source);
    await service.call("config.write", { expectedRevision: initial.revision, edit: enable });
    // The write answers once OpenCode has loaded it, so the next read is fresh.
    const next = await service.call<View>("config.read");
    expect(next.revision).toBe(sha256(enabled));
    expect(next.mcp.remote?.value.disabled).toBe(false);
    expect(await readFile(service.file, "utf8")).toBe(enabled);
    expect((await stat(service.file)).mode & 0o777).toBe(0o640);
    await waitFor(() =>
      expect(
        subscription.received.filter(
          (event) => event.type === "rpc.opencode-improved.config.changed",
        ),
      ).toEqual([{ type: "rpc.opencode-improved.config.changed", data: {} }]),
    );
  } finally {
    await subscription.stop();
    await service.stop();
  }
}, 30_000);

test("config.write reports a safe read-only failure and can retry the unchanged revision", async () => {
  const service = await settings(source);
  const directory = path.dirname(service.file);
  const directoryMode = (await stat(directory)).mode & 0o777;
  const fileMode = (await stat(service.file)).mode & 0o777;
  try {
    const initial = await service.call<View>("config.read");
    const input = { expectedRevision: initial.revision, edit: enable };
    await chmod(service.file, 0o444);
    await chmod(directory, 0o555);
    await expect(service.call("config.write", input)).rejects.toMatchObject({
      type: "config.policy",
      message: "The config file could not be written. Check its permissions and free space.",
      data: { code: "write_failed" },
    });
    expect(await readFile(service.file, "utf8")).toBe(source);
    expect((await service.call<View>("config.read")).revision).toBe(initial.revision);
    await chmod(directory, directoryMode);
    await chmod(service.file, fileMode);
    await service.call("config.write", input);
    expect(await readFile(service.file, "utf8")).toBe(enabled);
  } finally {
    await chmod(directory, directoryMode);
    await chmod(service.file, fileMode);
    await service.stop();
  }
}, 30_000);
