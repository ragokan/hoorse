import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as hoorseVersion from "../packages/protocol/src/opencode-version.js";
import * as pluginVersion from "hoorse-oc-plugin/opencode-version";

test("Hoorse uses oc-plugin's OpenCode version contract", () => {
  expect(hoorseVersion.TESTED_OPENCODE_VERSION).toBe(pluginVersion.TESTED_OPENCODE_VERSION);
  expect(hoorseVersion.parseOpenCodeVersion).toBe(pluginVersion.parseOpenCodeVersion);
  expect(hoorseVersion.compareOpenCodeVersion).toBe(pluginVersion.compareOpenCodeVersion);
});

// A host's live Hoorse checkout, rebuilt as a fixture: a clean Git repository for ragokan/hoorse
// with an installed (ignored) node_modules and generated plugin validators. Each test changes one
// fact about it.
const fixtures: string[] = [];
beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});
afterAll(() => Promise.all(fixtures.map((dir) => rm(dir, { recursive: true, force: true }))));

const poolPin = "a".repeat(40);

async function host(
  options: { remote?: string; modules?: boolean; pool?: boolean; aot?: boolean } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "plugin-checkout-"));
  fixtures.push(home);
  const checkout = join(home, "coding/hoorse-live");
  const plugin = join(checkout, "packages/oc-plugin");
  await mkdir(plugin, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", checkout, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", options.remote ?? "https://github.com/ragokan/hoorse.git");
  await writeFile(join(checkout, ".gitignore"), "node_modules/\naot/\n");
  await writeFile(join(checkout, "package.json"), "{}\n");
  await writeFile(join(plugin, "package.json"), '{"name":"hoorse-oc-plugin"}\n');
  await writeFile(
    join(checkout, "bun.lock"),
    `{"packages":{"cc-proxy":["cc-proxy@git+https://ragokan@github.com/ragokan/cc-proxy.git#${poolPin}",{},"${poolPin}"]}}
`,
  );
  git("add", "-A");
  git("commit", "-q", "-m", "pin");
  if (options.aot !== false) {
    await mkdir(join(plugin, "aot"));
    await writeFile(join(plugin, "aot/.stamp"), "stamp\n");
  }
  if (options.modules !== false) await mkdir(join(checkout, "node_modules"));
  const pool = join(checkout, "node_modules/cc-proxy");
  if (options.modules !== false && options.pool !== false) {
    await mkdir(pool);
    await writeFile(
      join(pool, "package.json"),
      JSON.stringify({
        name: "cc-proxy",
        exports: {
          ".": "./index.ts",
          "./control": "./control.ts",
          "./package.json": "./package.json",
        },
      }),
    );
    await writeFile(join(pool, "index.ts"), "export {};\n");
    await writeFile(join(pool, "control.ts"), "export {};\n");
    await writeFile(join(pool, ".bun-tag"), poolPin + "\n");
  }
  return { home, checkout, plugin, pool, git, sha: git("rev-parse", "HEAD") };
}

test("generated config needs only the pinned plugin checkout for the in-process cc-proxy", async () => {
  const { openCodeConfig } = await import("./opencode/config");
  const fixture = await host();
  const config = await openCodeConfig(fixture.home, fixture.sha);
  expect(config.plugins).toEqual([
    {
      package: join(fixture.home, "coding/hoorse-live/packages/oc-plugin"),
      options: {
        ccProxyRoot: join(fixture.home, ".cc-proxy"),
        ccProxyPath: join(fixture.home, ".local/bin/cc-proxy"),
        ccProxyUrl: "http://127.0.0.1:7474",
        ccProxyHelperHome: join(fixture.home, ".cc-proxy/helper"),
        // The Board's settings file: the user's GitHub token and the owners it is limited to.
        boardEnvFile: join(fixture.home, ".config/hoorse/.env"),
        boardTokenKey: "HOORSE_BOARD_GITHUB_TOKEN",
        boardOwnersKey: "HOORSE_BOARD_OWNERS",
      },
    },
  ]);
  expect(config).not.toHaveProperty("automations");
  expect(config.experimental).not.toHaveProperty("automations");
  expect(config.experimental).not.toHaveProperty("schedules");
  expect(config.experimental.todo).toBe(true);
  expect(config.experimental).not.toHaveProperty("shell_timeout_background");
  expect(config.experimental).not.toHaveProperty("background_compaction");
  expect(config.experimental).not.toHaveProperty("mcp_events");
  expect(config.experimental).not.toHaveProperty("part_rows");
  expect(config.mcp.timeout).toEqual({ startup: 15000, catalog: 5000 });
  expect(config.mcp.timeout).not.toHaveProperty("execution");
  expect(config).not.toHaveProperty("compaction");
  expect(config.websearch).toEqual({ provider: "exa" });
  expect(config.permissions).toContainEqual({
    action: "websearch",
    resource: "*",
    effect: "allow",
  });
  await expect(openCodeConfig("relative/home", fixture.sha)).rejects.toThrow("absolute");
});

test("without a commit the generator takes the live checkout's own", async () => {
  const { openCodeConfig } = await import("./opencode/config");
  const fixture = await host();
  const plugins = (await openCodeConfig(fixture.home)).plugins;
  expect(plugins[0].package).toBe(fixture.plugin);
  await writeFile(join(fixture.checkout, "scratch.txt"), "local\n");
  await expect(openCodeConfig(fixture.home)).rejects.toThrow("is not clean");
});

test("the live checkout must be clean, at the commit, installed and a ragokan/hoorse repository", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const fixture = await host();
  expect(await pluginCheckout(fixture.home, fixture.sha)).toBe(fixture.plugin);
  await expect(pluginCheckout(fixture.home, "main")).rejects.toThrow("full Git commit");

  await expect(pluginCheckout(fixture.home, "e".repeat(40))).rejects.toThrow(
    "fetch and check it out",
  );

  await writeFile(join(fixture.checkout, "package.json"), '{"changed":true}\n');
  await expect(pluginCheckout(fixture.home, fixture.sha)).rejects.toThrow("not clean");
  fixture.git("checkout", "-q", "--", "package.json");
  await writeFile(join(fixture.checkout, "scratch.txt"), "untracked\n");
  await expect(pluginCheckout(fixture.home, fixture.sha)).rejects.toThrow("not clean");
  await rm(join(fixture.checkout, "scratch.txt"));
  expect(await pluginCheckout(fixture.home, fixture.sha)).toBe(fixture.plugin);

  fixture.git("commit", "-q", "--allow-empty", "-m", "ahead of the pin");
  await expect(pluginCheckout(fixture.home, fixture.sha)).rejects.toThrow("fetch and check it out");

  const wrongRemote = await host({ remote: "https://github.com/someone/else.git" });
  await expect(pluginCheckout(wrongRemote.home, wrongRemote.sha)).rejects.toThrow(
    "no remote for ragokan/hoorse",
  );
  const ssh = await host({ remote: "git@github.com:ragokan/hoorse.git" });
  expect(await pluginCheckout(ssh.home, ssh.sha)).toBe(ssh.plugin);

  const bare = await host({ modules: false });
  await expect(pluginCheckout(bare.home, bare.sha)).rejects.toThrow(
    "bun install --frozen-lockfile",
  );

  const missing = await mkdtemp(join(tmpdir(), "plugin-checkout-"));
  fixtures.push(missing);
  await expect(pluginCheckout(missing, fixture.sha)).rejects.toThrow("not a usable Git checkout");
  await mkdir(join(missing, "coding/hoorse-live"), { recursive: true });
  await expect(pluginCheckout(missing, fixture.sha)).rejects.toThrow("Git checkout");
});

test("a checkout without generated validators is not installed", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const { home, sha } = await host({ aot: false });
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
});

test("a present node_modules without cc-proxy is not an installed plugin", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const { home, sha } = await host({ pool: false });
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
});

test("a stale cc-proxy tag or a missing production export rejects the checkout", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const { home, sha, pool, plugin } = await host();
  await writeFile(join(pool, ".bun-tag"), "b".repeat(40));
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
  await writeFile(join(pool, ".bun-tag"), poolPin);
  expect(await pluginCheckout(home, sha)).toBe(plugin);
  await rm(join(pool, "control.ts"));
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
});
