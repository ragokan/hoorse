import { afterEach, expect, test } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { literalModuleSpecifiers, parsing } from "../../../test-utils/typescript-ast";
import { chooseLauncher, LAUNCHER_SOURCES, launcherStamp, STAMP_ARGUMENT } from "./launcher-binary";

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "launcher-binary-test-"));
  directories.push(dir);
  return dir;
}

const pluginPin = JSON.parse(readFileSync(join(import.meta.dir, "../../../package.json"), "utf8"))
  .dependencies["cc-proxy"];

/** A plugin tree in miniature: src/accounts/claude holds the launcher's files, and package.json names the cc-proxy pin. */
async function tree(pin = pluginPin) {
  const root = await scratch();
  const claude = join(root, "src/accounts/claude");
  await mkdir(claude, { recursive: true });
  for (const name of LAUNCHER_SOURCES) await cp(join(import.meta.dir, name), join(claude, name));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { "cc-proxy": pin } }),
  );
  return { root, claude };
}

async function executable(file: string, body: string) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

test("the stamp covers exactly the files the launcher imports", async () => {
  const launched = new Set<string>();
  await parsing(async (parse) => {
    const visit = async (name: string) => {
      if (launched.has(name)) return;
      launched.add(name);
      const file = join(import.meta.dir, name);
      for (const fileName of literalModuleSpecifiers(await parse(name, readFileSync(file, "utf8"))))
        if (fileName.startsWith(".")) {
          const target = relative(import.meta.dir, resolve(dirname(file), fileName));
          await visit(`${target}.ts`);
        }
    };
    await visit("launcher.ts");
  });
  expect([...launched].sort()).toEqual([...LAUNCHER_SOURCES].sort());
  // launcher.ts spells the argument out: importing it from here would bring this module's imports into the binary.
  expect(readFileSync(join(import.meta.dir, "launcher.ts"), "utf8")).toContain(
    JSON.stringify(STAMP_ARGUMENT),
  );
});

test("the stamp follows the launcher's files and the cc-proxy pin, and nothing else", async () => {
  const { root, claude } = await tree();
  const first = launcherStamp(claude);
  expect(first).toMatch(/^[0-9a-f]{16}$/);
  expect(launcherStamp(claude)).toBe(first);
  // A copy of this checkout's files answers as this checkout does.
  expect(first).toBe(launcherStamp());
  for (const name of LAUNCHER_SOURCES) {
    const file = join(claude, name);
    const text = await readFile(file, "utf8");
    await writeFile(file, `${text}\n// edited\n`);
    expect(launcherStamp(claude)).not.toBe(first);
    await writeFile(file, text);
    expect(launcherStamp(claude)).toBe(first);
  }
  await writeFile(join(claude, "auto-resume.ts"), "export {};\n");
  expect(launcherStamp(claude)).toBe(first);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { "cc-proxy": "git+https://example.test/cc-proxy.git#bbbb" } }),
  );
  expect(launcherStamp(claude)).not.toBe(first);
});

test("a compiled launcher is chosen only when it answers this checkout's stamp", async () => {
  const { claude } = await tree();
  const home = await scratch();
  const stamp = launcherStamp(claude);
  const options = { directory: claude, env: {}, home, applicationRoots: [] };
  expect(chooseLauncher(options)).toEqual({ reason: "source: no compiled launcher installed" });

  const stale = await executable(join(home, ".local/bin/claude-launcher"), "printf %s stale");
  const refused = chooseLauncher(options);
  expect(refused.binary).toBeUndefined();
  expect(refused.reason).toContain(`${stale} not built from this checkout (${stamp})`);

  const current = await executable(
    join(home, "Applications/Hoorse Beta.app/Contents/MacOS/claude-launcher"),
    `printf %s ${stamp}`,
  );
  // The stale binary comes first on the list and is passed over: it does not end the search.
  const found = chooseLauncher({ ...options, applicationRoots: [join(home, "Applications")] });
  expect(found).toEqual({ binary: current, reason: `binary ${current} (${stamp})` });
});

test("the binary is asked for its stamp with the stamp argument and no inherited environment", async () => {
  const { claude } = await tree();
  const home = await scratch();
  const stamp = launcherStamp(claude);
  const binary = await executable(
    join(home, ".local/bin/claude-launcher"),
    `[ "$1" = ${STAMP_ARGUMENT} ] && [ -z "$OPENCODE_IMPROVED_CC_PROXY_OPTIONS" ] && printf %s ${stamp}`,
  );
  process.env.OPENCODE_IMPROVED_CC_PROXY_OPTIONS = "/inherited";
  try {
    expect(chooseLauncher({ directory: claude, env: {}, home, applicationRoots: [] }).binary).toBe(
      binary,
    );
  } finally {
    delete process.env.OPENCODE_IMPROVED_CC_PROXY_OPTIONS;
  }
});

test("a binary that does not run, or is not executable, is not chosen", async () => {
  const { claude } = await tree();
  const home = await scratch();
  const stamp = launcherStamp(claude);
  await executable(join(home, ".local/bin/claude-launcher"), `printf %s ${stamp}; exit 3`);
  await mkdir(join(home, ".local/bin"), { recursive: true });
  await writeFile(join(home, ".local/bin/claude-launcher-darwin-arm64"), stamp);
  const choice = chooseLauncher({
    directory: claude,
    env: {},
    home,
    applicationRoots: [],
    platform: "darwin",
    arch: "arm64",
  });
  expect(choice.binary).toBeUndefined();
  expect(choice.reason).toStartWith("source: ");
});

test("HOORSE_CLAUDE_LAUNCHER_BINARY is authoritative, and a missing file means source", async () => {
  const { claude } = await tree();
  const home = await scratch();
  const stamp = launcherStamp(claude);
  await executable(join(home, ".local/bin/claude-launcher"), `printf %s ${stamp}`);
  const named = await executable(join(home, "named/claude-launcher"), `printf %s ${stamp}`);
  const options = { directory: claude, home, applicationRoots: [] };
  expect(chooseLauncher({ ...options, env: { HOORSE_CLAUDE_LAUNCHER_BINARY: named } }).binary).toBe(
    named,
  );
  const missing = chooseLauncher({
    ...options,
    env: { HOORSE_CLAUDE_LAUNCHER_BINARY: join(home, "missing/claude-launcher") },
  });
  expect(missing).toEqual({ reason: "source: no compiled launcher installed" });
});
