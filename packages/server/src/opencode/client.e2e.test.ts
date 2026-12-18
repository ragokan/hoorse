import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCode, type OpenCodeEvent } from "@opencode/client";
import { createHostClient } from "@hoorse/client/node";
import { foldWorktreeProjects, linkedWorktree } from "@hoorse/client/opencode/project-worktrees";
import type { DaemonClient } from "@hoorse/client/internal/daemon-client";
import { waitFor } from "../../../../test-utils/bun.js";
import { testOpenCodeVersion } from "../../../../test-utils/opencode-binary.js";
import {
  OpenCodeCallError,
  type OpenCodeTunnel,
  type OpenCodeStreamFrame,
} from "@hoorse/client/opencode/tunnel";
import { isolatedOpenCode } from "./test-utils/isolated.js";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import { tunnelFetch } from "../server/test-utils/tunnel-fetch.js";

// OpenCode's own SDK client on the Hoorse tunnel: a booted daemon, the tested OpenCode with
// the scripted model, and the app's client SDK over the daemon WebSocket.
let service: Awaited<ReturnType<typeof isolatedOpenCode>>;
let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>>;
let client: DaemonClient;
let tunnel: OpenCodeTunnel;

beforeAll(async () => {
  service = await isolatedOpenCode();
  daemon = await createTestHoorseDaemon({ opencodeBridge: { serviceFile: service.serviceFile } });
  client = createHostClient(`127.0.0.1:${daemon.port}`, {
    clientId: randomUUID(),
    reconnect: { enabled: false },
  });
  await client.connect();
  tunnel = client.opencode;
}, 60_000);
afterAll(async () => {
  tunnel?.dispose();
  await client?.close();
  await daemon?.close();
  await service?.close();
});

function eventsOf(frames: OpenCodeStreamFrame[]): OpenCodeEvent[] {
  return frames.flatMap((frame) =>
    frame.type === "event" ? [frame.event as unknown as OpenCodeEvent] : [],
  );
}
function sessionOf(event: OpenCodeEvent): string | undefined {
  const data = event.data as { sessionID?: unknown };
  return typeof data.sessionID === "string" ? data.sessionID : undefined;
}

test("OpenCode's SDK client runs on the tunnel: reads, writes and refusals", async () => {
  const sdk = OpenCode.make({ baseUrl: "http://opencode.tunnel", fetch: tunnelFetch(tunnel) });
  expect((await sdk.server.info()).version).toBe(testOpenCodeVersion());
  const created = await sdk.session.create({
    title: "through the tunnel",
    location: { directory: service.directory },
  });
  expect((await sdk.session.get({ sessionID: created.id })).title).toBe("through the tunnel");
  const listed = await sdk.session.list({ order: "desc", limit: 50 });
  expect(listed.data.map((session) => session.id)).toContain(created.id);
  // A native HTTP error keeps its declared type through the tunnel.
  const missing = await sdk.session
    .get({ sessionID: "ses_00000000000000000000000000" })
    .catch((error: unknown) => error);
  expect(missing).toMatchObject({ _tag: expect.stringMatching(/NotFound|InvalidRequest/) });
  // A refused route never reaches OpenCode; the SDK's transport error carries the refusal.
  const refused = await sdk.agent.list().catch((error: unknown) => error);
  const cause = (refused as { cause?: unknown }).cause;
  expect(cause).toBeInstanceOf(OpenCodeCallError);
  expect(cause).toMatchObject({ code: "not_allowed" });
}, 30_000);

test("tiered listeners share one subscription and see a prompt by their demand", async () => {
  const sdk = OpenCode.make({ baseUrl: "http://opencode.tunnel", fetch: tunnelFetch(tunnel) });
  const sidebar: OpenCodeStreamFrame[] = [];
  const screen: OpenCodeStreamFrame[] = [];
  const discovery = tunnel.events({ discovery: true }, (frame) => sidebar.push(frame));
  await waitFor(() => expect(sidebar.at(-1)?.type).toBe("reset"));
  const session = await sdk.session.create({
    title: "watched",
    location: { directory: service.directory },
  });
  await waitFor(() =>
    expect(
      eventsOf(sidebar).some(
        (event) => event.type === "session.created" && sessionOf(event) === session.id,
      ),
    ).toBe(true),
  );
  const viewer = tunnel.events({ discovery: true, sessions: [session.id] }, (frame) =>
    screen.push(frame),
  );
  // The union changed: both listeners start the new epoch.
  await waitFor(() => expect(screen.at(-1)?.type).toBe("reset"));
  expect(sidebar.at(-1)).toEqual(screen.at(-1)!);
  expect(tunnel.getState().events.status).toBe("live");
  // The daemon requires a client-generated message ID, so a retried prompt is idempotent.
  await sdk.session.prompt({
    sessionID: session.id,
    id: `msg_${Date.now().toString(16).padStart(12, "0")}${randomUUID().replaceAll("-", "")}`,
    text: "Reply with the fixture text",
  });
  const finished = (frames: OpenCodeStreamFrame[]) =>
    eventsOf(frames).some(
      (event) => event.type === "session.execution.succeeded" && sessionOf(event) === session.id,
    );
  await waitFor(() => expect(finished(screen)).toBe(true), { timeout: 20_000 });
  await waitFor(() => expect(finished(sidebar)).toBe(true), { timeout: 20_000 });
  // One subscription carries the union, so content events reach every listener; each
  // listener filters what it renders. The daemon still never sends unselected sessions.
  expect(eventsOf(screen).some((event) => event.type === "session.text.delta")).toBe(true);
  const messages = await sdk.message.list({ sessionID: session.id });
  expect(JSON.stringify(messages)).toContain("fixture model reply");
  viewer.release();
  discovery.release();
  await waitFor(() => expect(tunnel.getState().events).toEqual({ status: "idle" }));
}, 60_000);

test("the public tunnel reports a synchronous local send refusal as a typed call error", async () => {
  const error = await tunnel
    .call({ method: "GET", path: `/api/${"a".repeat(8192)}` })
    .catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(OpenCodeCallError);
  // The client's own schema refused it before it left; the socket is fine.
  expect(error).toMatchObject({ code: "bad_request" });
  expect((await tunnel.call({ method: "GET", path: "/api/info" })).status).toBe(200);
});

// New session's New worktree and the session menu's Remove worktree, through the tunnel on a temp git repo.
test("a worktree is created, holds a session and is removed through the tunnel", async () => {
  const sdk = OpenCode.make({ baseUrl: "http://opencode.tunnel", fetch: tunnelFetch(tunnel) });
  const repo = await realpath(await mkdtemp(join(tmpdir(), "hoorse-worktree-")));
  try {
    const git = (...args: string[]) => {
      const run = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        {
          cwd: repo,
        },
      );
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    };
    git("init", "-q", "-b", "main");
    await writeFile(join(repo, "README.md"), "hello\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    const location = await sdk.location.get({ location: { directory: repo } });
    const projectID = location.project.id;
    // OpenCode names it; the app's optional name goes through as the folder's name.
    const created = await sdk.worktree.create({ projectID, name: "feature-one" });
    expect(created.directory.endsWith("/feature-one")).toBe(true);
    expect(existsSync(join(created.directory, "README.md"))).toBe(true);
    expect((await sdk.worktree.list({ projectID })).map((row) => row.directory)).toContain(
      created.directory,
    );
    // The daemon refuses a parent folder of the app's choosing: OpenCode's setting owns it.
    const placed = await tunnel
      .call({ method: "POST", path: "/api/worktree", body: { projectID, directory: repo } })
      .catch((error: unknown) => error);
    expect(placed).toMatchObject({ code: "bad_request" });
    const session = await sdk.session.create({ location: { directory: created.directory } });
    expect(session.location.directory).toBe(created.directory);
    // An untracked file makes git refuse; the answer says force is required.
    await writeFile(join(created.directory, "scratch.txt"), "x");
    const dirty = await tunnel.call({
      method: "DELETE",
      path: "/api/worktree",
      body: { projectID, directory: created.directory, force: false },
    });
    expect(dirty.status).toBe(400);
    expect(dirty.body).toMatchObject({
      encoding: "json",
      data: { name: "WorktreeError", data: { forceRequired: true } },
    });
    expect(existsSync(created.directory)).toBe(true);
    await sdk.worktree.remove({ projectID, directory: created.directory, force: true });
    expect(existsSync(created.directory)).toBe(false);
    expect((await sdk.worktree.list({ projectID })).map((row) => row.directory)).not.toContain(
      created.directory,
    );
    // The session stays, its folder gone.
    expect((await sdk.session.get({ sessionID: session.id })).id).toBe(session.id);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}, 60_000);

// The session menu's Remove worktree on real OpenCode: a worktree from worktree.create keeps the repository's project,
// whose `sandboxes` stay empty, so the app's project read (native projects folded with worktree.list) must still
// name the session's folder a linked worktree. The repository sits outside the temp root, which the app hides.
test("a worktree OpenCode creates is found as a linked worktree of its project", async () => {
  const sdk = OpenCode.make({ baseUrl: "http://opencode.tunnel", fetch: tunnelFetch(tunnel) });
  const parent = join(homedir(), ".cache/hoorse/test-repos");
  await Bun.write(join(parent, ".keep"), "");
  const repo = await realpath(await mkdtemp(join(parent, "worktree-row-")));
  try {
    const git = (...args: string[]) => {
      const run = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        {
          cwd: repo,
        },
      );
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    };
    git("init", "-q", "-b", "main");
    await writeFile(join(repo, "README.md"), "hello\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    const projectID = (await sdk.location.get({ location: { directory: repo } })).project.id;
    const created = await sdk.worktree.create({ projectID });
    const session = await sdk.session.create({ location: { directory: created.directory } });
    expect(session.projectID).toBe(projectID);
    const listed = await tunnel.call({ method: "GET", path: "/api/project" });
    const rows = (
      listed.body as {
        data: { id: string; canonical: string; vcs?: string; sandboxes?: string[] }[];
      }
    ).data;
    // What the tester saw: OpenCode records no sandbox for it.
    expect(rows.find((row) => row.id === projectID)?.sandboxes ?? []).not.toContain(
      created.directory,
    );
    const folded = await foldWorktreeProjects(
      rows.map((row) => Object.assign({}, row, { sandboxes: row.sandboxes ?? [] })),
      (id) => sdk.worktree.list({ projectID: id }),
    );
    expect(linkedWorktree(folded, session.location.directory)).toEqual({
      projectID,
      directory: created.directory,
    });
    expect(linkedWorktree(folded, repo)).toBeUndefined();
    await sdk.worktree.remove({ projectID, directory: created.directory, force: true });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}, 60_000);
