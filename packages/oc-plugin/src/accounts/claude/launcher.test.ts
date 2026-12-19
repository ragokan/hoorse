import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "../../shared/shell-quote";
import { marker } from "./marker";
import { proxyInvocation } from "./invocation";
import { launcherStamp, STAMP_ARGUMENT } from "./launcher-binary";

const launcher = join(import.meta.dir, "launcher.ts");
// The compiled launcher behaves the same: scripts/smoke-binary.test.ts runs this file against the
// binary it built, which it names in HOORSE_CLAUDE_LAUNCHER_UNDER_TEST.
const compiled = process.env.HOORSE_CLAUDE_LAUNCHER_UNDER_TEST;
const command = compiled ? [compiled] : [process.execPath, launcher];
const base = await mkdtemp(join(tmpdir(), "cc-proxy-launcher-"));
afterAll(() => rm(base, { recursive: true, force: true }));

/** A fresh directory per test: launches use it as TMPDIR, where replay files appear. */
async function scratch() {
  const root = join(base, crypto.randomUUID());
  await mkdir(root);
  return root;
}

/** A cc-proxy stand-in that reports its PID, argv, environment and input (fixtures/env.ts). */
async function envProxy(path: string) {
  const fixture = join(import.meta.dir, "fixtures/env.ts");
  await writeFile(
    path,
    `#!/usr/bin/env bash\nexec ${shellQuote(process.execPath)} ${shellQuote(fixture)} "$@"\n`,
    {
      mode: 0o700,
    },
  );
  return path;
}

test("launcher assembles routing argv and removes inherited auth and home overrides", () => {
  const token = marker({
    sessionID: "child",
    parentID: "parent",
    forkOf: "source",
    utility: true,
    generation: 9,
  });
  const launch = proxyInvocation(["--model=haiku", "", token], `init${token}`, {
    PATH: "/bin",
    HOME: "/fake",
    ANTHROPIC_BASE_URL: "secret",
    ANTHROPIC_API_KEY: "secret",
    ANTHROPIC_CUSTOM_HEADERS: "secret",
    CLAUDE_CODE_OAUTH_TOKEN: "secret",
    CLAUDE_CODE_USE_GATEWAY: "1",
    AWS_PROFILE: "secret",
    GOOGLE_APPLICATION_CREDENTIALS: "secret",
    BUN_BE_BUN: "1",
    CLAUDE_CONFIG_DIR: "/inherited",
    CLAUDE_SECURESTORAGE_CONFIG_DIR: "/inherited",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  expect(launch).toEqual({
    argv: [
      "run",
      "--session",
      "child",
      "--parent",
      "parent",
      "--fork-of",
      "source",
      "--utility",
      "--",
      "--model=haiku",
      "",
      "",
    ],
    initialize: "init",
    env: {
      PATH: "/bin",
      HOME: "/fake",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: "128000",
    },
    sessionID: undefined,
  });
  expect(proxyInvocation(["--model=sonnet"], "{}", {}).argv).toEqual([
    "run",
    "--",
    "--model=sonnet",
  ]);
  expect(proxyInvocation(["--no-session-persistence"], token, {}).argv).toContain("--utility");
});

test("one-shot Claude calls get a raised output cap; conversations and explicit caps keep theirs", () => {
  const cap = (argv: string[], source: NodeJS.ProcessEnv = {}) =>
    proxyInvocation(argv, "{}", source).env.CLAUDE_CODE_MAX_OUTPUT_TOKENS;
  expect(cap(["--no-session-persistence"])).toBe("128000");
  expect(cap(["--session-id=a"])).toBeUndefined();
  expect(cap(["--no-session-persistence"], { CLAUDE_CODE_MAX_OUTPUT_TOKENS: "64000" })).toBe(
    "64000",
  );
});

test("the launcher's pool root wins, and an inherited CC_PROXY_HOME reaches cc-proxy run", () => {
  const env = (source: NodeJS.ProcessEnv) => proxyInvocation([], "{}", source).env.CC_PROXY_HOME;
  expect(env({ CC_PROXY_HOME: "/inherited" })).toBe("/inherited");
  expect(env({ CC_PROXY_HOME: "/inherited", OPENCODE_IMPROVED_CC_PROXY_ROOT: "/pool" })).toBe(
    "/pool",
  );
  expect(env({ OPENCODE_IMPROVED_CC_PROXY_ROOT: "" })).toBeUndefined();
  expect(env({})).toBeUndefined();
});

// A compiled stand-in records its real argv and stdin without launching Claude.
async function compiledProxy(root: string, name: string) {
  const entry = join(root, "proxy-probe.ts");
  await Bun.write(
    entry,
    `process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), input: await Bun.stdin.text() }));`,
  );
  const binary = join(root, name);
  const built = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    compile: { outfile: binary },
  });
  if (!built.success) throw new Error("Cannot compile the cc-proxy stand-in");
  return binary;
}

test("the launcher starts ccProxyPath as cc-proxy run, whatever the binary's file name", async () => {
  const root = await scratch();
  const first = await compiledProxy(root, "proxy-probe");
  const token = marker({ sessionID: "s", utility: false, generation: 0 });
  for (const name of ["proxy-probe", "cc-proxy"]) {
    const binary = join(root, name);
    if (binary !== first) await Bun.write(Bun.file(binary), Bun.file(first));
    await Bun.spawn(["chmod", "0700", binary]).exited;
    // With input the bash feeder execs the binary; without it the launcher execs it directly.
    for (const stdin of [new Blob([`init${token}\nlater\n`]), "ignore" as const]) {
      const child = Bun.spawn([...command, "--model=sonnet"], {
        env: { PATH: process.env.PATH, TMPDIR: root, OPENCODE_IMPROVED_CC_PROXY_PATH: binary },
        stdin,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [output, error] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect({ name, exit: await child.exited, error }).toEqual({ name, exit: 0, error: "" });
      expect(JSON.parse(output)).toEqual({
        argv:
          stdin === "ignore"
            ? ["run", "--", "--model=sonnet"]
            : ["run", "--session", "s", "--", "--model=sonnet"],
        input: stdin === "ignore" ? "" : "init\nlater\n",
      });
    }
  }
}, 60_000);

test("the stamp argument names the build and launches nothing", async () => {
  const child = Bun.spawn([...command, STAMP_ARGUMENT], {
    env: { PATH: process.env.PATH },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ exit: await child.exited, error }).toEqual({ exit: 0, error: "" });
  expect(output).toBe(compiled ? launcherStamp() : "source");
});

test("missing cc-proxy binary fails with a clear installation error", async () => {
  const child = Bun.spawn([...command], {
    env: { PATH: process.env.PATH, OPENCODE_IMPROVED_CC_PROXY_PATH: "/nonexistent/test-cc-proxy" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const error = await new Response(child.stderr).text();
  expect(await child.exited).not.toBe(0);
  expect(error).toContain("cc-proxy executable not found: /nonexistent/test-cc-proxy");
  expect(error).toContain("ccProxyPath");
});

test("launcher preserves PID, trailing bytes and the still-open SDK input pipe", async () => {
  const root = await scratch();
  const proxy = await envProxy(join(root, "fake-proxy"));
  const child = Bun.spawn([...command, "--model=sonnet"], {
    env: {
      PATH: process.env.PATH,
      TMPDIR: root,
      OPENCODE_IMPROVED_CC_PROXY_PATH: proxy,
      ANTHROPIC_API_KEY: "fake",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const token = marker({ sessionID: "session", utility: false, generation: 0 });
  await child.stdin.write(`init${token}\ntrailing\n`);
  await child.stdin.flush();
  await Bun.sleep(30);
  await child.stdin.write("later\n");
  await child.stdin.end();
  const output = await new Response(child.stdout).json();
  expect(await child.exited).toBe(0);
  expect(output).toMatchObject({
    pid: child.pid,
    argv: ["run", "--session", "session", "--", "--model=sonnet"],
    input: "init\ntrailing\nlater\n",
    apiKeyPresent: false,
  });
});

test("a launch before plugin setup waits for setup's cc-proxy path", async () => {
  const root = await scratch();
  const proxy = await envProxy(join(root, "fake-proxy"));
  // Shadows any installed cc-proxy, so resolving it by name fails instead of reaching it.
  await mkdir(join(root, "bin"));
  await writeFile(join(root, "bin/cc-proxy"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o700 });
  const options = join(root, "cc-proxy-path");
  const child = Bun.spawn([...command, "--model=sonnet"], {
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      TMPDIR: root,
      OPENCODE_IMPROVED_CC_PROXY_OPTIONS: options,
    },
    stdin: new Blob(["init\n"]),
    stdout: "pipe",
    stderr: "pipe",
  });
  await Bun.sleep(300);
  expect(child.exitCode).toBeNull();
  await Bun.write(options, JSON.stringify({ path: proxy, root: join(root, "pool") }));
  const output = await new Response(child.stdout).json();
  expect(await child.exited).toBe(0);
  expect(output).toMatchObject({
    pid: child.pid,
    argv: ["run", "--", "--model=sonnet"],
    proxyRoot: join(root, "pool"),
  });
  expect(await Bun.file(`${options}.missed`).exists()).toBe(false);
});

test("a launch hands cc-proxy only the relay its own OpenCode published", async () => {
  const root = await scratch();
  const proxy = await envProxy(join(root, "fake-proxy"));
  const options = join(root, "cc-proxy-path");
  const launch = async (published: Record<string, string>) => {
    await Bun.write(options, JSON.stringify({ path: proxy, ...published }));
    const child = Bun.spawn([...command], {
      env: {
        PATH: process.env.PATH,
        TMPDIR: root,
        OPENCODE_IMPROVED_CC_PROXY_OPTIONS: options,
        // Another OpenCode's relay, inherited through the environment.
        CC_PROXY_REMOTE_RELAY: "http://127.0.0.1:1",
      },
      stdin: new Blob(["init\n"]),
      stdout: "pipe",
    });
    const output = await new Response(child.stdout).json();
    expect(await child.exited).toBe(0);
    return output.relay;
  };
  expect(await launch({ relay: "http://127.0.0.1:45123" })).toBe("http://127.0.0.1:45123");
  expect(await launch({})).toBeUndefined();
});

test("a launch that gives up waiting for setup marks the miss and resolves cc-proxy by name", async () => {
  const root = await scratch();
  // The only cc-proxy by name is this fixture, so nothing installed can run.
  await mkdir(join(root, "bin"));
  await envProxy(join(root, "bin/cc-proxy"));
  const options = join(root, "cc-proxy-path");
  const child = Bun.spawn([...command, "--model=sonnet"], {
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      TMPDIR: root,
      OPENCODE_IMPROVED_CC_PROXY_OPTIONS: options,
      OPENCODE_IMPROVED_CC_PROXY_WAIT_MS: "200",
    },
    stdin: new Blob(["init\n"]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = await new Response(child.stdout).json();
  expect(await child.exited).toBe(0);
  expect(output).toMatchObject({ pid: child.pid, argv: ["run", "--", "--model=sonnet"] });
  expect(await Bun.file(`${options}.missed`).exists()).toBe(true);
});

test("launcher keeps the 2 MiB initialization bound", async () => {
  const child = Bun.spawn([...command], {
    env: { PATH: process.env.PATH, OPENCODE_IMPROVED_CC_PROXY_PATH: process.execPath },
    stdin: new Blob(["x".repeat(2 * 1024 * 1024 + 1)]),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await new Response(child.stderr).text()).toContain(
    "Claude initialization message too large",
  );
  expect(await child.exited).not.toBe(0);
});

test.each([75, 23])("early exit %i preserves stderr without feeder noise", async (code) => {
  const root = await scratch();
  const proxy = join(root, "fake-proxy");
  const message =
    code === 75 ? "All accounts are spent; retry in 3798 seconds" : "synthetic launch failure";
  await writeFile(proxy, `#!/bin/sh\necho "${message}" >&2\nexit ${code}\n`, { mode: 0o700 });
  const child = Bun.spawn([...command], {
    env: { PATH: process.env.PATH, TMPDIR: root, OPENCODE_IMPROVED_CC_PROXY_PATH: proxy },
    // More than the pipe can buffer: the feeder must observe the closed consumer.
    stdin: new Blob(["x".repeat(256 * 1024) + "\n"]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exit, out, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(exit).toBe(code);
  expect(out).toBe("");
  expect(error).toBe(message + "\n");
  expect((await readdir(root)).filter((file) => file.endsWith(".init"))).toEqual([]);
});

test("direct PID cancellation still terminates the consumer and closes the feeder", async () => {
  const root = await scratch();
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const proxy = join(root, "fake-proxy");
    await writeFile(proxy, '#!/bin/sh\necho "ready $$"\nexec sleep 30\n', { mode: 0o700 });
    const launched = Bun.spawn([...command], {
      env: { PATH: process.env.PATH, TMPDIR: root, OPENCODE_IMPROVED_CC_PROXY_PATH: proxy },
      stdin: new Blob(["x".repeat(256 * 1024) + "\n"]),
      stdout: "pipe",
      stderr: "pipe",
    });
    child = launched;
    const reader = launched.stdout.getReader();
    const ready = new TextDecoder().decode((await reader.read()).value);
    reader.releaseLock();
    expect(ready).toBe(`ready ${launched.pid}\n`);
    launched.kill("SIGTERM");
    const [_, stderr] = await Promise.all([launched.exited, new Response(launched.stderr).text()]);
    expect(launched.signalCode).toBe("SIGTERM");
    expect(stderr).toBe("");
    expect((await readdir(root)).filter((file) => file.endsWith(".init"))).toEqual([]);
  } finally {
    child?.kill("SIGKILL");
    await child?.exited;
  }
});

const replays = (root: string) =>
  readdir(root).then((files) => files.filter((f) => f.endsWith(".init")));

async function launchWith(root: string, path: string, proxy: string, stdin: Blob | "ignore") {
  const child = Bun.spawn([...command], {
    env: { PATH: path, TMPDIR: root, OPENCODE_IMPROVED_CC_PROXY_PATH: proxy },
    stdin,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exit, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { exit, error };
}

test("a launch whose Bash is missing leaves no initialization file behind", async () => {
  const root = await scratch();
  const proxy = join(root, "fake-proxy");
  await writeFile(proxy, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  await mkdir(join(root, "empty"));
  const result = await launchWith(root, join(root, "empty"), proxy, new Blob(["init\n"]));
  expect(result.error).toContain("requires Bash");
  expect(result.exit).not.toBe(0);
  expect(await replays(root)).toEqual([]);
});

test("a launch whose Bash cannot be executed removes its initialization file", async () => {
  const root = await scratch();
  const proxy = join(root, "fake-proxy");
  await writeFile(proxy, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  // Found on PATH and executable, but its interpreter does not exist: execve itself fails.
  await mkdir(join(root, "broken"));
  await writeFile(join(root, "broken/bash"), "#!/nonexistent/interpreter\n", { mode: 0o700 });
  const result = await launchWith(root, join(root, "broken"), proxy, new Blob(["init\n"]));
  expect(result.exit).not.toBe(0);
  expect(await replays(root)).toEqual([]);
});

test("the initialization file is gone before the consumer reads it", async () => {
  const root = await scratch();
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const proxy = join(root, "fake-proxy");
    // Never reads stdin, so the feeder stays blocked writing the replay into a full pipe.
    await writeFile(proxy, "#!/bin/sh\necho ready\nexec sleep 30\n", { mode: 0o700 });
    const launched = Bun.spawn([...command], {
      env: { PATH: process.env.PATH, TMPDIR: root, OPENCODE_IMPROVED_CC_PROXY_PATH: proxy },
      stdin: new Blob(["x".repeat(512 * 1024) + "\n"]),
      stdout: "pipe",
      stderr: "pipe",
    });
    child = launched;
    const reader = launched.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("ready\n");
    reader.releaseLock();
    await Bun.sleep(100);
    expect(await replays(root)).toEqual([]);
  } finally {
    child?.kill("SIGKILL");
    await child?.exited;
  }
});

test("a launch sweeps replay files of vanished launchers and nothing else", async () => {
  const root = await scratch();
  const proxy = join(root, "fake-proxy");
  await writeFile(proxy, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const name = (pid: number) => `cc-proxy-${pid}-${crypto.randomUUID()}.init`;
  // A reaped child's PID: that launcher is provably gone, however recently it wrote its file.
  const vanished = name(Bun.spawnSync(["true"]).pid);
  // This test process is alive: a launcher suspended between writing and opening its replay
  // file must keep it, however old the file looks.
  const suspended = name(process.pid);
  const unrelated = "cc-proxy-notes.init";
  for (const file of [vanished, suspended, unrelated]) await Bun.write(join(root, file), "x");
  const old = new Date(Date.now() - 10 * 60_000);
  for (const file of [suspended, unrelated]) await utimes(join(root, file), old, old);
  const result = await launchWith(root, process.env.PATH!, proxy, new Blob(["init\n"]));
  expect(result.exit).toBe(0);
  expect((await replays(root)).sort()).toEqual([suspended, unrelated].sort());
});
