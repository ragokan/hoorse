import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOST_POOL_URL,
  LIVE_OC_PLUGIN,
  TRUSTME_OPENCODE_LABEL,
  TRUSTME_OPENCODE_PORT,
  instanceEnvironment,
  instanceFiles,
  instancePaths,
  openCodeConfig,
  writeInstance,
} from "./config";

const options = {
  root: "/srv/fixture/.trustme",
  checkout: "/srv/fixture/.trustme/hoorse",
  ocPlugin: "/srv/fixture/coding/hoorse-live/packages/oc-plugin",
  opencode: "/srv/fixture/.opencode/bin/opencode",
  path: "/usr/bin:/bin",
  password: "fixture-password",
};

test("the service's environment puts every OpenCode root inside the instance and never owns a pool", () => {
  const env = instanceEnvironment(options);
  for (const key of [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "OPENCODE_CONFIG_DIR",
    "OPENCODE_DB",
  ]) {
    expect([key, env[key]!.startsWith(`${options.root}/`)]).toEqual([key, true]);
  }
  expect(env.OPENCODE_CONFIG_DIR).toBe(join(env.XDG_CONFIG_HOME!, "opencode"));
  expect(env.OPENCODE_IMPROVED_CC_PROXY_OWNER).toBe("0");
  expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
  expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
  expect(Object.values(env).some((value) => value.includes(".cc-proxy"))).toBe(false);
});

test("opencode.json loads the host's live opencode-improved and Trustme's plugin from Trustme's checkout, with the instance's cc-proxy root", () => {
  const config = openCodeConfig(options);
  expect(config.plugins.map((plugin) => plugin.package)).toEqual([
    options.ocPlugin,
    join(options.checkout, "trustme", "opencode-plugin"),
  ]);
  expect(config.plugins[0]!.options).toEqual({
    ccProxyRoot: instancePaths(options.root).ccProxyRoot,
  });
  // Plugins come from local checkouts only: nothing is fetched by URL.
  expect(JSON.stringify(config)).not.toMatch(/https?:|git\+|github/);
});

test("service.json is loopback on the instance's own port, and cc-proxy reaches the host's pool", () => {
  const files = instanceFiles(options);
  const paths = instancePaths(options.root);
  expect(JSON.parse(files[join(paths.configDir, "service.json")]!)).toEqual({
    hostname: "127.0.0.1",
    port: TRUSTME_OPENCODE_PORT,
    password: "fixture-password",
  });
  expect(JSON.parse(files[join(paths.ccProxyRoot, "config.json")]!)).toEqual({
    remotePool: { url: HOST_POOL_URL },
  });
  expect(TRUSTME_OPENCODE_PORT).not.toBe(49374);
  expect(() => instanceFiles({ ...options, root: "relative" })).toThrow(/absolute/);
  expect(() => instanceFiles({ ...options, ocPlugin: "relative" })).toThrow(/absolute/);
});

test("the launchd agent runs serve --service with that environment and nothing else", () => {
  const plist = instanceFiles(options)[instancePaths(options.root).plist]!;
  expect(plist).toContain(`<key>Label</key><string>${TRUSTME_OPENCODE_LABEL}</string>`);
  expect(plist).toContain(
    `<string>${options.opencode}</string><string>serve</string><string>--service</string>`,
  );
  for (const [key, value] of Object.entries(instanceEnvironment(options)))
    expect(plist).toContain(`<key>${key}</key><string>${value}</string>`);
  expect(plist).not.toContain(options.password);
  if (process.platform === "darwin") {
    const lint = spawnSync("plutil", ["-lint", "-"], { input: plist, encoding: "utf8" });
    expect(lint.status).toBe(0);
  }
});

test("writeInstance writes private folders and files, and keeps the service password", async () => {
  const root = await mkdtemp(join(tmpdir(), "trustme-instance-"));
  try {
    const { password: _, ...rest } = options;
    const first = writeInstance({ ...rest, root });
    const paths = instancePaths(root);
    for (const path of Object.keys(first))
      expect([path, (await stat(path)).mode & 0o777]).toEqual([path, 0o600]);
    for (const dir of [root, paths.home, paths.configDir, paths.state, paths.ccProxyRoot])
      expect([dir, (await stat(dir)).mode & 0o777]).toEqual([dir, 0o700]);
    const service = join(paths.configDir, "service.json");
    const password = JSON.parse(await readFile(service, "utf8")).password;
    expect(password.length).toBeGreaterThan(30);
    writeInstance({ ...rest, root });
    expect(JSON.parse(await readFile(service, "utf8")).password).toBe(password);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the command defaults to the host's live opencode-improved under the login home", async () => {
  const home = await mkdtemp(join(tmpdir(), "trustme-home-"));
  try {
    const root = join(home, ".trustme");
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "config.ts"), "--root", root, "--checkout", join(root, "hoorse")],
      {
        env: { ...process.env, HOME: home },
        encoding: "utf8",
      },
    );
    expect(run.status).toBe(0);
    const config = JSON.parse(
      await readFile(join(instancePaths(root).configDir, "opencode.json"), "utf8"),
    );
    expect(config.plugins[0].package).toBe(join(home, ...LIVE_OC_PLUGIN));
    expect(config.plugins[1].package).toBe(join(root, "hoorse", "trustme", "opencode-plugin"));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("no coding OpenCode config names Trustme's plugin", async () => {
  const repo = join(import.meta.dir, "..", "..");
  for (const file of ["scripts/opencode/config.ts", "scripts/opencode/opencode.jsonc.in"]) {
    expect([
      file,
      (await readFile(join(repo, file), "utf8")).toLowerCase().includes("trustme"),
    ]).toEqual([file, false]);
  }
});
