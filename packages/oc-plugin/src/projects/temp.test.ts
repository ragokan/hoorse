import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTemporaryPath, temporaryRoots } from "./temp";

const home = "/Users/someone";
const hidden = async (directory: string, options: { tmp?: string; home?: string } = {}) =>
  isTemporaryPath(directory, await temporaryRoots({ home, ...options }), options.home ?? home);

test("every temp root hides what is under it", async () => {
  for (const directory of [
    "/tmp/x",
    "/tmp",
    "/private/tmp/claude-501/-Users-someone-coding/9f1c/scratchpad",
    "/var/folders/wt/l8vt1/T/opencode/btw-repro/session-dir",
    "/private/var/folders/wt/l8vt1/T/x",
    "/var/x",
    "/private/x",
  ])
    expect(await hidden(directory)).toBe(true);
});

test("$TMPDIR is a root, wherever it points", async () => {
  const tmp = "/data/scratch-area";
  expect(await hidden("/data/scratch-area/run-1/app", { tmp })).toBe(true);
  expect(await hidden("/data/scratch-area-kept/app", { tmp })).toBe(false);
  expect(await hidden("/data/other/app", { tmp })).toBe(false);
});

test("a symlinked root hides both its names", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "hoorse-temp-roots-")));
  try {
    await mkdir(join(base, "real"));
    await symlink(join(base, "real"), join(base, "link"));
    const roots = await temporaryRoots({ tmp: join(base, "link"), home });
    expect(roots).toContain(join(base, "link"));
    expect(roots).toContain(join(base, "real"));
    expect(isTemporaryPath(join(base, "link/project"), roots, home)).toBe(true);
    expect(isTemporaryPath(join(base, "real/project"), roots, home)).toBe(true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("/tmp and /private/tmp are the same place", async () => {
  const roots = await temporaryRoots({ home });
  expect(isTemporaryPath("/tmp/x", roots, home)).toBe(true);
  expect(isTemporaryPath("/private/tmp/x", roots, home)).toBe(true);
});

test("a whole segment named tmp, .tmp, temp or .temp hides it, in any case", async () => {
  for (const directory of [
    "/Users/someone/work/.tmp/x",
    "/Users/someone/work/tmp",
    "/Users/someone/work/Temp/x",
    "/Users/someone/work/.TEMP/x/y",
    "/mnt/disk/tmp/project",
  ])
    expect(await hidden(directory)).toBe(true);
});

test("lookalikes stay visible", async () => {
  for (const directory of [
    "/Users/someone/tmpwork",
    "/Users/someone/templates",
    "/Users/someone/tmp-notes/x",
    "/Users/someone/my.tmp/x",
    "/Users/someone/contemp",
    "/Users/someone/coding/hoorse",
    "/Users/someone/.local/state/hoorse/live-switch/b20",
    "/Users/someone/.local/state/hoorse/oc-plugin-move/verify",
    "/Users/someone",
    "/private-data/x",
    "/variance/x",
    "/tmpfiles/x",
    "/opt/app",
  ])
    expect(await hidden(directory)).toBe(false);
});

test("only an absolute path can be temporary", async () => {
  const roots = await temporaryRoots({ home });
  for (const directory of ["tmp/x", "", undefined, 3, null])
    expect(isTemporaryPath(directory, roots, home)).toBe(false);
});

test("a root that holds the home folder is left out, so a home under /var hides nothing", async () => {
  const silverblue = { home: "/var/home/user" };
  const roots = await temporaryRoots({ ...silverblue });
  expect(roots).not.toContain("/var");
  expect(await hidden("/var/home/user/coding/app", silverblue)).toBe(false);
  expect(await hidden("/var/home/user/coding/tmp/app", silverblue)).toBe(true);
  expect(await hidden("/tmp/x", silverblue)).toBe(true);
  // A TMPDIR of / (or the home itself) is ignored rather than hiding every project.
  expect(await hidden("/Users/someone/coding/app", { tmp: "/" })).toBe(false);
  expect(await hidden("/Users/someone/coding/app", { tmp: home })).toBe(false);
});

test("a home folder or user named temp hides nothing by itself", async () => {
  const temp = { home: "/home/temp" };
  expect(await hidden("/home/temp/coding/app", temp)).toBe(false);
  expect(await hidden("/home/temp/coding/.tmp/app", temp)).toBe(true);
  expect(await hidden("/srv/temp/app", temp)).toBe(true);
});
