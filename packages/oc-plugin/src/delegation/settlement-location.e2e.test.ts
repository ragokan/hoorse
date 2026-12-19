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
 * Native answers `LocationNotFoundError` to the pending reads of a session whose own Location is
 * gone: a removed worktree, once nothing keeps the Location alive. Settlement reads those for every
 * member of the tree, so if that error failed settlement, one vanished worktree would permanently
 * hold its ancestors' notification proofs. Only notification settlement may retire a completed
 * descendant with fresh idle work/recovery/inbox proof. A missing root and status/wait remain
 * conservative.
 */
const done = { settlement: "subtree-v1", running: false, settled: true };
const unknown = { settlement: "subtree-v1", running: false, settled: false };

test("notification proof retires an idle completed missing child but not its missing root", async () => {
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
    expect(await asked(child.id)).toEqual(unknown);

    // Nothing is remembered: the Location is readable again, and the tree settles again.
    await mkdir(tree.directory, { recursive: true });
    expect(await asked(parent.id)).toEqual(done);
    await service.client.session.remove({ sessionID: parent.id });
    expect(await asked(parent.id)).toEqual({ ...unknown, reason: "session_missing" });
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a local status read of a worktree child that lost its Location says its input is unavailable", async () => {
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
    // The empty lists are placeholders, never an authoritative "nothing pending".
    expect(await read()).toMatchObject({
      running: false,
      forms: [],
      permissions: [],
      inputUnavailable: "location_missing",
    });

    await mkdir(tree.directory, { recursive: true });
    expect(await read()).not.toHaveProperty("inputUnavailable");
  } finally {
    await shared.release(service);
  }
}, 60_000);
