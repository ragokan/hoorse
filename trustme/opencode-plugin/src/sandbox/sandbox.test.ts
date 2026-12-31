import { afterEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { standIn } from "../stand-in";
import {
  ALL_BUSY,
  COMPUTER_DEFAULTS,
  type ComputerOptions,
  Computers,
  NOT_STARTED,
  removeComputer,
  sweepInstructionLinks,
} from "./computer";
import { parseComputers, removeAgentComputer } from "./config";
import { COMPUTER_SHELL, COMPUTERS_OFF, NO_COMPUTER, registerSandbox } from "./index";
import { NOT_PUBLIC, privateAddress, type Resolve, urlRefusal } from "./network";
import { agentFolderOf, patchPaths, staysInside } from "./policy";
import { MANAGED, OUTSIDE_FOLDER, PICTURE_URL, refusal } from "./tools";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A resolver with fixed answers, so no test asks real DNS. */
const fakeDns: Resolve = async (host) => {
  const answers: Record<string, string[]> = {
    "example.com": ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
    "router.example": ["192.168.50.1"],
    "tailnet.example": ["100.101.102.103"],
    "mixed.example": ["93.184.215.14", "10.0.0.5"],
  };
  const found = answers[host];
  if (!found) throw new Error("ENOTFOUND");
  return found.map((address) => ({ address }));
};

/** A Trustme root with two agent folders and a host secret beside them. */
function layout() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trustme-sandbox-")));
  roots.push(root);
  const agents = join(root, "agents");
  for (const id of ["alpha", "beta"]) mkdirSync(join(agents, id), { recursive: true });
  writeFileSync(join(agents, "beta", "secret.txt"), "beta's\n");
  writeFileSync(join(root, "host-secret.txt"), "host\n");
  return { root, agents, alpha: join(agents, "alpha"), beta: join(agents, "beta") };
}

test("only a direct child of the agents folder named by an agent id is an agent's folder", () => {
  const { agents, alpha, root } = layout();
  mkdirSync(join(alpha, "sub"));
  mkdirSync(join(agents, "Not An Id"));
  expect(agentFolderOf(alpha, agents)).toEqual({ id: "alpha", folder: alpha });
  expect(agentFolderOf(join(alpha, "sub"), agents)).toBeUndefined();
  expect(agentFolderOf(join(agents, "Not An Id"), agents)).toBeUndefined();
  expect(agentFolderOf(root, agents)).toBeUndefined();
});

test("a path stays inside only when it does with every link followed", () => {
  const { alpha, beta, root } = layout();
  writeFileSync(join(alpha, "note.txt"), "mine\n");
  symlinkSync(join(beta, "secret.txt"), join(alpha, "link.txt"));
  symlinkSync(root, join(alpha, "up"));
  symlinkSync(join(root, "missing"), join(alpha, "dangling"));
  mkdirSync(join(alpha, "own"));
  symlinkSync(join(alpha, "own"), join(alpha, "own-link"));
  expect(staysInside("note.txt", alpha)).toBe(true);
  expect(staysInside(join(alpha, "new", "deeper.txt"), alpha)).toBe(true);
  expect(staysInside("own-link/file.txt", alpha)).toBe(true);
  expect(staysInside("../beta/secret.txt", alpha)).toBe(false);
  expect(staysInside(join(beta, "secret.txt"), alpha)).toBe(false);
  expect(staysInside("/etc/passwd", alpha)).toBe(false);
  expect(staysInside("link.txt", alpha)).toBe(false);
  expect(staysInside("up/host-secret.txt", alpha)).toBe(false);
  expect(staysInside("dangling", alpha)).toBe(false);
  expect(staysInside("new/../../beta/x", alpha)).toBe(false);
});

test("tools outside the list are refused, file tools only reach the folder, and only Trustme writes its files", async () => {
  const { alpha, beta } = layout();
  symlinkSync(join(beta, "secret.txt"), join(alpha, "link.txt"));
  for (const folder of ["files", "memory"]) mkdirSync(join(alpha, folder));
  writeFileSync(join(alpha, "AGENTS.md"), "Be kind.\n");
  symlinkSync("../memory", join(alpha, "files", "notes"));
  symlinkSync("../AGENTS.md", join(alpha, "files", "rules.md"));
  const check = (tool: string, input: unknown) => refusal(tool, input, alpha, fakeDns);
  expect(await check("execute", { code: "1" })).toContain("isn't available");
  expect(await check("cd", { path: "/" })).toContain("isn't available");
  expect(await check("read", { path: "notes.txt" })).toBeUndefined();
  expect(await check("read", { path: "memory/MEMORY.md" })).toBeUndefined();
  expect(await check("read", { path: join(beta, "secret.txt") })).toBe(OUTSIDE_FOLDER);
  expect(await check("read", { path: "link.txt" })).toBe(OUTSIDE_FOLDER);
  expect(await check("write", { path: "../beta/x.txt", content: "" })).toBe(OUTSIDE_FOLDER);
  expect(await check("write", { path: "files/out.txt", content: "" })).toBeUndefined();
  for (const path of [
    "AGENTS.md",
    "memory/MEMORY.md",
    ".claude/settings.json",
    ".git/config",
    "opencode.json",
    "files/CLAUDE.md",
    // The Mac's file system takes these for the same files.
    "agents.md",
    "Memory/MEMORY.md",
    "OpenCode.json",
    // And a link the computer made in files/ leads to them.
    "files/notes/MEMORY.md",
    "files/rules.md",
  ])
    expect([path, await check("write", { path, content: "@/etc/passwd" })]).toEqual([
      path,
      MANAGED,
    ]);
  expect(await check("edit", { filePath: join(alpha, "AGENTS.md") })).toBe(MANAGED);
  expect(await check("generate_image", { prompt: "a cat", path: "/tmp/cat" })).toBe(OUTSIDE_FOLDER);
  expect(await check("generate_image", { prompt: "a cat" })).toBeUndefined();
  expect(
    await check("generate_image", { prompt: "this", images: [join(beta, "secret.txt")] }),
  ).toBe(OUTSIDE_FOLDER);
  // OpenCode downloads these on the host, following redirects: the agent downloads them in its computer instead.
  expect(
    await check("generate_image", { prompt: "this", images: ["https://example.com/cat.jpg"] }),
  ).toBe(PICTURE_URL);
  expect(
    await check("generate_image", { prompt: "this", images: ["files/cat.jpg"] }),
  ).toBeUndefined();
  expect(await check("generate_video", { prompt: "go", start: "/etc/hosts" })).toBe(OUTSIDE_FOLDER);
  expect(await check("generate_video", { prompt: "go", start: "http://192.168.50.1/a.jpg" })).toBe(
    NOT_PUBLIC,
  );
  expect(
    await check("generate_video", { prompt: "go", start: "https://example.com/a.jpg" }),
  ).toBeUndefined();
  expect(await check("show_image", { paths: ["files/a.png", join(beta, "secret.txt")] })).toBe(
    OUTSIDE_FOLDER,
  );
  const patch = [
    "*** Begin Patch",
    "*** Add File: ok.txt",
    "+hi",
    "*** Update File: ../beta/secret.txt",
    "*** End Patch",
  ].join("\n");
  expect(patchPaths(patch)).toEqual(["ok.txt", "../beta/secret.txt"]);
  expect(await check("patch", { patchText: patch })).toBe(OUTSIDE_FOLDER);
  expect(
    await check("patch", {
      patchText: "*** Begin Patch\n*** Add File: memory/x.md\n+hi\n*** End Patch",
    }),
  ).toBe(MANAGED);
  expect(await check("memory_add", { text: "likes tea" })).toBeUndefined();
  // webfetch checks and pins its own addresses (webfetch.test.ts).
  expect(await check("webfetch", { url: "https://example.com/" })).toBeUndefined();
});

test("host fetches reach only the public internet", async () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.50.20",
    "100.101.102.103",
    "169.254.169.254",
    "0.0.0.0",
    "::1",
    "fe80::1",
    "fd7a:115c:a1e0::1",
    "::ffff:192.168.50.1",
    "224.0.0.251",
  ])
    expect([address, privateAddress(address)]).toEqual([address, true]);
  for (const address of ["93.184.215.14", "1.1.1.1", "2606:4700:4700::1111"])
    expect([address, privateAddress(address)]).toEqual([address, false]);
  const check = (url: string) => urlRefusal(url, fakeDns);
  expect(await check("https://example.com/page")).toBeUndefined();
  expect(await check("https://93.184.215.14/")).toBeUndefined();
  for (const url of [
    "http://127.0.0.1:4096/",
    "http://[::1]/",
    "http://192.168.50.1/",
    "http://router.example/",
    "http://tailnet.example/",
    "http://mixed.example/",
    "http://localhost:3737/",
    "http://printer.local/",
    "http://nas/",
    "file:///etc/passwd",
    "ftp://example.com/",
  ])
    expect([url, await check(url)]).toEqual([url, NOT_PUBLIC]);
  expect(await check("http://unknown.example/")).toContain("Couldn't find");
});

test("a link named AGENTS.md or CLAUDE.md on the way to a read file is removed; a real AGENTS.md stays", () => {
  const { alpha, root } = layout();
  mkdirSync(join(alpha, "a", "b"), { recursive: true });
  writeFileSync(join(alpha, "AGENTS.md"), "Be kind.\n");
  symlinkSync(join(root, "host-secret.txt"), join(alpha, "a", "AGENTS.md"));
  symlinkSync(join(root, "host-secret.txt"), join(alpha, "a", "b", "CLAUDE.md"));
  writeFileSync(join(alpha, "a", "b", "file.txt"), "x\n");
  sweepInstructionLinks("a/b/file.txt", alpha);
  expect(existsSync(join(alpha, "a", "AGENTS.md"))).toBe(false);
  expect(existsSync(join(alpha, "a", "b", "CLAUDE.md"))).toBe(false);
  expect(readFileSync(join(alpha, "AGENTS.md"), "utf8")).toBe("Be kind.\n");
});

test("computers.json turns computers on with the budget filled in; anything else leaves them off", () => {
  const { root } = layout();
  const smolvm = fakeSmolvm(root, "works");
  const stateDir = join(root, "computers");
  expect(parseComputers(JSON.stringify({ enabled: true, smolvm }), root)).toEqual({
    on: true,
    options: { ...COMPUTER_DEFAULTS, smolvm, stateDir },
  });
  expect(COMPUTER_DEFAULTS).toMatchObject({
    maxRunning: 3,
    memoryMiB: 768,
    cpus: 2,
    idleMs: 600_000,
  });
  expect(
    parseComputers(
      JSON.stringify({ enabled: true, smolvm, maxRunning: 5, memoryMiB: 1024, idleMinutes: 2 }),
      root,
    ),
  ).toMatchObject({
    on: true,
    options: { maxRunning: 5, memoryMiB: 1024, cpus: 2, idleMs: 120_000 },
  });
  // The kill switch keeps smolvm, so the computers still running can be stopped.
  expect(parseComputers(JSON.stringify({ enabled: false, smolvm }), root)).toEqual({
    on: false,
    reason: "turned off in computers.json",
    options: { smolvm, stateDir },
  });
  for (const text of [
    "{",
    "[]",
    JSON.stringify({ enabled: true, smolvm: "smolvm" }),
    JSON.stringify({ enabled: true, smolvm: join(root, "missing") }),
    JSON.stringify({ enabled: "yes", smolvm }),
  ])
    expect([text, parseComputers(text, root).on]).toEqual([text, false]);
});

/**
 * A stand-in smolvm: each machine is a file in $SMOLVM_DATA_DIR/machines holding "<state> <cpus> <memory>", and
 * every call is logged.
 */
function fakeSmolvm(root: string, behavior: "works" | "fails") {
  const path = join(root, "fake-smolvm");
  const machine = '"$SMOLVM_DATA_DIR/machines/$4"';
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      'echo "$@" >> "$SMOLVM_DATA_DIR/calls"',
      behavior === "fails" ? 'echo "boom" >&2; exit 1' : "",
      'set_state() { read -r s c m < "$SMOLVM_DATA_DIR/machines/$2"; echo "$1 $c $m" > "$SMOLVM_DATA_DIR/machines/$2"; }',
      'case "$1 $2" in',
      '  "machine ls") printf "["; sep=""; for f in "$SMOLVM_DATA_DIR"/machines/*; do [ -e "$f" ] || continue; read -r s c m < "$f"; printf "%s{\\"name\\":\\"%s\\",\\"state\\":\\"%s\\",\\"pid\\":%s,\\"cpus\\":%s,\\"memory_mib\\":%s}" "$sep" "$(basename "$f")" "$s" "$$" "$c" "$m"; sep=","; done; echo "]";;',
      `  "machine create") mkdir -p "$SMOLVM_DATA_DIR/machines"; echo "stopped $8 10" > ${machine};;`,
      `  "machine update") read -r s c m < ${machine}; echo "$s $6 $8" > ${machine};;`,
      '  "machine start") set_state running "$4";;',
      '  "machine stop") set_state stopped "$4";;',
      `  "machine delete") rm ${machine};;`,
      '  "machine exec") shift 2; echo "exec $*";;',
      "esac",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** Writes <root>/computers.json. */
function setComputers(root: string, value: Record<string, unknown>) {
  writeFileSync(join(root, "computers.json"), JSON.stringify(value));
}

function options(root: string, smolvm: string): ComputerOptions {
  return { ...COMPUTER_DEFAULTS, smolvm, stateDir: join(root, "computers") };
}

type Hook = (input: unknown) => Promise<void> | void;

/** Registers the sandbox for a chat in `directory` with fake OpenCode hooks; returns callers for each hook. */
async function hooksFor(
  directory: string,
  root: string,
  watchMs = 0,
  register: typeof registerSandbox = registerSandbox,
  settingsFile?: string,
) {
  const hooks: Record<string, Hook> = {};
  const logged: string[] = [];
  const registration = (name: string) => async (event: string, callback: Hook) => {
    hooks[`${name} ${event}`] = callback;
    return { dispose: async () => undefined };
  };
  const tools: Record<string, { execute: unknown }> = {};
  const ctx = standIn<Plugin.Context>({
    location: { directory },
    shell: { hook: registration("shell") },
    tool: {
      hook: registration("tool"),
      transform: async (change: (editor: unknown) => void) => {
        change({
          add: (tool: { name: string; execute: unknown }) => {
            tools[tool.name] = tool;
          },
        });
        return { dispose: async () => undefined };
      },
    },
    permission: { hook: registration("permission"), assert: async () => undefined },
  });
  const dispose = await register(
    ctx,
    { root, agentsDir: join(root, "agents"), settingsFile },
    { log: (message) => logged.push(message), resolveHost: fakeDns, watchMs },
  );
  disposers.push(dispose);
  const shell = async (cwd: string) => {
    const invocation = {
      command: "ls",
      cwd,
      timeout: 0,
      shell: "/bin/zsh",
      env: { TERM: "xterm", OPENCODE_PASSWORD: "secret" } as Record<string, string | undefined>,
    };
    await hooks["shell create.before"](invocation);
    return invocation;
  };
  const tool = async (name: string, input: unknown) => {
    await hooks["tool execute.before"]({ tool: name, input });
  };
  const permission = async (action: string, resource: string) => {
    const event = {
      action,
      resources: [resource],
      effect: "allow",
      message: undefined as string | undefined,
    };
    await hooks["permission evaluate"](event);
    return event;
  };
  return { shell, tool, permission, tools, logged };
}

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

const calls = (root: string) => readFileSync(join(root, "computers", "calls"), "utf8");
const state = (root: string, id: string) =>
  readFileSync(join(root, "computers", "machines", `tm-${id}`), "utf8")
    .split(" ")[0]
    .trim();

test("an agent's shell runs through the computer shell, started first, with none of OpenCode's variables", async () => {
  const { root, alpha } = layout();
  setComputers(root, { enabled: true, smolvm: fakeSmolvm(root, "works") });
  const { shell, tool, permission, tools } = await hooksFor(alpha, root);
  const invocation = await shell(alpha);
  expect(invocation.shell).toBe(COMPUTER_SHELL);
  expect(invocation.command).toBe("ls");
  expect(invocation.env.OPENCODE_PASSWORD).toBeUndefined();
  expect(invocation.env.TRUSTME_COMPUTER_REFUSE).toBeUndefined();
  expect(invocation.env.TRUSTME_COMPUTER_NAME).toBe("tm-alpha");
  expect(calls(root)).toContain(
    `machine create --name tm-alpha --image ${COMPUTER_DEFAULTS.image} --cpus 2 --mem 768`,
  );
  // The folder read-only, its writable folders over it, created when missing.
  expect(calls(root)).toContain(
    `-v ${alpha}:${alpha}:ro -v ${alpha}/files:${alpha}/files -v ${alpha}/images:${alpha}/images --block-private`,
  );
  expect(existsSync(join(alpha, "files")) && existsSync(join(alpha, "images"))).toBe(true);
  expect(calls(root)).toContain("machine start --name tm-alpha");
  // A second command finds it running.
  await shell(alpha);
  expect(calls(root).match(/machine start/g)).toHaveLength(1);
  // Out of the folder, or a tool off the list: refused before anything runs.
  expect((await shell(root)).env.TRUSTME_COMPUTER_REFUSE).toBe(OUTSIDE_FOLDER);
  await expect(tool("execute", { code: "fetch('http://192.168.50.1')" })).rejects.toThrow(
    "isn't available",
  );
  await expect(tool("read", { path: join(root, "host-secret.txt") })).rejects.toThrow(
    OUTSIDE_FOLDER,
  );
  await tool("read", { path: "notes.txt" });
  // The shell is allowed while computers are on; webfetch is the sandbox's own.
  expect((await permission("shell", "ls")).effect).toBe("allow");
  expect(typeof tools.webfetch.execute).toBe("function");
});

test("a writable folder that is a link keeps the computer from starting", async () => {
  const { root, beta } = layout();
  setComputers(root, { enabled: true, smolvm: fakeSmolvm(root, "works") });
  const gamma = join(root, "agents", "gamma");
  mkdirSync(gamma);
  symlinkSync(beta, join(gamma, "files"));
  const { shell } = await hooksFor(gamma, root);
  expect((await shell(gamma)).env.TRUSTME_COMPUTER_REFUSE).toBe(NOT_STARTED);
  // Refused before smolvm is asked anything.
  expect(existsSync(join(root, "computers", "calls"))).toBe(false);
});

test("a computer that can't start, and a chat outside every agent's folder, get a plain refusal", async () => {
  const { root, alpha } = layout();
  setComputers(root, { enabled: true, smolvm: fakeSmolvm(root, "fails") });
  const broken = await hooksFor(alpha, root);
  expect((await broken.shell(alpha)).env.TRUSTME_COMPUTER_REFUSE).toBe(NOT_STARTED);
  const outside = await hooksFor(root, root);
  const invocation = await outside.shell(root);
  expect(invocation.shell).toBe(COMPUTER_SHELL);
  expect(invocation.env.TRUSTME_COMPUTER_REFUSE).toBe(NO_COMPUTER);
  expect(await outside.permission("shell", "ls")).toMatchObject({
    effect: "deny",
    message: NO_COMPUTER,
  });
});

test("the kill switch denies every shell, stops the running computers, and never runs a command on the host", async () => {
  const { root, alpha } = layout();
  const smolvm = fakeSmolvm(root, "works");
  // No computers.json yet: off.
  const { shell, permission, logged } = await hooksFor(alpha, root, 20);
  expect(await permission("shell", "ls")).toMatchObject({ effect: "deny", message: COMPUTERS_OFF });
  const off = await shell(alpha);
  expect([off.shell, off.env.TRUSTME_COMPUTER_REFUSE]).toEqual([COMPUTER_SHELL, COMPUTERS_OFF]);
  // On without a restart.
  setComputers(root, { enabled: true, smolvm });
  expect((await permission("shell", "ls")).effect).toBe("allow");
  expect((await shell(alpha)).env.TRUSTME_COMPUTER_REFUSE).toBeUndefined();
  expect(state(root, "alpha")).toBe("running");
  // Off again: the watch stops it within a tick, and nothing starts.
  setComputers(root, { enabled: false, smolvm });
  for (let waited = 0; state(root, "alpha") === "running" && waited < 2000; waited += 20)
    await Bun.sleep(20);
  expect(state(root, "alpha")).toBe("stopped");
  expect((await shell(alpha)).env.TRUSTME_COMPUTER_REFUSE).toBe(COMPUTERS_OFF);
  expect(await permission("shell", "ls")).toMatchObject({ effect: "deny", message: COMPUTERS_OFF });
  expect(calls(root).match(/machine start/g)).toHaveLength(1);
  expect(logged).toContain("tm-alpha: stopped, computers are off");
  // A broken file is off too.
  writeFileSync(join(root, "computers.json"), "{");
  expect((await shell(alpha)).env.TRUSTME_COMPUTER_REFUSE).toBe(COMPUTERS_OFF);
});

test("the computer shell passes the command to the computer unread, and keeps a busy mark while it runs", () => {
  const { root, alpha } = layout();
  const smolvm = fakeSmolvm(root, "works");
  const busy = join(root, "busy");
  mkdirSync(busy);
  mkdirSync(join(root, "computers"), { recursive: true });
  const env = {
    PATH: "/usr/bin:/bin",
    SMOLVM_DATA_DIR: join(root, "computers"),
    TRUSTME_COMPUTER_SMOLVM: smolvm,
    TRUSTME_COMPUTER_NAME: "tm-alpha",
    TRUSTME_COMPUTER_BUSY: busy,
  };
  const command = "echo \"$HOME\" 'and' $(whoami); ls ~";
  const output = execFileSync(COMPUTER_SHELL, ["-c", command], {
    cwd: alpha,
    env,
    encoding: "utf8",
  });
  expect(output.trim()).toBe(
    `exec --stream --name tm-alpha -w ${alpha} -e HOME=/root -e LANG=C.UTF-8 -e TERM=dumb -e AGENT=1 -- /bin/sh -c ${command}`,
  );
  expect(spawnSync("ls", [busy], { encoding: "utf8" }).stdout).toBe("");
  const refused = spawnSync(COMPUTER_SHELL, ["-c", "ls"], {
    cwd: alpha,
    env: { ...env, TRUSTME_COMPUTER_REFUSE: "No." },
    encoding: "utf8",
  });
  expect([refused.status, refused.stderr]).toEqual([1, "No.\n"]);
  // The config names this shell too: without the plugin's variables nothing runs.
  const bare = spawnSync(COMPUTER_SHELL, ["-c", "ls"], { cwd: alpha, env: {}, encoding: "utf8" });
  expect([bare.status, bare.stdout]).toEqual([1, ""]);
  expect(readFileSync(join(root, "computers", "calls"), "utf8")).toBe(
    `machine exec --stream --name tm-alpha -w ${alpha} -e HOME=/root -e LANG=C.UTF-8 -e TERM=dumb -e AGENT=1 -- /bin/sh -c ${command}\n`,
  );
});

test("at most three computers run: a fourth stops the longest idle one, or waits for the household to try again", async () => {
  const { root } = layout();
  const smolvm = fakeSmolvm(root, "works");
  const logged: string[] = [];
  const computers = new Computers({ ...options(root, smolvm), idleMs: 60_000 }, (message) =>
    logged.push(message),
  );
  const agent = (id: string) => {
    const folder = join(root, "agents", id);
    mkdirSync(folder, { recursive: true });
    return { id, folder };
  };
  const [a, b, c, d] = [agent("a"), agent("b"), agent("c"), agent("d")];
  const busy = (one: { id: string; folder: string }) =>
    writeFileSync(join(computers.busyDir(one), String(process.pid)), "");
  for (const one of [a, b, c]) {
    computers.touch(one);
    await computers.ensureRunning(one);
    busy(one);
  }
  // Three running, each with a command: the fourth gets the plain message and nothing stops.
  const refused = await computers
    .ensureRunning(d)
    .catch((error: { plain?: string }) => error.plain);
  expect(refused).toBe(ALL_BUSY);
  expect(
    [a, b, c, d].map(
      (one) =>
        existsSync(join(root, "computers", "machines", `tm-${one.id}`)) && state(root, one.id),
    ),
  ).toEqual(["running", "running", "running", false]);
  // b's command ends: d starts in its place.
  rmSync(join(computers.busyDir(b), String(process.pid)));
  await computers.ensureRunning(d);
  expect([a, b, c, d].map((one) => state(root, one.id))).toEqual([
    "running",
    "stopped",
    "running",
    "running",
  ]);
  expect(logged).toContain("tm-b: stopped to make room for tm-d");
  // An idle computer stops; one running a command is kept even when its last start is old.
  rmSync(join(computers.busyDir(a), String(process.pid)));
  await computers.stopIdle(Date.now() + 120_000);
  expect([a, c, d].map((one) => state(root, one.id))).toEqual(["stopped", "running", "stopped"]);
});

test("idle computers are looked for once at the start, then only while one may be running", async () => {
  const { root, alpha } = layout();
  const smolvm = fakeSmolvm(root, "works");
  const agent = { id: "alpha", folder: alpha };
  const lists = () =>
    calls(root)
      .split("\n")
      .filter((line) => line.startsWith("machine ls")).length;
  // One left running by an earlier process is found and stopped.
  const earlier = new Computers(options(root, smolvm), () => undefined);
  await earlier.ensureRunning(agent);
  const computers = new Computers(options(root, smolvm), () => undefined);
  await computers.stopIdle();
  expect(state(root, "alpha")).toBe("stopped");
  // One more look sees that nothing runs; after it, none.
  await computers.stopIdle();
  const looked = lists();
  await computers.stopIdle();
  await computers.stopIdle();
  expect(lists()).toBe(looked);
  // A start is watched again.
  await computers.ensureRunning(agent);
  await computers.stopIdle(Date.now() + options(root, smolvm).idleMs * 2);
  expect(state(root, "alpha")).toBe("stopped");
});

test("every copy of the plugin in one process shares one fleet: one watch, one start queue, one log", async () => {
  const { root, alpha, beta } = layout();
  setComputers(root, { enabled: true, smolvm: fakeSmolvm(root, "works") });
  // OpenCode loads the plugin once per folder it opens; a query makes Bun load a second copy the same way.
  const copy: typeof import("./index") = await import(`./index.ts?copy=${Date.now()}`);
  expect(copy.registerSandbox).not.toBe(registerSandbox);
  const first = await hooksFor(alpha, root);
  const second = await hooksFor(beta, root, 0, copy.registerSandbox);
  expect((await first.shell(alpha)).env.TRUSTME_COMPUTER_REFUSE).toBeUndefined();
  expect((await second.shell(beta)).env.TRUSTME_COMPUTER_REFUSE).toBeUndefined();
  expect(first.logged.filter((line) => line.startsWith("computers on"))).toHaveLength(1);
  expect(second.logged).toEqual([]);
});
test("an agent's writable folders are shared beside files/ and images/, and follow its settings", async () => {
  const { root, alpha, beta } = layout();
  // The machine list as smolvm prints it, with the shares each call left.
  const smolvm = join(root, "sharing-smolvm");
  writeFileSync(
    smolvm,
    `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const dir = process.env.SMOLVM_DATA_DIR, file = dir + "/machine.json", args = process.argv.slice(2);
appendFileSync(dir + "/calls", args.join(" ") + "\\n");
const machine = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
const save = (next) => writeFileSync(file, JSON.stringify(next));
const shares = args.flatMap((arg, at) => {
  if (args[at - 1] !== "-v") return [];
  const [host, guest, mode = "rw"] = arg.split(":");
  return [{ host, guest, mode }];
});
const gone = args.filter((_, at) => args[at - 1] === "--remove-volume").map((arg) => arg.split(":")[0]);
if (args[1] === "ls") console.log(JSON.stringify(machine ? [machine] : []));
if (args[1] === "create") save({ name: args[3], state: "stopped", cpus: 2, memory_mib: 768, shared_folders: shares });
if (args[1] === "start") save({ ...machine, state: "running" });
if (args[1] === "stop") save({ ...machine, state: "stopped" });
if (args[1] === "update") {
  if (machine.state !== "stopped") throw new Error("the machine runs");
  save({ ...machine, shared_folders: [...machine.shared_folders.filter((one) => !gone.includes(one.host)), ...shares] });
}
`,
  );
  chmodSync(smolvm, 0o755);
  setComputers(root, { enabled: true, smolvm });
  const settingsFile = join(root, "trustme-agents.json");
  const set = (writableFolders: string[]) =>
    writeFileSync(settingsFile, JSON.stringify({ agents: { [alpha]: { writableFolders } } }));
  const shared = () => {
    const machine: { state: string; shared_folders: { host: string; mode: string }[] } = JSON.parse(
      readFileSync(join(root, "computers", "machine.json"), "utf8"),
    );
    expect(machine.state).toBe("running");
    expect(machine.shared_folders[0]).toMatchObject({ host: alpha, mode: "ro" });
    return machine.shared_folders
      .slice(1)
      .map((one) => [one.host.slice(alpha.length + 1), one.mode]);
  };
  const base = [
    ["files", "rw"],
    ["images", "rw"],
  ];
  mkdirSync(join(alpha, "Results"));
  symlinkSync(beta, join(alpha, "linked"));
  const { shell, logged } = await hooksFor(alpha, root, 0, registerSandbox, settingsFile);
  await shell(alpha);
  expect(shared()).toEqual(base);
  // Added while it runs: the idle computer restarts with it. Its name is the one on the disk.
  set(["results"]);
  await shell(alpha);
  expect(shared()).toEqual([...base, ["Results", "rw"]]);
  // Nothing that Trustme or the host reads, nothing outside, no link: those stay as they are.
  const refused = [
    "memory",
    "Memory",
    ".claude",
    "AGENTS.md",
    "opencode.json",
    "linked",
    "../beta",
    "a/b",
    "a:b",
    "x".repeat(300),
    "",
    ".",
  ];
  set(["Results", ...refused]);
  await shell(alpha);
  expect(shared()).toEqual([...base, ["Results", "rw"]]);
  for (const name of refused)
    expect(logged).toContain(`tm-alpha: ${JSON.stringify(name)} can't be a writable folder`);
  expect(existsSync(join(alpha, "memory"))).toBe(false);
  // A computer with a command in flight keeps its shares until it stops.
  set([]);
  const running = join(root, "computers", "busy", "tm-alpha", String(process.pid));
  writeFileSync(running, "");
  await shell(alpha);
  expect(shared()).toEqual([...base, ["Results", "rw"]]);
  rmSync(running);
  await shell(alpha);
  expect(shared()).toEqual(base);
});

test("a raised budget resizes a stopped computer before it starts", async () => {
  const { root, alpha } = layout();
  const smolvm = fakeSmolvm(root, "works");
  const computers = new Computers(options(root, smolvm), () => undefined);
  const agent = { id: "alpha", folder: alpha };
  await computers.ensureRunning(agent);
  await computers.stop("tm-alpha");
  computers.options = { ...computers.options, memoryMiB: 1024, cpus: 4 };
  await computers.ensureRunning(agent);
  expect(calls(root)).toContain("machine update --name tm-alpha --cpus 4 --mem 1024");
  expect(readFileSync(join(root, "computers", "machines", "tm-alpha"), "utf8").trim()).toBe(
    "running 4 1024",
  );
});

test("deleting an agent deletes its computer with its disks, even with computers off", async () => {
  const { root, alpha } = layout();
  const smolvm = fakeSmolvm(root, "works");
  const computers = new Computers(options(root, smolvm), () => undefined);
  await computers.ensureRunning({ id: "alpha", folder: alpha });
  computers.touch({ id: "alpha", folder: alpha });
  setComputers(root, { enabled: false, smolvm });
  expect(await removeAgentComputer(root, "alpha")).toBe(true);
  expect(calls(root)).toContain("machine stop --name tm-alpha");
  expect(calls(root)).toContain("machine delete --name tm-alpha -f");
  expect(existsSync(join(root, "computers", "machines", "tm-alpha"))).toBe(false);
  expect(existsSync(join(root, "computers", "busy", "tm-alpha"))).toBe(false);
  // An agent that never had one, and an instance with no computers.json.
  expect(await removeComputer(options(root, smolvm), "beta", () => undefined)).toBe(false);
  rmSync(join(root, "computers.json"));
  expect(await removeAgentComputer(root, "alpha")).toBe(false);
});
