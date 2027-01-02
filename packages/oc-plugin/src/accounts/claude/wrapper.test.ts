import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launcherStamp } from "./launcher-binary";
import { removeAfter } from "../../../test-utils/remove-after";

// No compiled launcher on the machine running the tests answers for the plugin: the override names a
// file that is not there, and the plugin falls back to the source.
const override = "HOORSE_CLAUDE_LAUNCHER_BINARY";
const savedOverride = process.env[override];
process.env[override] = "/nonexistent/claude-launcher";
const { publishProxyPath } = await import("./wrapper");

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
  using _removal = removeAfter(dirname(second));
  expect(second).not.toBe(first);
  expect(process.env.OPENCODE_CLAUDE_PATH).toBe(second);
  expect(readFileSync(join(dirname(second), "cc-proxy-path"), "utf8")).toBe("/opt/cc-proxy");
});

async function fakeLauncher(stamp: string) {
  const dir = await mkdtemp(join(tmpdir(), "wrapper-test-"));
  directories.push(dir);
  const file = join(dir, "claude-launcher");
  await writeFile(file, `#!/bin/sh\nprintf %s ${stamp}\n`);
  await chmod(file, 0o755);
  return file;
}

test("each folder follows the launcher: a current binary is used, a stale or missing one is not", async () => {
  // The first test removed the process's wrapper; publishing makes it again. Every folder's setup publishes.
  const open = () => publishProxyPath("/opt/cc-proxy");
  const wrapper = open();
  const script = () => readFileSync(wrapper, "utf8");
  const runs = (binary: string) => script().includes(`exec '${binary}' "$@"`);
  const current = await fakeLauncher(launcherStamp());
  const stale = await fakeLauncher("0123456789abcdef");
  const source = "# launcher: source: ";
  expect(script()).toContain(source);

  process.env[override] = current;
  expect(open()).toBe(wrapper);
  expect(runs(current)).toBe(true);
  expect(script()).toContain(`# launcher: binary ${current} (${launcherStamp()})`);
  expect(script()).toContain("OPENCODE_IMPROVED_CC_PROXY_OPTIONS=");
  expect((await Bun.file(wrapper).stat()).mode & 0o777).toBe(0o700);

  // Built from other source.
  process.env[override] = stale;
  open();
  expect(runs(stale)).toBe(false);
  expect(script()).toContain(source);

  process.env[override] = current;
  open();
  expect(runs(current)).toBe(true);
  process.env[override] = "/nonexistent/claude-launcher";
  open();
  expect(runs(current)).toBe(false);
  expect(script()).toContain(source);
  rmSync(dirname(wrapper), { recursive: true, force: true });
});

test("a launch between two folders runs the source when the binary is gone or not checked yet", async () => {
  const binary = await fakeLauncher(launcherStamp());
  const proxy = join(dirname(binary), "cc-proxy");
  await writeFile(proxy, "#!/bin/sh\nprintf source\n", { mode: 0o755 });
  process.env[override] = binary;
  const wrapper = publishProxyPath(proxy);
  const launch = () => {
    const run = Bun.spawnSync([wrapper, "--version"]);
    return { output: run.stdout.toString(), error: run.stderr.toString(), exit: run.exitCode };
  };
  const compiled = { output: launcherStamp(), error: "", exit: 0 };
  const source = { output: "source", error: "", exit: 0 };
  expect(launch()).toEqual(compiled);

  // An app update took the old file away, then placed one nobody has asked for its stamp.
  const kept = readFileSync(binary, "utf8");
  rmSync(binary);
  expect(launch()).toEqual(source);
  await writeFile(binary, kept, { mode: 0o755 });
  const later = new Date(Date.now() + 5_000);
  await utimes(binary, later, later);
  expect(launch()).toEqual(source);
  // The next folder asks it. Its date is no longer ahead by then.
  const now = new Date();
  await utimes(binary, now, now);
  await utimes(wrapper, new Date(now.getTime() - 5_000), new Date(now.getTime() - 5_000));
  expect(launch()).toEqual(source);
  publishProxyPath(proxy);
  expect(launch()).toEqual(compiled);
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
      await run.stdin.end();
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
  // The launch itself: the script hands its arguments to the launcher, with the options file in the environment.
  const launched = Bun.spawnSync([started.path, "one", "two"]);
  expect(launched.exitCode).toBe(0);
  expect(launched.stdout.toString()).toBe(launcherStamp());
  await started.end();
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
