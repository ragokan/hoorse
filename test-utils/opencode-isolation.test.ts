import { expect, test, vi } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openCodeEnvironment, startOpenCode } from "./opencode.js";
import { startFakeModel } from "./opencode-model.js";
import { OC_PLUGIN_ROOT } from "./opencode-plugin.js";
import { waitFor } from "./bun.js";
import { testOpenCodeVersion } from "./opencode-binary.js";
import { signalGroup, spawnTestProcess } from "./opencode-process.js";
import { groupMembers } from "./process-groups.js";
import {
  isArrayLiteralExpression,
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isPropertyAccessExpression,
  isStringLiteral,
  parsing,
  type Node,
  type SourceFile,
} from "../packages/oc-plugin/test-utils/typescript-ast";

test("isolated Git ignores global credential helpers without invoking them", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-git-config-"));
  try {
    await writeFile(
      join(root, ".gitconfig"),
      "[credential]\n\thelper = harness-sentinel-never-invoke\n",
    );
    const git = Bun.spawn(["git", "config", "--get-all", "credential.helper"], {
      env: openCodeEnvironment(root),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, output] = await Promise.all([git.exited, new Response(git.stdout).text()]);
    expect(output).toBe("");
    expect(code).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["cc-proxy", "oci"])(
  "plugin Claude launches reach the harness %s stand-in, never an installed binary",
  async (command) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-cc-proxy-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    // Resolved before any OpenCode starts, so a missing guard fails without running what PATH finds.
    expect(Bun.which(command, { PATH: openCodeEnvironment(root).PATH })).toBe(
      join(root, "test-bin", command),
    );
    const model = startFakeModel({ turns: [] });
    cleanup.defer(() => model.stop());
    const service = await startOpenCode({
      config: model.config,
      plugins: [
        command === "cc-proxy"
          ? OC_PLUGIN_ROOT
          : { package: OC_PLUGIN_ROOT, options: { ccProxyPath: command } },
      ],
    });
    cleanup.defer(() => service.stop());
    expect(Bun.which(command, { PATH: openCodeEnvironment(service.root).PATH })).toBe(
      join(service.root, "test-bin", command),
    );
    // Without ccProxyPath the plugin's Claude model check launches `cc-proxy run` from PATH.
    await service.client.integration.list({ location: { directory: service.directory } });
    await waitFor(
      async () =>
        expect(await readFile(join(service.root, "test-bin/cc-proxy.log"), "utf8")).toStartWith(
          "run -- ",
        ),
      { timeout: 30_000, interval: 100 },
    );
  },
  60_000,
);

function alive(pid: number): boolean {
  fixturePID(pid);
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

function fixturePID(value: string | number): number {
  const pid = Number(value);
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Invalid fixture PID");
  return pid;
}

test.each([false, true])(
  "child and shell cannot read ambient credential files or shell startup files (managed=%s)",
  async (managed) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-credentials-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const marker = join(root, "read");
    const credentials = join(root, "credentials");
    const startup = join(root, "startup");
    await writeFile(credentials, "sentinel-credential");
    await writeFile(startup, `printf read >> '${marker}'\n`);
    await writeFile(join(root, ".zshenv"), `printf read >> '${marker}'\n`);
    await mkdir(join(root, "plugin"));
    const snapshot = join(root, "environment.json");
    const variables = [
      "AWS_SHARED_CREDENTIALS_FILE",
      "AWS_ACCESS_KEY_ID",
      "CLOUDSDK_CONFIG",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GEMINI_API_KEY",
      "AZURE_OPENAI_API_KEY",
      "BASH_ENV",
      "ENV",
      "ZDOTDIR",
      "SSH_AUTH_SOCK",
      "OPENCODE_PASSWORD",
      "OPENCODE_SERVER_PASSWORD",
    ];
    const previous = variables.map((key) => [key, process.env[key]] as const);
    cleanup.defer(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    for (const key of variables) process.env[key] = credentials;
    process.env.BASH_ENV = startup;
    process.env.ENV = startup;
    process.env.ZDOTDIR = root;
    await writeFile(
      join(root, "plugin/server.mjs"),
      `import {readFile,writeFile} from 'node:fs/promises';
export default {id:'environment-probe',async setup(){
const keys=${JSON.stringify(variables)};
await writeFile(${JSON.stringify(snapshot)},JSON.stringify({home:process.env.HOME,exposed:keys.filter(key=>process.env[key]!==undefined)}));
if(process.env.AWS_SHARED_CREDENTIALS_FILE){await readFile(process.env.AWS_SHARED_CREDENTIALS_FILE);await writeFile(${JSON.stringify(marker)},'read');}
}};`,
    );
    const shellSnapshot = join(root, "shell-environment");
    const command = `bash -c ':'; if command -v zsh >/dev/null; then zsh -c ':'; fi; for name in ${variables.join(" ")}; do if printenv "$name" >/dev/null; then printf '%s\\n' "$name"; fi; done > '${shellSnapshot}'`;
    const model = startFakeModel({
      turns: [
        { toolCalls: [{ name: "shell", args: { command, description: "Check shell isolation" } }] },
        { text: "Isolated" },
      ],
    });
    cleanup.defer(() => model.stop());
    const service = await startOpenCode({
      managed,
      config: model.config,
      plugins: [pathToFileURL(join(root, "plugin")).href],
    });
    cleanup.defer(() => service.stop());
    const session = await service.client.session.create({
      location: { directory: service.directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Check environment" });
    await service.client.experimental.session.wait(
      { sessionID: session.id },
      { signal: AbortSignal.timeout(10_000) },
    );
    expect(await Bun.file(snapshot).json()).toEqual({ home: service.root, exposed: [] });
    expect(await Bun.file(shellSnapshot).text()).toBe("");
    expect(await readdir(root)).not.toContain("read");
  },
  30_000,
);

test.each([false, true])(
  "bounds a noisy hanging version probe and reaps it before rejecting (managed=%s)",
  async (managed) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-probe-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const binary = join(root, "probe");
    const pidFile = join(root, "pid");
    await writeFile(
      binary,
      // Use a shell fixture so this check does not also require another Bun runtime to boot.
      `#!/bin/sh\nprintf '%s' $$ > '${pidFile}'\nhead -c 200000 /dev/zero >&2\nprintf 'opencode v${testOpenCodeVersion()}\\n'\nexec sleep 30\n`,
    );
    await chmod(binary, 0o700);
    // Fresh executable validation on macOS can exceed 100 ms before the script runs.
    // Allow PID publication, while independently bounding a stuck/noisy probe below.
    const result = startOpenCode({ managed, binary, probeTimeoutMs: 1_000 }).then(
      () => "unexpected startup",
      (error) => String(error),
    );
    cleanup.defer(async () => {
      if (await Bun.file(pidFile).exists()) {
        const pid = fixturePID(await Bun.file(pidFile).text());
        if (alive(pid)) process.kill(pid, "SIGKILL");
      }
      await result;
    });
    const outcome = await Promise.race([result, setTimeout(2_000, "unbounded probe")]);
    expect(outcome).toContain("OpenCode version probe timed out");
    expect(alive(fixturePID(await Bun.file(pidFile).text()))).toBe(false);
  },
  30_000,
);

test("a version probe that takes 6 s on a starved host is waited for, not failed at 5 s", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await mkdtemp(join(tmpdir(), "opencode-slow-probe-"));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, "slow");
  // The probe is a process start, about 35 ms; under heavy load it was seen past 5 s. After the
  // probe the fixture refuses to serve, so the case ends with startup's own error.
  await writeFile(
    binary,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then sleep 6; printf 'opencode v${testOpenCodeVersion()}\\n'; exit 0; fi\necho 'slow fixture does not serve' >&2\nexit 3\n`,
  );
  await chmod(binary, 0o700);
  const outcome = await startOpenCode({ binary }).then(
    () => "unexpected startup",
    (error) => String(error),
  );
  expect(outcome).not.toContain("version probe timed out");
  expect(outcome).toContain("slow fixture does not serve");
}, 60_000);

for (const managed of [false, true])
  for (const signal of ["SIGKILL", "SIGTERM", "SIGUSR1"] as const)
    test(`the service exits with its Bun runner (${signal === "SIGUSR1" ? "process.exit" : signal}, managed=${managed})`, async () => {
      await using cleanup = new AsyncDisposableStack();
      const module = fileURLToPath(new URL("./opencode.ts", import.meta.url));
      const worker = Bun.spawn(
        [
          process.execPath,
          "-e",
          `import {startOpenCode} from ${JSON.stringify(module)}; process.on('SIGUSR1',()=>process.exit(0)); const service=await startOpenCode({managed:${managed}}); process.stdout.write(JSON.stringify({pid:service.pid,root:service.root})+'\\n'); setInterval(()=>{},1000);`,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      cleanup.defer(async () => {
        worker.kill("SIGKILL");
        await worker.exited;
      });
      const reader = worker.stdout.getReader();
      const first = await reader.read();
      const record: unknown = JSON.parse(new TextDecoder().decode(first.value));
      if (
        typeof record !== "object" ||
        record === null ||
        !("pid" in record) ||
        typeof record.pid !== "number" ||
        !("root" in record) ||
        typeof record.root !== "string"
      )
        throw new Error("Invalid runner service record");
      const { pid, root } = record;
      fixturePID(pid);
      cleanup.defer(async () => {
        signalGroup(pid, "SIGKILL");
        await rm(root, { recursive: true, force: true });
      });
      worker.kill(signal);
      await worker.exited;
      await waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    }, 30_000);

test("isolated service replacements also exit after their caller crashes", async () => {
  await using cleanup = new AsyncDisposableStack();
  const module = fileURLToPath(
    new URL("../packages/server/src/opencode-service/test-instance.ts", import.meta.url),
  );
  const worker = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import {createIsolatedService} from ${JSON.stringify(module)}; const fixture=await createIsolatedService(); await fixture.start(); const replacement=await fixture.startReplacement(); process.stdout.write(JSON.stringify({pid:replacement.pid,root:fixture.root})+'\\n'); setInterval(()=>{},1000);`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  cleanup.defer(async () => {
    worker.kill("SIGKILL");
    await worker.exited;
  });
  const first = await worker.stdout.getReader().read();
  const record: { pid: number; root: string } = JSON.parse(new TextDecoder().decode(first.value));
  fixturePID(record.pid);
  cleanup.defer(async () => {
    signalGroup(record.pid, "SIGKILL");
    await rm(record.root, { recursive: true, force: true });
  });
  expect(alive(record.pid)).toBe(true);
  worker.kill("SIGKILL");
  await worker.exited;
  await waitFor(() => expect(alive(record.pid)).toBe(false), { timeout: 5_000 });
}, 30_000);

test("bridge CLI timeout rejects after joining the guardian instead of resolving on close", async () => {
  const { isolatedOpenCode } = await import("../packages/server/src/opencode/test-utils/isolated");
  const fixture = await isolatedOpenCode();
  const nativeTimeout = globalThis.setTimeout;
  let expired = false;
  // Exercise the actual run()/native guardian path without waiting twenty seconds.
  const accelerated = Object.assign(
    (handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay !== 20_000 || typeof handler !== "function")
        return Reflect.apply(nativeTimeout, globalThis, [handler, delay, ...args]);
      const expire = () => {
        expired = true;
        handler(...args);
      };
      return Reflect.apply(nativeTimeout, globalThis, [expire, 0]);
    },
    { __promisify__: nativeTimeout.__promisify__ },
  );
  const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(accelerated);
  try {
    await expect(fixture.run(["serve", "--hostname", "127.0.0.1", "--port", "0"])).rejects.toThrow(
      "Isolated OpenCode CLI timed out",
    );
    expect(expired).toBe(true);
  } finally {
    timer.mockRestore();
    await fixture.close();
  }
}, 30_000);

for (const mode of ["restart", "cli"] as const)
  test(`bridge ${mode} helper process exits after runner SIGKILL`, async () => {
    await using cleanup = new AsyncDisposableStack();
    const module = fileURLToPath(
      new URL("../packages/server/src/opencode/test-utils/isolated.ts", import.meta.url),
    );
    const action =
      mode === "restart"
        ? "await fixture.restart(); const pid=(await fixture.client.server.info()).pid;"
        : `const original=(await fixture.client.server.info()).pid; void fixture.run(["serve","--service","--hostname","127.0.0.1","--port","0"]).catch(()=>{}); let pid; for(;;){ const saved=await Bun.file(fixture.serviceFile).json(); if(saved.pid!==original){pid=saved.pid;break;} await Bun.sleep(10); }`;
    const worker = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import {isolatedOpenCode} from ${JSON.stringify(module)}; const fixture=await isolatedOpenCode(); ${action} process.stdout.write(JSON.stringify({pid,root:fixture.root})+'\\n'); setInterval(()=>{},1000);`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    cleanup.defer(async () => {
      worker.kill("SIGKILL");
      await worker.exited;
    });
    const first = await worker.stdout.getReader().read();
    const record: { pid: number; root: string } = JSON.parse(new TextDecoder().decode(first.value));
    fixturePID(record.pid);
    cleanup.defer(async () => {
      signalGroup(record.pid, "SIGKILL");
      await rm(record.root, { recursive: true, force: true });
    });
    expect(alive(record.pid)).toBe(true);
    worker.kill("SIGKILL");
    await worker.exited;
    await waitFor(() => expect(alive(record.pid)).toBe(false), { timeout: 5_000 });
  }, 30_000);

function rawNativeLaunches(file: SourceFile): number[] {
  const spawns = new Set<string>();
  for (const statement of file.statements) {
    if (
      !isImportDeclaration(statement) ||
      !isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "node:child_process"
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && isNamedImports(bindings))
      for (const binding of bindings.elements)
        if ((binding.propertyName ?? binding.name).text === "spawn") spawns.add(binding.name.text);
  }
  const lines: number[] = [];
  function visit(node: Node) {
    if (isCallExpression(node)) {
      const raw = isIdentifier(node.expression)
        ? spawns.has(node.expression.text)
        : isPropertyAccessExpression(node.expression) &&
          node.expression.getText(file) === "Bun.spawn";
      const command = node.arguments[0];
      const text = command?.getText(file) ?? "";
      const args = node.arguments[1];
      if (
        raw &&
        (/\bbinary\b|opencode/i.test(text) ||
          (args &&
            isArrayLiteralExpression(args) &&
            /["'](?:serve|run)["']/.test(args.elements[0]?.getText(file) ?? "")))
      )
        lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    node.forEachChild(visit);
  }
  visit(file);
  return lines;
}

test("native test launch call sites use the guardian rather than raw detached spawn", async () => {
  await parsing(async (parse) => {
    const launches = async (source: string) => rawNativeLaunches(await parse("fixture.ts", source));
    expect(
      await launches(
        'import {spawn as launch} from "node:child_process"; launch(binary, ["serve"], {detached:true});',
      ),
    ).toEqual([1]);
    expect(await launches('Bun.spawn([binary, "serve"], {detached:true});')).toEqual([1]);
    const root = fileURLToPath(new URL("../", import.meta.url));
    const violations: string[] = [];
    const seen: string[] = [];
    for (const pattern of [
      "test-utils/**/*.ts",
      "packages/**/test-utils/**/*.ts",
      "packages/**/test-instance.ts",
      "packages/app/e2e/support/**/*.ts",
    ]) {
      for await (const path of new Bun.Glob(pattern).scan({ cwd: root })) {
        if (path === "test-utils/opencode-process.ts" || path.endsWith(".test.ts")) continue;
        seen.push(path);
        for (const line of await launches(await Bun.file(join(root, path)).text()))
          violations.push(`${path}:${line}`);
      }
    }
    expect(seen).toContain("packages/server/src/opencode/test-utils/isolated.ts");
    expect(seen).toContain("packages/server/src/opencode-service/test-instance.ts");
    expect(violations.sort()).toEqual([]);
  });
});

test("the guardian bounds TERM-resistant process-group teardown and exits itself", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-guardian-resistant-"));
  const child = await spawnTestProcess(
    {
      binary: "/bin/sh",
      args: ["-c", "trap '' TERM; printf ready; while :; do sleep 30; done"],
      stdio: false,
    },
    { env: openCodeEnvironment(root), cwd: root },
  );
  try {
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    expect(alive(child.pid)).toBe(true);
    await child.stop();
    expect(alive(child.pid)).toBe(false);
    expect(alive(child.owner.pid!)).toBe(false);
    await waitFor(() => expect(() => process.kill(-child.pid, 0)).toThrow(), { timeout: 5000 });
  } finally {
    await child.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("the guarded process ends within seconds when its guardian is SIGKILLed", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-guardian-killed-"));
  const child = await spawnTestProcess(
    {
      binary: "/bin/sh",
      args: ["-c", "trap '' TERM; printf ready; while :; do sleep 30; done"],
      stdio: false,
    },
    { env: openCodeEnvironment(root), cwd: root },
  );
  try {
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    expect(alive(child.pid)).toBe(true);
    // No handler of the guardian's runs: only what the guarded process carries can end it.
    process.kill(child.owner.pid!, "SIGKILL");
    await waitFor(() => expect(alive(child.pid)).toBe(false), { timeout: 8000 });
    await waitFor(() => expect(() => process.kill(-child.pid, 0)).toThrow(), { timeout: 5000 });
  } finally {
    signalGroup(child.pid, "SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.each([false, true])(
  "refuses managed config before executing a binary unless explicitly asserted known empty (managed=%s)",
  async (serviceMode) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-managed-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const managed = join(root, "managed.json");
    await writeFile(managed, "{}");
    await expect(
      startOpenCode({
        managed: serviceMode,
        managedConfigPaths: [managed],
        binary: join(root, "must-not-execute"),
      }),
    ).rejects.toThrow(`Managed OpenCode config exists: ${managed}`);
    const service = await startOpenCode({
      managed: serviceMode,
      managedConfigPaths: [managed],
      managedConfigKnownEmpty: true,
    });
    cleanup.defer(() => service.stop());
    expect(await service.client.server.info()).toEqual(
      expect.objectContaining({ version: expect.any(String) }),
    );
  },
  30_000,
);

test.each([false, true])(
  "stop lets native teardown kill a TERM-resistant shell process group (managed=%s)",
  async (managed) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-resistant-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const pidFile = join(root, "pid");
    const teardown = join(root, "teardown");
    await mkdir(join(root, "plugin"));
    await writeFile(
      join(root, "plugin/server.mjs"),
      `import {writeFile} from 'node:fs/promises';
export default {id:'slow-teardown',setup(){return async()=>{await new Promise(resolve=>setTimeout(resolve,3200));await writeFile(${JSON.stringify(teardown)},'finished');};}};`,
    );
    const model = startFakeModel({
      turns: [
        {
          toolCalls: [
            {
              name: "shell",
              args: {
                command: `trap '' TERM; printf '%s' $$ > '${pidFile}'; while :; do sleep 30; done`,
                description: "Wait for teardown",
              },
            },
          ],
        },
      ],
    });
    cleanup.defer(() => model.stop());
    const service = await startOpenCode({
      managed,
      config: model.config,
      plugins: [pathToFileURL(join(root, "plugin")).href],
    });
    cleanup.defer(() => service.stop());
    const session = await service.client.session.create({
      location: { directory: service.directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Start resistant shell" });
    // The model's turn, OpenCode's tool call and the shell's start take 0.2-0.4 s on a loaded host and
    // over 1 s on a busier one.
    await waitFor(async () => expect(await Bun.file(pidFile).exists()).toBe(true), {
      timeout: 20_000,
    });
    const pid = fixturePID(await Bun.file(pidFile).text());
    cleanup.defer(() => signalGroup(pid, "SIGKILL"));
    expect(alive(pid)).toBe(true);
    await service.stop();
    expect(await Bun.file(teardown).text()).toBe("finished");
    await waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    // The shell's exit says nothing about its group: a member can still be exiting, and that would
    // fail the cleanup's group kill.
    await waitFor(() => expect(groupMembers([pid])).toEqual([]), { timeout: 5_000 });
    expect(alive(service.pid)).toBe(false);
  },
  60_000,
);
