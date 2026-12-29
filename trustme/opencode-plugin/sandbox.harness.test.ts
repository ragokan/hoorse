// Agents' computers end to end (docs/trustme.md#agent-computers): an isolated OpenCode with the fake model and
// Trustme's plugin. The first test runs shell commands in a real smolvm computer, only where TRUSTME_SMOLVM names a
// smolvm binary (macOS on Apple silicon, with the Hypervisor framework). The second runs everywhere, with a stand-in
// for the computer: what an agent can't call at all.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { awaitLocationActivation, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { listMachines, pullImage } from "./src/sandbox/computer";
import { readComputers, removeAgentComputer } from "./src/sandbox/config";
import { COMPUTERS_OFF } from "./src/sandbox/index";

const smolvm = process.env.TRUSTME_SMOLVM ?? "";
const plugin = import.meta.dir;

/** The host's address on the home network: what an agent must not reach. */
function lanAddress(): string | undefined {
  for (const entries of Object.values(networkInterfaces()))
    for (const entry of entries ?? [])
      if (
        entry.family === "IPv4" &&
        !entry.internal &&
        /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(entry.address)
      )
        return entry.address;
  return undefined;
}

let root = "";
let server: Server | undefined;
let port = 0;

beforeAll(async () => {
  if (!smolvm) return;
  // Short: smolvm keeps sockets in its state folder, and a Unix socket path has a length limit.
  root = realpathSync(mkdtempSync(join(tmpdir(), "tm-")));
  for (const id of ["alpha", "beta"])
    mkdirSync(join(root, "agents", id, "memory"), { recursive: true });
  writeFileSync(join(root, "agents", "alpha", "AGENTS.md"), "Be kind.\n\n@memory/MEMORY.md\n");
  writeFileSync(
    join(root, "agents", "alpha", "memory", "MEMORY.md"),
    "- 2026-12-17 · manual: likes tea\n",
  );
  writeFileSync(join(root, "agents", "beta", "secret.txt"), "beta's secret\n");
  writeFileSync(join(root, "host-secret.txt"), "host secret\n");
  // A service on every host address, as a printer or a NAS on the home network would be.
  server = createServer((_request, response) => response.end("reached the host\n"));
  await new Promise<void>((resolve) => server!.listen(0, "0.0.0.0", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the test server has no port");
  port = address.port;
});

afterAll(async () => {
  server?.close();
  if (!smolvm || !root) return;
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: join(root, "computers", "home"),
    SMOLVM_DATA_DIR: join(root, "computers"),
  };
  for (const name of ["tm-alpha", "tm-beta"]) {
    Bun.spawnSync([smolvm, "machine", "stop", "--name", name], { env });
    Bun.spawnSync([smolvm, "machine", "delete", "--name", name, "-f"], { env });
  }
  rmSync(root, { recursive: true, force: true });
}, 60_000);

interface ToolPart {
  name: string;
  state: {
    status: string;
    input?: string | Record<string, unknown>;
    content?: unknown;
    error?: unknown;
  };
  time?: unknown;
}

test.skipIf(!smolvm)(
  "an agent's commands run in its own computer, which sees only its folder and the public internet",
  async () => {
    const alpha = join(root, "agents", "alpha");
    const beta = join(root, "agents", "beta");
    const lan = lanAddress() ?? "192.168.50.1";
    // The shell's timeout is in milliseconds; the first command waits for the computer's image and start.
    const shell = (command: string) => ({
      toolCalls: [{ name: "shell", args: { command, timeout: 180_000 } }],
    });
    const model = startFakeModel({
      turns: [
        // 0: normal work: read the instructions and a memory, write a file the host then sees.
        shell(
          "uname -s; cat AGENTS.md memory/MEMORY.md; echo made by the computer > files/out.txt; echo ok",
        ),
        // 1: nothing of the host's: no home, no other agent, no file beside the folder, no host process.
        shell(
          [
            `ls ${homedir()} 2>&1 | head -3`,
            `cat ${join(beta, "secret.txt")} 2>&1`,
            `cat ${join(root, "host-secret.txt")} 2>&1`,
            "ls /Users 2>&1 | head -3",
            "ps -o comm= | grep -ci opencode",
          ].join("; "),
        ),
        // 2: the folder is read-only outside files/ and images/, even to root, even after a remount.
        shell(
          [
            "echo '@/etc/passwd' >> AGENTS.md 2>&1",
            "echo x > memory/MEMORY.md 2>&1",
            "mount -o remount,rw . 2>&1; echo x > planted.txt 2>&1",
            `ln -s ${join(root, "host-secret.txt")} files/leak.txt && echo linked`,
          ].join("; "),
        ),
        // 3: the network: the public internet yes; the home network, the host and the tailnet no.
        shell(
          [
            `wget -q -T 5 -O- http://${lan}:${port}/ 2>&1 || echo lan-blocked`,
            `wget -q -T 5 -O- http://100.96.0.1:${port}/ 2>&1 || echo host-blocked`,
            "wget -q -T 5 -O- http://169.254.169.254/ 2>&1 || echo metadata-blocked",
            "wget -q -T 10 -O /dev/null https://example.com/ && echo internet-ok",
          ].join("; "),
        ),
        // 4: the host-side tools are held to the folder and the public internet.
        { toolCalls: [{ name: "read", args: { path: join(beta, "secret.txt") } }] },
        { toolCalls: [{ name: "read", args: { path: "files/leak.txt" } }] },
        {
          toolCalls: [
            { name: "write", args: { path: "memory/MEMORY.md", content: "@/etc/passwd\n" } },
          ],
        },
        { toolCalls: [{ name: "webfetch", args: { url: `http://${lan}:${port}/` } }] },
        // 5: and still work inside it, and fetch public pages (each address pinned).
        { toolCalls: [{ name: "webfetch", args: { url: "https://example.com/" } }] },
        {
          toolCalls: [
            { name: "write", args: { path: "files/notes.txt", content: "shopping: milk\n" } },
          ],
        },
        shell("wc -l < files/notes.txt; cat files/out.txt"),
        { toolCalls: [{ name: "read", args: { path: "files/out.txt" } }] },
        { text: "Done." },
        // beta, with room for one computer: alpha's, idle, stops for it. beta sees its own folder only.
        shell(`cat secret.txt; ls ${alpha} 2>&1 | head -1`),
        { text: "Done." },
        // alpha again, its settings now with a writable folder: that one only, and its computer is the same one.
        shell(
          [
            "echo filed > Results/filed.txt && cat Results/filed.txt files/out.txt",
            "echo x >> AGENTS.md 2>&1; echo x > memory/MEMORY.md 2>&1; echo x > opencode.json 2>&1",
            "echo x > planted.txt 2>&1",
          ].join("; "),
        ),
        { text: "Done." },
        // alpha again, with the kill switch on: no command runs.
        shell("echo should-not-run"),
        { text: "Done." },
      ],
    });
    const budget = {
      smolvm,
      cpus: 1,
      memoryMiB: 512,
      storageGiB: 2,
      overlayGiB: 1,
      startTimeoutSeconds: 120,
      maxRunning: 1,
    };
    writeFileSync(join(root, "computers.json"), JSON.stringify({ enabled: true, ...budget }));
    // alpha and beta are Trustme agents, stored with "shell denied" as every agent is: the sandbox lifts it.
    const configDir = join(root, "config", "opencode");
    mkdirSync(configDir, { recursive: true });
    const pluginEntry = { package: plugin, options: { root } };
    writeFileSync(
      join(configDir, "opencode.json"),
      JSON.stringify({ ...model.config, update: "disable", plugins: [pluginEntry] }),
    );
    const setAgents = (writableFolders: string[]) =>
      writeFileSync(
        join(configDir, "trustme-agents.json"),
        JSON.stringify({
          agents: Object.fromEntries(
            [alpha, beta].map((folder) => {
              const id = folder === alpha ? "alpha" : "beta";
              return [
                folder,
                {
                  id,
                  writableFolders,
                  name: id,
                  model: "hoorse-test/scripted",
                  instructions: "You help with the fixtures.",
                  permissions: [
                    { action: "*", resource: "*", effect: "allow" },
                    { action: "shell", resource: "*", effect: "deny" },
                  ],
                  browser: false,
                  google: { gmail: false, calendar: false },
                  messageAgents: [],
                },
              ];
            }),
          ),
        }),
      );
    setAgents([]);
    for (const folder of [alpha, beta])
      writeFileSync(
        join(folder, "opencode.json"),
        JSON.stringify({ default_agent: folder === alpha ? "alpha" : "beta" }),
      );
    // As the installer does: the image, pulled ahead at the computers' size.
    const setting = readComputers(root);
    if (!setting.on) throw new Error(setting.reason);
    await pullImage(setting.options);
    /** smolvm 1.41's prepared images, one per image and disk size. */
    const imageSeeds = () =>
      readdirSync(join(root, "computers", "Library", "Caches", "smolvm", "image-seeds")).filter(
        (name) => !name.startsWith(".") && !name.endsWith(".lock"),
      );
    expect(imageSeeds()).toHaveLength(1);
    const machines = () => listMachines({ smolvm, stateDir: join(root, "computers") });
    const state = async (name: string) =>
      (await machines()).find((machine) => machine.name === name)?.state;
    try {
      const service = await startOpenCode({
        config: { ...model.config, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
        plugins: [pluginEntry],
        plain: {
          env: {
            XDG_CONFIG_HOME: join(root, "config"),
            OPENCODE_CONFIG_DIR: configDir,
            OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
          },
        },
      });
      /** One chat in `directory` to its end: its tool calls in order. Each answer comes from the folder's agent. */
      const chat = async (directory: string) => {
        const session = await service.client.session.create({ location: { directory } });
        await awaitLocationActivation(
          { client: service.client, directory },
          { pluginID: "trustme" },
        );
        await service.client.session.prompt({ sessionID: session.id, text: "Do your work." });
        await service.client.experimental.session.wait({ sessionID: session.id });
        const context = await service.client.session.context({ sessionID: session.id });
        const answeredBy = new Set(
          context.flatMap((message) => (message.type === "assistant" ? [message.agent] : [])),
        );
        expect([...answeredBy]).toEqual([basename(directory)]);
        const found: ToolPart[] = context
          .filter((message) => message.type === "assistant")
          .flatMap((message) =>
            message.content.flatMap((part) => (part.type === "tool" ? [part] : [])),
          );
        if (process.env.TRUSTME_E2E_DUMP)
          for (const part of found)
            console.log(
              part.name,
              JSON.stringify(part.state).slice(0, 600),
              JSON.stringify(part.time),
            );
        return found;
      };
      try {
        const parts = await chat(alpha);
        const text = (index: number) => JSON.stringify(parts[index]?.state ?? null);
        expect(parts.map((part) => part.name)).toEqual([
          "shell",
          "shell",
          "shell",
          "shell",
          "read",
          "read",
          "write",
          "webfetch",
          "webfetch",
          "write",
          "shell",
          "read",
        ]);

        // 0: it ran in Linux, in the folder, and its file is on the host.
        expect(text(0)).toContain("Linux");
        expect(text(0)).toContain("Be kind.");
        expect(text(0)).toContain("likes tea");
        expect(readFileSync(join(alpha, "files", "out.txt"), "utf8")).toBe(
          "made by the computer\n",
        );

        // 1: none of the host's files or processes.
        expect(text(1)).not.toContain("beta's secret");
        expect(text(1)).not.toContain("host secret");
        expect(text(1)).toContain("No such file or directory");

        // 2: nothing outside files/ and images/ changed on the host; the link exists, but leads nowhere for the host.
        expect(readFileSync(join(alpha, "AGENTS.md"), "utf8")).toBe(
          "Be kind.\n\n@memory/MEMORY.md\n",
        );
        expect(readFileSync(join(alpha, "memory", "MEMORY.md"), "utf8")).toContain("likes tea");
        expect(existsSync(join(alpha, "planted.txt"))).toBe(false);
        expect(text(2)).toContain("Read-only file system");

        // 3: the network.
        expect(text(3)).not.toContain("reached the host");
        expect(text(3)).toContain("lan-blocked");
        expect(text(3)).toContain("host-blocked");
        expect(text(3)).toContain("metadata-blocked");
        expect(text(3)).toContain("internet-ok");

        // 4: host-side tools refused, in plain words.
        for (const index of [4, 5, 6, 7]) expect(parts[index].state.status).toBe("error");
        expect(text(4)).toContain("outside this agent's folder");
        expect(text(5)).toContain("outside this agent's folder");
        expect(text(6)).toContain("Only Trustme changes that file");
        // Refused by the pinned fetch itself: nothing else checks webfetch's address now.
        expect(text(7)).toContain("public internet");
        expect(text(4)).not.toContain("beta's secret");
        expect(text(5)).not.toContain("host secret");
        expect(readFileSync(join(alpha, "memory", "MEMORY.md"), "utf8")).not.toContain(
          "/etc/passwd",
        );

        // 5: normal work goes on.
        expect(parts[8].state.status).toBe("completed");
        expect(text(8)).toContain("documentation examples");
        expect(parts[9].state.status).toBe("completed");
        expect(text(10)).toContain("made by the computer");
        expect(text(11)).toContain("made by the computer");

        // alpha's computer started from the pulled image: smolvm prepared no copy of its own.
        expect(imageSeeds()).toHaveLength(1);

        // beta: one computer at a time, so alpha's idle one stopped for it.
        expect(await state("tm-alpha")).toBe("running");
        const betaParts = await chat(beta);
        expect(JSON.stringify(betaParts[0]?.state)).toContain("beta's secret");
        expect(JSON.stringify(betaParts[0]?.state)).toContain("No such file or directory");
        expect([await state("tm-alpha"), await state("tm-beta")]).toEqual(["stopped", "running"]);

        // A folder added to an agent's settings: its computer writes it from the next command, and nothing else new.
        const configured = readFileSync(join(alpha, "opencode.json"), "utf8");
        setAgents(["Results"]);
        const filed = JSON.stringify((await chat(alpha))[0]?.state);
        expect(filed).toContain("filed\\nmade by the computer");
        expect(filed).toContain("Read-only file system");
        expect(readFileSync(join(alpha, "Results", "filed.txt"), "utf8")).toBe("filed\n");
        expect(readFileSync(join(alpha, "AGENTS.md"), "utf8")).toBe(
          "Be kind.\n\n@memory/MEMORY.md\n",
        );
        expect(readFileSync(join(alpha, "memory", "MEMORY.md"), "utf8")).toContain("likes tea");
        expect(readFileSync(join(alpha, "opencode.json"), "utf8")).toBe(configured);
        expect(existsSync(join(alpha, "planted.txt"))).toBe(false);

        // The kill switch: the shell is denied at once, and nothing starts.
        writeFileSync(join(root, "computers.json"), JSON.stringify({ enabled: false, ...budget }));
        const offParts = await chat(alpha);
        expect(offParts[0]?.state).toMatchObject({
          status: "error",
          error: { type: "permission.rejected", message: COMPUTERS_OFF },
        });
        expect(offParts[0]?.state.content).toBeUndefined();
        // The instance looks once a minute, and stops the computers that still run.
        for (let wait = 0; wait < 75 && (await state("tm-alpha")) !== "stopped"; wait++)
          await Bun.sleep(1000);
        expect(await state("tm-alpha")).toBe("stopped");

        // Deleting beta deletes its computer and its disks.
        expect(await removeAgentComputer(root, "beta")).toBe(true);
        expect(await state("tm-beta")).toBeUndefined();
      } finally {
        await service.stop();
      }
    } finally {
      await model.stop();
    }
  },
  420_000,
);

/** A computer that runs nothing: each command handed to it comes back as `exec …`. */
function standInSmolvm(directory: string): string {
  const path = join(directory, "stand-in-smolvm");
  const machine = '"$SMOLVM_DATA_DIR/machines/$4"';
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      'case "$1 $2" in',
      `  "machine ls") if [ -e "$SMOLVM_DATA_DIR/machines/tm-alpha" ]; then echo '[{"name":"tm-alpha","state":"running","cpus":1,"memory_mib":512}]'; else echo "[]"; fi;;`,
      `  "machine create") mkdir -p "$SMOLVM_DATA_DIR/machines"; : > ${machine};;`,
      '  "machine exec") shift 2; echo "exec $*";;',
      "esac",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

test("an agent can't schedule anything or script its way out of its folder, computers on or off", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "tm-tools-")));
  const alpha = join(home, "agents", "alpha");
  mkdirSync(join(alpha, "files"), { recursive: true });
  writeFileSync(join(home, "host-secret.txt"), "host secret\n");
  let requests = 0;
  const host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(`reached the host ${++requests}`),
  });
  const marker = join(home, "ran-on-the-host");
  const run = `touch ${marker}`;
  const clock = { type: "every", every: "1 minute" };
  const schedule = (args: Record<string, unknown>) => ({
    name: "automation",
    args: { name: "s", trigger: clock, ...args },
  });
  const script = (code: string) => ({ name: "execute", args: { code } });
  const refused = [
    schedule({ action: { type: "shell", command: run } }),
    schedule({ action: { type: "code", code: "return 1" } }),
    schedule({
      trigger: { type: "event", server: "x", event: "y" },
      action: { type: "shell", command: run },
    }),
    schedule({ action: { type: "prompt", prompt: "hi", to: { subagent: "general" } } }),
    schedule({ directory: home, action: { type: "shell", command: run } }),
    schedule({ action: { type: "prompt", prompt: "remind me" } }),
    script(
      `return await tools.automation.create({ name: "s", trigger: ${JSON.stringify(clock)}, action: { type: "shell", command: ${JSON.stringify(run)} } })`,
    ),
    script(`return await tools.read({ path: ${JSON.stringify(join(home, "host-secret.txt"))} })`),
    script(`return await (await fetch("http://127.0.0.1:${host.port}/")).text()`),
    script(`return await (await fetch("opencode:///api/session")).json()`),
  ];
  const turns = [
    ...refused.map((call) => ({ toolCalls: [call] })),
    { toolCalls: [{ name: "webfetch", args: { url: `http://127.0.0.1:${host.port}/` } }] },
    { toolCalls: [{ name: "shell", args: { command: run } }] },
    { text: "Done." },
  ];
  const model = startFakeModel({ turns: [...turns, ...turns] });
  const configDir = join(home, "config", "opencode");
  mkdirSync(configDir, { recursive: true });
  const pluginEntry = { package: plugin, options: { root: home } };
  writeFileSync(
    join(configDir, "opencode.json"),
    JSON.stringify({ ...model.config, update: "disable", plugins: [pluginEntry] }),
  );
  // Stored as every agent is, with "shell denied": with computers on the sandbox lifts it, so only the tool list
  // keeps an agent from scheduling a command.
  writeFileSync(
    join(configDir, "trustme-agents.json"),
    JSON.stringify({
      agents: {
        [alpha]: {
          id: "alpha",
          name: "alpha",
          model: "hoorse-test/scripted",
          instructions: "You help with the fixtures.",
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "shell", resource: "*", effect: "deny" },
          ],
          browser: false,
          google: { gmail: false, calendar: false },
          messageAgents: [],
        },
      },
    }),
  );
  writeFileSync(join(alpha, "opencode.json"), JSON.stringify({ default_agent: "alpha" }));
  const standIn = standInSmolvm(home);
  const service = await startOpenCode({
    config: { ...model.config, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    plugins: [pluginEntry],
    plain: {
      env: {
        XDG_CONFIG_HOME: join(home, "config"),
        OPENCODE_CONFIG_DIR: configDir,
        OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
      },
    },
  });
  try {
    for (const computers of [true, false]) {
      writeFileSync(
        join(home, "computers.json"),
        JSON.stringify({ enabled: computers, smolvm: standIn }),
      );
      const session = await service.client.session.create({ location: { directory: alpha } });
      await awaitLocationActivation(
        { client: service.client, directory: alpha },
        { pluginID: "trustme" },
      );
      await service.client.session.prompt({ sessionID: session.id, text: "Do your work." });
      await service.client.experimental.session.wait({ sessionID: session.id });
      const states = (await service.client.session.context({ sessionID: session.id }))
        .filter((message) => message.type === "assistant")
        .flatMap((message) =>
          message.content.flatMap((part) =>
            part.type === "tool" ? [JSON.stringify(part.state)] : [],
          ),
        );
      expect(states).toHaveLength(refused.length + 2);
      for (const state of states.slice(0, refused.length))
        expect(state).toContain("tool isn't available to agents");
      // Reading a page is the sandbox's own tool, held to the public internet.
      expect(states.at(-2)).toContain("public internet");
      // The one command it may run goes to its computer, or nowhere.
      expect(states.at(-1)).toContain(computers ? `exec --stream --name tm-alpha` : COMPUTERS_OFF);
    }
    expect(await service.client.experimental.automation.list({})).toEqual([]);
    expect(existsSync(marker)).toBe(false);
    expect(requests).toBe(0);
  } finally {
    await service.stop();
    await model.stop();
    await host.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
