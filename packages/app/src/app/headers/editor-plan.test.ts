// What the editor buttons ask the desktop to open (headers/editor-plan.ts), with `sshHostForRoutes`
// and resolveFolderFilePaths.
//   nsh test src/app/headers/editor-plan.test.ts
import { describe, expect, test } from "nsh/test";
import type { HostRoute } from "../../core";
import { planEditorOpen, resolveFolderFilePaths, sshHostForRoutes } from "./editor-plan";

describe("planEditorOpen", () => {
  test("opens the active file's absolute path at its line, with the folder", () => {
    expect(
      planEditorOpen({ editorId: "zed", folderDirectory: "/repo", activeFile: { path: "src/app.ts", lineStart: 3 }, isLocalExecution: true }),
    ).toEqual({ editorId: "zed", workspacePath: "/repo", filePath: "/repo/src/app.ts", line: 3 });
  });

  test("opens a file without a line as the file alone", () => {
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", activeFile: { path: "src/app.ts" }, isLocalExecution: true })).toEqual({
      editorId: "zed",
      workspacePath: "/repo",
      filePath: "/repo/src/app.ts",
    });
  });

  test("opens the folder when no file is active", () => {
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", isLocalExecution: true })).toEqual({ editorId: "zed", workspacePath: "/repo" });
  });

  test("plans a nested directory as the editor's folder", () => {
    expect(
      planEditorOpen({ editorId: "zed", folderDirectory: "/specs", directoryPath: "repos/sample-android-app", isLocalExecution: true }),
    ).toEqual({ editorId: "zed", workspacePath: "/specs/repos/sample-android-app" });
  });

  test("opens nothing for a directory outside the folder", () => {
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", directoryPath: "/elsewhere", isLocalExecution: true })).toBeNull();
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", directoryPath: "../elsewhere", isLocalExecution: true })).toBeNull();
  });

  test("opens a remote host's folder and file with its SSH address", () => {
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/Users/me/My Project", isLocalExecution: false, sshHost: "100.64.0.5" })).toEqual({
      editorId: "zed",
      workspacePath: "/Users/me/My Project",
      sshHost: "100.64.0.5",
    });
    expect(
      planEditorOpen({
        editorId: "zed",
        folderDirectory: "/Users/me/My Project",
        activeFile: { path: "src/çay.ts", lineStart: 7 },
        isLocalExecution: false,
        sshHost: "100.64.0.5",
      }),
    ).toEqual({ editorId: "zed", workspacePath: "/Users/me/My Project", filePath: "/Users/me/My Project/src/çay.ts", line: 7, sshHost: "100.64.0.5" });
  });

  test("opens this Mac's own host locally even with an SSH address", () => {
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", isLocalExecution: true, sshHost: "100.64.0.1" })).toEqual({
      editorId: "zed",
      workspacePath: "/repo",
    });
  });

  test("opens nothing for a remote host with no SSH address", () => {
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", isLocalExecution: false })).toBeNull();
    expect(planEditorOpen({ editorId: "zed", folderDirectory: "/repo", isLocalExecution: false, sshHost: null })).toBeNull();
  });
});

describe("sshHostForRoutes", () => {
  const tcp = (endpoint: string): HostRoute => ({ id: `direct:${endpoint}`, type: "directTcp", endpoint });

  test("reaches a host over SSH by its first address that isn't this Mac", () => {
    expect(sshHostForRoutes([tcp("100.64.0.5:3737")])).toBe("100.64.0.5");
    expect(sshHostForRoutes([tcp("Laptop.Tail1234.ts.net:3737")])).toBe("laptop.tail1234.ts.net");
    expect(sshHostForRoutes([tcp("localhost:3738"), tcp("100.64.0.5:3737")])).toBe("100.64.0.5");
    expect(sshHostForRoutes([tcp("127.0.0.1:3738"), tcp("192.168.0.20:3737")])).toBe("192.168.0.20");
  });

  test("gives no SSH address for loopback, IPv6 or unusable hostnames", () => {
    expect(sshHostForRoutes([tcp("localhost:3737")])).toBeNull();
    expect(sshHostForRoutes([tcp("127.0.0.2:3737"), tcp("[::1]:3737")])).toBeNull();
    expect(sshHostForRoutes([tcp("[fd7a:115c:a1e0::1]:3737")])).toBeNull();
    expect(sshHostForRoutes([tcp("a_b:3737"), tcp("x$y:3737"), tcp("-o:3737")])).toBeNull();
    expect(sshHostForRoutes([])).toBeNull();
  });
});

describe("resolveFolderFilePaths", () => {
  test("a path in the folder, relative or absolute", () => {
    expect(resolveFolderFilePaths({ path: "src/./a.ts", folderRoot: "/repo/" })).toEqual({ absolutePath: "/repo/src/a.ts", relativePath: "src/a.ts" });
    expect(resolveFolderFilePaths({ path: "/repo/src/a.ts", folderRoot: "/repo" })).toEqual({ absolutePath: "/repo/src/a.ts", relativePath: "src/a.ts" });
  });

  test("spaces at a name's ends belong to the name", () => {
    expect(resolveFolderFilePaths({ path: "notes.txt ", folderRoot: "/repo " })).toEqual({ absolutePath: "/repo /notes.txt ", relativePath: "notes.txt " });
  });

  test("an absolute path outside the folder has no relative path; the folder itself, an escape and `~` resolve to nothing", () => {
    expect(resolveFolderFilePaths({ path: "/etc/hosts", folderRoot: "/repo" })).toEqual({ absolutePath: "/etc/hosts", relativePath: null });
    expect(resolveFolderFilePaths({ path: "/repo", folderRoot: "/repo" })).toBeNull();
    expect(resolveFolderFilePaths({ path: "../x", folderRoot: "/repo" })).toBeNull();
    expect(resolveFolderFilePaths({ path: "~/x", folderRoot: "/repo" })).toBeNull();
    expect(resolveFolderFilePaths({ path: "a.ts", folderRoot: "repo" })).toBeNull();
  });
});