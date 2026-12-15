import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import manifest from "../package.json";
import * as hoorseVersion from "../packages/protocol/src/opencode-version.js";
import * as pinnedVersion from "opencode-improved/opencode-version";

// Verify the locked dependency even when the runtime fixtures use a companion checkout.
const pinnedRoot = dirname(
  createRequire(import.meta.url).resolve("opencode-improved/package.json"),
);

test("the installed plugin matches the exact Git dependency", async () => {
  expect((await readFile(join(pinnedRoot, ".bun-tag"), "utf8")).trim()).toBe(
    manifest.optionalDependencies["opencode-improved"].split("#")[1],
  );
});

test("Hoorse uses the pinned plugin's OpenCode version contract", () => {
  expect(hoorseVersion.TESTED_OPENCODE_VERSION).toBe(pinnedVersion.TESTED_OPENCODE_VERSION);
  expect(hoorseVersion.parseOpenCodeVersion).toBe(pinnedVersion.parseOpenCodeVersion);
  expect(hoorseVersion.compareOpenCodeVersion).toBe(pinnedVersion.compareOpenCodeVersion);
});

// A host's plugin checkout, rebuilt as a fixture: a clean Git repository for ragokan/opencode-improved
// with an installed (ignored) node_modules. Each test changes one fact about it.
const fixtures: string[] = [];
beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});
afterAll(() => Promise.all(fixtures.map((dir) => rm(dir, { recursive: true, force: true }))));

const poolPin = "a".repeat(40);

async function host(options: { remote?: string; modules?: boolean; pool?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), "plugin-checkout-"));
  fixtures.push(home);
  const checkout = join(home, "coding/opencode-improved");
  await mkdir(checkout, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", checkout, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  git(
    "remote",
    "add",
    "origin",
    options.remote ?? "https://github.com/ragokan/opencode-improved.git",
  );
  await writeFile(join(checkout, ".gitignore"), "node_modules/\n");
  await writeFile(join(checkout, "package.json"), "{}\n");
  await writeFile(
    join(checkout, "bun.lock"),
    `{"packages":{"cc-proxy":["cc-proxy@git+https://ragokan@github.com/ragokan/cc-proxy.git#${poolPin}",{},"${poolPin}"]}}
`,
  );
  git("add", "-A");
  git("commit", "-q", "-m", "pin");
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
  return { home, checkout, pool, git, sha: git("rev-parse", "HEAD") };
}

test("generated config needs only the pinned plugin checkout for the in-process cc-proxy", async () => {
  const { openCodeConfig } = await import("./opencode/config");
  const fixture = await host();
  const config = await openCodeConfig(fixture.home, fixture.sha);
  expect(config.plugins).toEqual([
    {
      package: join(fixture.home, "coding/opencode-improved"),
      options: {
        ccProxyRoot: join(fixture.home, ".cc-proxy"),
        ccProxyPath: join(fixture.home, ".local/bin/cc-proxy"),
        ccProxyUrl: "http://127.0.0.1:7474",
        ccProxyHelperHome: join(fixture.home, ".cc-proxy/helper"),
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

test("the generator defaults to the manifest pin", async () => {
  const { openCodeConfig } = await import("./opencode/config");
  const fixture = await host();
  const pin = manifest.optionalDependencies["opencode-improved"].split("#")[1];
  await expect(openCodeConfig(fixture.home)).rejects.toThrow(`pins ${pin.slice(0, 9)}`);
});

test("the plugin checkout must be clean, at the pin, installed and a ragokan/opencode-improved repository", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const fixture = await host();
  expect(await pluginCheckout(fixture.home, fixture.sha)).toBe(fixture.checkout);
  await expect(pluginCheckout(fixture.home, "main")).rejects.toThrow("full Git commit");

  await expect(pluginCheckout(fixture.home, "e".repeat(40))).rejects.toThrow(
    "fetch and check out the pin",
  );

  await writeFile(join(fixture.checkout, "package.json"), '{"changed":true}\n');
  await expect(pluginCheckout(fixture.home, fixture.sha)).rejects.toThrow("not clean");
  fixture.git("checkout", "-q", "--", "package.json");
  await writeFile(join(fixture.checkout, "scratch.txt"), "untracked\n");
  await expect(pluginCheckout(fixture.home, fixture.sha)).rejects.toThrow("not clean");
  await rm(join(fixture.checkout, "scratch.txt"));
  expect(await pluginCheckout(fixture.home, fixture.sha)).toBe(fixture.checkout);

  fixture.git("commit", "-q", "--allow-empty", "-m", "ahead of the pin");
  await expect(pluginCheckout(fixture.home, fixture.sha)).rejects.toThrow(
    "fetch and check out the pin",
  );

  const wrongRemote = await host({ remote: "https://github.com/someone/else.git" });
  await expect(pluginCheckout(wrongRemote.home, wrongRemote.sha)).rejects.toThrow(
    "no remote for ragokan/opencode-improved",
  );
  const ssh = await host({ remote: "git@github.com:ragokan/opencode-improved.git" });
  expect(await pluginCheckout(ssh.home, ssh.sha)).toBe(ssh.checkout);

  const bare = await host({ modules: false });
  await expect(pluginCheckout(bare.home, bare.sha)).rejects.toThrow(
    "bun install --frozen-lockfile",
  );

  const missing = await mkdtemp(join(tmpdir(), "plugin-checkout-"));
  fixtures.push(missing);
  await expect(pluginCheckout(missing, fixture.sha)).rejects.toThrow("not a usable Git checkout");
  await mkdir(join(missing, "coding/opencode-improved"), { recursive: true });
  await expect(pluginCheckout(missing, fixture.sha)).rejects.toThrow("Git checkout");
});

test("the pin is read only from a full-commit dependency", async () => {
  const { pinnedCommit } = await import("./opencode/config");
  const sha = "e637d0f27a82b4f1a6aab8c8ab0df5084153ff79";
  expect(pinnedCommit(`git+https://ragokan@github.com/ragokan/opencode-improved.git#${sha}`)).toBe(
    sha,
  );
  for (const spec of [
    "git+https://ragokan@github.com/ragokan/opencode-improved.git#main",
    "git+https://ragokan@github.com/ragokan/opencode-improved.git#e637d0f",
    `git+https://github.com/ragokan/opencode-improved.git#${sha}`,
    "/release/opencode-improved",
  ])
    expect(() => pinnedCommit(spec)).toThrow("full Git commit");
});

test("a present node_modules without cc-proxy is not an installed plugin", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const { home, sha } = await host({ pool: false });
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
});

test("a stale cc-proxy tag or a missing production export rejects the checkout", async () => {
  const { pluginCheckout } = await import("./opencode/config");
  const { home, sha, pool, checkout } = await host();
  await writeFile(join(pool, ".bun-tag"), "b".repeat(40));
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
  await writeFile(join(pool, ".bun-tag"), poolPin);
  expect(await pluginCheckout(home, sha)).toBe(checkout);
  await rm(join(pool, "control.ts"));
  await expect(pluginCheckout(home, sha)).rejects.toThrow("bun install --frozen-lockfile");
});
