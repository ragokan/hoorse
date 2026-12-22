import { expect, test } from "nsh/test";
import { configureHosts } from "./hosts";
import { resolvePathLink } from "./navigation/path-links";

const dirs = new Set(["docs", "/Users/me/other", "pkg.v2", "~/projects"]);
configureHosts({
  hostIds: () => ["h"],
  registryLoaded: () => true,
  ready: () => Promise.resolve(),
  anyHostOnline: () => true,
  firstOnlineHostId: () => null,
  hostIdForServerId: () => null,
  sessionFolder: () => null,
  isDirectory: async (_host, _folder, path) => dirs.has(path),
});
const at = (path: string, extra: { lineStart?: number; folder?: string | null } = {}) =>
  resolvePathLink({ hostId: "h", folder: extra.folder === undefined ? "/Users/me/app" : extra.folder, path, lineStart: extra.lineStart });

test("files and folders inside the folder", async () => {
  expect(await at("src/a.ts")).toEqual({ kind: "file", path: "src/a.ts", inFolder: true });
  expect(await at("/Users/me/app/src/a.ts", { lineStart: 4 })).toEqual({ kind: "file", path: "src/a.ts", inFolder: true, lineStart: 4 });
  expect(await at("./src/")).toEqual({ kind: "directory", path: "src" });
  expect(await at("docs")).toEqual({ kind: "directory", path: "docs" });
  // A dotted name is whatever the host says.
  expect(await at("pkg.v2")).toEqual({ kind: "directory", path: "pkg.v2" });
  expect(await at(".")).toEqual({ kind: "directory", path: "" });
  expect(await at("/Users/me/app")).toEqual({ kind: "directory", path: "" });
});

test("paths outside the folder", async () => {
  expect(await at("/Users/me/other")).toEqual({ kind: "outside-directory", path: "/Users/me/other" });
  expect(await at("../other/")).toEqual({ kind: "outside-directory", path: "/Users/me/other" });
  expect(await at("/etc/hosts")).toEqual({ kind: "file", path: "/etc/hosts", inFolder: false });
  expect(await at("~")).toEqual({ kind: "outside-directory", path: "~" });
  // A home folder written without a trailing slash is asked about, like any other.
  expect(await at("~/projects")).toEqual({ kind: "outside-directory", path: "~/projects" });
  expect(await at("~/notes/")).toEqual({ kind: "outside-directory", path: "~/notes" });
  expect(await at("~/notes.md")).toEqual({ kind: "file", path: "~/notes.md", inFolder: false });
  expect(await at("/Users/me/application/x.ts")).toEqual({ kind: "file", path: "/Users/me/application/x.ts", inFolder: false });
  // A session without a folder: relative paths go nowhere.
  expect(await at("src/a.ts", { folder: null })).toBe(null);
  expect(await at("   ")).toBe(null);
});