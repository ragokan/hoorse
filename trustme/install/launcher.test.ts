// Trustme's copy of oc-plugin's compiled Claude launcher (launcher.ts), against this checkout's oc-plugin: its stamp is
// the one the instance's plugin would want. The launchers and the Bun that builds one are small shell fakes.
import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { launcherStamp } from "../../packages/oc-plugin/src/accounts/claude/launcher-binary";
import { installLauncher, launcherPath, type LauncherOptions } from "./launcher";

const ocPlugin = join(import.meta.dir, "../../packages/oc-plugin");
const wanted = launcherStamp(join(ocPlugin, "src/accounts/claude"));
const builtName = `claude-launcher-${process.platform}-${process.arch}`;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A launcher that answers `stamp` when asked, as a compiled one does. */
function fakeLauncher(path: string, stamp: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n[ "$1" = --hoorse-launcher-stamp ] && printf %s '${stamp}'\n`);
  chmodSync(path, 0o755);
}

function host(): LauncherOptions & { root: string } {
  // Real path: the fake Bun records its working folder as the shell sees it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trustme-launcher-")));
  roots.push(root);
  mkdirSync(join(root, "checkout"));
  return {
    root,
    ocPlugin,
    checkout: join(root, "checkout"),
    instanceHome: join(root, "trustme/home"),
    home: join(root, "login"),
    dryRun: false,
    applicationRoots: [],
  };
}

/** A Bun that "builds" by copying a launcher answering `stamp`, and records how it was run. */
function fakeBun(root: string, stamp: string): string {
  const made = join(root, "made-launcher");
  fakeLauncher(made, stamp);
  const bun = join(root, "fake-bun");
  writeFileSync(
    bun,
    [
      "#!/bin/sh",
      `echo "$PWD $*" > '${root}/bun.calls'`,
      `cp '${made}' "$HOORSE_BINARY_OUT_DIR/${builtName}"`,
    ].join("\n") + "\n",
  );
  chmodSync(bun, 0o755);
  return bun;
}

test("the first current build where the plugin looks from the login home is copied in as Trustme's own file", async () => {
  const o = host();
  // Beside the host's Hoorse but built from other source: passed over.
  fakeLauncher(join(o.home, ".local/bin/claude-launcher"), "0000000000000000");
  const current = join(o.checkout, "artifacts", builtName);
  fakeLauncher(current, wanted);
  const target = launcherPath(o.instanceHome);

  expect(await installLauncher({ ...o, dryRun: true })).toEqual({
    ok: true,
    line: `would copy ${current} (${wanted}) to ${target}`,
  });
  expect(existsSync(target)).toBe(false);

  expect(await installLauncher(o)).toEqual({
    ok: true,
    line: `copied claude-launcher (${wanted}) from ${current} to ${target}`,
  });
  expect(statSync(target).ino).not.toBe(statSync(current).ino);
  expect(statSync(target).mode & 0o777).toBe(0o755);
  expect(await installLauncher(o)).toEqual({
    ok: true,
    line: `claude-launcher current (${wanted}): ${target}`,
  });
});

test("a build from other source is never copied: the launcher is built alone, or the source runs", async () => {
  const o = host();
  fakeLauncher(join(o.home, ".local/bin/claude-launcher"), "0000000000000000");
  fakeLauncher(join(o.checkout, "artifacts", builtName), "1111111111111111");
  const target = launcherPath(o.instanceHome);
  const unbuilt = await installLauncher(o);
  expect(unbuilt.ok).toBe(false);
  expect(unbuilt.line).toBe(
    `warning: no claude-launcher answers ${wanted} and no Bun to build one; Claude launches run the launcher's source under bun from PATH`,
  );
  expect(existsSync(target)).toBe(false);

  const bun = fakeBun(o.root, wanted);
  expect((await installLauncher({ ...o, bun, dryRun: true })).line).toBe(
    `would build claude-launcher (${wanted}) with ${bun} into ${target}`,
  );
  expect(existsSync(join(o.root, "bun.calls"))).toBe(false);
  const built = await installLauncher({ ...o, bun });
  expect(built.ok).toBe(true);
  expect(built.line).toStartWith(`built claude-launcher (${wanted}) in `);
  expect(readFileSync(join(o.root, "bun.calls"), "utf8").trim()).toBe(
    `${o.checkout} scripts/build-binaries.ts --only=claude-launcher --ad-hoc`,
  );
  expect((await installLauncher(o)).line).toBe(`claude-launcher current (${wanted}): ${target}`);
});

test("a build that answers another stamp is not put in place", async () => {
  const o = host();
  const bun = fakeBun(o.root, "2222222222222222");
  const result = await installLauncher({ ...o, bun });
  expect(result).toEqual({
    ok: false,
    line: `warning: the claude-launcher build answers 2222222222222222, not ${wanted}; Claude launches run the launcher's source under bun from PATH`,
  });
  expect(existsSync(launcherPath(o.instanceHome))).toBe(false);
});

test("an oc-plugin without a compiled launcher needs none", async () => {
  const o = host();
  expect(await installLauncher({ ...o, ocPlugin: join(o.root, "old-oc-plugin") })).toEqual({
    ok: true,
    line: "claude-launcher: this oc-plugin has no compiled launcher",
  });
});
