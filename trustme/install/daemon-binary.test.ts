// Trustme's compiled daemon file (daemon-binary.ts). The Bun that builds it is a small shell fake.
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
import { join } from "node:path";
import { daemonBinaryPath, installDaemonBinary, runsCompiledDaemon } from "./daemon-binary";

const builtName = `trustme-${process.platform}-${process.arch}`;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function host() {
  // Real path: the fake Bun records its working folder as the shell sees it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trustme-daemon-binary-")));
  roots.push(root);
  mkdirSync(join(root, "checkout"));
  return { root, trustme: join(root, "trustme"), checkout: join(root, "checkout") };
}

/** A Bun that "builds" by writing `content` as the program, and records how it was run. */
function fakeBun(root: string, content: string, exit = 0): string {
  const bun = join(root, "fake-bun");
  writeFileSync(
    bun,
    [
      "#!/bin/sh",
      `echo "$PWD $*" > '${root}/bun.calls'`,
      exit === 0
        ? `printf %s '${content}' > "$HOORSE_BINARY_OUT_DIR/${builtName}"`
        : "echo boom >&2",
      `exit ${exit}`,
    ].join("\n") + "\n",
  );
  chmodSync(bun, 0o755);
  return bun;
}

test("the daemon is built alone from the checkout and put in place as Trustme's own file", () => {
  const h = host();
  const bun = fakeBun(h.root, "daemon-v1");
  const target = daemonBinaryPath(h.trustme);
  expect(target).toBe(join(h.trustme, "bin/trustme-daemon"));

  const planned = installDaemonBinary({ root: h.trustme, checkout: h.checkout, bun, dryRun: true });
  expect(planned).toEqual({
    ok: true,
    line: `would build the Trustme daemon with ${bun} into ${target}`,
  });
  expect(existsSync(target)).toBe(false);
  expect(existsSync(join(h.root, "bun.calls"))).toBe(false);

  const built = installDaemonBinary({ root: h.trustme, checkout: h.checkout, bun, dryRun: false });
  expect(built.ok).toBe(true);
  expect(built.line).toStartWith("built the Trustme daemon in ");
  expect(readFileSync(join(h.root, "bun.calls"), "utf8").trim()).toBe(
    `${h.checkout} scripts/build-binaries.ts --only=trustme --ad-hoc`,
  );
  expect(readFileSync(target, "utf8")).toBe("daemon-v1");
  expect(statSync(target).mode & 0o777).toBe(0o755);
  expect(existsSync(`${target}.new`)).toBe(false);
});

test("a failed build leaves the file already there alone", () => {
  const h = host();
  const target = daemonBinaryPath(h.trustme);
  mkdirSync(join(h.trustme, "bin"), { recursive: true });
  writeFileSync(target, "daemon-v0");
  const result = installDaemonBinary({
    root: h.trustme,
    checkout: h.checkout,
    bun: fakeBun(h.root, "", 1),
    dryRun: false,
  });
  expect(result.ok).toBe(false);
  expect(result.line).toBe("the Trustme daemon was not built: the build failed (exit 1): boom");
  expect(readFileSync(target, "utf8")).toBe("daemon-v0");
});

test("a prebuilt binary is copied instead of building", () => {
  const h = host();
  const prebuilt = join(h.root, "signed-daemon");
  writeFileSync(prebuilt, "signed-elsewhere");
  const bun = fakeBun(h.root, "built-here");
  const target = daemonBinaryPath(h.trustme);
  const options = { root: h.trustme, checkout: h.checkout, bun, prebuilt };

  expect(installDaemonBinary({ ...options, dryRun: true }).line).toBe(
    `would copy ${prebuilt} to ${target}`,
  );
  expect(existsSync(target)).toBe(false);
  expect(installDaemonBinary({ ...options, dryRun: false }).line).toBe(
    `copied the Trustme daemon from ${prebuilt} to ${target}`,
  );
  expect(readFileSync(target, "utf8")).toBe("signed-elsewhere");
  expect(existsSync(join(h.root, "bun.calls"))).toBe(false);

  expect(
    installDaemonBinary({ ...options, prebuilt: join(h.root, "missing"), dryRun: false }),
  ).toEqual({ ok: false, line: `daemon binary not found: ${join(h.root, "missing")}` });
});

test("only an agent plist that runs the binary counts as compiled", () => {
  const h = host();
  const plist = join(h.root, "daemon.plist");
  expect(runsCompiledDaemon(plist, h.trustme)).toBe(false);
  writeFileSync(
    plist,
    "<array><string>/Users/x/.bun/bin/bun</string><string>main.ts</string></array>",
  );
  expect(runsCompiledDaemon(plist, h.trustme)).toBe(false);
  writeFileSync(plist, `<array>\n  <string>${daemonBinaryPath(h.trustme)}</string>\n</array>`);
  expect(runsCompiledDaemon(plist, h.trustme)).toBe(true);
});
