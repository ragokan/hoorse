import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bootstrapInstance,
  instanceOptionsFrom,
  loadGenerator,
  parseBootstrapArgs,
  type BootstrapOptions,
  type InstanceGenerator,
} from "./bootstrap";
import { instancePaths } from "../instance/config";
import { fakeSmolvm } from "./test/fakes/smolvm";

const GENERATOR = `// Minimal stand-in for trustme/instance/config.ts with the same exported surface.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export const TRUSTME_OPENCODE_LABEL = "com.ragokan.trustme-opencode";
export function instancePaths(root) {
  const opencode = join(root, "opencode");
  return {
    home: join(root, "home"), config: join(opencode, "config"), data: join(opencode, "data"),
    state: join(opencode, "state"), cache: join(opencode, "cache"),
    configDir: join(opencode, "config", "opencode"), db: join(opencode, "data", "opencode.db"),
    ccProxyRoot: join(root, "cc-proxy"), plist: join(root, "launchd", TRUSTME_OPENCODE_LABEL + ".plist"),
  };
}
export function instanceFiles(options) {
  const paths = instancePaths(options.root);
  const json = (value) => JSON.stringify(value, null, 2) + "\\n";
  return {
    [join(paths.configDir, "opencode.json")]: json({ plugins: [options.ocPlugin, join(options.checkout, "trustme/opencode-plugin")], ccProxyPath: options.ccProxyPath ?? null, neon: options.neon ?? null, imageProvider: options.imageProvider ?? null }),
    [join(paths.configDir, "service.json")]: json({ hostname: "127.0.0.1", port: 49375, password: options.password }),
    [join(paths.ccProxyRoot, "config.json")]: json({ remotePool: { url: "http://127.0.0.1:7476" } }),
    [paths.plist]: "<plist><dict><key>Label</key><string>" + TRUSTME_OPENCODE_LABEL + "</string><key>OC</key><string>" + (options.ccProxyPath ?? "") + "</string><key>CL</key><string>" + (options.claudePath ?? "") + "</string></dict></plist>\\n",
  };
}
function providers(root) {
  const path = join(root, "providers.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}
export function readNeonProvider(root) {
  return providers(root).google;
}
export function readImageProvider(root) {
  return providers(root).aigateway;
}
export function writeInstance(options) {
  const paths = instancePaths(options.root);
  const service = join(paths.configDir, "service.json");
  const password = existsSync(service) ? JSON.parse(readFileSync(service, "utf8")).password : "generated-password";
  const files = instanceFiles({ ...options, password });
  mkdirSync(join(paths.ccProxyRoot, "secrets"), { recursive: true, mode: 0o700 });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: 0o600 });
  }
  return files;
}
`;

interface FakeLaunchctl {
  dir: string;
  stateDir: string;
  env: NodeJS.ProcessEnv;
  running(label: string): boolean;
  commands(): string[];
}

interface Fixture {
  root: string;
  checkout: string;
  ocPlugin: string;
  home: string;
  prefix: string;
  fake: FakeLaunchctl;
  fakeGenerator: string;
}

function writeFake(source: string, dest: string): void {
  const text = readFileSync(source, "utf8").replace(/^#!.*/, `#!${process.execPath}`);
  writeFileSync(dest, text);
  chmodSync(dest, 0o755);
}

const LABEL = "com.ragokan.trustme-opencode";

/** A program that answers --version as OpenCode does. */
function openCode(file: string, version: string): void {
  writeFileSync(file, `#!/bin/sh\necho "opencode v${version}"\n`);
  chmodSync(file, 0o755);
}

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "trustme-bootstrap-test-"));
  const checkout = join(root, "checkout");
  const ocPlugin = join(root, "oc-plugin");
  const home = join(root, "home");
  const binDir = join(root, "fake-bin");
  const stateDir = join(root, "fake-launchctl-state");
  mkdirSync(join(checkout, "trustme/instance"), { recursive: true });
  mkdirSync(join(checkout, "trustme/opencode-plugin"), { recursive: true });
  mkdirSync(ocPlugin, { recursive: true });
  mkdirSync(join(root, "opencode-bin"), { recursive: true });
  openCode(join(root, "opencode-bin/opencode"), "2.7.0");
  mkdirSync(join(home, ".cache/hoorse/tools"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(root, ".cc-proxy/secrets"), { recursive: true });
  writeFileSync(join(root, ".cc-proxy/secrets/remote-key"), "pool-key-value\n");
  writeFake(join(import.meta.dir, "test/fakes/launchctl"), join(binDir, "launchctl"));
  const fakeGenerator = join(checkout, "trustme/instance/config.ts");
  writeFileSync(fakeGenerator, GENERATOR);
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${binDir}:${process.env.PATH}`,
    FAKE_LAUNCHCTL_DIR: stateDir,
  };
  return {
    root,
    checkout,
    ocPlugin,
    home,
    prefix: join(root, "trustme"),
    fake: {
      dir: binDir,
      stateDir,
      env,
      running: (label) => existsSync(join(stateDir, "running", label)),
      commands: () => {
        const file = join(stateDir, "commands.log");
        return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
      },
    },
    fakeGenerator,
  };
}

function optionsFor(f: Fixture, extra: Partial<BootstrapOptions> = {}): BootstrapOptions {
  return {
    root: f.prefix,
    checkout: f.checkout,
    ocPlugin: f.ocPlugin,
    opencode: join(f.root, "opencode-bin/opencode"),
    ccProxyPath: join(f.home, ".local/bin/cc-proxy"),
    claudePath: join(f.home, ".local/bin/claude"),
    poolKeySource: join(f.root, ".cc-proxy/secrets/remote-key"),
    restart: false,
    dryRun: false,
    home: f.home,
    launchAgentsDir: join(f.home, "Library/LaunchAgents"),
    env: f.fake.env,
    ...extra,
  };
}

describe("trustme instance bootstrap", () => {
  test("parses defaults from the login home", () => {
    const options = parseBootstrapArgs(["--dry-run"], "/Users/alex");
    expect(options.root).toBe("/Users/alex/.trustme");
    expect(options.checkout).toBe("/Users/alex/.trustme/hoorse");
    expect(options.ocPlugin).toBe("/Users/alex/.trustme/hoorse/packages/oc-plugin");
    // The installed plist may name another.
    expect(options.opencode).toBeUndefined();
    expect(options.poolKeySource).toBe("/Users/alex/.cc-proxy/secrets/remote-key");
    expect(options.dryRun).toBe(true);
  });

  test("the instance's PATH keeps ~/.bun/bin: an AOT OpenCode and the plugin's source Claude launcher need bun", () => {
    const f = fixture();
    try {
      const opts = optionsFor(f);
      const generator: InstanceGenerator = {
        TRUSTME_OPENCODE_LABEL: "",
        instancePaths,
        instanceFiles() {
          throw new Error("not used by this test");
        },
        writeInstance() {
          throw new Error("not used by this test");
        },
      };
      const path = instanceOptionsFrom(opts, generator, "pw").path;
      expect(String(path).split(":")).toContain(join(opts.home, ".bun/bin"));
      // A new host runs Trustme's own OpenCode binary, never the host's: an upgrade there doesn't move the instance.
      const fresh = instanceOptionsFrom({ ...opts, opencode: undefined }, generator, "pw");
      expect(fresh.opencode).toBe(join(opts.root, "opencode/bin/opencode"));
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("--dry-run prints the plan and writes nothing", async () => {
    const f = fixture();
    try {
      const result = await bootstrapInstance(optionsFor(f, { dryRun: true }));
      expect(result.code).toBe(0);
      const text = result.lines.join("\n");
      expect(text).toContain("would write ");
      expect(text).toContain("launchctl bootstrap");
      expect(existsSync(f.prefix)).toBe(false);
      // Only the read-only launchctl print probe ran; nothing was bootstrapped.
      expect(f.fake.commands().every((line) => line.startsWith("print "))).toBe(true);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("fresh install writes files (0600), copies the pool key, installs the plist, starts the job; a second run changes nothing but pulls the computers' image", async () => {
    const f = fixture();
    try {
      const opts = optionsFor(f);
      const first = await bootstrapInstance(opts);
      expect(first.code).toBe(0);
      expect(first.lines.join("\n")).toContain("started com.ragokan.trustme-opencode");
      expect(first.lines.at(-1)).toBe("computers off (no computers.json): no image to pull");
      // Before the instance starts, so the plugin's first load finds a compiled launcher.
      expect(first.lines[0]).toBe("claude-launcher: this oc-plugin has no compiled launcher");
      const root = opts.root;
      const opencodeConfig = join(root, "opencode/config/opencode/opencode.json");
      expect(JSON.parse(readFileSync(opencodeConfig, "utf8")).ccProxyPath).toBe(opts.ccProxyPath);
      expect(statSync(opencodeConfig).mode & 0o777).toBe(0o600);
      const service = JSON.parse(
        readFileSync(join(root, "opencode/config/opencode/service.json"), "utf8"),
      );
      expect(service.password).toBe("generated-password");
      expect(readFileSync(join(root, "cc-proxy/secrets/pool-key"), "utf8")).toBe(
        "pool-key-value\n",
      );
      expect(statSync(join(root, "cc-proxy/secrets/pool-key")).mode & 0o777).toBe(0o600);
      const plist = join(f.home, "Library/LaunchAgents/com.ragokan.trustme-opencode.plist");
      expect(readFileSync(plist, "utf8")).toContain(opts.ccProxyPath!);
      expect(readFileSync(plist, "utf8")).toContain(opts.claudePath!);
      expect(f.fake.running("com.ragokan.trustme-opencode")).toBe(true);
      expect(existsSync(join(root, "launchd/com.ragokan.trustme-opencode.plist"))).toBe(true);

      const commandsAfterFirst = f.fake.commands();
      const smolvm = fakeSmolvm(f.root);
      writeFileSync(
        join(root, "computers.json"),
        JSON.stringify({ enabled: true, smolvm: smolvm.path }),
      );
      const second = await bootstrapInstance(opts);
      expect(second.code).toBe(0);
      expect(second.lines.join("\n")).toContain("up to date");
      expect(second.lines.at(-1)).toStartWith("pulled alpine:3.22 for 8 GiB computers in ");
      expect(smolvm.calls()).toHaveLength(1);
      const added = f.fake.commands().slice(commandsAfterFirst.length);
      expect(added.every((line) => line.startsWith("print "))).toBe(true);
      expect(added.length).toBe(1);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("Neon and the image provider in providers.json reach the generator", async () => {
    const f = fixture();
    try {
      const opts = optionsFor(f);
      mkdirSync(opts.root, { recursive: true });
      writeFileSync(
        join(opts.root, "providers.json"),
        JSON.stringify({
          google: { apiKey: "neon-key" },
          aigateway: { baseURL: "https://image.example.test", apiKey: "image-key" },
        }),
      );
      expect((await bootstrapInstance(opts)).code).toBe(0);
      const config = JSON.parse(
        readFileSync(join(opts.root, "opencode/config/opencode/opencode.json"), "utf8"),
      );
      expect(config.neon).toEqual({ apiKey: "neon-key" });
      expect(config.imageProvider).toEqual({
        baseURL: "https://image.example.test",
        apiKey: "image-key",
      });
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("a changed option is refused while running unless --restart", async () => {
    const f = fixture();
    try {
      const opts = optionsFor(f);
      expect((await bootstrapInstance(opts)).code).toBe(0);
      const changed = optionsFor(f, { ccProxyPath: join(f.home, ".local/bin/cc-proxy-2") });
      const refused = await bootstrapInstance(changed);
      expect(refused.code).toBe(3);
      expect(refused.lines.join("\n")).toContain("pass --restart");
      expect(
        JSON.parse(readFileSync(join(opts.root, "opencode/config/opencode/opencode.json"), "utf8"))
          .ccProxyPath,
      ).toBe(opts.ccProxyPath);
      const restarted = await bootstrapInstance({ ...changed, restart: true });
      expect(restarted.code).toBe(0);
      expect(
        JSON.parse(readFileSync(join(opts.root, "opencode/config/opencode/opencode.json"), "utf8"))
          .ccProxyPath,
      ).toBe(changed.ccProxyPath);
      expect(f.fake.running("com.ragokan.trustme-opencode")).toBe(true);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("files that match while not loaded start the job without rewriting; no pool key source warns", async () => {
    const f = fixture();
    try {
      const opts = optionsFor(f, { poolKeySource: join(f.root, "missing-key") });
      const first = await bootstrapInstance(opts);
      expect(first.code).toBe(0);
      expect(first.lines.join("\n")).toContain("warning: no pool key");
      expect(existsSync(join(opts.root, "cc-proxy/secrets/pool-key"))).toBe(false);
      // The missing key still counts as a difference on the next run; create it, then unload the fake job.
      writeFileSync(join(opts.root, "cc-proxy/secrets/pool-key"), "k");
      rmSync(join(f.fake.stateDir, "running", "com.ragokan.trustme-opencode"));
      const before = f.fake.commands().length;
      const second = await bootstrapInstance(opts);
      expect(second.code).toBe(0);
      expect(second.lines.join("\n")).toContain("started com.ragokan.trustme-opencode");
      expect(f.fake.commands().slice(before).join("\n")).toContain("bootstrap");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test('the installed browser settings stay when a run doesn\'t name them, and "" removes the person', async () => {
    const f = fixture();
    try {
      const { instanceFiles } = await import(join(import.meta.dir, "../instance/config.ts"));
      const generator: InstanceGenerator = {
        ...(await loadGenerator(f.checkout)),
        instanceFiles,
      };
      const configFile = join(f.prefix, "opencode/config/opencode/opencode.json");
      const generated = (extra: Partial<BootstrapOptions> = {}): string =>
        generator.instanceFiles(instanceOptionsFrom(optionsFor(f, extra), generator, "secret"))[
          configFile
        ];
      const browser = { ardiaHome: "/Users/fixture", ardiaBinary: "/Users/fixture/bin/ardia" };
      const plugins = (text: string): { options?: unknown }[] => JSON.parse(text).plugins;
      mkdirSync(join(configFile, ".."), { recursive: true });
      writeFileSync(
        configFile,
        JSON.stringify({
          plugins: [
            "-one",
            { package: "two", options: { root: f.prefix, browserPerson: "alex", ...browser } },
          ],
        }),
      );
      expect(plugins(generated())).toContainEqual(
        expect.objectContaining({ options: { root: f.prefix, browserPerson: "alex", ...browser } }),
      );
      expect(plugins(generated({ browserPerson: "sam" }))).toContainEqual(
        expect.objectContaining({ options: { root: f.prefix, browserPerson: "sam", ...browser } }),
      );
      expect(plugins(generated({ browserPerson: "" }))).toContainEqual(
        expect.objectContaining({ options: { root: f.prefix, ...browser } }),
      );
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  /** A host as it can be: the real generator, an old `opencode` beside the `opencode-aot` its plist runs, and values set by hand. */
  async function handSetHost() {
    const f = fixture();
    const real = join(import.meta.dir, "../instance/config.ts");
    writeFileSync(f.fakeGenerator, `export * from ${JSON.stringify(real)};\n`);
    const bin = join(f.prefix, "opencode/bin");
    mkdirSync(bin, { recursive: true });
    openCode(join(bin, "opencode"), "2.6.3");
    openCode(join(bin, "opencode-aot"), "2.7.0");
    const own = join(f.root, "own");
    mkdirSync(own);
    for (const name of ["cc-proxy", "claude"]) openCode(join(own, name), "1.0.0");
    const unnamed = { opencode: undefined, ccProxyPath: undefined, claudePath: undefined };
    const options = (extra: Partial<BootstrapOptions> = {}) =>
      optionsFor(f, { ...unnamed, ...extra });
    const first = options({
      opencode: join(bin, "opencode-aot"),
      ccProxyPath: join(own, "cc-proxy"),
      claudePath: join(own, "claude"),
    });
    expect((await bootstrapInstance(first)).code).toBe(0);
    const plist = join(f.home, `Library/LaunchAgents/${LABEL}.plist`);
    const configDir = join(f.prefix, "opencode/config/opencode");
    const pool = join(f.prefix, "cc-proxy/config.json");
    const edit = (file: string, from: string, to: string) => {
      const text = readFileSync(file, "utf8");
      expect(text).toContain(from);
      writeFileSync(file, text.replace(from, to));
    };
    return { f, bin, own, options, plist, configDir, pool, edit };
  }

  test("a run keeps the OpenCode, cc-proxy, claude, PATH and pool the host runs, whatever else lies beside them", async () => {
    const { f, bin, own, options, plist, pool, edit } = await handSetHost();
    try {
      // The defaults it must not fall back to.
      mkdirSync(join(f.home, ".local/bin"), { recursive: true });
      for (const name of ["cc-proxy", "claude"])
        openCode(join(f.home, ".local/bin", name), "1.0.0");
      const local = join(f.home, ".local/bin");
      edit(plist, `<string>${bin}:${local}:`, `<string>/opt/mine/bin:${local}:${bin}:`);
      edit(pool, "http://127.0.0.1:7476", "http://127.0.0.1:7999");
      const before = readFileSync(plist, "utf8");
      const again = await bootstrapInstance(options({ restart: true }));
      expect([again.code, again.lines]).toEqual([
        0,
        expect.arrayContaining([`OpenCode 2.7.0: ${bin}/opencode-aot`]),
      ]);
      expect(readFileSync(plist, "utf8")).toBe(before);
      expect(before).toContain(`<string>${bin}/opencode-aot</string>`);
      for (const name of ["cc-proxy", "claude"])
        expect(before).toContain(`${own}/${name}</string>`);
      expect(readFileSync(pool, "utf8")).toContain("7999");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("what a run does change in the installed files is named first, without secrets", async () => {
    const { f, bin, options, plist, configDir, edit } = await handSetHost();
    try {
      openCode(join(bin, "opencode-next"), "2.7.0");
      edit(plist, "<string>WARN</string>", "<string>DEBUG</string>");
      edit(plist, "<key>LANG</key>", "<key>MY_PAT</key><string>hidden-1</string><key>LANG</key>");
      edit(
        plist,
        "<key>RunAtLoad</key>",
        "<key>Nice</key><integer>5</integer><key>RunAtLoad</key>",
      );
      edit(join(configDir, "opencode.json"), '"todo": true', '"todo": false, "apiKey": "hidden-2"');
      edit(join(configDir, "service.json"), "49375", "49999");
      const named = options({ opencode: join(bin, "opencode-next") });
      const text = plist.replace(/^/, "in ");
      const wanted = [
        `${text}: ProgramArguments[0]: "${bin}/opencode-aot" → "${bin}/opencode-next"`,
        `${text}: EnvironmentVariables.OPENCODE_LOG_LEVEL: "DEBUG" → "WARN"`,
        `${text}: EnvironmentVariables.MY_PAT: (not shown) → (not set)`,
        `${text}: Nice: 5 → (not set)`,
        `in ${configDir}/opencode.json: experimental.todo: false → true`,
        `in ${configDir}/opencode.json: experimental.apiKey: (not shown) → (not set)`,
        `in ${configDir}/service.json: port: 49999 → 49375`,
      ];
      const planned = await bootstrapInstance({ ...named, dryRun: true });
      const changes = planned.lines.filter((line) => line.startsWith("would change "));
      expect(changes.toSorted()).toEqual(wanted.map((line) => `would change ${line}`).toSorted());
      const refused = await bootstrapInstance(named);
      expect([refused.code, refused.lines]).toEqual([
        3,
        expect.arrayContaining(wanted.map((line) => `  ${line}`)),
      ]);
      const done = await bootstrapInstance({ ...named, restart: true });
      expect(done.lines).toEqual(expect.arrayContaining(wanted.map((line) => `changed ${line}`)));
      for (const { lines } of [planned, refused, done])
        expect(lines.join("\n")).not.toContain("hidden-");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("an OpenCode older than the tested one, or one that says no version, is refused before anything changes", async () => {
    const { f, bin, options, plist, edit } = await handSetHost();
    try {
      const before = readFileSync(plist, "utf8");
      const commands = f.fake.commands().length;
      const old = options({ opencode: join(bin, "opencode"), restart: true });
      await expect(bootstrapInstance(old)).rejects.toThrow(
        `OpenCode ${bin}/opencode is 2.6.3, older than 2.7.0`,
      );
      expect(readFileSync(plist, "utf8")).toBe(before);
      expect(f.fake.commands()).toHaveLength(commands);
      // The plist's own, when it is the old one.
      edit(plist, "opencode-aot</string>", "opencode</string>");
      await expect(bootstrapInstance(options({ dryRun: true }))).rejects.toThrow("is 2.6.3, older");
      writeFileSync(join(bin, "opencode"), "#!/bin/sh\n");
      await expect(bootstrapInstance(options())).rejects.toThrow("doesn't say its version");
      // A plist it can't read names nothing to keep.
      writeFileSync(plist, "bplist00");
      await expect(bootstrapInstance(options())).rejects.toThrow("plutil -convert xml1");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("a missing OpenCode binary fails with a clear error", async () => {
    const f = fixture();
    try {
      await expect(
        bootstrapInstance(optionsFor(f, { opencode: join(f.root, "nope"), dryRun: true })),
      ).rejects.toThrow(/OpenCode not found/);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test("a missing oc-plugin fails with a clear error", async () => {
    const f = fixture();
    try {
      await expect(
        bootstrapInstance(optionsFor(f, { ocPlugin: join(f.root, "nope"), dryRun: true })),
      ).rejects.toThrow(/oc-plugin not found/);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
