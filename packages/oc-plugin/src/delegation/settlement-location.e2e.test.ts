import { expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { sharedServices } from "./shared-service.js";
import { toolValue } from "./fixture-rpc.js";
import { callTool } from "./fixture-tools.js";
import { settled } from "./subagent-fixture.js";
import { repository } from "../../test-utils/fixtures";

const shared = sharedServices();

/**
 * A removed worktree's Location is gone once nothing keeps it alive. The Location-scoped lists
 * refuse it with `LocationNotFoundError`, but since OpenCode 2.6.5 a session's own pending reads
 * answer without booting its Location: pending permissions and forms live only in a live Location,
 * so the empty lists are real. Settlement and status therefore read such a session like any other.
 */
const done = { settlement: "subtree-v1", running: false, settled: true };
const unknown = { settlement: "subtree-v1", running: false, settled: false };

test("an idle completed child whose worktree vanished settles, and its parent with it", async () => {
  const service = await shared();
  try {
    const directory = await repository(service.directory);
    const location = await service.client.location.get({ location: { directory } });
    const tree = await service.client.worktree.create({
      projectID: location.project.id,
      from: directory,
      directory: join(service.directory, "trees"),
      name: "vanishing",
      branch: "main",
    });
    const parent = await service.client.session.create({ location: { directory } });
    await service.client.session.prompt({ sessionID: parent.id, text: "Say hello" });
    await settled(service, parent.id);
    const child = await service.client.session.create({
      parentID: parent.id,
      location: { directory: tree.directory },
    });
    await service.client.session.move({
      sessionID: child.id,
      directory: tree.directory,
      delivery: "queue",
    });
    await service.client.experimental.session.wait({ sessionID: child.id });
    // A completed child. Since OpenCode 2.4.5 the move no longer wakes an idle session, so the
    // child runs a turn of its own.
    await service.client.session.prompt({ sessionID: child.id, text: "Say hello" });
    await settled(service, child.id);
    // Its report wakes the parent for one turn.
    await settled(service, parent.id);
    const asked = async (sessionID: string) => {
      const url = new URL("/api/rpc/opencode-improved/sessions.settlement", service.url);
      url.searchParams.set("location[directory]", directory);
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ input: { sessionID } }),
      });
      expect(response.status).toBe(200);
      const result: { output: unknown } = await response.json();
      return result.output;
    };
    // Control: the same tree, with its worktree in place, is settled.
    expect(await asked(parent.id)).toEqual(done);
    expect(await asked(child.id)).toEqual(done);

    await rm(tree.directory, { recursive: true, force: true });
    await service.client.debug.location.evict({ location: { directory: tree.directory } });
    // The non-session list APIs are Location-scoped too, not a process-wide escape hatch.
    await expect(
      service.client.form.list({ location: { directory: tree.directory } }),
    ).rejects.toMatchObject({ _tag: "LocationNotFoundError" });
    await expect(
      service.client.permission.request.list({ location: { directory: tree.directory } }),
    ).rejects.toMatchObject({ _tag: "LocationNotFoundError" });
    expect(await asked(parent.id)).toEqual(done);
    expect(await asked(child.id)).toEqual(done);

    // Nothing is remembered: the Location is readable again, and the tree settles again.
    await mkdir(tree.directory, { recursive: true });
    expect(await asked(parent.id)).toEqual(done);
    await service.client.session.remove({ sessionID: parent.id });
    expect(await asked(parent.id)).toEqual({ ...unknown, reason: "session_missing" });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a local status read of a worktree child that lost its Location reads its real empty lists", async () => {
  const service = await shared();
  try {
    const directory = await repository(service.directory);
    const location = await service.client.location.get({ location: { directory } });
    const tree = await service.client.worktree.create({
      projectID: location.project.id,
      from: directory,
      directory: join(service.directory, "trees"),
      name: "status-vanishing",
      branch: "main",
    });
    const parent = await service.client.session.create({ location: { directory } });
    const child = await service.client.session.create({
      parentID: parent.id,
      location: { directory: tree.directory },
    });
    await service.client.session.move({
      sessionID: child.id,
      directory: tree.directory,
      delivery: "queue",
    });
    await service.client.experimental.session.wait({ sessionID: child.id });
    const read = async () =>
      toolValue(
        await callTool(service.client, parent.id, "subagent_status", { sessionID: child.id }),
      );
    // Control: a readable child carries no marker, and its empty lists are real.
    const present = await read();
    expect(present).toMatchObject({ running: false, forms: [], permissions: [] });
    expect(present).not.toHaveProperty("inputUnavailable");

    await rm(tree.directory, { recursive: true, force: true });
    await service.client.debug.location.evict({ location: { directory: tree.directory } });
    const gone = await read();
    expect(gone).toMatchObject({ running: false, forms: [], permissions: [] });
    expect(gone).not.toHaveProperty("inputUnavailable");

    await mkdir(tree.directory, { recursive: true });
    expect(await read()).not.toHaveProperty("inputUnavailable");
  } finally {
    await shared.release(service);
  }
}, 60_000);
