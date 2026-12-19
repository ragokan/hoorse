import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { marker } from "./marker";
import { closeTransport } from "./transport";

const children: Bun.Subprocess[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

// Bun, not an Apple platform binary: macOS hides a platform binary's environment from `ps e`.
function sleeper(env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30_000)"], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    stdio: ["ignore", "ignore", "ignore"],
  });
  children.push(child);
  return child;
}

async function optionsPath() {
  const directory = await mkdtemp(join(tmpdir(), "oi-transport-"));
  directories.push(directory);
  await mkdir(join(directory, "wrapper"));
  return join(directory, "wrapper", "cc-proxy-path");
}

async function record(optionsFile: string, sessionID: string, pid: number, token: string) {
  await Bun.write(join(optionsFile, "..", `${sessionID}.transport`), `${pid} ${token}`);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("closes the recorded launch when its environment carries the launch token", async () => {
  const token = crypto.randomUUID();
  const child = sleeper({ OPENCODE_IMPROVED_CLAUDE_TRANSPORT: token });
  await Bun.sleep(200);
  const path = await optionsPath();
  await record(path, "ses_worker", child.pid, token);
  await closeTransport(path, "ses_worker");
  expect(await child.exited).not.toBe(0);
  expect(await Bun.file(join(path, "..", "ses_worker.transport")).exists()).toBe(false);
});

test("leaves a process alone when the record's token is not in its environment", async () => {
  const child = sleeper({ OPENCODE_IMPROVED_CLAUDE_TRANSPORT: crypto.randomUUID() });
  await Bun.sleep(200);
  const path = await optionsPath();
  await record(path, "ses_stale", child.pid, crypto.randomUUID());
  await closeTransport(path, "ses_stale");
  await Bun.sleep(200);
  expect(alive(child.pid)).toBe(true);
});

test("leaves a process alone that is not this process's own child", async () => {
  const token = crypto.randomUUID();
  // The shell's child has the token but belongs to the shell, as Claude's tools would.
  const shell = Bun.spawn(
    ["/bin/sh", "-c", `${process.execPath} -e 'await Bun.sleep(30_000)' & echo $!; wait`],
    {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", OPENCODE_IMPROVED_CLAUDE_TRANSPORT: token },
      stdout: "pipe",
    },
  );
  children.push(shell);
  const reader = shell.stdout.getReader();
  const { value } = await reader.read();
  const grandchild = Number(new TextDecoder().decode(value).trim());
  await Bun.sleep(200);
  const path = await optionsPath();
  await record(path, "ses_grandchild", grandchild, token);
  await closeTransport(path, "ses_grandchild");
  await Bun.sleep(200);
  expect(alive(grandchild)).toBe(true);
  process.kill(grandchild, "SIGKILL");
});

test("ignores a session ID that is not a native session ID", async () => {
  const path = await optionsPath();
  await Bun.write(join(path, "..", "..", "escape.transport"), "1 x");
  await closeTransport(path, "../escape");
  expect(await Bun.file(join(path, "..", "..", "escape.transport")).exists()).toBe(true);
});

test("a remote pool launch keeps its PID and token from the launcher through cc-proxy into Claude", async () => {
  // A remote pool client's path: the real cc-proxy CLI (the lockfile's) with remotePool execs Claude straight at
  // the pool host, so the PID the launcher records must be Claude's and carry the token.
  const pool = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/cc/v1/status")
        return Response.json({ at: new Date().toISOString(), accounts: [], spentUntil: null });
      if (path === "/cc/v1/models") return Response.json({ updatedAt: null, list: [] });
      return new Response(null, { status: 404 });
    },
  });
  try {
    const directory = await mkdtemp(join(tmpdir(), "oi-remote-launch-"));
    directories.push(directory);
    const root = join(directory, "pool-root");
    await mkdir(join(root, "secrets"), { recursive: true });
    await writeFile(join(root, "secrets/pool-key"), "fixture-pool-key", { mode: 0o600 });
    const claude = join(directory, "claude-binary");
    await writeFile(
      claude,
      "#!/usr/bin/env bun\nawait Bun.write(process.env.PROBE_OUT, JSON.stringify({ pid: process.pid, env: process.env }));\nawait Bun.sleep(30_000);\n",
      { mode: 0o700 },
    );
    await Bun.write(
      join(root, "config.json"),
      JSON.stringify({ remotePool: { url: pool.url.origin }, claudePath: claude }),
    );
    const proxy = join(directory, "cc-proxy");
    await writeFile(
      proxy,
      `#!/usr/bin/env bash\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(Bun.resolveSync("cc-proxy/cli", import.meta.dir))} "$@"\n`,
      { mode: 0o700 },
    );
    await mkdir(join(directory, "wrapper"));
    const options = join(directory, "wrapper", "cc-proxy-path");
    await Bun.write(options, JSON.stringify({ path: proxy, root }));
    const out = join(directory, "claude.json");
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "launcher.ts"), "--model=sonnet"],
      {
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          HOME: join(directory, "home"),
          TMPDIR: directory,
          OPENCODE_IMPROVED_CC_PROXY_OPTIONS: options,
          PROBE_OUT: out,
        },
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    children.push(child);
    await child.stdin.write(
      `init${marker({ sessionID: "ses_remote", utility: false, generation: 0 })}\n`,
    );
    await child.stdin.flush();
    for (let i = 0; i < 200 && !(await Bun.file(out).exists()); i++) await Bun.sleep(50);
    expect(await Bun.file(out).exists()).toBe(true);
    const seen: { pid: number; env: Record<string, string> } = await Bun.file(out).json();
    const [pid, token] = (await Bun.file(join(options, "..", "ses_remote.transport")).text()).split(
      " ",
    );
    expect(seen.pid).toBe(child.pid);
    expect(Number(pid)).toBe(child.pid);
    expect(seen.env.OPENCODE_IMPROVED_CLAUDE_TRANSPORT).toBe(token);
    expect(seen.env.ANTHROPIC_BASE_URL).toBe(pool.url.origin);
    await closeTransport(options, "ses_remote");
    expect(await child.exited).not.toBe(0);
    expect(alive(child.pid)).toBe(false);
  } finally {
    await pool.stop(true);
  }
}, 30_000);
