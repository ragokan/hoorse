// The computers' status command (docs/trustme.md#agent-computers): what is on, what runs and what it holds. smolvm is
// a small fake that lists two machines.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computersStatus, formatStatus, pullComputerImage } from "./computers";
import { fakeSmolvm } from "./test/fakes/smolvm";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function host() {
  const root = mkdtempSync(join(tmpdir(), "trustme-computers-"));
  roots.push(root);
  const smolvm = join(root, "fake-smolvm");
  // The running machine's process is this test, so its memory can be read.
  const machines = [
    { name: "tm-alpha", state: "running", pid: process.pid, cpus: 2, memory_mib: 768 },
    { name: "tm-beta", state: "stopped", cpus: 2, memory_mib: 768 },
    { name: "research", state: "running", pid: process.pid },
  ];
  writeFileSync(smolvm, `#!/bin/sh\necho '${JSON.stringify(machines)}'\n`);
  chmodSync(smolvm, 0o755);
  mkdirSync(join(root, "computers", "busy", "tm-alpha"), { recursive: true });
  writeFileSync(join(root, "computers", "busy", "tm-alpha", ".last"), "");
  writeFileSync(join(root, "computers", "busy", "tm-alpha", String(process.pid)), "");
  mkdirSync(join(root, "daemon"));
  writeFileSync(
    join(root, "daemon", "computers.log"),
    "2026-12-17T10:00:00.000Z tm-alpha: started in 900 ms\n",
  );
  return { root, smolvm };
}

test("the status names the budget, each agent's computer, its memory on the host and the log", async () => {
  const { root, smolvm } = host();
  writeFileSync(join(root, "computers.json"), JSON.stringify({ enabled: true, smolvm }));
  const status = await computersStatus(root);
  expect(status).toMatchObject({
    on: true,
    budget: { maxRunning: 3, memoryMiB: 768, cpus: 2, idleMinutes: 10, network: "internet" },
    running: 1,
    log: ["2026-12-17T10:00:00.000Z tm-alpha: started in 900 ms"],
  });
  expect(status.computers.map(({ agent, state, busy }) => ({ agent, state, busy }))).toEqual([
    { agent: "alpha", state: "running", busy: true },
    { agent: "beta", state: "stopped", busy: false },
  ]);
  expect(status.computers[0]!.hostMiB).toBeGreaterThan(0);
  expect(status.hostMiB).toBe(status.computers[0]!.hostMiB!);
  expect(formatStatus(status)).toContain(
    "Computers on: at most 3 at once, 768 MiB and 2 CPUs each",
  );
});

test("with the kill switch on, the status says why and still lists what runs", async () => {
  const { root, smolvm } = host();
  writeFileSync(join(root, "computers.json"), JSON.stringify({ enabled: false, smolvm }));
  const status = await computersStatus(root);
  expect(status).toMatchObject({ on: false, reason: "turned off in computers.json", running: 1 });
  expect(formatStatus(status)).toStartWith(
    "Computers off (turned off in computers.json): every agent's shell is denied.",
  );
  rmSync(join(root, "computers.json"));
  expect(await computersStatus(root)).toMatchObject({
    on: false,
    reason: "no computers.json",
    computers: [],
  });
});

test("the image pull runs a throwaway machine of the computers' own size in their state folder", async () => {
  const { root } = host();
  const smolvm = fakeSmolvm(root);
  writeFileSync(
    join(root, "computers.json"),
    JSON.stringify({ enabled: true, smolvm: smolvm.path, storageGiB: 6 }),
  );
  const planned = await pullComputerImage(root, true);
  expect(planned).toEqual({
    ok: true,
    line: `would pull alpine:3.22 for 6 GiB computers into ${join(root, "computers")}`,
  });
  expect(smolvm.calls()).toEqual([]);

  const pulled = await pullComputerImage(root);
  expect(pulled.ok).toBe(true);
  expect(pulled.line).toStartWith("pulled alpine:3.22 for 6 GiB computers in ");
  const state = join(root, "computers");
  // The size machine create gives each computer: smolvm prepares the image once per disk size.
  expect(smolvm.calls()).toEqual([
    `machine run --image alpine:3.22 --cpus 2 --mem 768 --storage 6 --overlay 4 -- true | ${state} | ${join(state, "home")}`,
  ]);
});

test("the image pull says why it pulls nothing, and a failed pull only warns", async () => {
  const { root } = host();
  expect(await pullComputerImage(root)).toEqual({
    ok: true,
    line: "computers off (no computers.json): no image to pull",
  });
  const smolvm = fakeSmolvm(root, "registry unreachable");
  writeFileSync(
    join(root, "computers.json"),
    JSON.stringify({ enabled: false, smolvm: smolvm.path }),
  );
  expect((await pullComputerImage(root)).line).toBe(
    "computers off (turned off in computers.json): no image to pull",
  );
  expect(smolvm.calls()).toEqual([]);

  writeFileSync(
    join(root, "computers.json"),
    JSON.stringify({ enabled: true, smolvm: smolvm.path }),
  );
  const failed = await pullComputerImage(root);
  expect(failed.ok).toBe(false);
  expect(failed.line).toStartWith(
    "warning: alpine:3.22 for 8 GiB computers not pulled, the first new computer waits for it: smolvm machine run: registry unreachable",
  );
});
