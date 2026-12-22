import { waitFor } from "../../../../../../test-utils/bun.js";
import {
  mkdirSync,
  mkdtempSync,
  promises as fileSystem,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { createLogger, type Logger } from "../../logger.js";
import { decodeFileTransferFrame, FileTransferOpcode } from "@hoorse/protocol/binary-frames/index";
import { FilesSession, type FilesSessionHost } from "./files-session.js";
import {
  nativeFolderList,
  OUTSIDE_FOLDER_MESSAGE,
  type ListFolder,
} from "../../file-explorer/native-list.js";
import type { OpenCodeBridge } from "../../../opencode/index.js";
import { DownloadTokenStore } from "../../file-download/token-store.js";
import type { FileDeleteEnvironment } from "../../file-explorer/trash.js";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { Session } from "../../session.js";
import { DaemonConfigStore } from "../../daemon-config-store.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

/** A logger that keeps every line it writes, parsed, so a test can say what was logged and at which level. */
function makeCapturingLogger() {
  const lines: Array<{ level: number; msg: string }> = [];
  const logger = createLogger(
    { level: "trace" },
    { write: (line: string) => lines.push(JSON.parse(line)) },
  );
  return { logger, lines };
}

/** OpenCode's listing of an empty directory, for tests whose listing is a bystander. */
const emptyListing: ListFolder = async () => [];

/** A bridge whose every native call is an empty `fs.list` answer. */
const emptyListingBridge: Pick<OpenCodeBridge, "call" | "detach" | "handle"> = {
  async handle() {
    throw new Error("The listing never subscribes");
  },
  call: async () => ({
    type: "opencode.call.response" as const,
    payload: {
      requestId: "native",
      status: 200,
      headers: {},
      body: { encoding: "json" as const, data: { location: { directory: "/" }, data: [] } },
      error: null,
    },
  }),
  detach() {},
};

function makeSubsystem(
  options: {
    hasBinaryChannel?: boolean;
    emitBinary?: (frame: Uint8Array) => Promise<void> | void;
    logger?: Logger;
    listFolder?: ListFolder;
    fileDelete?: FileDeleteEnvironment;
  } = {},
) {
  const emitted: SessionOutboundMessage[] = [];
  const binary: Uint8Array[] = [];
  const host: FilesSessionHost = {
    emit: (msg) => emitted.push(msg),
    emitBinary: async (frame) => {
      binary.push(frame);
      await options.emitBinary?.(frame);
    },
    hasBinaryChannel: () => options.hasBinaryChannel ?? false,
  };
  const subsystem = new FilesSession({
    host,
    downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
    hoorseHome: makeDir("folder-files-home-"),
    logger: options.logger ?? createLogger({ level: "silent" }),
    listFolder: options.listFolder,
    fileDelete: options.fileDelete ?? { platform: "win32" },
  });
  return { subsystem, emitted, binary };
}

describe("FilesSession", () => {
  test("missing download targets are debug outcomes, not daemon errors", async () => {
    const cwd = makeDir("missing-download-");
    const { logger, lines } = makeCapturingLogger();
    const { subsystem, emitted } = makeSubsystem({ logger });
    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd,
      path: "gone.txt",
      requestId: "gone",
    });
    expect(emitted.at(-1)).toMatchObject({
      type: "file_download_token_response",
      payload: { token: null, error: "Requested path does not exist" },
    });
    expect(lines.filter((line) => line.level >= 40)).toEqual([]);
    expect(
      lines.some((line) => line.level === 20 && line.msg === "Download target is unavailable"),
    ).toBe(true);
  });
  test.each(["source", "binary", "source-binary"])(
    "a rejected %s send does not interrupt another client's directory listing",
    async (kind) => {
      const cwd = makeDir("source-reply-failure-");
      writeFileSync(join(cwd, "a.txt"), "alpha");
      const { logger } = makeCapturingLogger();
      const unhandled: unknown[] = [];
      const recordUnhandled = (error: unknown) => unhandled.push(error);
      let binarySends = 0;
      let sourceBinarySends = 0;
      const unavailable = {};
      const healthy = {};
      const received: SessionOutboundMessage[] = [];
      const session = new Session({
        clientId: "file-clients",
        hoorseHome: cwd,
        logger,
        downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
        daemonConfigStore: new DaemonConfigStore(cwd, {}),
        opencodeBridge: emptyListingBridge,
        pushNotifications: {
          renew() {},
          revoke() {},
          async send() {},
          async close() {},
          heartbeat() {},
          detach() {},
        },
        onMessage: (message) => received.push(message),
        async onMessageToSource(source, message) {
          if (source === unavailable && kind === "source")
            throw new Error("Source message delivery unavailable");
          received.push(message);
        },
        async onBinaryMessage() {
          binarySends++;
          throw new Error("Binary delivery unavailable");
        },
        async onBinaryMessageToSource(source) {
          if (source === unavailable) {
            sourceBinarySends++;
            throw new Error("Source binary delivery unavailable");
          }
        },
      });
      session.attachClientSource(unavailable);
      session.attachClientSource(healthy);
      process.on("unhandledRejection", recordUnhandled);
      try {
        await session.handleMessage(
          {
            type: "file_explorer_request",
            cwd,
            path: kind === "source" ? "." : "a.txt",
            mode: kind === "source" ? "list" : "file",
            acceptBinary: kind !== "source",
            requestId: "failed-source",
          },
          kind === "binary" ? undefined : unavailable,
        );
        await session.handleMessage(
          {
            type: "file_explorer_request",
            cwd,
            path: ".",
            mode: "list",
            requestId: "healthy-source",
          },
          healthy,
        );
        await Bun.sleep(0);
        const expected = [
          expect.objectContaining({
            type: "file_explorer_response",
            payload: expect.objectContaining({ requestId: "healthy-source", error: null }),
          }),
        ];
        if (kind === "source-binary")
          expected.unshift(
            expect.objectContaining({
              type: "file_explorer_response",
              payload: expect.objectContaining({
                requestId: "failed-source",
                error: "Source binary delivery unavailable",
              }),
            }),
          );
        expect(received).toEqual(expected);
        expect(unhandled).toHaveLength(0);
        if (kind === "binary") expect(binarySends).toBeGreaterThan(0);
        if (kind === "source-binary") expect(sourceBinarySends).toBe(1);
      } finally {
        await session.cleanup();
        process.off("unhandledRejection", recordUnhandled);
      }
    },
  );

  test.each([
    [
      "an existing name",
      "notes.txt",
      ["notes.txt"],
      '"notes.txt" already exists',
      "req-create-error",
    ],
    [
      "a too-long name",
      "L".repeat(300),
      [],
      "The file or folder name is too long. Use a shorter name.",
      "long-name",
    ],
  ])(
    "passes the entry creation error for %s through in the response",
    async (_label, name, existingFiles, error, requestId) => {
      const cwd = makeDir("folder-files-create-error-");
      for (const file of existingFiles) writeFileSync(join(cwd, file), "existing");
      const { subsystem, emitted } = makeSubsystem();

      await subsystem.handleFileEntryCreateRequest({
        type: "fs.entry.create.request",
        cwd,
        parentPath: ".",
        name,
        kind: "directory",
        requestId,
      });

      expect(emitted).toEqual([
        {
          type: "fs.entry.create.response",
          payload: {
            cwd,
            parentPath: ".",
            path: null,
            success: false,
            error,
            requestId,
          },
        },
      ]);
    },
  );

  test("deletes a file and passes refusals through in the response", async () => {
    const cwd = makeDir("folder-files-delete-");
    writeFileSync(join(cwd, "notes.txt"), "notes");
    mkdirSync(join(cwd, "docs"));
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "notes.txt",
      requestId: "req-delete",
    });
    expect(emitted.at(-1)).toEqual({
      type: "fs.entry.delete.response",
      payload: { cwd, path: "notes.txt", success: true, error: null, requestId: "req-delete" },
    });
    expect(readdirSync(cwd)).toEqual(["docs"]);

    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: ".",
      requestId: "req-root",
    });
    expect(emitted.at(-1)).toEqual({
      type: "fs.entry.delete.response",
      payload: {
        cwd,
        path: ".",
        success: false,
        error: "Cannot delete the project root",
        requestId: "req-root",
      },
    });

    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "../escape",
      requestId: "req-outside",
    });
    expect(emitted.at(-1)).toMatchObject({
      type: "fs.entry.delete.response",
      payload: {
        path: "../escape",
        success: false,
        error: "Access outside of the folder is not allowed",
      },
    });
    expect(readdirSync(cwd)).toEqual(["docs"]);
  });

  // A folder name is not typed: trimming it moves the request into the sibling folder.
  test("deletes in the folder named, not in its trimmed sibling", async () => {
    const parent = makeDir("folder-files-delete-spaced-root-");
    const cwd = join(parent, "proj ");
    for (const folder of [join(parent, "proj"), cwd]) {
      mkdirSync(folder);
      writeFileSync(join(folder, "notes.txt"), "notes");
    }
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "notes.txt",
      requestId: "req-spaced",
    });

    expect(emitted.at(-1)).toMatchObject({ payload: { cwd, success: true } });
    expect(readdirSync(cwd)).toEqual([]);
    expect(readdirSync(join(parent, "proj"))).toEqual(["notes.txt"]);
  });

  test("deletes through the Trash command when available and reports its failure without falling back", async () => {
    const cwd = makeDir("folder-files-delete-trash-");
    const trashDir = makeDir("folder-files-delete-trash-bin-");
    writeFileSync(join(cwd, "notes.txt"), "notes");
    const calls: Array<{ executable: string; args: string[] }> = [];
    let fail = true;
    const { subsystem, emitted } = makeSubsystem({
      fileDelete: {
        platform: "darwin",
        isExecutable: (candidate) => candidate === "/usr/bin/trash",
        runCommand: async (executable, args) => {
          calls.push({ executable, args });
          if (fail) return { exitCode: 1, stdout: "", stderr: "trash: Permission denied" };
          await fileSystem.rename(args[0], join(trashDir, "notes.txt"));
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
    });
    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "notes.txt",
      requestId: "req-trash-fail",
    });
    expect(emitted.at(-1)).toEqual({
      type: "fs.entry.delete.response",
      payload: {
        cwd,
        path: "notes.txt",
        success: false,
        error: "trash: Permission denied",
        requestId: "req-trash-fail",
      },
    });
    expect(readdirSync(cwd)).toEqual(["notes.txt"]);

    fail = false;
    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "notes.txt",
      requestId: "req-trash-ok",
    });
    expect(emitted.at(-1)).toEqual({
      type: "fs.entry.delete.response",
      payload: {
        cwd,
        path: "notes.txt",
        success: true,
        error: null,
        requestId: "req-trash-ok",
      },
    });
    expect(readdirSync(cwd)).toEqual([]);
    expect(readdirSync(trashDir)).toEqual(["notes.txt"]);
    expect(calls).toEqual([
      { executable: "/usr/bin/trash", args: [join(cwd, "notes.txt")] },
      { executable: "/usr/bin/trash", args: [join(cwd, "notes.txt")] },
    ]);
  });

  // The tree's listings are OpenCode's `fs.list`; these cover the daemon's glue around it.
  test("answers a listing with OpenCode's names and kinds under the requested path", async () => {
    const cwd = makeDir("folder-files-list-");
    mkdirSync(join(cwd, "src"));
    mkdirSync(join(cwd, "~"));
    const asked: Array<{ directory: string; path: string }> = [];
    const { subsystem, emitted } = makeSubsystem({
      listFolder: async (input) => {
        asked.push(input);
        return input.path === "~"
          ? [{ path: "~/notes.md", type: "file" }]
          : [
              { path: "src/lib/", type: "directory" },
              { path: "src/a.ts", type: "file" },
            ];
      },
    });

    // "./~" is how the app escapes a child literally named "~".
    for (const [path, requestId] of [
      ["src/", "req-src"],
      ["./~", "req-tilde"],
    ]) {
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd,
        path,
        mode: "list",
        requestId,
      });
    }

    expect(asked).toEqual([
      { directory: cwd, path: "src" },
      { directory: cwd, path: "~" },
    ]);
    expect(
      emitted.map((message) => message.type === "file_explorer_response" && message.payload),
    ).toEqual([
      expect.objectContaining({
        path: "src",
        error: null,
        directory: {
          path: "src",
          entries: [
            { name: "lib", path: "src/lib", kind: "directory", size: 0, modifiedAt: "" },
            { name: "a.ts", path: "src/a.ts", kind: "file", size: 0, modifiedAt: "" },
          ],
        },
      }),
      expect.objectContaining({
        path: "~",
        directory: {
          path: "~",
          entries: [
            { name: "notes.md", path: "~/notes.md", kind: "file", size: 0, modifiedAt: "" },
          ],
        },
      }),
    ]);
  });

  test("adds the symlinks OpenCode leaves out when they resolve inside the folder", async () => {
    const root = makeDir("folder-files-links-");
    const cwd = join(root, "folder");
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "CLAUDE.md"), "rules");
    writeFileSync(join(root, "outside.md"), "outside");
    symlinkSync("CLAUDE.md", join(cwd, "AGENTS.md"));
    symlinkSync("src", join(cwd, "source"));
    symlinkSync("../outside.md", join(cwd, "outside.md"));
    symlinkSync("nowhere", join(cwd, "dangling"));
    const { subsystem, emitted } = makeSubsystem({
      listFolder: async () => [
        { path: "src/", type: "directory" },
        { path: "CLAUDE.md", type: "file" },
      ],
    });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-links",
    });

    const [message] = emitted;
    if (message?.type !== "file_explorer_response") throw new Error("expected a listing");
    const entries = message.payload.directory?.entries ?? [];
    expect(
      entries
        .map((entry) => [entry.path, entry.kind])
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([
      ["AGENTS.md", "file"],
      ["CLAUDE.md", "file"],
      ["source", "directory"],
      ["src", "directory"],
    ]);
  });

  test("answers a listing of a missing path or a file with its code and logs no problem, and logs other refusals", async () => {
    // The policy refuses a missing path before OpenCode sees it; OpenCode answers 404 for a file.
    const replies = [
      { status: 0, error: { code: "bad_request", message: "File does not exist" } },
      {
        status: 404,
        error: null,
        body: {
          encoding: "json" as const,
          data: { _tag: "FileNotFoundError", path: "notes.txt", message: "Directory not found" },
        },
      },
      {
        status: 0,
        error: { code: "permission_denied", message: "OpenCode operation is not authorized" },
      },
    ];
    const bridge: Pick<OpenCodeBridge, "call"> = {
      call: async () => ({
        type: "opencode.call.response" as const,
        payload: {
          requestId: "native",
          headers: {},
          body: { encoding: "empty" as const },
          ...replies.shift()!,
        },
      }),
    };
    const { logger, lines } = makeCapturingLogger();
    const { subsystem, emitted } = makeSubsystem({
      logger,
      listFolder: nativeFolderList(bridge, () => ["files.read"]),
    });

    for (const path of ["notes.txt/child", "notes.txt", "../elsewhere"]) {
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd: "/repo",
        path,
        mode: "list",
        requestId: path,
      });
    }

    expect(
      emitted.map((message) => message.type === "file_explorer_response" && message.payload),
    ).toEqual([
      expect.objectContaining({
        directory: null,
        error: "Requested path does not exist",
        errorCode: "not_found",
      }),
      expect.objectContaining({
        directory: null,
        error: "Requested path is not a directory",
        errorCode: "not_a_directory",
      }),
      expect.not.objectContaining({ errorCode: expect.anything() }),
    ]);
    expect(lines.filter((line) => line.level >= 40).map((line) => line.msg)).toEqual([
      "Failed to fulfill file explorer request",
    ]);
  });

  // A native read would start an OpenCode Location at ~ or /, where earlier apps inspect outside links.
  test("refuses to list the home folder or the disk root without asking OpenCode", async () => {
    const listFolder = async () => {
      throw new Error("OpenCode was asked");
    };
    const { subsystem, emitted } = makeSubsystem({ listFolder });

    for (const cwd of ["~", homedir(), "/"]) {
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd,
        path: ".",
        mode: "list",
        requestId: cwd,
      });
    }

    expect(
      emitted.map((message) => message.type === "file_explorer_response" && message.payload.error),
    ).toEqual([OUTSIDE_FOLDER_MESSAGE, OUTSIDE_FOLDER_MESSAGE, OUTSIDE_FOLDER_MESSAGE]);
  });

  test("answers what a path is, without listing or reading it", async () => {
    const cwd = makeDir("folder-files-stat-");
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "notes.md"), "notes");
    const { logger, lines } = makeCapturingLogger();
    const listFolder: ListFolder = async () => {
      throw new Error("A stat must not list");
    };
    const { subsystem, emitted, binary } = makeSubsystem({
      logger,
      listFolder,
      hasBinaryChannel: true,
    });
    const stat = async (root: string, path: string) => {
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd: root,
        path,
        mode: "file",
        statOnly: true,
        requestId: path,
      });
      const reply = emitted.at(-1);
      if (reply?.type !== "file_explorer_response") throw new Error("Expected an explorer reply");
      return reply.payload;
    };

    // Absolute and `~` paths, asked from the disk root: folders outside a session's own.
    expect(await stat("/", join(cwd, "docs"))).toMatchObject({ kind: "directory", error: null });
    expect(await stat("/", join(cwd, "notes.md"))).toMatchObject({ kind: "file", error: null });
    expect(await stat("/", "~")).toMatchObject({ kind: "directory", error: null });
    expect(await stat("/", join(cwd, "gone"))).toMatchObject({
      error: "Requested path does not exist",
      errorCode: "not_found",
    });
    expect(await stat(cwd, "..")).toMatchObject({
      error: "Access outside of the folder is not allowed",
    });
    expect(binary).toEqual([]);
    expect(lines.filter((line) => line.level >= 40).map((line) => line.msg)).toEqual([
      "Failed to fulfill file explorer request",
    ]);
  });

  test("answers a read of a missing path with the not_found code and logs no problem", async () => {
    const cwd = makeDir("folder-files-read-missing-");
    const { logger, lines } = makeCapturingLogger();
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true, logger });

    // The file panel reads a file its subscription reports missing, to confirm it is gone.
    for (const maxBytes of [undefined, 1024]) {
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd,
        path: ".dev-home/shots/missing.png",
        mode: "file",
        requestId: `req-read-missing-${maxBytes}`,
        acceptBinary: true,
        ...(maxBytes ? { maxBytes } : {}),
      });
    }

    expect(binary).toEqual([]);
    expect(emitted).toEqual(
      [undefined, 1024].map((maxBytes) => ({
        type: "file_explorer_response",
        payload: {
          cwd,
          path: ".dev-home/shots/missing.png",
          mode: "file",
          directory: null,
          file: null,
          error: "Requested path does not exist",
          errorCode: "not_found",
          requestId: `req-read-missing-${maxBytes}`,
        },
      })),
    );
    expect(lines.filter((line) => line.level >= 40)).toEqual([]);
  });

  test("rejects file reads when the binary channel is unavailable", async () => {
    const cwd = makeDir("folder-files-read-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: false });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read",
      acceptBinary: true,
    });

    expect(binary).toEqual([]);
    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBe("Binary file transfer channel is required");
    expect(message.payload.file).toBeNull();
  });

  test("rejects an over-budget file before opening a binary transfer", async () => {
    const cwd = makeDir("folder-files-read-budget-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read-budget",
      acceptBinary: true,
      maxBytes: 5,
    });

    expect(binary).toEqual([]);
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ error: "File is too large to display" }),
      }),
    ]);
  });

  test("opens a maxBytes-limited preview once", async () => {
    const cwd = makeDir("folder-files-read-single-open-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });
    const originalOpen = fileSystem.open;
    let opens = 0;
    fileSystem.open = async (...args: Parameters<typeof originalOpen>) => {
      opens += 1;
      return originalOpen(...args);
    };
    try {
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd,
        path: "notes.txt",
        mode: "file",
        requestId: "req-read-single-open",
        acceptBinary: true,
        maxBytes: 1024,
      });
    } finally {
      fileSystem.open = originalOpen;
    }
    expect(opens).toBe(1);
    expect(emitted).toEqual([]);
    expect(binary.length).toBeGreaterThan(0);
  });

  test("streams a real file larger than the socket limit as paced ordered chunks", async () => {
    const cwd = makeDir("folder-files-large-binary-");
    const fileBytes = Buffer.alloc(8 * 1024 * 1024 + 123);
    for (let index = 0; index < fileBytes.length; index += 1) {
      fileBytes[index] = index % 251;
    }
    writeFileSync(join(cwd, "large.bin"), fileBytes);

    let releaseFirstChunk: (() => void) | undefined;
    const firstChunkSent = new Promise<void>((resolve) => {
      releaseFirstChunk = resolve;
    });
    let chunkSends = 0;
    const { subsystem, emitted, binary } = makeSubsystem({
      listFolder: emptyListing,
      hasBinaryChannel: true,
      emitBinary: async (frame) => {
        if (decodeFileTransferFrame(frame)?.opcode !== FileTransferOpcode.FileChunk) return;
        chunkSends += 1;
        if (chunkSends === 1) await firstChunkSent;
      },
    });

    const transfer = subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "large.bin",
      mode: "file",
      requestId: "req-large-binary",
      acceptBinary: true,
    });

    await waitFor(() => expect(chunkSends).toBe(1));
    expect(binary.map((frame) => decodeFileTransferFrame(frame)?.opcode)).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
    ]);

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-unrelated-list",
    });
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ requestId: "req-unrelated-list", error: null }),
      }),
    ]);

    releaseFirstChunk?.();
    await transfer;

    const frames = binary.map((frame) => decodeFileTransferFrame(frame));
    const chunks = frames.flatMap((frame) =>
      frame?.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [],
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.byteLength <= 256 * 1024)).toBe(true);
    expect(
      Buffer.compare(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), fileBytes),
    ).toBe(0);
    expect(frames.at(0)?.opcode).toBe(FileTransferOpcode.FileBegin);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
    expect(emitted).toHaveLength(1);
  }, 30_000);

  test("rejects an empty file-explorer cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: "  ",
      path: ".",
      mode: "list",
      requestId: "req-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          error: "cwd is required",
          directory: null,
          file: null,
          requestId: "req-empty",
        }),
      },
    ]);
  });

  test("rejects an empty download-token cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd: "",
      path: "report.txt",
      requestId: "req-token-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_download_token_response",
        payload: expect.objectContaining({
          token: null,
          error: "cwd is required",
          requestId: "req-token-empty",
        }),
      },
    ]);
  });
});
