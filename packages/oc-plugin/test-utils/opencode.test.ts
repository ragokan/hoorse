import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startOpenCode, signalGroup } from "./opencode";
import { waitFor } from "./bun";
import { installTestOpenCode, testOpenCodeVersion } from "./opencode-binary";

test("plain startup rebinds after another process takes its released reservation", async () => {
  const root = await mkdtemp(join(tmpdir(), "plain-bind-race-"));
  const binary = (await installTestOpenCode()).binary;
  const wrapper = join(root, "opencode");
  const attempts = join(root, "attempts");
  await writeFile(
    wrapper,
    `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
let occupied;
if (args[0] === "serve") {
  let count = 0;
  try { count = Number(readFileSync(${JSON.stringify(attempts)}, "utf8")); } catch {}
  writeFileSync(${JSON.stringify(attempts)}, String(++count));
  if (count === 1) occupied = Bun.serve({
    hostname: "127.0.0.1", port: Number(args[args.indexOf("--port") + 1]),
    fetch: () => new Response("unrelated private listener"),
  });
}
const result = Bun.spawnSync([${JSON.stringify(binary)}, ...args], {
  stdout: "inherit", stderr: "inherit", stdin: "inherit",
});
await occupied?.stop(true);
process.exit(result.exitCode);
`,
    { mode: 0o700 },
  );
  try {
    const service = await startOpenCode({ binary: wrapper, plain: {} });
    try {
      expect((await service.client.server.info()).version).toBe(testOpenCodeVersion());
      expect(await Bun.file(attempts).text()).toBe("2");
    } finally {
      await service.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.each(["bind", "unrelated"] as const)(
  "plain startup bounds %s failures without retrying unrelated errors",
  async (kind) => {
    const root = await mkdtemp(join(tmpdir(), "plain-startup-failure-"));
    const wrapper = join(root, "opencode");
    const attempts = join(root, "attempts");
    await writeFile(
      wrapper,
      `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(${JSON.stringify(`opencode v${testOpenCodeVersion()}`)});
  process.exit(0);
}
appendFileSync(${JSON.stringify(attempts)}, "attempt\\n");
const port = args[args.indexOf("--port") + 1];
console.error(${JSON.stringify(kind)} === "bind"
  ? "ServeError: Failed to start server. Is port " + port + " in use?"
  : "unrelated startup failure");
process.exit(1);
`,
      { mode: 0o700 },
    );
    try {
      await expect(startOpenCode({ binary: wrapper, plain: {} })).rejects.toThrow(
        kind === "bind" ? "Failed to start server" : "unrelated startup failure",
      );
      expect(await Bun.file(attempts).text()).toBe("attempt\n".repeat(kind === "bind" ? 3 : 1));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

for (const mode of ["stdio", "managed", "plain"] as const)
  test(`private ${mode} service exits after runner SIGKILL`, async () => {
    await using cleanup = new AsyncDisposableStack();
    const module = fileURLToPath(new URL("./opencode.ts", import.meta.url));
    const options: Parameters<typeof startOpenCode>[0] = {};
    if (mode === "managed") options.managed = true;
    if (mode === "plain") options.plain = {};
    const worker = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import {startOpenCode} from ${JSON.stringify(module)}; const service=await startOpenCode(${JSON.stringify(options)}); process.stdout.write(JSON.stringify({pid:service.pid,root:service.root})+'\\n'); setInterval(()=>{},1000);`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    cleanup.defer(async () => {
      worker.kill("SIGKILL");
      await worker.exited;
    });
    const first = await worker.stdout.getReader().read();
    const record = JSON.parse(new TextDecoder().decode(first.value)) as {
      pid: number;
      root: string;
    };
    expect(Number.isSafeInteger(record.pid) && record.pid > 1).toBe(true);
    cleanup.defer(async () => {
      signalGroup(record.pid, "SIGKILL");
      await rm(record.root, { recursive: true, force: true });
    });
    expect(() => process.kill(record.pid, 0)).not.toThrow();
    worker.kill("SIGKILL");
    await worker.exited;
    await waitFor(() => expect(() => process.kill(record.pid, 0)).toThrow(), { timeout: 5000 });
  }, 30_000);

test("explicit stop remains idempotent and reaps native children before removing their private root", async () => {
  const service = await startOpenCode({ managed: true });
  expect((await service.client.server.info()).pid).toBe(service.pid);
  await service.stop();
  await service.stop();
  expect(() => process.kill(service.pid, 0)).toThrow();
  expect(await Bun.file(service.root + "/config/opencode/service.json").exists()).toBe(false);
}, 30_000);

// The harness's console.error lines still reach the test output: spyOn calls through.
const printedBy = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => call.join(" ")).join("\n");

test("a managed service that exits before stop() prints the tail of its own log", async () => {
  const service = await startOpenCode({ managed: true });
  const spy = spyOn(console, "error");
  try {
    // Another writer of the registration: OpenCode stops the service it registered about 5 s later.
    await writeFile(
      join(service.root, "state/opencode/service.json"),
      JSON.stringify({
        url: service.url,
        pid: service.pid,
        password: service.password,
        version: "x",
      }),
      { mode: 0o600 },
    );
    await waitFor(() => expect(printedBy(spy)).toContain("registration replaced; shutting down"), {
      timeout: 20_000,
    });
    expect(printedBy(spy)).toContain(`OpenCode service ${service.pid} exited before stop()`);
    expect(printedBy(spy)).not.toContain(service.password);
  } finally {
    spy.mockRestore();
    await service.stop();
  }
}, 60_000);

test("a managed service that is stopped says nothing about its log", async () => {
  const spy = spyOn(console, "error");
  try {
    const service = await startOpenCode({ managed: true });
    await service.stop();
    await Bun.sleep(300);
    expect(printedBy(spy)).not.toContain("exited before stop()");
  } finally {
    spy.mockRestore();
  }
}, 30_000);
