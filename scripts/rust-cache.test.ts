import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobEnv } from "./ci-local";
import { mbxCache } from "./rust-cache";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "rust-cache-test-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A stand-in for the mbx binary: prints what the shim hands it, and the compiler wrapper it sees. */
function fakeMbx(dir = root) {
  const file = join(dir, "mbx");
  fs.writeFileSync(
    file,
    '#!/bin/sh\necho "mode=$MBX_CARGO_SHIM_MODE shim=$MBX_CARGO_SHIM_PATH wrapper=$RUSTC_WRAPPER args=$*"\n',
    { mode: 0o755 },
  );
  return file;
}

test("a host without mbx leaves cargo as it was", () => {
  expect(mbxCache(root, {})).toBeUndefined();
  expect(mbxCache(root, { HOORSE_MBX: join(root, "missing") })).toBeUndefined();
  expect(fs.existsSync(join(root, "mbx-shim"))).toBe(false);
});

test("the shim runs mbx as Cargo, with its own path for mbx to skip, and the store is overridable", () => {
  const cache = mbxCache(root, { HOORSE_MBX: fakeMbx() })!;
  expect(cache.shim).toBe(join(root, "mbx-shim"));
  expect(cache.env.MBX_CACHE_DIR).toEndWith(".local/share/hoorse-build/mbx-cache");
  const run = Bun.spawnSync([join(cache.shim, "cargo"), "build", "-p", "a b"], { stderr: "pipe" });
  expect(run.stdout.toString().trim()).toBe(
    `mode=1 shim=${join(cache.shim, "cargo")} wrapper= args=build -p a b`,
  );
  expect(mbxCache(root, { HOORSE_MBX: fakeMbx(), HOORSE_MBX_CACHE: "/x" })!.env.MBX_CACHE_DIR).toBe(
    "/x",
  );
});

test("a host's own compiler wrapper never reaches mbx, which a wrapper bypasses", () => {
  const cache = mbxCache(root, { HOORSE_MBX: fakeMbx() })!;
  const run = Bun.spawnSync([join(cache.shim, "cargo"), "check"], {
    env: { ...process.env, RUSTC_WRAPPER: "/opt/homebrew/bin/sccache" },
  });
  expect(run.stdout.toString()).toContain("wrapper= ");
});

test("a binary path with a quote reaches the shim's exec whole", () => {
  const dir = join(root, "it's here");
  fs.mkdirSync(dir);
  const cache = mbxCache(root, { HOORSE_MBX: fakeMbx(dir) })!;
  expect(Bun.spawnSync([join(cache.shim, "cargo"), "check"]).stdout.toString()).toContain(
    "args=check",
  );
});

test("a job's PATH starts with the shim when the host has mbx, and its environment names the store", () => {
  const before = process.env.HOORSE_MBX;
  process.env.HOORSE_MBX = fakeMbx();
  try {
    const env = jobEnv(root);
    expect(env.PATH.startsWith(`${join(root, "mbx-shim")}:`)).toBe(true);
    expect(env).toHaveProperty("MBX_CACHE_DIR");
    delete process.env.HOORSE_MBX;
    const plain = jobEnv(join(root, "plain"));
    expect(plain.PATH).not.toContain("mbx-shim");
    expect(plain).not.toHaveProperty("MBX_CACHE_DIR");
  } finally {
    if (before === undefined) delete process.env.HOORSE_MBX;
    else process.env.HOORSE_MBX = before;
  }
});
