import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { sharedSettings } from "./fixtures/service";
import { events } from "./fixtures/events";
import { waitFor } from "../../test-utils/bun";

const settings = sharedSettings();

const source = `{
  // This comment and untouched spacing are user-owned.
  "agents": {
    "worker": {
      "description": "before", // Keep this trailing comment.
      "mode": "subagent",
      "request": { "headers": { "authorization": "CONFIG_SECRET_agent" }, "body": { "secret": "CONFIG_SECRET_body" } }
    }
  },
  "mcp": { "servers": {
    "local": { "type": "local", "command": ["never-start-this-fixture"], "environment": { "TOKEN": "CONFIG_SECRET_env" }, "disabled": true },
    "remote": { "type": "remote", "url": "https://user:CONFIG_SECRET_url@example.invalid/mcp?token=CONFIG_SECRET_query", "headers": { "authorization": "CONFIG_SECRET_header" }, "oauth": false, "disabled": true }
  } },
  "compaction"    : { "background": true },
}
`;

test("native agent model overrides are editable and native disabled config controls visibility", async () => {
  await using service = await settings("{}");
  let current = await service.call<{ revision: string }>("config.read");
  await service.call("config.write", {
    expectedRevision: current.revision,
    edits: ["general", "explore"].map((id) => ({
      op: "agent.set",
      id,
      agent: { model: "fixture/chat", disabled: true },
    })),
  });
  const hidden = await service.call<{ data: { id: string }[] }>("catalog.agent.list");
  expect(hidden.data.map((agent) => agent.id)).not.toContain("general");
  expect(hidden.data.map((agent) => agent.id)).not.toContain("explore");
  current = await service.call<{ revision: string }>("config.read");
  await service.call("config.write", {
    expectedRevision: current.revision,
    edits: ["general", "explore"].map((id) => ({
      op: "agent.set",
      id,
      agent: { disabled: false },
    })),
  });
  const visible = await service.call<{ data: { id: string; model?: unknown }[] }>(
    "catalog.agent.list",
  );
  for (const id of ["general", "explore"])
    expect(visible.data).toContainEqual(
      expect.objectContaining({ id, model: { providerID: "fixture", id: "chat" } }),
    );
  const configured = await service.call<{
    agents: Record<string, { editable: boolean; value: { model: string } }>;
  }>("config.read");
  for (const id of ["general", "explore"])
    expect(configured.agents[id]).toMatchObject({
      editable: true,
      value: { model: "fixture/chat" },
    });
}, 30_000);

test("config.read exposes provenance and secret names without their values", async () => {
  await using service = await settings(source);
  const result = await service.call("config.read");
  expect(JSON.stringify(result)).not.toContain("CONFIG_SECRET_");
  expect(result).toEqual(
    expect.objectContaining({
      path: service.file,
      revision: expect.stringMatching(/^[0-9a-f]{64}$/),
      agents: expect.objectContaining({
        worker: {
          source: service.file,
          editable: true,
          value: { description: "before", mode: "subagent", requestHeaders: ["authorization"] },
        },
      }),
      mcp: expect.objectContaining({
        local: expect.objectContaining({
          value: expect.objectContaining({ environment: ["TOKEN"] }),
        }),
        remote: expect.objectContaining({
          value: expect.objectContaining({
            url: "https://example.invalid/mcp",
            headers: ["authorization"],
            oauth: false,
          }),
        }),
      }),
    }),
  );
}, 30_000);

test("config.read ignores Markdown Agent documents rejected by native validation", async () => {
  const service = await settings(source);
  const file = path.join(service.root, "config/opencode/agents/worker.md");
  await mkdir(path.dirname(file));
  await Bun.write(file, "---\ndescription: rejected\nsteps: -1\n---\nInvalid Agent.\n");
  try {
    await waitFor(async () => {
      const catalog = await service.call<{ data: { id: string; description?: string }[] }>(
        "catalog.agent.list",
      );
      expect(catalog.data.find((agent) => agent.id === "worker")?.description).toBe("before");
    });
    const result = await service.call<{ agents: { worker: unknown } }>("config.read");
    expect(result.agents.worker).toEqual(
      expect.objectContaining({
        source: service.file,
        editable: true,
        value: expect.objectContaining({ description: "before" }),
      }),
    );
  } finally {
    await service.stop();
  }
}, 30_000);

test("config.write checks revisions, preserves exact bytes and keeps secrets", async () => {
  const service = await settings(source);
  const subscription = await events(service);
  try {
    const initial = await service.call<{ revision: string }>("config.read");
    await expect(
      service.call("config.write", {
        expectedRevision: "stale",
        edits: [{ op: "agent.set", id: "worker", agent: { description: "after" } }],
      }),
    ).rejects.toMatchObject({ type: "config.policy", data: { code: "stale_revision" } });
    expect(await readFile(service.file, "utf8")).toBe(source);
    const applied = await service.call<{ revision: string; applied: "live" | "next_load" }>(
      "config.write",
      {
        expectedRevision: initial.revision,
        edits: [
          {
            op: "agent.set",
            id: "worker",
            agent: { description: "after", requestHeaders: { authorization: { keep: true } } },
          },
        ],
      },
    );
    const expected = source.replace('"description": "before"', '"description": "after"');
    expect(await readFile(service.file, "utf8")).toBe(expected);
    expect((await stat(service.file)).mode & 0o777).toBe(0o640);
    expect(applied.revision).toBe(createHash("sha256").update(expected).digest("hex"));
    await waitFor(() =>
      expect(
        subscription.received.filter(
          (event) => event.type === "rpc.opencode-improved.config.changed",
        ),
      ).toEqual([{ type: "rpc.opencode-improved.config.changed", data: {} }]),
    );
    const catalog = await service.call<{ data: { id: string; description?: string }[] }>(
      "catalog.agent.list",
    );
    const description = catalog.data.find((agent) => agent.id === "worker")?.description;
    expect(applied.applied).toBe(description === "after" ? "live" : "next_load");
    // A subsequent Location load must see the saved edit even if the watcher did not apply it.
    const fresh = await service.call<{ data: { id: string; description?: string }[] }>(
      "catalog.agent.list",
      {},
      service.directory,
    );
    expect(fresh.data.find((agent) => agent.id === "worker")?.description).toBe("after");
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
    const initial = await service.call<{ revision: string }>("config.read");
    const input = {
      expectedRevision: initial.revision,
      edits: [{ op: "agent.set", id: "worker", agent: { description: "after" } }],
    };
    await chmod(service.file, 0o444);
    await chmod(directory, 0o555);
    await expect(service.call("config.write", input)).rejects.toMatchObject({
      type: "config.policy",
      message: "The config file could not be written. Check its permissions and free space.",
      data: { code: "write_failed" },
    });
    expect(await readFile(service.file, "utf8")).toBe(source);
    expect((await service.call<{ revision: string }>("config.read")).revision).toBe(
      initial.revision,
    );
    await chmod(directory, directoryMode);
    await chmod(service.file, fileMode);
    await expect(service.call("config.write", input)).resolves.toMatchObject({
      revision: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(await readFile(service.file, "utf8")).toBe(
      source.replace('"description": "before"', '"description": "after"'),
    );
  } finally {
    await chmod(directory, directoryMode);
    await chmod(service.file, fileMode);
    await service.stop();
  }
}, 30_000);

test("config.read identifies an overriding native Markdown Agent source", async () => {
  const service = await settings(source);
  const file = path.join(service.root, "config/opencode/agents/worker.md");
  await mkdir(path.dirname(file));
  await Bun.write(
    file,
    "---\nmode: subagent\ndescription: Use host: folder\n---\nUse the chosen folder.\n",
  );
  const bodyOnly = path.join(path.dirname(file), "body-only.md");
  await Bun.write(bodyOnly, "Use only this folder.\n");
  // An editor's byte-order mark does not hide the front matter.
  await Bun.write(
    path.join(path.dirname(file), "bom.md"),
    "\ufeff---\nmode: subagent\ndescription: Starts with a BOM\n---\nBOM body.\n",
  );
  try {
    await waitFor(async () => {
      const result = await service.call<{ data: { id: string; description?: string }[] }>(
        "catalog.agent.list",
      );
      expect(result.data.find((agent) => agent.id === "worker")?.description).toBe(
        "Use host: folder",
      );
      expect(result.data.some((agent) => agent.id === "body-only")).toBe(true);
    });
    const result = await service.call<{
      agents: { worker: { value: { description: string }; source: string; editable: boolean } };
    }>("config.read");
    expect(result.agents.worker).toEqual(
      expect.objectContaining({
        source: file,
        editable: false,
        value: expect.objectContaining({ description: "Use host: folder" }),
      }),
    );
    expect(result.agents).toHaveProperty("bom.value.description", "Starts with a BOM");
    expect(result.agents).toHaveProperty("bom.value.system", "BOM body.");
    expect(result).toEqual(
      expect.objectContaining({
        agents: expect.objectContaining({
          "body-only": {
            source: bodyOnly,
            editable: false,
            value: { system: "Use only this folder.", requestHeaders: [] },
          },
        }),
      }),
    );
  } finally {
    await service.stop();
  }
}, 30_000);
