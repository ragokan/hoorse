// The desktop file bridge's checks over a fake file system (no real files, no launches).
import { expect, test } from "nsh/test";
import {
  configureDesktopFileBridge,
  DesktopFileError,
  openPathInDefaultApp,
  resolveDefaultAppDocument,
  revealPathInFinder,
} from "./files";

type Entry = { kind: "file"; mode: number } | { kind: "dir" } | { kind: "link"; target: string };

const HOME = "/Users/me";

function fakeSystem(entries: Record<string, Entry>, local = { listed: true, confirmed: true }) {
  const opened: string[][] = [];
  const openedFiles: string[] = [];
  const restore = configureDesktopFileBridge({
    homeDir: () => HOME,
    async lstat(path) {
      const entry = entries[path];
      if (!entry) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return {
        mode: entry.kind === "file" ? entry.mode : entry.kind === "dir" ? 0o40755 : 0o120777,
        isFile: () => entry.kind === "file",
        isSymbolicLink: () => entry.kind === "link",
      };
    },
    async readlink(path) {
      const entry = entries[path];
      if (entry?.kind !== "link") throw new Error(`EINVAL: ${path}`);
      return entry.target;
    },
    async open(args) {
      opened.push(args);
    },
    async openPath(path) {
      openedFiles.push(path);
    },
    isLocalHost: (hostId) => local.listed && hostId === "local",
    confirmLocalHost: async (hostId) => local.confirmed && hostId === "local",
  });
  return { opened, openedFiles, restore };
}

const TREE: Record<string, Entry> = {
  [`${HOME}/code`]: { kind: "dir" },
  [`${HOME}/code/app`]: { kind: "dir" },
  [`${HOME}/code/app/README.md`]: { kind: "file", mode: 0o100644 },
  [`${HOME}/code/app/run.md`]: { kind: "file", mode: 0o100755 },
  [`${HOME}/code/app/build.sh`]: { kind: "file", mode: 0o100644 },
  [`${HOME}/code/app/Makefile`]: { kind: "file", mode: 0o100644 },
  [`${HOME}/code/app/docs.md`]: { kind: "dir" },
  [`${HOME}/code/app/link.md`]: { kind: "link", target: "README.md" },
  [`${HOME}/code/app/abs.md`]: { kind: "link", target: `${HOME}/code/app/README.md` },
  [`${HOME}/code/app/up.md`]: { kind: "link", target: "../app/README.md" },
  [`${HOME}/code/app/disguised.md`]: { kind: "link", target: "build.sh" },
  [`${HOME}/code/app/outside.md`]: { kind: "link", target: "/etc/notes.md" },
  [`${HOME}/code/app/loop-a.md`]: { kind: "link", target: "loop-b.md" },
  [`${HOME}/code/app/loop-b.md`]: { kind: "link", target: "loop-a.md" },
  [`${HOME}/code/alias`]: { kind: "link", target: "app" },
};

test("a regular, non-executable file with a listed extension opens with its default app", async () => {
  const { openedFiles, restore } = fakeSystem(TREE);
  await openPathInDefaultApp({ hostId: "local", path: `${HOME}/code/app/README.md` });
  await openPathInDefaultApp({ hostId: "local", path: "~/code/app/README.md" });
  expect(openedFiles).toEqual([`${HOME}/code/app/README.md`, `${HOME}/code/app/README.md`]);
  restore();
});

test("symlinks resolve to their target before the checks", async () => {
  const { restore } = fakeSystem(TREE);
  expect(await resolveDefaultAppDocument(`${HOME}/code/app/link.md`)).toBe(`${HOME}/code/app/README.md`);
  expect(await resolveDefaultAppDocument(`${HOME}/code/app/abs.md`)).toBe(`${HOME}/code/app/README.md`);
  expect(await resolveDefaultAppDocument(`${HOME}/code/app/up.md`)).toBe(`${HOME}/code/app/README.md`);
  expect(await resolveDefaultAppDocument(`${HOME}/code/alias/README.md`)).toBe(`${HOME}/code/app/README.md`);
  // The extension that counts is the target's.
  expect(await resolveDefaultAppDocument(`${HOME}/code/app/disguised.md`)).toBe(null);
  restore();
});

test("executables, unlisted extensions, folders, relative paths, loops and paths outside home are refused", async () => {
  const { opened, openedFiles, restore } = fakeSystem(TREE);
  for (const path of [
    `${HOME}/code/app/run.md`,
    `${HOME}/code/app/build.sh`,
    `${HOME}/code/app/Makefile`,
    `${HOME}/code/app/docs.md`,
    `${HOME}/code/app/outside.md`,
    `${HOME}/code/app/loop-a.md`,
    `${HOME}/code/app/missing.md`,
    "code/app/README.md",
    "/etc/notes.md",
    `${HOME}/../other/README.md`,
  ]) {
    let error: unknown = null;
    await openPathInDefaultApp({ hostId: "local", path }).catch((e: unknown) => (error = e));
    expect(error instanceof DesktopFileError && error.code === "not-openable").toBe(true);
  }
  expect(opened).toEqual([]);
  expect(openedFiles).toEqual([]);
  restore();
});

test("another host, or a local host whose daemon is not the one running, is refused", async () => {
  const remote = fakeSystem(TREE);
  let error: unknown = null;
  await openPathInDefaultApp({ hostId: "buildbox", path: `${HOME}/code/app/README.md` }).catch((e: unknown) => (error = e));
  expect(error instanceof DesktopFileError && error.code === "other-host").toBe(true);
  error = null;
  await revealPathInFinder({ hostId: "buildbox", path: `${HOME}/code/app` }).catch((e: unknown) => (error = e));
  expect(error instanceof DesktopFileError && error.code === "other-host").toBe(true);
  expect(remote.opened).toEqual([]);
  expect(remote.openedFiles).toEqual([]);
  remote.restore();

  const stale = fakeSystem(TREE, { listed: true, confirmed: false });
  error = null;
  await openPathInDefaultApp({ hostId: "local", path: `${HOME}/code/app/README.md` }).catch((e: unknown) => (error = e));
  expect(error instanceof DesktopFileError && error.message === "This file is on another host").toBe(true);
  // Reveal in Finder is gated to local hosts without the daemon recheck, as in the source.
  await revealPathInFinder({ hostId: "local", path: "~/code/app" });
  expect(stale.opened).toEqual([["-R", `${HOME}/code/app`]]);
  stale.restore();
});