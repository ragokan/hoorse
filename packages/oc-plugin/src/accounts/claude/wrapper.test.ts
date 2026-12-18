import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launcherStamp } from "./launcher-binary";

// No compiled launcher on the machine running the tests answers for the plugin: the override names a
// file that is not there, and the plugin falls back to the source.
const override = "HOORSE_CLAUDE_LAUNCHER_BINARY";
const savedOverride = process.env[override];
process.env[override] = "/nonexistent/claude-launcher";
const { publishProxyPath } = await import("./wrapper");

// A query makes Bun evaluate the module again, as OpenCode's reload does; the kept wrapper is global.
const reload = (tag: string) => import(`./wrapper.ts?${tag}`);

const directories: string[] = [];
afterEach(async () => {
  process.env[override] = "/nonexistent/claude-launcher";
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});
process.on("exit", () => {
  if (savedOverride === undefined) delete process.env[override];
  else process.env[override] = savedOverride;
});

test("the launcher is assigned at import and survives a removed temporary directory", () => {
  const first = process.env.OPENCODE_CLAUDE_PATH!;
  expect(existsSync(first)).toBe(true);
  expect(readFileSync(first, "utf8")).toContain("OPENCODE_IMPROVED_CC_PROXY_OPTIONS=");
  expect(publishProxyPath("/opt/cc-proxy")).toBe(first);
  expect(readFileSync(join(dirname(first), "cc-proxy-path"), "utf8")).toBe("/opt/cc-proxy");
  expect(publishProxyPath("/opt/other", "/synthetic/root")).toBe(first);
  expect(JSON.parse(readFileSync(join(dirname(first), "cc-proxy-path"), "utf8"))).toEqual({
    path: "/opt/other",
    root: "/synthetic/root",
  });
  rmSync(dirname(first), { recursive: true });
  const second = publishProxyPath("/opt/cc-proxy");
  try {
    expect(second).not.toBe(first);
    expect(process.env.OPENCODE_CLAUDE_PATH).toBe(second);
    expect(readFileSync(join(dirname(second), "cc-proxy-path"), "utf8")).toBe("/opt/cc-proxy");
  } finally {
    rmSync(dirname(second), { recursive: true, force: true });
  }
});

async function fakeLauncher(stamp: string) {
  const dir = await mkdtemp(join(tmpdir(), "wrapper-test-"));
  directories.push(dir);
  const file = join(dir, "claude-launcher");
  await writeFile(file, `#!/bin/sh\nprintf %s ${stamp}\n`);
  await chmod(file, 0o755);
  return file;
}

test("a reload follows the launcher: a current binary is used, a stale or missing one is not", async () => {
  // The first test removed the process's wrapper; publishing makes it again.
  const wrapper = publishProxyPath("/opt/cc-proxy");
  const script = () => readFileSync(wrapper, "utf8");
  const runs = (binary: string) => script().includes(`exec '${binary}' "$@"`);
  const current = await fakeLauncher(launcherStamp());
  const stale = await fakeLauncher("0123456789abcdef");
  const source = 'launcher.ts\' "$@"';
  expect(script()).toContain("# launcher: source: no compiled launcher installed");
  expect(script()).toContain(source);

  // A reload with a binary built from this checkout's launcher: the kept wrapper starts using it.
  process.env[override] = current;
  await reload("current");
  expect(process.env.OPENCODE_CLAUDE_PATH).toBe(wrapper);
  expect(runs(current)).toBe(true);
  expect(script()).toContain(`# launcher: binary ${current} (${launcherStamp()})`);
  expect(script()).toContain("OPENCODE_IMPROVED_CC_PROXY_OPTIONS=");
  expect((await Bun.file(wrapper).stat()).mode & 0o777).toBe(0o700);

  // The same reload after the launcher's source moved on: the binary is the old one, so source runs.
  process.env[override] = stale;
  await reload("stale");
  expect(runs(stale)).toBe(false);
  expect(script()).toContain(source);
  expect(script()).toContain(`${stale} not built from this checkout`);

  process.env[override] = current;
  await reload("current-again");
  expect(runs(current)).toBe(true);
  process.env[override] = "/nonexistent/claude-launcher";
  await reload("missing");
  expect(runs(current)).toBe(false);
  expect(script()).toContain(source);
  rmSync(dirname(wrapper), { recursive: true, force: true });
});

// A process of its own that imports the wrapper in a private TMPDIR; `hold` keeps it running until stdin closes.
async function startProcess(scratch: string, env: Record<string, string> = {}, hold = false) {
  const code = `await import(${JSON.stringify(join(import.meta.dir, "wrapper.ts"))});
    process.stdout.write(process.env.OPENCODE_CLAUDE_PATH);
    if (process.env.HOLD) for await (const _ of Bun.stdin.stream()) {}`;
  const run = Bun.spawn([process.execPath, "-e", code], {
    env: { PATH: process.env.PATH, TMPDIR: scratch, HOLD: hold ? "1" : "", ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const first = await run.stdout.getReader().read();
  const path = new TextDecoder().decode(first.value);
  return {
    run,
    path,
    folder: dirname(path),
    async end() {
      run.stdin.end();
      const [exit, error] = await Promise.all([run.exited, new Response(run.stderr).text()]);
      expect({ exit, error }).toEqual({ exit: 0, error: "" });
    },
  };
}

async function scratchDirectory() {
  const dir = await mkdtemp(join(tmpdir(), "wrapper-scratch-"));
  directories.push(dir);
  return dir;
}

test("a wrapper made while a current binary is installed runs it, whatever the launches pass", async () => {
  const current = await fakeLauncher(launcherStamp());
  const scratch = await scratchDirectory();
  const started = await startProcess(scratch, { [override]: current }, true);
  const text = readFileSync(started.path, "utf8");
  expect(text).toContain(`exec '${current}' "$@"`);
  expect(text).not.toContain("launcher.ts");
  // The launch itself: the script hands its arguments to the launcher, with the options file in the environment.
  const launched = Bun.spawnSync([started.path, "one", "two"]);
  expect(launched.exitCode).toBe(0);
  expect(launched.stdout.toString()).toBe(launcherStamp());
  await started.end();
});

test("a process removes its wrapper folder when it exits", async () => {
  const scratch = await scratchDirectory();
  const started = await startProcess(scratch, { [override]: "/nonexistent/claude-launcher" }, true);
  // The name carries the process's PID: the next start's sweep goes by it.
  expect(started.folder).toStartWith(join(scratch, `oc-cc-proxy-${started.run.pid}-`));
  expect(existsSync(started.path)).toBe(true);
  await started.end();
  expect(await readdir(scratch)).toEqual([]);
});

test("a start removes the wrapper folders of processes that were killed, and nothing else", async () => {
  const scratch = await scratchDirectory();
  const env = { [override]: "/nonexistent/claude-launcher" };
  const live = await startProcess(scratch, env, true);
  const killed = await startProcess(scratch, env, true);
  killed.run.kill("SIGKILL");
  await killed.run.exited;
  // A killed process cannot remove its own folder.
  expect(existsSync(killed.folder)).toBe(true);
  // What a sweep must leave: a folder from before the name carried a PID (its owner is unknown), a
  // file and a link that carry the dead PID, a folder that is not a wrapper's, and the target of the link.
  const dead = `oc-cc-proxy-${killed.run.pid}`;
  const victim = join(scratch, "victim");
  await mkdir(victim);
  await writeFile(join(victim, "keep"), "");
  await mkdir(join(scratch, "oc-cc-proxy-Abc123"));
  await writeFile(join(scratch, `${dead}-file`), "");
  await symlink(victim, join(scratch, `${dead}-link`));
  await mkdir(join(scratch, "other-folder"));

  await (await startProcess(scratch, env)).end();

  expect((await readdir(scratch)).sort()).toEqual(
    [
      "oc-cc-proxy-Abc123",
      "other-folder",
      "victim",
      `${dead}-file`,
      `${dead}-link`,
      basename(live.folder),
    ].sort(),
  );
  expect(existsSync(join(victim, "keep"))).toBe(true);
  await live.end();
  expect(await readdir(scratch)).not.toContain(basename(live.folder));
});
