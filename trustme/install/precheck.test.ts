// The pre-check before a Trustme restart: the instance's turns, permissions and forms, and the daemon's calls in flight
// (trustme/daemon/busy.ts). The instance is a small fake that answers the three counts.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { idle, precheck } from "./precheck";

const roots: string[] = [];
const servers: { stop(): void }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A Trustme root whose instance reports these running turns, permission requests and forms. */
async function host(
  counts: { active?: unknown[]; permissions?: unknown[]; forms?: unknown[] } = {},
) {
  const answers: Record<string, unknown[]> = {
    "/api/session/active": counts.active ?? [],
    "/api/permission/request": counts.permissions ?? [],
    "/api/form": counts.forms ?? [],
  };
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      if (request.headers.get("authorization") !== `Basic ${btoa("opencode:pw")}`)
        return new Response(null, { status: 401 });
      const answer = answers[new URL(request.url).pathname];
      return answer ? Response.json({ data: answer }) : new Response(null, { status: 404 });
    },
  });
  servers.push(server);
  const root = await mkdtemp(join(tmpdir(), "trustme-precheck-"));
  roots.push(root);
  await mkdir(join(root, "opencode", "state", "opencode"), { recursive: true });
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    join(root, "opencode", "state", "opencode", "service.json"),
    JSON.stringify({ url: `http://127.0.0.1:${server.port}`, password: "pw", pid: 4242 }),
  );
  return root;
}

const busy = (root: string, pid: number, methods: string[]) =>
  writeFile(
    join(root, "daemon", "busy.json"),
    JSON.stringify({ pid, calls: methods.map((method) => ({ method, since: 1 })) }),
  );

test("idle when nothing runs; a running turn or a pending form is not", async () => {
  const root = await host();
  const quiet = await precheck({ root, waitMs: 0 });
  expect(quiet).toEqual({ pid: 4242, active: 0, permissions: 0, forms: 0, daemon: 0 });
  expect(idle(quiet)).toBe(true);
  const turn = await precheck({ root: await host({ active: [{ id: "ses_a" }] }), waitMs: 0 });
  expect(turn).toMatchObject({ active: 1, daemon: 0 });
  expect(idle(turn)).toBe(false);
  expect(idle(await precheck({ root: await host({ forms: [{ id: "frm_a" }] }), waitMs: 0 }))).toBe(
    false,
  );
});

test("a daemon call in flight (a delete, an edit) is not idle, and the pre-check waits for it to end", async () => {
  const root = await host();
  await busy(root, process.pid, ["trustme.agent.delete"]);
  const running = await precheck({ root, waitMs: 300 });
  expect(running).toMatchObject({ active: 0, permissions: 0, forms: 0, daemon: 1 });
  expect(idle(running)).toBe(false);
  // The call ends while the pre-check waits: it reports idle after the call, not before.
  const started = Date.now();
  setTimeout(() => void rm(join(root, "daemon", "busy.json"), { force: true }), 400);
  const after = await precheck({ root, waitMs: 5_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(350);
  expect(after).toMatchObject({ daemon: 0 });
  expect(idle(after)).toBe(true);
});

test("a busy file left by a daemon that died counts no call", async () => {
  const root = await host();
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  await busy(root, gone.pid, ["trustme.cards.edit"]);
  expect(await precheck({ root, waitMs: 0 })).toMatchObject({ daemon: 0 });
});
