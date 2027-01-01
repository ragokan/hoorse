// Nothing outlives a runner that dies: services, their replacements and the bridge's helper processes.
import { expect, test, vi } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { waitFor } from "./bun.js";
import { signalGroup } from "./opencode-process.js";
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
import { alive, fixturePID } from "./opencode-fixture-pids.js";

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
  const accelerated = new Proxy(nativeTimeout, {
    apply(target, self, args: unknown[]) {
      const [handler, delay, ...rest] = args;
      if (delay !== 20_000 || typeof handler !== "function")
        return Reflect.apply(target, self, args);
      const expire = () => {
        expired = true;
        handler(...rest);
      };
      return Reflect.apply(target, self, [expire, 0]);
    },
  });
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
