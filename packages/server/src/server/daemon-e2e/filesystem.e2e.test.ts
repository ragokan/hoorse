import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  symlinkSync,
  readdirSync,
  promises as fs,
} from "fs";

import { tmpdir } from "os";
import path from "path";

import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";
import { openSessionSocket } from "../test-utils/websocket-client.js";
import { getExplorerFileVersion } from "../file-explorer/service.js";
import type { SessionInboundMessage } from "@hoorse/protocol/messages";
import { waitFor } from "../../../../../test-utils/bun.js";

function tmpCwd(): string {
  return mkdtempSync(path.join(tmpdir(), "daemon-e2e-"));
}

let ctx: DaemonTestContext;

beforeEach(async () => {
  // No platform Trash command: this file's deletes run permanently and never touch the real Trash.
  ctx = await createDaemonTestContext({ fileDelete: { platform: "win32" } });
});

afterEach(async () => {
  await ctx.cleanup();
}, 60000);

describe("file explorer", () => {
  // Older apps still send the save and Files-tree requests this version removed. Each gets the
  // generic unknown_schema refusal, the file stays as it was, and the socket keeps serving.
  test("answers an older app's removed file edits with unknown_schema and keeps the socket open", async () => {
    const root = ctx.daemon.staticDir;
    const file = path.join(root, "notes.txt");
    await fs.writeFile(file, "original");
    const version = await getExplorerFileVersion({ root, relativePath: "notes.txt" });
    if (version.status !== "ready") throw new Error("Missing fixture file");
    const oldApp = await openSessionSocket(ctx.daemon.port);
    try {
      const requests = [
        {
          type: "fs.file.write.request",
          requestId: "old-save",
          cwd: root,
          path: "notes.txt",
          content: "edited",
          expectedModifiedAt: version.modifiedAt,
          expectedRevision: version.revision,
        },
        {
          type: "fs.entry.rename.request",
          requestId: "old-rename",
          cwd: root,
          path: "notes.txt",
          name: "renamed.txt",
        },
        {
          type: "fs.entry.duplicate.request",
          requestId: "old-duplicate",
          cwd: root,
          path: "notes.txt",
        },
      ];
      for (const request of requests) {
        // These requests left the protocol, so only an older app's frame can carry them.
        oldApp.send(request as unknown as SessionInboundMessage);
        const refusal = await oldApp.reply("rpc_error", request.requestId, { timeout: 5_000 });
        expect(refusal.payload).toMatchObject({
          requestType: request.type,
          code: "unknown_schema",
        });
        expect(refusal.payload.error).toMatch(/^Version mismatch: this daemon /);
      }
      expect(await fs.readFile(file, "utf8")).toBe("original");
      expect((await fs.readdir(root)).sort()).toEqual(["notes.txt"]);

      // Creating a file (rather than a folder) is refused in-handler as unsupported.
      oldApp.send({
        type: "fs.entry.create.request",
        requestId: "old-new-file",
        cwd: root,
        parentPath: ".",
        name: "new.txt",
        kind: "file",
      });
      const fileRefusal = await oldApp.reply("rpc_error", "old-new-file", { timeout: 5_000 });
      expect(fileRefusal.payload).toMatchObject({
        requestType: "fs.entry.create.request",
        code: "unsupported",
      });
      expect(fileRefusal.payload.error).toContain("Files are read-only");
      expect((await fs.readdir(root)).sort()).toEqual(["notes.txt"]);

      // The same socket still serves reads and Add project's Create folder.
      oldApp.send({
        type: "fs.file.subscribe.request",
        requestId: "after",
        cwd: root,
        path: "notes.txt",
      });
      const subscribed = await oldApp.reply("fs.file.subscribe.response", "after", {
        timeout: 5_000,
      });
      expect(subscribed.payload.initial).toMatchObject({ status: "ready", size: 8 });
      oldApp.send({
        type: "fs.entry.create.request",
        requestId: "new-folder",
        cwd: root,
        parentPath: ".",
        name: "drafts",
        kind: "directory",
      });
      const created = await oldApp.reply("fs.entry.create.response", "new-folder", {
        timeout: 5_000,
      });
      expect(created.payload).toMatchObject({ path: "drafts", success: true, error: null });
    } finally {
      await oldApp.close();
    }
  });

  test.each(["..", "..."])("supports file operations on names starting with %s", async (prefix) => {
    const cwd = tmpCwd();
    const fileName = `${prefix}notes.txt`;
    const directoryName = `${prefix}drafts`;
    try {
      writeFileSync(path.join(cwd, fileName), "notes payload\n");
      writeFileSync(path.join(cwd, ".notes.txt"), "dotfile control\n");
      writeFileSync(path.join(cwd, "notes.txt"), "ordinary control\n");

      const createdDirectory = await ctx.client.createDirectory({
        cwd,
        parentPath: ".",
        name: directoryName,
      });
      expect(createdDirectory).toMatchObject({ path: directoryName, success: true, error: null });
      writeFileSync(path.join(cwd, directoryName, "inside.txt"), "nested payload\n");

      const file = await ctx.client.readFile(cwd, fileName);
      expect(file.path).toBe(fileName);
      expect(new TextDecoder().decode(file.bytes)).toBe("notes payload\n");
      const nestedFile = await ctx.client.readFile(cwd, `${directoryName}/inside.txt`);
      expect(nestedFile.path).toBe(`${directoryName}/inside.txt`);
      expect(new TextDecoder().decode(nestedFile.bytes)).toBe("nested payload\n");

      const dotfile = await ctx.client.readFile(cwd, ".notes.txt");
      expect(new TextDecoder().decode(dotfile.bytes)).toBe("dotfile control\n");
      const ordinaryFile = await ctx.client.readFile(cwd, "notes.txt");
      expect(new TextDecoder().decode(ordinaryFile.bytes)).toBe("ordinary control\n");

      const download = await ctx.client.requestDownloadToken(cwd, fileName);
      expect(download).toMatchObject({ error: null, fileName, size: 14 });
      const response = await fetch(
        `http://127.0.0.1:${ctx.daemon.port}/api/files/download?token=${download.token}`,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("notes payload\n");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("rejects parent traversal and absolute paths to a sibling workspace", async () => {
    const directory = tmpCwd();
    const cwd = path.join(directory, "workspace");
    const outside = path.join(directory, "workspace-sibling");
    try {
      mkdirSync(cwd);
      mkdirSync(outside);
      writeFileSync(path.join(outside, "secret.txt"), "outside payload\n");
      for (const requestedPath of [
        "../workspace-sibling/secret.txt",
        path.join(outside, "secret.txt"),
      ]) {
        await expect(ctx.client.readFile(cwd, requestedPath)).rejects.toThrow(
          "Access outside of the folder is not allowed",
        );
        const download = await ctx.client.requestDownloadToken(cwd, requestedPath);
        expect(download).toMatchObject({
          token: null,
          error: "Access outside of the folder is not allowed",
        });
      }
      const created = await ctx.client.createDirectory({
        cwd,
        parentPath: "../workspace-sibling",
        name: "escape",
      });
      expect(created).toMatchObject({
        success: false,
        error: "Access outside of the folder is not allowed",
      });
      expect(readdirSync(outside)).toEqual(["secret.txt"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("deletes files and folders, refusing the root, outside paths and symlink escapes", async () => {
    const directory = tmpCwd();
    const cwd = path.join(directory, "workspace");
    const outside = path.join(directory, "workspace-sibling");
    try {
      mkdirSync(cwd);
      mkdirSync(outside);
      writeFileSync(path.join(cwd, "notes.txt"), "notes\n");
      mkdirSync(path.join(cwd, "docs", "nested"), { recursive: true });
      writeFileSync(path.join(cwd, "docs", "nested", "plan.md"), "plan\n");
      writeFileSync(path.join(outside, "secret.txt"), "secret\n");
      symlinkSync(outside, path.join(cwd, "outside-dir"));
      symlinkSync(path.join(outside, "secret.txt"), path.join(cwd, "outside-file.txt"));

      const updates: string[] = [];
      const subscription = await ctx.client.subscribeFile(
        { cwd, path: "docs/nested/plan.md" },
        (version) => updates.push(version.status),
      );
      expect(subscription.initial.status).toBe("ready");

      const deleted = await ctx.client.deleteEntry({ cwd, path: "notes.txt" });
      expect(deleted).toMatchObject({ cwd, path: "notes.txt", success: true, error: null });
      expect(readdirSync(cwd).sort()).toEqual(["docs", "outside-dir", "outside-file.txt"]);
      const folder = await ctx.client.deleteEntry({ cwd, path: "docs" });
      expect(folder).toMatchObject({ path: "docs", success: true, error: null });
      expect(readdirSync(cwd).sort()).toEqual(["outside-dir", "outside-file.txt"]);
      await waitFor(() => expect(updates).toContain("missing"), { timeout: 5_000 });
      await subscription.unsubscribe();

      for (const refused of [
        { path: ".", error: "Cannot delete the project root" },
        {
          path: "../workspace-sibling/secret.txt",
          error: "Access outside of the folder is not allowed",
        },
        { path: "outside-dir", error: "Access outside of the folder is not allowed" },
        { path: "outside-dir/secret.txt", error: "Access outside of the folder is not allowed" },
        { path: "outside-file.txt", error: "Access outside of the folder is not allowed" },
      ]) {
        const result = await ctx.client.deleteEntry({ cwd, path: refused.path });
        expect(result).toMatchObject({ success: false, error: refused.error });
      }
      expect(readdirSync(cwd).sort()).toEqual(["outside-dir", "outside-file.txt"]);
      expect(readdirSync(outside)).toEqual(["secret.txt"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("server_info reports whether Files Delete moves entries to the Trash", async () => {
    expect(ctx.client.getLastServerInfoMessage()?.deleteMovesToTrash).toBe(false);
    const withTrash = await createDaemonTestContext({
      fileDelete: {
        platform: "darwin",
        isExecutable: (candidate) => candidate === "/usr/bin/trash",
      },
    });
    try {
      expect(withTrash.client.getLastServerInfoMessage()?.deleteMovesToTrash).toBe(true);
    } finally {
      await withTrash.cleanup();
    }
  });

  test("moves entries through the daemon's Trash command over the socket and reports its failure", async () => {
    const directory = tmpCwd();
    const cwd = path.join(directory, "workspace");
    const fakeTrash = path.join(directory, "trash");
    mkdirSync(cwd);
    mkdirSync(fakeTrash);
    writeFileSync(path.join(cwd, "notes.txt"), "notes\n");
    const target = path.join(await fs.realpath(cwd), "notes.txt");
    const calls: Array<{ executable: string; args: string[] }> = [];
    let fail = true;
    const withTrash = await createDaemonTestContext({
      fileDelete: {
        platform: "darwin",
        isExecutable: (candidate) => candidate === "/usr/bin/trash",
        runCommand: async (executable, args) => {
          calls.push({ executable, args });
          if (fail) return { exitCode: 1, stdout: "", stderr: "trash: Permission denied" };
          const moved = args[0]!;
          await fs.rename(moved, path.join(fakeTrash, path.basename(moved)));
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
    });
    try {
      expect(withTrash.client.getLastServerInfoMessage()?.deleteMovesToTrash).toBe(true);
      const failed = await withTrash.client.deleteEntry({ cwd, path: "notes.txt" });
      expect(failed).toMatchObject({
        cwd,
        path: "notes.txt",
        success: false,
        error: "trash: Permission denied",
      });
      expect(readdirSync(cwd)).toEqual(["notes.txt"]);

      fail = false;
      const moved = await withTrash.client.deleteEntry({ cwd, path: "notes.txt" });
      expect(moved).toMatchObject({ cwd, path: "notes.txt", success: true, error: null });
      expect(readdirSync(cwd)).toEqual([]);
      expect(readdirSync(fakeTrash)).toEqual(["notes.txt"]);
      expect(calls).toEqual([
        { executable: "/usr/bin/trash", args: [target] },
        { executable: "/usr/bin/trash", args: [target] },
      ]);
    } finally {
      await withTrash.cleanup();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("accepts symlinks to double-dot names inside the workspace and rejects outside targets", async () => {
    const directory = tmpCwd();
    const cwd = path.join(directory, "workspace");
    const outside = path.join(directory, "workspace-sibling");
    try {
      mkdirSync(path.join(cwd, "..drafts"), { recursive: true });
      mkdirSync(outside);
      writeFileSync(path.join(cwd, "..drafts", "notes.txt"), "inside payload\n");
      writeFileSync(path.join(outside, "secret.txt"), "outside payload\n");

      symlinkSync(path.join(cwd, "..drafts"), path.join(cwd, "inside-link"), "junction");
      symlinkSync(outside, path.join(cwd, "outside-link"), "junction");

      const file = await ctx.client.readFile(cwd, "inside-link/notes.txt");
      expect(file.path).toBe("inside-link/notes.txt");
      expect(new TextDecoder().decode(file.bytes)).toBe("inside payload\n");
      await expect(ctx.client.readFile(cwd, "outside-link/secret.txt")).rejects.toThrow(
        "Access outside of the folder is not allowed",
      );
      const download = await ctx.client.requestDownloadToken(cwd, "outside-link/secret.txt");
      expect(download).toMatchObject({
        token: null,
        error: "Access outside of the folder is not allowed",
      });
      expect(readdirSync(outside)).toEqual(["secret.txt"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("reads file contents", async () => {
    const cwd = tmpCwd();
    const testContent = "This is test file content.\nLine 2.";
    const testFile = path.join(cwd, "readme.txt");
    writeFileSync(testFile, testContent);
    const result = await ctx.client.readFile(cwd, "readme.txt");

    expect(result.path).toBe("readme.txt");
    expect(result.kind).toBe("text");
    expect(new TextDecoder().decode(result.bytes)).toBe(testContent);
    expect(result.size).toBe(testContent.length);
    rmSync(cwd, { recursive: true, force: true });
  }, 60000);
});
